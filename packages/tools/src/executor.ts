import type { WriterLaunch } from './builtins/file-writer.ts';
import path from 'node:path';
import { ABANDON_KILL_GRACE_MS, ABORT_SETTLE_LIMIT_MS, DEFAULT_SANDBOX_NETWORK, NO_NETWORK, UNMEASURED_CAPABILITY, canonicalJson, comparableFromParts, containsByComponents, computeBackoff, createMarker, describeNetworkScope, displayToolPath, fileRuleFingerprint, findAsync, hostPaths, systemWaitTiming, lexicallyWithin, mapAsync, momongaLayout, networkScopeOfRequest, reapMarkedProcessesWithReport, recordMarkerGroup, settledOrAborted, sha256Hex, someAsync, writableAreaOf, writableCheckOf, standardSecretLocations } from '@momonga/foundation';
import { createMarkerGuard } from './marker-guard.ts';
import { createMarkerOwners } from './marker-owners.ts';
import type { MarkerOwners } from './marker-owners.ts';
import { createMarkerSettle } from './marker-settle.ts';
import type { MarkerSettle } from './marker-settle.ts';
import type { Awaitable, Clock, FileRuleProvenance, FileSystem, KernelLockMechanism, MarkerHandle, NetworkScope, OutboundNetwork, PathProbes, PathResolver, ProcessGroupPort, ProcessInspector, Random, ReapReport, Timing, SandboxNetworkSetting, SignalSender, UninspectableRegistry, MomongaPaths } from '@momonga/foundation';
import { absoluteFrom, askedBy, createGlobDeadline, decide, fileRuleSpecsOf, globBudgetMs, prepareGlobs, settleGlobs, suggestAllowRule, suggestNetworkRule } from '@momonga/policy';
import type { Decision, PermissionRule, PermissionSubject, PolicyHostFilesystem, PolicyTool, CoveredProgram, SupersededForm } from '@momonga/policy';
import { MAX_RUN_TIMEOUT_MS, diffFieldsOf, permissionDeniedOutput } from '@momonga/protocol';
import type { ApprovalBasis, ApprovalShown, ElicitationRequestView, PermissionDenial, PermissionDenialSource, PermissionMode, ToolAwait, ToolFile, ToolKind } from '@momonga/protocol';
import { SANDBOX_STOP_BOUND_MS, SandboxPolicyError, canonicalParentForm } from '@momonga/sandbox';
import type { CommandShell, Sandbox, SandboxPolicy } from '@momonga/sandbox';
import type { LspHost } from './lsp/index.ts';
import type { ComputerUseToolHost } from './computer-use/types.ts';
import type { PlanModeHost } from './types.ts';
import type { RipgrepLocator } from './ripgrep-locator.ts';
import { EarlierAttemptNotStoppedError, createCallLocks } from './call-lock.ts';
import type { CallLock } from './call-lock.ts';
import { contextWithNetwork, readOnlyContextOf } from './read-only-call.ts';
import { callNetworkOf } from './network-scope.ts';
import { networkScopeOfDestinations } from './operations/argv.ts';
import { createReadAccessMatcher } from './read-access.ts';
import type { ReadFamilyTool } from './read-access.ts';
import type { ReadAccessMatcher } from './read-access.ts';
import type { PostToolHookResult, PreToolHookVerdict, ToolHooks } from './hooks/events.ts';
import { RetiringYield } from './ports.ts';
import type { ShellHost } from './builtins/shell.ts';
import type { AutoClassifier, BackgroundJobs, BlobPort, IdempotencyPort, ToolTimers, LeaseFence, LeasedIdempotencyPort, LeasedOutcome, ToolIdempotencyLookup, ToolIdempotencyRecord } from './ports.ts';
import type { ToolSet } from './registry.ts';
import { callStopOf } from './call-stop.ts';
import type { CallStop } from './call-stop.ts';
import { cancellableTimer } from './timers.ts';
import { OBSERVED_UNTRACKED_FILE_MAX_BYTES, WorkTreeObservationError, observedToolFiles } from './work-tree-observer.ts';
import type { WorkTreeMark, WorkTreeObserver } from './work-tree-observer.ts';
import { blockedByHeldText, blockerOf, footprintOf } from './footprint.ts';
import type { Footprint, HeldFootprint } from './footprint.ts';
import { policyNameOf, startsProcesses, ToolExecutionError, ToolInputError, ToolInputRequired, TransientToolError } from './types.ts';
import type { AnyTool, ToolLimits, CallOutputFit, DisplayContext, GateFacts, OutputFit, PostWriteBlastRadiusFn, PreconditionContext, ProbeContext, SpawnMarker, ReconcileContext, ReconcileResult, ToolContent, ToolContext, ToolPending, ToolResult, ToolResume, ToolSessionState, SubjectContext, ToolPlace, ToolSlot } from './types.ts';
import { cleanFailureMessage, groupPortOf } from '@momonga/foundation';
import { toolRefusalKey, unavailable, validateToolInput } from './validate.ts';
import type { ValidationResult } from './validate.ts';

export const IDEMPOTENCY_TTL_MS = MAX_RUN_TIMEOUT_MS;
const HANDLE_LENGTH = 64;
const HANDLE_PATTERN = new RegExp(`^[0-9a-f]{${HANDLE_LENGTH}}$`);
const OUTPUT_MEDIA_TYPE = 'text/plain; charset=utf-8';
const DEFAULT_READ_ONLY_RETRY = { attempts: 3, baseMs: 200, maxMs: 2000 } as const;

export const heldCallWaitMs = (heartbeatMs: number): number => heartbeatMs + ABORT_SETTLE_LIMIT_MS + SANDBOX_STOP_BOUND_MS;

const DEFAULT_RECONCILE_GRACE_MS = ABORT_SETTLE_LIMIT_MS;
const DEFAULT_RECONCILE_CAP_MS = 30_000;
const UNKNOWN_EFFECTS_NOTICE = 'Its side effects are unknown; inspect the current state before retrying.';

export type ToolCall = {
  callId: string;
  name: string;
  arguments: string | unknown;
  approval?: { kind: 'allow_once' | 'allow_always'; subjectDigest: string };
  inputResponses?: Record<string, unknown>;
};

type BatchCallbacks = {
  leaseLost?(): boolean;
  onLeaseLost?(): void;
  onOutcome?(outcome: ResultOutcome): void;
  onWarning?(message: string, toolKey: string): void;
  onNotice?(notice: { level: 'warning' | 'info'; code: string; message: string }): void;
  toolUnavailable?(toolKey: string): boolean;
  traceparentFor?(callId: string): { traceparent: string; tracestate?: string } | undefined;
  onStarted?(callId: string, idemKey: string, basis: ApprovalBasis): void | Promise<void>;
  onUpdate?(callId: string, content: ToolContent[]): void;
};

export type BatchOutputFormatter = (input: {
  output: string;
  status: 'completed' | 'failed';
  tool: { name: string; kind: ToolKind };
}) => { output: string; formatter: string; version: number; header: (handle: string) => string } | undefined;

export type RuntimeGuardVerdict =
  | { readonly kind: 'allow'; readonly overrideModeAsk?: true }
  | { readonly kind: 'deny'; readonly source: PermissionDenialSource; readonly reason: string; readonly notice?: { readonly level?: 'warning' | 'info'; readonly code: string; readonly message: string } }
  | { readonly kind: 'ask'; readonly humanOnly: true; readonly reason: string; readonly notice?: { readonly level?: 'warning' | 'info'; readonly code: string; readonly message: string } };

type BatchCore = BatchCallbacks & {
  calls: readonly ToolCall[];
  toolSet: ToolSet;
  fence: LeaseFence;
  runId: string;
  step: number;
  mode: PermissionMode;
  home: string;
  roots: readonly string[];
  readRoots?: readonly string[];
  tmpDir?: string;
  env: Readonly<Record<string, string>>;
  session: ToolSessionState;
  deadlineAt: number;
  signal: AbortSignal;
  outputFit: OutputFit;
  reconcileFit: OutputFit;
  hooks?: ToolHooks;
  classifier?: AutoClassifier;
  runtimeGuard?(input: {
    callId: string;
    tool: AnyTool;
    subject: PermissionSubject;
    input: unknown;
    cwd: string;
    decision: Decision;
  }): Promise<RuntimeGuardVerdict> | RuntimeGuardVerdict;
  onHalt?(reason: string, hookEvent: 'PreToolUse' | 'PostToolUse'): void;
  formatOutput?: BatchOutputFormatter;
  workTreeObserver?: WorkTreeObserver;
  interactive?: boolean;
  windowShared?(): boolean;
  offered?: { tools: readonly string[]; catalog: readonly string[] };
  mandate?: { supersededForms: readonly SupersededForm[]; coveredPrograms: readonly CoveredProgram[] };
  hold?: { blockers: readonly HeldFootprint[] };
  sandboxNetwork?: SandboxNetworkSetting;
  imageInput?: boolean;
  lsp?: LspHost;
  planMode?: PlanModeHost;
  computerUse?: ComputerUseToolHost;
  outlineFile?: (filePath: string, content: string, maxLines?: number) => string | undefined;
  postWriteBlastRadius?: PostWriteBlastRadiusFn;
};

export type ExecutionBatchInput = BatchCore & {
  rules: PermissionRule[];
  sandbox: Sandbox;
  shell(): Promise<CommandShell>;
  powershell?: ToolSlot;
  sandboxPolicy: SandboxPolicy;
  ripgrep: RipgrepLocator;
  limits: ToolLimits;
  recoverOnly?: undefined;
};

export type RecoveryBatchInput = BatchCore & {
  rules: readonly [];
  recoverOnly: true;
};

export type BatchInput = ExecutionBatchInput | RecoveryBatchInput;

export type ResultOutcome = {
  callId: string;
  kind: 'result';
  result: ToolResult & { truncated?: boolean; handle?: string; denial?: PermissionDenial; formatted?: { formatter: string; version: number } };
  idemKey?: string;
  reconciled?: ReconcileResult['outcome'];
  interrupted?: 'timeout' | 'cancelled';
  command?: string;
  files?: ToolFile[];
};

export type NeedsApprovalOutcome = {
  callId: string;
  kind: 'needs_approval';
  decision: Decision;
  subjectDigest: string;
  suggestedRule?: string;
  title: string;
  shown: ApprovalShown;
  toolKind: ToolKind;
  locations?: { path: string; line?: number }[];
  footprint: Footprint;
};

export type NeedsInputOutcome = {
  callId: string;
  kind: 'needs_input';
  server: string;
  requests: ElicitationRequestView[];
};

export type DeferredOutcome = { callId: string; kind: 'deferred' };

export type WaitingOutcome = { callId: string; kind: 'waiting'; awaits: ToolAwait; wakeAt?: number };

export type CallOutcome = ResultOutcome | NeedsApprovalOutcome | NeedsInputOutcome | DeferredOutcome | WaitingOutcome;

export type ToolExecutorOptions = {
  idempotency: IdempotencyPort;
  blobs: BlobPort;
  clock: Clock;
  shellHost: ShellHost;
  random: Random;
  files: FileSystem;
  outboundNetwork(signal: AbortSignal): Promise<OutboundNetwork>;
  idempotencyTtlMs?: number;
  readOnlyRetry?: { attempts: number; baseMs: number; maxMs: number };
  maxParallel?: number;
  hostParallelism: number;
  jobs?: BackgroundJobs;
  processMarkerDir: string;
  earlierMarkerDirs?: () => Promise<readonly string[]>;
  owners?: MarkerOwners;
  callLockDir: string;
  layout: GuardedLayout;
  kernelLock: KernelLockMechanism;
  writerLaunch: WriterLaunch;
  fs: PolicyHostFilesystem;
  leaseMs: number;
  heartbeatMs: number;
  reconcileCapMs?: number;
  reconcileGraceMs?: number;
  onWarning(message: string): void;
  reap: { kill?: SignalSender; groupPort?: ProcessGroupPort; timing?: Timing; killGraceMs?: number; inspector: ProcessInspector; uninspectable?: UninspectableRegistry };
};

export type AbandonTarget = { callId: string; idemKey: string };

export type AbandonOutcome = { idemKey: string; callId: string; outcome: 'unknown'; command?: string; files?: ToolFile[] };

export type ReleaseTarget = { callId: string; name: string; idemKey: string };

export type PolicyFacts = Pick<ExecutionBatchInput, 'mode' | 'home' | 'roots' | 'readRoots' | 'tmpDir' | 'env' | 'session' | 'signal' | 'rules' | 'sandboxPolicy' | 'sandboxNetwork' | 'mandate'>;

export type UserSubject = { tool: 'Read'; path: string } | { tool: 'Bash'; command: string };

export type UserPolicyFacts = Omit<PolicyFacts, 'mode'>;

export type UserPolicy = { userRefusal(subject: UserSubject, facts: UserPolicyFacts): Promise<string | undefined> };

export type ToolExecutor = {
  runBatch(input: BatchInput): Promise<CallOutcome[]>;
  holdCall(key: string, signal: AbortSignal): Promise<CallLock | 'aborted'>;
  abandon(targets: readonly AbandonTarget[], options: { signal: AbortSignal }): Promise<AbandonOutcome[]>;
  release(targets: readonly ReleaseTarget[], options: { toolSet: () => Promise<ToolSet>; signal: AbortSignal }): Promise<void>;
};

