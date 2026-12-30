import type { WriterLaunch } from './builtins/file-writer.ts';
import type { CallStop } from './call-stop.ts';
import type { Awaitable, MarkerMode, Clock, FileSystem, KernelLockMechanism, NetworkScope, OutboundNetwork, PathResolver, ProcessInspector, Random, SandboxNetworkSetting } from '@momonga/foundation';
import type { ShellHost } from './builtins/shell.ts';
import type { MarkerSettle } from './marker-settle.ts';
import type { PermissionSubject } from '@momonga/policy';
import { OPERATION_EFFECT_OUTCOMES } from '@momonga/protocol';
import type { AppliedDiffFields, ElicitationRequestView, ImageAttachment, PermissionMode, ReferenceKind, SideEffect, ToolAwait, ToolFile, ToolKind } from '@momonga/protocol';
import type { CommandShell, Sandbox, SandboxPolicy } from '@momonga/sandbox';
import type { LspHost } from './lsp/index.ts';
import type { ComputerUseToolHost } from './computer-use/types.ts';
import type { RipgrepLocator } from './ripgrep-locator.ts';
import type { BackgroundJobs, BlobPort, ToolIdempotencyRecord } from './ports.ts';

export type ToolContent = { type: 'content'; content: { type: 'text'; text: string } };

export type PlanEntry = {
  content: string;
  priority: 'high' | 'medium' | 'low';
  status: 'pending' | 'in_progress' | 'completed';
};

export type SkillActivation = { name: string; content: string };

export type ToolBackend = { source: string; version: string };

export type ObservedTrees = { from: string; to: string };

export type ToolResult = {
  status: 'completed' | 'failed';
  output: string;
  notes?: string[];
  content?: ToolContent[];
  images?: ImageAttachment[];
  imagesEphemeral?: true;
  plan?: PlanEntry[];
  skill?: SkillActivation;
  toolsLoaded?: string[];
  authorizationRequired?: { server: string };
  effect?: OperationEffect;
  files?: ToolFile[];
  mutated?: true;
  workspaceUnchanged?: true;
  command?: string;
  windowShared?: true;
  filesComplete?: boolean;
  observedTrees?: ObservedTrees;
  outputIncomplete?: 'residue';
  detached?: true;
  memories?: string[];
  exitCode?: number;
  validatorFailure?: string;
  backend?: ToolBackend;
} & AppliedDiffFields;

export type ToolPending = { status: 'pending'; awaits: ToolAwait; wakeAt?: number };

export type ToolSessionState = {
  cwd: string;
  workingDirectory: string;
  readLedger: Map<string, { sha256: string; mtimeMs: number }>;
  planReturnMode?: Exclude<PermissionMode, 'plan'>;
};

export type PlanModeHost = {
  readonly currentMode: PermissionMode;
  readonly returnMode: Exclude<PermissionMode, 'plan'>;
  enter(reason?: string): Promise<{ previousMode: PermissionMode; changed: boolean }>;
  exit(targetMode: Exclude<PermissionMode, 'plan'>): Promise<{ mode: PermissionMode; changed: boolean }>;
};

export type SubjectContext = {
  cwd: string;
  workingDirectory: string;
  home: string;
  roots: readonly string[];
  paths: PathResolver;
};

export type DisplayContext = Pick<SubjectContext, 'cwd' | 'workingDirectory' | 'paths'>;

export type PreconditionContext = SubjectContext & { files: FileSystem; session: ToolSessionState; signal: AbortSignal };

export type ToolResume = {
  checkpoint: Record<string, unknown> | undefined;
  inputResponses: Record<string, unknown> | undefined;
};

export type SpawnMarker = { file: string; fd: number; mode: MarkerMode; settle: MarkerSettle };

export type BashLimits = {
  defaultTimeoutMs: number;
  maxTimeoutMs: number;
  onTimeout: 'background' | 'kill';
  backgroundTimeoutMs: number;
  maxBackgroundTimeoutMs: number;
  drainIdleMs: number;
};

export type ToolLimits = { bash: BashLimits; search: { timeoutMs: number }; operations: { timeoutMs: number } };

export type PostWriteBlastRadiusInput = {
  readonly filePath: string;
  readonly preContent: string | null;
  readonly postContent: string;
  readonly cwd: string;
  readonly lsp?: LspHost;
  readonly signal: AbortSignal;
};

