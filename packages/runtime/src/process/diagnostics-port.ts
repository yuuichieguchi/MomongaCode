import path from 'node:path';
import { ConfigError, applySettingsChange, defaultSandboxSetting, defaultSecuritySettings, mergeSkillPolicySpec, previewSettingsChange, readSettingsSnapshot, settingsViewOf } from '@momonga/config';
import type { PlanProfiles, SettingsChangeRequest } from '@momonga/config';
import { SUPPORTED_CODE_GRAPH_LANGUAGES, detectCodeGraphLanguage } from '@momonga/context';
import {
  ATTESTATION_SCHEMA_VERSION,
  MINIMAL_CHILD_PATH,
  PR_PROOF_BUNDLE_KIND,
  PR_PROOF_BUNDLE_SCHEMA_VERSION,
  createHostExec,
  ensureAttestationKeyPair,
  extractPrProofZ3Summary,
  formatAttestationMarkdown,
  formatPrProofBundleMarkdown,
  isProofCarryingAttestation,
  isProofCarryingPrBundle,
  isRecord,
  parseOutsideJson,
  sha256Hex,
  signAttestation,
  signPrProofBundle,
  verifyAttestation,
  verifyPrProofBundle,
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
  LayoutEnvironment,
  PrProofBundlePayload,
  PrProofVerificationResult,
  ProofCarryingAttestation,
  ProofCarryingPrBundle,
  Random,
} from '@momonga/foundation';
import type {
  CostBreakdownView,
  GatewayCostReportView,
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
  AdvisorConsultInput,
  AppProofInput,
  CodeGraphInput,
  CostInspectInput,
  DiagnosticsToolPort,
  DiagnosticsToolResult,
  McpInspectInput,
  OracleCheckInput,
  PolicyVerifyInput,
  SessionForkInput,
  SettingsManageInput,
  SkillEvolveInput,
  SkillInspectInput,
  TraceAttestInput,
  TraceInspectInput,
  WorktreeManageInput,
} from '@momonga/tools';
import type { WorkflowService } from '../service/workflow-service.ts';
import { defaultStandalonePolicyFileVerifier } from './rule-verifier.ts';
import type { StandalonePolicyFileVerifier } from './rule-verifier.ts';
import type { DiagnosticsPort, SettingsPort, SkillsPort } from '../ports.ts';
import {
  buildRunSkillSource,
  deniedToolsForSteps,
  extractVigilAndSkillGuardVerdict,
  runBelongsToFolder,
} from '../service/skill-source.ts';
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
  readonly env?: Readonly<Record<string, string>>;
  readonly layoutEnv?: LayoutEnvironment;
  readonly planProfiles?: PlanProfiles;
  readonly sandboxKind: (signal: AbortSignal) => Promise<SandboxKind>;
  readonly sandboxConfig?: () => { readonly configuredSandbox: string; readonly sandboxWritten?: boolean };
  readonly socketGuard?: () => Promise<string>;
  readonly mxcExecutable?: () => Promise<() => string>;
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
  readonly verifyPolicyFile?: StandalonePolicyFileVerifier;
  readonly runSandboxCheckFn?: (options: SandboxCheckOptions) => Promise<SandboxCheckReport>;
  readonly workflow?: WorkflowService;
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

const normalizeSecretPath = (home: string, cwd: string, raw: string): string => {
  const trimmed = raw.trim();
  if (trimmed === '~' || trimmed.startsWith('~/')) return path.join(home, trimmed.slice(1));
  return path.isAbsolute(trimmed) ? trimmed : path.resolve(cwd, trimmed);
};

