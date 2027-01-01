import type { Clock, OutboundNetwork, RolePort } from '@momonga/foundation';
import type { ContextOverflowError, InstructionReader } from '@momonga/context';
import type { RuntimeStore } from '@momonga/store';
import type { AgentsPort, BotToolPort, CodeGraphOraclePort, DiagnosticsPort, FactoryToolPort, GatewayPort, GovernancePort, HistoryPort, MemoryPort, RuleVerifierPort, SessionMessagingPort, SettingsPort, SkillsPort, ToolRuntimePort, TracerLeases } from '../ports.ts';
import type { ServiceTimers } from '../service/timers.ts';
import type { SessionInspectorState } from '../service/session-inspector-state.ts';
import type { MandateRunVerification } from '../process/folder-verification.ts';
import type { SystemPromptContext } from '../system-prompt.ts';
import type { AgentSessions } from '../acp-agent/sessions.ts';

export type WorkerDefaults = {
  maxSteps?: number;
  maxTotalTokens?: number;
  approvalTtlMs?: number;
  loopThreshold?: number;
};

export type WorkerBlobs = {
  handleFor(content: string): string;
  put(data: string, options: { mediaType: string; runId?: string }): Promise<{ handle: string }>;
  read(handle: string, range: { offset: number; length: number }, scope: { runId: string }): Promise<{ text: string; totalBytes: number }>;
};

export type WorkerErrorContext = { runId?: string; workerId: string };

export type ClaimHeldElsewhere = { workerId: string; runId: string; owner: string; leaseToken: number };

export type WorkerWake = { subscribe(listener: () => void): () => void };

export type WorkerOptions = {
  store: RuntimeStore;
  gateway: GatewayPort;
  settings: SettingsPort;
  skills: SkillsPort;
  memories: MemoryPort;
  history: HistoryPort;
  governance: GovernancePort;
  sessionMessaging?: SessionMessagingPort;
  diagnostics?: DiagnosticsPort;
  bots?: BotToolPort;
  factory?: FactoryToolPort;
  codeGraphOracle?: CodeGraphOraclePort;
  agents?: AgentsPort;
  agentSessions?: AgentSessions;
  tools: ToolRuntimePort;
  hookOutboundNetwork: (signal: AbortSignal) => Promise<OutboundNetwork>;
  ruleVerifier: RuleVerifierPort;
  verificationStop: AbortSignal;
  mandateVerification: MandateRunVerification;
  tracers: TracerLeases;
  clock: Clock;
  workerId: string;
  role: RolePort;
  onClaimSettled?: () => void;
  onClaimHeldElsewhere: (fact: ClaimHeldElsewhere) => void;
  leaseMs: number;
  heartbeatMs?: number;
  cancelPollMs?: number;
  idlePollMs?: number;
  defaults?: WorkerDefaults;
  systemPrompt?: (context: SystemPromptContext) => string;
  home: string;
  blobs: WorkerBlobs;
  instructionReaderFor(signal: AbortSignal): InstructionReader;
  onError?: (error: unknown, context: WorkerErrorContext) => void;
  onContextOverflow?: (error: ContextOverflowError) => void;
  onFatal: (error: Error) => void;
  wake?: WorkerWake;
  random: () => number;
  platform: string;
  timers: ServiceTimers;
  inspectorState?: SessionInspectorState;
};

export type Worker = {
  runOnce(): Promise<'idle' | 'yielded'>;
  start(): void;
  stop(): Promise<void>;
  abort(reason: 'shutdown'): Promise<void>;
  memorySize(): number;
  runsInFlight(): readonly string[];
};
