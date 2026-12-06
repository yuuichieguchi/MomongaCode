import path from 'node:path';
import { defaultSecuritySettings, mergeSkillPolicySpec } from '@momonga/config';
import {
  ATTESTATION_SCHEMA_VERSION,
  MINIMAL_CHILD_PATH,
  createHostExec,
  ensureAttestationKeyPair,
  formatAttestationMarkdown,
  isProofCarryingAttestation,
  parseOutsideJson,
  sha256Hex,
  signAttestation,
  systemWaitTiming,
  verifyAttestation,
  writeFileAtomically,
} from '@momonga/foundation';
import type {
  AttestationGitSnapshot,
  AttestationPayload,
  AttestationVerificationResult,
  Clock,
  FileSystem,
  HelperSelf,
  KernelLockMechanism,
  ProofCarryingAttestation,
  Random,
} from '@momonga/foundation';
import { RULE_VERIFY_BUDGET_MS } from '@momonga/protocol';
import type {
  CostBreakdownView,
  GatewayCostReportView,
  RunSkillSourceResponse,
  RunSkillSourceStep,
  RunTraceView,
  SkillPolicySpec,
  TraceAttestationEvidence,
} from '@momonga/protocol';
import { formatSandboxCheckReport, runSandboxCheck } from '@momonga/sandbox';
import type { SandboxCheckOptions, SandboxCheckReport } from '@momonga/sandbox';
import { distillVerifiedSkill, narrowingNotesOf } from '@momonga/skills';
import type { RuntimeStore, Session } from '@momonga/store';
import { createDiagnosticsTools } from '@momonga/tools';
import type {
  CostInspectInput,
  DiagnosticsToolPort,
  DiagnosticsToolResult,
  PolicyVerifyInput,
  SkillEvolveInput,
  SkillInspectInput,
  TraceAttestInput,
  TraceInspectInput,
} from '@momonga/tools';
import { openZ3, resolveInstalledZ3, verifyPolicyFiles, verifyVigilAndSkillGuard } from '@momonga/verify';
import type { Z3Source } from '@momonga/verify';
import type { DiagnosticsPort, SettingsPort, SkillsPort } from '../ports.ts';
import type { PolicyVerification } from './folder-verification.ts';
import type { SandboxKind } from './sandbox-kind.ts';

export type DiagnosticsPortOptions = {
  readonly store: RuntimeStore;
  readonly home: string;
  readonly platform: NodeJS.Platform;
  readonly clock: Clock;
  readonly files: FileSystem;
  readonly random: Random;
  readonly lock: KernelLockMechanism;
  readonly helperSelf: HelperSelf;
  readonly tmpdir: string;
  readonly sandboxKind: (signal: AbortSignal) => Promise<SandboxKind>;
  readonly skills: SkillsPort;
  readonly settings: SettingsPort;
  readonly policyVerification: PolicyVerification;
  readonly runTrace: (runId: string, signal: AbortSignal) => Promise<RunTraceView | undefined>;
  readonly runCost: (
    runs: readonly { runId: string; sessionId: string }[],
    signal: AbortSignal,
    includeRunless: boolean,
  ) => Promise<{ report: GatewayCostReportView; text: string }>;
  readonly runCostBreakdown: (
    runs: readonly { runId: string; sessionId: string }[],
    signal: AbortSignal,
    includeRunless: boolean,
  ) => Promise<{ breakdown: CostBreakdownView; text: string }>;
  readonly z3Source?: Z3Source;
  readonly runSandboxCheckFn?: (options: SandboxCheckOptions) => Promise<SandboxCheckReport>;
};

