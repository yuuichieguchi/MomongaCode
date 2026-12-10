import path from 'node:path';
import type { PermissionRule } from '@momonga/config';
import { hostPaths, isRecord } from '@momonga/foundation';
import { SKILL_EVOLVE_PROPERTY_STATUSES } from '@momonga/protocol';
import type {
  RunSkillSourceResponse,
  RunSkillSourceStep,
  SkillEvolvePropertyStatus,
} from '@momonga/protocol';
import type { Run, RuntimeStore } from '@momonga/store';

export type SkillSourceStore = Pick<RuntimeStore, 'getRun'> &
  Partial<Pick<RuntimeStore, 'executionLedger' | 'readRunEventsOfTypes' | 'getSession' | 'rootSessionId'>>;

const isEvolvePropertyStatus = (value: unknown): value is SkillEvolvePropertyStatus['status'] =>
  typeof value === 'string' && (SKILL_EVOLVE_PROPERTY_STATUSES as readonly string[]).includes(value);

export const extractVigilAndSkillGuardVerdict = (
  rawFindings: Record<string, unknown>,
): { ok: boolean; z3: SkillEvolvePropertyStatus[]; findings: string[] } => {
  const z3: SkillEvolvePropertyStatus[] = [];
  const findings: string[] = [];
  const results = rawFindings['results'];
  if (!Array.isArray(results)) {
    return { ok: true, z3, findings };
  }
  for (const item of results) {
    if (!isRecord(item)) continue;
    const id = item['id'];
    if (id !== 'vigil-contracts' && id !== 'skill-guard-reach') continue;
    const verdict = item['verdict'];
    if (!isRecord(verdict)) continue;
    const status = verdict['status'];
    if (!isEvolvePropertyStatus(status)) continue;
    z3.push({ id, status });
    if (status === 'refuted' && Array.isArray(verdict['findings'])) {
      for (const f of verdict['findings']) {
        if (isRecord(f) && typeof f['message'] === 'string') {
          findings.push(`${id}: ${f['message']}`);
        }
      }
    } else if (status === 'unknown') {
      const reason = typeof verdict['reason'] === 'string' ? verdict['reason'] : 'unknown';
      findings.push(`${id}: solver returned unknown (${reason})`);
    }
  }
  return { ok: findings.length === 0, z3, findings };
};

export const deniedToolsForSteps = (rules: readonly PermissionRule[], steps: readonly RunSkillSourceStep[]): string[] => {
  const denied = new Set<string>();
  const mcpServerPrefixes: string[] = [];
  for (const rule of rules) {
    if (rule.effect !== 'deny') continue;
    if (rule.specifier !== undefined && rule.specifier !== '*' && rule.specifier !== '**') continue;
    denied.add(rule.tool);
    if (rule.tool === 'Edit') denied.add('Write');
    if (rule.tool.startsWith('mcp__') && !rule.tool.slice('mcp__'.length).includes('__')) {
      mcpServerPrefixes.push(`${rule.tool}__`);
    }
  }
  if (mcpServerPrefixes.length > 0) {
    for (const step of steps) {
      if (mcpServerPrefixes.some((prefix) => step.tool.startsWith(prefix))) {
        denied.add(step.tool);
      }
    }
  }
  return [...denied];
};

const canonicalOrResolved = async (pathsApi: ReturnType<typeof hostPaths>, candidate: string): Promise<string> => {
  try {
    return await pathsApi.canonicalPath(path.resolve(candidate));
  } catch {
    return path.resolve(candidate);
  }
};

export const runBelongsToFolder = async (
  store: SkillSourceStore,
  run: Run,
  folderCwd: string,
  signal: AbortSignal,
): Promise<boolean> => {
  if (store.getSession === undefined) return true;
  const rootId = store.rootSessionId === undefined ? run.sessionId : store.rootSessionId(run.sessionId);
  const ownerSession = store.getSession(rootId) ?? store.getSession(run.sessionId);
  if (ownerSession === undefined) return true;
  const pathsApi = hostPaths(signal);
  const [ownerReal, folderReal] = await Promise.all([
    canonicalOrResolved(pathsApi, ownerSession.cwd),
    canonicalOrResolved(pathsApi, folderCwd),
  ]);
  return ownerReal === folderReal;
};

