import type { Lease, PermissionRule, PlanProfileAcpAgent, ResolvedContextSettings, ResolvedMemorySettings, ResolvedOutputSettings, ResolvedToolsSettings, ResolvedVerificationSettings } from '@momonga/config';
import type { Awaitable, Clock, LockCapabilityProbe, ProcessInspector, RuleEnforcement, SandboxNetworkSetting, UnixSocketPolicy, VerdictSubject } from '@momonga/foundation';
import type {
  Capabilities,
  ModelCapabilities,
  CompactRequest,
  CompactResource,
  CountTokensRequest,
  CountTokensResult,
  CreateResponseBody,
  HeaderRole,
  HooksSettings,
  InspectorMemoryRetrievalTrace,
  ResolvedSecuritySettings,
  SkillPolicySpec,
  StreamEvent,
  VigilTraceCondition,
  CodeGraphOracleViolationView,
} from '@momonga/protocol';
import type { AgentStateView, MemoryView, ModelQuote, PermissionMode, RuleVerdict, TargetAnswers } from '@momonga/protocol';

export type SkillVerificationEntry = {
  readonly name: string;
  readonly policy?: SkillPolicySpec;
  readonly policyError?: string;
};
import type { GatewayListing, GatewayModel } from './gateway-client.ts';
import type { AgentSet, ChildRuns } from '@momonga/agents';
import type { CommandShell, Sandbox, SandboxPolicy } from '@momonga/sandbox';
import type { SkillSet } from '@momonga/skills';
import type { Session } from '@momonga/store';
import type { AgentSessions } from './acp-agent/sessions.ts';
import type { ComputerUseManager } from './process/computer-use-manager.ts';
import type { AnyTool, LspHost, MarkerOwners, OperationCatalogueFacts, PostWriteBlastRadiusInput, RipgrepLocator, ShellHost, ToolExecutor, ToolSessionState, ToolSet, UserCommandOutcome, WorkTreeObserver } from '@momonga/tools';
import type { AttachedMentions } from '@momonga/context';

export type { Clock };

export type GatewayCallOptions = {
  idempotencyKey: string;
  deadlineAt: number;
  signal: AbortSignal;
  traceparent?: string;
  runId?: string;
  sessionId?: string;
  role?: HeaderRole;
};

export type KeylessCallOptions = Omit<GatewayCallOptions, 'idempotencyKey'> & { idempotencyKey?: never };

export type KeylessStreamPort = {
  stream(body: CreateResponseBody, options: KeylessCallOptions): AsyncIterable<StreamEvent>;
};

export type GatewayPort = {
  stream(body: CreateResponseBody, options: GatewayCallOptions): AsyncIterable<StreamEvent>;
  compact(request: CompactRequest, options: GatewayCallOptions): Promise<CompactResource>;
  countTokens(request: CountTokensRequest, options: { signal: AbortSignal }): Promise<CountTokensResult>;
  capabilities(model: string, options: { signal: AbortSignal; target?: string }): Promise<ModelCapabilities>;
  model(model: string, options: { signal: AbortSignal }): Promise<GatewayModel>;
  listing(options: { signal: AbortSignal }): Promise<GatewayListing>;
  cancel(idempotencyKey: string, options: { signal: AbortSignal }): Promise<boolean>;
  quote(model: string, options: { signal: AbortSignal }): Promise<ModelQuote>;
};

export type AppendedRule = { effect: 'allow' | 'deny'; rule: string };

export type AgentProgramPort = {
  readonly target: (model: string, signal: AbortSignal) => Promise<AgentTarget | undefined>;
  readonly sessions: AgentSessions;
  readonly checkedState: (profile: string) => AgentStateView | undefined;
};

export type AgentTarget = { profile: string; model: string; program: PlanProfileAcpAgent; effort?: string; mode?: string };

export type TargetFacts = { adapter: string; model: string; answers?: TargetAnswers };

export type SettingsPort = {
  rules(session: Pick<Session, 'cwd'>, signal: AbortSignal): Promise<PermissionRule[]>;
  sandboxNetwork(session: Pick<Session, 'cwd' | 'sandboxNetwork'>, signal: AbortSignal): Promise<SandboxNetworkSetting>;
  hooks(session: Session, signal: AbortSignal): Promise<HooksSettings>;
  verification(session: Session, signal: AbortSignal): Promise<ResolvedVerificationSettings>;
  memory(target: Pick<Session, 'cwd'>, signal: AbortSignal): Promise<ResolvedMemorySettings>;
  context(session: Session, signal: AbortSignal): Promise<ResolvedContextSettings>;
  tools(session: Session, signal: AbortSignal): Promise<ResolvedToolsSettings>;
  output?(session: Session, signal: AbortSignal): Promise<ResolvedOutputSettings>;
  security?(session: Pick<Session, 'cwd'>, signal: AbortSignal): Promise<{
    security: ResolvedSecuritySettings;
    skillPolicies: Readonly<Record<string, SkillPolicySpec>>;
    tracePolicies: readonly VigilTraceCondition[];
  }>;
  agentTarget(model: string, signal: AbortSignal): Promise<AgentTarget | undefined>;
  autoModeClassifier(): string | undefined;
  modelReasoningNotices(signal: AbortSignal): Promise<ReadonlyMap<string, string>>;
  appendRule(session: Session, entry: AppendedRule, signal: AbortSignal): Promise<void>;
  trusted(session: Pick<Session, 'cwd'>, signal: AbortSignal): Promise<boolean>;
  approvedProjectAgents(session: Pick<Session, 'cwd'>, signal: AbortSignal): Promise<Pick<ReadonlySet<string>, 'has'>>;
};