const isPathWithin = (root: string, target: string): boolean => {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

const resolveInsideWorkspace = (cwd: string, candidate: string): { ok: true; absolutePath: string } | { ok: false; reason: string } => {
  const trimmed = candidate.trim();
  if (trimmed === '') return { ok: false, reason: 'Path must not be empty.' };
  const resolved = path.resolve(cwd, trimmed);
  if (!isPathWithin(cwd, resolved)) {
    return { ok: false, reason: `Path ${candidate} resolves outside the workspace (${cwd}).` };
  }
  return { ok: true, absolutePath: resolved };
};

const execGit = createHostExec({ PATH: MINIMAL_CHILD_PATH });

const runGitCommand = async (cwd: string, args: readonly string[], signal: AbortSignal): Promise<string | undefined> => {
  try {
    const result = await execGit('git', ['-C', cwd, ...args], { signal });
    return result.exitCode === 0 ? result.stdout : undefined;
  } catch {
    return undefined;
  }
};

const collectGitSnapshot = async (cwd: string, signal: AbortSignal): Promise<AttestationGitSnapshot> => {
  const [headRaw, branchRaw, statusRaw, diffRaw, filesRaw] = await Promise.all([
    runGitCommand(cwd, ['rev-parse', 'HEAD'], signal),
    runGitCommand(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], signal),
    runGitCommand(cwd, ['status', '--porcelain'], signal),
    runGitCommand(cwd, ['diff', 'HEAD'], signal),
    runGitCommand(cwd, ['diff', '--name-only', 'HEAD'], signal),
  ]);
  const headCommit = headRaw === undefined || headRaw.trim() === '' ? null : headRaw.trim();
  const branchText = branchRaw?.trim();
  const branch = branchText === undefined || branchText === '' || branchText === 'HEAD' ? null : branchText;
  const worktreeDirty = statusRaw !== undefined && statusRaw.trim() !== '';
  const diffSha256 = sha256Hex(diffRaw ?? '');
  const changedFiles =
    filesRaw === undefined
      ? []
      : filesRaw
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line !== '')
          .sort();
  return { headCommit, branch, worktreeDirty, diffSha256, changedFiles };
};

const formatAttestationVerification = (result: AttestationVerificationResult, filePath: string): string => {
  const lines = [
    `attestation ${filePath}: ${result.ok ? 'VALID' : 'INVALID'}`,
    `  key: ${result.keyId} (${result.keyTrusted ? 'trusted' : 'self-contained'})`,
    `  signature: ${result.signatureValid ? 'valid' : 'invalid'}`,
    `  ledger: ${result.ledgerValid ? 'valid' : 'invalid'}`,
  ];
  if (result.gitMatched !== null) {
    lines.push(`  git workspace: ${result.gitMatched ? 'matched' : 'mismatch'}`);
  }
  for (const finding of result.findings) {
    lines.push(`  finding: ${finding}`);
  }
  return lines.join('\n');
};

const defaultRunIdFor = (store: RuntimeStore, session: Session, currentRunId: string, preferPreviousCompleted: boolean): string => {
  if (!preferPreviousCompleted) return currentRunId;
  const completed = store
    .listRuns(session.id, ['COMPLETED'])
    .filter((run) => run.id !== currentRunId)
    .sort((left, right) => right.createdAt - left.createdAt);
  return completed[0]?.id ?? currentRunId;
};