export type PostWriteBlastRadiusFn = (input: PostWriteBlastRadiusInput) => Promise<string>;

export type ToolContext = ReconcileContext & {
  decidedPaths?: readonly string[];
  decidedCwd?: string;
  writerLaunch: WriterLaunch;
  limits: ToolLimits;
  expired: AbortSignal;
  stopForTimeout(reason?: string): void;
  markerFd?: number;
  markerSettle?: MarkerSettle;
  spawnMarker?(): Promise<SpawnMarker>;
  sandbox: Sandbox;
  shell(): Promise<CommandShell>;
  sandboxPolicy: SandboxPolicy;
  network?: NetworkScope;
  outboundNetwork: OutboundNetwork;
  ripgrep: RipgrepLocator;
  resume?: ToolResume;
  interactive?: boolean;
  checkpoint(state: Record<string, unknown> | undefined): void;
  reportProgress(): void;
  imageInput?: boolean;
  lsp?: LspHost;
  planMode?: PlanModeHost;
  computerUse?: ComputerUseToolHost;
  outlineFile?: (filePath: string, content: string, maxLines?: number) => string | undefined;
  postWriteBlastRadius?: PostWriteBlastRadiusFn;
};

export type OutputCall = { readonly callId: string; readonly tool: string };

export type ToolStop = { bound: CallStop['bound']; ms: number; checkpoint: Record<string, unknown> | undefined; ctx: ToolContext };

export type OutputFit = {
  fits(text: string, call: OutputCall): Promise<boolean>;
  fit(text: string, handle: string, call: OutputCall): Promise<string>;
  ready?(): Promise<void>;
};

export type CallOutputFit = {
  fits(text: string): Promise<boolean>;
  fit(text: string, handle: string): Promise<string>;
};

export type ReconcileContext = SubjectContext & {
  sandboxNetwork: SandboxNetworkSetting;
  runId: string;
  step: number;
  callId: string;
  idemKey: string;
  outputFit: CallOutputFit;
  tmpDir?: string;
  kernelLock: KernelLockMechanism;
  inspector: ProcessInspector;
  processMarker?: string;
  earlierAttempt?: { stopped: boolean };
  traceparent?: string;
  tracestate?: string;
  env: Readonly<Record<string, string>>;
  signal: AbortSignal;
  deadlineAt: number;
  blobs: BlobPort;
  clock: Clock;
  shellHost: ShellHost;
  random: Random;
  files: FileSystem;
  jobs?: BackgroundJobs;
  patternCheckLimitMs?: number;
  session: ToolSessionState;
  attachProcess(process: { pgid: number; startedAt: number }): Promise<void>;
  update(content: ToolContent[]): void;
};

export const OPERATION_RECONCILE_OUTCOMES = ['already_applied', 'not_applied', 'unknown'] as const;

export type OperationEffectOutcome = (typeof OPERATION_EFFECT_OUTCOMES)[number];

export type GateFacts = Record<string, unknown>;

export type ProbeContext = Pick<ReconcileContext, 'idemKey' | 'clock' | 'deadlineAt' | 'tmpDir' | 'signal' | 'roots' | 'random' | 'files' | 'sandboxNetwork'> & Partial<Pick<ToolContext, 'sandbox' | 'sandboxPolicy' | 'shell'>>;

export type GateCall = { signal: AbortSignal; env: Readonly<Record<string, string>>; context: ProbeContext };

export type OperationEffect = { operation: string; target: string; outcome: OperationEffectOutcome };

export type ReconcileResult = {
  outcome: (typeof OPERATION_RECONCILE_OUTCOMES)[number];
  output: string;
  effect?: OperationEffect;
} & AppliedDiffFields;

export const TOOL_TIERS = ['essential', 'common', 'optional'] as const;

export type ToolTier = (typeof TOOL_TIERS)[number];

type SubjectKind = PermissionSubject['kind'];

type DeclaredSubject<Input> = {
  [Kind in SubjectKind]: { subjectKind: Kind; subject(input: Input, ctx: SubjectContext, gateFacts?: GateFacts): Extract<PermissionSubject, { kind: Kind }> };
}[SubjectKind];

type UndeclaredSubject<Input> = { subjectKind?: never; subject(input: Input, ctx: SubjectContext, gateFacts?: GateFacts): PermissionSubject };