export type AttachTerms = { ceiling: number; imageInput: boolean; signal: AbortSignal };

export type UserShellIo = { signal: AbortSignal; onUnprotected(reason: string): void; onOutput(text: string): void };

export type TerminalLaunch = { file: string; args: string[]; cwd: string; env: Record<string, string>; unprotected?: string };

export type UserInputPort = {
  attach(session: Session, text: string, terms: AttachTerms): Promise<AttachedMentions>;
  shell(session: Session, command: string, io: UserShellIo): Promise<UserCommandOutcome>;
  terminal(session: Session, io: { signal: AbortSignal }): Promise<TerminalLaunch>;
};

export type TerminalPlace = { terminalId: string; sessionId: string; socket: string; version: string };

export type OpenedTerminal = { place: TerminalPlace; existing: boolean; unprotected?: string };

export type TerminalPort = {
  find(sessionId: string, signal: AbortSignal): Promise<TerminalPlace | undefined>;
  findAll(sessionId: string, signal: AbortSignal): Promise<TerminalPlace[]>;
  all(signal: AbortSignal): Promise<TerminalPlace[]>;
  open(session: Session, size: { cols: number; rows: number }, io: { signal: AbortSignal; admit(): void }): Promise<OpenedTerminal>;
  close(sessionId: string, signal: AbortSignal): Promise<boolean>;
};

export type SkillsPort = {
  load(session: Pick<Session, 'cwd'>, signal: AbortSignal): Promise<SkillSet>;
};

export type RecallCapacity = { capabilities: Capabilities; memoryShare?: number | undefined };

export type RecallRequest = {
  query: string;
  capacity: RecallCapacity;
  pinnedIds?: readonly string[];
  excludeIds?: readonly string[];
  prioritizeIds?: readonly string[];
  touchedCap?: number;
};

export type MemorySet = {
  prepare(request: RecallRequest): Promise<void>;
  ranked(): readonly MemoryView[];
  hasMore(): boolean;
  matchCap(): number | undefined;
  touchedCap(): number | undefined;
  lastTrace?(): InspectorMemoryRetrievalTrace | undefined;
  tools: readonly AnyTool[];
};

export type MemoryPort = {
  load(session: Session, signal: AbortSignal): Promise<MemorySet>;
};

export type GovernanceSet = { tools: readonly AnyTool[] };

export type GovernancePort = {
  load(session: Session, signal: AbortSignal): Promise<GovernanceSet>;
};

export type HistorySet = { tools: readonly AnyTool[] };

export type HistoryPort = {
  load(session: Session, signal: AbortSignal): Promise<HistorySet>;
};

export type SessionMessagingSet = { tools: readonly AnyTool[] };

export type SessionMessagingPort = {
  load(session: Session, runId: string, signal: AbortSignal): Promise<SessionMessagingSet>;
};

export type DiagnosticsSet = { tools: readonly AnyTool[] };

export type ImpactedTestCommandRunner = (input: {
  readonly command: string;
  readonly testPaths: readonly string[];
}) => Promise<{ readonly passed: boolean; readonly exitCode?: number; readonly output: string } | 'denied' | 'interrupted'>;

export type CodeGraphOracleStopGateResult =
  | {
      readonly kind: 'passed';
      readonly activeRulesCount: number;
      readonly impactedTestsPassed?: readonly string[];
    }
  | { readonly kind: 'skipped'; readonly reason: 'no_source_mutations' }
  | {
      readonly kind: 'rejected';
      readonly violations: readonly CodeGraphOracleViolationView[];
      readonly attempt: number;
      readonly maxAttempts: number;
    }
  | {
      readonly kind: 'exhausted';
      readonly violations: readonly CodeGraphOracleViolationView[];
      readonly attempt: number;
      readonly maxAttempts: number;
    };