const buildAttestationEvidence = async (
  store: RuntimeStore,
  runId: string,
  sandbox: string,
): Promise<TraceAttestationEvidence | undefined> => {
  const run = store.getRun(runId);
  if (run === undefined) return undefined;
  const session = store.getSession(run.sessionId);
  const permissionMode = session?.permissionMode ?? 'default';
  const sandboxNetwork = session?.sandboxNetwork ?? 'ask';
  const policyDigest = sha256Hex(`${sandbox}:${sandboxNetwork}:${permissionMode}:${session?.cwd ?? ''}`);
  if (store.executionLedger === undefined) {
    return {
      runId,
      ledger: { status: 'unsealed', entries: 0, lastMutationSeq: 0, tailMac: null, findingsCount: 0 },
      verifiedChecks: [],
      boundary: { sandbox, sandboxNetwork, permissionMode, policyDigest },
    };
  }
  const checked = await store.executionLedger.verifiedChecksAfterLastMutation(runId);
  return {
    runId,
    ledger: {
      status: checked.status,
      entries: checked.entries,
      lastMutationSeq: checked.lastMutationSeq,
      tailMac: checked.tailMac,
      findingsCount: checked.findings.length,
    },
    verifiedChecks: checked.checks.map((c) => ({
      conditionId: c.conditionId,
      command: c.command,
      ...(c.exitCode === undefined ? {} : { exitCode: c.exitCode }),
      outcome: c.outcome,
      ...(c.screenshotSha256 === undefined ? {} : { screenshotSha256: c.screenshotSha256 }),
      eventSeq: c.eventSeq,
      mutationSeq: c.mutationSeq,
      ledgerSeq: c.ledgerSeq,
      ledgerMac: c.ledgerMac,
    })),
    boundary: { sandbox, sandboxNetwork, permissionMode, policyDigest },
  };
};