export type InspectableToolExecutor = ToolExecutor & UserPolicy & { inFlightKeys(): ReadonlySet<string> };

type ExecutionPlan = {
  kind: 'execution';
  call: ToolCall;
  tool: AnyTool;
  input: unknown;
  place: ToolPlace;
  gate: Gate;
  key: string;
  batch: ExecutionBatchInput;
  recovered?: ToolIdempotencyRecord;
  gateRan: boolean;
  hookInput?: unknown;
  basis?: ApprovalBasis;
};

type RecoveryPlan = {
  kind: 'recovery';
  call: ToolCall;
  tool: AnyTool;
  input: unknown;
  key: string;
  batch: RecoveryBatchInput;
};

type RunPlan = ExecutionPlan | RecoveryPlan;

type Gate = { subject: PermissionSubject; access: BatchAccess; facts?: GateFacts; decidedPaths?: readonly string[] };

type GateTarget = { input: unknown; place: ToolPlace; subject: PermissionSubject; facts?: GateFacts; hookInput?: unknown; basis?: ApprovalBasis; decidedPaths?: readonly string[] };

const decidedReadPathsOf = async (subject: PermissionSubject, scope: SubjectContext): Promise<readonly string[] | undefined> => {
  if (subject.kind !== 'path' || subject.access !== 'read') return undefined;
  const resolved: string[] = [];
  for (const candidate of subject.paths) {
    const resolution = await scope.paths.resolveCanonicalPath(candidate);
    if (!resolution.ok) return undefined;
    resolved.push(resolution.path);
  }
  return resolved;
};

const allowBasisOf = (decision: Decision): ApprovalBasis => {
  if (decision.basis === undefined) throw new Error(`an allow decision from ${decision.source} carries no basis`);
  return decision.basis;
};

const requestedNetworkOf = (subject: PermissionSubject): NetworkScope => networkScopeOfRequest(subject.kind === 'command' ? subject.network : undefined);

export const sandboxNetworkSettingOf = (policy: { sandboxNetwork?: SandboxNetworkSetting | undefined }): SandboxNetworkSetting => policy.sandboxNetwork ?? DEFAULT_SANDBOX_NETWORK;

const requireBasis = (target: GateTarget): ApprovalBasis => {
  if (target.basis === undefined) throw new Error('a call reached execution without a recorded approval basis');
  return target.basis;
};

type GateStage = 'enforce' | 'preview';

type Admission = { kind: 'outcome'; outcome: CallOutcome } | { kind: 'run'; plan: RunPlan };

type AbortReason = 'timeout' | 'cancelled';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const isStoredResultOutcome = (value: unknown): value is ResultOutcome =>
  isRecord(value) &&
  value['kind'] === 'result' &&
  typeof value['callId'] === 'string' &&
  isRecord(value['result']) &&
  (value['result']['status'] === 'completed' || value['result']['status'] === 'failed') &&
  typeof value['result']['output'] === 'string';

const storedOutcome = (stored: unknown): ResultOutcome => {
  if (!isStoredResultOutcome(stored)) throw new TypeError('idempotency record holds a malformed completed outcome');
  return stored;
};

const readDeniedPath = async (subject: PermissionSubject, access: ReadAccessMatcher, cwd: string): Promise<string | undefined> => {
  if (subject.kind !== 'path' || !access.deniesAnything) return undefined;
  const target = await findAsync(subject.paths, (candidate) => access.blocks(candidate, cwd));
  if (target === undefined) return undefined;
  const matched = await access.blockedForm(target, cwd);
  if (matched === undefined) throw new Error(`${target} is read-denied but no matching form was found`);
  return matched;
};

const readRuleToolOf = (subjectTool: string): ReadFamilyTool => (subjectTool === 'Grep' || subjectTool === 'Glob' ? subjectTool : 'Read');

const ruleBlock = async (subject: PermissionSubject, access: BatchAccess, cwd: string): Promise<{ target: string; provenance: FileRuleProvenance } | undefined> => {
  if (subject.kind !== 'path') return undefined;
  const tool = readRuleToolOf(subject.tool);
  for (const target of subject.paths) {
    const block = (await access.blockedMatch(target, cwd, tool)) ?? (subject.access === 'write' ? await access.writeBlockedMatch(target, cwd) : undefined);
    if (block !== undefined) return { target: block.matched, provenance: block.provenance };
  }
  return undefined;
};

const describeProvenance = ({ ruleText, layer, source }: FileRuleProvenance): string => `${ruleText} (${layer}: ${source})`;

const parentCanonicalKey = async (target: string, paths: PathResolver): Promise<string> => {
  const directory = path.dirname(target);
  const name = path.basename(target);
  const { parts, caseInsensitive } = await paths.locateThroughFiles(directory);
  return path.join(comparableFromParts(parts, caseInsensitive), caseInsensitive ? name.toLowerCase() : name);
};

const lexicalAncestorsOf = (target: string): string[] => {
  const found: string[] = [];
  for (let current = path.dirname(target); current !== path.dirname(current); current = path.dirname(current)) found.push(current);
  return found;
};

const launcherGuardKeys = async (literals: readonly string[], paths: PathResolver): Promise<Set<string>> => {
  const forms = (await mapAsync(literals, async (literal) => [literal, await canonicalParentForm(literal, paths)])).flat();
  return new Set(await mapAsync(forms.flatMap((literal) => [literal, ...lexicalAncestorsOf(literal)]), (literal) => parentCanonicalKey(literal, paths)));
};

const isEmptyRegularFile = async (files: Pick<FileSystem, 'lstat'>, target: string, signal: AbortSignal): Promise<boolean> => {
  const stat = await settledOrAborted(files.lstat(target), signal);
  return stat.isFile() && stat.size === 0;
};

const requireResolvable = async (files: Pick<FileSystem, 'lstat'>, entry: string, paths: PathResolver, signal: AbortSignal): Promise<void> => {
  try {
    await paths.canonicalPath(entry);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error;
    for (let ancestor = path.dirname(entry); ancestor !== path.dirname(ancestor); ancestor = path.dirname(ancestor)) {
      let real: string;
      try {
        real = await paths.canonicalPath(ancestor);
      } catch (inner) {
        if ((inner as NodeJS.ErrnoException).code !== 'ENOTDIR') throw inner;
        continue;
      }
      if (await isEmptyRegularFile(files, real, signal)) return;
      throw error;
    }
    throw error;
  }
};

type AccessFacts = Pick<ExecutionBatchInput, 'sandboxPolicy' | 'home' | 'tmpDir' | 'signal'>;

export type GuardedLayout = Pick<MomongaPaths, 'home' | 'root' | 'keychains'>;

type WriteGuard = (subject: PermissionSubject, cwd: string) => Promise<string | undefined>;

const createWriteGuard = async (files: Pick<FileSystem, 'lstat'>, batch: AccessFacts, paths: PathResolver, layout: GuardedLayout): Promise<WriteGuard> => {
  for (const root of batch.sandboxPolicy.writableRoots) await paths.canonicalPath(root);
  const homeGuards = new Set([layout.root, layout.keychains]);
  const approvalGated = new Set(batch.sandboxPolicy.protectedSet.paths);
  const entries = batch.sandboxPolicy.writeDenied.filter((entry) => homeGuards.has(entry) || !approvalGated.has(entry));
  const guards = await mapAsync(entries, async (entry) => {
    await requireResolvable(files, entry, paths, batch.signal);
    return (await paths.locateThroughFiles(entry)).parts;
  });
  const launcherKeys = await launcherGuardKeys(batch.sandboxPolicy.writeDeniedLiterals, paths);
  const blocksLauncher = async (target: string): Promise<boolean> => launcherKeys.has(await parentCanonicalKey(target, paths));
  const exempt = batch.tmpDir === undefined ? undefined : (await paths.locateThroughFiles(batch.tmpDir)).parts;
  const blocks = async (target: string): Promise<boolean> => {
    const { parts, caseInsensitive } = await paths.locateThroughFiles(target);
    const exemptContains = exempt !== undefined && containsByComponents(exempt, parts, caseInsensitive);
    return guards.some((guard) => containsByComponents(guard, parts, caseInsensitive)) && !exemptContains;
  };
  return async (subject, cwd) => {
    if (subject.kind !== 'path' || subject.access !== 'write') return undefined;
    for (const target of subject.paths) {
      const requested = path.resolve(cwd, target);
      const resolvedInput = absoluteFrom(target, cwd);
      if (!((await blocks(resolvedInput)) || (await blocks(requested)) || (await blocksLauncher(requested)))) continue;
      if ((await blocksLauncher(requested)) || entries.some((entry) => lexicallyWithin(requested, entry))) return requested;
      const resolution = await paths.resolveCanonicalPath(resolvedInput);
      return resolution.ok ? resolution.path : requested;
    }
    return undefined;
  };
};

type BatchAccess = ReadAccessMatcher & {
  writeDeniedPath: WriteGuard;
  isWritable: (absolute: string) => Promise<boolean>;
};

const accessOf = async (files: Pick<FileSystem, 'lstat'>, facts: AccessFacts, layout: GuardedLayout): Promise<BatchAccess> => {
  const paths = hostPaths(facts.signal);
  const { writableRoots } = facts.sandboxPolicy;
  const isWritable = writableCheckOf(writableAreaOf({ writableRoots, entries: facts.sandboxPolicy.fileRules.entries }), paths);
  return { ...(await createReadAccessMatcher(facts.sandboxPolicy, paths)), writeDeniedPath: await createWriteGuard(files, facts, paths, layout), isWritable };
};

const unlessCancelled = async <T, C>(signal: AbortSignal, action: () => Promise<T>, cancelled: C): Promise<T | C> => {
  try {
    return await action();
  } catch (error) {
    if (signal.aborted && error === signal.reason) return cancelled;
    throw error;
  }
};

const USER_CALL_ID = 'user';
const USER_MODE: PermissionMode = 'bypassPermissions';
const USER_TOOLS: Readonly<Record<UserSubject['tool'], PolicyTool>> = {
  Read: { name: 'Read', kind: 'read', sideEffect: 'read_only', subjectKind: 'path' },
  Bash: { name: 'Bash', kind: 'execute', sideEffect: 'exec', subjectKind: 'command' },
};

const rootsOf = (batch: Pick<BatchCore, 'roots' | 'tmpDir'>): readonly string[] => (batch.tmpDir === undefined ? batch.roots : [...batch.roots, batch.tmpDir]);

const subjectContextOf = (batch: BatchCore, signal: AbortSignal = batch.signal): SubjectContext => ({
  cwd: batch.session.cwd,
  workingDirectory: batch.session.workingDirectory,
  home: batch.home,
  roots: rootsOf(batch),
  paths: hostPaths(signal),
});

const displayContextOf = (batch: BatchCore): DisplayContext => ({ cwd: batch.session.cwd, workingDirectory: batch.session.workingDirectory, paths: hostPaths(batch.signal) });

const placeOf = async (batch: ExecutionBatchInput, tool: AnyTool): Promise<ToolPlace> => {
  if (tool.sandboxSlot !== 'powershell') return { sandbox: batch.sandbox, shell: batch.shell };
  if (batch.powershell === undefined) throw new Error(`${tool.name} runs in the powershell sandbox slot, which this batch does not have`);
  const resolved = await batch.powershell.shell();
  return { ...batch.powershell, shell: async () => resolved };
};

const subjectOfTool = async (tool: AnyTool, input: unknown, batch: BatchCore, probe: () => ProbeContext): Promise<{ subject: PermissionSubject; facts?: GateFacts }> => {
  const context = subjectContextOf(batch);
  if (tool.gateFacts === undefined) return { subject: tool.subject(input, context) };
  const facts = await tool.gateFacts(input, context, { signal: batch.signal, env: batch.env, context: probe() });
  return { subject: tool.subject(input, context, facts), facts };
};

type SubjectFacts = { command?: string; files?: ToolFile[] };

const subjectFactsOf = (subject: PermissionSubject): SubjectFacts => {
  if (subject.kind === 'command') return { command: subject.command };
  if (subject.kind === 'path' && subject.access === 'write') return { files: subject.paths.map((target): ToolFile => ({ path: target, access: 'write' })) };
  return {};
};

type ObservationState = { ran: number; closed?: { mark: WorkTreeMark; ran: number } };

type OpenWindow = { kind: 'open'; mark: WorkTreeMark; sharedAtStart: boolean } | { kind: 'not_observed'; reason: string };

type Observed<T> = { kind: 'observed'; value: T } | { kind: 'not_observed'; reason: string };

type WindowEffects = Pick<ToolResult, 'files' | 'windowShared' | 'filesComplete' | 'observedTrees'> & { note?: string };

const NOT_OBSERVED_LEAD = 'file effects were not observed';

const notObservedNote = (reason: string): string => `${NOT_OBSERVED_LEAD}: ${reason}`;