export type CodeGraphOraclePort = {
  inspectPostWrite?(input: PostWriteBlastRadiusInput): Promise<string>;
  checkStopGate(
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

export type SettingsGuardVerdict = { readonly kind: 'deny'; readonly reason: string } | { readonly kind: 'ask'; readonly summary: string };

export type DiagnosticsPort = {
  load(session: Session, runId: string, signal: AbortSignal): Promise<DiagnosticsSet>;
  settingsGuard?(session: Session, input: unknown, signal: AbortSignal): Promise<SettingsGuardVerdict>;
};

export type AgentCatalogPort = { load(session: Session, signal: AbortSignal): Promise<AgentSet> };

export type AgentsPort = AgentCatalogPort & { runs: ChildRuns };

export type ToolEnv = Readonly<Record<string, string>>;

export type ToolPolicy = {
  roots: readonly string[];
  sandboxPolicy: SandboxPolicy;
  sandboxNetwork?: SandboxNetworkSetting;
  tmpDir: string;
  env: ToolEnv;
};

export type RecoveryContext = { roots: readonly string[]; tmpDir: string; env: ToolEnv };

export type SandboxSlot = { readonly sandbox: Sandbox; shellOf(env: Readonly<Record<string, string | undefined>>): Awaitable<CommandShell> };

export type SandboxBinding = { readonly sandbox: Sandbox; readonly ruleEnforcement: RuleEnforcement; readonly powershell?: SandboxSlot; shellOf(env: Readonly<Record<string, string | undefined>>): Awaitable<CommandShell> };

export type SandboxBindings = { acquire(signal: AbortSignal): Promise<Lease<SandboxBinding>> };

export type RuleVerifyRequest = {
  rules: readonly PermissionRule[];
  roots: readonly string[];
  mode: PermissionMode;
  home: string;
  cwd: string;
  exemptDirectory: string | null;
  enforcement: RuleEnforcement;
  secrets: readonly string[];
  mandateChecks?: OperationCatalogueFacts;
  vigilChecks?: {
    skills?: readonly SkillVerificationEntry[];
    tracePolicies?: readonly VigilTraceCondition[];
    security?: ResolvedSecuritySettings;
  };
  unixSockets: UnixSocketPolicy;
};

export type RuleVerification = { verdict: RuleVerdict; report: string; findings: Record<string, unknown> };

export type RuleVerifierPort = {
  solverVersion(): Promise<string>;
  inputOf(request: RuleVerifyRequest, signal: AbortSignal): Promise<VerdictSubject>;
  needsVerdict(input: VerdictSubject): Promise<boolean>;
  verify(input: VerdictSubject, signal: AbortSignal): Promise<RuleVerdict>;
  report(input: VerdictSubject, signal: AbortSignal): Promise<RuleVerification>;
};

export type ToolRuntimePort = {
  envFor(session: Session, signal: AbortSignal): ToolEnv | Promise<ToolEnv>;
  toolSet(runId: string, options: { signal: AbortSignal; env: ToolEnv; additionalTools?: readonly AnyTool[]; only?: readonly string[]; runStart?: true }): Promise<ToolSet>;
  recoveryToolSet(options: { signal: AbortSignal; session: Session; env: ToolEnv; additionalTools?: readonly AnyTool[] }): Promise<ToolSet>;
  policyFor(session: Session, options: { env: ToolEnv; rules: readonly PermissionRule[]; readableDirectories?: readonly string[]; ruleEnforcement: RuleEnforcement; signal: AbortSignal; discoverGitConfig?: true }): Promise<ToolPolicy>;
  recoveryContextFor(session: Session, options: { env: ToolEnv; signal: AbortSignal }): Promise<RecoveryContext>;
  executor: ToolExecutor;
  sandboxes: SandboxBindings;
  ripgrepLocator(env: ToolEnv): RipgrepLocator;
  shellHost: ShellHost;
  markerDir: string;
  owners?: MarkerOwners;
  lockCapability?: LockCapabilityProbe;
  inspector: ProcessInspector;
  sessionState(session: Session): ToolSessionState;
  workTreeObserver(session: Session, trusted: boolean, manifests: readonly string[]): WorkTreeObserver;
  lspHost?(session: Session, env: ToolEnv, trusted: boolean): LspHost;
  computerUse?: ComputerUseManager;
};

export type TraceSpan = {
  traceparent: string;
  recordToolContent(content: { arguments: unknown; result?: unknown }): void;
  recordToolBackend(backend: { source: string; version: string }): void;
  end(error?: unknown): void;
};

export type TracerLeases = { acquire(signal: AbortSignal): Promise<Lease<TracerPort>> };

export type AgentSpanInput = { runId: string; sessionId: string; attempt: number };

export type ToolSpanInput = { runId: string; step: number; callId: string; toolName: string; toolType: string };

export type TracerPort = {
  startAgentSpan(input: AgentSpanInput): TraceSpan;
  startToolSpan(parent: TraceSpan, input: ToolSpanInput): TraceSpan;
};

export type BotToolPort = {
  load(session: Session, runId: string, signal: AbortSignal): Promise<{ tools: readonly AnyTool[] }>;
};

export type FactoryToolPort = {
  load(session: Session, runId: string, signal: AbortSignal): Promise<{ tools: readonly AnyTool[] }>;
};
