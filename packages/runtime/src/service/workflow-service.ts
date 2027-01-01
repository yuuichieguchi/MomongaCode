import path from 'node:path';
import { DEFAULT_MCP_IDLE_REAP_MS, DEFAULT_MCP_MAX_MEMORY_MB } from '@momonga/config';
import {
  DEFAULT_CODE_GRAPH_MAX_FILES,
  DEFAULT_ORACLE_MAX_COMMITS,
  MAX_CODE_GRAPH_FILE_BYTES,
  ORACLE_HISTORY_MAX_FILES,
  ORACLE_WORKSPACE_MAX_FILES,
  SUPPORTED_CODE_GRAPH_LANGUAGES,
  backtestAndPromoteOracles,
  buildHierarchicalCodeGraph,
  detectCodeGraphLanguage,
  diffCodeGraphs,
  discoverImpactedTestPaths,
  encodeOracleStoreFile,
  ensureWorkspaceImpactVerifiedRule,
  evaluateOracles,
  formatTestOutput,
  inspectSingleFileBlastRadius,
  mergeOracleRules,
  mineOracleCandidatesFromHistory,
  normalizeGraphPath,
  outlineSourceFile,
  parseOracleStoreFile,
  prioritizeProductionPaths,
  recordOracleOverride,
  restoreOracleRule,
  ruleToView,
  violationToView,
} from '@momonga/context';
import type { CodeGraphSourceFile, ExternalLspSymbol, GraphOracleRule, HistoricalCommit } from '@momonga/context';
import {
  DEFAULT_STOP_VALUES,
  MINIMAL_CHILD_PATH,
  createHostExec,
  isRecord,
  parseOutsideJson,
  sha256Hex,
  waitUntil,
  writeFileAtomically,
} from '@momonga/foundation';
import type {
  Clock,
  FileSystem,
  KernelLockMechanism,
  Random,
  Timing,
} from '@momonga/foundation';
import {
  ADVISOR_CONSULT_TOOL_NAME,
  JOB_WATCH_OUTCOMES,
  admitRequest,
  assistantTextOf,
  canDoJob,
  displayMapOf,
  nanoOfCost,
  outputReserveFor,
  resolveStoredModelRef,
  storedModelRef,
} from '@momonga/protocol';
import type {
  AdvisorConsultRequest,
  AdvisorConsultResponse,
  AppProofRecordView,
  AppProofRequest,
  AppProofResponse,
  CallTiming,
  CodeGraphOracleViolationView,
  WorkspaceAutoSkillView,
  WorkspaceBranchNodeView,
  WorkspaceChangedFileView,
  WorkspaceChangesRequest,
  WorkspaceChangesResponse,
  WorkspaceFileStatus,
  CodeGraphRequest,
  CodeGraphResponse,
  CreateResponseBody,
  DiffHunk,
  InputItem,
  JobWatchOutcome,
  JobWatchRequest,
  JobWatchResponse,
  McpQuotaStatusResponse,
  McpReapRequest,
  McpReapResponse,
  McpServerQuotaView,
  ModelViews,
  MomongaResponseExtension,
  OracleCheckRequest,
  OracleCheckResponse,
  OracleEvolveRequest,
  OracleEvolveResponse,
  OracleListRequest,
  OracleListResponse,
  OracleMutateRequest,
  OracleMutateResponse,
  SessionForkRequest,
  SessionForkResponse,
  SessionUndoRequest,
  SessionUndoResponse,
  SovereignProofReceipt,
  UndoRevertedFile,
  Usage,
  WorktreeActionRequest,
  WorktreeActionResponse,
  WorktreeEntryView,
  WorktreePullRequestView,
} from '@momonga/protocol';
import { knownValue } from '@momonga/store';
import type { Run, RunCharge, RuntimeStore, Session } from '@momonga/store';
import { DEFAULT_JOB_WATCH_TIMEOUT_MS, createLineFilter } from '@momonga/tools';
import type { ForgeAccess, LspHost, PostWriteBlastRadiusInput } from '@momonga/tools';
import type { McpPool } from '@momonga/mcp';
import { ownCapabilitiesOf } from '../model-capabilities.ts';
import { openSessionsModelUse } from '../model-warnings.ts';
import type { ModelNotices } from '../model-warnings.ts';
import { streamAdmittedKeyless, withAdmission } from '../worker/admitted-request.ts';
import { outputBoundOf } from '../worker/output-bound.ts';
import type { BudgetAccount } from '../worker/admitted-request.ts';
import { readCompactPin } from '../worker/compact-pin.ts';
import { EXACT_MODEL } from '../worker/exact-model.ts';
import { readRunLimits } from '../worker/limits.ts';
import { billedDetailOf, carriesOutput, terminalResultOf } from '../worker/model-stream.ts';
import type { ModelResult } from '../worker/model-stream.ts';
import { defaultSovereignDeclassifyVerifier } from '../process/rule-verifier.ts';
import type { SovereignDeclassifyVerifier } from '../process/rule-verifier.ts';
import type { CodeGraphOracleStopGateResult, ImpactedTestCommandRunner } from '../ports.ts';
import type { RunServiceDefaults } from './app.ts';
import { ApiError, conflict, invalidRequest, notFound, serviceUnavailable } from './errors.ts';
import type { RunNotifier } from './notifier.ts';
import type { SuggestionGateway } from './suggestion-routes.ts';
import {
  APP_PROOF_DEFAULT_HEIGHT,
  APP_PROOF_DEFAULT_WIDTH,
  APP_PROOF_MAX_HISTORY,
  buildProofRecord,
  renderStandaloneProofHtml,
  resolveAllowedProofUrl,
  runHeadlessChromeAppProof,
} from './app-proof.ts';
import type { AppProofRunner } from './app-proof.ts';
import { elapsedMsSince } from './timers.ts';
import type { ServiceTimers } from './timers.ts';

export type ActiveMcpPoolEntry = {
  readonly key: string;
  readonly pool: McpPool;
  readonly activeRuns: number;
};

export type WorkflowForgeLookup = {
  readonly forges: () => readonly { id: string; descriptor: string; hosts: string[]; apiBaseUrl: string }[];
  readonly forgeAccess?: () => Pick<ForgeAccess, 'request'>;
};

export type WorkflowJobPeeker = {
  peekSession(
    sessionId: string,
    jobId: string,
    fromOffset: number,
  ): Promise<{ job: JobWatchResponse extends { status: infer S } ? { id: string; status: S; exitCode?: number; signal?: string } : never; text: string; nextOffset: number; totalBytes: number }>;
};

export type WorkflowServiceOptions = {
  readonly store: RuntimeStore;
  readonly clock: Clock;
  readonly timers: ServiceTimers;
  readonly files: FileSystem;
  readonly random: Random;
  readonly lock: KernelLockMechanism;
  readonly notifier: Pick<RunNotifier, 'watchSession' | 'watchedSessionIds'>;
  readonly env?: Readonly<Record<string, string>>;
  readonly defaults: RunServiceDefaults;
  readonly gateway?: SuggestionGateway;
  readonly modelListing?: (signal: AbortSignal) => Promise<{ views: ModelViews; roles?: { analysis?: string | undefined; compaction?: string | undefined } | undefined }>;
  readonly modelReasoningNotices?: ModelNotices;
  readonly mcpPools?: () => readonly ActiveMcpPoolEntry[];
  readonly mcpLimits?: () => { maxMemoryMb: number; idleReapMs: number; closeGraceMs: number };
  readonly forgeLookup?: WorkflowForgeLookup;
  readonly jobPeeker?: WorkflowJobPeeker;
  readonly execCommand?: ReturnType<typeof createHostExec>;
  readonly lspSymbolsOf?: (cwd: string, filePath: string, text: string, signal: AbortSignal) => Promise<readonly ExternalLspSymbol[]>;
  readonly sovereignVerifier?: SovereignDeclassifyVerifier;
  readonly appProofRunner?: AppProofRunner;
};

export type WorkflowService = {
  undoSession(sessionId: string, request: SessionUndoRequest, signal: AbortSignal): Promise<SessionUndoResponse>;
  forkSession(sessionId: string, request: SessionForkRequest, signal: AbortSignal): Promise<SessionForkResponse>;
  manageWorktree(cwd: string, request: WorktreeActionRequest, signal: AbortSignal): Promise<WorktreeActionResponse>;
  provisionSubagentWorktree(parentCwd: string, slug: string, signal: AbortSignal): Promise<{ path: string; branch: string; initialHead: string }>;
  cleanupSubagentWorktreeIfClean(parentCwd: string, worktreePath: string, initialHead: string, signal: AbortSignal): Promise<boolean>;
  mcpQuotaStatus(signal: AbortSignal): Promise<McpQuotaStatusResponse>;
  reapMcpServers(request: McpReapRequest, signal: AbortSignal, options?: { backgroundSweep?: boolean }): Promise<McpReapResponse>;
  consultAdvisor(sessionId: string, request: AdvisorConsultRequest, signal: AbortSignal): Promise<AdvisorConsultResponse>;
  watchJob(sessionId: string, jobId: string, request: JobWatchRequest, signal: AbortSignal): Promise<JobWatchResponse>;
  buildCodeGraph(request: CodeGraphRequest, signal: AbortSignal): Promise<CodeGraphResponse>;
  listOracles(request: OracleListRequest, signal: AbortSignal): Promise<OracleListResponse>;
  evolveOracles(request: OracleEvolveRequest, signal: AbortSignal): Promise<OracleEvolveResponse>;
  checkOracles(request: OracleCheckRequest, signal: AbortSignal): Promise<OracleCheckResponse>;
  mutateOracle(request: OracleMutateRequest, signal: AbortSignal): Promise<OracleMutateResponse>;
  runAppProof(request: AppProofRequest, signal: AbortSignal): Promise<AppProofResponse>;
  workspaceChanges(request: WorkspaceChangesRequest, signal: AbortSignal): Promise<WorkspaceChangesResponse>;
  inspectPostWriteBlastRadius(input: PostWriteBlastRadiusInput): Promise<string>;
  checkStopGateOracles(
    input: {
      readonly runId: string;
      readonly cwd: string;
      readonly priorRejections: number;
      readonly maxRetries: number;
      readonly sinceSeq: number;
      readonly hasNewEdits: boolean;
      readonly lsp?: LspHost;
      readonly runImpactedTests?: ImpactedTestCommandRunner;
    },
    signal: AbortSignal,
  ): Promise<CodeGraphOracleStopGateResult>;
};

const ADVISOR_SYSTEM_PROMPT = [
  'You are the MomongaCode Advisor model: a senior systems architect and security reviewer.',
  'Provide concise, high-signal, actionable technical guidance to the executor agent or developer.',
  'Focus on root causes, edge cases, invariants, and concrete next steps without filler.',
].join(' ');

const ADVISOR_SOVEREIGN_SYSTEM_PROMPT = [
  ADVISOR_SYSTEM_PROMPT,
  'The input has been declassified via Z3-proved Sovereign Split-Execution: identifiers are alpha-renamed to SYM_001..SYM_NNN, module paths are anonymized to MOD_001..MOD_NNN, and literals are replaced with placeholders.',
  'Reference SYM_xxx and MOD_xxx directly in your guidance so the local runtime can rehydrate them.',
].join(' ');

const ENV_SECRET_KEY_PATTERN = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|PRIVATE|COOKIE|BEARER|PAT)(?:_|$)/i;

const ADVISOR_MAX_OUTPUT_TOKENS = 2048;
const ADVISOR_MAX_FILE_CHARS = 12_000;
const BRANCH_SUMMARY_MAX_CHARS = 2400;
const JOB_WATCH_POLL_MS = 200;
const WORKTREE_PR_LOOKUP_BOUND_MS = 5000;
const POST_WRITE_BLAST_RADIUS_BOUND_MS = 2500;
const ORACLE_WARMUP_BOUND_MS = 3000;
const STOP_GATE_LSP_BOUND_MS = 4000;
const CODE_GRAPH_MAX_FILES_CAP = 2000;
const CODE_GRAPH_LSP_ENRICH_CAP = 25;
const CODE_GRAPH_WALK_FOLDER_LEVELS = 12;
const WORKSPACE_FILE_CACHE_MAX = 8_000;
const WORKSPACE_READ_BATCH_SIZE = 64;
const WORKSPACE_CHANGES_DIFF_MAX_BYTES = 16_384;
const CODE_GRAPH_SKIPPED_DIRS: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  '.momonga',
  '.worktrees',
  'vendor',
  '.next',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
]);

const utf8LengthWithinBound = (text: string): boolean => Buffer.byteLength(text, 'utf8') <= MAX_CODE_GRAPH_FILE_BYTES;

const isPathWithin = (root: string, candidate: string): boolean => {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

const splitLinesPreserve = (text: string): { lines: string[]; trailingNewline: boolean } => {
  if (text === '') return { lines: [], trailingNewline: false };
  const trailingNewline = text.endsWith('\n');
  const raw = text.replace(/\r?\n$/, '');
  return { lines: raw === '' ? [] : raw.split(/\r?\n/), trailingNewline };
};

const applyReverseHunks = (currentText: string, hunks: readonly DiffHunk[]): string | undefined => {
  const { lines: working, trailingNewline } = splitLinesPreserve(currentText);
  const ordered = [...hunks].sort((left, right) => right.newStart - left.newStart);
  for (const hunk of ordered) {
    const startIdx = hunk.newStart - 1;
    if (startIdx < 0 || startIdx > working.length) return undefined;
    const expectedAfter: string[] = [];
    const restoredBefore: string[] = [];
    for (const rawLine of hunk.lines) {
      const prefix = rawLine[0];
      const body = rawLine.slice(1);
      if (prefix === ' ') {
        expectedAfter.push(body);
        restoredBefore.push(body);
      } else if (prefix === '+') {
        expectedAfter.push(body);
      } else if (prefix === '-') {
        restoredBefore.push(body);
      } else {
        return undefined;
      }
    }
    const actualSlice = working.slice(startIdx, startIdx + expectedAfter.length);
    if (actualSlice.length !== expectedAfter.length) return undefined;
    for (let idx = 0; idx < expectedAfter.length; idx += 1) {
      if (actualSlice[idx] !== expectedAfter[idx]) return undefined;
    }
    working.splice(startIdx, expectedAfter.length, ...restoredBefore);
  }
  if (working.length === 0) return '';
  return `${working.join('\n')}${trailingNewline ? '\n' : ''}`;
};

const summarizeRunTurn = async (
  store: RuntimeStore,
  run: Run,
): Promise<{ prompt: string; reply: string; files: string[]; status: string }> => {
  const events = store.readRunEvents(run.id, 0, 500);
  const userMsg = events.find((event) => event.type === 'user.message');
  const prompt = userMsg?.type === 'user.message' ? userMsg.text.trim() : '';
  const reply = (await store.finalTextOf(run.id)).trim();
  const touched = new Set<string>();
  for (const event of events) {
    if ((event.type === 'tool.completed' || event.type === 'tool.reconciled') && event.files !== undefined) {
      for (const file of event.files) {
        if (file.access === 'write') touched.add(file.path);
      }
    }
  }
  return {
    prompt: prompt.slice(0, 600),
    reply: reply.slice(0, 800),
    files: [...touched],
    status: String(run.status),
  };
};

const buildCarriedTranscript = async (
  store: RuntimeStore,
  runs: readonly Run[],
  header: string,
  branchSummary: string | null,
): Promise<string | null> => {
  if (runs.length === 0 && (branchSummary === null || branchSummary.trim() === '')) return null;
  const sections: string[] = [header];
  for (let idx = 0; idx < runs.length; idx += 1) {
    const turn = await summarizeRunTurn(store, runs[idx]!);
    sections.push(
      [
        `### Turn ${idx + 1} (${runs[idx]!.id}, ${turn.status})`,
        `User: ${turn.prompt || '(empty)'}`,
        ...(turn.files.length === 0 ? [] : [`Files modified: ${turn.files.join(', ')}`]),
        `Assistant: ${turn.reply || '(no final reply)'}`,
      ].join('\n'),
    );
  }
  if (branchSummary !== null && branchSummary.trim() !== '') {
    sections.push(`### Dropped Branch Summary\n${branchSummary.trim()}`);
  }
  return sections.join('\n\n');
};

const buildBranchSummaryOfDropped = async (store: RuntimeStore, droppedRuns: readonly Run[]): Promise<string | null> => {
  if (droppedRuns.length === 0) return null;
  const lines: string[] = [
    `Condensed summary of ${droppedRuns.length} dropped exploratory turn(s) from the parent branch:`,
  ];
  for (const run of droppedRuns) {
    const turn = await summarizeRunTurn(store, run);
    const promptSnippet = turn.prompt.replace(/\s+/g, ' ').slice(0, 180);
    const replySnippet = turn.reply.replace(/\s+/g, ' ').slice(0, 240);
    const fileNote = turn.files.length > 0 ? ` [touched: ${turn.files.map((p) => path.basename(p)).join(', ')}]` : '';
    lines.push(`- Run ${run.id} (${turn.status})${fileNote}: asked "${promptSnippet}" -> ${replySnippet || 'no final output'}`);
  }
  return lines.join('\n').slice(0, BRANCH_SUMMARY_MAX_CHARS);
};

const cloneSessionFrom = (store: RuntimeStore, source: Session, nameOverride?: string | null): Session => {
  const permissionMode = knownValue(source.permissionMode, `permissionMode of session ${source.id}`);
  const outputStyle =
    source.outputStyle === null ? undefined : knownValue(source.outputStyle, `outputStyle of session ${source.id}`);
  return store.createSession({
    cwd: source.cwd,
    env: { ...source.env },
    permissionMode,
    model: source.model,
    name: nameOverride !== undefined ? nameOverride : source.name,
    ...(source.inboundPolicy === null || source.inboundPolicy === 'unknown' ? {} : { inboundPolicy: source.inboundPolicy }),
    ...(source.effort === null ? {} : { effort: source.effort }),
    ...(source.agentMode === null ? {} : { agentMode: source.agentMode }),
    ...(outputStyle === undefined ? {} : { outputStyle }),
    bypassAllowed: source.bypassAllowed,
    ...(source.sandboxNetwork === null ? {} : { sandboxNetwork: source.sandboxNetwork }),
    additionalDirectories: [...source.additionalDirectories],
    mcpServers: { ...source.mcpServers },
    carryWarningsFrom: source.id,
  });
};

type ParsedPorcelainWorktree = {
  path: string;
  head: string;
  branch: string | null;
  bare: boolean;
  detached: boolean;
};

export const parseGitWorktreePorcelain = (stdout: string): ParsedPorcelainWorktree[] => {
  const entries: ParsedPorcelainWorktree[] = [];
  const blocks = stdout.trim().split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.split('\n').map((line) => line.trim()).filter((line) => line !== '');
    if (lines.length === 0) continue;
    let wtPath = '';
    let head = '';
    let branch: string | null = null;
    let bare = false;
    let detached = false;
    for (const line of lines) {
      if (line.startsWith('worktree ')) wtPath = line.slice('worktree '.length).trim();
      else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length).trim();
      else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim();
        branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
      } else if (line === 'bare') bare = true;
      else if (line === 'detached') detached = true;
    }
    if (wtPath !== '') {
      entries.push({ path: wtPath, head, branch, bare, detached });
    }
  }
  return entries;
};

export const parsePsPgidRss = (stdout: string): Map<number, { pid: number; rssKb: number }> => {
  const byPgid = new Map<number, { pid: number; rssKb: number }>();
  for (const rawLine of stdout.split('\n')) {
    const trimmed = rawLine.trim();
    if (trimmed === '') continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3) continue;
    const pgid = Number(parts[0]);
    const pid = Number(parts[1]);
    const rssKb = Number(parts[2]);
    if (!Number.isInteger(pgid) || pgid <= 0 || !Number.isFinite(rssKb) || rssKb < 0) continue;
    const prev = byPgid.get(pgid);
    byPgid.set(pgid, {
      pid: prev === undefined ? (Number.isInteger(pid) ? pid : pgid) : Math.min(prev.pid, Number.isInteger(pid) ? pid : pgid),
      rssKb: (prev?.rssKb ?? 0) + rssKb,
    });
  }
  return byPgid;
};