const oversizedNote = (files: readonly string[]): string =>
  `${NOT_OBSERVED_LEAD} for files over ${OBSERVED_UNTRACKED_FILE_MAX_BYTES} bytes that the repository does not track: ${files.join(', ')}`;

const withNote = (result: ToolResult, note: string | undefined): ToolResult => (note === undefined ? result : { ...result, notes: [...(result.notes ?? []), note] });

const withNotes = (output: string, notes: readonly string[] | undefined): string =>
  (notes ?? []).reduce((text, note) => (text === '' ? note : `${text}\n${note}`), output);

const recordedFactsOf = (record: ToolIdempotencyRecord): SubjectFacts => {
  const stored = record.meta['facts'];
  return isRecord(stored) ? (stored as SubjectFacts) : {};
};

const observesCall = (batch: BatchCore, tool: AnyTool): boolean =>
  batch.workTreeObserver !== undefined && tool.sideEffect !== 'read_only' && tool.subjectKind !== 'path';

type Canonicalise = PathProbes['canonicalise'];

type Show = (absolute: string) => Awaitable<string>;

export type ApprovalDescription = { shown: ApprovalShown; state?: string | null };

export const approvalDescriptionOf = async (tool: AnyTool, input: unknown, display: DisplayContext, precondition: PreconditionContext, facts?: GateFacts): Promise<ApprovalDescription> => {
  const title = await tool.title(input, display);
  const content = tool.approval === undefined ? {} : await tool.approval(input, precondition, facts);
  return {
    shown: {
      title,
      input,
      ...(content.effect === undefined ? {} : { effect: content.effect }),
      ...(content.claim === undefined ? {} : { claim: content.claim }),
      ...(content.diff === undefined ? {} : { diff: diffFieldsOf(content.diff) }),
    },
    ...(content.state === undefined ? {} : { state: content.state }),
  };
};

const decisionFolderOf = (subject: PermissionSubject, sessionCwd: string): string => (subject.kind === 'command' && subject.cwd !== undefined ? subject.cwd : sessionCwd);

const digestSubject = async (subject: PermissionSubject, cwd: string, canonicalise: Canonicalise, show: Show): Promise<unknown> => {
  if (subject.kind === 'path') {
    return {
      ...subject,
      paths: await mapAsync(subject.paths, async (target) => {
        const absolute = absoluteFrom(target, cwd);
        const real = await canonicalise(absolute);
        if (!real.ok) throw new Error(`${await show(absolute)} cannot be resolved to a real location`);
        return real.path;
      }),
    };
  }
  if (subject.kind === 'command') {
    const canonicalCwd = await canonicalise(cwd);
    if (canonicalCwd.ok) return { subject, cwd: canonicalCwd.path };
    if (subject.cwd === undefined) throw new Error(`session cwd ${await show(cwd)} cannot be resolved to a real location`);
    return { subject, cwd: { unresolvable: canonicalCwd.reason } };
  }
  return subject;
};

export const subjectDigestOf = async (subject: PermissionSubject, described: ApprovalDescription, cwd: string, canonicalise: Canonicalise, show: Show = (absolute) => absolute): Promise<string> =>
  sha256Hex(canonicalJson({ subject: await digestSubject(subject, cwd, canonicalise, show), ...described }));

const failedOutcome = (callId: string, output: string): ResultOutcome => ({
  callId,
  kind: 'result',
  result: { status: 'failed', output },
});

const notStartedOutcome = (callId: string, output: string): ResultOutcome => ({
  callId,
  kind: 'result',
  result: { status: 'failed', output, workspaceUnchanged: true },
});

const deniedOutcome = (callId: string, denial: PermissionDenial): ResultOutcome => ({
  callId,
  kind: 'result',
  result: { status: 'failed', output: permissionDeniedOutput(denial), denial },
});

export class ReconcileUndecidedError extends Error {
  readonly toolName: string;
  readonly idemKey: string;

  constructor(toolName: string, idemKey: string, cause: unknown) {
    super(`${toolName} could not be reconciled, so the run cannot go on: ${cause instanceof Error ? cause.message : String(cause)}; its record is kept for the next attempt`, { cause });
    this.name = 'ReconcileUndecidedError';
    this.toolName = toolName;
    this.idemKey = idemKey;
  }
}

const describeThrown = (toolName: string, error: unknown): string => {
  if (error instanceof ToolInputError || error instanceof ToolExecutionError || error instanceof TransientToolError) return error.message;
  return `Internal error in ${toolName}: ${error instanceof Error ? error.message : String(error)}`;
};

const hasUnknownEffects = (tool: AnyTool): boolean => tool.sideEffect !== 'read_only';

const notAppliedOutput = (tool: AnyTool): string => `${tool.name} was cancelled before it changed anything; nothing changed.`;

const interruptedOutput = (tool: AnyTool): string =>
  `An earlier attempt of ${tool.name} was interrupted before it reported a result. Its effect is unknown; inspect the current state before retrying.`;

const idempotencyKeyFor = (runId: string, step: number, callId: string): string => sha256Hex(canonicalJson([runId, step, callId]));

const createLimiter = (limit: number): { acquire(): Promise<() => void> } => {
  let active = 0;
  const waiters: Array<() => void> = [];
  const release = (): void => {
    const next = waiters.shift();
    if (next === undefined) active -= 1;
    else next();
  };
  return {
    acquire: async () => {
      if (active >= limit) await new Promise<void>((resolve) => waiters.push(resolve));
      else active += 1;
      return release;
    },
  };
};