const collectGitSnapshot = async (
  execGit: ReturnType<typeof createHostExec>,
  cwd: string,
  signal: AbortSignal,
): Promise<AttestationGitSnapshot> => {
  const runGitCommand = async (args: readonly string[]): Promise<string | undefined> => {
    try {
      const result = await execGit('git', ['-C', cwd, ...args], { signal });
      return result.exitCode === 0 ? result.stdout : undefined;
    } catch {
      return undefined;
    }
  };
  const [headRaw, branchRaw, statusRaw, diffRaw, filesRaw] = await Promise.all([
    runGitCommand(['rev-parse', 'HEAD']),
    runGitCommand(['rev-parse', '--abbrev-ref', 'HEAD']),
    runGitCommand(['status', '--porcelain']),
    runGitCommand(['diff', 'HEAD']),
    runGitCommand(['diff', '--name-only', 'HEAD']),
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

const formatPrProofVerification = (result: PrProofVerificationResult, filePath: string): string => {
  const lines = [
    `pr-proof ${filePath}: ${result.ok ? 'VALID' : 'INVALID'}`,
    `  key: ${result.keyId} (${result.keyTrusted ? 'trusted' : 'self-contained'})`,
    `  signature: ${result.signatureValid ? 'valid' : 'invalid'}`,
    `  ledger: ${result.ledgerValid ? 'valid' : 'invalid'}`,
    `  checks: ${result.checksPassed ? 'passed' : 'none-or-failed'}`,
    `  z3 policy: ${result.z3Proved ? 'proved' : 'not-proved'}`,
    `  provenance: ${result.untainted ? 'untainted' : 'tainted'}`,
  ];
  if (result.gitMatched !== null) {
    lines.push(`  git workspace: ${result.gitMatched ? 'matched' : 'mismatch'}`);
  }
  for (const finding of result.findings) {
    lines.push(`  finding: ${finding}`);
  }
  return lines.join('\n');
};

const collectSovereignConsultationsFromStore = (
  store: RuntimeStore,
  sessionId: string,
): { payloadSha256: string; detail: string }[] => {
  if (typeof store.readSessionEvents !== 'function') return [];
  const rootId = typeof store.rootSessionId === 'function' ? store.rootSessionId(sessionId) : sessionId;
  const seen = new Set<string>();
  const list: { payloadSha256: string; detail: string }[] = [];
  for (const event of store.readSessionEvents(rootId, 0, 2000)) {
    if (
      event.type === 'notice' &&
      event.code === 'sovereign_advisor_proved' &&
      typeof event.key === 'string' &&
      event.key !== '' &&
      !seen.has(event.key)
    ) {
      seen.add(event.key);
      list.push({ payloadSha256: event.key, detail: event.message });
    }
  }
  return list;
};

const defaultRunIdFor = (store: RuntimeStore, session: Session, currentRunId: string, preferPreviousCompleted: boolean): string => {
  if (!preferPreviousCompleted) return currentRunId;
  const completedInSession = store
    .listRuns(session.id, ['COMPLETED'])
    .filter((run) => run.id !== currentRunId)
    .sort((left, right) => right.createdAt - left.createdAt);
  if (completedInSession[0] !== undefined) return completedInSession[0].id;
  if (typeof store.lastTerminalRootRuns === 'function') {
    const folderCompleted = store
      .lastTerminalRootRuns(session.cwd, 10)
      .filter((run) => run.id !== currentRunId && run.status === 'COMPLETED');
    if (folderCompleted[0] !== undefined) return folderCompleted[0].id;
  }
  return currentRunId;
};

const buildAttestationEvidence = async (
  store: RuntimeStore,
  runId: string,
  sandbox: string,
  signal?: AbortSignal,
): Promise<TraceAttestationEvidence | undefined> => {
  const run = store.getRun(runId);
  if (run === undefined) return undefined;
  const session = store.getSession(run.sessionId);
  const permissionMode = session?.permissionMode ?? 'default';
  const sandboxNetwork = session?.sandboxNetwork ?? 'ask';
  const policyDigest = sha256Hex(`${sandbox}:${sandboxNetwork}:${permissionMode}:${session?.cwd ?? ''}`);
  const sovereignConsultations = collectSovereignConsultationsFromStore(store, run.sessionId);
  if (store.executionLedger === undefined) {
    return {
      runId,
      ledger: { status: 'unsealed', entries: 0, lastMutationSeq: 0, tailMac: null, findingsCount: 0 },
      verifiedChecks: [],
      boundary: { sandbox, sandboxNetwork, permissionMode, policyDigest },
      sovereignConsultations,
    };
  }
  const checked = await store.executionLedger.verifiedChecksAfterLastMutation(runId, signal);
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
    sovereignConsultations,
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

export const createDiagnosticsPort = (options: DiagnosticsPortOptions): DiagnosticsPort => {
  const execGit = createHostExec(options.env ?? { PATH: MINIMAL_CHILD_PATH });
  const verifyFile = options.verifyPolicyFile ?? defaultStandalonePolicyFileVerifier;

  const settingsRequestOf = (input: SettingsManageInput): SettingsChangeRequest | undefined =>
    input.action === 'get' || typeof input.key !== 'string' || input.key.trim() === ''
      ? undefined
      : { action: input.action, key: input.key.trim(), ...(input.value === undefined ? {} : { value: input.value }), ...(input.layer === undefined ? {} : { layer: input.layer }), aiMode: true };
  const settingsTermsOf = async (session: Session, signal: AbortSignal) => ({
    planProfiles: options.planProfiles ?? {},
    env: options.layoutEnv ?? options.env ?? {},
    trusted: await options.settings.trusted(session, signal),
    signal,
  });
  const settingsPlaceOf = (session: Session) => ({ home: options.home, projectDir: session.cwd });
  const settingsPreviewOf = async (session: Session, input: SettingsManageInput, signal: AbortSignal) => {
    const request = settingsRequestOf(input);
    if (request === undefined) return { ok: false as const, reason: 'SettingsManage set and unset need a key.' };
    return previewSettingsChange(settingsPlaceOf(session), request, await settingsTermsOf(session, signal));
  };

  return {
    settingsGuard: async (session, rawInput, signal) => {
      const input = (isRecord(rawInput) ? rawInput : {}) as SettingsManageInput;
      const preview = await settingsPreviewOf(session, input, signal);
      if (!preview.ok) return { kind: 'deny', reason: preview.reason };
      return { kind: 'ask', summary: preview.summary };
    },
    load: async (session, currentRunId) => {
      const momongaRoot = path.join(options.home, '.momonga');
      const port: DiagnosticsToolPort = {
        settingsManagePreview: async (input: SettingsManageInput, signal: AbortSignal): Promise<string | undefined> => {
          const preview = await settingsPreviewOf(session, input, signal);
          return preview.ok ? preview.summary : undefined;
        },
        settingsManage: async (input: SettingsManageInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
          try {
            const terms = await settingsTermsOf(session, signal);
            const place = settingsPlaceOf(session);
            if (input.action === 'get') {
              const snapshot = await readSettingsSnapshot({ ...place, ...terms });
              return settingsViewOf(snapshot, input.key);
            }
            const request = settingsRequestOf(input);
            if (request === undefined) return { ok: false, output: 'SettingsManage set and unset need a key.' };
            if (input.dryRun === true) {
              const preview = await previewSettingsChange(place, request, terms);
              return preview.ok ? { ok: true, output: `Dry run, nothing written. ${preview.summary}` } : { ok: false, output: preview.reason };
            }
            const result = await applySettingsChange(place, request, { ...terms, lock: options.lock });
            if (!result.ok) return { ok: false, output: result.reason };
            return { ok: true, output: result.output, ...(result.mutated ? { mutated: true as const } : {}) };
          } catch (error) {
            if (error instanceof ConfigError) return { ok: false, output: error.message };
            throw error;
          }
        },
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

          if (action === 'verify' || action === 'verify-pr') {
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
            let expectedGit: AttestationGitSnapshot | undefined;
            if (input.checkGit === true) {
              const insideGit = await execGit('git', ['-C', session.cwd, 'rev-parse', '--is-inside-work-tree'], { signal }).catch(() => undefined);
              if (insideGit === undefined || insideGit.exitCode !== 0 || insideGit.stdout.trim() !== 'true') {
                return { ok: false, output: `Cannot verify checkGit in ${session.cwd}: folder is not inside a git worktree.` };
              }
              expectedGit = await collectGitSnapshot(execGit, session.cwd, signal);
            }

            if (action === 'verify-pr') {
              if (!isProofCarryingPrBundle(parsed)) {
                return {
                  ok: false,
                  output: formatPrProofVerification(
                    {
                      ok: false,
                      signatureValid: false,
                      ledgerValid: false,
                      checksPassed: false,
                      z3Proved: false,
                      untainted: false,
                      keyId: 'unknown',
                      keyTrusted: false,
                      gitMatched: null,
                      findings: ['File is not a valid MomongaCode Proof-Carrying PR bundle JSON document.'],
                    },
                    rawPath,
                  ),
                };
              }
              const prResult = verifyPrProofBundle(parsed, {
                ...(trustedPublicKeyPem === undefined ? {} : { trustedPublicKeyPem }),
                ...(expectedGit === undefined ? {} : { expectedGit }),
                ...(input.requireChecks === true ? { requireChecks: true } : {}),
                ...(input.requireZ3 === true ? { requireZ3: true } : {}),
                ...(input.requireUntainted === true ? { requireUntainted: true } : {}),
              });
              return { ok: prResult.ok, output: formatPrProofVerification(prResult, rawPath) };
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
            const result = verifyAttestation(parsed, {
              ...(trustedPublicKeyPem === undefined ? {} : { trustedPublicKeyPem }),
              ...(expectedGit === undefined ? {} : { expectedGit }),
            });
            return { ok: result.ok, output: formatAttestationVerification(result, rawPath) };
          }

          const targetRunId = input.runId ?? defaultRunIdFor(options.store, session, currentRunId, true);
          const targetRun = options.store.getRun(targetRunId);
          if (targetRun === undefined) {
            return { ok: false, output: `Run ${targetRunId} does not exist.` };
          }
          if (!(await runBelongsToFolder(options.store, targetRun, session.cwd, signal))) {
            return { ok: false, output: `Run ${targetRunId} belongs to a different folder.` };
          }
          const [sandbox, git, keyPair] = await Promise.all([
            options.sandboxKind(signal),
            collectGitSnapshot(execGit, session.cwd, signal),
            ensureAttestationKeyPair(momongaRoot, {
              files: options.files,
              random: options.random,
              lock: options.lock,
            }),
          ]);
          const evidence = await buildAttestationEvidence(options.store, targetRunId, sandbox, signal);
          if (evidence === undefined) {
            return { ok: false, output: `Run ${targetRunId} does not exist.` };
          }
          const verifiedChecks = evidence.verifiedChecks.map((check) => ({
            conditionId: check.conditionId,
            command: check.command,
            exitCode: check.exitCode,
            outcome: check.outcome,
            ...(check.screenshotSha256 === undefined ? {} : { screenshotSha256: check.screenshotSha256 }),
            eventSeq: check.eventSeq,
            mutationSeq: check.mutationSeq,
            ledgerSeq: check.ledgerSeq,
            ledgerMac: check.ledgerMac,
          }));

          if (action === 'attest-pr') {
            const [skillSource, policyRes] = await Promise.all([
              buildRunSkillSource(options.store, targetRunId, signal),
              options.policyVerification({ cwd: session.cwd, secrets: [] }, signal),
            ]);
            const z3 = extractPrProofZ3Summary(policyRes.fingerprint, policyRes.exitCode, policyRes.findings);
            const steps = skillSource?.steps ?? [];
            const prPayload: PrProofBundlePayload = {
              schemaVersion: PR_PROOF_BUNDLE_SCHEMA_VERSION,
              kind: PR_PROOF_BUNDLE_KIND,
              issuedAt: new Date(options.clock.now()).toISOString(),
              runId: evidence.runId,
              git,
              ledger: evidence.ledger,
              verifiedChecks,
              boundary: evidence.boundary,
              z3,
              provenance: {
                tainted: skillSource?.tainted ?? false,
                taintReasons: skillSource?.taintReasons ?? [],
                stepsCount: steps.length,
                networkStepsCount: steps.filter((step) => step.usesNetwork).length,
                sovereignConsultations: evidence.sovereignConsultations ?? [],
              },
            };
            const prBundle: ProofCarryingPrBundle = signPrProofBundle(prPayload, keyPair);
            let writtenPath: string | undefined;
            if (input.out !== undefined) {
              const resolvedOut = resolveInsideWorkspace(session.cwd, input.out);
              if (!resolvedOut.ok) return { ok: false, output: resolvedOut.reason };
              await options.files.mkdir(path.dirname(resolvedOut.absolutePath));
              await writeFileAtomically(
                options.files,
                options.random,
                resolvedOut.absolutePath,
                `${JSON.stringify(prBundle, null, 2)}\n`,
                { mode: 0o644, lock: options.lock },
              );
              writtenPath = resolvedOut.absolutePath;
            }
            const mutationFields =
              writtenPath === undefined
                ? {}
                : { files: [{ path: writtenPath, access: 'write' as const }], mutated: true as const };
            if (input.markdown === true) {
              return { ok: true, output: formatPrProofBundleMarkdown(prBundle, input.out), ...mutationFields };
            }
            const lines = [
              `Proof-Carrying PR bundle signed for run ${prPayload.runId}`,
              `  key: ${prBundle.signature.keyId} (ed25519)`,
              `  ledger: ${prPayload.ledger.status} (${prPayload.ledger.entries} entries, ${prPayload.verifiedChecks.length} verified check(s) after last mutation)`,
              `  z3 policy: ${prPayload.z3.verdict} (${prPayload.z3.properties.length} property check(s), ${prPayload.z3.solver})`,
              `  provenance: ${prPayload.provenance.tainted ? `tainted (${prPayload.provenance.taintReasons.join(', ')})` : 'untainted'}, ${prPayload.provenance.sovereignConsultations.length} sovereign receipt(s)`,
              `  git: ${prPayload.git.headCommit ?? 'none'} (diff sha256: ${prPayload.git.diffSha256.slice(0, 16)}...)`,
              ...(input.out === undefined ? [] : [`  wrote: ${input.out}`]),
            ];
            return { ok: true, output: lines.join('\n'), ...mutationFields };
          }

          const payload: AttestationPayload = {
            schemaVersion: ATTESTATION_SCHEMA_VERSION,
            issuedAt: new Date(options.clock.now()).toISOString(),
            runId: evidence.runId,
            git,
            ledger: evidence.ledger,
            verifiedChecks,
            boundary: evidence.boundary,
          };
          const attestation: ProofCarryingAttestation = signAttestation(payload, keyPair);
          let writtenPath: string | undefined;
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
            writtenPath = resolvedOut.absolutePath;
          }
          const mutationFields =
            writtenPath === undefined
              ? {}
              : { files: [{ path: writtenPath, access: 'write' as const }], mutated: true as const };
          if (input.markdown === true) {
            return { ok: true, output: formatAttestationMarkdown(attestation, input.out), ...mutationFields };
          }
          const lines = [
            `Attestation signed for run ${payload.runId}`,
            `  key: ${attestation.signature.keyId} (ed25519)`,
            `  ledger: ${payload.ledger.status} (${payload.ledger.entries} entries, ${payload.verifiedChecks.length} verified check(s) after last mutation)`,
            `  git: ${payload.git.headCommit ?? 'none'} (diff sha256: ${payload.git.diffSha256.slice(0, 16)}...)`,
            ...(input.out === undefined ? [] : [`  wrote: ${input.out}`]),
          ];
          return { ok: true, output: lines.join('\n'), ...mutationFields };
        },

        skillEvolve: async (input: SkillEvolveInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
          const targetRunId = input.runId ?? defaultRunIdFor(options.store, session, currentRunId, true);
          const targetRun = options.store.getRun(targetRunId);
          if (targetRun === undefined) {
            return { ok: false, output: `Run ${targetRunId} does not exist.` };
          }
          if (!(await runBelongsToFolder(options.store, targetRun, session.cwd, signal))) {
            return { ok: false, output: `Run ${targetRunId} belongs to a different folder.` };
          }
          const [source, rules] = await Promise.all([
            buildRunSkillSource(options.store, targetRunId, signal),
            options.settings.rules(session, signal),
          ]);
          if (source === undefined) {
            return { ok: false, output: `Run ${targetRunId} does not exist.` };
          }
          const deniedTools = deniedToolsForSteps(rules, source.steps);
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
          const verified = await options.policyVerification(
            {
              cwd: session.cwd,
              secrets: [],
              candidateSkill: { name: distilled.draft.name, policy: distilled.draft.policy },
            },
            signal,
          );
          const extracted = extractVigilAndSkillGuardVerdict(verified.findings);
          if (!extracted.ok) {
            return {
              ok: false,
              output: `Z3 contract verification failed for evolved skill "${distilled.draft.name}":\n${extracted.findings.map((f) => `  - ${f}`).join('\n')}`,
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
          const z3Summary =
            extracted.z3.length > 0 ? extracted.z3.map((r) => `${r.id}=${r.status}`).join(', ') : 'proved';
          const lines = [
            `${dryRun ? 'Verified skill preview (dry-run)' : 'Evolved and verified skill'}: ${distilled.draft.name}`,
            `  run: ${targetRunId} (ledger: ${source.ledgerStatus}, checks: ${source.verifiedChecks.length})`,
            `  z3: ${z3Summary}`,
            `  policy sha256: ${distilled.draft.policySha256}`,
            `  path: ${skillFile}`,
          ];
          if (dryRun) lines.push('', distilled.draft.markdown);
          const workspaceMutation =
            !dryRun && input.user !== true
              ? { files: [{ path: skillFile, access: 'write' as const }], mutated: true as const }
              : {};
          return { ok: true, output: lines.join('\n'), ...workspaceMutation };
        },

        policyVerify: async (input: PolicyVerifyInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
          const normalizedSecrets = (input.secrets ?? []).map((entry) => normalizeSecretPath(options.home, session.cwd, entry));
          if (input.file !== undefined) {
            const resolved = resolveInsideWorkspace(session.cwd, input.file);
            if (!resolved.ok) return { ok: false, output: resolved.reason };
            return verifyFile(
              {
                file: resolved.absolutePath,
                format: input.format ?? 'auto',
                home: options.home,
                cwd: session.cwd,
                platform: options.platform,
                ...(input.mode === undefined ? {} : { modeOverride: input.mode }),
                ...(normalizedSecrets.length === 0 ? {} : { secrets: normalizedSecrets }),
              },
              signal,
            );
          }
          const result = await options.policyVerification(
            {
              cwd: session.cwd,
              ...(input.mode === undefined ? {} : { mode: input.mode }),
              secrets: normalizedSecrets,
              ...(input.mandate === undefined ? {} : { mandate: input.mandate }),
            },
            signal,
          );
          return { ok: result.exitCode === 0, output: result.text };
        },

        sandboxCheck: async (signal: AbortSignal): Promise<DiagnosticsToolResult> => {
          const liveKind = await options.sandboxKind(signal);
          const checkBackend =
            liveKind !== 'none'
              ? liveKind
              : options.platform === 'win32'
                ? 'mxc'
                : defaultSandboxSetting(options.platform);
          const config = options.sandboxConfig?.();
          const checkFn = options.runSandboxCheckFn ?? runSandboxCheck;
          const report = await checkFn({
            helperSelf: options.helperSelf,
            tmpdir: options.tmpdir,
            platform: options.platform,
            backend: checkBackend,
            ...(config === undefined
              ? {}
              : {
                  configuredSandbox: config.configuredSandbox,
                  ...(config.sandboxWritten === undefined ? {} : { sandboxWritten: config.sandboxWritten }),
                }),
            kernelLock: options.lock,
            ...(options.env === undefined ? {} : { env: options.env }),
            ...(options.socketGuard === undefined ? {} : { socketGuard: options.socketGuard }),
            ...(options.mxcExecutable === undefined ? {} : { mxcExecutable: options.mxcExecutable }),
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
          const explicitRun = input.runId === undefined ? undefined : options.store.getRun(input.runId);
          if (input.runId !== undefined) {
            if (explicitRun === undefined) return { ok: false, output: `Run ${input.runId} does not exist.` };
            if (!(await runBelongsToFolder(options.store, explicitRun, session.cwd, signal))) {
              return { ok: false, output: `Run ${input.runId} belongs to a different folder.` };
            }
          }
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
            const ledger = await options.store.executionLedger.verifyRun(targetRunId, signal);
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
            if (!(await runBelongsToFolder(options.store, run, session.cwd, signal))) {
              return { ok: false, output: `Run ${input.runId} belongs to a different folder.` };
            }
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
          const report = await options.store.memories.verifyAll(signal);
          const lines = [
            `status: ${report.status}`,
            `checked: ${report.total} (${report.valid} valid, ${report.unsealed} unsealed, ${report.legacy} legacy, ${report.keyMissing} key_missing, ${report.tampered} tampered)`,
            ...report.findings.map((finding) => `  memory ${finding.memoryId} (${finding.status}): ${finding.reason}`),
          ];
          const ok = report.status === 'valid' || report.status === 'unsealed' || report.status === 'legacy';
          return { ok, output: lines.join('\n') };
        },

        sessionFork: async (input: SessionForkInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
          if (options.workflow === undefined) {
            return { ok: false, output: 'Session branching is not available in this runtime.' };
          }
          try {
            const rootId = options.store.rootSessionId(session.id);
            const res = await options.workflow.forkSession(rootId, input, signal);
            const lines = [res.summary];
            if (res.forkedSessionId !== null) lines.push(`  forkedSessionId: ${res.forkedSessionId}`);
            if (res.branchSummary !== null) lines.push('', res.branchSummary);
            return { ok: true, output: lines.join('\n') };
          } catch (error) {
            return { ok: false, output: error instanceof Error ? error.message : String(error) };
          }
        },

        worktreeManage: async (input: WorktreeManageInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
          if (options.workflow === undefined) {
            return { ok: false, output: 'Worktree management is not available in this runtime.' };
          }
          try {
            const res = await options.workflow.manageWorktree(session.cwd, input, signal);
            const lines = [res.summary];
            for (const wt of res.worktrees) {
              const flags = [
                wt.branch ?? (wt.detached ? 'detached' : 'bare'),
                wt.dirty ? 'dirty' : 'clean',
                ...(wt.managed ? ['managed'] : []),
                ...(wt.activeSessionIds.length > 0 ? [`sessions:${wt.activeSessionIds.length}`] : []),
                ...(wt.activeRunStatus ? [`run:${wt.activeRunStatus}`] : []),
                ...(wt.changedFilesCount !== undefined ? [`${wt.changedFilesCount} files (+${wt.addedLines ?? 0} -${wt.removedLines ?? 0})`] : []),
                ...(wt.referencingCallersCount !== undefined ? [`blast:${wt.referencingCallersCount} caller(s)`] : []),
                ...(wt.proofPassed !== undefined && wt.proofPassed !== null ? [`proof:${wt.proofPassed ? 'PASS' : 'FAIL'}`] : []),
                ...(wt.pr !== undefined && wt.pr !== null ? [`PR #${wt.pr.number} (${wt.pr.state})`] : []),
              ];
              lines.push(`  - ${wt.path} [${flags.join(', ')}]`);
            }
            return { ok: true, output: lines.join('\n') };
          } catch (error) {
            return { ok: false, output: error instanceof Error ? error.message : String(error) };
          }
        },

        mcpInspect: async (input: McpInspectInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
          if (options.workflow === undefined) {
            return { ok: false, output: 'MCP quota inspection is not available in this runtime.' };
          }
          try {
            if (input.action === 'reap') {
              const reaped = await options.workflow.reapMcpServers(
                {
                  ...(input.server === undefined ? {} : { server: input.server }),
                  ...(input.reason === undefined ? {} : { reason: input.reason }),
                },
                signal,
              );
              return { ok: true, output: reaped.summary };
            }
            const status = await options.workflow.mcpQuotaStatus(signal);
            const lines = [
              `MCP quota bounds: maxMemoryMb=${status.maxMemoryMb} MB, idleReapMs=${status.idleReapMs} ms, totalRssMb=${status.totalRssMb} MB`,
            ];
            if (status.servers.length === 0) {
              lines.push('  (no active MCP pool entries)');
            } else {
              for (const srv of status.servers) {
                const mem = srv.rssMb === null ? 'n/a' : `${srv.rssMb} MB${srv.overMemoryBound ? ' [OVER]' : ''}`;
                const idle = srv.idleMs === null ? 'n/a' : `${Math.round(srv.idleMs / 1000)}s${srv.idleEligible ? ' [IDLE]' : ''}`;
                lines.push(
                  `  - ${srv.name} (${srv.transport}, ${srv.connected ? 'connected' : 'idle'}): rss=${mem}, idle=${idle}`,
                );
              }
            }
            return { ok: true, output: lines.join('\n') };
          } catch (error) {
            return { ok: false, output: error instanceof Error ? error.message : String(error) };
          }
        },

        advisorConsult: async (input: AdvisorConsultInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
          if (options.workflow === undefined) {
            return { ok: false, output: 'Advisor consultation is not available in this runtime.' };
          }
          try {
            const res = await options.workflow.consultAdvisor(
              session.id,
              {
                ...(input.question === undefined ? {} : { question: input.question }),
                ...(input.context === undefined ? {} : { context: input.context }),
                ...(input.focusFiles === undefined ? {} : { focusFiles: input.focusFiles }),
                ...(input.fromStall === true ? { fromStall: true } : {}),
                ...(input.sovereign === true ? { sovereign: true } : {}),
                ...(input.dryRun === true ? { dryRun: true } : {}),
                runId: currentRunId,
              },
              signal,
            );
            const costLabel = res.costUsd === null ? '' : `, $${res.costUsd.toFixed(4)}`;
            const modeLabel = res.dryRun === true ? 'Advisor (dry-run)' : 'Advisor';
            const filesLine =
              res.attachedFiles !== undefined && res.attachedFiles.length > 0
                ? `\n[Attached files: ${res.attachedFiles.join(', ')}]`
                : '';
            const sovereignLine =
              res.sovereign === true && res.sovereignReceipt !== undefined
                ? `\n[Sovereign Z3 ${res.sovereignReceipt.status}: ${res.sovereignReceipt.checkedConfidentialCount} confidential term(s) checked, ${res.sovereignReceipt.alphaRenamedSymbolsCount} symbol(s) alpha-renamed, ${res.sovereignReceipt.redactedLiteralsCount} literal(s) redacted, sha256=${res.sovereignReceipt.payloadSha256.slice(0, 16)}]`
                : '';
            return {
              ok: true,
              output: `[${modeLabel}: ${res.model} (${res.totalTokens} tok${costLabel})]${filesLine}${sovereignLine}\n${res.advice}`,
            };
          } catch (error) {
            return { ok: false, output: error instanceof Error ? error.message : String(error) };
          }
        },

        codeGraph: async (input: CodeGraphInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
          if (options.workflow === undefined) {
            return { ok: false, output: 'Hierarchical code graph analysis is not available in this runtime.' };
          }
          let targetImporterModule: string | undefined;
          if (input.importersOf !== undefined) {
            const resolvedTarget = resolveInsideWorkspace(session.cwd, input.importersOf);
            if (!resolvedTarget.ok) {
              return { ok: false, output: resolvedTarget.reason };
            }
            targetImporterModule = path.relative(session.cwd, resolvedTarget.absolutePath).split(path.sep).join('/');
            const targetStat = await options.files.stat(resolvedTarget.absolutePath).catch(() => undefined);
            if (targetStat === undefined) {
              return { ok: false, output: `Module "${targetImporterModule}" does not exist in ${session.cwd}.` };
            }
            if (!targetStat.isFile()) {
              return {
                ok: false,
                output: `Path "${targetImporterModule}" is a directory; pass a source file path to importersOf (or use focusPaths for directories).`,
              };
            }
            if (detectCodeGraphLanguage(targetImporterModule) === undefined) {
              return {
                ok: false,
                output: `File "${targetImporterModule}" has an unsupported extension (supported languages: ${SUPPORTED_CODE_GRAPH_LANGUAGES.join(', ')}).`,
              };
            }
          }
          try {
            const wantSkeleton =
              targetImporterModule !== undefined ? input.includeSkeleton === true : input.includeSkeleton !== false;
            const res = await options.workflow.buildCodeGraph(
              {
                cwd: session.cwd,
                ...(input.focusPaths === undefined ? {} : { focusPaths: input.focusPaths }),
                ...(input.sinceHead === undefined ? {} : { sinceHead: input.sinceHead }),
                ...(input.maxFiles === undefined ? {} : { maxFiles: input.maxFiles }),
                includeSkeleton: wantSkeleton,
                ...(input.useLsp === undefined ? {} : { useLsp: input.useLsp }),
              },
              signal,
            );
            const lines: string[] = [
              res.summary,
              `graphDigest: ${res.graphDigest}`,
            ];

            if (targetImporterModule !== undefined) {
              const targetMod = res.modules.find((mod) => mod.path === targetImporterModule);
              if (targetMod === undefined) {
                return {
                  ok: false,
                  output: `Module "${targetImporterModule}" was not found in the indexed code graph (${res.scannedFilesCount} module(s) scanned).`,
                };
              }
              const reverseAdj = new Map<string, Set<string>>();
              const directSymbolMap = new Map<string, Set<string>>();
              for (const edge of res.edges) {
                if (!edge.resolved) continue;
                let rev = reverseAdj.get(edge.to);
                if (rev === undefined) {
                  rev = new Set<string>();
                  reverseAdj.set(edge.to, rev);
                }
                rev.add(edge.from);
                if (edge.to === targetImporterModule && edge.from !== targetImporterModule) {
                  let syms = directSymbolMap.get(edge.from);
                  if (syms === undefined) {
                    syms = new Set<string>();
                    directSymbolMap.set(edge.from, syms);
                  }
                  for (const sym of edge.symbols) syms.add(sym);
                }
              }
              const directImporters = [...directSymbolMap.keys()].sort();
              const visited = new Set<string>([targetImporterModule]);
              const queue: string[] = [...directImporters];
              for (const direct of directImporters) visited.add(direct);
              while (queue.length > 0) {
                const curr = queue.shift()!;
                const callers = reverseAdj.get(curr);
                if (callers === undefined) continue;
                for (const caller of callers) {
                  if (!visited.has(caller)) {
                    visited.add(caller);
                    queue.push(caller);
                  }
                }
              }
              visited.delete(targetImporterModule);
              const transitiveImporters = [...visited].sort();
              const indirectImporters = transitiveImporters.filter((modPath) => !directSymbolMap.has(modPath));
              const exportedSymbols = targetMod.symbols.filter((sym) => sym.exported);

              lines.push(
                `blast radius (${targetImporterModule}): ${directImporters.length} direct importer(s), ${transitiveImporters.length} total reverse-importer(s)`,
              );
              lines.push(`  exported symbols (${exportedSymbols.length}):`);
              for (const sym of exportedSymbols.slice(0, 40)) {
                lines.push(`    - ${sym.signature} [L${sym.startLine}-L${sym.endLine}]`);
              }
              if (directImporters.length === 0) {
                lines.push('  direct importers: none');
              } else {
                lines.push(`  direct importers (${directImporters.length}):`);
                for (const importer of directImporters) {
                  const importedSyms = [...(directSymbolMap.get(importer) ?? [])].sort();
                  const symClause = importedSyms.length > 0 ? ` (imports: ${importedSyms.join(', ')})` : '';
                  lines.push(`    - ${importer}${symClause}`);
                }
              }
              if (indirectImporters.length > 0) {
                lines.push(`  indirect reverse-importers (${indirectImporters.length}): ${indirectImporters.join(', ')}`);
              }
            }

            if (input.includeEdges === true) {
              lines.push(`edges (${res.edges.length}):`);
              for (const edge of res.edges.slice(0, 120)) {
                const targetLabel = edge.resolved ? edge.to : `${edge.specifier} [external]`;
                const symLabel = edge.symbols.length > 0 ? ` {${edge.symbols.join(', ')}}` : '';
                lines.push(`  - ${edge.from} -> ${targetLabel}${symLabel}`);
              }
              if (res.edges.length > 120) {
                lines.push(`  ... (${res.edges.length - 120} more edges)`);
              }
            }

            if (res.delta !== null) {
              lines.push(
                `delta (${res.delta.baselineLabel}): +${res.delta.addedModules.length} added, ~${res.delta.modifiedModules.length} modified, -${res.delta.removedModules.length} removed, ${res.delta.unchangedModulesCount} unchanged`,
              );
              for (const mut of res.delta.mutatedSymbols.slice(0, 40)) {
                lines.push(`  - [${mut.change}] ${mut.modulePath}#${mut.symbolName} (${mut.exported ? 'export ' : ''}${mut.kind})`);
              }
              if (res.delta.impactedModules.length > 0) {
                lines.push(`  impacted modules: ${res.delta.impactedModules.join(', ')}`);
              }
            }
            if (res.skeleton !== null && res.skeleton !== '') {
              lines.push('', res.skeleton);
            }
            return { ok: true, output: lines.join('\n') };
          } catch (error) {
            return { ok: false, output: error instanceof Error ? error.message : String(error) };
          }
        },

        oracleCheck: async (input: OracleCheckInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
          if (options.workflow === undefined) {
            return { ok: false, output: 'CodeGraph oracle checking is not available in this runtime.' };
          }
          try {
            const res = await options.workflow.checkOracles(
              {
                cwd: session.cwd,
                ...(input.sinceHead === undefined ? {} : { sinceHead: input.sinceHead }),
                ...(input.maxFiles === undefined ? {} : { maxFiles: input.maxFiles }),
                ...(input.includeInactive === undefined ? {} : { includeInactive: input.includeInactive }),
              },
              signal,
            );
            const lines = [res.summary];
            for (const violation of res.violations) {
              const affected = violation.affectedPaths.length > 0 ? ` [${violation.affectedPaths.join(', ')}]` : '';
              lines.push(`- (${violation.ruleId}) ${violation.message}${affected}`);
            }
            return { ok: res.passed, output: lines.join('\n') };
          } catch (error) {
            return { ok: false, output: error instanceof Error ? error.message : String(error) };
          }
        },

        appProof: async (input: AppProofInput, signal: AbortSignal): Promise<DiagnosticsToolResult> => {
          if (options.workflow === undefined) {
            return { ok: false, output: 'AppProof is not available in this runtime.' };
          }
          try {
            const res = await options.workflow.runAppProof(
              {
                cwd: session.cwd,
                ...(input.action === undefined ? {} : { action: input.action }),
                ...(input.label === undefined ? {} : { label: input.label }),
                ...(input.url === undefined ? {} : { url: input.url }),
                ...(input.htmlFile === undefined ? {} : { htmlFile: input.htmlFile }),
                ...(input.steps === undefined ? {} : { steps: input.steps }),
                ...(input.viewport === undefined ? {} : { viewport: input.viewport }),
                ...(input.proofId === undefined ? {} : { proofId: input.proofId }),
                ...(input.lane === undefined ? {} : { lane: input.lane }),
                ...(input.out === undefined ? {} : { out: input.out }),
                ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
              },
              signal,
            );
            const lines = [res.summary];
            if (res.proof !== undefined) {
              if (res.proof.frames.length > 0) {
                lines.push(`Frames: ${res.proof.frames.map((f) => `[${f.index}] ${f.label}`).join(', ')}`);
              }
              for (const err of res.proof.pageErrors) lines.push(`- [page error] ${err}`);
              for (const err of res.proof.consoleErrors) lines.push(`- [console error] ${err}`);
              for (const err of res.proof.networkFailures) lines.push(`- [network] ${err}`);
              for (const a of res.proof.assertions) {
                lines.push(`- [${a.passed ? 'PASS' : 'FAIL'}] assertText "${a.text}"${a.passed ? '' : ` (got: ${a.actualSample ?? ''})`}`);
              }
            }
            if (res.changes !== undefined) {
              for (const file of res.changes.files) {
                const br = file.blastRadius;
                const brNote =
                  br === undefined
                    ? ''
                    : ` | blast: ${br.referencingCallers.length} caller(s), ${br.violations.length} violation(s)`;
                lines.push(`- ${file.status} ${file.path} (+${file.addedLines} -${file.removedLines})${brNote}`);
              }
            }
            return {
              ok: res.passed,
              output: lines.join('\n'),
              ...(res.writtenPath === undefined ? {} : { files: [{ path: res.writtenPath, access: 'write' as const }], mutated: true as const }),
            };
          } catch (error) {
            return { ok: false, output: error instanceof Error ? error.message : String(error) };
          }
        },
      };

      return { tools: createDiagnosticsTools({ port }) };
    },
  };
};