const buildRunSkillSource = async (store: RuntimeStore, runId: string): Promise<RunSkillSourceResponse | undefined> => {
  const run = store.getRun(runId);
  if (run === undefined) return undefined;
  const events = store.readRunEventsOfTypes(runId, ['user.message', 'tool.call', 'tool.completed']);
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
        if (file.access === 'read') readPaths.push(file.path);
        else writePaths.push(file.path);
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
    const checked = await store.executionLedger.verifiedChecksAfterLastMutation(runId);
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

const formatTraceSummary = (trace: RunTraceView): string => {
  const { summary } = trace;
  const lines: string[] = [
    `run ${trace.runId}: ${summary.steps} steps, ${summary.chatCalls} model calls, ${summary.toolCalls} tool calls, ${summary.errorCount} errors, ${summary.durationMs} ms`,
    `tokens: ${summary.inputTokens} in, ${summary.outputTokens} out`,
  ];
  for (const span of trace.spans.slice(0, 40)) {
    lines.push(`  - ${span.name} (${span.endMs - span.startMs} ms) [${span.status}]`);
  }
  if (trace.spans.length > 40) {
    lines.push(`  ... (${trace.spans.length - 40} more spans)`);
  }
  return lines.join('\n');
};

export const createDiagnosticsPort = (options: DiagnosticsPortOptions): DiagnosticsPort => ({
  load: async (session, currentRunId) => {
    const momongaRoot = path.join(options.home, '.momonga');
    const port: DiagnosticsToolPort = {
      traceAttest: async (input: TraceAttestInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
        const action = input.action ?? 'attest';
        if (action === 'pubkey') {
          const keyPair = await ensureAttestationKeyPair(momongaRoot, {
            files: options.files,
            random: options.random,
            lock: options.lock,
          });
          return {
            ok: true,
            output: [`keyId: ${keyPair.keyId}`, `path: ${keyPair.publicKeyPath}`, keyPair.publicKeyPem.trimEnd()].join('\n'),
          };
        }

        if (action === 'verify') {
          const rawPath = input.filePath ?? '';
          const resolved = resolveInsideWorkspace(session.cwd, rawPath);
          if (!resolved.ok) return { ok: false, output: resolved.reason };
          let rawText: string;
          try {
            rawText = await options.files.readTextFile(resolved.absolutePath);
          } catch (error) {
            return { ok: false, output: `Cannot read ${rawPath}: ${error instanceof Error ? error.message : String(error)}` };
          }
          let parsed: unknown;
          try {
            parsed = parseOutsideJson(rawText);
          } catch (error) {
            return { ok: false, output: `Invalid JSON in ${rawPath}: ${error instanceof Error ? error.message : String(error)}` };
          }
          if (!isProofCarryingAttestation(parsed)) {
            return {
              ok: false,
              output: formatAttestationVerification(
                {
                  ok: false,
                  signatureValid: false,
                  ledgerValid: false,
                  keyId: 'unknown',
                  keyTrusted: false,
                  gitMatched: null,
                  findings: ['File is not a valid MomongaCode execution attestation JSON document.'],
                },
                rawPath,
              ),
            };
          }
          let trustedPublicKeyPem: string | undefined;
          if (input.publicKeyPath !== undefined) {
            const keyCandidate = path.resolve(session.cwd, input.publicKeyPath);
            const attestationDir = path.join(momongaRoot, 'attestation');
            if (!isPathWithin(session.cwd, keyCandidate) && !isPathWithin(attestationDir, keyCandidate)) {
              return { ok: false, output: `Public key path ${input.publicKeyPath} must be inside the workspace or ${attestationDir}.` };
            }
            try {
              trustedPublicKeyPem = await options.files.readTextFile(keyCandidate);
            } catch (error) {
              return { ok: false, output: `Cannot read public key ${input.publicKeyPath}: ${error instanceof Error ? error.message : String(error)}` };
            }
          }
          const expectedGit = input.checkGit === true ? await collectGitSnapshot(session.cwd, signal) : undefined;
          const result = verifyAttestation(parsed, {
            ...(trustedPublicKeyPem === undefined ? {} : { trustedPublicKeyPem }),
            ...(expectedGit === undefined ? {} : { expectedGit }),
          });
          return { ok: result.ok, output: formatAttestationVerification(result, rawPath) };
        }

        const targetRunId = input.runId ?? defaultRunIdFor(options.store, session, currentRunId, true);
        const [sandbox, git, keyPair] = await Promise.all([
          options.sandboxKind(signal),
          collectGitSnapshot(session.cwd, signal),
          ensureAttestationKeyPair(momongaRoot, {
            files: options.files,
            random: options.random,
            lock: options.lock,
          }),
        ]);
        const evidence = await buildAttestationEvidence(options.store, targetRunId, sandbox);
        if (evidence === undefined) {
          return { ok: false, output: `Run ${targetRunId} does not exist.` };
        }
        const payload: AttestationPayload = {
          schemaVersion: ATTESTATION_SCHEMA_VERSION,
          issuedAt: new Date(options.clock.now()).toISOString(),
          runId: evidence.runId,
          git,
          ledger: evidence.ledger,
          verifiedChecks: evidence.verifiedChecks.map((check) => ({
            conditionId: check.conditionId,
            command: check.command,
            exitCode: check.exitCode,
            outcome: check.outcome,
            ...(check.screenshotSha256 === undefined ? {} : { screenshotSha256: check.screenshotSha256 }),
            eventSeq: check.eventSeq,
            mutationSeq: check.mutationSeq,
            ledgerSeq: check.ledgerSeq,
            ledgerMac: check.ledgerMac,
          })),
          boundary: evidence.boundary,
        };
        const attestation: ProofCarryingAttestation = signAttestation(payload, keyPair);
        if (input.out !== undefined) {
          const resolvedOut = resolveInsideWorkspace(session.cwd, input.out);
          if (!resolvedOut.ok) return { ok: false, output: resolvedOut.reason };
          await options.files.mkdir(path.dirname(resolvedOut.absolutePath));
          await writeFileAtomically(
            options.files,
            options.random,
            resolvedOut.absolutePath,
            `${JSON.stringify(attestation, null, 2)}\n`,
            { mode: 0o644, lock: options.lock },
          );
        }
        if (input.markdown === true) {
          return { ok: true, output: formatAttestationMarkdown(attestation, input.out) };
        }
        const lines = [
          `Attestation signed for run ${payload.runId}`,
          `  key: ${attestation.signature.keyId} (ed25519)`,
          `  ledger: ${payload.ledger.status} (${payload.ledger.entries} entries, ${payload.verifiedChecks.length} verified check(s) after last mutation)`,
          `  git: ${payload.git.headCommit ?? 'none'} (diff sha256: ${payload.git.diffSha256.slice(0, 16)}...)`,
          ...(input.out === undefined ? [] : [`  wrote: ${input.out}`]),
        ];
        return { ok: true, output: lines.join('\n') };
      },

      skillEvolve: async (input: SkillEvolveInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
        const targetRunId = input.runId ?? defaultRunIdFor(options.store, session, currentRunId, true);
        const [source, securityConfig, rules] = await Promise.all([
          buildRunSkillSource(options.store, targetRunId),
          options.settings.security?.(session, signal) ??
            Promise.resolve({
              security: defaultSecuritySettings(),
              skillPolicies: {},
              tracePolicies: [],
            }),
          options.settings.rules(session, signal),
        ]);
        if (source === undefined) {
          return { ok: false, output: `Run ${targetRunId} does not exist.` };
        }
        const deniedTools = rules
          .filter((rule) => rule.effect === 'deny' && (rule.specifier === undefined || rule.specifier === '*' || rule.specifier === '**'))
          .flatMap((rule) => (rule.tool === 'Edit' ? ['Edit', 'Write'] : [rule.tool]));
        const distilled = distillVerifiedSkill(
          { ...source, deniedTools },
          {
            name: input.name,
            ...(input.description === undefined ? {} : { description: input.description }),
          },
        );
        if (!distilled.ok) {
          return {
            ok: false,
            output: `Skill evolution refused for "${input.name}" (run ${targetRunId}):\n${distilled.reasons.map((r) => `  - ${r}`).join('\n')}`,
          };
        }
        const z3 = await openZ3(options.z3Source ?? { entry: resolveInstalledZ3(import.meta.url) }, systemWaitTiming);
        let z3Results;
        const findings: string[] = [];
        try {
          z3Results = await verifyVigilAndSkillGuard(z3.api, {
            rules,
            skills: [{ name: distilled.draft.name, policy: distilled.draft.policy }],
            tracePolicies: securityConfig.tracePolicies,
            security: securityConfig.security,
            budgetMs: RULE_VERIFY_BUDGET_MS,
            signal,
          });
          for (const prop of z3Results) {
            if (prop.verdict.status === 'refuted') {
              for (const finding of prop.verdict.findings) findings.push(`${prop.id}: ${finding.message}`);
            } else if (prop.verdict.status === 'unknown') {
              findings.push(`${prop.id}: solver returned unknown (${prop.verdict.reason})`);
            }
          }
        } finally {
          await z3.close();
        }
        if (findings.length > 0) {
          return {
            ok: false,
            output: `Z3 contract verification failed for evolved skill "${distilled.draft.name}":\n${findings.map((f) => `  - ${f}`).join('\n')}`,
          };
        }
        const baseRoot = input.user === true ? path.join(momongaRoot, 'skills') : path.join(session.cwd, '.momonga', 'skills');
        const skillFile = path.join(baseRoot, distilled.draft.name, 'SKILL.md');
        const dryRun = input.dryRun === true;
        if (!dryRun) {
          const exists = await options.files.access(skillFile).then(() => true, () => false);
          if (exists) {
            return { ok: false, output: `${skillFile} already exists, so it is not overwritten.` };
          }
          await options.files.mkdir(path.dirname(skillFile));
          await writeFileAtomically(options.files, options.random, skillFile, distilled.draft.markdown, {
            mode: 0o644,
            lock: options.lock,
          });
        }
        const lines = [
          `${dryRun ? 'Verified skill preview (dry-run)' : 'Evolved and verified skill'}: ${distilled.draft.name}`,
          `  run: ${targetRunId} (ledger: ${source.ledgerStatus}, checks: ${source.verifiedChecks.length})`,
          `  z3: ${z3Results.map((r) => `${r.id}=${r.verdict.status}`).join(', ')}`,
          `  policy sha256: ${distilled.draft.policySha256}`,
          `  path: ${skillFile}`,
        ];
        if (dryRun) lines.push('', distilled.draft.markdown);
        return { ok: true, output: lines.join('\n') };
      },

      policyVerify: async (input: PolicyVerifyInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
        if (input.file !== undefined) {
          const resolved = resolveInsideWorkspace(session.cwd, input.file);
          if (!resolved.ok) return { ok: false, output: resolved.reason };
          const result = await verifyPolicyFiles({
            files: [resolved.absolutePath],
            format: input.format ?? 'auto',
            home: options.home,
            cwd: session.cwd,
            platform: options.platform,
            signal,
            ...(input.mode === undefined ? {} : { modeOverride: input.mode }),
            ...(input.secrets === undefined ? {} : { secrets: input.secrets }),
            ...(options.z3Source === undefined ? {} : { solver: options.z3Source }),
          });
          return { ok: result.exitCode === 0, output: result.text };
        }
        const result = await options.policyVerification(
          {
            cwd: session.cwd,
            ...(input.mode === undefined ? {} : { mode: input.mode }),
            secrets: input.secrets ?? [],
            ...(input.mandate === undefined ? {} : { mandate: input.mandate }),
          },
          signal,
        );
        return { ok: result.exitCode === 0, output: result.text };
      },

      sandboxCheck: async (signal: AbortSignal): Promise<DiagnosticsToolResult> => {
        const backend = await options.sandboxKind(signal);
        const checkFn = options.runSandboxCheckFn ?? runSandboxCheck;
        const report = await checkFn({
          helperSelf: options.helperSelf,
          tmpdir: options.tmpdir,
          platform: options.platform,
          backend,
          kernelLock: options.lock,
          signal,
        });
        return { ok: report.ok, output: formatSandboxCheckReport(report) };
      },

      skillInspect: async (input: SkillInspectInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
        const [skillSet, securityConfig, rules] = await Promise.all([
          options.skills.load(session, signal),
          options.settings.security?.(session, signal) ??
            Promise.resolve({
              security: defaultSecuritySettings(),
              skillPolicies: {} as Readonly<Record<string, SkillPolicySpec>>,
              tracePolicies: [],
            }),
          options.settings.rules(session, signal),
        ]);
        const denyRules = rules.filter((rule) => rule.effect === 'deny');
        const allEntries = skillSet.skills.map((skill) => {
          const settingsPolicy = securityConfig.skillPolicies[skill.name];
          const effectivePolicy = mergeSkillPolicySpec(skill.policy, settingsPolicy);
          return {
            name: skill.name,
            description: skill.description,
            scope: skill.scope,
            location: skill.location,
            hasPolicy: effectivePolicy !== undefined || skill.policyError !== undefined,
            ...(skill.policy === undefined ? {} : { policy: skill.policy }),
            ...(settingsPolicy === undefined ? {} : { settingsPolicy }),
            warnings: [...(skill.policyWarnings ?? [])],
            ...(skill.policyError === undefined ? {} : { policyError: skill.policyError }),
            narrowingNotes: narrowingNotesOf(effectivePolicy, denyRules),
          };
        });
        const filtered = input.name === undefined ? allEntries : allEntries.filter((entry) => entry.name === input.name);
        if (input.name !== undefined && filtered.length === 0) {
          return { ok: false, output: `Skill ${JSON.stringify(input.name)} was not found in this folder or user home.` };
        }
        const lines: string[] = [
          `folder: ${session.cwd}`,
          `security: vigil=${securityConfig.security.vigil ? 'on' : 'off'}, skillGuard=${securityConfig.security.skillGuard}`,
        ];
        if (securityConfig.tracePolicies.length > 0) {
          lines.push(`tracePolicies (${securityConfig.tracePolicies.length}):`);
          for (const cond of securityConfig.tracePolicies) lines.push(`  - ${JSON.stringify(cond)}`);
        }
        if (filtered.length === 0) {
          lines.push('skills: none found in this folder or user home');
        } else {
          lines.push(`skills (${filtered.length}):`);
          for (const skill of filtered) {
            lines.push(`- ${skill.name} (${skill.scope}) [${skill.hasPolicy ? 'contracted' : 'plain'}]`);
            lines.push(`  description: ${skill.description}`);
            lines.push(`  location: ${skill.location}`);
            if (skill.policyError !== undefined) lines.push(`  policyError: ${skill.policyError}`);
            if (skill.policy !== undefined) lines.push(`  policy: ${JSON.stringify(skill.policy)}`);
            if (skill.settingsPolicy !== undefined) lines.push(`  settingsPolicy: ${JSON.stringify(skill.settingsPolicy)}`);
            for (const note of skill.narrowingNotes) lines.push(`  note: ${note}`);
            for (const warning of skill.warnings) lines.push(`  warning: ${warning}`);
          }
        }
        return { ok: !filtered.some((entry) => entry.policyError !== undefined), output: lines.join('\n') };
      },

      traceInspect: async (input: TraceInspectInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
        let targetRunId = input.runId ?? currentRunId;
        let trace = await options.runTrace(targetRunId, signal);
        if (trace === undefined && input.runId === undefined) {
          const fallback = defaultRunIdFor(options.store, session, currentRunId, true);
          if (fallback !== targetRunId) {
            targetRunId = fallback;
            trace = await options.runTrace(targetRunId, signal);
          }
        }
        const sections: string[] = [];
        if (trace !== undefined) {
          sections.push(formatTraceSummary(trace));
        } else if (options.store.getRun(targetRunId) === undefined) {
          return { ok: false, output: `Run ${targetRunId} does not exist.` };
        } else {
          sections.push(`run ${targetRunId}: no trace spans recorded yet`);
        }

        let ledgerOk = true;
        if (input.verifyLedger !== false && options.store.executionLedger !== undefined) {
          const ledger = await options.store.executionLedger.verifyRun(targetRunId);
          ledgerOk = ledger.status === 'valid' || ledger.status === 'unsealed' || ledger.status === 'legacy';
          const ledgerLines = [
            `ledger (${ledger.runId}): ${ledger.status} (${ledger.entries} entries)`,
            ...ledger.findings.map(
              (finding) =>
                `  ${finding.entrySeq === null ? 'event' : `entry #${finding.entrySeq}`} (event ${finding.eventSeq ?? 'none'}): ${finding.reason}`,
            ),
          ];
          sections.push(ledgerLines.join('\n'));
        }
        return { ok: ledgerOk, output: sections.join('\n\n') };
      },

      costInspect: async (input: CostInspectInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
        let runs: { runId: string; sessionId: string }[];
        if (input.runId !== undefined) {
          const run = options.store.getRun(input.runId);
          if (run === undefined) return { ok: false, output: `Run ${input.runId} does not exist.` };
          runs = [{ runId: run.id, sessionId: run.sessionId }];
        } else {
          runs = options.store.listRuns(session.id).map((run) => ({ runId: run.id, sessionId: run.sessionId }));
        }
        if (input.breakdown !== false) {
          const { text } = await options.runCostBreakdown(runs, signal, false);
          return { ok: true, output: text };
        }
        const { text } = await options.runCost(runs, signal, false);
        return { ok: true, output: text };
      },

      memoryVerify: async (signal: AbortSignal): Promise<DiagnosticsToolResult> => {
        await options.store.warmProvenanceKeys?.(signal);
        const report = await options.store.memories.verifyAll();
        const lines = [
          `status: ${report.status}`,
          `checked: ${report.total} (${report.valid} valid, ${report.unsealed} unsealed, ${report.legacy} legacy, ${report.keyMissing} key_missing, ${report.tampered} tampered)`,
          ...report.findings.map((finding) => `  memory ${finding.memoryId} (${finding.status}): ${finding.reason}`),
        ];
        const ok = report.status === 'valid' || report.status === 'unsealed' || report.status === 'legacy';
        return { ok, output: lines.join('\n') };
      },
    };

    return { tools: createDiagnosticsTools({ port }) };
  },
});