export const createWorkflowService = (options: WorkflowServiceOptions): WorkflowService => {
  const { store, clock, timers, files, random, lock, notifier } = options;
  const execHost = options.execCommand ?? createHostExec(options.env ?? { PATH: MINIMAL_CHILD_PATH });
  let fallbackSovereignVerifier: SovereignDeclassifyVerifier | undefined;
  const oracleWarmups = new Map<string, Promise<void>>();
  const activeRecordsModel = (
    root: string,
    records: ReturnType<RuntimeStore['listActiveSessionRecords']>,
  ): string | undefined => {
    const match = records.find((r) => path.resolve(r.session.cwd) === path.resolve(root) && typeof r.session.model === 'string' && r.session.model !== '');
    if (match !== undefined) return match.session.model;
    const anyWithModel = records.find((r) => typeof r.session.model === 'string' && r.session.model !== '');
    return anyWithModel?.session.model;
  };

  const proofHistory = new Map<string, AppProofRecordView[]>();
  const priorStopGateViolationsByRunId = new Map<string, CodeGraphOracleViolationView[]>();
  type ForkLineageRecord = {
    readonly sessionId: string;
    readonly parentSessionId: string | null;
    readonly forkedAtTurn: number | null;
    readonly kind: 'root' | 'fork' | 'undo';
    readonly label: string;
    readonly createdAt: string;
  };
  const readForkLineage = async (cwd: string): Promise<ForkLineageRecord[]> => {
    const lineagePath = path.join(cwd, '.momonga', 'fork-lineage.json');
    const raw = await files.readTextFile(lineagePath).catch(() => null);
    if (raw === null) return [];
    try {
      const parsed = parseOutsideJson(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is ForkLineageRecord => isRecord(item) && typeof item['sessionId'] === 'string');
    } catch {
      return [];
    }
  };
  const recordForkLineage = async (cwd: string, entries: readonly ForkLineageRecord[]): Promise<void> => {
    const existing = await readForkLineage(cwd);
    const byId = new Map<string, ForkLineageRecord>();
    for (const item of existing) byId.set(item.sessionId, item);
    for (const item of entries) byId.set(item.sessionId, item);
    const ordered = [...byId.values()].slice(-200);
    const lineagePath = path.join(cwd, '.momonga', 'fork-lineage.json');
    await files.mkdir(path.dirname(lineagePath));
    await writeFileAtomically(files, random, lineagePath, `${JSON.stringify(ordered, null, 2)}\n`, { mode: 0o644, lock });
  };
  const buildBranchTree = (records: readonly ForkLineageRecord[]): WorkspaceBranchNodeView[] => {
    const byId = new Map<string, ForkLineageRecord>();
    const children = new Map<string | null, ForkLineageRecord[]>();
    for (const rec of records) byId.set(rec.sessionId, rec);
    for (const rec of records) {
      const parentKey = rec.parentSessionId !== null && byId.has(rec.parentSessionId) ? rec.parentSessionId : null;
      const list = children.get(parentKey) ?? [];
      list.push(rec);
      children.set(parentKey, list);
    }
    const out: WorkspaceBranchNodeView[] = [];
    const visited = new Set<string>();
    const visit = (parentKey: string | null, depth: number): void => {
      for (const node of children.get(parentKey) ?? []) {
        if (visited.has(node.sessionId)) continue;
        visited.add(node.sessionId);
        out.push({
          sessionId: node.sessionId,
          parentSessionId: node.parentSessionId,
          forkedAtTurn: node.forkedAtTurn,
          kind: node.kind,
          label: node.label,
          createdAt: node.createdAt,
          depth,
        });
        visit(node.sessionId, depth + 1);
      }
    };
    visit(null, 0);
    return out;
  };
  type RedoFileSnapshot = {
    readonly absPath: string;
    readonly rel: string;
    readonly preUndoBytes: Uint8Array;
    readonly postUndoSha256: string | null;
  };
  type RedoSnapshot = {
    readonly scope: SessionUndoRequest['scope'] extends infer _ ? 'messages' | 'files' | 'both' : never;
    readonly turns: number;
    readonly targetRunIds: string[];
    readonly preservedRunsCount: number;
    readonly sourceSessionId: string;
    readonly rewoundSessionId: string | null;
    readonly files: RedoFileSnapshot[];
  };
  const redoStackByCwd = new Map<string, RedoSnapshot[]>();
  const REDO_STACK_MAX = 20;
  const workspaceFileCache = new Map<
    string,
    { readonly mtimeMs: number; readonly size: number; readonly sha256: string; readonly content: string }
  >();

  const readCachedWorkspaceFile = async (
    absPath: string,
  ): Promise<{ readonly content: string; readonly sha256: string } | undefined> => {
    const stat = await files.stat(absPath).catch(() => undefined);
    if (stat === undefined || !stat.isFile() || stat.size > MAX_CODE_GRAPH_FILE_BYTES) return undefined;
    const cached = workspaceFileCache.get(absPath);
    if (cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      workspaceFileCache.delete(absPath);
      workspaceFileCache.set(absPath, cached);
      return { content: cached.content, sha256: cached.sha256 };
    }
    const content = await files.readTextFile(absPath).catch(() => undefined);
    if (content === undefined || content.includes('\u0000')) return undefined;
    const entry = { mtimeMs: stat.mtimeMs, size: stat.size, sha256: sha256Hex(content), content };
    if (workspaceFileCache.has(absPath)) workspaceFileCache.delete(absPath);
    workspaceFileCache.set(absPath, entry);
    while (workspaceFileCache.size > WORKSPACE_FILE_CACHE_MAX) {
      const oldest = workspaceFileCache.keys().next().value;
      if (oldest === undefined) break;
      workspaceFileCache.delete(oldest);
    }
    return { content: entry.content, sha256: entry.sha256 };
  };

  const requireRootSession = (sessionId: string): Session => {
    const session = store.getSession(sessionId);
    if (session === undefined) throw notFound(`session ${sessionId} does not exist`);
    if (store.rootSessionId(session.id) !== session.id) {
      throw conflict('child_session', `session ${session.id} belongs to a subagent run and takes no direct workflow requests`);
    }
    return session;
  };

  const gitRootOf = async (cwd: string, signal: AbortSignal): Promise<string> => {
    const res = await execHost('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { signal }).catch(() => undefined);
    if (res === undefined || res.exitCode !== 0 || res.stdout.trim() === '') {
      throw invalidRequest(`Folder ${cwd} is not inside a git worktree.`, 'cwd');
    }
    return res.stdout.trim();
  };

  type MutatedFileStep = {
    path: string;
    postSha256?: string;
    hunks?: DiffHunk[];
    diffOmitted?: string;
    createdFile: boolean;
  };

  const collectMutatedSteps = (targetRuns: readonly Run[], afterSeq = 0): Map<string, MutatedFileStep[]> => {
    const stepsByFile = new Map<string, MutatedFileStep[]>();
    for (const run of targetRuns) {
      const events = store.readRunEvents(run.id, afterSeq, 2000);
      for (const event of events) {
        if (event.seq <= afterSeq) continue;
        if (event.type !== 'tool.completed' && event.type !== 'tool.reconciled') continue;
        if (event.type === 'tool.completed' && event.status !== 'completed') continue;
        if (event.type === 'tool.reconciled' && event.outcome !== 'already_applied') continue;
        const writeFiles = (event.files ?? []).filter((f) => f.access === 'write');
        for (const wf of writeFiles) {
          const list = stepsByFile.get(wf.path) ?? [];
          list.push({
            path: wf.path,
            ...(wf.sha256 === undefined ? {} : { postSha256: wf.sha256 }),
            ...(event.hunks === undefined ? {} : { hunks: event.hunks }),
            ...(event.diffOmitted === undefined ? {} : { diffOmitted: event.diffOmitted }),
            createdFile: event.output.startsWith('Created '),
          });
          stepsByFile.set(wf.path, list);
        }
      }
    }
    return stepsByFile;
  };

  const revertMutatedSteps = async (
    cwd: string,
    stepsByFile: ReadonlyMap<string, readonly MutatedFileStep[]>,
    dryRun: boolean,
    signal: AbortSignal,
  ): Promise<{ results: UndoRevertedFile[]; redoFiles: RedoFileSnapshot[] }> => {
    const results: UndoRevertedFile[] = [];
    const redoFiles: RedoFileSnapshot[] = [];
    for (const [filePath, steps] of stepsByFile) {
      if (!isPathWithin(cwd, filePath)) continue;
      const rel = path.relative(cwd, filePath);
      const latestStep = steps.at(-1)!;
      const diskBytes = await files.readFile(filePath).catch(() => undefined);
      if (diskBytes === undefined) {
        results.push({ path: rel, action: 'skipped', reason: 'file is already absent on disk' });
        continue;
      }
      if (latestStep.postSha256 !== undefined && sha256Hex(diskBytes) !== latestStep.postSha256) {
        results.push({ path: rel, action: 'skipped', reason: 'modified after the run completed' });
        continue;
      }

      const firstStep = steps[0]!;
      const headCheck = await execHost('git', ['-C', cwd, 'cat-file', '-e', `HEAD:${rel.split(path.sep).join('/')}`], { signal }).catch(() => undefined);
      const existsInHead = headCheck !== undefined && headCheck.exitCode === 0;

      if (firstStep.createdFile && !existsInHead) {
        if (!dryRun) {
          await files.rm(filePath).catch(() => undefined);
          redoFiles.push({ absPath: filePath, rel, preUndoBytes: diskBytes, postUndoSha256: null });
        }
        results.push({ path: rel, action: 'removed' });
        continue;
      }

      let restoredText: string | undefined = new TextDecoder('utf-8').decode(diskBytes);
      let allHunksReversible = true;
      for (const step of [...steps].reverse()) {
        if (step.hunks === undefined || step.diffOmitted !== undefined || restoredText === undefined) {
          allHunksReversible = false;
          break;
        }
        restoredText = applyReverseHunks(restoredText, step.hunks);
        if (restoredText === undefined) {
          allHunksReversible = false;
          break;
        }
      }

      if (allHunksReversible && restoredText !== undefined) {
        if (!dryRun) {
          await writeFileAtomically(files, random, filePath, restoredText, { mode: 0o644, lock });
          redoFiles.push({
            absPath: filePath,
            rel,
            preUndoBytes: diskBytes,
            postUndoSha256: sha256Hex(Buffer.from(restoredText, 'utf8')),
          });
        }
        results.push({ path: rel, action: 'restored' });
        continue;
      }

      if (existsInHead) {
        const gitShow = await execHost('git', ['-C', cwd, 'show', `HEAD:${rel.split(path.sep).join('/')}`], { signal }).catch(() => undefined);
        if (gitShow !== undefined && gitShow.exitCode === 0) {
          if (!dryRun) {
            await writeFileAtomically(files, random, filePath, gitShow.stdout, { mode: 0o644, lock });
            redoFiles.push({
              absPath: filePath,
              rel,
              preUndoBytes: diskBytes,
              postUndoSha256: sha256Hex(Buffer.from(gitShow.stdout, 'utf8')),
            });
          }
          results.push({ path: rel, action: 'restored', reason: 'restored from git HEAD' });
          continue;
        }
      }

      results.push({ path: rel, action: 'skipped', reason: 'no reversible diff hunk or git HEAD baseline' });
    }
    return { results, redoFiles };
  };

  const revertMutatedFilesOfRuns = async (
    cwd: string,
    targetRuns: readonly Run[],
    dryRun: boolean,
    signal: AbortSignal,
    afterSeq = 0,
  ): Promise<{ results: UndoRevertedFile[]; redoFiles: RedoFileSnapshot[] }> => {
    const stepsByFile = collectMutatedSteps(targetRuns, afterSeq);
    return revertMutatedSteps(cwd, stepsByFile, dryRun, signal);
  };

  const undoSession: WorkflowService['undoSession'] = async (sessionId, request, signal) => {
    const session = requireRootSession(sessionId);
    if (store.userShell.runActive(session.id)) {
      throw conflict('run_active', 'A run of this session is active; wait for it to finish or cancel it before undoing.');
    }
    const dryRun = request.dryRun === true;
    if (request.redo === true) {
      const stack = redoStackByCwd.get(session.cwd) ?? [];
      const snapshot = dryRun ? stack.at(-1) : stack.pop();
      if (snapshot === undefined) {
        return {
          dryRun,
          scope: request.scope ?? 'both',
          turns: 0,
          targetRunIds: [],
          preservedRunsCount: 0,
          revertedFiles: [],
          newSessionId: null,
          summary: 'Nothing to redo in this folder.',
        };
      }
      const restoredFiles: UndoRevertedFile[] = [];
      if (snapshot.scope === 'files' || snapshot.scope === 'both') {
        for (const entry of snapshot.files) {
          if (!isPathWithin(session.cwd, entry.absPath)) continue;
          const diskBytes = await files.readFile(entry.absPath).catch(() => undefined);
          if (entry.postUndoSha256 === null) {
            if (diskBytes !== undefined) {
              restoredFiles.push({ path: entry.rel, action: 'skipped', reason: 'file was recreated after undo' });
              continue;
            }
          } else if (diskBytes === undefined || sha256Hex(diskBytes) !== entry.postUndoSha256) {
            restoredFiles.push({ path: entry.rel, action: 'skipped', reason: 'modified after undo' });
            continue;
          }
          if (!dryRun) {
            await files.mkdir(path.dirname(entry.absPath));
            await writeFileAtomically(files, random, entry.absPath, Buffer.from(entry.preUndoBytes).toString('utf8'), { mode: 0o644, lock });
          }
          restoredFiles.push({ path: entry.rel, action: 'restored' });
        }
      }
      const redoSessionId =
        snapshot.scope === 'messages' || snapshot.scope === 'both' ? snapshot.sourceSessionId : null;
      const restoredCount = restoredFiles.filter((f) => f.action === 'restored').length;
      const skippedCount = restoredFiles.filter((f) => f.action === 'skipped').length;
      return {
        dryRun,
        scope: snapshot.scope,
        turns: snapshot.turns,
        targetRunIds: snapshot.targetRunIds,
        preservedRunsCount: snapshot.preservedRunsCount,
        revertedFiles: restoredFiles,
        newSessionId: dryRun ? null : redoSessionId,
        summary: [
          `${dryRun ? '[dry-run] Would redo' : 'Redid'} ${snapshot.turns} turn(s) (scope=${snapshot.scope}).`,
          ...(snapshot.scope === 'messages'
            ? []
            : [`Workspace files: ${restoredCount} restored${skippedCount > 0 ? `, ${skippedCount} skipped` : ''}.`]),
          ...(dryRun || redoSessionId === null ? [] : [`Restored session: ${redoSessionId}.`]),
        ].join(' '),
      };
    }

    const turns = request.turns ?? 1;
    const scope = request.scope ?? 'both';
    const allRuns = store.listRuns(session.id).filter((run) => readCompactPin(run.pins) === undefined);
    if (allRuns.length === 0) {
      return {
        dryRun,
        scope,
        turns,
        targetRunIds: [],
        preservedRunsCount: 0,
        revertedFiles: [],
        newSessionId: null,
        summary: 'Session has no completed turns to undo.',
      };
    }
    const cutIndex = Math.max(0, allRuns.length - turns);
    const preservedRuns = allRuns.slice(0, cutIndex);
    const targetRuns = allRuns.slice(cutIndex);
    const revertDirtyTrackedFiles = async (
      cwd: string,
      dryRun: boolean,
      sig: AbortSignal,
    ): Promise<{ results: UndoRevertedFile[]; redoFiles: RedoFileSnapshot[] }> => {
      const results: UndoRevertedFile[] = [];
      const redoFiles: RedoFileSnapshot[] = [];
      const statusRes = await execHost('git', ['-C', cwd, 'status', '--porcelain=v1'], { signal: sig }).catch(() => undefined);
      if (statusRes === undefined || statusRes.exitCode !== 0 || statusRes.stdout.trim() === '') {
        return { results, redoFiles };
      }
      for (const rawLine of statusRes.stdout.split('\n')) {
        if (rawLine.length < 4) continue;
        const xy = rawLine.slice(0, 2);
        if (xy === '??') continue;
        const rel = rawLine.slice(3).trim().split(' -> ').at(-1) ?? '';
        if (rel === '' || rel.startsWith('.momonga/')) continue;
        const absPath = path.resolve(cwd, rel);
        if (!isPathWithin(cwd, absPath)) continue;
        const gitShow = await execHost('git', ['-C', cwd, 'show', `HEAD:${rel.split(path.sep).join('/')}`], { signal: sig }).catch(() => undefined);
        if (gitShow === undefined || gitShow.exitCode !== 0) continue;
        const diskBytes = await files.readFile(absPath).catch(() => undefined);
        if (!dryRun) {
          await writeFileAtomically(files, random, absPath, gitShow.stdout, { mode: 0o644, lock });
          if (diskBytes !== undefined) {
            redoFiles.push({
              absPath,
              rel,
              preUndoBytes: diskBytes,
              postUndoSha256: sha256Hex(Buffer.from(gitShow.stdout, 'utf8')),
            });
          }
        }
        results.push({ path: rel, action: 'restored', reason: 'restored Bash-modified tracked file from git HEAD' });
      }
      return { results, redoFiles };
    };

    const runHadBashCall = (runs: readonly Run[]): boolean =>
      runs.some((run) =>
        store
          .readRunEvents(run.id, 0, 2000)
          .some((ev) => (ev.type === 'tool.call' && ev.name === 'Bash') || (ev.type === 'tool.completed' && 'output' in ev && false)),
      );

    let revertedOutcome =
      scope === 'files' || scope === 'both'
        ? await revertMutatedFilesOfRuns(session.cwd, targetRuns, dryRun, signal)
        : { results: [] as UndoRevertedFile[], redoFiles: [] as RedoFileSnapshot[] };
    if ((scope === 'files' || scope === 'both') && revertedOutcome.results.length === 0 && runHadBashCall(targetRuns)) {
      revertedOutcome = await revertDirtyTrackedFiles(session.cwd, dryRun, signal);
    }
    const revertedFiles = revertedOutcome.results;

    let newSessionId: string | null = null;
    if (!dryRun && (scope === 'messages' || scope === 'both')) {
      const rewound = cloneSessionFrom(store, session);
      const carried = await buildCarriedTranscript(
        store,
        preservedRuns,
        `Rewound from session ${session.id} (undid ${targetRuns.length} turn(s); PoEM ledger preserved in original session):`,
        null,
      );
      if (carried !== null) {
        store.sessionFacts.addPendingContext(rewound.id, { event: 'SessionStart', text: carried });
      }
      newSessionId = rewound.id;
    }

    if (!dryRun && (revertedOutcome.redoFiles.length > 0 || newSessionId !== null)) {
      const existingStack = redoStackByCwd.get(session.cwd) ?? [];
      existingStack.push({
        scope,
        turns: targetRuns.length,
        targetRunIds: targetRuns.map((r) => r.id),
        preservedRunsCount: preservedRuns.length,
        sourceSessionId: session.id,
        rewoundSessionId: newSessionId,
        files: revertedOutcome.redoFiles,
      });
      if (existingStack.length > REDO_STACK_MAX) existingStack.shift();
      redoStackByCwd.set(session.cwd, existingStack);
    }
    if (!dryRun && newSessionId !== null) {
      const nowIso = new Date(clock.now()).toISOString();
      await recordForkLineage(session.cwd, [
        {
          sessionId: session.id,
          parentSessionId: null,
          forkedAtTurn: null,
          kind: 'root',
          label: session.name ?? session.id,
          createdAt: nowIso,
        },
        {
          sessionId: newSessionId,
          parentSessionId: session.id,
          forkedAtTurn: preservedRuns.length,
          kind: 'undo',
          label: `undo-${preservedRuns.length}t`,
          createdAt: nowIso,
        },
      ]).catch(() => undefined);
    }

    const restoredCount = revertedFiles.filter((f) => f.action === 'restored' || f.action === 'removed').length;
    const skippedCount = revertedFiles.filter((f) => f.action === 'skipped').length;
    const summaryParts = [
      `${dryRun ? '[dry-run] Would undo' : 'Undid'} ${targetRuns.length} turn(s) (scope=${scope}, preserved=${preservedRuns.length}).`,
      ...(scope === 'messages'
        ? []
        : [`Workspace files: ${restoredCount} reverted${skippedCount > 0 ? `, ${skippedCount} skipped` : ''}.`]),
      ...(newSessionId === null ? [] : [`Continuation session: ${newSessionId}.`]),
    ];
    return {
      dryRun,
      scope,
      turns,
      targetRunIds: targetRuns.map((r) => r.id),
      preservedRunsCount: preservedRuns.length,
      revertedFiles,
      newSessionId,
      summary: summaryParts.join(' '),
    };
  };

  const forkSession: WorkflowService['forkSession'] = async (sessionId, request, signal) => {
    signal.throwIfAborted();
    const session = requireRootSession(sessionId);
    const dryRun = request.dryRun === true;
    const summarizeDropped = request.summarizeDropped !== false;
    const allRuns = store.listRuns(session.id).filter((run) => readCompactPin(run.pins) === undefined);

    let keepCount = allRuns.length;
    if (request.fromRunId !== undefined) {
      const idx = allRuns.findIndex((run) => run.id === request.fromRunId);
      if (idx === -1) {
        throw notFound(`Run ${request.fromRunId} was not found in session ${session.id}.`);
      }
      keepCount = idx + 1;
    } else if (request.keepTurns !== undefined) {
      keepCount = Math.min(allRuns.length, Math.max(0, request.keepTurns));
    }

    const keptRuns = allRuns.slice(0, keepCount);
    const droppedRuns = allRuns.slice(keepCount);
    const branchSummary = summarizeDropped ? await buildBranchSummaryOfDropped(store, droppedRuns) : null;

    let forkedSessionId: string | null = null;
    if (!dryRun) {
      const forkName = request.name ?? (session.name ? `${session.name} (fork)` : `fork-${session.id.slice(-6)}`);
      const forked = cloneSessionFrom(store, session, forkName.slice(0, 80));
      const carried = await buildCarriedTranscript(
        store,
        keptRuns,
        `Forked from session ${session.id} after ${keptRuns.length} turn(s):`,
        branchSummary,
      );
      if (carried !== null) {
        store.sessionFacts.addPendingContext(forked.id, { event: 'SessionStart', text: carried });
      }
      forkedSessionId = forked.id;
      const nowIso = new Date(clock.now()).toISOString();
      await recordForkLineage(session.cwd, [
        {
          sessionId: session.id,
          parentSessionId: null,
          forkedAtTurn: null,
          kind: 'root',
          label: session.name ?? session.id,
          createdAt: nowIso,
        },
        {
          sessionId: forked.id,
          parentSessionId: session.id,
          forkedAtTurn: keptRuns.length,
          kind: 'fork',
          label: forkName.slice(0, 80),
          createdAt: nowIso,
        },
      ]).catch(() => undefined);
    }

    let revertedFiles: UndoRevertedFile[] | undefined;
    if (request.restoreFiles === true && droppedRuns.length > 0) {
      const revertedOutcome = await revertMutatedFilesOfRuns(session.cwd, droppedRuns, dryRun, signal);
      revertedFiles = revertedOutcome.results;
      if (!dryRun && revertedOutcome.redoFiles.length > 0) {
        const existingStack = redoStackByCwd.get(session.cwd) ?? [];
        existingStack.push({
          scope: 'files',
          turns: droppedRuns.length,
          targetRunIds: droppedRuns.map((r) => r.id),
          preservedRunsCount: keptRuns.length,
          sourceSessionId: session.id,
          rewoundSessionId: forkedSessionId,
          files: revertedOutcome.redoFiles,
        });
        if (existingStack.length > REDO_STACK_MAX) existingStack.shift();
        redoStackByCwd.set(session.cwd, existingStack);
      }
    }

    const revertedNote =
      revertedFiles !== undefined && revertedFiles.length > 0
        ? `, reverted ${revertedFiles.filter((f) => f.action === 'restored' || f.action === 'removed').length} file(s)`
        : '';
    const summary = `${dryRun ? '[dry-run] Fork preview' : `Created forked session ${forkedSessionId}`}: kept ${keptRuns.length} turn(s), dropped ${droppedRuns.length} turn(s)${branchSummary !== null ? ' (with branch summary)' : ''}${revertedNote}.`;
    return {
      dryRun,
      sourceSessionId: session.id,
      forkedSessionId,
      keptRunsCount: keptRuns.length,
      droppedRunsCount: droppedRuns.length,
      branchSummary,
      ...(revertedFiles === undefined ? {} : { revertedFiles }),
      summary,
    };
  };

  const lookupOpenPullRequestsByBranch = async (
    root: string,
    branches: readonly string[],
    signal: AbortSignal,
  ): Promise<Map<string, WorktreePullRequestView>> => {
    const byBranch = new Map<string, WorktreePullRequestView>();
    if (branches.length === 0 || options.forgeLookup === undefined) return byBranch;
    const remoteRes = await execHost('git', ['-C', root, 'remote', 'get-url', 'origin'], { signal }).catch(() => undefined);
    const remoteUrl = remoteRes?.exitCode === 0 ? remoteRes.stdout.trim() : '';
    if (remoteUrl === '') return byBranch;

    const httpsMatch = /^https?:\/\/([^/]+)\/([^/]+\/[^/]+?)(?:\.git)?$/.exec(remoteUrl);
    const sshMatch = /^[^@]+@([^:]+):([^/]+\/[^/]+?)(?:\.git)?$/.exec(remoteUrl);
    const host = httpsMatch?.[1] ?? sshMatch?.[1];
    if (host === undefined) return byBranch;

    const configuredForge = options.forgeLookup.forges().find((f) => f.hosts.includes(host));
    const access = options.forgeLookup.forgeAccess?.();
    if (configuredForge === undefined || access === undefined) return byBranch;

    for (const branch of branches.slice(0, 12)) {
      try {
        const answer = await access.request({
          remoteUrl,
          operation: 'listPullRequests',
          args: { head: branch },
          signal,
          boundMs: WORKTREE_PR_LOOKUP_BOUND_MS,
        });
        const first = answer.items[0];
        if (first !== undefined && isRecord(first)) {
          const num = Number(first['number']);
          const url = typeof first['url'] === 'string' ? first['url'] : '';
          const state = typeof first['state'] === 'string' ? first['state'] : 'open';
          const title = typeof first['title'] === 'string' ? first['title'] : branch;
          if (Number.isInteger(num) && num > 0 && url !== '') {
            byBranch.set(branch, { number: num, state, title, url });
          }
        }
      } catch {
        // Best-effort PR rollup; offline or unauthenticated environments simply omit PR badges.
      }
    }
    return byBranch;
  };

  const listWorktreeEntries = async (
    root: string,
    includePullRequests: boolean,
    signal: AbortSignal,
  ): Promise<WorktreeEntryView[]> => {
    const listed = await execHost('git', ['-C', root, 'worktree', 'list', '--porcelain'], { signal });
    if (listed.exitCode !== 0) {
      throw invalidRequest(`git worktree list failed: ${listed.stderr.trim() || listed.stdout.trim()}`, 'action');
    }
    const parsed = parseGitWorktreePorcelain(listed.stdout);
    const managedRoot = path.join(root, '.momonga', 'worktrees');
    const activeRecords = store.listActiveSessionRecords(notifier.watchedSessionIds());
    const candidateBranches = parsed
      .map((wt) => wt.branch)
      .filter((branch): branch is string => branch !== null && branch !== 'main' && branch !== 'master');
    const prByBranch = includePullRequests ? await lookupOpenPullRequestsByBranch(root, candidateBranches, signal) : new Map<string, WorktreePullRequestView>();

    const entries: WorktreeEntryView[] = [];
    for (const wt of parsed) {
      const statusRes = wt.bare
        ? undefined
        : await execHost('git', ['-C', wt.path, 'status', '--porcelain'], { signal }).catch(() => undefined);
      const dirty = statusRes !== undefined && statusRes.exitCode === 0 && statusRes.stdout.trim() !== '';
      const activeSessionIds = activeRecords
        .filter((rec) => path.resolve(rec.session.cwd) === path.resolve(wt.path))
        .map((rec) => rec.session.id);
      let activeRunStatus: string | null = null;
      if (typeof store.listRuns === 'function') {
        for (const sid of activeSessionIds) {
          const runs = store.listRuns(sid);
          const latestRun = runs[runs.length - 1];
          if (latestRun !== undefined) {
            activeRunStatus = latestRun.status;
            if (latestRun.status === 'RUNNING' || latestRun.status === 'QUEUED') break;
          }
        }
      }
      const pr = wt.branch !== null ? (prByBranch.get(wt.branch) ?? null) : null;
      entries.push({
        path: wt.path,
        branch: wt.branch,
        head: wt.head,
        bare: wt.bare,
        detached: wt.detached,
        dirty,
        managed: isPathWithin(managedRoot, wt.path) && path.resolve(wt.path) !== path.resolve(managedRoot),
        activeSessionIds,
        activeRunStatus,
        ...(includePullRequests ? { pr } : {}),
      });
    }
    return entries;
  };

  const manageWorktree: WorkflowService['manageWorktree'] = async (cwd, request, signal) => {
    const root = await gitRootOf(cwd, signal);
    const includePr = request.includePullRequests !== false;

    if (request.action === 'list') {
      const worktrees = await listWorktreeEntries(root, includePr, signal);
      return {
        action: 'list',
        root,
        worktrees,
        summary: `${worktrees.length} worktree(s) in ${root}.`,
      };
    }

    if (request.action === 'run') {
      const rawName = (request.name ?? '').trim();
      const prompt = (request.prompt ?? '').trim();
      if (rawName === '' || !/^[A-Za-z0-9._/-]+$/.test(rawName) || rawName.includes('..') || rawName.startsWith('-')) {
        throw invalidRequest('Invalid worktree lane name for run.', 'name');
      }
      if (prompt === '') {
        throw invalidRequest('prompt is required for worktree action run.', 'prompt');
      }
      const slug = rawName.replace(/\//g, '-');
      const targetDir = path.join(root, '.momonga', 'worktrees', slug);
      const branchName = rawName.includes('/') ? rawName : `momonga/${rawName}`;
      const existingEntries = await listWorktreeEntries(root, false, signal);
      const existingLane = existingEntries.find((wt) => path.resolve(wt.path) === path.resolve(targetDir) || wt.branch === branchName);
      if (existingLane === undefined) {
        await files.mkdir(path.dirname(targetDir));
        const baseRef = request.baseRef?.trim() || 'HEAD';
        const checkBranch = await execHost('git', ['-C', root, 'show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], { signal });
        const addArgs =
          checkBranch.exitCode === 0
            ? ['-C', root, 'worktree', 'add', targetDir, branchName]
            : ['-C', root, 'worktree', 'add', '-b', branchName, targetDir, baseRef];
        const addRes = await execHost('git', addArgs, { signal });
        if (addRes.exitCode !== 0) {
          throw invalidRequest(`git worktree add failed: ${addRes.stderr.trim() || addRes.stdout.trim()}`, 'name');
        }
      }
      const lanePath = existingLane?.path ?? targetDir;
      let laneSessionId: string | undefined;
      let laneRunId: string | undefined;
      const existingModel =
        activeRecordsModel(root, store.listActiveSessionRecords(notifier.watchedSessionIds())) ??
        'default';
      if (typeof store.createSession === 'function') {
        const laneSession = store.createSession({
          cwd: lanePath,
          env: {},
          permissionMode: 'acceptEdits',
          model: existingModel,
          name: `lane:${rawName}`.slice(0, 80),
          bypassAllowed: false,
          additionalDirectories: [],
          mcpServers: {},
        });
        laneSessionId = laneSession.id;
        if (typeof store.createRunAndEnqueue === 'function') {
          const enqueued = await store.createRunAndEnqueue(laneSession.id, {
            input: prompt,
            timeoutMs: options.defaults.runTimeoutMs,
            limits: options.defaults.limits,
            pins: {},
            history: 'inherit',
          });
          if (enqueued.kind === 'created') {
            laneRunId = enqueued.run.id;
          }
        } else if (store.sessionFacts !== undefined) {
          store.sessionFacts.addPendingContext(laneSession.id, { event: 'SessionStart', text: prompt });
        }
      }
      const worktrees = await listWorktreeEntries(root, includePr, signal);
      return {
        action: 'run',
        root,
        createdPath: lanePath,
        ...(laneSessionId === undefined ? {} : { laneSessionId }),
        ...(laneRunId === undefined ? {} : { laneRunId }),
        worktrees,
        summary: `Dispatched parallel lane ${branchName}${laneRunId === undefined ? '' : ` (run ${laneRunId})`} at ${lanePath}.`,
      };
    }

    if (request.action === 'create') {
      const rawName = (request.name ?? '').trim();
      if (rawName === '' || !/^[A-Za-z0-9._/-]+$/.test(rawName) || rawName.includes('..') || rawName.startsWith('-')) {
        throw invalidRequest('Invalid worktree name: use letters, digits, dots, underscores, slashes, or hyphens.', 'name');
      }
      const slug = rawName.replace(/\//g, '-');
      const targetDir = path.join(root, '.momonga', 'worktrees', slug);
      await files.mkdir(path.dirname(targetDir));
      const branchName = rawName.includes('/') ? rawName : `momonga/${rawName}`;
      const baseRef = request.baseRef?.trim() || 'HEAD';
      const checkBranch = await execHost('git', ['-C', root, 'show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], { signal });
      const args =
        checkBranch.exitCode === 0
          ? ['-C', root, 'worktree', 'add', targetDir, branchName]
          : ['-C', root, 'worktree', 'add', '-b', branchName, targetDir, baseRef];
      const addRes = await execHost('git', args, { signal });
      if (addRes.exitCode !== 0) {
        throw invalidRequest(`git worktree add failed: ${addRes.stderr.trim() || addRes.stdout.trim()}`, 'name');
      }
      const worktrees = await listWorktreeEntries(root, includePr, signal);
      return {
        action: 'create',
        root,
        createdPath: targetDir,
        worktrees,
        summary: `Created worktree ${targetDir} on branch ${branchName}.`,
      };
    }

    if (request.action === 'remove') {
      const rawTarget = (request.path ?? '').trim();
      if (rawTarget === '') throw invalidRequest('Worktree path or slug is required for remove.', 'path');
      const candidateManaged = path.join(root, '.momonga', 'worktrees', rawTarget);
      const existingEntries = await listWorktreeEntries(root, false, signal);
      const matched =
        existingEntries.find((wt) => path.resolve(wt.path) === path.resolve(cwd, rawTarget)) ??
        existingEntries.find((wt) => path.resolve(wt.path) === path.resolve(candidateManaged)) ??
        existingEntries.find((wt) => wt.branch === rawTarget || wt.branch === `momonga/${rawTarget}`);
      if (matched === undefined) {
        throw notFound(`Worktree matching ${JSON.stringify(rawTarget)} was not found.`);
      }
      if (path.resolve(matched.path) === path.resolve(root)) {
        throw invalidRequest('Refusing to remove the primary repository worktree.', 'path');
      }
      if (matched.dirty && request.force !== true) {
        throw new ApiError({ status: 409, type: 'conflict', code: 'worktree_dirty', message: `Worktree ${matched.path} has uncommitted changes; pass force to remove it.` });
      }
      const rmArgs = ['-C', root, 'worktree', 'remove', ...(request.force === true ? ['--force'] : []), matched.path];
      const rmRes = await execHost('git', rmArgs, { signal });
      if (rmRes.exitCode !== 0) {
        throw invalidRequest(`git worktree remove failed: ${rmRes.stderr.trim() || rmRes.stdout.trim()}`, 'path');
      }
      const worktrees = await listWorktreeEntries(root, includePr, signal);
      return {
        action: 'remove',
        root,
        removedPath: matched.path,
        worktrees,
        summary: `Removed worktree ${matched.path}.`,
      };
    }

    if (request.action === 'compare') {
      const worktrees = await listWorktreeEntries(root, includePr, signal);
      const enriched: WorktreeEntryView[] = [];
      for (const wt of worktrees) {
        if (wt.bare) {
          enriched.push(wt);
          continue;
        }
        const statusRes = await execHost('git', ['-C', wt.path, 'status', '--porcelain=v1'], { signal }).catch(() => undefined);
        const changedPaths =
          statusRes !== undefined && statusRes.exitCode === 0 && statusRes.stdout.trim() !== ''
            ? statusRes.stdout
                .split('\n')
                .filter((line) => line.length >= 4)
                .map((line) => {
                  const rawPath = line.slice(3).trim();
                  const arrowIdx = rawPath.indexOf(' -> ');
                  return normalizeGraphPath(arrowIdx >= 0 ? rawPath.slice(arrowIdx + 4) : rawPath);
                })
                .filter((p) => p !== '' && !p.startsWith('.momonga/'))
            : [];
        const isRoot = path.resolve(wt.path) === path.resolve(root);
        const diffTargetArgs =
          !isRoot && wt.branch !== null
            ? ['-C', root, 'diff', '--unified=2', `HEAD...${wt.branch}`]
            : ['-C', wt.path, 'diff', '--unified=2', 'HEAD'];
        const diffRes = await execHost('git', diffTargetArgs, { signal }).catch(() => undefined);
        const rawDiff = diffRes !== undefined && diffRes.exitCode === 0 ? diffRes.stdout : '';
        const { addedLines, removedLines } = countDiffStats(rawDiff);
        const wtFilesRes = !isRoot && wt.branch !== null
          ? await execHost('git', ['-C', root, 'diff', '--name-only', `HEAD...${wt.branch}`], { signal }).catch(() => undefined)
          : undefined;
        const branchPaths =
          wtFilesRes !== undefined && wtFilesRes.exitCode === 0 && wtFilesRes.stdout.trim() !== ''
            ? wtFilesRes.stdout
                .split('\n')
                .map((p) => p.trim())
                .filter((p) => p !== '')
                .map((p) => normalizeGraphPath(p))
                .filter((p) => p !== '' && p !== '.' && !p.startsWith('.momonga/'))
            : [];
        const uniqueChanged = [...new Set([...changedPaths, ...branchPaths])];
        let referencingCallersCount = 0;
        if (uniqueChanged.length > 0) {
          const laneFiles = await collectWorkspaceSourceMap(wt.path, ORACLE_WORKSPACE_MAX_FILES, signal).catch(() => ({} as Record<string, string>));
          const baselineRoot = !isRoot && wt.branch !== null ? root : wt.path;
          const callers = new Set<string>();
          for (const relPath of uniqueChanged.slice(0, 12)) {
            if (detectCodeGraphLanguage(relPath) === undefined) continue;
            const postContent = laneFiles[relPath] ?? null;
            if (postContent === null) continue;
            const showRes = await execHost('git', ['-C', baselineRoot, 'show', `HEAD:${relPath}`], { signal }).catch(() => undefined);
            const preContent = showRes !== undefined && showRes.exitCode === 0 ? showRes.stdout : null;
            const br = await inspectSingleFileBlastRadius({
              relPath,
              preContent,
              postContent,
              loadWorkspaceAndRules: async () => ({ workspaceFiles: laneFiles, activeRules: [] }),
            }).catch(() => null);
            for (const c of br?.referencingCallers ?? []) callers.add(c);
          }
          referencingCallersCount = callers.size;
        }
        const wtProof = proofsFor(wt.path)[0];
        enriched.push({
          ...wt,
          changedFilesCount: uniqueChanged.length,
          addedLines,
          removedLines,
          referencingCallersCount,
          proofPassed: wtProof === undefined ? null : wtProof.passed,
          proofSummary: wtProof === undefined ? null : wtProof.summary,
          diffPreview: truncateDiff(rawDiff).slice(0, 4000),
        });
      }
      return {
        action: 'compare',
        root,
        worktrees: enriched,
        summary: `Compared ${enriched.length} worktree lane(s) in ${root}.`,
      };
    }

    if (request.action === 'apply') {
      const rawTarget = (request.path ?? request.name ?? '').trim();
      if (rawTarget === '') throw invalidRequest('Worktree path, slug, or branch is required for apply.', 'path');
      const existingEntries = await listWorktreeEntries(root, false, signal);
      const candidateManaged = path.join(root, '.momonga', 'worktrees', rawTarget);
      const matched =
        existingEntries.find((wt) => path.resolve(wt.path) === path.resolve(cwd, rawTarget)) ??
        existingEntries.find((wt) => path.resolve(wt.path) === path.resolve(candidateManaged)) ??
        existingEntries.find((wt) => wt.branch === rawTarget || wt.branch === `momonga/${rawTarget}`);
      if (matched === undefined || matched.branch === null) {
        throw notFound(`Worktree branch matching ${JSON.stringify(rawTarget)} was not found.`);
      }
      if (path.resolve(matched.path) === path.resolve(root)) {
        throw invalidRequest('Refusing to apply the primary repository worktree onto itself.', 'path');
      }
      const dryRun = request.dryRun === true;
      const mergeTree = await execHost('git', ['-C', root, 'merge-tree', '--write-tree', '--name-only', 'HEAD', matched.branch], { signal }).catch(() => undefined);
      if (mergeTree !== undefined && mergeTree.exitCode !== 0) {
        const conflictedFiles = mergeTree.stdout
          .split('\n')
          .slice(1)
          .map((line) => line.trim())
          .filter((line) => line !== '' && !line.startsWith('Auto-merging ') && !line.startsWith('CONFLICT'));
        if (dryRun) {
          return {
            action: 'apply',
            root,
            dryRun: true,
            appliedBranch: matched.branch,
            conflictedFiles,
            worktrees: existingEntries,
            summary: `[dry-run] Merging ${matched.branch} would conflict on ${conflictedFiles.length} file(s).`,
          };
        }
        throw new ApiError({ status: 409, type: 'conflict', code: 'worktree_conflict', message: `Cannot apply ${matched.branch}: merge conflict on ${conflictedFiles.join(', ') || 'working files'}.` });
      }
      if (dryRun) {
        return {
          action: 'apply',
          root,
          dryRun: true,
          appliedBranch: matched.branch,
          conflictedFiles: [],
          worktrees: existingEntries,
          summary: `[dry-run] Branch ${matched.branch} merges cleanly into HEAD.`,
        };
      }
      const rootStatus = await execHost('git', ['-C', root, 'status', '--porcelain=v1'], { signal });
      const rootDirty =
        rootStatus.exitCode === 0 &&
        rootStatus.stdout.split('\n').some((line) => {
          if (line.trim() === '') return false;
          if (!line.startsWith('?? ')) return true;
          const rawEntry = line.slice(3).trim();
          const entry = rawEntry.startsWith('"') && rawEntry.endsWith('"') ? rawEntry.slice(1, -1) : rawEntry;
          return entry !== '.momonga' && entry !== '.momonga/' && !entry.startsWith('.momonga/');
        });
      if (rootDirty) {
        throw new ApiError({ status: 409, type: 'conflict', code: 'root_dirty', message: 'Primary worktree has uncommitted changes; commit or undo before applying a lane branch.' });
      }
      const mergeRes = await execHost('git', ['-C', root, 'merge', '--no-edit', matched.branch], { signal });
      if (mergeRes.exitCode !== 0) {
        await execHost('git', ['-C', root, 'merge', '--abort'], { signal }).catch(() => undefined);
        throw new ApiError({ status: 409, type: 'conflict', code: 'worktree_conflict', message: `Merge of ${matched.branch} failed and was aborted: ${mergeRes.stderr.trim() || mergeRes.stdout.trim()}` });
      }
      const updated = await listWorktreeEntries(root, includePr, signal);
      return {
        action: 'apply',
        root,
        appliedBranch: matched.branch,
        conflictedFiles: [],
        worktrees: updated,
        summary: `Applied branch ${matched.branch} cleanly into ${root}.`,
      };
    }

    const pruneRes = await execHost('git', ['-C', root, 'worktree', 'prune', '--verbose'], { signal });
    if (pruneRes.exitCode !== 0) {
      throw invalidRequest(`git worktree prune failed: ${pruneRes.stderr.trim() || pruneRes.stdout.trim()}`, 'action');
    }
    const prunedCount = pruneRes.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '').length;
    const worktrees = await listWorktreeEntries(root, includePr, signal);
    return {
      action: 'prune',
      root,
      prunedCount,
      worktrees,
      summary: `Pruned ${prunedCount} stale worktree metadata record(s).`,
    };
  };

  const provisionSubagentWorktree: WorkflowService['provisionSubagentWorktree'] = async (parentCwd, slug, signal) => {
    const root = await gitRootOf(parentCwd, signal);
    const safeSlug = slug.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 48);
    const targetPath = path.join(root, '.momonga', 'worktrees', safeSlug);
    const branch = `momonga/${safeSlug}`;
    await files.mkdir(path.dirname(targetPath));
    const headRes = await execHost('git', ['-C', root, 'rev-parse', 'HEAD'], { signal });
    const initialHead = headRes.exitCode === 0 ? headRes.stdout.trim() : '';
    const existing = await execHost('git', ['-C', root, 'worktree', 'list', '--porcelain'], { signal });
    if (existing.exitCode === 0 && parseGitWorktreePorcelain(existing.stdout).some((wt) => path.resolve(wt.path) === path.resolve(targetPath))) {
      return { path: targetPath, branch, initialHead };
    }
    const addRes = await execHost('git', ['-C', root, 'worktree', 'add', '-B', branch, targetPath, 'HEAD'], { signal });
    if (addRes.exitCode !== 0) {
      throw new Error(`Could not create isolated git worktree ${targetPath}: ${addRes.stderr.trim() || addRes.stdout.trim()}`);
    }
    return { path: targetPath, branch, initialHead };
  };

  const cleanupSubagentWorktreeIfClean: WorkflowService['cleanupSubagentWorktreeIfClean'] = async (
    parentCwd,
    worktreePath,
    initialHead,
    signal,
  ) => {
    const root = await gitRootOf(parentCwd, signal).catch(() => undefined);
    if (root === undefined) return false;
    const [headRes, statusRes] = await Promise.all([
      execHost('git', ['-C', worktreePath, 'rev-parse', 'HEAD'], { signal }).catch(() => undefined),
      execHost('git', ['-C', worktreePath, 'status', '--porcelain'], { signal }).catch(() => undefined),
    ]);
    if (headRes?.exitCode !== 0 || statusRes?.exitCode !== 0) return false;
    if (headRes.stdout.trim() !== initialHead || statusRes.stdout.trim() !== '') {
      return false;
    }
    const rmRes = await execHost('git', ['-C', root, 'worktree', 'remove', worktreePath], { signal }).catch(() => undefined);
    return rmRes?.exitCode === 0;
  };

  const readPsRssTable = async (signal: AbortSignal): Promise<Map<number, { pid: number; rssKb: number }>> => {
    const psRes = await execHost('ps', ['-axo', 'pgid=,pid=,rss='], { signal }).catch(() => undefined);
    if (psRes === undefined || psRes.exitCode !== 0) return new Map();
    return parsePsPgidRss(psRes.stdout);
  };

  const mcpQuotaStatus: WorkflowService['mcpQuotaStatus'] = async (signal) => {
    const limits = options.mcpLimits?.() ?? { maxMemoryMb: DEFAULT_MCP_MAX_MEMORY_MB, idleReapMs: DEFAULT_MCP_IDLE_REAP_MS, closeGraceMs: DEFAULT_STOP_VALUES.mcpCloseGraceMs };
    const pools = options.mcpPools?.() ?? [];
    const rssByPgid = await readPsRssTable(signal);
    const now = clock.now();
    const servers: McpServerQuotaView[] = [];
    let totalRssMb = 0;

    for (const poolEntry of pools) {
      for (const diag of poolEntry.pool.diagnostics()) {
        const connected = diag.state === 'connected';
        const psEntry = diag.pgid !== undefined ? rssByPgid.get(diag.pgid) : undefined;
        const rssMb = psEntry !== undefined ? Math.round((psEntry.rssKb / 1024) * 10) / 10 : null;
        if (rssMb !== null) totalRssMb += rssMb;
        const lastActivityAt = diag.lastActivityAt ?? null;
        const idleMs = connected && lastActivityAt !== null ? Math.max(0, now - lastActivityAt) : null;
        const overMemoryBound = limits.maxMemoryMb > 0 && rssMb !== null && rssMb > limits.maxMemoryMb;
        const idleEligible =
          connected &&
          poolEntry.activeRuns === 0 &&
          limits.idleReapMs > 0 &&
          idleMs !== null &&
          idleMs >= limits.idleReapMs;
        servers.push({
          name: diag.server,
          poolSessionKey: poolEntry.key.slice(0, 12),
          transport: diag.pgid !== undefined || diag.route === undefined ? 'stdio' : 'http',
          connected,
          pid: psEntry?.pid ?? (diag.pgid ?? null),
          rssMb,
          maxMemoryMb: limits.maxMemoryMb,
          overMemoryBound,
          idleMs,
          idleReapMs: limits.idleReapMs,
          idleEligible,
          lastActivityAt,
        });
      }
    }

    return {
      maxMemoryMb: limits.maxMemoryMb,
      idleReapMs: limits.idleReapMs,
      totalRssMb: Math.round(totalRssMb * 10) / 10,
      servers,
    };
  };

  const reapMcpServers: WorkflowService['reapMcpServers'] = async (request, signal, reapOptions) => {
    const limits = options.mcpLimits?.() ?? { maxMemoryMb: DEFAULT_MCP_MAX_MEMORY_MB, idleReapMs: DEFAULT_MCP_IDLE_REAP_MS, closeGraceMs: DEFAULT_STOP_VALUES.mcpCloseGraceMs };
    const pools = options.mcpPools?.() ?? [];
    const rssByPgid = await readPsRssTable(signal);
    const now = clock.now();
    const filterReason = request.reason ?? (reapOptions?.backgroundSweep ? 'all' : 'manual');
    const reaped: McpReapResponse['reaped'] = [];
    let remainingConnected = 0;

    for (const poolEntry of pools) {
      for (const diag of poolEntry.pool.diagnostics()) {
        if (diag.state !== 'connected') continue;
        if (request.server !== undefined && diag.server !== request.server) {
          remainingConnected += 1;
          continue;
        }
        if (reapOptions?.backgroundSweep === true && poolEntry.activeRuns > 0) {
          remainingConnected += 1;
          continue;
        }
        const psEntry = diag.pgid !== undefined ? rssByPgid.get(diag.pgid) : undefined;
        const rssMb = psEntry !== undefined ? Math.round((psEntry.rssKb / 1024) * 10) / 10 : null;
        const lastActivityAt = diag.lastActivityAt ?? null;
        const idleMs = lastActivityAt !== null ? Math.max(0, now - lastActivityAt) : null;
        const overMemory = limits.maxMemoryMb > 0 && rssMb !== null && rssMb > limits.maxMemoryMb;
        const overIdle = limits.idleReapMs > 0 && idleMs !== null && idleMs >= limits.idleReapMs;

        let matchReason: string | undefined;
        if (filterReason === 'manual') matchReason = 'manual';
        else if (filterReason === 'memory' && overMemory) matchReason = `rss ${rssMb} MB > ${limits.maxMemoryMb} MB`;
        else if (filterReason === 'idle' && overIdle) matchReason = `idle ${Math.round((idleMs ?? 0) / 1000)}s`;
        else if (filterReason === 'all' && (overMemory || overIdle || (!reapOptions?.backgroundSweep && request.server !== undefined))) {
          matchReason = overMemory
            ? `rss ${rssMb} MB > ${limits.maxMemoryMb} MB`
            : overIdle
              ? `idle ${Math.round((idleMs ?? 0) / 1000)}s`
              : 'manual';
        }

        if (matchReason !== undefined && poolEntry.pool.reapServer !== undefined) {
          const didReap = await poolEntry.pool.reapServer(diag.server, limits.closeGraceMs);
          if (didReap) {
            reaped.push({
              name: diag.server,
              poolSessionKey: poolEntry.key.slice(0, 12),
              reason: matchReason,
              rssMb,
            });
            continue;
          }
        }
        remainingConnected += 1;
      }
    }

    const summary =
      reaped.length === 0
        ? `No MCP servers matched reap criteria (${remainingConnected} connected).`
        : `Reaped ${reaped.length} MCP server connection(s): ${reaped.map((r) => `${r.name} (${r.reason})`).join(', ')}.`;
    return { reaped, remainingConnected, summary };
  };

  const STALL_NOTICE_CODES = new Set(['tool_stall_warned', 'tool_stall_detected', 'tool_loop_warned', 'tool_loop_detected']);
  const DEFAULT_STALL_QUESTION =
    'Diagnose the root cause of the repeated failure below and propose a concrete alternative fix strategy.';

  const resolveAdvisorModel = async (
    session: Session,
    signal: AbortSignal,
    opts?: { requireAnalysisRole?: boolean },
  ): Promise<string> => {
    if (options.modelListing === undefined) {
      if (opts?.requireAnalysisRole === true) {
        throw new ApiError({
          status: 409,
          type: 'conflict',
          code: 'advisor_role_unconfigured',
          message: 'Stall escalation requires models.roles.analysis to be configured (or pass --dry-run to preview offline).',
        });
      }
      return session.model;
    }
    const listing = await options.modelListing(signal);
    const analysisRole = listing.roles?.analysis;
    if (analysisRole !== undefined) {
      const resolved = resolveStoredModelRef(storedModelRef(analysisRole), listing.views);
      if (resolved !== undefined && canDoJob(resolved, 'session')) {
        return resolved.canon;
      }
    }
    if (opts?.requireAnalysisRole === true) {
      throw new ApiError({
        status: 409,
        type: 'conflict',
        code: 'advisor_role_unconfigured',
        message: 'Stall escalation requires models.roles.analysis to be configured (or pass --dry-run to preview offline).',
      });
    }
    return session.model;
  };

  const toRelativeWorkspaceFile = (workspaceRoot: string, candidate: string): string | undefined => {
    const trimmed = candidate.trim();
    if (trimmed === '') return undefined;
    const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(workspaceRoot, trimmed);
    if (!isPathWithin(workspaceRoot, resolved)) return undefined;
    const rel = path.relative(workspaceRoot, resolved).replace(/\\/g, '/');
    return rel === '' || rel === '.' || rel.startsWith('..') ? undefined : rel;
  };

  const consultAdvisor: WorkflowService['consultAdvisor'] = async (sessionId, request, signal) => {
    const session = store.getSession(sessionId);
    if (session === undefined) throw notFound(`session ${sessionId} does not exist`);
    const fromStall = request.fromStall === true;
    const rawQuestion = (request.question ?? '').trim();
    if (!fromStall && rawQuestion === '') {
      throw invalidRequest('Advisor question must not be empty.', 'question');
    }
    const requestedFocusFiles = request.focusFiles ?? [];
    if (requestedFocusFiles.length > 5) {
      throw invalidRequest('At most 5 focusFiles may be attached to an advisor consultation.', 'focusFiles');
    }

    const runs = store.listRuns(store.rootSessionId(session.id));
    const anchorRun =
      (request.runId !== undefined ? store.getRun(request.runId) : undefined) ??
      runs.at(-1);

    const rawFiles: { path: string; content: string }[] = [];
    const fileBlocks: string[] = [];
    const attachedSet = new Set<string>();

    for (const relFile of requestedFocusFiles) {
      const trimmed = relFile.trim();
      if (trimmed === '') {
        throw invalidRequest('Focus file path must not be empty.', 'focusFiles');
      }
      const absPath = path.resolve(session.cwd, trimmed);
      if (!isPathWithin(session.cwd, absPath)) {
        throw invalidRequest(`Focus file "${trimmed}" resolves outside the workspace (${session.cwd}).`, 'focusFiles');
      }
      const fileStat = await files.stat(absPath).catch(() => undefined);
      if (fileStat === undefined) {
        throw invalidRequest(`Focus file "${trimmed}" does not exist in ${session.cwd}.`, 'focusFiles');
      }
      if (!fileStat.isFile()) {
        throw invalidRequest(`Focus file "${trimmed}" is not a regular file.`, 'focusFiles');
      }
      let content: string;
      try {
        content = await files.readTextFile(absPath);
      } catch (error) {
        throw invalidRequest(
          `Cannot read focus file "${trimmed}": ${error instanceof Error ? error.message : String(error)}`,
          'focusFiles',
        );
      }
      if (content.includes('\u0000')) {
        throw invalidRequest(
          `Focus file "${trimmed}" appears to be a binary file and cannot be attached as text.`,
          'focusFiles',
        );
      }
      const clipped = content.slice(0, ADVISOR_MAX_FILE_CHARS);
      if (!attachedSet.has(trimmed)) {
        attachedSet.add(trimmed);
        rawFiles.push({ path: trimmed, content: clipped });
        fileBlocks.push(`### File: ${trimmed}\n\`\`\`\n${clipped}\n\`\`\``);
      }
    }

    let combinedContext = request.context !== undefined && request.context.trim() !== '' ? request.context.trim() : undefined;
    if (fromStall) {
      const stallSections: string[] = [];
      const candidateFiles: string[] = [];
      const failedEntries: string[] = [];
      const noticeEntries: string[] = [];

      if (anchorRun !== undefined) {
        const tailStart = Math.max(0, anchorRun.lastSeq - 2000);
        const events = store.readRunEvents(anchorRun.id, tailStart, 2000);
        const callsById = new Map<string, Extract<(typeof events)[number], { type: 'tool.call' }>>();
        const failures: { callName: string; detail: string; output: string }[] = [];

        for (const event of events) {
          if (event.type === 'tool.call') {
            callsById.set(event.callId, event);
            if (isRecord(event.rawInput) && typeof event.rawInput['file_path'] === 'string') {
              const rel = toRelativeWorkspaceFile(session.cwd, event.rawInput['file_path']);
              if (rel !== undefined) candidateFiles.push(rel);
            }
            for (const loc of event.locations ?? []) {
              const rel = toRelativeWorkspaceFile(session.cwd, loc.path);
              if (rel !== undefined) candidateFiles.push(rel);
            }
            continue;
          }
          if (event.type === 'tool.completed') {
            for (const f of event.files ?? []) {
              const rel = toRelativeWorkspaceFile(session.cwd, f.path);
              if (rel !== undefined) candidateFiles.push(rel);
            }
            if (event.status === 'failed') {
              const call = callsById.get(event.callId);
              const cmd =
                call !== undefined && isRecord(call.rawInput) && typeof call.rawInput['command'] === 'string'
                  ? ` \`${call.rawInput['command']}\``
                  : call !== undefined && isRecord(call.rawInput) && typeof call.rawInput['file_path'] === 'string'
                    ? ` (${call.rawInput['file_path']})`
                    : '';
              const formatted = formatTestOutput(event.output) ?? event.output.trim();
              failures.push({
                callName: call?.name ?? 'Tool',
                detail: cmd,
                output: formatted.slice(0, 2000),
              });
            }
            continue;
          }
          if (event.type === 'notice' && event.code !== undefined && STALL_NOTICE_CODES.has(event.code)) {
            noticeEntries.push(`- [${event.code}] ${event.message}`);
          }
        }

        for (const failure of failures.slice(-4)) {
          failedEntries.push(`### Failed ${failure.callName}${failure.detail}\n\`\`\`\n${failure.output}\n\`\`\``);
        }
      }

      const uniqueAutoFiles: string[] = [];
      for (let idx = candidateFiles.length - 1; idx >= 0; idx -= 1) {
        const rel = candidateFiles[idx]!;
        if (!attachedSet.has(rel) && !uniqueAutoFiles.includes(rel)) {
          uniqueAutoFiles.unshift(rel);
        }
      }

      for (const rel of uniqueAutoFiles) {
        if (rawFiles.length >= 5) break;
        const absPath = path.resolve(session.cwd, rel);
        const fileStat = await files.stat(absPath).catch(() => undefined);
        if (fileStat === undefined || !fileStat.isFile()) continue;
        const content = await files.readTextFile(absPath).catch(() => undefined);
        if (content === undefined || content.includes('\u0000')) continue;
        const clipped = content.slice(0, ADVISOR_MAX_FILE_CHARS);
        attachedSet.add(rel);
        rawFiles.push({ path: rel, content: clipped });
        fileBlocks.push(`### File: ${rel}\n\`\`\`\n${clipped}\n\`\`\``);
      }

      if (failedEntries.length === 0 && noticeEntries.length === 0 && combinedContext === undefined && rawFiles.length === 0) {
        throw invalidRequest('No recent stall or failed tool calls found in this session to escalate.', 'fromStall');
      }

      if (noticeEntries.length > 0) {
        stallSections.push(`### Stall Notices\n${noticeEntries.slice(-4).join('\n')}`);
      }
      if (failedEntries.length > 0) {
        stallSections.push(failedEntries.join('\n\n'));
      }
      const outlines = rawFiles
        .map((file) => {
          const outline = outlineSourceFile(file.path, file.content, 40);
          return outline === undefined ? undefined : `### L0 Outline: ${file.path}\n\`\`\`\n${outline}\n\`\`\``;
        })
        .filter((item): item is string => item !== undefined);
      if (outlines.length > 0) {
        stallSections.push(outlines.join('\n\n'));
      }

      const stallContext = stallSections.join('\n\n');
      if (stallContext !== '') {
        combinedContext = combinedContext === undefined ? stallContext : `${combinedContext}\n\n${stallContext}`;
      }
    }

    const question = rawQuestion === '' ? DEFAULT_STALL_QUESTION : rawQuestion;
    const attachedFiles = rawFiles.map((file) => file.path);

    const dryRun = request.dryRun === true;
    const sovereignMode = request.sovereign === true || (dryRun && request.sovereign !== false);
    let instructions = ADVISOR_SYSTEM_PROMPT;
    let outboundText: string;
    let sovereignReceipt: SovereignProofReceipt | undefined;
    let rehydrateAdvice: ((advice: string) => string) | undefined;

    if (sovereignMode) {
      const verifier = options.sovereignVerifier ?? (fallbackSovereignVerifier ??= defaultSovereignDeclassifyVerifier(timers));
      const envSecrets = Object.entries(session.env)
        .filter(([key, val]) => ENV_SECRET_KEY_PATTERN.test(key) && typeof val === 'string' && val.trim().length >= 4)
        .map(([, val]) => val.trim());
      const verified = await verifier(
        {
          question,
          ...(combinedContext !== undefined ? { context: combinedContext } : {}),
          files: rawFiles,
          workspaceRoot: session.cwd,
          ...(envSecrets.length === 0 ? {} : { envSecrets }),
        },
        signal,
      );
      if (verified.receipt.status !== 'proved') {
        const witnessNote =
          verified.receipt.leakedWitness === undefined
            ? ''
            : ` (witness length=${verified.receipt.leakedWitness.length})`;
        throw new ApiError({
          status: 409,
          type: 'conflict',
          code: 'sovereign_proof_failed',
          message: `Sovereign Split-Execution refused outbound consultation: Z3 non-interference proof returned ${verified.receipt.status}${witnessNote}.`,
        });
      }
      instructions = ADVISOR_SOVEREIGN_SYSTEM_PROMPT;
      outboundText = verified.outboundPayload;
      sovereignReceipt = verified.receipt;
      rehydrateAdvice = verified.rehydrate;
    } else {
      const promptParts: string[] = [`## Question\n${question}`];
      if (combinedContext !== undefined) {
        promptParts.push(`## Provided Context\n${combinedContext}`);
      }
      if (fileBlocks.length > 0) {
        promptParts.push(`## Workspace Files\n${fileBlocks.join('\n\n')}`);
      }
      outboundText = promptParts.join('\n\n');
    }

    if (dryRun) {
      return {
        model: sovereignMode ? 'z3-sovereign-dry-run' : 'advisor-dry-run',
        advice: outboundText,
        ...(attachedFiles.length === 0 ? {} : { attachedFiles }),
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: null,
        dryRun: true,
        ...(sovereignMode && sovereignReceipt !== undefined ? { sovereign: true, sovereignReceipt } : {}),
      };
    }

    if (options.gateway === undefined) {
      throw serviceUnavailable('gateway_unavailable', 'Model gateway is not available for advisor consultation.');
    }
    const gateway = options.gateway;
    const model = await resolveAdvisorModel(session, signal, { requireAnalysisRole: fromStall });
    const listed = await gateway.model(model, { signal });
    const member = listed.chain[0];
    if (member === undefined) {
      throw invalidRequest(`Advisor model ${model} has no active chain member.`, 'question');
    }
    const capabilities = ownCapabilitiesOf(member.capabilities, model);
    const maxOutputTokens = Math.min(
      ADVISOR_MAX_OUTPUT_TOKENS,
      Math.max(256, Math.min(capabilities.maxOutputTokens, outputReserveFor(capabilities))),
    );

    const inputItems: InputItem[] = [
      {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: outboundText }],
      },
    ];

    const counted = await gateway.countTokens(
      { model, input: inputItems, instructions, momonga: { ...EXACT_MODEL } },
      { signal },
    );

    const runForCharge =
      anchorRun !== undefined && (anchorRun.status === 'COMPLETED' || anchorRun.status === 'STOPPED' || anchorRun.status === 'FAILED' || anchorRun.status === 'CANCELLED')
        ? anchorRun
        : undefined;

    const limits = readRunLimits(anchorRun?.limits ?? {}, options.defaults.limits);
    const account: BudgetAccount = {
      limits: {
        maxTotalTokens: limits.maxTotalTokens,
        ...(limits.maxCostNano === undefined ? {} : { maxCostNano: limits.maxCostNano }),
      },
      quote: (targetModel) => gateway.quote(targetModel, { signal }),
      spend: () =>
        anchorRun !== undefined
          ? store.treeSpend(anchorRun.id)
          : { totalTokens: 0, costNano: 0, unpricedCalls: 0, reservedTokens: 0, reservedNano: 0 },
      ledger: {
        admitModelRequest: (ask) =>
          runForCharge !== undefined
            ? store.admitModelRequest({ runId: runForCharge.id, settled: true }, ask)
            : admitRequest(
                ask,
                anchorRun !== undefined
                  ? store.treeSpend(anchorRun.id)
                  : { totalTokens: 0, costNano: 0, unpricedCalls: 0, reservedTokens: 0, reservedNano: 0 },
              ),
      },
      tail: Promise.resolve(),
    };

    let recordedUsage: { inputTokens: number; outputTokens: number; totalTokens: number; costUsd: number | null } = {
      inputTokens: counted.input_tokens,
      outputTokens: 0,
      totalTokens: counted.input_tokens,
      costUsd: null,
    };

    const sent = await withAdmission(
      account,
      {
        model,
        size: {
          inputTokens: counted.input_tokens,
          marginTokens: counted.error_bound,
          maxOutputTokens,
          outputFloor: Math.min(256, maxOutputTokens),
        },
      },
      async ({ admitted, proof }): Promise<{ terminal: ModelResult | undefined }> => {
        const startedAt = timers.monotonicMs();
        const body: CreateResponseBody = {
          model,
          instructions,
          input: inputItems,
          ...outputBoundOf(capabilities, admitted.maxOutputTokens),
          stream: true,
          momonga: { ...EXACT_MODEL },
        };
        const noticesSink =
          options.modelReasoningNotices !== undefined
            ? openSessionsModelUse(
                { store, notices: options.modelReasoningNotices },
                () => [store.rootSessionId(session.id)],
                () => notifier.watchedSessionIds(),
              )
            : async () => undefined;
        const events = streamAdmittedKeyless(
          gateway,
          proof,
          body,
          {
            deadlineAt: clock.now() + options.defaults.runTimeoutMs,
            signal,
            role: 'suggestion',
            runId: anchorRun?.id ?? `advisor-${session.id}`,
            sessionId: store.rootSessionId(session.id),
          },
          noticesSink,
        )[Symbol.asyncIterator]();

        let terminal: ModelResult | undefined;
        let firstEventMs: number | undefined;
        let charge: RunCharge | undefined;
        try {
          for (let step = await events.next(); step.done !== true; step = await events.next()) {
            const event = step.value;
            if (firstEventMs === undefined && carriesOutput(event)) {
              firstEventMs = elapsedMsSince(timers, startedAt);
            }
            terminal = terminalResultOf(event) ?? terminal;
            if (
              (event.type === 'response.completed' ||
                event.type === 'response.incomplete' ||
                event.type === 'response.failed') &&
              event.response.usage !== null
            ) {
              const usage: Usage = event.response.usage;
              const extension: MomongaResponseExtension | undefined = event.response.momonga;
              const timing: CallTiming = {
                ...(firstEventMs === undefined ? {} : { firstEventMs }),
                durationMs: elapsedMsSince(timers, startedAt),
              };
              const detail = billedDetailOf(usage, extension, timing, event.response.id);
              const costNano = detail.cost === undefined ? null : nanoOfCost(detail.cost);
              recordedUsage = {
                inputTokens: usage.input_tokens,
                outputTokens: usage.output_tokens,
                totalTokens: usage.total_tokens,
                costUsd: costNano === null ? null : costNano / 1_000_000_000,
              };
              if (runForCharge !== undefined) {
                charge = {
                  runId: runForCharge.id,
                  charged: {
                    type: 'usage.charged',
                    purpose: 'suggestion',
                    inputTokens: usage.input_tokens,
                    outputTokens: usage.output_tokens,
                    totalTokens: usage.total_tokens,
                    ...detail,
                  },
                };
              }
            }
          }
        } finally {
          if (charge !== undefined) store.chargeEndedRun(charge);
        }
        return { terminal };
      },
    );

    if (sent.kind === 'exhausted') {
      throw new ApiError({
        status: 409,
        type: 'conflict',
        code: 'budget_exceeded',
        message: `Advisor consultation exceeded run budget (${sent.exhausted.dimension}: spent ${sent.exhausted.spent} / ${sent.exhausted.limit}).`,
      });
    }
    if (sent.kind !== 'sent') {
      throw new ApiError({ status: 409, type: 'conflict', code: 'lease_lost', message: 'Advisor consultation lost its budget reservation.' });
    }
    const terminal = sent.value.terminal;
    if (terminal === undefined || terminal.kind === 'failed') {
      throw new ApiError({ status: 502, type: 'server_error', code: 'advisor_failed', message: `Advisor model ${model} did not return a completed response.` });
    }
    const rawAdvice = assistantTextOf(terminal.response.output).trim();
    const advice = rehydrateAdvice !== undefined && rawAdvice !== '' ? rehydrateAdvice(rawAdvice) : rawAdvice;
    const displayModel =
      options.modelListing !== undefined
        ? (displayMapOf((await options.modelListing(signal)).views).get(model) ?? model)
        : model;
    if (sovereignMode && sovereignReceipt !== undefined && typeof store.recordAgentSessionEvent === 'function') {
      store.recordAgentSessionEvent(store.rootSessionId(session.id), {
        type: 'notice',
        level: 'info',
        code: 'sovereign_advisor_proved',
        key: sovereignReceipt.payloadSha256,
        message: `Sovereign Split-Execution Z3 proved (${sovereignReceipt.checkedConfidentialCount} confidential term(s), ${sovereignReceipt.alphaRenamedSymbolsCount} alpha-renamed symbol(s), payload sha256 ${sovereignReceipt.payloadSha256.slice(0, 16)}).`,
      });
    }
    return {
      model: displayModel,
      advice: advice === '' ? '(Advisor returned an empty response.)' : advice,
      ...(attachedFiles.length === 0 ? {} : { attachedFiles }),
      ...recordedUsage,
      ...(sovereignMode && sovereignReceipt !== undefined ? { sovereign: true, sovereignReceipt } : {}),
    };
  };

  const watchJob: WorkflowService['watchJob'] = async (sessionId, jobId, request, signal) => {
    const session = requireRootSession(sessionId);
    const jobRow = store.jobs.get(jobId);
    if (jobRow === undefined || jobRow.sessionId !== session.id) {
      throw notFound(`job ${jobId} does not exist in session ${session.id}`);
    }
    const jobPeeker = options.jobPeeker;
    if (jobPeeker === undefined) {
      throw new ApiError({ status: 409, type: 'conflict', code: 'jobs_unavailable', message: 'Background job watching is not available in this runtime.' });
    }
    const timeout = request.timeoutMs ?? DEFAULT_JOB_WATCH_TIMEOUT_MS;
    const maxMatches = request.maxMatches ?? 20;
    const fromOffset = request.fromOffset ?? 0;
    const keep = request.pattern === undefined ? undefined : createLineFilter(request.pattern, { signal });
    const deadline = clock.now() + timeout;
    type WatchHandle = { timer: unknown; unwatch: () => void };
    const watchTiming: Timing = {
      now: () => clock.now(),
      monotonicMs: () => clock.now(),
      setTimeout: (callback, delay) => {
        let done = false;
        let handle: WatchHandle | undefined;
        const fire = (): void => {
          if (done) return;
          done = true;
          if (handle !== undefined) {
            timers.clearTimeout(handle.timer);
            handle.unwatch();
          }
          callback();
        };
        const timer = timers.setTimeout(fire, delay);
        const unwatch = notifier.watchSession(session.id, fire);
        handle = { timer, unwatch };
        if (done) {
          timers.clearTimeout(timer);
          unwatch();
        }
        return handle;
      },
      clearTimeout: (raw) => {
        const handle = raw as WatchHandle | undefined;
        if (handle !== undefined) {
          timers.clearTimeout(handle.timer);
          handle.unwatch();
        }
      },
    };
    let lastSnapshot: Awaited<ReturnType<WorkflowJobPeeker['peekSession']>> | undefined;
    const waited = await waitUntil(
      watchTiming,
      async (): Promise<JobWatchResponse | undefined> => {
        signal.throwIfAborted();
        const snapshot = await jobPeeker.peekSession(session.id, jobId, fromOffset);
        lastSnapshot = snapshot;
        const nonEmptyLines = snapshot.text === '' ? [] : snapshot.text.split('\n').filter((line) => line !== '');
        const matches = keep === undefined ? [] : [...(await keep(nonEmptyLines))].slice(0, maxMatches);
        if (matches.length > 0) {
          const outcome: JobWatchOutcome = JOB_WATCH_OUTCOMES[0];
          return {
            jobId: snapshot.job.id,
            outcome,
            status: snapshot.job.status,
            ...(snapshot.job.exitCode === undefined ? {} : { exitCode: snapshot.job.exitCode }),
            ...(snapshot.job.signal === undefined ? {} : { signal: snapshot.job.signal }),
            matches,
            nextOffset: snapshot.nextOffset,
            totalBytes: snapshot.totalBytes,
            summary: `Job ${snapshot.job.id} matched ${matches.length} line(s).`,
          };
        }
        if (snapshot.job.status !== 'running') {
          const tail = nonEmptyLines.slice(-Math.min(10, maxMatches));
          return {
            jobId: snapshot.job.id,
            outcome: 'exited',
            status: snapshot.job.status,
            ...(snapshot.job.exitCode === undefined ? {} : { exitCode: snapshot.job.exitCode }),
            ...(snapshot.job.signal === undefined ? {} : { signal: snapshot.job.signal }),
            matches: tail,
            nextOffset: snapshot.nextOffset,
            totalBytes: snapshot.totalBytes,
            summary: `Job ${snapshot.job.id} ended (${snapshot.job.status}${snapshot.job.exitCode !== undefined ? `, exit ${snapshot.job.exitCode}` : ''}).`,
          };
        }
        return undefined;
      },
      { intervalMs: JOB_WATCH_POLL_MS, deadline, signal },
    );
    if (waited.kind === 'found') return waited.value;
    if (waited.kind === 'aborted') {
      signal.throwIfAborted();
      throw new Error('JobWatch aborted');
    }
    const snapshot = lastSnapshot!;
    return {
      jobId: snapshot.job.id,
      outcome: 'timeout',
      status: snapshot.job.status,
      matches: [],
      nextOffset: snapshot.nextOffset,
      totalBytes: snapshot.totalBytes,
      summary: `Job ${snapshot.job.id} is still running after ${timeout} ms without matching output.`,
    };
  };

  const walkWorkspaceFiles = async (
    rootDir: string,
    maxFiles: number,
    signal: AbortSignal,
  ): Promise<{ sourcePaths: string[]; nonSourcePaths: string[] }> => {
    const sourcePaths: string[] = [];
    const nonSourcePaths: string[] = [];
    const visit = async (absDir: string, relPrefix: string, depth: number): Promise<void> => {
      signal.throwIfAborted();
      if (depth > CODE_GRAPH_WALK_FOLDER_LEVELS || sourcePaths.length >= maxFiles * 4) return;
      const entries = await files.readdir(absDir).catch(() => [] as string[]);
      const sorted = [...entries].sort();
      for (const name of sorted) {
        if (sourcePaths.length >= maxFiles * 4) return;
        if (CODE_GRAPH_SKIPPED_DIRS.has(name)) continue;
        const absChild = path.join(absDir, name);
        const relChild = relPrefix === '' ? name : `${relPrefix}/${name}`;
        const info = await files.stat(absChild).catch(() => undefined);
        if (info === undefined) continue;
        if (info.isDirectory()) {
          await visit(absChild, relChild, depth + 1);
        } else if (info.isFile() && info.size <= MAX_CODE_GRAPH_FILE_BYTES) {
          const norm = normalizeGraphPath(relChild);
          if (detectCodeGraphLanguage(norm) !== undefined) {
            sourcePaths.push(norm);
          } else if (nonSourcePaths.length < maxFiles * 4) {
            nonSourcePaths.push(norm);
          }
        }
      }
    };
    await visit(rootDir, '', 0);
    return { sourcePaths, nonSourcePaths };
  };

  const discoverWorkspaceFiles = async (
    cwd: string,
    maxFiles: number,
    signal: AbortSignal,
  ): Promise<{ sourcePaths: string[]; nonSourcePaths: string[] }> => {
    const gitLs = await execHost('git', ['-C', cwd, 'ls-files', '-co', '--exclude-standard'], { signal }).catch(() => undefined);
    if (gitLs !== undefined && gitLs.exitCode === 0) {
      const sourcePaths: string[] = [];
      const nonSourcePaths: string[] = [];
      for (const line of gitLs.stdout.split('\n')) {
        const rel = normalizeGraphPath(line);
        if (rel === '' || rel.split('/').some((seg) => CODE_GRAPH_SKIPPED_DIRS.has(seg))) continue;
        if (detectCodeGraphLanguage(rel) !== undefined) {
          sourcePaths.push(rel);
        } else {
          nonSourcePaths.push(rel);
        }
      }
      if (sourcePaths.length > 0) {
        return { sourcePaths: sourcePaths.sort(), nonSourcePaths: nonSourcePaths.sort() };
      }
      const walked = await walkWorkspaceFiles(cwd, maxFiles, signal);
      if (walked.sourcePaths.length > 0) return walked;
      return {
        sourcePaths: [],
        nonSourcePaths: [...new Set([...nonSourcePaths, ...walked.nonSourcePaths])].sort(),
      };
    }
    return walkWorkspaceFiles(cwd, maxFiles, signal);
  };

  const matchesFocusFilter = (relPath: string, normalizedFocus: readonly string[]): boolean => {
    if (normalizedFocus.length === 0) return true;
    return normalizedFocus.some((focus) => relPath === focus || relPath.startsWith(`${focus}/`));
  };

  const collectExtensions = (relPaths: readonly string[]): string[] => {
    const exts = new Set<string>();
    for (const rel of relPaths) {
      const ext = path.posix.extname(rel).toLowerCase();
      if (ext !== '') exts.add(ext);
    }
    return [...exts].sort();
  };

  const buildCodeGraph: WorkflowService['buildCodeGraph'] = async (request, signal) => {
    const cwd = path.resolve(request.cwd);
    const cwdStat = await files.stat(cwd).catch(() => undefined);
    if (cwdStat === undefined) {
      throw invalidRequest(`Folder "${cwd}" does not exist.`, 'cwd');
    }
    if (!cwdStat.isDirectory()) {
      throw invalidRequest(`Path "${cwd}" is not a directory.`, 'cwd');
    }

    let headBaseline: { baselineLabel: string; cleanPrefix: string } | undefined;
    if (request.sinceHead === true) {
      const [headShaRes, prefixRes] = await Promise.all([
        execHost('git', ['-C', cwd, 'rev-parse', '--short=12', 'HEAD'], { signal }).catch(() => undefined),
        execHost('git', ['-C', cwd, 'rev-parse', '--show-prefix'], { signal }).catch(() => undefined),
      ]);
      if (headShaRes === undefined || headShaRes.exitCode !== 0 || headShaRes.stdout.trim() === '') {
        throw invalidRequest(
          `Cannot compute --since-head delta in ${cwd}: folder is not inside a git repository with a HEAD commit.`,
          'sinceHead',
        );
      }
      const repoPrefix = prefixRes?.exitCode === 0 ? normalizeGraphPath(prefixRes.stdout) : '';
      const cleanPrefix = repoPrefix === '.' || repoPrefix === '' ? '' : repoPrefix.replace(/\/+$/, '');
      headBaseline = {
        baselineLabel: `HEAD (${headShaRes.stdout.trim()})`,
        cleanPrefix,
      };
    }

    const maxFiles = Math.min(CODE_GRAPH_MAX_FILES_CAP, Math.max(1, request.maxFiles ?? DEFAULT_CODE_GRAPH_MAX_FILES));
    const normalizedFocus: string[] = [];
    let hasDeletedFocusInHead = false;
    for (const rawFocus of request.focusPaths ?? []) {
      const trimmed = rawFocus.trim();
      if (trimmed === '') {
        throw invalidRequest('Focus path must not be empty.', 'focusPaths');
      }
      const absFocus = path.resolve(cwd, trimmed);
      if (!isPathWithin(cwd, absFocus)) {
        throw invalidRequest(`Focus path "${trimmed}" resolves outside the folder (${cwd}).`, 'focusPaths');
      }
      const relFocus = normalizeGraphPath(path.relative(cwd, absFocus));
      const focusStat = await files.stat(absFocus).catch(() => undefined);
      if (focusStat === undefined) {
        let existsInHead = false;
        if (headBaseline !== undefined && relFocus !== '' && relFocus !== '.' && detectCodeGraphLanguage(relFocus) !== undefined) {
          const gitObjPath = headBaseline.cleanPrefix === '' ? relFocus : `${headBaseline.cleanPrefix}/${relFocus}`;
          const headCheck = await execHost('git', ['-C', cwd, 'cat-file', '-e', `HEAD:${gitObjPath}`], { signal }).catch(() => undefined);
          existsInHead = headCheck !== undefined && headCheck.exitCode === 0;
        }
        if (!existsInHead) {
          throw invalidRequest(`Focus path "${trimmed}" does not exist in ${cwd}.`, 'focusPaths');
        }
        hasDeletedFocusInHead = true;
      } else if (focusStat.isFile()) {
        const checkPath = relFocus === '' || relFocus === '.' ? trimmed : relFocus;
        if (detectCodeGraphLanguage(checkPath) === undefined) {
          const ext = path.extname(trimmed) || '(no extension)';
          throw invalidRequest(
            `Focus file "${trimmed}" has unsupported extension "${ext}" (supported languages: ${SUPPORTED_CODE_GRAPH_LANGUAGES.join(', ')}).`,
            'focusPaths',
          );
        }
      }
      if (relFocus !== '' && relFocus !== '.') {
        normalizedFocus.push(relFocus);
      }
    }

    const discovered = await discoverWorkspaceFiles(cwd, maxFiles, signal);
    const filteredCandidates = discovered.sourcePaths
      .filter((rel) => matchesFocusFilter(rel, normalizedFocus))
      .slice(0, maxFiles);

    const sourceFiles: CodeGraphSourceFile[] = [];
    let lspEnrichedCount = 0;
    for (let i = 0; i < filteredCandidates.length; i += WORKSPACE_READ_BATCH_SIZE) {
      signal.throwIfAborted();
      const batch = filteredCandidates.slice(i, i + WORKSPACE_READ_BATCH_SIZE);
      const reads = await Promise.all(
        batch.map(async (rel) => {
          const absPath = path.join(cwd, rel);
          const read = await readCachedWorkspaceFile(absPath);
          return read === undefined ? undefined : { rel, absPath, content: read.content, sha256: read.sha256 };
        }),
      );
      for (const item of reads) {
        if (item === undefined) continue;
        let lspSymbols: readonly ExternalLspSymbol[] | undefined;
        if (request.useLsp === true && options.lspSymbolsOf !== undefined && lspEnrichedCount < CODE_GRAPH_LSP_ENRICH_CAP) {
          lspEnrichedCount += 1;
          lspSymbols = await options.lspSymbolsOf(cwd, item.absPath, item.content, signal).catch(() => undefined);
        }
        sourceFiles.push({
          path: item.rel,
          content: item.content,
          sha256: item.sha256,
          ...(lspSymbols === undefined || lspSymbols.length === 0 ? {} : { lspSymbols }),
        });
      }
    }

    if (normalizedFocus.length > 0 && sourceFiles.length === 0 && !hasDeletedFocusInHead) {
      const focusNonSource = discovered.nonSourcePaths.filter((rel) => matchesFocusFilter(rel, normalizedFocus));
      const focusExts = collectExtensions(focusNonSource);
      const extDetail =
        focusExts.length > 0 ? ` (found only unsupported extension(s): ${focusExts.slice(0, 8).join(', ')})` : '';
      throw invalidRequest(
        `Focus path(s) ${normalizedFocus.map((p) => JSON.stringify(p)).join(', ')} contain no supported source files in ${cwd}${extDetail}. Supported languages: ${SUPPORTED_CODE_GRAPH_LANGUAGES.join(', ')}.`,
        'focusPaths',
      );
    }

    const currentGraph = buildHierarchicalCodeGraph(sourceFiles);
    let delta: CodeGraphResponse['delta'] = null;

    if (headBaseline !== undefined) {
      const { baselineLabel, cleanPrefix } = headBaseline;
      const [diffStatusRes, untrackedRes] = await Promise.all([
        execHost('git', ['-C', cwd, 'diff', '--name-status', 'HEAD', '--', '.'], { signal }).catch(() => undefined),
        execHost('git', ['-C', cwd, 'ls-files', '--others', '--exclude-standard'], { signal }).catch(() => undefined),
      ]);

      const untrackedSet = new Set<string>(
        (untrackedRes?.exitCode === 0 ? untrackedRes.stdout.split('\n') : [])
          .map((line) => normalizeGraphPath(line))
          .filter((line) => line !== ''),
      );

      const toCwdRelative = (repoRel: string): string | undefined => {
        const norm = normalizeGraphPath(repoRel);
        if (cleanPrefix === '') return norm;
        if (norm.startsWith(`${cleanPrefix}/`)) return norm.slice(cleanPrefix.length + 1);
        return undefined;
      };

      const changedFromHead = new Map<string, 'A' | 'M' | 'D'>();
      if (diffStatusRes !== undefined && diffStatusRes.exitCode === 0) {
        for (const rawLine of diffStatusRes.stdout.split('\n')) {
          const trimmed = rawLine.trim();
          if (trimmed === '') continue;
          const parts = trimmed.split(/\t+/);
          const statusToken = parts[0] ?? '';
          if (statusToken.startsWith('R') && parts[1] !== undefined && parts[2] !== undefined) {
            const oldRel = toCwdRelative(parts[1]);
            const newRel = toCwdRelative(parts[2]);
            if (oldRel !== undefined) changedFromHead.set(oldRel, 'D');
            if (newRel !== undefined) changedFromHead.set(newRel, 'A');
          } else if (parts[1] !== undefined) {
            const rel = toCwdRelative(parts[1]);
            if (rel === undefined) continue;
            if (statusToken.startsWith('A')) changedFromHead.set(rel, 'A');
            else if (statusToken.startsWith('D')) changedFromHead.set(rel, 'D');
            else changedFromHead.set(rel, 'M');
          }
        }
      }
      for (const untracked of untrackedSet) {
        changedFromHead.set(untracked, 'A');
      }

      const baseFiles: CodeGraphSourceFile[] = [];
      for (const file of sourceFiles) {
        const status = changedFromHead.get(file.path);
        if (status === undefined) {
          baseFiles.push({ path: file.path, content: file.content });
          continue;
        }
        if (status === 'A') {
          continue;
        }
        const gitObjectPath = cleanPrefix === '' ? file.path : `${cleanPrefix}/${file.path}`;
        const headFile = await execHost('git', ['-C', cwd, 'show', `HEAD:${gitObjectPath}`], { signal }).catch(() => undefined);
        if (headFile !== undefined && headFile.exitCode === 0 && utf8LengthWithinBound(headFile.stdout)) {
          baseFiles.push({ path: file.path, content: headFile.stdout });
        }
      }

      for (const [changedPath, status] of changedFromHead) {
        if (status !== 'D') continue;
        if (detectCodeGraphLanguage(changedPath) === undefined || !matchesFocusFilter(changedPath, normalizedFocus)) continue;
        const gitObjectPath = cleanPrefix === '' ? changedPath : `${cleanPrefix}/${changedPath}`;
        const headFile = await execHost('git', ['-C', cwd, 'show', `HEAD:${gitObjectPath}`], { signal }).catch(() => undefined);
        if (headFile !== undefined && headFile.exitCode === 0 && utf8LengthWithinBound(headFile.stdout)) {
          baseFiles.push({ path: changedPath, content: headFile.stdout });
        }
      }

      const baseGraph = buildHierarchicalCodeGraph(baseFiles);
      delta = diffCodeGraphs(baseGraph, currentGraph, baselineLabel);
    }

    const pct = Math.round(currentGraph.tokenReductionRatio * 1000) / 10;
    const deltaClause =
      delta === null
        ? ''
        : `; delta vs ${delta.baselineLabel}: ${delta.mutatedSymbols.length} symbol mutation(s), ${delta.impactedModules.length} impacted module(s), ${delta.cachedSymbolsReusedCount} symbol hash(es) reused`;
    let summary: string;
    if (currentGraph.scannedFilesCount === 0 && (delta === null || delta.removedModules.length === 0)) {
      const workspaceExts = collectExtensions(discovered.nonSourcePaths);
      const extClause =
        workspaceExts.length > 0 ? ` (found only unsupported extension(s): ${workspaceExts.slice(0, 8).join(', ')})` : '';
      summary = `No supported source files were found in ${cwd}${extClause}. Supported languages: ${SUPPORTED_CODE_GRAPH_LANGUAGES.join(', ')}.`;
    } else {
      summary = `Indexed ${currentGraph.scannedFilesCount} module(s), ${currentGraph.totalSymbolsCount} symbol(s) (${currentGraph.exportedSymbolsCount} exported), ${currentGraph.edgesCount} dependency edge(s); skeleton ${currentGraph.estimatedSkeletonTokens} vs ${currentGraph.estimatedRawTokens} raw tokens (${pct}% reduction)${deltaClause}.`;
    }

    return {
      root: cwd,
      graphDigest: currentGraph.graphDigest,
      scannedFilesCount: currentGraph.scannedFilesCount,
      totalSymbolsCount: currentGraph.totalSymbolsCount,
      exportedSymbolsCount: currentGraph.exportedSymbolsCount,
      edgesCount: currentGraph.edgesCount,
      rawBytes: currentGraph.rawBytes,
      skeletonBytes: currentGraph.skeletonBytes,
      estimatedRawTokens: currentGraph.estimatedRawTokens,
      estimatedSkeletonTokens: currentGraph.estimatedSkeletonTokens,
      tokenReductionRatio: currentGraph.tokenReductionRatio,
      modules: currentGraph.modules,
      edges: currentGraph.edges,
      delta,
      skeleton: request.includeSkeleton === false ? null : currentGraph.skeleton,
      summary,
    };
  };

  const resolveOracleStorePath = (cwd: string): string => path.join(cwd, '.momonga', 'oracles.json');

  const requireDirectoryCwd = async (rawCwd: string): Promise<string> => {
    const cwd = path.resolve(rawCwd);
    const cwdStat = await files.stat(cwd).catch(() => undefined);
    if (cwdStat === undefined) throw invalidRequest(`Folder "${cwd}" does not exist.`, 'cwd');
    if (!cwdStat.isDirectory()) throw invalidRequest(`Path "${cwd}" is not a directory.`, 'cwd');
    return cwd;
  };

  const readOracleStore = async (cwd: string): Promise<{ readonly exists: boolean; readonly rules: GraphOracleRule[] }> => {
    const storePath = resolveOracleStorePath(cwd);
    const text = await files.readTextFile(storePath).catch(() => undefined);
    if (text === undefined) return { exists: false, rules: [] };
    try {
      return { exists: true, rules: parseOracleStoreFile(text) };
    } catch {
      return { exists: true, rules: [] };
    }
  };

  const writeOracleStore = async (cwd: string, rules: readonly GraphOracleRule[]): Promise<string> => {
    const storePath = resolveOracleStorePath(cwd);
    await files.mkdir(path.dirname(storePath));
    await writeFileAtomically(files, random, storePath, encodeOracleStoreFile(rules), { mode: 0o644, lock });
    return storePath;
  };

  const collectWorkspaceSourceMap = async (
    cwd: string,
    maxFiles: number,
    signal: AbortSignal,
    discoveredPaths?: readonly string[],
  ): Promise<Record<string, string>> => {
    const sourcePaths =
      discoveredPaths ?? (await discoverWorkspaceFiles(cwd, maxFiles, signal)).sourcePaths;
    const selected =
      maxFiles >= DEFAULT_CODE_GRAPH_MAX_FILES
        ? prioritizeProductionPaths(sourcePaths, maxFiles)
        : [...sourcePaths].sort().slice(0, maxFiles);
    const out: Record<string, string> = {};
    for (let i = 0; i < selected.length; i += WORKSPACE_READ_BATCH_SIZE) {
      signal.throwIfAborted();
      const batch = selected.slice(i, i + WORKSPACE_READ_BATCH_SIZE);
      const loaded = await Promise.all(
        batch.map(async (rel) => {
          const read = await readCachedWorkspaceFile(path.join(cwd, rel));
          return read === undefined ? undefined : ([rel, read.content] as const);
        }),
      );
      for (const pair of loaded) {
        if (pair !== undefined) out[pair[0]] = pair[1];
      }
    }
    return out;
  };

  const collectGitHeadBaselineMap = async (
    cwd: string,
    currentFiles: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<{ readonly baselineFiles: Record<string, string>; readonly baselineLabel: string } | undefined> => {
    const [headShaRes, prefixRes] = await Promise.all([
      execHost('git', ['-C', cwd, 'rev-parse', '--short=12', 'HEAD'], { signal }).catch(() => undefined),
      execHost('git', ['-C', cwd, 'rev-parse', '--show-prefix'], { signal }).catch(() => undefined),
    ]);
    if (headShaRes === undefined || headShaRes.exitCode !== 0 || headShaRes.stdout.trim() === '') return undefined;
    const repoPrefix = prefixRes?.exitCode === 0 ? normalizeGraphPath(prefixRes.stdout) : '';
    const cleanPrefix = repoPrefix === '.' || repoPrefix === '' ? '' : repoPrefix.replace(/\/+$/, '');
    const toCwdRelative = (repoRel: string): string | undefined => {
      const norm = normalizeGraphPath(repoRel);
      if (cleanPrefix === '') return norm;
      if (norm.startsWith(`${cleanPrefix}/`)) return norm.slice(cleanPrefix.length + 1);
      return undefined;
    };

    const [diffStatusRes, untrackedRes] = await Promise.all([
      execHost('git', ['-C', cwd, 'diff', '--name-status', 'HEAD', '--', '.'], { signal }).catch(() => undefined),
      execHost('git', ['-C', cwd, 'ls-files', '--others', '--exclude-standard'], { signal }).catch(() => undefined),
    ]);
    const changedFromHead = new Map<string, 'A' | 'M' | 'D'>();
    if (diffStatusRes !== undefined && diffStatusRes.exitCode === 0) {
      for (const rawLine of diffStatusRes.stdout.split('\n')) {
        const trimmed = rawLine.trim();
        if (trimmed === '') continue;
        const parts = trimmed.split(/\t+/);
        const statusToken = parts[0] ?? '';
        if (statusToken.startsWith('R') && parts[1] !== undefined && parts[2] !== undefined) {
          const oldRel = toCwdRelative(parts[1]);
          const newRel = toCwdRelative(parts[2]);
          if (oldRel !== undefined) changedFromHead.set(oldRel, 'D');
          if (newRel !== undefined) changedFromHead.set(newRel, 'A');
        } else if (parts[1] !== undefined) {
          const rel = toCwdRelative(parts[1]);
          if (rel === undefined) continue;
          if (statusToken.startsWith('A')) changedFromHead.set(rel, 'A');
          else if (statusToken.startsWith('D')) changedFromHead.set(rel, 'D');
          else changedFromHead.set(rel, 'M');
        }
      }
    }
    if (untrackedRes !== undefined && untrackedRes.exitCode === 0) {
      for (const rawLine of untrackedRes.stdout.split('\n')) {
        const rel = normalizeGraphPath(rawLine);
        if (rel !== '') changedFromHead.set(rel, 'A');
      }
    }

    const baselineFiles: Record<string, string> = {};
    for (const [rel, content] of Object.entries(currentFiles)) {
      const status = changedFromHead.get(rel);
      if (status === undefined) {
        baselineFiles[rel] = content;
        continue;
      }
      if (status === 'A') continue;
      const gitObjPath = cleanPrefix === '' ? rel : `${cleanPrefix}/${rel}`;
      const headFile = await execHost('git', ['-C', cwd, 'show', `HEAD:${gitObjPath}`], { signal }).catch(() => undefined);
      if (headFile !== undefined && headFile.exitCode === 0 && utf8LengthWithinBound(headFile.stdout)) {
        baselineFiles[rel] = headFile.stdout;
      }
    }
    for (const [changedPath, status] of changedFromHead) {
      if (status !== 'D' || detectCodeGraphLanguage(changedPath) === undefined) continue;
      const gitObjPath = cleanPrefix === '' ? changedPath : `${cleanPrefix}/${changedPath}`;
      const headFile = await execHost('git', ['-C', cwd, 'show', `HEAD:${gitObjPath}`], { signal }).catch(() => undefined);
      if (headFile !== undefined && headFile.exitCode === 0 && utf8LengthWithinBound(headFile.stdout)) {
        baselineFiles[changedPath] = headFile.stdout;
      }
    }
    return { baselineFiles, baselineLabel: `HEAD (${headShaRes.stdout.trim()})` };
  };

  const loadGitHistoryForOracles = async (
    cwd: string,
    maxCommits: number,
    maxFiles: number,
    signal: AbortSignal,
  ): Promise<HistoricalCommit[]> => {
    const [revListRes, prefixRes] = await Promise.all([
      execHost('git', ['-C', cwd, 'rev-list', `--max-count=${maxCommits}`, '--reverse', 'HEAD'], { signal }).catch(() => undefined),
      execHost('git', ['-C', cwd, 'rev-parse', '--show-prefix'], { signal }).catch(() => undefined),
    ]);
    if (revListRes === undefined || revListRes.exitCode !== 0) return [];
    const hashes = revListRes.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /^[0-9a-f]{7,64}$/i.test(line));
    if (hashes.length < 2) return [];

    const repoPrefix = prefixRes?.exitCode === 0 ? normalizeGraphPath(prefixRes.stdout) : '';
    const cleanPrefix = repoPrefix === '.' || repoPrefix === '' ? '' : repoPrefix.replace(/\/+$/, '');
    const blobCache = new Map<string, string | null>();
    const commits: HistoricalCommit[] = [];

    for (const hash of hashes) {
      signal.throwIfAborted();
      const treeTarget = cleanPrefix === '' ? hash : `${hash}:${cleanPrefix}`;
      const lsTree = await execHost('git', ['-C', cwd, 'ls-tree', '-r', treeTarget], { signal }).catch(() => undefined);
      if (lsTree === undefined || lsTree.exitCode !== 0) continue;

      const rawEntries: { readonly relPath: string; readonly oid: string }[] = [];
      for (const rawLine of lsTree.stdout.split('\n')) {
        const tabIdx = rawLine.indexOf('\t');
        if (tabIdx <= 0) continue;
        const meta = rawLine.slice(0, tabIdx).trim().split(/\s+/);
        const type = meta[1];
        const oid = meta[2];
        const relPath = normalizeGraphPath(rawLine.slice(tabIdx + 1));
        if (type !== 'blob' || oid === undefined || relPath === '') continue;
        if (relPath.split('/').some((seg) => CODE_GRAPH_SKIPPED_DIRS.has(seg))) continue;
        if (detectCodeGraphLanguage(relPath) === undefined) continue;
        rawEntries.push({ relPath, oid });
      }
      const oidByPath = new Map(rawEntries.map((e) => [e.relPath, e.oid]));
      const selectedPaths = prioritizeProductionPaths(
        rawEntries.map((e) => e.relPath),
        maxFiles,
      );
      const commitFiles: Record<string, string> = {};
      for (const relPath of selectedPaths) {
        const oid = oidByPath.get(relPath);
        if (oid === undefined) continue;
        let text = blobCache.get(oid);
        if (text === undefined) {
          const catRes = await execHost('git', ['-C', cwd, 'cat-file', '-p', oid], { signal }).catch(() => undefined);
          if (catRes !== undefined && catRes.exitCode === 0 && utf8LengthWithinBound(catRes.stdout) && !catRes.stdout.includes('\u0000')) {
            text = catRes.stdout;
          } else {
            text = null;
          }
          blobCache.set(oid, text);
        }
        if (text !== null) {
          commitFiles[relPath] = text;
        }
      }
      commits.push({ id: hash.slice(0, 12), message: hash.slice(0, 12), files: commitFiles });
    }
    return commits;
  };

  const countOracleLifecycles = (rules: readonly GraphOracleRule[]) => ({
    activeCount: rules.filter((r) => r.lifecycle === 'active').length,
    demotedCount: rules.filter((r) => r.lifecycle === 'demoted').length,
    candidateCount: rules.filter((r) => r.lifecycle === 'candidate').length,
  });

  const listOracles: WorkflowService['listOracles'] = async (request, signal) => {
    signal.throwIfAborted();
    const cwd = await requireDirectoryCwd(request.cwd);
    const storePath = resolveOracleStorePath(cwd);
    const { rules } = await readOracleStore(cwd);
    const counts = countOracleLifecycles(rules);
    return {
      root: cwd,
      storePath,
      rules: rules.map(ruleToView),
      ...counts,
      summary:
        rules.length === 0
          ? `No CodeGraph oracles stored in ${storePath}. Run /oracle evolve to mine and backtest rules from git history.`
          : `CodeGraph oracles: ${counts.activeCount} active, ${counts.demotedCount} demoted, ${counts.candidateCount} candidate (${rules.length} total).`,
    };
  };

  const evolveOracles: WorkflowService['evolveOracles'] = async (request, signal) => {
    const cwd = await requireDirectoryCwd(request.cwd);
    const maxCommits = Math.min(100, Math.max(2, request.maxCommits ?? DEFAULT_ORACLE_MAX_COMMITS));
    const maxFiles =
      request.maxFiles === undefined
        ? ORACLE_HISTORY_MAX_FILES
        : Math.min(CODE_GRAPH_MAX_FILES_CAP, Math.max(1, request.maxFiles));
    const dryRun = request.dryRun === true;
    const storePath = resolveOracleStorePath(cwd);

    const commits = await loadGitHistoryForOracles(cwd, maxCommits, maxFiles, signal);
    const existing = await readOracleStore(cwd);
    if (commits.length < 2) {
      return {
        root: cwd,
        storePath,
        dryRun,
        commitsScanned: commits.length,
        candidatesMined: 0,
        promotedCount: 0,
        demotedCount: 0,
        rules: existing.rules.map(ruleToView),
        summary: `Scanned ${commits.length} commit(s) in ${cwd}: at least 2 git commits are needed to evolve CodeGraph oracles.`,
      };
    }

    const candidates = mineOracleCandidatesFromHistory(commits);
    const evaluated = backtestAndPromoteOracles(candidates, commits);
    const merged = mergeOracleRules(existing.rules, evaluated);
    if (!dryRun) {
      await writeOracleStore(cwd, merged);
    }

    const promotedCount = evaluated.filter((r) => r.lifecycle === 'active').length;
    const demotedCount = evaluated.filter((r) => r.lifecycle === 'demoted').length;
    return {
      root: cwd,
      storePath,
      dryRun,
      commitsScanned: commits.length,
      candidatesMined: candidates.length,
      promotedCount,
      demotedCount,
      rules: merged.map(ruleToView),
      summary: `${dryRun ? '[dry-run] ' : ''}Scanned ${commits.length} commit(s): mined ${candidates.length} candidate(s), promoted ${promotedCount} (FP=0), demoted ${demotedCount}; stored ${merged.length} rule(s).`,
    };
  };

  const checkOracles: WorkflowService['checkOracles'] = async (request, signal) => {
    const cwd = await requireDirectoryCwd(request.cwd);
    const maxFiles =
      request.maxFiles === undefined
        ? ORACLE_WORKSPACE_MAX_FILES
        : Math.min(CODE_GRAPH_MAX_FILES_CAP, Math.max(1, request.maxFiles));
    const { rules } = await readOracleStore(cwd);
    const activeRulesCount = rules.filter((r) => r.lifecycle === 'active').length;
    const currentFiles = await collectWorkspaceSourceMap(cwd, maxFiles, signal);
    const headBaseline =
      request.sinceHead === false ? undefined : await collectGitHeadBaselineMap(cwd, currentFiles, signal);
    const baselineFiles = headBaseline?.baselineFiles ?? currentFiles;
    const report = evaluateOracles(rules, baselineFiles, currentFiles, {
      includeInactive: request.includeInactive === true,
    });
    const violations = report.violations.map(violationToView);
    return {
      root: cwd,
      passed: report.passed,
      activeRulesCount,
      violations,
      delta: headBaseline === undefined ? null : report.delta,
      summary: report.passed
        ? `OracleCheck passed (${activeRulesCount} active rule(s) evaluated).`
        : `OracleCheck found ${violations.length} violation(s) across ${activeRulesCount} active rule(s).`,
    };
  };

  const mutateOracle: WorkflowService['mutateOracle'] = async (request, signal) => {
    signal.throwIfAborted();
    const cwd = await requireDirectoryCwd(request.cwd);
    const storePath = resolveOracleStorePath(cwd);
    const { rules } = await readOracleStore(cwd);
    if (!rules.some((r) => r.id === request.ruleId)) {
      throw notFound(`CodeGraph oracle rule "${request.ruleId}" was not found in ${storePath}.`);
    }
    const updated =
      request.action === 'override'
        ? recordOracleOverride(rules, request.ruleId)
        : restoreOracleRule(rules, request.ruleId);
    await writeOracleStore(cwd, updated);
    const mutated = updated.find((r) => r.id === request.ruleId)!;
    return {
      root: cwd,
      storePath,
      rule: ruleToView(mutated),
      summary:
        request.action === 'override'
          ? `Overrode oracle "${mutated.id}" -> demoted (overrideCount=${mutated.overrideCount}).`
          : `Restored oracle "${mutated.id}" -> active.`,
    };
  };

  const reconstructPreRunFiles = async (
    cwd: string,
    currentFiles: Readonly<Record<string, string>>,
    stepsByFile: ReadonlyMap<string, readonly MutatedFileStep[]>,
    signal: AbortSignal,
  ): Promise<Record<string, string>> => {
    const baselineFiles: Record<string, string> = { ...currentFiles };
    for (const [filePath, steps] of stepsByFile) {
      if (!isPathWithin(cwd, filePath)) continue;
      const rel = normalizeGraphPath(path.relative(cwd, filePath));
      if (detectCodeGraphLanguage(rel) === undefined) continue;
      if (steps[0]?.createdFile === true) {
        delete baselineFiles[rel];
        continue;
      }
      let restoredText: string | undefined = baselineFiles[rel];
      let allReversible = restoredText !== undefined;
      for (const step of [...steps].reverse()) {
        if (step.hunks === undefined || step.diffOmitted !== undefined || restoredText === undefined) {
          allReversible = false;
          break;
        }
        restoredText = applyReverseHunks(restoredText, step.hunks);
        if (restoredText === undefined) {
          allReversible = false;
          break;
        }
      }
      if (allReversible && restoredText !== undefined) {
        baselineFiles[rel] = restoredText;
        continue;
      }
      const gitShow = await execHost('git', ['-C', cwd, 'show', `HEAD:${rel}`], { signal }).catch(() => undefined);
      if (gitShow !== undefined && gitShow.exitCode === 0 && utf8LengthWithinBound(gitShow.stdout)) {
        baselineFiles[rel] = gitShow.stdout;
      }
    }
    return baselineFiles;
  };

  const SAFE_TEST_PATH_PATTERN = /^[A-Za-z0-9._/-]+$/;
  const isSafeRelativeTestPath = (rel: string): boolean =>
    SAFE_TEST_PATH_PATTERN.test(rel) && !rel.startsWith('-') && !rel.startsWith('/') && !rel.split('/').includes('..');

  const fileExists = async (absPath: string): Promise<boolean> => {
    const stat = await files.stat(absPath).catch(() => undefined);
    return stat !== undefined && stat.isFile();
  };

  const resolveImpactedTestCommand = async (
    cwd: string,
    impactedTests: readonly string[],
  ): Promise<string | undefined> => {
    const safeTests = impactedTests.filter(isSafeRelativeTestPath);
    if (safeTests.length === 0) return undefined;

    const pkgPath = path.join(cwd, 'package.json');
    if (await fileExists(pkgPath)) {
      const jsTests = safeTests.filter((p) => /\.[cm]?[jt]sx?$/.test(p));
      if (jsTests.length > 0) {
        if (await fileExists(path.join(cwd, 'node_modules', '.bin', 'vitest'))) {
          return `node_modules/.bin/vitest run ${jsTests.join(' ')}`;
        }
        if (await fileExists(path.join(cwd, 'node_modules', '.bin', 'jest'))) {
          return `node_modules/.bin/jest -- ${jsTests.join(' ')}`;
        }
        const pkgText = await files.readTextFile(pkgPath).catch(() => undefined);
        const pkgUsesNodeTest = pkgText !== undefined && /node\s+--test/.test(pkgText);
        let testUsesNodeTest = false;
        if (!pkgUsesNodeTest) {
          for (const rel of jsTests.slice(0, 5)) {
            const text = await files.readTextFile(path.join(cwd, rel)).catch(() => undefined);
            if (text !== undefined && /['"]node:test['"]/.test(text)) {
              testUsesNodeTest = true;
              break;
            }
          }
        }
        if (pkgUsesNodeTest || testUsesNodeTest) {
          return `node --test ${jsTests.join(' ')}`;
        }
      }
    }

    if (await fileExists(path.join(cwd, 'go.mod'))) {
      const goTests = safeTests.filter((p) => p.endsWith('_test.go'));
      if (goTests.length > 0) {
        const dirs = [...new Set(goTests.map((p) => {
          const dir = path.posix.dirname(p);
          return dir === '.' ? '.' : `./${dir}`;
        }))].sort();
        return `go test ${dirs.join(' ')}`;
      }
    }

    if ((await fileExists(path.join(cwd, 'pyproject.toml'))) || (await fileExists(path.join(cwd, 'pytest.ini')))) {
      const pyTests = safeTests.filter((p) => p.endsWith('.py'));
      if (pyTests.length > 0) {
        return `pytest -q ${pyTests.join(' ')}`;
      }
    }

    return undefined;
  };

  const collectLspErrorsForPaths = async (
    cwd: string,
    relPaths: readonly string[],
    currentFiles: Readonly<Record<string, string>>,
    lsp: LspHost | undefined,
    signal: AbortSignal,
    maxFiles: number,
  ): Promise<string[]> => {
    if (lsp === undefined || relPaths.length === 0) return [];
    const lines: string[] = [];
    for (const rel of relPaths.slice(0, maxFiles)) {
      if (signal.aborted) break;
      const content = currentFiles[rel];
      if (content === undefined) continue;
      const absPath = path.join(cwd, rel);
      const diagnostics = await lsp.diagnosticsAfterWrite(absPath, content, signal).catch(() => []);
      for (const diag of diagnostics) {
        if (diag.severity !== 'error') continue;
        const line = diag.range.start.line + 1;
        const col = diag.range.start.character + 1;
        lines.push(`${rel}:${line}:${col} [error] ${diag.message}`);
        if (lines.length >= 12) return lines;
      }
    }
    return lines;
  };

  const withTimeoutSignal = async <T>(
    parent: AbortSignal | undefined,
    boundMs: number,
    fn: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> => {
    const controller = new AbortController();
    const timer = timers.setTimeout(() => controller.abort(new Error(`Timed out after ${boundMs}ms`)), boundMs);
    const signal = parent === undefined ? controller.signal : AbortSignal.any([parent, controller.signal]);
    try {
      return await fn(signal);
    } finally {
      timers.clearTimeout(timer);
    }
  };

  const triggerOracleWarmup = (cwd: string): Promise<void> => {
    const existing = oracleWarmups.get(cwd);
    if (existing !== undefined) return existing;
    const warmup = withTimeoutSignal(undefined, ORACLE_WARMUP_BOUND_MS, (signal) =>
      evolveOracles({ cwd, maxCommits: DEFAULT_ORACLE_MAX_COMMITS, dryRun: false }, signal),
    )
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        oracleWarmups.delete(cwd);
      });
    oracleWarmups.set(cwd, warmup);
    return warmup;
  };

  const matchingAutoSkillGuards = async (
    cwd: string,
    needles: readonly string[],
  ): Promise<WorkspaceAutoSkillView[]> => {
    const cleanNeedles = needles.filter((n) => n !== '');
    if (cleanNeedles.length === 0) return [];
    const autoSkills = await listAutoSkills(cwd).catch(() => [] as WorkspaceAutoSkillView[]);
    const matched: WorkspaceAutoSkillView[] = [];
    for (const skill of autoSkills) {
      const absSkill = path.resolve(cwd, skill.path);
      const body = await files.readTextFile(absSkill).catch(() => '');
      if (cleanNeedles.some((needle) => body.includes(needle))) {
        matched.push(skill);
      }
    }
    return matched.slice(0, 3);
  };

  const inspectPostWriteBlastRadius: WorkflowService['inspectPostWriteBlastRadius'] = async (input) => {
    if (!isPathWithin(input.cwd, input.filePath)) return '';
    const relPath = normalizeGraphPath(path.relative(input.cwd, input.filePath));
    if (relPath === '') return '';

    const formatStandaloneGuards = (skills: readonly WorkspaceAutoSkillView[]): string => {
      if (skills.length === 0) return '';
      return `\n\nAuto-skill guards:\n${skills.map((s) => `- Auto-skill guard (${s.name}): ${s.triggerSummary}`).join('\n')}`;
    };

    if (detectCodeGraphLanguage(relPath) === undefined) {
      return formatStandaloneGuards(await matchingAutoSkillGuards(input.cwd, [relPath]));
    }

    return withTimeoutSignal(input.signal, POST_WRITE_BLAST_RADIUS_BOUND_MS, async (boundedSignal) => {
      let loadedWorkspace: Record<string, string> | undefined;
      const report = await inspectSingleFileBlastRadius({
        relPath,
        preContent: input.preContent,
        postContent: input.postContent,
        loadWorkspaceAndRules: async () => {
          const storeState = await readOracleStore(input.cwd);
          if (!storeState.exists) {
            void triggerOracleWarmup(input.cwd);
          }
          loadedWorkspace = await collectWorkspaceSourceMap(input.cwd, ORACLE_WORKSPACE_MAX_FILES, boundedSignal);
          return {
            workspaceFiles: loadedWorkspace,
            activeRules: storeState.rules.filter((r) => r.lifecycle === 'active'),
          };
        },
      }).catch(() => null);

      if (report === null) {
        return formatStandaloneGuards(await matchingAutoSkillGuards(input.cwd, [relPath]));
      }

      const currentFiles = loadedWorkspace === undefined ? {} : { ...loadedWorkspace, [report.relPath]: input.postContent };
      const lspErrors = await collectLspErrorsForPaths(
        input.cwd,
        report.referencingCallers,
        currentFiles,
        input.lsp,
        boundedSignal,
        5,
      );

      const changedNames = [...new Set(report.mutatedExports.map((s) => `${s.symbolName} (${s.change})`))];
      const sections: string[] = [`\n\nBlast radius (${changedNames.join(', ')}):`];
      if (report.referencingCallers.length > 0) {
        const shown = report.referencingCallers.slice(0, 8);
        const more = report.referencingCallers.length > 8 ? `, +${report.referencingCallers.length - 8} more` : '';
        sections.push(`- Referencing callers: ${shown.join(', ')}${more}`);
      } else if (report.otherDirectImporters.length > 0) {
        const shown = report.otherDirectImporters.slice(0, 8);
        const more = report.otherDirectImporters.length > 8 ? `, +${report.otherDirectImporters.length - 8} more` : '';
        sections.push(`- Direct importers: ${shown.join(', ')}${more}`);
      }
      if (report.coChangeTargets.length > 0) {
        sections.push(`- Co-change contract files: ${report.coChangeTargets.join(', ')}`);
      }
      for (const violation of report.staticViolations) {
        sections.push(`- ${violation.message}`);
      }
      for (const errLine of lspErrors) {
        sections.push(`- [LSP error] ${errLine}`);
      }
      const relevantSkills = await matchingAutoSkillGuards(input.cwd, [report.relPath, ...report.referencingCallers.slice(0, 6)]);
      for (const skill of relevantSkills) {
        sections.push(`- Auto-skill guard (${skill.name}): ${skill.triggerSummary}`);
      }
      return sections.join('\n');
    });
  };

  const checkStopGateOracles: WorkflowService['checkStopGateOracles'] = async (input, signal) => {
    const cwd = await requireDirectoryCwd(input.cwd);
    let storeState = await readOracleStore(cwd);
    if (!storeState.exists) {
      await triggerOracleWarmup(cwd);
      storeState = await readOracleStore(cwd);
    }

    const activeRules = storeState.rules.filter((r) => r.lifecycle === 'active');
    const effectiveRules = ensureWorkspaceImpactVerifiedRule(activeRules);
    const maxAttempts = input.maxRetries + 1;
    const attempt = input.priorRejections + 1;
    const run = store.getRun(input.runId);
    const stepsByFile = run === undefined ? new Map<string, MutatedFileStep[]>() : collectMutatedSteps([run], 0);
    if (stepsByFile.size === 0 && input.priorRejections === 0) {
      return { kind: 'skipped', reason: 'no_source_mutations' };
    }

    const discovered = await discoverWorkspaceFiles(cwd, ORACLE_WORKSPACE_MAX_FILES, signal);
    const currentFiles = await collectWorkspaceSourceMap(cwd, ORACLE_WORKSPACE_MAX_FILES, signal, discovered.sourcePaths);
    const baselineFiles = await reconstructPreRunFiles(cwd, currentFiles, stepsByFile, signal);
    const report = evaluateOracles(effectiveRules, baselineFiles, currentFiles);

    const violations = report.violations.map(violationToView);
    if (input.priorRejections > 0 && !input.hasNewEdits && violations.length === 0 && stepsByFile.size === 0) {
      violations.push({
        ruleId: 'codegraph_oracle',
        kind: 'impact_verified',
        message: '[ORACLE retry] No file edits were applied on retry after an earlier check failure.',
        affectedPaths: [],
      });
    }

    // Layer B: Check LSP error diagnostics across modified/added files and transitively impacted callers
    if (input.lsp !== undefined) {
      const lspCandidates = new Set<string>([
        ...report.delta.modifiedModules,
        ...report.delta.addedModules,
        ...report.delta.impactedModules,
      ]);
      const lspErrors = await withTimeoutSignal(signal, STOP_GATE_LSP_BOUND_MS, (lspSignal) =>
        collectLspErrorsForPaths(
          cwd,
          [...lspCandidates].sort(),
          currentFiles,
          input.lsp,
          lspSignal,
          12,
        ),
      );
      if (lspErrors.length > 0) {
        const affectedPaths = [...new Set(lspErrors.map((line) => line.split(':')[0] ?? '').filter((p) => p !== ''))].sort();
        violations.push({
          ruleId: 'lsp:impacted_diagnostics',
          kind: 'impact_verified',
          message: `[LSP error] Impacted files have compiler/type errors:\n${lspErrors.map((line) => `  ${line}`).join('\n')}`,
          affectedPaths,
        });
      }
    }

    // Layer B2: Zero-config project TypeScript typecheck gate when TS files were modified
    const touchedSourcePaths = [...new Set([...report.delta.modifiedModules, ...report.delta.addedModules])];
    if (
      violations.length === 0 &&
      input.runImpactedTests !== undefined &&
      touchedSourcePaths.some((p) => /\.(?:ts|tsx|mts|cts)$/.test(p)) &&
      (await fileExists(path.join(cwd, 'tsconfig.json'))) &&
      (await fileExists(path.join(cwd, 'node_modules', '.bin', 'tsc')))
    ) {
      const tscRes = await input.runImpactedTests({
        command: 'node_modules/.bin/tsc --noEmit --pretty false',
        testPaths: [],
      });
      if (tscRes === 'interrupted') {
        throw signal.reason instanceof Error ? signal.reason : new Error('TypeScript check interrupted');
      }
      if (tscRes !== 'denied' && !tscRes.passed) {
        const errorLines = tscRes.output
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => /:\s*error\s+TS\d+:/.test(line));
        const onlyCompositeRefError =
          errorLines.length > 0 && errorLines.every((line) => /error\s+TS6310:/.test(line));
        if (!onlyCompositeRefError) {
          const affected = new Set<string>();
          for (const line of errorLines) {
            const match = /^([^\s(:]+)\(\d+,\d+\):\s+error\s+TS\d+:/.exec(line);
            if (match?.[1] !== undefined) affected.add(normalizeGraphPath(match[1]));
          }
          const snippet = (errorLines.length > 0 ? errorLines.slice(0, 12).join('\n') : tscRes.output).slice(0, 1500);
          violations.push({
            ruleId: 'typecheck:tsc',
            kind: 'impact_verified',
            message: `[TypeScript check failed] node_modules/.bin/tsc --noEmit --pretty false exited with ${tscRes.exitCode ?? 2}:\n${snippet}`,
            affectedPaths: [...affected].sort(),
          });
        }
      }
    }

    // Layer C: Zero-config impacted test discovery and execution when static/LSP/typecheck pass
    let impactedTestsPassed: string[] | undefined;
    if (violations.length === 0 && input.runImpactedTests !== undefined) {
      if (touchedSourcePaths.length > 0) {
        const impactedTests = discoverImpactedTestPaths(report.currentGraph, touchedSourcePaths, discovered.sourcePaths);
        const command = await resolveImpactedTestCommand(cwd, impactedTests);
        if (command !== undefined) {
          const testRes = await input.runImpactedTests({ command, testPaths: impactedTests });
          if (testRes === 'interrupted') {
            throw signal.reason instanceof Error ? signal.reason : new Error('Impacted test run interrupted');
          }
          if (testRes !== 'denied') {
            if (!testRes.passed) {
              const formatted = (formatTestOutput(testRes.output) ?? testRes.output).slice(0, 1500);
              violations.push({
                ruleId: 'test:impacted',
                kind: 'impact_verified',
                message: `[Impacted test failed] ${command} exited with ${testRes.exitCode ?? 1}:\n${formatted}`,
                affectedPaths: [...impactedTests],
              });
            } else {
              impactedTestsPassed = impactedTests;
            }
          }
        }
      }
    }

    if (violations.length === 0) {
      const priorViolations = priorStopGateViolationsByRunId.get(input.runId);
      if (priorViolations !== undefined && priorViolations.length > 0) {
        priorStopGateViolationsByRunId.delete(input.runId);
        const firstRule = priorViolations[0]!.ruleId;
        const skillName = slugifySkillName(`gate-${firstRule}`);
        const relSkillPath = `.momonga/skills/${skillName}/SKILL.md`;
        const absSkillPath = path.resolve(cwd, relSkillPath);
        if (isPathWithin(cwd, absSkillPath)) {
          const affected = [...new Set(priorViolations.flatMap((v) => v.affectedPaths))];
          const trigger = (priorViolations[0]!.message.split('\n')[0] ?? firstRule).slice(0, 140);
          const desc = `Auto-learned Stage-1 gate guard for ${firstRule}: ${trigger}`.replace(/["\r\n]/g, ' ').slice(0, 140);
          const content = [
            '---',
            `name: ${skillName}`,
            `description: "${desc}"`,
            '---',
            '',
            `# ${skillName}`,
            '',
            'Automatically crystallized by MomongaCode after recovering from a Stage-1 stop-gate failure.',
            '',
            '## Trigger',
            trigger,
            '',
            '## Impacted Files',
            ...(affected.length > 0 ? affected.map((p) => `- File: \`${p}\``) : ['- None recorded']),
            '',
            '## Required Verification',
            '- Verify contracts, types, and impacted tests before finishing.',
            '',
          ].join('\n');
          await files.mkdir(path.dirname(absSkillPath));
          await writeFileAtomically(files, random, absSkillPath, content, { mode: 0o644, lock }).catch(() => undefined);
        }
      }
      return {
        kind: 'passed',
        activeRulesCount: effectiveRules.length,
        ...(impactedTestsPassed === undefined ? {} : { impactedTestsPassed }),
      };
    }

    priorStopGateViolationsByRunId.set(input.runId, [...violations]);
    if (input.priorRejections < input.maxRetries) {
      return { kind: 'rejected', violations, attempt, maxAttempts };
    }
    return { kind: 'exhausted', violations, attempt, maxAttempts };
  };

  const proofsFor = (cwd: string): AppProofRecordView[] => [...(proofHistory.get(cwd) ?? [])];

  const recordProof = (cwd: string, proof: AppProofRecordView): void => {
    const existing = proofHistory.get(cwd) ?? [];
    proofHistory.set(cwd, [proof, ...existing.filter((item) => item.id !== proof.id)].slice(0, APP_PROOF_MAX_HISTORY));
  };

  const slugifySkillName = (raw: string): string => {
    const base = raw
      .toLowerCase()
      .replace(/^file:\/\//, '')
      .replace(/^https?:\/\//, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
    return `auto-${base || 'proof-fix'}`;
  };

  const parseAutoSkillMetadata = (relPath: string, text: string): WorkspaceAutoSkillView | undefined => {
    const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    const fm = fmMatch?.[1] ?? '';
    const nameMatch = /^name:\s*(.+)$/m.exec(fm);
    const descMatch = /^description:\s*(.+)$/m.exec(fm);
    const name = (nameMatch?.[1] ?? path.basename(path.dirname(relPath))).trim().replace(/^["']|["']$/g, '');
    const description = (descMatch?.[1] ?? 'Auto-crystallized failure-to-fix verification skill').trim().replace(/^["']|["']$/g, '');
    const triggerMatch = /^## Trigger\r?\n([^\r\n]+)/m.exec(text);
    const triggerSummary = (triggerMatch?.[1] ?? description).trim().slice(0, 160);
    if (name === '') return undefined;
    return { name, description, path: relPath, triggerSummary };
  };

  const listAutoSkills = async (cwd: string): Promise<WorkspaceAutoSkillView[]> => {
    const skillsDir = path.join(cwd, '.momonga', 'skills');
    const entries = await files.readdir(skillsDir).catch(() => [] as string[]);
    const results: WorkspaceAutoSkillView[] = [];
    for (const entry of entries.sort()) {
      if (!entry.startsWith('auto-')) continue;
      const skillFile = path.join(skillsDir, entry, 'SKILL.md');
      const text = await files.readTextFile(skillFile).catch(() => null);
      if (text === null) continue;
      const relPath = normalizeGraphPath(path.relative(cwd, skillFile));
      const parsed = parseAutoSkillMetadata(relPath, text);
      if (parsed !== undefined) results.push(parsed);
    }
    return results;
  };

  const crystallizeAutoSkill = async (input: {
    readonly cwd: string;
    readonly failedProof: AppProofRecordView;
    readonly passedProof: AppProofRecordView;
    readonly changedFiles: readonly WorkspaceChangedFileView[];
  }): Promise<{ name: string; relPath: string } | undefined> => {
    const slugSource = input.passedProof.label || input.passedProof.subjectUrl;
    const skillName = slugifySkillName(slugSource);
    const relPath = `.momonga/skills/${skillName}/SKILL.md`;
    const absPath = path.resolve(input.cwd, relPath);
    if (!isPathWithin(input.cwd, absPath)) return undefined;
    const causes = [
      ...input.failedProof.pageErrors.map((e) => `page error: ${e}`),
      ...input.failedProof.consoleErrors.map((e) => `console error: ${e}`),
      ...input.failedProof.networkFailures.map((e) => `network failure: ${e}`),
      ...input.failedProof.assertions.filter((a) => !a.passed).map((a) => `assertion failed: ${a.text}`),
    ];
    const triggerLine = causes[0] ?? 'Runtime failure caught by AppProof';
    const touchedFiles = input.changedFiles.map((f) => f.path);
    const callerList = [...new Set(input.changedFiles.flatMap((f) => f.blastRadius?.referencingCallers ?? []))];
    const description = `Auto-learned fix pattern for ${input.passedProof.label}: prevents ${triggerLine}`.replace(/["\r\n]/g, ' ').slice(0, 140);
    const lines = [
      '---',
      `name: ${skillName}`,
      `description: "${description}"`,
      '---',
      '',
      `# ${skillName}`,
      '',
      'Automatically crystallized by MomongaCode after a verified AppProof failure-to-fix recovery.',
      '',
      '## Trigger',
      triggerLine,
      '',
      '## Root Causes Caught',
      ...(causes.length > 0 ? causes.map((c) => `- ${c}`) : ['- Runtime check failed prior to fix']),
      '',
      '## Impacted Files and Callers',
      ...(touchedFiles.length > 0 ? touchedFiles.map((f) => `- File: \`${f}\``) : ['- None recorded against git HEAD']),
      ...(callerList.length > 0 ? [`- Blast radius callers: ${callerList.map((c) => `\`${c}\``).join(', ')}`] : []),
      '',
      '## Required Verification',
      `- Re-run \`AppProof\` against \`${input.passedProof.subjectUrl}\` and confirm 0 page errors, 0 console errors, and all assertions pass.`,
      '',
    ];
    await files.mkdir(path.dirname(absPath));
    await writeFileAtomically(files, random, absPath, lines.join('\n'), { mode: 0o644, lock });
    return { name: skillName, relPath };
  };

  const countDiffStats = (diffText: string): { addedLines: number; removedLines: number } => {
    let addedLines = 0;
    let removedLines = 0;
    for (const line of diffText.split('\n')) {
      if (line.startsWith('+++') || line.startsWith('---')) continue;
      if (line.startsWith('+')) addedLines += 1;
      else if (line.startsWith('-')) removedLines += 1;
    }
    return { addedLines, removedLines };
  };

  const truncateDiff = (raw: string): string =>
    Buffer.byteLength(raw, 'utf8') <= WORKSPACE_CHANGES_DIFF_MAX_BYTES
      ? raw
      : `${raw.slice(0, WORKSPACE_CHANGES_DIFF_MAX_BYTES)}\n... (diff truncated)`;

  const untrackedDiffText = (relPath: string, content: string): string => {
    const lines = content.replace(/\r?\n$/, '').split('\n');
    const body = lines.map((line) => `+${line}`).join('\n');
    return `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n${body}`;
  };

  const statusOfPorcelain = (xy: string): WorkspaceFileStatus => {
    if (xy === '??') return 'untracked';
    if (xy.includes('D')) return 'deleted';
    if (xy.includes('A')) return 'added';
    return 'modified';
  };

  const workspaceChanges: WorkflowService['workspaceChanges'] = async (request, signal) => {
    const cwd = await requireDirectoryCwd(request.cwd);
    const statusRes = await execHost('git', ['-C', cwd, 'status', '--porcelain=v1', '-uall'], { signal }).catch(() => undefined);
    const filesList: WorkspaceChangedFileView[] = [];
    if (statusRes !== undefined && statusRes.exitCode === 0 && statusRes.stdout.trim() !== '') {
      const storeState = await readOracleStore(cwd);
      const activeRules = storeState.rules.filter((r) => r.lifecycle === 'active');
      const currentFiles = await collectWorkspaceSourceMap(cwd, ORACLE_WORKSPACE_MAX_FILES, signal).catch(() => ({} as Record<string, string>));
      const headBaseline = await collectGitHeadBaselineMap(cwd, currentFiles, signal).catch(() => undefined);
      const seenPaths = new Set<string>();
      for (const rawLine of statusRes.stdout.split('\n')) {
        if (rawLine.length < 4) continue;
        const xy = rawLine.slice(0, 2);
        const rawPath = rawLine.slice(3).trim();
        const arrowIdx = rawPath.indexOf(' -> ');
        const relPath = normalizeGraphPath(arrowIdx >= 0 ? rawPath.slice(arrowIdx + 4) : rawPath);
        if (relPath === '' || relPath.startsWith('.momonga/') || seenPaths.has(relPath)) continue;
        seenPaths.add(relPath);
        const status = statusOfPorcelain(xy);
        let diffText = '';
        let postContent: string | null = null;
        if (status === 'untracked') {
          const absPath = path.resolve(cwd, relPath);
          if (isPathWithin(cwd, absPath)) {
            const raw = await files.readTextFile(absPath).catch(() => null);
            if (raw !== null && !raw.includes('\u0000')) {
              postContent = raw;
              diffText = truncateDiff(untrackedDiffText(relPath, raw));
            }
          }
        } else {
          const diffRes = await execHost('git', ['-C', cwd, 'diff', 'HEAD', '--', relPath], { signal }).catch(() => undefined);
          if (diffRes !== undefined && diffRes.exitCode === 0) {
            diffText = truncateDiff(diffRes.stdout);
          }
          const absPath = path.resolve(cwd, relPath);
          if (status !== 'deleted' && isPathWithin(cwd, absPath)) {
            postContent = await files.readTextFile(absPath).catch(() => null);
          }
        }
        const { addedLines, removedLines } = countDiffStats(diffText);
        let blastRadius: WorkspaceChangedFileView['blastRadius'];
        if (postContent !== null && detectCodeGraphLanguage(relPath) !== undefined) {
          const preContent = headBaseline?.baselineFiles[relPath] ?? null;
          const report = await inspectSingleFileBlastRadius({
            relPath,
            preContent,
            postContent,
            loadWorkspaceAndRules: async () => ({
              workspaceFiles: currentFiles,
              activeRules,
            }),
          }).catch(() => null);
          if (report !== null) {
            blastRadius = {
              mutatedSymbols: [...new Set(report.mutatedExports.map((s) => `${s.symbolName} (${s.change})`))],
              referencingCallers: [...report.referencingCallers],
              coChangeTargets: [...report.coChangeTargets],
              violations: report.staticViolations.map((v) => v.message),
            };
          }
        }
        filesList.push({
          path: relPath,
          status,
          addedLines,
          removedLines,
          diffText,
          ...(blastRadius === undefined ? {} : { blastRadius }),
        });
      }
    }
    const proofs = proofsFor(cwd);
    const autoSkills = await listAutoSkills(cwd);
    const branchTree = buildBranchTree(await readForkLineage(cwd));
    const totalAdded = filesList.reduce((acc, f) => acc + f.addedLines, 0);
    const totalRemoved = filesList.reduce((acc, f) => acc + f.removedLines, 0);
    const summary =
      filesList.length === 0
        ? `No uncommitted file changes (${proofs.length} captured proof(s), ${autoSkills.length} auto-skill(s)).`
        : `${filesList.length} changed file(s) (+${totalAdded} -${totalRemoved}), ${proofs.length} captured proof(s), ${autoSkills.length} auto-skill(s).`;
    return { root: cwd, summary, files: filesList, proofs, autoSkills, branchTree };
  };

  const runAppProof: WorkflowService['runAppProof'] = async (request, signal) => {
    const baseCwd = await requireDirectoryCwd(request.cwd);
    let cwd = baseCwd;
    if (request.lane !== undefined && request.lane.trim() !== '') {
      const slug = request.lane.trim().replace(/^momonga\//, '').replace(/\//g, '-');
      const lanesRoot = path.join(baseCwd, '.momonga', 'worktrees');
      const candidate = path.resolve(lanesRoot, slug);
      if (!isPathWithin(lanesRoot, candidate) || path.resolve(candidate) === path.resolve(lanesRoot)) {
        throw invalidRequest(`Invalid worktree lane name: ${request.lane}`, 'lane');
      }
      cwd = await requireDirectoryCwd(candidate);
    }
    const action = request.action ?? 'capture';
    if (action === 'list') {
      const proofs = proofsFor(cwd);
      return {
        root: cwd,
        passed: proofs.every((p) => p.passed),
        summary: proofs.length === 0 ? 'No AppProof captures recorded yet for this folder.' : `${proofs.length} AppProof capture(s) recorded.`,
        proofs,
      };
    }
    if (action === 'get') {
      const proofs = proofsFor(cwd);
      const found = request.proofId ? proofs.find((p) => p.id === request.proofId) : proofs[0];
      if (found === undefined) {
        throw notFound(request.proofId ? `AppProof "${request.proofId}" was not found.` : 'No AppProof captures recorded yet for this folder.');
      }
      return {
        root: cwd,
        passed: found.passed,
        summary: found.summary,
        proof: found,
        proofs,
      };
    }
    if (action === 'changes') {
      const changes = await workspaceChanges({ cwd }, signal);
      return {
        root: cwd,
        passed: changes.proofs.every((p) => p.passed),
        summary: changes.summary,
        proofs: changes.proofs,
        changes,
      };
    }
    if (action === 'export') {
      const proofs = proofsFor(cwd);
      const found = request.proofId ? proofs.find((p) => p.id === request.proofId) : proofs[0];
      if (found === undefined) {
        throw notFound(request.proofId ? `AppProof "${request.proofId}" was not found.` : 'No AppProof captures recorded yet to export.');
      }
      const changes = await workspaceChanges({ cwd }, signal);
      const html = renderStandaloneProofHtml({
        proof: found,
        files: changes.files,
        ...(changes.autoSkills === undefined ? {} : { autoSkills: changes.autoSkills }),
      });
      const defaultRel = `.momonga/proofs/${found.id}.html`;
      const outPath = path.resolve(cwd, request.out?.trim() || defaultRel);
      if (!isPathWithin(cwd, outPath)) {
        throw invalidRequest('out path must stay inside the project folder', 'out');
      }
      if (request.dryRun !== true) {
        await files.mkdir(path.dirname(outPath));
        await writeFileAtomically(files, random, outPath, html, { mode: 0o644, lock });
      }
      return {
        root: cwd,
        ...(request.dryRun === true ? { dryRun: true } : {}),
        passed: found.passed,
        summary:
          request.dryRun === true
            ? `[dry-run] Would export standalone HTML proof report to ${normalizeGraphPath(path.relative(cwd, outPath))}.`
            : `Exported standalone HTML proof report to ${normalizeGraphPath(path.relative(cwd, outPath))}.`,
        proof: found,
        proofs,
        writtenPath: outPath,
      };
    }

    const subjectUrl = await resolveAllowedProofUrl({
      cwd,
      ...(request.url === undefined ? {} : { url: request.url }),
      ...(request.htmlFile === undefined ? {} : { htmlFile: request.htmlFile }),
    });
    const steps = request.steps ?? [];
    for (const step of steps) {
      if (step.action === 'goto') {
        await resolveAllowedProofUrl({ cwd, url: step.url });
      }
    }
    const viewport = {
      width: request.viewport?.width ?? APP_PROOF_DEFAULT_WIDTH,
      height: request.viewport?.height ?? APP_PROOF_DEFAULT_HEIGHT,
    };
    const label = request.label?.trim() || request.htmlFile?.trim() || subjectUrl;
    if (request.dryRun === true) {
      return {
        root: cwd,
        dryRun: true,
        passed: true,
        summary: `[dry-run] AppProof validated target ${subjectUrl} with ${steps.length} step(s) at ${viewport.width}x${viewport.height}.`,
        proofs: proofsFor(cwd),
      };
    }

    const priorFailure = proofsFor(cwd).find((p) => !p.passed && p.subjectUrl === subjectUrl);
    const runner = options.appProofRunner ?? runHeadlessChromeAppProof;
    const result = await runner({ cwd, label, subjectUrl, steps, viewport, signal });
    let proof = buildProofRecord({
      label,
      subjectUrl,
      createdAt: new Date(clock.now()).toISOString(),
      result,
    });
    if (proof.passed && priorFailure !== undefined) {
      const currentChanges = await workspaceChanges({ cwd }, signal).catch(() => undefined);
      const crystallized = await crystallizeAutoSkill({
        cwd,
        failedProof: priorFailure,
        passedProof: proof,
        changedFiles: currentChanges?.files ?? [],
      }).catch(() => undefined);
      if (crystallized !== undefined) {
        proof = {
          ...proof,
          autoSkillName: crystallized.name,
          autoSkillPath: crystallized.relPath,
          summary: `${proof.summary} Crystallized skill: ${crystallized.name} (${crystallized.relPath}).`,
          markdownSummary: `${proof.markdownSummary}\n- **Auto-Crystallized Skill**: \`${crystallized.name}\` (\`${crystallized.relPath}\`)`,
        };
      }
    }
    recordProof(cwd, proof);

    let writtenPath: string | undefined;
    if (request.out !== undefined && request.out.trim() !== '') {
      const outPath = path.resolve(cwd, request.out.trim());
      if (!isPathWithin(cwd, outPath)) {
        throw invalidRequest('out path must stay inside the project folder', 'out');
      }
      await files.mkdir(path.dirname(outPath));
      await writeFileAtomically(files, random, outPath, `${proof.markdownSummary}\n`, { mode: 0o644, lock });
      writtenPath = outPath;
    }

    return {
      root: cwd,
      passed: proof.passed,
      summary: proof.summary,
      proof,
      proofs: proofsFor(cwd),
      ...(writtenPath === undefined ? {} : { writtenPath }),
    };
  };

  return {
    undoSession,
    forkSession,
    manageWorktree,
    provisionSubagentWorktree,
    cleanupSubagentWorktreeIfClean,
    mcpQuotaStatus,
    reapMcpServers,
    consultAdvisor,
    watchJob,
    buildCodeGraph,
    listOracles,
    evolveOracles,
    checkOracles,
    mutateOracle,
    runAppProof,
    workspaceChanges,
    inspectPostWriteBlastRadius,
    checkStopGateOracles,
  };
};

export { ADVISOR_CONSULT_TOOL_NAME };