const toWorkspacePath = async (
  pathsApi: ReturnType<typeof hostPaths>,
  folderCanonical: string | undefined,
  folderResolved: string | undefined,
  filePath: string,
): Promise<string> => {
  if (folderCanonical === undefined || folderResolved === undefined || !path.isAbsolute(filePath)) return filePath;
  const resolvedFile = path.resolve(filePath);
  for (const root of [folderResolved, folderCanonical]) {
    const rel = path.relative(root, resolvedFile);
    if (rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join('/');
    }
  }
  const canonicalFile = await canonicalOrResolved(pathsApi, resolvedFile);
  const relCanonical = path.relative(folderCanonical, canonicalFile);
  if (relCanonical !== '' && !relCanonical.startsWith('..') && !path.isAbsolute(relCanonical)) {
    return relCanonical.split(path.sep).join('/');
  }
  return filePath;
};

export const buildRunSkillSource = async (
  store: SkillSourceStore,
  runId: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<RunSkillSourceResponse | undefined> => {
  const run = store.getRun(runId);
  if (run === undefined) return undefined;
  const pathsApi = hostPaths(signal);
  const rootId = store.rootSessionId === undefined ? run.sessionId : store.rootSessionId(run.sessionId);
  const rawCwd = (store.getSession?.(rootId) ?? store.getSession?.(run.sessionId))?.cwd;
  const folderResolved = rawCwd === undefined ? undefined : path.resolve(rawCwd);
  const folderCanonical = folderResolved === undefined ? undefined : await canonicalOrResolved(pathsApi, folderResolved);
  const events = store.readRunEventsOfTypes?.(runId, ['user.message', 'tool.call', 'tool.completed']) ?? [];
  let userPrompt = '';
  const callsById = new Map<string, { name: string; title: string; kind: string; seq: number }>();
  const steps: RunSkillSourceStep[] = [];
  const taintReasons = new Set<string>();
  if (run.origin === 'untrusted') taintReasons.add('untrusted_folder');
  for (const event of events) {
    if (event.type === 'user.message') {
      if (userPrompt === '') userPrompt = event.text;
      if (event.peerSender?.tainted === true) taintReasons.add('peer_message');
    } else if (event.type === 'tool.call') {
      callsById.set(event.callId, { name: event.name, title: event.title, kind: event.kind, seq: event.seq });
      if (event.name.startsWith('mcp__')) taintReasons.add('mcp');
    } else if (event.type === 'tool.completed') {
      const call = callsById.get(event.callId);
      if (call === undefined) continue;
      const readPaths: string[] = [];
      const writePaths: string[] = [];
      for (const file of event.files ?? []) {
        const normalized = await toWorkspacePath(pathsApi, folderCanonical, folderResolved, file.path);
        if (file.access === 'read') readPaths.push(normalized);
        else writePaths.push(normalized);
      }
      const usesNetwork = call.name === 'WebFetch' || call.name === 'WebSearch' || call.kind === 'fetch';
      if (usesNetwork) taintReasons.add('network_command');
      steps.push({
        seq: call.seq,
        tool: call.name,
        summary: call.title,
        status: event.status,
        readPaths,
        writePaths,
        usesNetwork,
      });
    }
  }
  let ledgerStatus: RunSkillSourceResponse['ledgerStatus'] = 'unsealed';
  let ledgerFindingsCount = 0;
  let verifiedChecks: RunSkillSourceResponse['verifiedChecks'] = [];
  if (store.executionLedger !== undefined) {
    const checked = await store.executionLedger.verifiedChecksAfterLastMutation(runId, signal);
    ledgerStatus = checked.status;
    ledgerFindingsCount = checked.findings.length;
    verifiedChecks = checked.checks.map((c) => ({
      command: c.command,
      ...(c.exitCode === undefined ? {} : { exitCode: c.exitCode }),
      outcome: c.outcome,
    }));
  }
  return {
    runId,
    userPrompt,
    ledgerStatus,
    ledgerFindingsCount,
    tainted: taintReasons.size > 0,
    taintReasons: [...taintReasons].sort(),
    steps,
    verifiedChecks,
  };
};