const pause = (timers: ToolTimers, ms: number, signal: AbortSignal): Promise<void> =>
  new Promise<void>((resolve) => {
    if (ms <= 0 || signal.aborted) {
      resolve();
      return;
    }
    const finish = (): void => {
      timers.clearTimeout(handle);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const handle = timers.setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });

const settleWithin = async (timers: ToolTimers, pending: Promise<unknown>, ms: number): Promise<void> => {
  const timer = cancellableTimer(timers, ms);
  try {
    await Promise.race([pending, timer.done]);
  } finally {
    timer.cancel();
  }
};

type StoredGroup = Pick<ToolIdempotencyRecord, 'pgid' | 'groupName'>;

const NO_SANDBOX_REASON = 'no sandbox is available: file deny rules are checked on the command text only, so command execution requires approval';

export const createToolExecutor = (options: ToolExecutorOptions): InspectableToolExecutor => {
  const { idempotency, blobs, clock } = options;
  const timers: ToolTimers = options.shellHost.child;
  const ttlMs = options.idempotencyTtlMs ?? IDEMPOTENCY_TTL_MS;
  const retry = options.readOnlyRetry ?? DEFAULT_READ_ONLY_RETRY;
  const maxParallel = options.maxParallel ?? Math.max(1, options.hostParallelism);
  const reconcileCapMs = options.reconcileCapMs ?? DEFAULT_RECONCILE_CAP_MS;
  const reconcileGraceMs = options.reconcileGraceMs ?? DEFAULT_RECONCILE_GRACE_MS;
  const reapTiming = options.reap.timing ?? systemWaitTiming;
  const callLocks = createCallLocks({
    dir: options.callLockDir,
    mechanism: options.kernelLock,
    timing: reapTiming,
    waitMs: heldCallWaitMs(options.heartbeatMs),
  });
  const releaseCallLock = (lock: CallLock): void => {
    try {
      lock.release();
    } catch (error) {
      options.onWarning(`a call lock could not be removed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const activeKeys = new Map<string, number>();
  const reapGroup = groupPortOf(options.reap?.groupPort, options.reap?.kill);
  const owners = options.owners ?? createMarkerOwners();
  const guard = createMarkerGuard({
    markerDir: options.processMarkerDir,
    owners,
    ledgerRow: (name) => ({ settled: idempotency.get(name)?.s === 'COMPLETED' }),
    onWarning: options.onWarning,
    killGraceMs: options.reap.killGraceMs ?? ABANDON_KILL_GRACE_MS,
    timing: reapTiming,
    ...(options.reap.kill === undefined ? {} : { kill: options.reap.kill }),
    groupPort: reapGroup,
    inspector: options.reap.inspector,
    ...(options.reap.uninspectable === undefined ? {} : { uninspectable: options.reap.uninspectable }),
  });

  const isRefused = (batch: BatchCore, tool: AnyTool): boolean => batch.toolUnavailable?.(toolRefusalKey(tool)) === true;

  const announceValidatorFailure = (batch: BatchCore, tool: AnyTool, detail: string): void => {
    const toolKey = toolRefusalKey(tool);
    if (batch.toolUnavailable?.(toolKey) === true) return;
    const origin = tool.server === undefined ? '' : ` of MCP server ${JSON.stringify(cleanFailureMessage(tool.server))}`;
    const message = `Tool ${cleanFailureMessage(tool.name)}${origin} is unavailable for the rest of this run: its schema validator failed: ${detail}`;
    options.onWarning(message);
    batch.onWarning?.(message, toolKey);
  };

  const validateFor = async (batch: BatchCore, tool: AnyTool, raw: unknown): Promise<ValidationResult> =>
    isRefused(batch, tool) ? unavailable(tool, undefined) : validateToolInput(tool, raw, { signal: batch.signal });

  const rejectionOf = (batch: BatchCore, tool: AnyTool, validation: Extract<ValidationResult, { ok: false }>): string => {
    if (validation.reason === 'validator-failed' && validation.detail !== undefined) announceValidatorFailure(batch, tool, validation.detail);
    return validation.message;
  };

  const scopedBlobs = (runId: string): BlobPort => ({
    put: (data, putOptions) => blobs.put(data, { ...putOptions, runId }),
    read: ((handle: string, range: never) => blobs.read(handle, range, { runId })) as BlobPort['read'],
  });

  const storedHandle = async (text: string, runId: string): Promise<string> => {
    const stored = await scopedBlobs(runId).put(text, { mediaType: OUTPUT_MEDIA_TYPE });
    if (!HANDLE_PATTERN.test(stored.handle)) {
      throw new TypeError(`blob handle must be ${HANDLE_LENGTH} lowercase hex characters, got ${JSON.stringify(stored.handle)}`);
    }
    return stored.handle;
  };

  const fitOfCall = (fit: OutputFit, call: ToolCall): CallOutputFit => {
    const identity = { callId: call.callId, tool: call.name };
    return { fits: (text) => fit.fits(text, identity), fit: (text, handle) => fit.fit(text, handle, identity) };
  };

  type FittedOutput = { output: string } | { output: string; truncated: boolean; handle: string };

  const formattedResult = async (result: ToolResult, tool: AnyTool, fit: CallOutputFit, runId: string, formatOutput: BatchOutputFormatter | undefined) => {
    if (formatOutput === undefined || tool.pagesOutput === true) return undefined;
    let formatted: ReturnType<BatchOutputFormatter>;
    try {
      formatted = formatOutput({ output: result.output, status: result.status, tool: { name: tool.name, kind: tool.kind } });
    } catch (error) {
      options.onWarning(`the output formatter failed for ${tool.name}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
    if (formatted === undefined) return undefined;
    const handle = await storedHandle(result.output, runId);
    const text = `${formatted.header(handle)}\n${formatted.output}`;
    const fitsInline = await fit.fits(text);
    return {
      output: fitsInline ? text : await fit.fit(text, handle),
      truncated: !fitsInline,
      handle,
      formatted: { formatter: formatted.formatter, version: formatted.version },
    };
  };

  const fittedOutput = async (result: ToolResult, fit: CallOutputFit, runId: string): Promise<FittedOutput> => {
    if (await fit.fits(result.output)) return { output: result.output };
    const handle = await storedHandle(result.output, runId);
    return { output: await fit.fit(result.output, handle), truncated: true, handle };
  };

  const finalizeResult = async (
    result: ToolResult,
    tool: AnyTool,
    fit: CallOutputFit,
    runId: string,
    formatOutput?: BatchOutputFormatter,
  ): Promise<ResultOutcome['result']> => {
    const formatted = await formattedResult(result, tool, fit, runId, formatOutput);
    const truncated: FittedOutput = formatted ?? (await fittedOutput(result, fit, runId));
    return {
      status: result.status,
      output: withNotes(truncated.output, result.notes),
      ...(result.content === undefined ? {} : { content: result.content }),
      ...(result.images === undefined ? {} : { images: result.images }),
      ...(result.imagesEphemeral === undefined ? {} : { imagesEphemeral: result.imagesEphemeral }),
      ...(result.plan === undefined ? {} : { plan: result.plan }),
      ...(result.skill === undefined ? {} : { skill: result.skill }),
      ...(result.toolsLoaded === undefined ? {} : { toolsLoaded: result.toolsLoaded }),
      ...(result.files === undefined ? {} : { files: result.files }),
      ...(result.mutated === undefined ? {} : { mutated: result.mutated }),
      ...(result.workspaceUnchanged === undefined ? {} : { workspaceUnchanged: result.workspaceUnchanged }),
      ...(result.command === undefined ? {} : { command: result.command }),
      ...(result.windowShared === undefined ? {} : { windowShared: result.windowShared }),
      ...(result.filesComplete === undefined ? {} : { filesComplete: result.filesComplete }),
      ...(result.observedTrees === undefined ? {} : { observedTrees: result.observedTrees }),
      ...(result.outputIncomplete === undefined ? {} : { outputIncomplete: result.outputIncomplete }),
      ...(result.memories === undefined ? {} : { memories: result.memories }),
      ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
      ...(result.backend === undefined ? {} : { backend: result.backend }),
      ...diffFieldsOf(result),
      ...(result.effect === undefined ? {} : { effect: result.effect }),
      ...('truncated' in truncated ? { truncated: truncated.truncated, handle: truncated.handle } : {}),
      ...(formatted === undefined ? {} : { formatted: formatted.formatted }),
    };
  };

  const reasonOr = (reason: string | undefined, fallback: string): string => (reason === undefined || reason === '' ? fallback : reason);

  const hookVerdicts = new Map<string, { verdict: PreToolHookVerdict | undefined; expiresAt: number }>();

  const rememberVerdict = (key: string, verdict: PreToolHookVerdict | undefined): void => {
    const now = clock.now();
    for (const [stored, entry] of hookVerdicts) if (entry.expiresAt <= now) hookVerdicts.delete(stored);
    hookVerdicts.set(key, { verdict, expiresAt: now + ttlMs });
  };

  const haltedBatches = new WeakMap<object, string>();

  const haltBatch = (batch: BatchCore, reason: string | undefined, source: 'PreToolUse' | 'PostToolUse'): string => {
    const text = reasonOr(reason, `a ${source} hook stopped the run`);
    if (!haltedBatches.has(batch)) {
      haltedBatches.set(batch, text);
      batch.onHalt?.(text, source);
    }
    return text;
  };

  const globBudget = globBudgetMs({ leaseMs: options.leaseMs, heartbeatMs: options.heartbeatMs });

  const probeContextOf = (batch: ExecutionBatchInput, key: string, place: ToolPlace): ProbeContext => ({
    idemKey: key,
    clock,
    deadlineAt: batch.deadlineAt,
    signal: batch.signal,
    roots: rootsOf(batch),
    random: options.random,
    files: options.files,
    sandbox: place.sandbox,
    shell: place.shell,
    sandboxPolicy: batch.sandboxPolicy,
    sandboxNetwork: sandboxNetworkSettingOf(batch),
    ...(batch.tmpDir === undefined ? {} : { tmpDir: batch.tmpDir }),
  });

  const evaluatePolicy = async (
    call: Pick<ToolCall, 'callId'>,
    tool: PolicyTool,
    subject: PermissionSubject,
    access: BatchAccess,
    batch: PolicyFacts,
  ): Promise<{ outcome: ResultOutcome } | { decision: Decision }> => {
    const cwd = decisionFolderOf(subject, batch.session.cwd);
    const paths = hostPaths(batch.signal);
    const shown = (absolute: string): Promise<string> => displayToolPath(batch.session.workingDirectory, absolute, paths);
    const blockedPath = await readDeniedPath(subject, access, cwd);
    if (blockedPath !== undefined) return { outcome: deniedOutcome(call.callId, { source: 'sandbox', reason: `${await shown(blockedPath)} is blocked by the sandbox policy` }) };
    const writeBlockedPath = await access.writeDeniedPath(subject, cwd);
    if (writeBlockedPath !== undefined) {
      return { outcome: deniedOutcome(call.callId, { source: 'sandbox', reason: `${await shown(writeBlockedPath)} is write-protected by the sandbox policy` }) };
    }
    const blockedByRule = await ruleBlock(subject, access, cwd);
    if (blockedByRule !== undefined) {
      return {
        outcome: deniedOutcome(call.callId, { source: 'rule', reason: `${await shown(blockedByRule.target)} is blocked by ${describeProvenance(blockedByRule.provenance)}` }),
      };
    }
    const globs = await prepareGlobs({
      expand: options.fs.expandGlob,
      platform: options.fs.platform,
      subject,
      cwd,
      home: batch.home,
      deadline: createGlobDeadline(globBudget),
      signal: batch.signal,
    });
    if (batch.signal.aborted) return { outcome: failedOutcome(call.callId, `${tool.name} was cancelled`) };
    const decision = await decide({
      tool,
      subject,
      mode: batch.mode,
      rules: batch.rules,
      roots: [...rootsOf(batch)],
      ...(batch.readRoots === undefined ? {} : { readRoots: batch.readRoots }),
      home: batch.home,
      cwd,
      fileRules: batch.sandboxPolicy.fileRules,
      protectedSet: batch.sandboxPolicy.protectedSet,
      fs: settleGlobs(options.fs, globs, batch.signal),
      searchPath: batch.env['PATH'],
      isWritable: access.isWritable,
      secretLocations: standardSecretLocations(options.layout),
      ...(batch.sandboxNetwork === undefined ? {} : { sandboxNetwork: batch.sandboxNetwork }),
      ...(batch.mandate === undefined ? {} : { mandate: true as const, supersededForms: batch.mandate.supersededForms, coveredPrograms: batch.mandate.coveredPrograms }),
    });
    if (decision.kind === 'deny') return { outcome: deniedOutcome(call.callId, { source: decision.denial, reason: decision.reason }) };
    return { decision };
  };

  const preconditionContextOf = (batch: BatchCore): PreconditionContext => ({ ...subjectContextOf(batch), files: options.files, session: batch.session, signal: batch.signal });

  const permissionGate = async (
    call: ToolCall,
    tool: AnyTool,
    target: GateTarget,
    access: BatchAccess,
    batch: ExecutionBatchInput,
    stage: GateStage = 'enforce',
  ): Promise<CallOutcome | undefined> => {
    const policyTool = tool;
    const first = await evaluatePolicy(call, tool, target.subject, access, batch);
    if ('outcome' in first) return first.outcome;
    let decision = first.decision;
    const hooks = batch.hooks !== undefined && batch.hooks.matchesPreToolUse(policyNameOf(tool)) ? batch.hooks : undefined;
    if (stage === 'preview' && (hooks !== undefined || batch.mode === 'auto')) return undefined;

    const key = idempotencyKeyFor(batch.runId, batch.step, call.callId);
    let verdict: PreToolHookVerdict | undefined;
    if (hooks !== undefined) {
      const remembered = call.approval === undefined ? undefined : hookVerdicts.get(key);
      verdict = remembered !== undefined ? remembered.verdict : await hooks.preToolUse({ callId: call.callId, toolName: policyNameOf(tool), input: target.input });
      hookVerdicts.delete(key);
      if (verdict?.halt !== undefined) {
        const reason = haltBatch(batch, verdict.halt.reason, 'PreToolUse');
        return failedOutcome(call.callId, `${tool.name} was not run: a PreToolUse hook stopped the run: ${reason}`);
      }
      if (verdict?.updatedInput !== undefined) {
        const validation = await validateFor(batch, tool, verdict.updatedInput);
        if (!validation.ok) return failedOutcome(call.callId, `A PreToolUse hook returned an input that ${tool.name} rejects: ${rejectionOf(batch, tool, validation)}`);
        let subject: PermissionSubject;
        let facts: GateFacts | undefined;
        try {
          ({ subject, facts } = await subjectOfTool(tool, validation.value, batch, () => probeContextOf(batch, key, target.place)));
        } catch (error) {
          return failedOutcome(call.callId, describeThrown(tool.name, error));
        }
        const second = await evaluatePolicy(call, tool, subject, access, batch);
        if ('outcome' in second) return second.outcome;
        decision = second.decision;
        target.input = validation.value;
        target.subject = subject;
        if (facts === undefined) delete target.facts;
        else target.facts = facts;
        target.hookInput = validation.value;
      }
      if (verdict?.decision === 'deny') {
        return deniedOutcome(call.callId, { source: 'hook', reason: reasonOr(verdict.reason, `a PreToolUse hook denied ${tool.name}`) });
      }
      if (verdict?.decision === 'ask' && decision.kind === 'allow') {
        decision = { kind: 'ask', source: 'hook', reason: reasonOr(verdict.reason, 'a PreToolUse hook requires approval') };
      }
      if (verdict?.decision === 'allow' && decision.kind === 'ask' && decision.source === 'mode' && decision.humanOnly !== true) {
        decision = { kind: 'allow', source: 'hook', reason: reasonOr(verdict.reason, 'allowed by a PreToolUse hook'), basis: 'hook' };
      }
    }
    const { subject, input, place } = target;
    const cwd = decisionFolderOf(subject, batch.session.cwd);
    const decidedPaths = await decidedReadPathsOf(subject, subjectContextOf(batch));
    if (decidedPaths === undefined) delete target.decidedPaths;
    else target.decidedPaths = decidedPaths;
    const requested = requestedNetworkOf(subject);
    const admission = callNetworkOf({ requested, granted: requested, sandbox: place.sandbox.kind, unkeptHosts: 'refuse' });
    if (admission.kind === 'refused') return deniedOutcome(call.callId, { source: 'sandbox', reason: admission.reason });
    if (subject.kind === 'repo') {
      const reached = networkScopeOfDestinations(subject.destinations, tool.name);
      const setting = sandboxNetworkSettingOf(batch);
      const operationNetwork = callNetworkOf({ requested: reached, granted: reached, sandbox: place.sandbox.kind, unkeptHosts: setting });
      if (operationNetwork.kind === 'refused') return deniedOutcome(call.callId, { source: 'sandbox', reason: operationNetwork.reason });
      if (operationNetwork.unlimited === true) {
        const unlimited = `${tool.name} runs with unrestricted network access: the sandbox in use (${place.sandbox.kind}) cannot hold it to ${describeNetworkScope(reached)}`;
        if (decision.kind === 'ask') decision = { ...decision, reason: `${decision.reason}; ${unlimited}` };
        else if (decision.kind === 'allow' && setting === 'ask' && batch.mode !== 'bypassPermissions') decision = { kind: 'ask', source: 'mode', reason: unlimited };
      }
    }
    const unsandboxedExec = tool.sideEffect === 'exec' && place.sandbox.kind === 'none';
    if (unsandboxedExec) {
      decision =
        decision.kind === 'ask'
          ? { ...decision, humanOnly: true, reason: `${decision.reason}; ${NO_SANDBOX_REASON}` }
          : { kind: 'ask', source: 'mode', humanOnly: true, reason: NO_SANDBOX_REASON };
    }
    const { approval } = call;
    if (batch.runtimeGuard !== undefined) {
      const guard = await batch.runtimeGuard({ callId: call.callId, tool, subject, input, cwd, decision });
      if (guard.kind === 'allow' && guard.overrideModeAsk === true && decision.kind === 'ask' && decision.source === 'mode' && decision.humanOnly !== true) {
        decision = { kind: 'allow', source: 'rule', reason: 'approved for this session', basis: 'person' };
      }
      if (guard.kind === 'deny') {
        if (guard.notice !== undefined) {
          batch.onNotice?.({ level: guard.notice.level ?? 'warning', code: guard.notice.code, message: guard.notice.message });
        }
        return deniedOutcome(call.callId, { source: guard.source, reason: guard.reason });
      }
      if (guard.kind === 'ask') {
        if (guard.notice !== undefined && approval === undefined) {
          batch.onNotice?.({ level: guard.notice.level ?? 'warning', code: guard.notice.code, message: guard.notice.message });
        }
        decision = { kind: 'ask', source: 'rule', humanOnly: true, reason: guard.reason };
      }
    }
    if (decision.kind === 'ask') {
      const preconditionContext = preconditionContextOf(batch);
      let described: ApprovalDescription;
      try {
        described = await approvalDescriptionOf(tool, input, displayContextOf(batch), preconditionContext, target.facts);
      } catch (error) {
        return failedOutcome(call.callId, describeThrown(tool.name, error));
      }
      let subjectDigest: string;
      try {
        const asked = askedBy(options.fs, batch.signal);
        subjectDigest = await subjectDigestOf(subject, described, cwd, asked.canonicalise, (absolute) => displayToolPath(batch.session.workingDirectory, absolute, hostPaths(batch.signal)));
      } catch (error) {
        return failedOutcome(call.callId, `Permission check failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (approval?.subjectDigest !== subjectDigest) {
        if (batch.mode === 'auto' && decision.source === 'mode' && decision.humanOnly !== true) {
          if (batch.classifier === undefined) throw new Error('auto mode needs a classifier');
          const classified = await batch.classifier.classify({
            callId: call.callId,
            toolName: tool.name,
            title: described.shown.title,
            input,
            reason: decision.reason,
            subjectDigest,
          });
          if (classified === 'allow') {
            target.basis = 'classifier';
            return undefined;
          }
        }
        if (hooks !== undefined) rememberVerdict(key, verdict);
        const suggestedRule =
          unsandboxedExec || decision.humanOnly === true || decision.source === 'protected' || decision.source === 'hook' || decision.rule?.layer === 'governance'
            ? undefined
            : decision.network === true
              ? suggestNetworkRule(subject)
              : await suggestAllowRule(policyTool, subject, cwd, askedBy(options.fs, batch.signal).canonicalise);
        const locations = tool.locations?.(input, displayContextOf(batch));
        return {
          callId: call.callId,
          kind: 'needs_approval',
          decision,
          subjectDigest,
          ...(suggestedRule === undefined ? {} : { suggestedRule }),
          title: described.shown.title,
          shown: described.shown,
          toolKind: tool.kind,
          ...(locations === undefined ? {} : { locations }),
          footprint: footprintOf(subject, cwd),
        };
      }
      target.basis = 'person';
      return undefined;
    }
    target.basis = allowBasisOf(decision);
    return undefined;
  };

  const hookedInputOf = async (batch: BatchCore, tool: AnyTool, lookup: ToolIdempotencyLookup | undefined): Promise<{ input: unknown } | { failure: string } | undefined> => {
    const record = lookup?.s === 'PENDING' || lookup?.s === 'UNKNOWN' ? lookup.rec.meta['hookInput'] : undefined;
    if (record === undefined) return undefined;
    const validation = await validateFor(batch, tool, record);
    return validation.ok ? { input: validation.value } : { failure: rejectionOf(batch, tool, validation) };
  };

  const admit = (call: ToolCall, batch: BatchInput, access: BatchAccess | undefined, stage: GateStage = 'enforce', held: readonly HeldFootprint[] = []): Promise<Admission> =>
    unlessCancelled(batch.signal, () => admitCall(call, batch, access, stage, held), { kind: 'outcome', outcome: failedOutcome(call.callId, `${call.name} was cancelled`) });

  const admitCall = async (call: ToolCall, batch: BatchInput, access: BatchAccess | undefined, stage: GateStage, held: readonly HeldFootprint[]): Promise<Admission> => {
    const outcome = (value: CallOutcome): Admission => ({ kind: 'outcome', outcome: value });
    if (batch.signal.aborted) return outcome(failedOutcome(call.callId, `${call.name} was cancelled`));
    if (haltedBatches.has(batch)) return outcome(failedOutcome(call.callId, `${call.name} was not run: a hook stopped the run`));
    const { offered } = batch;
    if (offered !== undefined && !offered.tools.includes(call.name)) {
      const refused = failedOutcome(
        call.callId,
        offered.catalog.includes(call.name)
          ? `Tool "${call.name}" is not loaded: load it with LoadTools first`
          : `Tool "${call.name}" was not offered in the request that produced this call, so it cannot run. Available tools: ${offered.tools.join(', ')}`,
      );
      if (stage === 'enforce' && batch.toolSet.get(call.name) === undefined) await reportToolFailure(batch, call, call.name, call.arguments, refused);
      return outcome(refused);
    }
    const tool = batch.toolSet.get(call.name);
    if (tool === undefined) {
      const available = (offered === undefined ? batch.toolSet.tools.map((candidate) => candidate.name) : offered.tools).join(', ');
      const unknown = failedOutcome(call.callId, `Unknown tool "${call.name}". Available tools: ${available}`);
      if (stage === 'enforce') await reportToolFailure(batch, call, call.name, call.arguments, unknown);
      return outcome(unknown);
    }
    const validation = await validateFor(batch, tool, call.arguments);
    if (!validation.ok) return outcome(failedOutcome(call.callId, rejectionOf(batch, tool, validation)));
    let input = validation.value;
    const cwd = batch.session.cwd;

    const key = idempotencyKeyFor(batch.runId, batch.step, call.callId);
    if (batch.recoverOnly === true) {
      const existing = idempotency.get(key);
      if (existing?.s === 'COMPLETED') return outcome(storedOutcome(existing.result));
      if (existing === undefined) return outcome(failedOutcome(call.callId, `${tool.name} was cancelled`));
      if (existing.s === 'UNKNOWN') {
        return outcome({ ...failedOutcome(call.callId, interruptedOutput(tool)), idemKey: key, reconciled: 'unknown', ...recordedFactsOf(existing.rec) });
      }
      const hooked = await hookedInputOf(batch, tool, existing);
      if (hooked !== undefined && 'failure' in hooked) return outcome(failedOutcome(call.callId, hooked.failure));
      return { kind: 'run', plan: { kind: 'recovery', call, tool, input: hooked === undefined ? input : hooked.input, key, batch } };
    }

    if (access === undefined) throw new Error('read access is required for a batch that can execute');
    const existing = idempotency.get(key);
    if (existing?.s === 'COMPLETED') return outcome(storedOutcome(existing.result));
    const recovered = existing?.s === 'PENDING' || existing?.s === 'UNKNOWN' ? existing.rec : undefined;
    const hooked = await hookedInputOf(batch, tool, existing);
    if (hooked !== undefined && 'failure' in hooked) return outcome(failedOutcome(call.callId, hooked.failure));
    if (hooked !== undefined) input = hooked.input;

    let place: ToolPlace;
    let subject: PermissionSubject;
    let facts: GateFacts | undefined;
    try {
      place = await placeOf(batch, tool);
    } catch (error) {
      return outcome((recovered === undefined ? notStartedOutcome : failedOutcome)(call.callId, describeThrown(tool.name, error)));
    }
    try {
      ({ subject, facts } = await subjectOfTool(tool, input, batch, () => probeContextOf(batch, key, place)));
    } catch (error) {
      return outcome(failedOutcome(call.callId, describeThrown(tool.name, error)));
    }
    const target: GateTarget = { input, place, subject, ...(facts === undefined ? {} : { facts }) };
    const footprint = footprintOf(subject, cwd);
    const blocker = blockerOf(footprint, held.filter((entry) => entry.callId !== call.callId));
    if (blocker !== undefined) {
      const reason = blockedByHeldText(blocker.callId, footprint);
      return outcome({ callId: call.callId, kind: 'result', result: { status: 'failed', output: reason, denial: { source: 'held', reason } } });
    }

    if (recovered === undefined) {
      const gated = await permissionGate(call, tool, target, access, batch, stage);
      if (gated !== undefined) return outcome(gated);
    }
    return {
      kind: 'run',
      plan: {
        kind: 'execution',
        call,
        tool,
        input: target.input,
        place: target.place,
        gate: { subject: target.subject, access, ...(target.facts === undefined ? {} : { facts: target.facts }), ...(target.decidedPaths === undefined ? {} : { decidedPaths: target.decidedPaths }) },
        key,
        batch,
        gateRan: recovered === undefined,
        ...(target.hookInput === undefined ? {} : { hookInput: target.hookInput }),
        ...(target.basis === undefined ? {} : { basis: target.basis }),
        ...(recovered === undefined ? {} : { recovered }),
      },
    };
  };

  type CallScope = {
    controller: AbortController;
    processMarker: string;
    reconcileCtx: ReconcileContext;
    abortReason(): AbortReason | undefined;
    abortWith(reason: AbortReason): void;
    armTimer(bounds: { totalMs: number; idleMs: number | undefined; detach: boolean }): void;
    expired: AbortSignal;
    stopForTimeout(reason?: string): void;
    relinquishMarker(): void;
    stop(): { bound: CallStop['bound']; ms: number };
    reportProgress(): void;
    disarmTimer(): void;
    closeContext(): void;
    openMarker(): Promise<{ handle: MarkerHandle; settle: MarkerSettle }>;
    spawnMarker(): Promise<SpawnMarker>;
    settleMarker(): Promise<void>;
    ledger: LeasedIdempotencyPort;
    holding(outcome: LeasedOutcome): boolean;
    deferred: CallOutcome;
    holdCall(): Promise<'held' | 'aborted'>;
    trackEffect(running: Promise<unknown>): void;
    checkpoint(state: Record<string, unknown> | undefined): void;
    complete(result: ResultOutcome['result'], reconciled?: ReconcileResult['outcome'], interrupted?: AbortReason): CallOutcome;
    noteAfterOutput(text: string): void;
    waiting(pending: ToolPending): CallOutcome;
    release(): void;
  };

  const openScope = (batch: BatchCore, call: ToolCall, tool: AnyTool, key: string, fit: OutputFit, deadlineAt: number, factsOf: () => SubjectFacts): CallScope => {
    const { callId } = call;
    const controller = new AbortController();
    let abortReason: AbortReason | undefined;
    let recordCompleted = false;
    let contextClosed = false;
    let markerSettle: MarkerSettle | undefined;
    let callMarker: { handle: MarkerHandle; settle: MarkerSettle } | undefined;
    let callMarkerSpawned = false;
    const spawnMarkers: Array<{ handle: MarkerHandle; settle: MarkerSettle }> = [];
    const groupRecords: Promise<void>[] = [];
    let markerOwned = false;
    let processAttached = false;
    let noteAfterOutput: string | undefined;
    const noteAfterOutputOf = (text: string): void => {
      noteAfterOutput = noteAfterOutput === undefined ? text : `${noteAfterOutput}\n${text}`;
    };
    let fixedTimer: unknown;
    let idleTimer: unknown;
    let bounds: { startedAt: number; totalMs: number; idleMs: number | undefined } | undefined;
    let fired: CallStop['bound'] = 'total';
    const expiry = new AbortController();
    let detachOnExpiry = false;
    let markerRelinquished = false;
    const expire = (bound: CallStop['bound']): void => {
      if (abortReason !== undefined) return;
      fired = bound;
      if (bound === 'total' && detachOnExpiry && !expiry.signal.aborted) {
        expiry.abort();
        timers.clearTimeout(idleTimer);
        const now = clock.now();
        fixedTimer = timers.setTimeout(() => expire('deadline'), Math.max(0, deadlineAt - now));
        return;
      }
      abortWith('timeout');
    };
    const armIdle = (): void => {
      if (bounds === undefined || abortReason !== undefined) return;
      timers.clearTimeout(idleTimer);
      const now = clock.now();
      const stop = callStopOf({ startedAt: bounds.startedAt, lastProgressAt: now, idleMs: bounds.idleMs, totalMs: bounds.totalMs, deadlineAt });
      if (stop.bound === 'idle') idleTimer = timers.setTimeout(() => expire('idle'), Math.max(0, stop.at - now));
    };
    let heldLock: CallLock | undefined;
    let effect: Promise<unknown> | undefined;
    const leaseLost = (): boolean => batch.leaseLost?.() === true;
    const ledger = idempotency.holding(batch.fence);
    const holding = (outcome: LeasedOutcome): boolean => {
      if (outcome.kind === 'ok') return true;
      batch.onLeaseLost?.();
      return false;
    };
    const abortWith = (reason: AbortReason): void => {
      if (abortReason !== undefined) return;
      abortReason = reason;
      controller.abort();
    };
    const openMarkerAt = async (file: string, name: string): Promise<{ handle: MarkerHandle; settle: MarkerSettle }> => {
      const { inspector } = options.reap;
      owners.register(name, { alive: () => markerOwned });
      const handle = await createMarker(file, { capability: inspector.capability ?? UNMEASURED_CAPABILITY });
      const settle = createMarkerSettle({
        marker: file,
        mode: handle.mode,
        inspector,
        onWarning: options.onWarning,
        ...(options.reap.killGraceMs === undefined ? {} : { killGraceMs: options.reap.killGraceMs }),
        ...(options.reap.kill === undefined ? {} : { kill: options.reap.kill }),
        groupPort: reapGroup,
        timing: reapTiming,
      });
      owners.remember(name, handle.mode);
      return { handle, settle };
    };
    const processMarker = path.join(options.processMarkerDir, key);
    let attachingMarker = processMarker;
    const onBatchAbort = (): void => abortWith('cancelled');
    batch.signal.addEventListener('abort', onBatchAbort, { once: true });
    activeKeys.set(key, (activeKeys.get(key) ?? 0) + 1);
    const trace = batch.traceparentFor?.(callId);
    const reconcileCtx: ReconcileContext = {
      ...subjectContextOf(batch, controller.signal),
      ...(batch.tmpDir === undefined ? {} : { tmpDir: batch.tmpDir }),
      sandboxNetwork: sandboxNetworkSettingOf(batch),
      runId: batch.runId,
      step: batch.step,
      callId,
      idemKey: key,
      outputFit: fitOfCall(fit, call),
      kernelLock: options.kernelLock,
      inspector: options.reap.inspector,
      ...(startsProcesses(tool) ? { processMarker } : {}),
      ...(trace === undefined ? {} : { traceparent: trace.traceparent }),
      ...(trace?.tracestate === undefined ? {} : { tracestate: trace.tracestate }),
      env: batch.env,
      signal: controller.signal,
      deadlineAt,
      blobs: scopedBlobs(batch.runId),
      clock,
      shellHost: options.shellHost,
      random: options.random,
      files: options.files,
      ...(options.jobs === undefined ? {} : { jobs: options.jobs }),
      session: batch.session,
      attachProcess: (processInfo) => {
        processAttached = true;
        const groupName = reapGroup.names?.nameOf(processInfo.pgid);
        if (!leaseLost() && !contextClosed) holding(ledger.attachProcess(key, groupName === undefined ? processInfo : { ...processInfo, groupName }));
        if (callMarker === undefined) return Promise.resolve();
        const recorded = recordMarkerGroup(attachingMarker, processInfo.pgid, { names: reapGroup.names });
        groupRecords.push(
          recorded.then(
            () => undefined,
            () => undefined,
          ),
        );
        return recorded;
      },
      update: (content) => {
        if (!contextClosed) batch.onUpdate?.(callId, content);
      },
    };
    const deferred: DeferredOutcome = { callId, kind: 'deferred' };
    return {
      controller,
      processMarker,
      reconcileCtx,
      abortReason: () => abortReason,
      abortWith,
      armTimer: ({ totalMs, idleMs, detach }) => {
        const now = clock.now();
        bounds = { startedAt: now, totalMs, idleMs };
        detachOnExpiry = detach;
        armIdle();
        const fixed = callStopOf({ startedAt: now, lastProgressAt: now, idleMs: undefined, totalMs, deadlineAt });
        const bound = detach && fixed.bound === 'total' && fixed.at >= deadlineAt ? 'deadline' : fixed.bound;
        fixedTimer = timers.setTimeout(() => expire(bound), Math.max(0, fixed.at - now));
      },
      expired: expiry.signal,
      stopForTimeout: (reason) => {
        if (reason !== undefined) noteAfterOutputOf(reason);
        fired = 'total';
        abortWith('timeout');
      },
      relinquishMarker: () => {
        markerRelinquished = true;
      },
      stop: () => {
        const startedAt = bounds?.startedAt ?? clock.now();
        const ms = fired === 'idle' ? (bounds?.idleMs ?? 0) : fired === 'total' ? (bounds?.totalMs ?? 0) : deadlineAt - startedAt;
        return { bound: fired, ms: Math.max(0, ms) };
      },
      reportProgress: armIdle,
      disarmTimer: () => {
        bounds = undefined;
        timers.clearTimeout(idleTimer);
        timers.clearTimeout(fixedTimer);
      },
      closeContext: () => {
        contextClosed = true;
      },
      openMarker: async () => {
        markerOwned = true;
        callMarker = await openMarkerAt(processMarker, key);
        markerSettle = callMarker.settle;
        return callMarker;
      },
      spawnMarker: async () => {
        if (callMarker !== undefined && !callMarkerSpawned) {
          callMarkerSpawned = true;
          attachingMarker = processMarker;
          return { file: processMarker, fd: callMarker.handle.fd, mode: callMarker.handle.mode, settle: callMarker.settle };
        }
        const name = `${key}-${spawnMarkers.length + 1}`;
        const file = path.join(options.processMarkerDir, name);
        const opened = await openMarkerAt(file, name);
        spawnMarkers.push(opened);
        attachingMarker = file;
        return { file, fd: opened.handle.fd, mode: opened.handle.mode, settle: opened.settle };
      },
      settleMarker: async () => {
        try {
          await Promise.all(groupRecords.splice(0));
          for (const { handle, settle } of spawnMarkers.splice(0)) {
            handle.close();
            await settle.state(controller.signal);
            await settle.remove();
          }
          if (markerSettle === undefined || !recordCompleted || markerRelinquished) return;
          if (!processAttached) {
            await markerSettle.discard();
            return;
          }
          await markerSettle.state(controller.signal);
          await markerSettle.remove();
        } finally {
          markerOwned = false;
        }
      },
      ledger,
      holding,
      deferred,
      holdCall: async () => {
        if (tool.sideEffect === 'read_only' || heldLock !== undefined) return 'held';
        const acquired = await callLocks.acquire(key, controller.signal);
        if (acquired === 'aborted') return 'aborted';
        heldLock = acquired;
        return 'held';
      },
      trackEffect: (running) => {
        effect = running;
      },
      checkpoint: (state) => {
        if (!leaseLost() && !contextClosed) holding(ledger.checkpoint(key, state));
      },
      noteAfterOutput: (text) => {
        noteAfterOutputOf(text);
      },
      complete: (completed, reconciled, interrupted) => {
        if (leaseLost()) return deferred;
        const result = noteAfterOutput === undefined ? completed : { ...completed, output: `${completed.output}\n${noteAfterOutput}` };
        const reconstructed = reconciled === 'already_applied' || reconciled === 'unknown' ? { ...result, ...factsOf() } : result;
        const outcome: ResultOutcome = {
          callId,
          kind: 'result',
          result: reconstructed,
          idemKey: key,
          ...(reconciled === undefined ? {} : { reconciled }),
          ...(interrupted === undefined ? {} : { interrupted }),
        };
        const markerState = markerSettle?.cached();
        const meta = markerSettle === undefined || markerState === undefined ? undefined : { markerState, markerMode: markerSettle.mode };
        if (!holding(ledger.complete(key, outcome, meta))) return deferred;
        recordCompleted = true;
        return outcome;
      },
      waiting: (pending) => {
        if (leaseLost()) return deferred;
        return { callId, kind: 'waiting', awaits: pending.awaits, ...(pending.wakeAt === undefined ? {} : { wakeAt: pending.wakeAt }) };
      },
      release: () => {
        timers.clearTimeout(idleTimer);
        timers.clearTimeout(fixedTimer);
        const lock = heldLock;
        heldLock = undefined;
        if (lock !== undefined) {
          if (effect === undefined) releaseCallLock(lock);
          else void effect.then(
            () => releaseCallLock(lock),
            () => releaseCallLock(lock),
          );
        }
        batch.signal.removeEventListener('abort', onBatchAbort);
        const remaining = (activeKeys.get(key) ?? 0) - 1;
        if (remaining > 0) activeKeys.set(key, remaining);
        else activeKeys.delete(key);
      },
    };
  };

  const reapEarlierMarker = async (marker: string, key: string, stored: StoredGroup, signal: AbortSignal): Promise<boolean> => {
    let reaped: ReapReport;
    try {
      if (stored.pgid !== undefined && stored.groupName !== undefined) reapGroup.names?.recall(stored.pgid, stored.groupName);
      reaped = await reapMarkedProcessesWithReport({
        marker,
        pgid: stored.pgid,
        killGraceMs: options.reap.killGraceMs ?? ABANDON_KILL_GRACE_MS,
        label: 'tool',
        onWarning: options.onWarning,
        timing: reapTiming,
        signal,
        groupPort: reapGroup,
        ...(options.reap.kill === undefined ? {} : { kill: options.reap.kill }),
        inspector: options.reap.inspector,
        ...(options.reap.uninspectable === undefined ? {} : { uninspectable: options.reap.uninspectable }),
      });
    } catch (error) {
      throw new EarlierAttemptNotStoppedError(
        `the earlier attempt of call ${key} could not be verified as stopped: ${error instanceof Error ? error.message : String(error)}`,
        'unverifiable',
        { cause: error },
      );
    }
    if (!reaped.removed) {
      if (reaped.uninspectable.length > 0 || signal.aborted) {
        throw new EarlierAttemptNotStoppedError(
          `a process holding the marker of the earlier attempt of call ${key} could not be inspected, so it could not be verified as stopped: ${reaped.uninspectable.map(({ pid, command }) => `${pid} (${command})`).join(', ')}`,
          'unverifiable',
        );
      }
      throw new EarlierAttemptNotStoppedError(`a process of the earlier attempt of call ${key} survived the attempt to stop it`, 'survived');
    }
    return reaped.stopped;
  };

  const reapEarlierAttempt = async (key: string, stored: StoredGroup, signal: AbortSignal): Promise<NonNullable<ReconcileContext['earlierAttempt']>> => {
    let stopped = await reapEarlierMarker(path.join(options.processMarkerDir, key), key, stored, signal);
    if (options.earlierMarkerDirs !== undefined) {
      for (const directory of await options.earlierMarkerDirs()) {
        if (directory === options.processMarkerDir) continue;
        stopped = (await reapEarlierMarker(path.join(directory, key), key, stored, signal)) || stopped;
      }
    }
    return { stopped };
  };

  type Resumed = { kind: 'reconciled'; result: ReconcileResult } | { kind: 'outcome'; outcome: CallOutcome };

  const reconcileAsHolder = async (scope: CallScope, callId: string, tool: AnyTool, input: unknown, record: ToolIdempotencyRecord): Promise<Resumed> => {
    if ((await scope.holdCall()) === 'aborted') return { kind: 'outcome', outcome: failedOutcome(callId, `${tool.name} was cancelled`) };
    if (!scope.holding(scope.ledger.authorise(record.key, 'reconcile'))) return { kind: 'outcome', outcome: scope.deferred };
    const earlierAttempt = await reapEarlierAttempt(record.key, record, scope.controller.signal);
    try {
      const ctx: ReconcileContext = { ...scope.reconcileCtx, earlierAttempt };
      return { kind: 'reconciled', result: await reconcileWithin(tool, input, record, ctx, () => scope.abortWith('timeout'), scope.closeContext) };
    } catch (error) {
      if (scope.controller.signal.aborted) return { kind: 'outcome', outcome: failedOutcome(callId, describeThrown(tool.name, error)) };
      throw new ReconcileUndecidedError(tool.name, record.key, error);
    }
  };

  const reconcileOnly = async (batch: RecoveryBatchInput, plan: RecoveryPlan): Promise<CallOutcome> => {
    const { call, tool, input, key } = plan;
    const { callId } = call;
    const fit = batch.reconcileFit;
    if (batch.signal.aborted) return failedOutcome(callId, `${tool.name} was cancelled`);
    const recordedFacts: { current: SubjectFacts } = { current: {} };
    const scope = openScope(batch, call, tool, key, fit, clock.now() + reconcileCapMs + reconcileGraceMs, () => recordedFacts.current);
    try {
      const current = idempotency.get(key);
      if (current?.s === 'COMPLETED') return storedOutcome(current.result);
      const record = current?.rec;
      if (record === undefined) return failedOutcome(callId, `${tool.name} was cancelled`);
      recordedFacts.current = recordedFactsOf(record);
      const resumed = await reconcileAsHolder(scope, callId, tool, input, record);
      if (resumed.kind === 'outcome') return resumed.outcome;
      const reconcileOutcome = resumed.result;
      if (reconcileOutcome.outcome === 'not_applied') {
        return scope.complete(await finalizeResult({ status: 'failed', output: notAppliedOutput(tool) }, tool, fitOfCall(fit, call), batch.runId), 'not_applied');
      }
      const status = reconcileOutcome.outcome === 'already_applied' ? 'completed' : 'failed';
      return scope.complete(await finalizeResult({ status, output: reconcileOutcome.output, ...(reconcileOutcome.effect === undefined ? {} : { effect: reconcileOutcome.effect }), ...diffFieldsOf(reconcileOutcome) }, tool, fitOfCall(fit, call), batch.runId), reconcileOutcome.outcome);
    } finally {
      scope.release();
    }
  };

  const reportToolFailure = async (batch: Pick<BatchCore, 'hooks'>, call: ToolCall, toolName: string, input: unknown, outcome: CallOutcome): Promise<void> => {
    if (batch.hooks === undefined || outcome.kind !== 'result' || outcome.result.status !== 'failed') return;
    await batch.hooks.postToolUseFailure({ callId: call.callId, toolName, input, error: outcome.result.output });
  };

  const applyPostToolHooks = async (batch: ExecutionBatchInput, call: ToolCall, tool: AnyTool, input: unknown, result: ToolResult): Promise<ToolResult> => {
    if (batch.hooks === undefined || result.status !== 'completed') return result;
    let hooked: PostToolHookResult | undefined;
    try {
      hooked = await batch.hooks.postToolUse({ callId: call.callId, toolName: policyNameOf(tool), input, output: result.output });
    } catch (error) {
      hooked = { feedback: `the PostToolUse hooks failed (${error instanceof Error ? error.message : String(error)}), so what they check was not checked` };
    }
    if (hooked === undefined) return result;
    if (hooked.halt !== undefined) haltBatch(batch, hooked.halt.reason, 'PostToolUse');
    return hooked.feedback === undefined ? result : { ...result, notes: [...(result.notes ?? []), `\n[PostToolUse hook]\n${hooked.feedback}`] };
  };

  const observations = new WeakMap<object, ObservationState>();

  const observationOf = (batch: BatchCore): ObservationState => {
    const known = observations.get(batch);
    if (known !== undefined) return known;
    const created: ObservationState = { ran: 0 };
    observations.set(batch, created);
    return created;
  };

  const observeWithin = async <T>(work: (signal: AbortSignal) => Promise<T>, boundMs: number, outer: AbortSignal): Promise<Observed<T>> => {
    const controller = new AbortController();
    let expired = false;
    const stopWithOuter = (): void => controller.abort(outer.reason);
    if (outer.aborted) stopWithOuter();
    else outer.addEventListener('abort', stopWithOuter, { once: true });
    const timer = timers.setTimeout(() => {
      expired = true;
      controller.abort();
    }, boundMs);
    const stopped = new Promise<Observed<T>>((resolve) => {
      const settle = (): void => resolve({ kind: 'not_observed', reason: expired ? `the observation took longer than ${boundMs} ms` : 'the call was cancelled' });
      if (controller.signal.aborted) settle();
      else controller.signal.addEventListener('abort', settle, { once: true });
    });
    const observed = work(controller.signal).then(
      (value): Observed<T> => ({ kind: 'observed', value }),
      (error: unknown): Observed<T> => {
        if (error instanceof WorkTreeObservationError) return { kind: 'not_observed', reason: error.message };
        throw error;
      },
    );
    try {
      return await Promise.race([observed, stopped]);
    } finally {
      timers.clearTimeout(timer);
      outer.removeEventListener('abort', stopWithOuter);
    }
  };

  const openWindow = async (batch: ExecutionBatchInput, state: ObservationState, boundMs: number): Promise<OpenWindow | undefined> => {
    const { workTreeObserver } = batch;
    if (workTreeObserver === undefined) return undefined;
    const sharedAtStart = batch.windowShared?.() === true;
    const reusable = state.closed !== undefined && state.closed.ran === state.ran;
    const known = reusable ? (state.closed as { mark: WorkTreeMark }).mark : undefined;
    delete state.closed;
    if (known !== undefined) return { kind: 'open', mark: known, sharedAtStart };
    const marked = await observeWithin((signal) => workTreeObserver.mark(signal), boundMs, batch.signal);
    if (marked.kind === 'not_observed') return marked;
    return marked.value === undefined ? undefined : { kind: 'open', mark: marked.value, sharedAtStart };
  };

  const closeWindow = async (batch: ExecutionBatchInput, state: ObservationState, window: OpenWindow | undefined, boundMs: number): Promise<WindowEffects> => {
    const { workTreeObserver } = batch;
    if (workTreeObserver === undefined || window === undefined) return {};
    if (window.kind === 'not_observed') return { note: notObservedNote(window.reason) };
    const closed = await observeWithin((signal) => workTreeObserver.changedSince(window.mark, signal), boundMs, batch.signal);
    const sharedAtEnd = batch.windowShared?.() === true;
    if (closed.kind === 'not_observed') return { note: notObservedNote(closed.reason) };
    state.closed = { mark: closed.value.mark, ran: state.ran };
    return {
      files: await observedToolFiles(options.files, closed.value.files, batch.signal),
      observedTrees: { from: window.mark.tree, to: closed.value.mark.tree },
      ...(window.sharedAtStart || sharedAtEnd ? { windowShared: true as const } : {}),
      filesComplete: closed.value.complete && !window.sharedAtStart && !sharedAtEnd,
      ...(closed.value.oversized.length === 0 ? {} : { note: oversizedNote(closed.value.oversized) }),
    };
  };

  const performExecution = async (batch: ExecutionBatchInput, plan: ExecutionPlan): Promise<CallOutcome> => {
    const { call, tool, gate, key, recovered, gateRan } = plan;
    const target: GateTarget = {
      input: plan.input,
      place: plan.place,
      subject: gate.subject,
      ...(gate.facts === undefined ? {} : { facts: gate.facts }),
      ...(gate.decidedPaths === undefined ? {} : { decidedPaths: gate.decidedPaths }),
      ...(plan.hookInput === undefined ? {} : { hookInput: plan.hookInput }),
      ...(plan.basis === undefined ? {} : { basis: plan.basis }),
    };
    const { callId } = call;
    const fit = batch.reconcileFit;
    if (batch.signal.aborted) return failedOutcome(callId, `${tool.name} was cancelled`);
    if (batch.deadlineAt - clock.now() <= 0) return failedOutcome(callId, `Run deadline exceeded before ${tool.name} could start`);

    const facts = subjectFactsOf(gate.subject);
    const performedFacts: { current: SubjectFacts } = { current: facts };
    const outboundNetwork = await options.outboundNetwork(batch.signal);
    const scope = openScope(batch, call, tool, key, fit, batch.deadlineAt, () => performedFacts.current);
    const toolContext: ToolContext = {
      ...scope.reconcileCtx,
      sandbox: plan.place.sandbox,
      shell: plan.place.shell,
      sandboxPolicy: batch.sandboxPolicy,
      writerLaunch: options.writerLaunch,
      outboundNetwork,
      ripgrep: batch.ripgrep,
      limits: batch.limits,
      expired: scope.expired,
      stopForTimeout: scope.stopForTimeout,
      checkpoint: scope.checkpoint,
      reportProgress: scope.reportProgress,
    };
    const contextForBasis = (): ToolContext => {
      const readOnly = requireBasis(target) === 'read_only';
      const requested = requestedNetworkOf(target.subject);
      const network = callNetworkOf({ requested, granted: readOnly ? NO_NETWORK : requested, sandbox: target.place.sandbox.kind, unkeptHosts: 'refuse' });
      if (network.kind === 'refused') throw new Error(`a call reached execution with a network its sandbox refuses: ${network.reason}`);
      return contextWithNetwork(readOnly ? readOnlyContextOf(toolContext) : toolContext, network);
    };

    try {
      let prepared: Record<string, unknown> | undefined;
      let record: ToolIdempotencyRecord | undefined;
      let gateAdmitted = gateRan;
      if (recovered !== undefined) {
        const current = idempotency.get(key);
        if (current?.s === 'COMPLETED') return storedOutcome(current.result);
        record = current?.rec;
        if (record === undefined) {
          const gated = await permissionGate(call, tool, target, gate.access, batch);
          if (gated !== undefined) return gated;
          gateAdmitted = true;
        } else {
          const stored = record.meta['prepared'];
          prepared = isRecord(stored) ? stored : undefined;
        }
      }
      if (record === undefined) {
        await batch.outputFit.ready?.();
        if (tool.precondition !== undefined) {
          try {
            await tool.precondition(target.input, preconditionContextOf(batch));
          } catch (error) {
            return failedOutcome(callId, describeThrown(tool.name, error));
          }
        }
        if (tool.prepare !== undefined) {
          try {
            prepared = await tool.prepare(target.input, contextForBasis(), target.facts);
          } catch (error) {
            return failedOutcome(callId, describeThrown(tool.name, error));
          }
        }
        if (scope.abortReason() !== undefined) return failedOutcome(callId, `${tool.name} was cancelled`);
        const begun = scope.ledger.begin(key, {
          expiresAt: clock.now() + ttlMs,
          meta: {
            tool: tool.name,
            runId: batch.runId,
            ...(prepared === undefined ? {} : { prepared }),
            ...(facts.command === undefined && facts.files === undefined ? {} : { facts }),
            ...(target.hookInput === undefined ? {} : { hookInput: target.hookInput }),
          },
        });
        if (begun.s === 'LEASE_LOST') {
          scope.holding({ kind: 'lease_lost' });
          return scope.deferred;
        }
        if (begun.s === 'COMPLETED') return storedOutcome(begun.result);
        if (begun.s !== 'NEW') record = begun.rec;
      }

      const execute = async (reconciled?: ReconcileResult['outcome'], resume?: ToolResume): Promise<CallOutcome> => {
        await batch.outputFit.ready?.();
        if ((await scope.holdCall()) === 'aborted') return failedOutcome(callId, `${tool.name} was cancelled`);
        if (!scope.holding(scope.ledger.authorise(key))) return scope.deferred;
        if (tool.sideEffect !== 'read_only' || startsProcesses(tool)) {
          const verdict = await guard.check(scope.controller.signal, key);
          if (scope.abortReason() !== undefined) return failedOutcome(callId, `${tool.name} was cancelled`);
          if (verdict.kind === 'refuse') return scope.complete({ status: 'failed', output: verdict.text });
          if (verdict.kind === 'note') scope.noteAfterOutput(verdict.text);
        }
        const marker = startsProcesses(tool) ? await scope.openMarker() : undefined;
        try {
          return await executeWithMarker(marker, reconciled, resume);
        } finally {
          marker?.handle.close();
          await scope.settleMarker();
        }
      };

      const executeWithMarker = async (marker: { handle: MarkerHandle; settle: MarkerSettle } | undefined, reconciled: ReconcileResult['outcome'] | undefined, resume: ToolResume | undefined): Promise<CallOutcome> => {
        const executionCtx: ToolContext = {
          ...contextForBasis(),
          ...(target.decidedPaths === undefined ? {} : { decidedPaths: target.decidedPaths }),
          decidedCwd: decisionFolderOf(target.subject, batch.session.cwd),
          outputFit: fitOfCall(batch.outputFit, call),
          ...(batch.imageInput === undefined ? {} : { imageInput: batch.imageInput }),
          ...(batch.lsp === undefined ? {} : { lsp: batch.lsp }),
          ...(batch.planMode === undefined ? {} : { planMode: batch.planMode }),
          ...(batch.computerUse === undefined ? {} : { computerUse: batch.computerUse }),
          ...(batch.outlineFile === undefined ? {} : { outlineFile: batch.outlineFile }),
          ...(batch.postWriteBlastRadius === undefined ? {} : { postWriteBlastRadius: batch.postWriteBlastRadius }),
          ...(batch.interactive === undefined ? {} : { interactive: batch.interactive }),
          ...(resume === undefined ? {} : { resume }),
          ...(marker === undefined ? {} : { markerFd: marker.handle.fd, markerSettle: marker.settle, spawnMarker: scope.spawnMarker }),
        };
        const requestedMs = typeof tool.timeoutMs === 'function' ? tool.timeoutMs(target.input, batch.limits) : tool.timeoutMs;

        const runTool = async (): Promise<ToolResult | ToolPending | ToolInputRequired> => {
          for (let attempt = 0; ; attempt += 1) {
            try {
              return await tool.execute(target.input, executionCtx, prepared);
            } catch (error) {
              if (error instanceof ToolInputRequired) return error;
              if (error instanceof RetiringYield) throw error;
              const retryable =
                error instanceof TransientToolError &&
                tool.sideEffect === 'read_only' &&
                attempt + 1 < retry.attempts &&
                !scope.controller.signal.aborted &&
                batch.deadlineAt - clock.now() > 0;
              if (!retryable) return { status: 'failed', output: describeThrown(tool.name, error), ...(error instanceof ToolExecutionError && error.workspaceUnchanged ? { workspaceUnchanged: true as const } : {}) };
              await pause(timers, computeBackoff({ attempt, baseMs: retry.baseMs, maxMs: retry.maxMs, random: options.random }), scope.controller.signal);
              if (scope.controller.signal.aborted) return { status: 'failed', output: describeThrown(tool.name, error) };
            }
          }
        };

        const aborted = new Promise<void>((resolve) => {
          if (scope.controller.signal.aborted) resolve();
          else scope.controller.signal.addEventListener('abort', () => resolve(), { once: true });
        });
        const observation = observesCall(batch, tool) ? observationOf(batch) : undefined;
        const window = observation === undefined ? undefined : await openWindow(batch, observation, requestedMs);
        scope.armTimer({ totalMs: requestedMs, idleMs: tool.idleTimeoutMs, detach: tool.expiry === 'detach' });
        const running = runTool();
        scope.trackEffect(running);
        const result = await Promise.race([running, aborted.then(() => undefined)]);
        if (tool.sideEffect !== 'read_only') observationOf(batch).ran += 1;
        if (scope.abortReason() === undefined && result !== undefined) {
          if (result instanceof ToolInputRequired) {
            scope.checkpoint(result.checkpoint);
            return leaseHeld() ? { callId, kind: 'needs_input', server: result.server, requests: result.requests } : { callId, kind: 'deferred' };
          }
          if (result.status === 'pending') return scope.waiting(result);
          scope.disarmTimer();
          const { validatorFailure, ...settled } = result;
          if (settled.detached === true) scope.relinquishMarker();
          if (validatorFailure !== undefined) announceValidatorFailure(batch, tool, validatorFailure);
          const hooked = await applyPostToolHooks(batch, call, tool, target.input, settled);
          const { note, ...effects } = observation === undefined || settled.detached === true ? {} : await closeWindow(batch, observation, window, requestedMs);
          const { detached, ...reported } = withNote(hooked, note);
          const completed = scope.complete(await finalizeResult({ ...reported, ...(detached === true ? {} : facts.command === undefined ? {} : { command: facts.command }), ...effects }, tool, fitOfCall(batch.outputFit, call), batch.runId, batch.formatOutput), reconciled);
          await reportToolFailure(batch, call, policyNameOf(tool), target.input, completed);
          return completed;
        }
        await settleWithin(timers, running, ABORT_SETTLE_LIMIT_MS);
        const interruption = scope.abortReason() === 'timeout' ? 'timeout' : 'cancelled';
        const interrupted = await settleInterrupted(scope, tool, executionCtx, target.input, key, interruption, {
          fit: fitOfCall(batch.reconcileFit, call),
          runId: batch.runId,
          leaseLost: () => batch.leaseLost?.() === true,
          ...(batch.formatOutput === undefined ? {} : { formatOutput: batch.formatOutput }),
        });
        if (interruption === 'timeout') await reportToolFailure(batch, call, policyNameOf(tool), target.input, interrupted);
        return interrupted;
      };

      const leaseHeld = (): boolean => batch.leaseLost?.() !== true;

      const admitExecution = async (): Promise<CallOutcome | undefined> => {
        if (gateAdmitted) return undefined;
        const gated = await permissionGate(call, tool, target, gate.access, batch);
        if (gated?.kind === 'needs_approval') return gated;
        if (gated?.kind === 'result') return scope.complete(gated.result);
        return undefined;
      };

      if (record === undefined) {
        await batch.onStarted?.(callId, key, requireBasis(target));
        return await execute();
      }

      const checkpoint = record.meta['checkpoint'];
      if (isRecord(checkpoint)) {
        const refused = await admitExecution();
        if (refused !== undefined) return refused;
        return await execute(undefined, { checkpoint, inputResponses: call.inputResponses });
      }

      const resumed = await reconcileAsHolder(scope, callId, tool, target.input, record);
      if (resumed.kind === 'outcome') return resumed.outcome;
      const reconcileOutcome = resumed.result;
      if (reconcileOutcome.outcome === 'not_applied') {
        const refused = await admitExecution();
        if (refused !== undefined) return refused;
        return await execute('not_applied');
      }
      const status = reconcileOutcome.outcome === 'already_applied' ? 'completed' : 'failed';
      return scope.complete(await finalizeResult({ status, output: reconcileOutcome.output, ...(reconcileOutcome.effect === undefined ? {} : { effect: reconcileOutcome.effect }), ...diffFieldsOf(reconcileOutcome) }, tool, fitOfCall(fit, call), batch.runId), reconcileOutcome.outcome);
    } finally {
      scope.release();
    }
  };

  const perform = (plan: RunPlan): Promise<CallOutcome> =>
    plan.kind === 'recovery' ? reconcileOnly(plan.batch, plan) : performExecution(plan.batch, plan);

  const reconcileWithin = async (
    tool: AnyTool,
    input: unknown,
    record: ToolIdempotencyRecord,
    ctx: ReconcileContext,
    abortTool: () => void,
    closeContext: () => void,
  ): Promise<ReconcileResult> => {
    const running = reconcileInterrupted(tool, input, record, ctx);
    const finished = running.then((value) => ({ value }));
    const cap = cancellableTimer(timers, reconcileCapMs);
    let first: { value: ReconcileResult } | void;
    try {
      first = await Promise.race([finished, cap.done]);
    } finally {
      cap.cancel();
    }
    if (first !== undefined) return first.value;
    abortTool();
    const grace = cancellableTimer(timers, reconcileGraceMs);
    try {
      await Promise.race([finished, grace.done]);
    } finally {
      grace.cancel();
    }
    closeContext();
    running.catch(() => undefined);
    return { outcome: 'unknown', output: interruptedOutput(tool) };
  };

  const interruptedText = async (tool: AnyTool, ctx: ToolContext, reason: AbortReason, stop: { bound: CallStop['bound']; ms: number }, record: ToolIdempotencyRecord, settled: ReconcileResult): Promise<string> => {
    const { stopText } = tool;
    if (reason === 'timeout' && stopText !== undefined) {
      const checkpoint = record.meta['checkpoint'];
      return stopText.call(tool, { bound: stop.bound, ms: stop.ms, checkpoint: isRecord(checkpoint) ? checkpoint : undefined, ctx });
    }
    const sentence = reason === 'timeout' ? `${tool.name} timed out after ${stop.ms} ms` : `${tool.name} was cancelled`;
    if (settled.outcome === 'unknown') return hasUnknownEffects(tool) ? `${sentence}. ${UNKNOWN_EFFECTS_NOTICE}` : sentence;
    return settled.output === '' ? sentence : `${sentence}. ${settled.output}`;
  };

  const settleInterrupted = async (
    scope: CallScope,
    tool: AnyTool,
    executionCtx: ToolContext,
    input: unknown,
    key: string,
    reason: AbortReason,
    limits: { fit: CallOutputFit; runId: string; formatOutput?: BatchOutputFormatter; leaseLost: () => boolean },
  ): Promise<CallOutcome> => {
    if (limits.leaseLost()) return scope.deferred;
    const current = idempotency.get(key);
    if (current === undefined || current.s === 'COMPLETED') throw new Error(`the interrupted call ${key} has no open idempotency record to reconcile`);
    const { rec: record } = current;
    const reconciling = new AbortController();
    const ctx: ReconcileContext = { ...scope.reconcileCtx, signal: reconciling.signal, deadlineAt: clock.now() + reconcileCapMs + reconcileGraceMs };
    const settled = await reconcileWithin(tool, input, record, ctx, () => reconciling.abort(), scope.closeContext).catch((error: unknown) => {
      throw new ReconcileUndecidedError(tool.name, key, error);
    });
    const status = settled.outcome === 'already_applied' ? 'completed' : 'failed';
    const output = await interruptedText(tool, executionCtx, reason, scope.stop(), record, settled);
    return scope.complete(await finalizeResult({ status, output, ...diffFieldsOf(settled) }, tool, limits.fit, limits.runId, limits.formatOutput), settled.outcome, reason);
  };

  const reconcileInterrupted = async (
    tool: AnyTool,
    input: unknown,
    record: ToolIdempotencyRecord,
    ctx: ReconcileContext,
  ): Promise<ReconcileResult> => {
    if (tool.reconcile !== undefined) return tool.reconcile(input, record, ctx);
    if (tool.sideEffect === 'read_only') return { outcome: 'not_applied', output: '' };
    return { outcome: 'unknown', output: interruptedOutput(tool) };
  };

  const prepareBatch = async (given: BatchInput): Promise<{ batch: BatchInput; access: BatchAccess | undefined }> => {
    if ((given.outputFit as OutputFit | undefined) === undefined || (given.reconcileFit as OutputFit | undefined) === undefined) {
      throw new TypeError('a tool batch needs outputFit and reconcileFit: the ports that decide how much of an output the model sees');
    }
    if (given.recoverOnly === true) return { batch: given, access: undefined };
    const expected = fileRuleFingerprint(fileRuleSpecsOf(given.rules, given.roots), given.roots, given.tmpDir ?? null);
    if (given.sandboxPolicy.fileRules.fingerprint !== expected) {
      throw new SandboxPolicyError('file_rules_stale', 'the sandbox policy was built from different permission rules, roots or session tmp dir than this batch');
    }
    return { batch: given, access: await unlessCancelled(given.signal, () => accessOf(options.files, given, options.layout), undefined) };
  };

  const userRefusal: UserPolicy['userRefusal'] = async (subject, facts) => {
    const verdict = await evaluatePolicy(
      { callId: USER_CALL_ID },
      USER_TOOLS[subject.tool],
      subject.tool === 'Read' ? { kind: 'path', tool: subject.tool, paths: [subject.path], access: 'read' } : { kind: 'command', tool: subject.tool, command: subject.command },
      await accessOf(options.files, facts, options.layout),
      { ...facts, mode: USER_MODE },
    );
    if ('outcome' in verdict) return verdict.outcome.result.denial?.reason ?? verdict.outcome.result.output;
    return verdict.decision.source === 'protected' ? verdict.decision.reason : undefined;
  };

  const runBatch = async (given: BatchInput): Promise<CallOutcome[]> => {
    const { batch, access } = await prepareBatch(given);
    const { calls } = batch;
    const outcomes: Array<CallOutcome | undefined> = new Array<CallOutcome | undefined>(calls.length).fill(undefined);
    const inFlight = new Set<Promise<void>>();
    const limiter = createLimiter(maxParallel);

    let failure: { error: unknown } | undefined;
    const recordFailure = (error: unknown): void => {
      if (failure === undefined) failure = { error };
    };

    const announce = (outcome: CallOutcome): void => {
      if (outcome.kind === 'result' && batch.leaseLost?.() !== true) batch.onOutcome?.(outcome);
    };

    const drain = async (): Promise<void> => {
      await Promise.all(inFlight);
    };

    let approvalAsked = false;
    const holding = batch.hold !== undefined;
    const held: HeldFootprint[] = [...(batch.hold?.blockers ?? [])];
    const noteHeld = (outcome: CallOutcome): void => {
      if (outcome.kind === 'needs_approval') held.push({ callId: outcome.callId, footprint: outcome.footprint });
    };

    const surfaceApprovalsFrom = async (start: number): Promise<void> => {
      for (let later = start; later < calls.length; later += 1) {
        const call = calls[later] as ToolCall;
        const admission = await admit(call, batch, access, 'preview');
        outcomes[later] =
          admission.kind === 'outcome' && admission.outcome.kind === 'needs_approval'
            ? admission.outcome
            : { callId: call.callId, kind: 'deferred' };
      }
    };

    const walk = async (): Promise<void> => {
      for (let index = 0; index < calls.length; index += 1) {
        if (failure !== undefined) return;
        const call = calls[index] as ToolCall;
        const concurrent = batch.toolSet.get(call.name)?.sideEffect === 'read_only';
        let release: (() => void) | undefined;
        if (concurrent) release = await limiter.acquire();
        else await drain();
        if (failure !== undefined) {
          release?.();
          return;
        }
        if (approvalAsked && !holding) {
          release?.();
          await surfaceApprovalsFrom(index);
          return;
        }

        let admission: Admission;
        try {
          admission = await admit(call, batch, access, 'enforce', held);
        } catch (error) {
          release?.();
          throw error;
        }

        if (admission.kind === 'outcome') {
          release?.();
          outcomes[index] = admission.outcome;
          announce(admission.outcome);
          if (holding) {
            noteHeld(admission.outcome);
            continue;
          }
          if (admission.outcome.kind === 'needs_approval') {
            await drain();
            await surfaceApprovalsFrom(index + 1);
            return;
          }
          continue;
        }

        if (release === undefined) {
          const performed = await perform(admission.plan);
          outcomes[index] = performed;
          announce(performed);
          if (holding && performed.kind === 'needs_approval') {
            noteHeld(performed);
            continue;
          }
          if (performed.kind === 'needs_approval' || performed.kind === 'needs_input') {
            await surfaceApprovalsFrom(index + 1);
            return;
          }
          continue;
        }
        const releaseSlot = release;
        const running: Promise<void> = perform(admission.plan)
          .then(
            (outcome) => {
              outcomes[index] = outcome;
              if (holding && outcome.kind === 'needs_approval') noteHeld(outcome);
              else if (outcome.kind === 'needs_approval' || outcome.kind === 'needs_input') approvalAsked = true;
              try {
                announce(outcome);
              } catch (error) {
                recordFailure(error);
              }
            },
            (error: unknown) => {
              recordFailure(error);
            },
          )
          .finally(() => {
            releaseSlot();
            inFlight.delete(running);
          });
        inFlight.add(running);
      }
    };

    try {
      await walk();
    } catch (error) {
      recordFailure(error);
    }
    await drain();
    if (failure !== undefined) throw failure.error;

    return outcomes.map((outcome, index) => {
      if (outcome === undefined) throw new Error(`no outcome produced for call ${(calls[index] as ToolCall).callId}`);
      return outcome;
    });
  };

  const stopEarlierAttempt = async (key: string, stored: StoredGroup, signal: AbortSignal): Promise<void> => {
    const lock = await callLocks.acquire(key, signal);
    if (lock === 'aborted') throw signal.reason;
    try {
      await reapEarlierAttempt(key, stored, signal);
    } finally {
      releaseCallLock(lock);
    }
  };

  const abandonTarget = async (target: AbandonTarget, signal: AbortSignal): Promise<AbandonOutcome> => {
    const lookup = idempotency.get(target.idemKey);
    try {
      if (lookup?.s === 'PENDING') await stopEarlierAttempt(target.idemKey, lookup.rec, signal);
    } finally {
      idempotency.markUnknownIfPending(target.idemKey);
    }
    return { idemKey: target.idemKey, callId: target.callId, outcome: 'unknown', ...(lookup === undefined || lookup.s === 'COMPLETED' ? {} : recordedFactsOf(lookup.rec)) };
  };

  const abandon = async (targets: readonly AbandonTarget[], { signal }: { signal: AbortSignal }): Promise<AbandonOutcome[]> => {
    signal.throwIfAborted();
    const settled = await Promise.allSettled(targets.map((target) => abandonTarget(target, signal)));
    const outcomes: AbandonOutcome[] = [];
    for (const result of settled) {
      if (result.status === 'rejected') throw result.reason;
      outcomes.push(result.value);
    }
    return outcomes;
  };

  const releaseTarget = async (target: ReleaseTarget, toolSet: () => Promise<ToolSet>, signal: AbortSignal): Promise<void> => {
    const lookup = idempotency.get(target.idemKey);
    if (lookup?.s !== 'PENDING') return;
    const checkpoint = lookup.rec.meta['checkpoint'];
    if (!isRecord(checkpoint)) return;
    await (await toolSet()).get(target.name)?.releaseCheckpoint?.(checkpoint, { signal });
    idempotency.clearCheckpoint(target.idemKey);
    idempotency.markUnknownIfPending(target.idemKey);
  };

  const release = async (
    targets: readonly ReleaseTarget[],
    { toolSet, signal }: { toolSet: () => Promise<ToolSet>; signal: AbortSignal },
  ): Promise<void> => {
    signal.throwIfAborted();
    let loaded: Promise<ToolSet> | undefined;
    const loadOnce = (): Promise<ToolSet> => (loaded ??= toolSet());
    await Promise.all(targets.map((target) => releaseTarget(target, loadOnce, signal)));
  };

  const holdCall: ToolExecutor['holdCall'] = async (key, signal) => {
    const acquired = await callLocks.acquire(key, signal);
    return acquired === 'aborted' ? acquired : { release: () => releaseCallLock(acquired) };
  };

  return { runBatch, holdCall, userRefusal, abandon, release, inFlightKeys: () => new Set(activeKeys.keys()) };
};