export type SideEffectBinding<Input> =
  | ({ sideEffect: 'read_only' } & (DeclaredSubject<Input> | UndeclaredSubject<Input>))
  | ({ sideEffect: Exclude<SideEffect, 'read_only'> } & DeclaredSubject<Input>);

export const TOOL_OUTPUT_ORIGINS = ['external', 'harness'] as const;

export type ToolOutputOrigin = (typeof TOOL_OUTPUT_ORIGINS)[number];

export type ApprovalContent = { effect?: string; claim?: string; state?: string | null; diff?: AppliedDiffFields };

export type ToolDefinition<Input> = SideEffectBinding<Input> & ToolBody<Input>;

export type ToolBody<Input> = {
  name: string;
  policyName?: string;
  sandboxSlot?: 'powershell';
  description: string;
  conciseDescription?: string;
  conciseParameterDescriptions?: Readonly<Record<string, string>>;
  offeredWithout?(denied: (subject: PermissionSubject) => boolean): AnyTool | null;
  kind: ToolKind;
  inputSchema: Record<string, unknown>;
  pagesOutput?: true;
  output?: ToolOutputOrigin;
  tier?: ToolTier;
  reads?: ReferenceKind;
  companionOf?: string;
  outputSchema?: Record<string, unknown>;
  server?: string;
  deferByDefault?: boolean;
  planModePerCall?: true;
  alwaysLoad?: boolean;
  validatorIdentity?: string;
  timeoutMs: number | ((input: Input, limits: ToolLimits) => number);
  expiry?: 'detach';
  idleTimeoutMs?: number;
  startsProcesses?: true;
  effectUnclassified?: true;
  stopText?(stop: ToolStop): Promise<string>;
  title(input: Input, ctx: DisplayContext): Awaitable<string>;
  locations?(input: Input, ctx: DisplayContext): { path: string; line?: number }[];
  gateFacts?(input: Input, ctx: SubjectContext, call: GateCall): Promise<GateFacts>;
  precondition?(input: Input, ctx: PreconditionContext): Promise<void>;
  approval?(input: Input, ctx: PreconditionContext, gateFacts?: GateFacts): Promise<ApprovalContent>;
  prepare?(input: Input, ctx: ToolContext, gateFacts?: GateFacts): Promise<Record<string, unknown>>;
  execute(input: Input, ctx: ToolContext, prepared: Record<string, unknown> | undefined): Promise<ToolResult | ToolPending>;
  reconcile?(input: Input, record: ToolIdempotencyRecord, ctx: ReconcileContext): Promise<ReconcileResult>;
  releaseCheckpoint?(checkpoint: Record<string, unknown>, ctx: { signal: AbortSignal }): Promise<void>;
};

export type AnyTool = ToolDefinition<unknown>;

export const outputOriginOf = (tool: AnyTool): ToolOutputOrigin => (tool.server === undefined ? (tool.output ?? 'external') : 'external');

export const startsProcesses = (tool: AnyTool): boolean => tool.sideEffect === 'exec' || tool.startsProcesses === true;

export { policyNameOf } from '@momonga/policy';

export type ToolPlace = { readonly sandbox: Sandbox; shell(): Promise<CommandShell> };

export type ToolSlot = { readonly sandbox: Sandbox; shell(): Promise<CommandShell> };

export const harnessOutputToolsOf = (tools: readonly AnyTool[]): string[] => tools.filter((tool) => outputOriginOf(tool) === 'harness').map((tool) => tool.name);

export const defineTool = <Input>(definition: ToolDefinition<Input>): AnyTool => definition as unknown as AnyTool;

export class ToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolInputError';
  }
}

export class ToolExecutionError extends Error {
  readonly workspaceUnchanged: boolean;

  constructor(message: string, facts: { workspaceUnchanged?: true } = {}) {
    super(message);
    this.name = 'ToolExecutionError';
    this.workspaceUnchanged = facts.workspaceUnchanged === true;
  }
}

export class TransientToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransientToolError';
  }
}

export class ToolInputRequired extends Error {
  readonly server: string;
  readonly requests: ElicitationRequestView[];
  readonly checkpoint: Record<string, unknown>;

  constructor(input: { server: string; requests: ElicitationRequestView[]; checkpoint: Record<string, unknown> }) {
    super(`${input.server} needs input from the user: ${input.requests.map((request) => request.key).join(', ')}`);
    this.name = 'ToolInputRequired';
    this.server = input.server;
    this.requests = input.requests;
    this.checkpoint = input.checkpoint;
  }
}
