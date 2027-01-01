import { isAgentAccountsResponse, malformedAnswerText } from './gateway-client.ts';
import type { AdvisorConsultRequest, AdvisorConsultResponse, AppProofRequest, AppProofResponse, BotCreateRequest, BotHandoffRequest, BotInboxItem, BotInboxResolveDecision, BotRecord, BotRoutineCreateRequest, BotRoutineMutationResponse, BotRoutineUpdateRequest, BotStatusSnapshot, BotTriggerRequest, BotTriggerResponse, BotUpdateRequest, BotWebhookTriggerResponse, CodeGraphRequest, CodeGraphResponse, CarriedScreen, ComputerUseActionResponse, ComputerUseDoctorView, ComputerUseStatusView, ComputerUseVerifyResponse, ComputerUseViewerCommand, FactoryApproveRequest, FactoryBatchApproveResponse, FactoryConfig, FactoryCreateItemRequest, FactoryDispatchRequest, FactoryItem, FactoryLane, FactoryMutationResponse, FactoryRejectRequest, FactoryStatusSnapshot, FactoryUpdateConfigRequest, JobWatchRequest, JobWatchResponse, LspStatusView, McpQuotaStatusResponse, McpReapRequest, McpReapResponse, OracleCheckRequest, OracleCheckResponse, OracleEvolveRequest, OracleEvolveResponse, OracleListRequest, OracleListResponse, OracleMutateRequest, OracleMutateResponse, SessionForkRequest, SessionForkResponse, SessionScreen, SessionUndoRequest, SessionUndoResponse, OutputStyle, PeerMessageDecision, PeerMessageState, PeerMessageView, ReasoningEffort, SendSessionMessageRequest, SendSessionMessageResult, SessionInboundPolicy, ActiveSessionView, Surface, TrustItemsView, OpenTerminalResponse, TerminalView, WorkspaceChangesRequest, WorkspaceChangesResponse, WorktreeActionRequest, WorktreeActionResponse } from '@momonga/protocol';
import type { McpServerConfig } from '@momonga/config';
import { GENERATION_STARTING_CODE, HOST_READ_BOUND_MS, MOVED_CODE, createUdsClient, SSE_EVENT_MAX_BYTES, decodeSse, isRecord, parseRetryAfter } from '@momonga/foundation';
import type { SandboxNetworkSetting, SocketResolver, UdsResponse } from '@momonga/foundation';
import { agentAccountsTargetOf, CLIENT_ATTACHED_EVENT, CLIENT_ID_HEADER, DAEMON_CURRENT_EVENT, DAEMON_STOPPING_EVENT, PERSON_CAPABILITY_HEADER, STREAM_FAILED_EVENT, SURFACE_HEADER, WORDS, messageOf } from '@momonga/protocol';
import type { AgentChecking, PlanAgentAccountsResponse, AttachClientRequest, SessionEndReason, AddMemoryRequest, AddRuleRequest, PolicyVerifyRequest, PolicyVerifyResponse, AdoptGuidelineRequest, AgentsResponse, ContextChargeView, CostBreakdownView, CostReportView, EditMemoryRequest, GuidelineView, GuidelinesResponse, RecordContextChargeRequest, GoverningFactView, InspectorContextExcludeRequest, InspectorMemoryControlRequest, InspectorMemoryRetrievalTrace, InspectorMemorySearchRequest, InspectorSnapshot, JobView, ElicitationAnswerRecord, ImageAttachment, UserShellRecord, InboxAddResponse, InboxDelivery, InboxRowView, InboxWithdrawResponse, McpAuthorizationView, McpServerView, MemoryJudgementView, MemoryScope, MemoryState, MemoryVerificationReport, MemoryView, PermissionMode, PolicyGovernanceResponse, PublicRunEvent, PublicStreamEvent, ReflectionJobView, RunAnsweredByView, RunReflectionView, RuleAddResponse, RunHealth, ReportPage, ReportRecomputePage, RunSkillSourceResponse, RunTraceView, SkillEvolveRequest, SkillEvolveResponse, SkillsInspectResponse, SkillsResponse, PermissionReviewView, ReviewPage, RunCostView, SessionSummaryView, StoreReviewRequest, TraceAttestationEvidence, TraceContentPage, TraceLedgerVerificationReport, ToolResultPage, Mandate } from '@momonga/protocol';
import {
  ContractViolation,
  checkActiveSessions,
  checkAgents,
  checkApproval,
  checkContextCharge,
  checkCostBreakdown,
  checkCostReport,
  checkElicitation,
  checkGuideline,
  checkGuidelines,
  checkErrorBody,
  checkHealth,
  checkInbox,
  checkInboxAdd,
  checkInboxWithdraw,
  checkInspectorMemorySearch,
  checkInspectorSnapshot,
  checkJobs,
  checkRunSuccessor,
  checkUserShellFrame,
  checkUserShellPending,
  checkTerminal,
  checkOpenTerminal,
  checkCloseTerminal,
  checkTerminals,
  checkComputerUseAction,
  checkComputerUseDoctor,
  checkComputerUseStatus,
  checkComputerUseVerify,
  checkMcpAuthorization,
  checkMcpServers,
  checkStartWarnings,
  checkMarkWarningsShown,
  checkPeerMessages,
  checkMemories,
  checkMemory,
  checkMemoryJudgement,
  checkMemoryJudgements,
  checkMemoryVerification,
  checkPolicyGovernance,
  checkPolicyVerify,
  checkPromoted,
  checkReflection,
  checkReportCost,
  checkReportPage,
  checkReportRecompute,
  checkResolvePeerMessage,
  checkReviewPage,
  checkSendSessionMessage,
  checkStoreReview,
  checkTraceContent,
  checkTraceAttestationEvidence,
  checkTraceLedgerVerification,
  checkRunAnsweredBy,
  checkRunReflection,
  checkRule,
  checkRuleAdd,
  checkRules,
  checkRun,
  checkRunEvent,
  checkSession,
  checkSessionSummaries,
  checkSkills,
  checkSuggestion,
  checkRunSkillSource,
  checkSkillEvolve,
  checkSkillsInspect,
  checkTrace,
  checkToolResultPage,
  checkTrust,
  checkTrustItems,
  checkSessionUndo,
  checkSessionFork,
  checkWorktreeAction,
  checkMcpQuotaStatus,
  checkMcpReap,
  checkAdvisorConsult,
  checkJobWatch,
  checkCodeGraph,
  checkOracleList,
  checkOracleEvolve,
  checkAppProof,
  checkOracleCheck,
  checkWorkspaceChanges,
  checkOracleMutate,
} from './contract.ts';
import type { CliClock } from '../ports.ts';
import { UsageError } from '../usage-error.ts';
import type { ApprovalView, ElicitationView, RunView, SessionView, TrustView } from './views.ts';

export class RunApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly code: string | undefined;
  readonly reason: string;

  constructor(description: string, status: number, text: string) {
    let body: unknown = text;
    let code: string | undefined;
    let message = text;
    try {
      body = JSON.parse(text);
      const checked = checkErrorBody(body, description);
      code = checked.error.code;
      message = checked.error.message;
    } catch (error) {
      if (!(error instanceof SyntaxError) && !(error instanceof ContractViolation)) throw error;
    }
    super(`${description} answered ${status}: ${message}`);
    this.name = 'RunApiError';
    this.reason = message;
    this.status = status;
    this.body = body;
    this.code = code;
  }
}

export const MOVED_RESENDS = 3;

const RESENT_REFUSAL_CODES: ReadonlySet<string | undefined> = new Set([MOVED_CODE, GENERATION_STARTING_CODE]);

const SOCKET_ERROR_RESENDS = 1;

const RESENT_SOCKET_CODES: ReadonlySet<string> = new Set(['UND_ERR_SOCKET', 'ECONNRESET', 'EPIPE']);

const REPEATABLE_METHODS: ReadonlySet<string> = new Set(['GET', 'PUT', 'PATCH', 'DELETE']);

export class StreamFailed extends Error {
  readonly code: string;

  constructor(description: string, code: string, message: string) {
    super(`the ${WORDS.daemon} could not go on with the event stream (${description}): ${message}`);
    this.name = 'StreamFailed';
    this.code = code;
  }
}

export class DaemonMoved extends Error {
  readonly generation: number;
  readonly version: string;

  constructor(generation: number, version: string) {
    super(`the daemon moved to generation ${generation} (v${version})`);
    this.name = 'DaemonMoved';
    this.generation = generation;
    this.version = version;
  }
}

export type RunEventFrame = { readonly id: number; readonly event: string | undefined; readonly data: PublicStreamEvent };

export type EventsOptions = { after?: number; lastEventId?: number; coalesce?: 'deltas'; signal?: AbortSignal; onOpen?: () => void; onDaemonStopping?: () => void };

export type CreateSessionInput = {
  cwd: string;
  env: Readonly<Record<string, string>>;
  permissionMode?: PermissionMode;
  model?: string;
  effort?: string;
  agentMode?: string;
  bypassAllowed?: boolean;
  sandboxNetwork?: SandboxNetworkSetting;
  mcpServers?: Readonly<Record<string, McpServerConfig>>;
  terminalUi?: boolean;
  screen?: CarriedScreen;
};

export type CreateRunOptions = {
  history?: 'inherit' | 'fresh';
  idempotencyKey?: string;
  skill?: string;
  timeoutMs?: number;
  limits?: { maxSteps?: number; maxTotalTokens?: number; maxCostUsd?: number };
  images?: readonly ImageAttachment[];
  attachMentions?: boolean;
  mandate?: Mandate;
  issue?: string;
  synthetic?: 'command_prompt';
};

export type UserShellEnd = { kind: 'refused'; reason: string } | { kind: 'exit'; record: UserShellRecord };

export type UserShellIo = { onUnprotected(reason: string): void; onOutput(text: string): void };

export type MemoryFilter = { scope?: MemoryScope; state?: MemoryState; project?: string };

export type CostFilter = { run: string } | { session: string } | { cwd: string } | Record<string, never>;

export type ResolvedElicitation = { elicitation: ElicitationView; run: RunView };

export type CreatedSession = { session: SessionView; strippedEnvKeys: string[]; trustNotice?: string };

export type ResolvedApproval = { approval: ApprovalView; run: RunView };

export type ClientAttached = { readonly type: typeof CLIENT_ATTACHED_EVENT; readonly clientId: string };

export type ClientRecordPort = { ready(): Promise<string | undefined>; renew(): Promise<string | undefined> };

export const CLIENT_REFUSAL_CODES: ReadonlySet<string | undefined> = new Set(['client_closed', 'client_unknown']);

export type RuntimeClient = {
  clientRecord?: ClientRecordPort;
  view(): RuntimeClient;
  attachClient(body: AttachClientRequest, options?: { signal?: AbortSignal }): AsyncGenerator<ClientAttached>;
  detachClient(clientId: string, reason: SessionEndReason): Promise<void>;
  announceClientMove(clientId: string): Promise<void>;
  health(): Promise<RunHealth>;
  agentAccounts(checking: AgentChecking): Promise<PlanAgentAccountsResponse>;
  createSession(input: CreateSessionInput): Promise<CreatedSession>;
  getSession(id: string): Promise<SessionView>;
  listSessions(cwd?: string): Promise<SessionView[]>;
  sessionSummaries(cwd?: string, signal?: AbortSignal): Promise<SessionSummaryView[]>;
  listRuns(sessionId: string): Promise<RunView[]>;
  skills(sessionId: string): Promise<SkillsResponse>;
  agents(sessionId: string): Promise<AgentsResponse>;
  jobs(sessionId: string): Promise<JobView[]>;
  childRuns(runId: string): Promise<RunView[]>;
  setMcpServers(sessionId: string, servers: Readonly<Record<string, McpServerConfig>>, screen?: SessionScreen): Promise<SessionView>;
  setPermissionMode(sessionId: string, mode: PermissionMode): Promise<SessionView>;
  setModel(sessionId: string, model: string): Promise<SessionView>;
  setEffort(sessionId: string, effort: string | null): Promise<SessionView>;
  setAgentMode(sessionId: string, mode: string): Promise<SessionView>;
  setOutputStyle(sessionId: string, outputStyle: OutputStyle | null): Promise<SessionView>;
  renameSession(sessionId: string, name: string | null): Promise<SessionView>;
  setSessionInbound(sessionId: string, inbound: SessionInboundPolicy | null): Promise<SessionView>;
  activeSessions(options?: { callerSessionId?: string; includeSelf?: boolean }): Promise<ActiveSessionView[]>;
  sendSessionMessage(request: SendSessionMessageRequest): Promise<SendSessionMessageResult>;
  peerMessages(sessionId: string, state?: PeerMessageState): Promise<PeerMessageView[]>;
  resolvePeerMessage(sessionId: string, messageId: string, decision: PeerMessageDecision): Promise<PeerMessageView>;
  updateSession(sessionId: string, update: SessionUpdate): Promise<SessionView>;
  createRun(sessionId: string, input: string, options?: CreateRunOptions): Promise<{ run: RunView; location: string }>;
  compact(sessionId: string, instructions?: string): Promise<RunView>;
  getRun(id: string): Promise<RunView>;
  inboxAdd(sessionId: string, delivery: InboxDelivery, text: string, images?: readonly ImageAttachment[], attachMentions?: boolean): Promise<InboxAddResponse>;
  inboxWithdraw(id: string): Promise<InboxWithdrawResponse>;
  inboxList(sessionId: string): Promise<InboxRowView[]>;
  runSuccessor(runId: string): Promise<RunView | undefined>;
  userShell(sessionId: string, command: string, include: boolean, io: UserShellIo): Promise<UserShellEnd>;
  stopUserShell(sessionId: string): Promise<void>;
  pendingUserShell(sessionId: string): Promise<UserShellRecord[]>;
  terminal(sessionId: string, signal?: AbortSignal): Promise<TerminalView | null>;
  openTerminal(sessionId: string, size: { cols: number; rows: number }, signal?: AbortSignal): Promise<OpenTerminalResponse>;
  closeTerminal(sessionId: string, signal?: AbortSignal): Promise<boolean>;
  terminals(signal?: AbortSignal): Promise<Array<TerminalView & { sessionId: string }>>;
  computerUseStatus(sessionId: string, signal?: AbortSignal): Promise<ComputerUseStatusView>;
  computerUseDoctor(signal?: AbortSignal, options?: { prompt?: boolean }): Promise<ComputerUseDoctorView>;
  computerUseToggle(sessionId: string, enabled: boolean, signal?: AbortSignal): Promise<ComputerUseActionResponse>;
  computerUseViewer(sessionId: string, action: ComputerUseViewerCommand, signal?: AbortSignal): Promise<ComputerUseActionResponse>;
  computerUseTakeover(sessionId: string, sessionKey?: string, signal?: AbortSignal): Promise<ComputerUseActionResponse>;
  computerUseResume(sessionId: string, sessionKey?: string, signal?: AbortSignal): Promise<ComputerUseActionResponse>;
  computerUseStop(sessionId: string, signal?: AbortSignal): Promise<ComputerUseActionResponse>;
  computerUseVerify(sessionId: string, specPath: string, signal?: AbortSignal): Promise<ComputerUseVerifyResponse>;
  cancel(id: string): Promise<{ status: 200 | 202; run: RunView }>;
  trace(runId: string): Promise<RunTraceView>;
  toolResult(runId: string, callId: string, offset: number): Promise<ToolResultPage>;
  approvals(runId: string): Promise<ApprovalView[]>;
  runApprovals(runId: string): Promise<RunApprovals>;
  getApproval(id: string): Promise<ApprovalView>;
  resolveApproval(id: string, optionId: string): Promise<ResolvedApproval>;
  skills(sessionId: string): Promise<SkillsResponse>;
  elicitations(runId: string): Promise<ElicitationView[]>;
  getElicitation(id: string): Promise<ElicitationView>;
  resolveElicitation(id: string, responses: Readonly<Record<string, ElicitationAnswerRecord>>): Promise<ResolvedElicitation>;
  mcpServers(sessionId: string): Promise<McpServerView[]>;
  startWarnings(sessionId: string): Promise<{ message: string; asked: boolean }[]>;
  markWarningsShown(sessionId: string, messages: readonly string[]): Promise<string[]>;
  startMcpAuthorization(sessionId: string, server: string): Promise<McpAuthorizationView>;
  mcpAuthorization(sessionId: string, server: string): Promise<McpAuthorizationView>;
  cancelMcpAuthorization(sessionId: string, server: string): Promise<void>;
  folderMcpServers(folder: McpFolder): Promise<McpServerView[]>;
  startFolderMcpAuthorization(folder: McpFolder, server: string): Promise<McpAuthorizationView>;
  folderMcpAuthorization(cwd: string, server: string): Promise<McpAuthorizationView>;
  cancelFolderMcpAuthorization(cwd: string, server: string): Promise<void>;
  lspStatus(folder: McpFolder): Promise<LspStatusView>;
  lspRestart(folder: McpFolder, server?: string): Promise<string[]>;
  lspStop(folder: McpFolder, server?: string): Promise<string[]>;
  memories(filter?: MemoryFilter): Promise<MemoryView[]>;
  lastReflection(project: string): Promise<ReflectionJobView | null>;
  runReflection(runId: string): Promise<RunReflectionView>;
  runAnsweredBy(runId: string): Promise<RunAnsweredByView>;
  suggestion(sessionId: string, runId: string, signal: AbortSignal): Promise<string | null>;
  memory(id: string): Promise<MemoryView>;
  addMemory(request: AddMemoryRequest): Promise<MemoryView>;
  editMemory(id: string, request: EditMemoryRequest): Promise<MemoryView>;
  deleteMemory(id: string): Promise<void>;
  memoryHistory(id: string): Promise<MemoryView[]>;
  acceptMemory(id: string): Promise<MemoryView>;
  rejectMemory(id: string): Promise<MemoryView>;
  restoreMemory(id: string): Promise<MemoryView>;
  promoteMemory(id: string, skill: string): Promise<string>;
  verifyMemories(): Promise<MemoryVerificationReport>;
  verifyTraceLedger(runId: string): Promise<TraceLedgerVerificationReport>;
  traceAttestationEvidence(runId: string): Promise<TraceAttestationEvidence>;
  inspector(sessionId: string): Promise<InspectorSnapshot>;
  inspectorExcludeContextItem(sessionId: string, request: InspectorContextExcludeRequest): Promise<InspectorSnapshot>;
  inspectorControlMemory(sessionId: string, request: InspectorMemoryControlRequest): Promise<InspectorSnapshot>;
  inspectorSearchMemories(sessionId: string, request: InspectorMemorySearchRequest): Promise<InspectorMemoryRetrievalTrace>;
  memoryJudgements(project: string): Promise<MemoryJudgementView[]>;
  memoryJudgement(memoryId: string): Promise<MemoryJudgementView>;
  markMemoryJudgementsShown(memoryIds: readonly string[]): Promise<void>;
  rules(project: string): Promise<GoverningFactView[]>;
  addRule(request: AddRuleRequest): Promise<RuleAddResponse>;
  retireRule(id: string): Promise<GoverningFactView>;
  ruleHistory(id: string): Promise<GoverningFactView[]>;
  ignoreMarker(name: string): Promise<void>;
  policyGovernance(project: string): Promise<PolicyGovernanceResponse>;
  policyVerify(request: PolicyVerifyRequest): Promise<PolicyVerifyResponse>;
  skillsInspect(project: string, name?: string): Promise<SkillsInspectResponse>;
  runSkillSource(runId: string): Promise<RunSkillSourceResponse>;
  evolveSkill(runId: string, request: SkillEvolveRequest, signal?: AbortSignal): Promise<SkillEvolveResponse>;
  undoSession(sessionId: string, request: SessionUndoRequest, signal?: AbortSignal): Promise<SessionUndoResponse>;
  forkSession(sessionId: string, request: SessionForkRequest, signal?: AbortSignal): Promise<SessionForkResponse>;
  listWorktrees(cwd: string, options?: { includePullRequests?: boolean; signal?: AbortSignal }): Promise<WorktreeActionResponse>;
  mutateWorktree(cwd: string, request: WorktreeActionRequest, signal?: AbortSignal): Promise<WorktreeActionResponse>;
  mcpQuotaStatus(signal?: AbortSignal): Promise<McpQuotaStatusResponse>;
  reapMcpServers(request: McpReapRequest, signal?: AbortSignal): Promise<McpReapResponse>;
  consultAdvisor(sessionId: string, request: AdvisorConsultRequest, signal?: AbortSignal): Promise<AdvisorConsultResponse>;
  watchJob(sessionId: string, jobId: string, request: JobWatchRequest, signal?: AbortSignal): Promise<JobWatchResponse>;
  codeGraph(request: CodeGraphRequest, signal?: AbortSignal): Promise<CodeGraphResponse>;
  listOracles(request: OracleListRequest, signal?: AbortSignal): Promise<OracleListResponse>;
  evolveOracles(request: OracleEvolveRequest, signal?: AbortSignal): Promise<OracleEvolveResponse>;
  checkOracles(request: OracleCheckRequest, signal?: AbortSignal): Promise<OracleCheckResponse>;
  mutateOracle(request: OracleMutateRequest, signal?: AbortSignal): Promise<OracleMutateResponse>;
  runAppProof(request: AppProofRequest, signal?: AbortSignal): Promise<AppProofResponse>;
  workspaceChanges(request: WorkspaceChangesRequest, signal?: AbortSignal): Promise<WorkspaceChangesResponse>;
  botStatus(signal?: AbortSignal): Promise<BotStatusSnapshot>;
  streamBotEvents(onSnapshot: (snapshot: BotStatusSnapshot) => void, signal: AbortSignal): Promise<void>;
  createBot(request: BotCreateRequest, signal?: AbortSignal): Promise<BotRecord>;
  getBot(botIdOrName: string, signal?: AbortSignal): Promise<{ bot: BotRecord; memory: string }>;
  updateBot(botIdOrName: string, request: BotUpdateRequest, signal?: AbortSignal): Promise<BotRecord>;
  deleteBot(botIdOrName: string, signal?: AbortSignal): Promise<void>;
  triggerBot(botIdOrName: string, request: BotTriggerRequest, signal?: AbortSignal): Promise<BotTriggerResponse>;
  createBotRoutine(request: BotRoutineCreateRequest, signal?: AbortSignal): Promise<BotRoutineMutationResponse>;
  updateBotRoutine(routineId: string, request: BotRoutineUpdateRequest, signal?: AbortSignal): Promise<BotRoutineMutationResponse>;
  deleteBotRoutine(routineId: string, signal?: AbortSignal): Promise<void>;
  pauseAllBots(reason?: string, signal?: AbortSignal): Promise<BotStatusSnapshot>;
  resumeAllBots(signal?: AbortSignal): Promise<BotStatusSnapshot>;
  handoffBot(request: BotHandoffRequest, signal?: AbortSignal): Promise<BotTriggerResponse>;
  listBotInbox(unreadOnly?: boolean, signal?: AbortSignal): Promise<{ items: BotInboxItem[] }>;
  markBotInboxRead(itemId: string, signal?: AbortSignal): Promise<BotInboxItem>;
  resolveBotInbox(itemId: string, decision: BotInboxResolveDecision, signal?: AbortSignal): Promise<BotInboxItem>;
  triggerBotWebhook(slug: string, bearerToken: string | undefined, payload: unknown, signal?: AbortSignal): Promise<BotWebhookTriggerResponse>;
  factoryStatus(signal?: AbortSignal): Promise<FactoryStatusSnapshot>;
  streamFactoryEvents(onSnapshot: (snapshot: FactoryStatusSnapshot) => void, signal: AbortSignal): Promise<void>;
  getFactoryItem(idOrNumber: string, signal?: AbortSignal): Promise<{ item: FactoryItem }>;
  createFactoryItem(request: FactoryCreateItemRequest, signal?: AbortSignal): Promise<FactoryMutationResponse>;
  deleteFactoryItem(idOrNumber: string, signal?: AbortSignal): Promise<void>;
  dispatchFactoryItem(idOrNumber: string, request?: FactoryDispatchRequest, signal?: AbortSignal): Promise<FactoryMutationResponse>;
  approveFactoryItem(idOrNumber: string, request?: FactoryApproveRequest, signal?: AbortSignal): Promise<FactoryMutationResponse>;
  rejectFactoryItem(idOrNumber: string, request?: FactoryRejectRequest, signal?: AbortSignal): Promise<FactoryMutationResponse>;
  approveAllFactoryItems(lane?: FactoryLane, signal?: AbortSignal): Promise<FactoryBatchApproveResponse>;
  pauseFactory(reason?: string, signal?: AbortSignal): Promise<FactoryStatusSnapshot>;
  resumeFactory(signal?: AbortSignal): Promise<FactoryStatusSnapshot>;
  updateFactoryConfig(request: FactoryUpdateConfigRequest, signal?: AbortSignal): Promise<FactoryConfig>;
  guidelines(): Promise<GuidelinesResponse>;
  adoptGuideline(request: AdoptGuidelineRequest): Promise<GuidelineView>;
  rollbackGuideline(version: number): Promise<GuidelineView>;
  recordContextCharge(request: RecordContextChargeRequest): Promise<ContextChargeView>;
  reportFacts(request: { cursor: string | null; limit: number }): Promise<ReportPage>;
  reportReviews(request: { cursor: string | null; limit: number }): Promise<ReviewPage>;
  storeReview(request: StoreReviewRequest): Promise<PermissionReviewView>;
  reportCost(runIds: readonly string[]): Promise<RunCostView[]>;
  reportRecompute(runIds: readonly string[]): Promise<ReportRecomputePage>;
  traceContent(runId: string, request: { after: number; limit: number }): Promise<TraceContentPage>;
  cost(filter?: CostFilter): Promise<CostReportView>;
  costText(filter?: CostFilter): Promise<string>;
  costBreakdown(filter?: CostFilter): Promise<CostBreakdownView>;
  costBreakdownText(filter?: CostFilter): Promise<string>;
  trust(path: string): Promise<TrustView>;
  setTrust(path: string, decision: 'trusted' | 'untrusted'): Promise<TrustView>;
  clearTrust(path: string): Promise<void>;
  trustItems(path: string, server?: string): Promise<TrustItemsView>;
  streamEvents(runId: string, options?: EventsOptions): AsyncGenerator<RunEventFrame>;
  streamSessionEvents(sessionId: string, options?: EventsOptions): AsyncGenerator<RunEventFrame>;
  close(): Promise<void>;
};

const JSON_HEADERS = { 'content-type': 'application/json' } as const;

const CLIENTS_PATH = '/v1/clients';

export const eventsQueryOf = (options: EventsOptions): string => {
  const params = new URLSearchParams();
  if (options.after !== undefined) params.set('after', String(options.after));
  if (options.coalesce !== undefined) params.set('coalesce', options.coalesce);
  const query = params.toString();
  return query === '' ? '' : `?${query}`;
};

export const eventsHeadersOf = (options: EventsOptions): Record<string, string> => ({
  accept: 'text/event-stream',
  ...(options.lastEventId === undefined ? {} : { 'last-event-id': String(options.lastEventId) }),
});

export const createRunBody = (input: string, options: CreateRunOptions = {}): Record<string, unknown> => ({
  input,
  ...(options.history === undefined ? {} : { history: options.history }),
  ...(options.skill === undefined ? {} : { skill: options.skill }),
  ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  ...(options.limits === undefined ? {} : { limits: options.limits }),
  ...(options.images === undefined || options.images.length === 0 ? {} : { images: options.images }),
  ...(options.attachMentions === true ? { attachMentions: true } : {}),
  ...(options.mandate === undefined ? {} : { mandate: options.mandate }),
  ...(options.issue === undefined ? {} : { issue: { url: options.issue } }),
  ...(options.synthetic === undefined ? {} : { synthetic: options.synthetic }),
});

const parsed = (text: string, description: string): unknown => {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ContractViolation(description, `not JSON (${error instanceof Error ? error.message : String(error)})`);
  }
};

const fieldOf = (body: unknown, key: string, description: string): unknown => {
  if (!isRecord(body) || !(key in body)) throw new ContractViolation(description, `missing ${key}`);
  return body[key];
};

const listOf = (body: unknown, key: string, description: string): unknown[] => {
  const list = fieldOf(body, key, description);
  if (!Array.isArray(list)) throw new ContractViolation(description, `${key} is not a list`);
  return list;
};

const movedOf = (data: string, description: string): DaemonMoved => {
  const body = parsed(data, description);
  if (!isRecord(body) || typeof body['generation'] !== 'number' || typeof body['version'] !== 'string') throw new ContractViolation(description, `a ${DAEMON_CURRENT_EVENT} frame without a generation and a version: ${data}`);
  return new DaemonMoved(body['generation'], body['version']);
};

const failedOf = (data: string, description: string): StreamFailed => {
  const body = parsed(data, description);
  if (!isRecord(body) || typeof body['code'] !== 'string' || typeof body['message'] !== 'string') throw new ContractViolation(description, `a ${STREAM_FAILED_EVENT} frame without a code and a message: ${data}`);
  return new StreamFailed(description, body['code'], body['message']);
};

const errorCodeIn = (codes: ReadonlySet<string>) => (error: unknown): string | undefined => {
  for (let current: unknown = error; isRecord(current); current = current['cause']) {
    if (typeof current['code'] === 'string' && codes.has(current['code'])) return current['code'];
  }
  return undefined;
};

const socketErrorCodeOf = errorCodeIn(RESENT_SOCKET_CODES);

const DAEMON_ABSENT_CODES: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ENOENT']);

const daemonAbsentCodeOf = errorCodeIn(DAEMON_ABSENT_CODES);

const frameOf = (event: { id?: string; event?: string; data: string }, description: string): RunEventFrame => {
  if (event.id === undefined && event.event === DAEMON_CURRENT_EVENT) throw movedOf(event.data, description);
  if (event.id === undefined && event.event === STREAM_FAILED_EVENT) throw failedOf(event.data, description);
  if (event.id === undefined) throw new ContractViolation(description, `an event without an id: ${event.data}`);
  const id = Number(event.id);
  if (!Number.isInteger(id)) throw new ContractViolation(description, `an event with a non-integer id ${event.id}`);
  return { id, event: event.event, data: checkRunEvent(parsed(event.data, description), description) };
};

export type SessionUpdate = { screen?: SessionScreen; permissionMode?: PermissionMode; model?: string; effort?: string | null; agentMode?: string; outputStyle?: OutputStyle | null; name?: string | null; inbound?: SessionInboundPolicy | null };

export type McpFolder = { cwd: string; env: Readonly<Record<string, string>> };

const NO_SEGMENT = new Set(['', '.', '..']);

export const pathSegment = (value: string): string => {
  if (NO_SEGMENT.has(value)) throw new UsageError(messageOf('notAnId', 'cli', { value }));
  return encodeURIComponent(value);
};

export type RunApprovals = { readonly pending: readonly ApprovalView[]; readonly settled: readonly ApprovalView[] };

export type RuntimeClientOptions = { resolveSocket: SocketResolver; clock: Pick<CliClock, 'now' | 'sleep'>; personCapability: () => Promise<string>; surface?: Surface; onMoved?: () => Promise<void>; restoreConnection?: () => Promise<void> };

export const createRuntimeClient = (options: RuntimeClientOptions): RuntimeClient =>
  clientOver(options, createUdsClient(options.resolveSocket, { connectTimeoutMs: HOST_READ_BOUND_MS, headersTimeoutMs: HOST_READ_BOUND_MS }));

type SendAttempt<T> = { kind: 'accepted'; value: T } | { kind: 'refused'; response: UdsResponse; failure: RunApiError };

const clientOver = (options: RuntimeClientOptions, http: ReturnType<typeof createUdsClient>): RuntimeClient => {

  const personHeaders = async (): Promise<Record<string, string>> => ({ [PERSON_CAPABILITY_HEADER]: await options.personCapability(), ...(options.surface === undefined ? {} : { [SURFACE_HEADER]: options.surface }) });

  const resendWhenMoved = async <T>(attempt: () => Promise<SendAttempt<T>>): Promise<T> => {
    for (let movedResends = 0; ; ) {
      const outcome = await attempt();
      if (outcome.kind === 'accepted') return outcome.value;
      const { response, failure } = outcome;
      if (response.status !== 503 || !RESENT_REFUSAL_CODES.has(failure.code) || movedResends >= MOVED_RESENDS) throw failure;
      const retryAfterMs = parseRetryAfter(response.headers['retry-after'], options.clock.now());
      if (retryAfterMs === undefined) throw failure;
      await options.onMoved?.();
      movedResends += 1;
      await options.clock.sleep(retryAfterMs);
    }
  };

  const send = async (
    method: string,
    path: string,
    expected: readonly number[],
    init: { body?: unknown; headers?: Record<string, string>; raw?: true; signal?: AbortSignal; direct?: true } = {},
  ): Promise<{ response: UdsResponse; body: unknown }> => {
    const description = `${method} ${path}`;
    const headers: Record<string, string> = { ...(await personHeaders()), ...(init.body === undefined ? {} : JSON_HEADERS), ...init.headers };
    if (init.direct === true) {
      const answered = await http.request({
        method,
        path,
        headers,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        ...(init.signal === undefined ? {} : { signal: init.signal }),
      });
      const answer = await answered.text();
      if (!expected.includes(answered.status)) throw new RunApiError(description, answered.status, answer);
      return { response: answered, body: answered.status === 204 ? undefined : init.raw === true ? answer : parsed(answer, description) };
    }
    const repeatable = REPEATABLE_METHODS.has(method) || (method === 'POST' && headers['idempotency-key'] !== undefined);
    const record = path.startsWith(CLIENTS_PATH) ? undefined : self.clientRecord;
    const recordId = record === undefined ? undefined : await record.ready();
    if (recordId !== undefined) headers[CLIENT_ID_HEADER] = recordId;
    let renewed = false;
    let socketResends = 0;
    let restored = false;
    return resendWhenMoved(async () => {
      for (;;) {
        let response: UdsResponse;
        try {
          response = await http.request({
            method,
            path,
            headers,
            ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
            ...(init.signal === undefined ? {} : { signal: init.signal }),
          });
        } catch (error) {
          if (!restored && options.restoreConnection !== undefined && daemonAbsentCodeOf(error) !== undefined) {
            restored = true;
            await options.restoreConnection();
            continue;
          }
          if (!repeatable || socketResends >= SOCKET_ERROR_RESENDS || socketErrorCodeOf(error) === undefined) throw error;
          socketResends += 1;
          continue;
        }
        const text = await response.text();
        if (expected.includes(response.status)) return { kind: 'accepted', value: { response, body: response.status === 204 ? undefined : init.raw === true ? text : parsed(text, description) } };
        const failure = new RunApiError(description, response.status, text);
        if (record !== undefined && recordId !== undefined && !renewed && CLIENT_REFUSAL_CODES.has(failure.code)) {
          renewed = true;
          const renewedId = await record.renew();
          if (renewedId === undefined) return { kind: 'refused', response, failure };
          headers[CLIENT_ID_HEADER] = renewedId;
          continue;
        }
        return { kind: 'refused', response, failure };
      }
    });
  };

  const sessionOf = (body: unknown, description: string): SessionView => checkSession(fieldOf(body, 'session', description), description);

  const runOf = (body: unknown, description: string): RunView => checkRun(fieldOf(body, 'run', description), description);

  const health = async (): Promise<RunHealth> => {
    const { body } = await send('GET', '/v1/health', [200]);
    return checkHealth(body, 'GET /v1/health');
  };

  const agentAccounts = async (checking: AgentChecking): Promise<PlanAgentAccountsResponse> => {
    const target = agentAccountsTargetOf(checking);
    const { body } = await send('GET', target, [200]);
    if (!isAgentAccountsResponse(body)) throw new Error(malformedAnswerText('GET', target, 'an account list'));
    return body;
  };

  const createSession = async (input: CreateSessionInput): Promise<CreatedSession> => {
    const description = 'POST /v1/sessions';
    const { body } = await send('POST', '/v1/sessions', [201], {
      body: {
        cwd: input.cwd,
        env: input.env,
        ...(input.permissionMode === undefined ? {} : { permissionMode: input.permissionMode }),
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.effort === undefined ? {} : { effort: input.effort }),
        ...(input.agentMode === undefined ? {} : { agentMode: input.agentMode }),
        ...(input.bypassAllowed === undefined ? {} : { bypassAllowed: input.bypassAllowed }),
        ...(input.sandboxNetwork === undefined ? {} : { sandboxNetwork: input.sandboxNetwork }),
        ...(input.mcpServers === undefined ? {} : { mcpServers: input.mcpServers }),
        ...(input.terminalUi === undefined ? {} : { terminalUi: input.terminalUi }),
        ...(input.screen === undefined ? {} : { screen: input.screen }),
      },
    });
    const stripped = listOf(body, 'strippedEnvKeys', description);
    if (!stripped.every((key): key is string => typeof key === 'string')) throw new ContractViolation(description, 'strippedEnvKeys holds a non-string');
    if (!isRecord(body) || !('trustNotice' in body)) return { session: sessionOf(body, description), strippedEnvKeys: stripped };
    const trustNotice = body['trustNotice'];
    if (typeof trustNotice !== 'string') throw new ContractViolation(description, 'trustNotice is not a string');
    return { session: sessionOf(body, description), strippedEnvKeys: stripped, trustNotice };
  };

  const getSession = async (id: string): Promise<SessionView> => {
    const path = `/v1/sessions/${pathSegment(id)}`;
    const { body } = await send('GET', path, [200]);
    return sessionOf(body, `GET ${path}`);
  };

  const listRuns = async (sessionId: string): Promise<RunView[]> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/runs`;
    const { body } = await send('GET', path, [200]);
    return listOf(body, 'runs', `GET ${path}`).map((entry) => checkRun(entry, `GET ${path}`));
  };

  const skills = async (sessionId: string): Promise<SkillsResponse> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/skills`;
    const { body } = await send('GET', path, [200]);
    return checkSkills(body, `GET ${path}`);
  };

  const agents = async (sessionId: string): Promise<AgentsResponse> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/agents`;
    const { body } = await send('GET', path, [200]);
    return checkAgents(body, `GET ${path}`);
  };

  const jobs = async (sessionId: string): Promise<JobView[]> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/jobs`;
    const { body } = await send('GET', path, [200]);
    return checkJobs(body, `GET ${path}`).jobs;
  };

  const childRuns = async (runId: string): Promise<RunView[]> => {
    const path = `/v1/runs/${pathSegment(runId)}/children`;
    const { body } = await send('GET', path, [200]);
    return listOf(body, 'runs', `GET ${path}`).map((entry) => checkRun(entry, `GET ${path}`));
  };

  const setMcpServers = async (sessionId: string, servers: Readonly<Record<string, McpServerConfig>>, screen?: SessionScreen): Promise<SessionView> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}`;
    const { body } = await send('PATCH', path, [200], { body: { mcpServers: servers, ...(screen === undefined ? {} : { screen }) } });
    return sessionOf(body, `PATCH ${path}`);
  };

  const listSessions = async (cwd?: string): Promise<SessionView[]> => {
    const description = 'GET /v1/sessions';
    const sessions: SessionView[] = [];
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ ...(cwd === undefined ? {} : { cwd }), ...(cursor === null ? {} : { cursor }) }).toString();
      const { body } = await send('GET', query === '' ? '/v1/sessions' : `/v1/sessions?${query}`, [200]);
      sessions.push(...listOf(body, 'sessions', description).map((entry) => checkSession(entry, description)));
      const next = fieldOf(body, 'next', description);
      if (next !== null && typeof next !== 'string') throw new ContractViolation(description, 'next is neither a cursor nor null');
      cursor = next;
    } while (cursor !== null);
    return sessions;
  };

  const sessionSummaries = async (cwd?: string, signal?: AbortSignal): Promise<SessionSummaryView[]> => {
    const query = cwd === undefined ? '' : `?${new URLSearchParams({ cwd }).toString()}`;
    const path = `/v1/sessions/summaries${query}`;
    const { body } = await send('GET', path, [200], signal === undefined ? {} : { signal });
    return checkSessionSummaries(body, 'GET /v1/sessions/summaries').sessions;
  };

  const updateSession = async (sessionId: string, update: SessionUpdate): Promise<SessionView> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}`;
    const { body } = await send('PATCH', path, [200], { body: update });
    return sessionOf(body, `PATCH ${path}`);
  };

  const setPermissionMode = (sessionId: string, mode: PermissionMode): Promise<SessionView> => updateSession(sessionId, { permissionMode: mode });

  const setModel = (sessionId: string, model: string): Promise<SessionView> => updateSession(sessionId, { model });

  const setEffort = (sessionId: string, effort: string | null): Promise<SessionView> => updateSession(sessionId, { effort });

  const setAgentMode = (sessionId: string, mode: string): Promise<SessionView> => updateSession(sessionId, { agentMode: mode });

  const setOutputStyle = (sessionId: string, outputStyle: OutputStyle | null): Promise<SessionView> => updateSession(sessionId, { outputStyle });

  const renameSession = (sessionId: string, name: string | null): Promise<SessionView> => updateSession(sessionId, { name });

  const setSessionInbound = (sessionId: string, inbound: SessionInboundPolicy | null): Promise<SessionView> => updateSession(sessionId, { inbound });

  const activeSessions = async (activeOptions: { callerSessionId?: string; includeSelf?: boolean } = {}): Promise<ActiveSessionView[]> => {
    const query = new URLSearchParams({
      ...(activeOptions.callerSessionId === undefined ? {} : { callerSessionId: activeOptions.callerSessionId }),
      ...(activeOptions.includeSelf === true ? { includeSelf: '1' } : {}),
    }).toString();
    const path = query === '' ? '/v1/sessions/active' : `/v1/sessions/active?${query}`;
    const { body } = await send('GET', path, [200]);
    return checkActiveSessions(body, `GET ${path}`).sessions;
  };

  const sendSessionMessage = async (request: SendSessionMessageRequest): Promise<SendSessionMessageResult> => {
    const { body } = await send('POST', '/v1/sessions/messages', [200], { body: request });
    return checkSendSessionMessage(body, 'POST /v1/sessions/messages');
  };

  const peerMessages = async (sessionId: string, state?: PeerMessageState): Promise<PeerMessageView[]> => {
    const query = state === undefined ? '' : `?state=${encodeURIComponent(state)}`;
    const path = `/v1/sessions/${pathSegment(sessionId)}/messages${query}`;
    const { body } = await send('GET', path, [200]);
    return checkPeerMessages(body, `GET ${path}`).messages;
  };

  const resolvePeerMessage = async (sessionId: string, messageId: string, decision: PeerMessageDecision): Promise<PeerMessageView> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/messages/${pathSegment(messageId)}/resolve`;
    const { body } = await send('POST', path, [200], { body: { decision } });
    return checkResolvePeerMessage(body, `POST ${path}`).message;
  };

  const createRun = async (sessionId: string, input: string, runOptions: CreateRunOptions = {}): Promise<{ run: RunView; location: string }> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/runs`;
    const { response, body } = await send('POST', path, [202], {
      body: createRunBody(input, runOptions),
      ...(runOptions.idempotencyKey === undefined ? {} : { headers: { 'idempotency-key': runOptions.idempotencyKey } }),
    });
    const location = response.headers['location'];
    if (location === undefined) throw new ContractViolation(`POST ${path}`, 'no Location header');
    return { run: runOf(body, `POST ${path}`), location };
  };

  const compact = async (sessionId: string, instructions?: string): Promise<RunView> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/compact`;
    const { body } = await send('POST', path, [202], { body: instructions === undefined ? {} : { instructions } });
    return runOf(body, `POST ${path}`);
  };

  const getRun = async (id: string): Promise<RunView> => {
    const path = `/v1/runs/${pathSegment(id)}`;
    const { body } = await send('GET', path, [200]);
    return runOf(body, `GET ${path}`);
  };

  const inboxAdd = async (sessionId: string, delivery: InboxDelivery, text: string, images: readonly ImageAttachment[] = [], attachMentions = false): Promise<InboxAddResponse> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/inbox`;
    const { body } = await send('POST', path, [201], { body: { delivery, text, ...(images.length === 0 ? {} : { images }), ...(attachMentions ? { attachMentions: true } : {}) } });
    return checkInboxAdd(body, `POST ${path}`);
  };

  const inboxWithdraw = async (id: string): Promise<InboxWithdrawResponse> => {
    const path = `/v1/inbox/${pathSegment(id)}/withdraw`;
    const { body } = await send('POST', path, [200]);
    return checkInboxWithdraw(body, `POST ${path}`);
  };

  const inboxList = async (sessionId: string): Promise<InboxRowView[]> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/inbox`;
    const { body } = await send('GET', path, [200]);
    return checkInbox(body, `GET ${path}`).pending;
  };

  const runSuccessor = async (runId: string): Promise<RunView | undefined> => {
    const path = `/v1/runs/${pathSegment(runId)}/successor`;
    const { body } = await send('GET', path, [200]);
    const { successor } = checkRunSuccessor(body, `GET ${path}`);
    return successor === null ? undefined : successor;
  };

  const cancel = async (id: string): Promise<{ status: 200 | 202; run: RunView }> => {
    const path = `/v1/runs/${pathSegment(id)}/cancel`;
    const { response, body } = await send('POST', path, [200, 202]);
    return { status: response.status === 200 ? 200 : 202, run: runOf(body, `POST ${path}`) };
  };

  const trace = async (runId: string): Promise<RunTraceView> => {
    const path = `/v1/runs/${pathSegment(runId)}/trace`;
    const { body } = await send('GET', path, [200]);
    return checkTrace(body, `GET ${path}`);
  };

  const toolResult = async (runId: string, callId: string, offset: number): Promise<ToolResultPage> => {
    const path = `/v1/runs/${pathSegment(runId)}/tool-results/${pathSegment(callId)}?offset=${offset}`;
    const { body } = await send('GET', path, [200]);
    return checkToolResultPage(body, `GET ${path}`);
  };

  const approvals = async (runId: string): Promise<ApprovalView[]> => {
    const path = `/v1/runs/${pathSegment(runId)}/approvals`;
    const { body } = await send('GET', path, [200]);
    return listOf(body, 'approvals', `GET ${path}`).map((entry) => checkApproval(entry, `GET ${path}`));
  };

  const runApprovals = async (runId: string): Promise<RunApprovals> => {
    const path = `/v1/runs/${pathSegment(runId)}/approvals`;
    const { body } = await send('GET', path, [200]);
    return {
      pending: listOf(body, 'approvals', `GET ${path}`).map((entry) => checkApproval(entry, `GET ${path}`)),
      settled: listOf(body, 'settled', `GET ${path}`).map((entry) => checkApproval(entry, `GET ${path}`)),
    };
  };

  const getApproval = async (id: string): Promise<ApprovalView> => {
    const path = `/v1/approvals/${pathSegment(id)}`;
    const { body } = await send('GET', path, [200]);
    return checkApproval(fieldOf(body, 'approval', `GET ${path}`), `GET ${path}`);
  };

  const resolveApproval = async (id: string, optionId: string): Promise<ResolvedApproval> => {
    const path = `/v1/approvals/${pathSegment(id)}`;
    const { body } = await send('POST', path, [200], { body: { optionId } });
    return { approval: checkApproval(fieldOf(body, 'approval', `POST ${path}`), `POST ${path}`), run: runOf(body, `POST ${path}`) };
  };

  const elicitations = async (runId: string): Promise<ElicitationView[]> => {
    const path = `/v1/runs/${pathSegment(runId)}/elicitations`;
    const { body } = await send('GET', path, [200]);
    return listOf(body, 'elicitations', `GET ${path}`).map((entry) => checkElicitation(entry, `GET ${path}`));
  };

  const getElicitation = async (id: string): Promise<ElicitationView> => {
    const path = `/v1/elicitations/${pathSegment(id)}`;
    const { body } = await send('GET', path, [200]);
    return checkElicitation(fieldOf(body, 'elicitation', `GET ${path}`), `GET ${path}`);
  };

  const resolveElicitation = async (id: string, responses: Readonly<Record<string, ElicitationAnswerRecord>>): Promise<ResolvedElicitation> => {
    const path = `/v1/elicitations/${pathSegment(id)}`;
    const { body } = await send('POST', path, [200], { body: { responses } });
    return { elicitation: checkElicitation(fieldOf(body, 'elicitation', `POST ${path}`), `POST ${path}`), run: runOf(body, `POST ${path}`) };
  };

  const mcpServers = async (sessionId: string): Promise<McpServerView[]> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/mcp/servers`;
    const { body } = await send('GET', path, [200]);
    return checkMcpServers(body, `GET ${path}`).servers;
  };

  const startWarnings = async (sessionId: string): Promise<{ message: string; asked: boolean }[]> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/warnings/start`;
    const { body } = await send('POST', path, [200]);
    return checkStartWarnings(body, `POST ${path}`).shown;
  };

  const markWarningsShown = async (sessionId: string, messages: readonly string[]): Promise<string[]> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/warnings/shown`;
    const { body } = await send('POST', path, [200], { body: { messages } });
    return checkMarkWarningsShown(body, `POST ${path}`).shown;
  };

  const authorizationPath = (sessionId: string, server: string): string => `/v1/sessions/${pathSegment(sessionId)}/mcp/servers/${pathSegment(server)}/authorization`;

  const startMcpAuthorization = async (sessionId: string, server: string): Promise<McpAuthorizationView> => {
    const path = authorizationPath(sessionId, server);
    const { body } = await send('POST', path, [202]);
    return checkMcpAuthorization(fieldOf(body, 'authorization', `POST ${path}`), `POST ${path}`);
  };

  const mcpAuthorization = async (sessionId: string, server: string): Promise<McpAuthorizationView> => {
    const path = authorizationPath(sessionId, server);
    const { body } = await send('GET', path, [200]);
    return checkMcpAuthorization(fieldOf(body, 'authorization', `GET ${path}`), `GET ${path}`);
  };

  const cancelMcpAuthorization = async (sessionId: string, server: string): Promise<void> => {
    await send('DELETE', authorizationPath(sessionId, server), [204]);
  };

  const folderAuthorizationPath = (server: string): string => `/v1/mcp/servers/${pathSegment(server)}/authorization`;

  const folderQuery = (cwd: string): string => `?cwd=${encodeURIComponent(cwd)}`;

  const folderMcpServers = async (folder: McpFolder): Promise<McpServerView[]> => {
    const path = '/v1/mcp/servers';
    const { body } = await send('POST', path, [200], { body: folder });
    return checkMcpServers(body, `POST ${path}`).servers;
  };

  const startFolderMcpAuthorization = async (folder: McpFolder, server: string): Promise<McpAuthorizationView> => {
    const path = folderAuthorizationPath(server);
    const { body } = await send('POST', path, [202], { body: folder });
    return checkMcpAuthorization(fieldOf(body, 'authorization', `POST ${path}`), `POST ${path}`);
  };

  const folderMcpAuthorization = async (cwd: string, server: string): Promise<McpAuthorizationView> => {
    const path = folderAuthorizationPath(server);
    const { body } = await send('GET', `${path}${folderQuery(cwd)}`, [200]);
    return checkMcpAuthorization(fieldOf(body, 'authorization', `GET ${path}`), `GET ${path}`);
  };

  const cancelFolderMcpAuthorization = async (cwd: string, server: string): Promise<void> => {
    await send('DELETE', `${folderAuthorizationPath(server)}${folderQuery(cwd)}`, [204]);
  };

  const checkLspStatus = (body: unknown, description: string): LspStatusView => {
    if (
      !isRecord(body) ||
      typeof body['enabled'] !== 'boolean' ||
      typeof body['diagnosticsOnEdit'] !== 'boolean' ||
      typeof body['trusted'] !== 'boolean' ||
      !Array.isArray(body['servers'])
    ) {
      throw new ContractViolation(description, 'malformed LSP status response');
    }
    return body as LspStatusView;
  };

  const stringListOf = (body: unknown, key: string, description: string): string[] => {
    const items = listOf(body, key, description);
    if (items.some((item) => typeof item !== 'string')) {
      throw new ContractViolation(description, `${key} must contain strings`);
    }
    return items as string[];
  };

  const lspStatus = async (folder: McpFolder): Promise<LspStatusView> => {
    const path = '/v1/lsp/status';
    const { body } = await send('POST', path, [200], { body: folder });
    return checkLspStatus(body, `POST ${path}`);
  };

  const lspRestart = async (folder: McpFolder, server?: string): Promise<string[]> => {
    const path = '/v1/lsp/restart';
    const { body } = await send('POST', path, [200], { body: { ...folder, ...(server === undefined ? {} : { server }) } });
    return stringListOf(body, 'restarted', `POST ${path}`);
  };

  const lspStop = async (folder: McpFolder, server?: string): Promise<string[]> => {
    const path = '/v1/lsp/stop';
    const { body } = await send('POST', path, [200], { body: { ...folder, ...(server === undefined ? {} : { server }) } });
    return stringListOf(body, 'stopped', `POST ${path}`);
  };

  const memoriesQueryOf = (filter: MemoryFilter, after?: string): string => {
    const query = new URLSearchParams();
    if (after !== undefined) query.set('after', after);
    if (filter.scope !== undefined) query.set('scope', filter.scope);
    if (filter.state !== undefined) query.set('state', filter.state);
    if (filter.project !== undefined) query.set('project', filter.project);
    const text = query.toString();
    return text === '' ? '' : `?${text}`;
  };

  const memories = async (filter: MemoryFilter = {}): Promise<MemoryView[]> => {
    const found: MemoryView[] = [];
    let after: string | undefined;
    do {
      const path = `/v1/memories${memoriesQueryOf(filter, after)}`;
      const { body } = await send('GET', path, [200]);
      const page = checkMemories(body, `GET ${path}`);
      found.push(...page.memories);
      after = page.next ?? undefined;
    } while (after !== undefined);
    return found;
  };

  const lastReflection = async (project: string): Promise<ReflectionJobView | null> => {
    const path = `/v1/reflection?project=${encodeURIComponent(project)}`;
    const { body } = await send('GET', path, [200]);
    return checkReflection(body, `GET ${path}`).job;
  };

  const runAnsweredBy = async (runId: string): Promise<RunAnsweredByView> => {
    const path = `/v1/runs/${pathSegment(runId)}/answered-by`;
    const { body } = await send('GET', path, [200]);
    return checkRunAnsweredBy(body, `GET ${path}`);
  };

  const suggestion = async (sessionId: string, runId: string, signal: AbortSignal): Promise<string | null> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/suggestion`;
    const { body } = await send('POST', path, [200], { body: { runId }, signal });
    return checkSuggestion(body, `POST ${path}`).suggestion;
  };

  const runReflection = async (runId: string): Promise<RunReflectionView> => {
    const path = `/v1/runs/${pathSegment(runId)}/reflection`;
    const { body } = await send('GET', path, [200]);
    return checkRunReflection(body, `GET ${path}`);
  };

  const memory = async (id: string): Promise<MemoryView> => {
    const path = `/v1/memories/${pathSegment(id)}`;
    const { body } = await send('GET', path, [200]);
    return checkMemory(body, `GET ${path}`).memory;
  };

  const addMemory = async (request: AddMemoryRequest): Promise<MemoryView> => {
    const { body } = await send('POST', '/v1/memories', [201], { body: request });
    return checkMemory(body, 'POST /v1/memories').memory;
  };

  const editMemory = async (id: string, request: EditMemoryRequest): Promise<MemoryView> => {
    const path = `/v1/memories/${pathSegment(id)}`;
    const { body } = await send('PATCH', path, [200], { body: request });
    return checkMemory(body, `PATCH ${path}`).memory;
  };

  const inspector = async (sessionId: string): Promise<InspectorSnapshot> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/inspector`;
    const { body } = await send('GET', path, [200]);
    return checkInspectorSnapshot(body, `GET ${path}`);
  };

  const inspectorExcludeContextItem = async (sessionId: string, request: InspectorContextExcludeRequest): Promise<InspectorSnapshot> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/inspector/context/exclude`;
    const { body } = await send('POST', path, [200], { body: request });
    return checkInspectorSnapshot(body, `POST ${path}`);
  };

  const inspectorControlMemory = async (sessionId: string, request: InspectorMemoryControlRequest): Promise<InspectorSnapshot> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/inspector/memory/control`;
    const { body } = await send('POST', path, [200], { body: request });
    return checkInspectorSnapshot(body, `POST ${path}`);
  };

  const inspectorSearchMemories = async (sessionId: string, request: InspectorMemorySearchRequest): Promise<InspectorMemoryRetrievalTrace> => {
    const path = `/v1/sessions/${pathSegment(sessionId)}/inspector/memory/search`;
    const { body } = await send('POST', path, [200], { body: request });
    return checkInspectorMemorySearch(body, `POST ${path}`).trace;
  };

  const deleteMemory = async (id: string): Promise<void> => {
    await send('DELETE', `/v1/memories/${pathSegment(id)}`, [204]);
  };

  const memoryHistory = async (id: string): Promise<MemoryView[]> => {
    const path = `/v1/memories/${pathSegment(id)}/history`;
    const { body } = await send('GET', path, [200]);
    return checkMemories(body, `GET ${path}`).memories;
  };

  const changeMemory = (action: 'accept' | 'reject' | 'restore') => async (id: string): Promise<MemoryView> => {
    const path = `/v1/memories/${pathSegment(id)}/${action}`;
    const { body } = await send('POST', path, [200]);
    return checkMemory(body, `POST ${path}`).memory;
  };

  const promoteMemory = async (id: string, skill: string): Promise<string> => {
    const path = `/v1/memories/${pathSegment(id)}/promote`;
    const { body } = await send('POST', path, [201], { body: { skill } });
    return checkPromoted(body, `POST ${path}`).path;
  };

  const verifyMemories = async (): Promise<MemoryVerificationReport> => {
    const { body } = await send('GET', '/v1/memories/verify', [200]);
    return checkMemoryVerification(body, 'GET /v1/memories/verify');
  };

  const verifyTraceLedger = async (runId: string): Promise<TraceLedgerVerificationReport> => {
    const path = `/v1/runs/${pathSegment(runId)}/ledger/verify`;
    const { body } = await send('GET', path, [200]);
    return checkTraceLedgerVerification(body, `GET ${path}`);
  };

  const traceAttestationEvidence = async (runId: string): Promise<TraceAttestationEvidence> => {
    const path = `/v1/runs/${pathSegment(runId)}/ledger/attestation-evidence`;
    const { body } = await send('GET', path, [200]);
    return checkTraceAttestationEvidence(body, `GET ${path}`);
  };

  const memoryJudgements = async (project: string): Promise<MemoryJudgementView[]> => {
    const path = `/v1/memory-judgements?project=${encodeURIComponent(project)}`;
    const { body } = await send('GET', path, [200]);
    return checkMemoryJudgements(body, `GET ${path}`).judgements;
  };

  const memoryJudgement = async (memoryId: string): Promise<MemoryJudgementView> => {
    const path = `/v1/memory-judgements/${pathSegment(memoryId)}`;
    const { body } = await send('GET', path, [200]);
    return checkMemoryJudgement(body, `GET ${path}`).judgement;
  };

  const markMemoryJudgementsShown = async (memoryIds: readonly string[]): Promise<void> => {
    await send('POST', '/v1/memory-judgements/shown', [204], { body: { memoryIds } });
  };

  const rules = async (project: string): Promise<GoverningFactView[]> => {
    const path = `/v1/rules?project=${encodeURIComponent(project)}`;
    const { body } = await send('GET', path, [200]);
    return checkRules(body, `GET ${path}`).facts;
  };

  const addRule = async (request: AddRuleRequest): Promise<RuleAddResponse> => {
    const { body } = await send('POST', '/v1/rules', [201], { body: request });
    return checkRuleAdd(body, 'POST /v1/rules');
  };

  const retireRule = async (id: string): Promise<GoverningFactView> => {
    const path = `/v1/rules/${pathSegment(id)}/retire`;
    const { body } = await send('POST', path, [200]);
    return checkRule(body, `POST ${path}`).fact;
  };

  const ignoreMarker = async (name: string): Promise<void> => {
    await send('POST', `/v1/markers/${pathSegment(name)}/ignore`, [204]);
  };

  const ruleHistory = async (id: string): Promise<GoverningFactView[]> => {
    const path = `/v1/rules/${pathSegment(id)}/history`;
    const { body } = await send('GET', path, [200]);
    return checkRules(body, `GET ${path}`).facts;
  };

  const policyGovernance = async (project: string): Promise<PolicyGovernanceResponse> => {
    const path = `/v1/policy/governance?project=${encodeURIComponent(project)}`;
    const { body } = await send('GET', path, [200]);
    return checkPolicyGovernance(body, `GET ${path}`);
  };

  const policyVerify = async (request: PolicyVerifyRequest): Promise<PolicyVerifyResponse> => {
    const { body } = await send('POST', '/v1/policy/verify', [200], { body: request });
    return checkPolicyVerify(body, 'POST /v1/policy/verify');
  };

  const skillsInspect = async (project: string, name?: string): Promise<SkillsInspectResponse> => {
    const query = new URLSearchParams({ project, ...(name === undefined ? {} : { name }) });
    const path = `/v1/skills/inspect?${query.toString()}`;
    const { body } = await send('GET', path, [200]);
    return checkSkillsInspect(body, `GET ${path}`);
  };

  const runSkillSource = async (runId: string): Promise<RunSkillSourceResponse> => {
    const path = `/v1/runs/${pathSegment(runId)}/skill-source`;
    const { body } = await send('GET', path, [200]);
    return checkRunSkillSource(body, `GET ${path}`);
  };

  const evolveSkill = async (runId: string, request: SkillEvolveRequest, signal?: AbortSignal): Promise<SkillEvolveResponse> => {
    const path = `/v1/runs/${pathSegment(runId)}/evolve-skill`;
    const { body } = await send('POST', path, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
    return checkSkillEvolve(body, `POST ${path}`);
  };

  const costPath = (filter: CostFilter, format: 'json' | 'text'): string => `/v1/cost?${new URLSearchParams({ ...filter, format }).toString()}`;

  const guidelines = async (): Promise<GuidelinesResponse> => {
    const { body } = await send('GET', '/v1/guidelines', [200]);
    return checkGuidelines(body, 'GET /v1/guidelines');
  };

  const adoptGuideline = async (request: AdoptGuidelineRequest): Promise<GuidelineView> => {
    const { body } = await send('POST', '/v1/guidelines', [201], { body: request });
    return checkGuideline(body, 'POST /v1/guidelines').guideline;
  };

  const rollbackGuideline = async (version: number): Promise<GuidelineView> => {
    const path = `/v1/guidelines/${version}/rollback`;
    const { body } = await send('POST', path, [201]);
    return checkGuideline(body, `POST ${path}`).guideline;
  };

  const recordContextCharge = async (request: RecordContextChargeRequest): Promise<ContextChargeView> => {
    const { body } = await send('POST', '/v1/context-charges', [201], { body: request });
    return checkContextCharge(body, 'POST /v1/context-charges').charge;
  };

  const reportFacts = async (request: { cursor: string | null; limit: number }): Promise<ReportPage> => {
    const query = new URLSearchParams({ limit: String(request.limit), ...(request.cursor === null ? {} : { cursor: request.cursor }) });
    const path = `/v1/report/facts?${query.toString()}`;
    const { body } = await send('GET', path, [200]);
    return checkReportPage(body, `GET ${path}`);
  };

  const reportReviews = async (request: { cursor: string | null; limit: number }): Promise<ReviewPage> => {
    const query = new URLSearchParams({ limit: String(request.limit), ...(request.cursor === null ? {} : { cursor: request.cursor }) });
    const path = `/v1/report/reviews?${query.toString()}`;
    const { body } = await send('GET', path, [200]);
    return checkReviewPage(body, `GET ${path}`);
  };

  const storeReview = async (request: StoreReviewRequest): Promise<PermissionReviewView> => {
    const { body } = await send('POST', '/v1/report/reviews', [201], { body: request });
    return checkStoreReview(body, 'POST /v1/report/reviews').review;
  };

  const reportCost = async (runIds: readonly string[]): Promise<RunCostView[]> => {
    const { body } = await send('POST', '/v1/report/cost', [200], { body: { runIds } });
    return checkReportCost(body, 'POST /v1/report/cost').costs;
  };

  const reportRecompute = async (runIds: readonly string[]): Promise<ReportRecomputePage> => {
    const { body } = await send('POST', '/v1/report/recompute', [200], { body: { runIds } });
    return checkReportRecompute(body, 'POST /v1/report/recompute');
  };

  const traceContent = async (runId: string, request: { after: number; limit: number }): Promise<TraceContentPage> => {
    const path = `/v1/runs/${pathSegment(runId)}/trace/content?${new URLSearchParams({ after: String(request.after), limit: String(request.limit) }).toString()}`;
    const { body } = await send('GET', path, [200]);
    return checkTraceContent(body, `GET ${path}`);
  };

  const cost = async (filter: CostFilter = {}): Promise<CostReportView> => {
    const path = costPath(filter, 'json');
    const { body } = await send('GET', path, [200]);
    return checkCostReport(body, `GET ${path}`);
  };

  const costText = async (filter: CostFilter = {}): Promise<string> => {
    const { body } = await send('GET', costPath(filter, 'text'), [200], { raw: true });
    if (typeof body !== 'string') throw new ContractViolation('GET /v1/cost', 'the text report is not text');
    return body;
  };

  const breakdownPath = (filter: CostFilter, format: 'json' | 'text'): string =>
    `/v1/cost?${new URLSearchParams({ ...filter, format, breakdown: '1' }).toString()}`;

  const costBreakdown = async (filter: CostFilter = {}): Promise<CostBreakdownView> => {
    const path = breakdownPath(filter, 'json');
    const { body } = await send('GET', path, [200]);
    return checkCostBreakdown(body, `GET ${path}`);
  };

  const costBreakdownText = async (filter: CostFilter = {}): Promise<string> => {
    const path = breakdownPath(filter, 'text');
    const { body } = await send('GET', path, [200], { raw: true });
    if (typeof body !== 'string') throw new ContractViolation(`GET ${path}`, 'the text breakdown is not text');
    return body;
  };

  const trust = async (path: string): Promise<TrustView> => {
    const description = 'GET /v1/trust';
    const { body } = await send('GET', `/v1/trust?path=${encodeURIComponent(path)}`, [200]);
    return checkTrust(fieldOf(body, 'trust', description), description);
  };

  const setTrust = async (path: string, decision: 'trusted' | 'untrusted'): Promise<TrustView> => {
    const description = 'PUT /v1/trust';
    const { body } = await send('PUT', '/v1/trust', [200], { body: { path, decision } });
    return checkTrust(fieldOf(body, 'trust', description), description);
  };

  const trustItems = async (path: string, server?: string): Promise<TrustItemsView> => {
    const description = 'GET /v1/trust/items';
    const { body } = await send('GET', `/v1/trust/items?path=${encodeURIComponent(path)}${server === undefined ? '' : `&server=${encodeURIComponent(server)}`}`, [200]);
    return checkTrustItems(body, description);
  };

  const clearTrust = async (path: string): Promise<void> => {
    await send('DELETE', `/v1/trust?path=${encodeURIComponent(path)}`, [204]);
  };

  async function* openEventStream(path: string, eventsOptions: EventsOptions): AsyncGenerator<RunEventFrame> {
    const description = `GET ${path}`;
    const response = await http.request({
      method: 'GET',
      path: `${path}${eventsQueryOf(eventsOptions)}`,
      headers: eventsHeadersOf(eventsOptions),
      ...(eventsOptions.signal === undefined ? {} : { signal: eventsOptions.signal }),
    });
    if (response.status !== 200) throw new RunApiError(description, response.status, await response.text());
    eventsOptions.onOpen?.();
    for await (const event of decodeSse(response.body, { maxEventBytes: SSE_EVENT_MAX_BYTES })) {
      if (event.id === undefined && event.event === DAEMON_STOPPING_EVENT) eventsOptions.onDaemonStopping?.();
      else yield frameOf(event, description);
    }
  }

  async function* attachClient(body: AttachClientRequest, attachOptions: { signal?: AbortSignal } = {}): AsyncGenerator<ClientAttached> {
    const description = `POST ${CLIENTS_PATH}`;
    const response = await resendWhenMoved<UdsResponse>(async () => {
      const answered = await http.request({
        method: 'POST',
        path: CLIENTS_PATH,
        headers: { ...(await personHeaders()), ...JSON_HEADERS, accept: 'text/event-stream' },
        body: JSON.stringify(body),
        ...(attachOptions.signal === undefined ? {} : { signal: attachOptions.signal }),
      });
      if (answered.status === 201) return { kind: 'accepted', value: answered };
      return { kind: 'refused', response: answered, failure: new RunApiError(description, answered.status, await answered.text()) };
    });
    for await (const event of decodeSse(response.body, { maxEventBytes: SSE_EVENT_MAX_BYTES })) {
      if (event.event === DAEMON_STOPPING_EVENT) return;
      if (event.event === DAEMON_CURRENT_EVENT) throw movedOf(event.data, description);
      if (event.event !== CLIENT_ATTACHED_EVENT) continue;
      const clientId = fieldOf(parsed(event.data, description), 'clientId', description);
      if (typeof clientId !== 'string') throw new ContractViolation(description, 'clientId is not a string');
      yield { type: CLIENT_ATTACHED_EVENT, clientId };
    }
  }

  const detachClient = async (clientId: string, reason: SessionEndReason): Promise<void> => {
    await send('DELETE', `${CLIENTS_PATH}/${pathSegment(clientId)}`, [204], { body: { reason }, direct: true });
  };

  const announceClientMove = async (clientId: string): Promise<void> => {
    await send('PATCH', `${CLIENTS_PATH}/${pathSegment(clientId)}`, [204], { body: { moving: true }, direct: true });
  };

  async function* streamEvents(runId: string, eventsOptions: EventsOptions = {}): AsyncGenerator<RunEventFrame> {
    yield* openEventStream(`/v1/runs/${pathSegment(runId)}/events`, eventsOptions);
  }

  async function* streamSessionEvents(sessionId: string, eventsOptions: EventsOptions = {}): AsyncGenerator<RunEventFrame> {
    yield* openEventStream(`/v1/sessions/${pathSegment(sessionId)}/events`, eventsOptions);
  }

  const self: RuntimeClient = {
    view: () => clientOver(options, http),
    attachClient,
    detachClient,
    announceClientMove,
    health,
    agentAccounts,
    createSession,
    getSession,
    setEffort,
    setAgentMode,
    setOutputStyle,
    renameSession,
    setSessionInbound,
    activeSessions,
    sendSessionMessage,
    peerMessages,
    resolvePeerMessage,
    listSessions,
    sessionSummaries,
    listRuns,
    skills,
    agents,
    jobs,
    childRuns,
    setMcpServers,
    setPermissionMode,
    updateSession,
    setModel,
    createRun,
    compact,
    inboxAdd,
    inboxWithdraw,
    inboxList,
    userShell: async (sessionId, command, include, io) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/user-shell`;
      const description = `POST ${path}`;
      const response = await http.request({ method: 'POST', path, headers: { ...(await personHeaders()), ...JSON_HEADERS }, body: JSON.stringify({ command, include }) });
      if (response.status !== 200) throw new RunApiError(description, response.status, await response.text());
      for await (const event of decodeSse(response.body, { maxEventBytes: SSE_EVENT_MAX_BYTES })) {
        const frame = checkUserShellFrame(parsed(event.data, description), description);
        if (frame.type === 'output') io.onOutput(frame.text);
        else if (frame.type === 'unprotected') io.onUnprotected(frame.reason);
        else return frame.type === 'refused' ? { kind: 'refused', reason: frame.reason } : { kind: 'exit', record: frame.record };
      }
      throw new ContractViolation(description, 'the stream ended without an exit');
    },
    stopUserShell: async (sessionId) => {
      await send('DELETE', `/v1/sessions/${pathSegment(sessionId)}/user-shell`, [200]);
    },
    pendingUserShell: async (sessionId) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/user-shell`;
      const { body } = await send('GET', path, [200]);
      return checkUserShellPending(body, `GET ${path}`).pending;
    },
    terminal: async (sessionId, signal) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/terminal`;
      const { body } = await send('GET', path, [200], signal === undefined ? {} : { signal });
      return checkTerminal(body, `GET ${path}`).terminal;
    },
    openTerminal: async (sessionId, size, signal) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/terminal`;
      const { body } = await send('POST', path, [200], { body: { cols: size.cols, rows: size.rows }, ...(signal === undefined ? {} : { signal }) });
      return checkOpenTerminal(body, `POST ${path}`);
    },
    closeTerminal: async (sessionId, signal) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/terminal`;
      const { body } = await send('DELETE', path, [200], signal === undefined ? {} : { signal });
      return checkCloseTerminal(body, `DELETE ${path}`).closed;
    },
    terminals: async (signal) => {
      const path = '/v1/terminals';
      const { body } = await send('GET', path, [200], signal === undefined ? {} : { signal });
      return checkTerminals(body, `GET ${path}`).terminals;
    },
    computerUseStatus: async (sessionId, signal) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/computer-use`;
      const { body } = await send('GET', path, [200], signal === undefined ? {} : { signal });
      return checkComputerUseStatus(body, `GET ${path}`);
    },
    computerUseDoctor: async (signal, options) => {
      const path = options?.prompt === true ? '/v1/computer-use/doctor?prompt=1' : '/v1/computer-use/doctor';
      const { body } = await send('GET', path, [200], signal === undefined ? {} : { signal });
      return checkComputerUseDoctor(body, `GET ${path}`);
    },
    computerUseToggle: async (sessionId, enabled, signal) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/computer-use/toggle`;
      const { body } = await send('POST', path, [200], { body: { enabled }, ...(signal === undefined ? {} : { signal }) });
      return checkComputerUseAction(body, `POST ${path}`);
    },
    computerUseViewer: async (sessionId, action, signal) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/computer-use/viewer`;
      const { body } = await send('POST', path, [200], { body: { action }, ...(signal === undefined ? {} : { signal }) });
      return checkComputerUseAction(body, `POST ${path}`);
    },
    computerUseTakeover: async (sessionId, sessionKey, signal) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/computer-use/takeover`;
      const { body } = await send('POST', path, [200], { body: sessionKey === undefined ? {} : { sessionKey }, ...(signal === undefined ? {} : { signal }) });
      return checkComputerUseAction(body, `POST ${path}`);
    },
    computerUseResume: async (sessionId, sessionKey, signal) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/computer-use/resume`;
      const { body } = await send('POST', path, [200], { body: sessionKey === undefined ? {} : { sessionKey }, ...(signal === undefined ? {} : { signal }) });
      return checkComputerUseAction(body, `POST ${path}`);
    },
    computerUseStop: async (sessionId, signal) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/computer-use/stop`;
      const { body } = await send('POST', path, [200], { body: {}, ...(signal === undefined ? {} : { signal }) });
      return checkComputerUseAction(body, `POST ${path}`);
    },
    computerUseVerify: async (sessionId, specPath, signal) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/computer-use/verify`;
      const { body } = await send('POST', path, [200], { body: { specPath }, ...(signal === undefined ? {} : { signal }) });
      return checkComputerUseVerify(body, `POST ${path}`);
    },
    runSuccessor,
    getRun,
    cancel,
    trace,
    approvals,
    runApprovals,
    getApproval,
    resolveApproval,
    elicitations,
    getElicitation,
    resolveElicitation,
    mcpServers,
    startWarnings,
    markWarningsShown,
    startMcpAuthorization,
    mcpAuthorization,
    cancelMcpAuthorization,
    folderMcpServers,
    startFolderMcpAuthorization,
    folderMcpAuthorization,
    cancelFolderMcpAuthorization,
    lspStatus,
    lspRestart,
    lspStop,
    memories,
    lastReflection,
    runReflection,
    runAnsweredBy,
    suggestion,
    memory,
    addMemory,
    editMemory,
    deleteMemory,
    memoryHistory,
    acceptMemory: changeMemory('accept'),
    rejectMemory: changeMemory('reject'),
    restoreMemory: changeMemory('restore'),
    promoteMemory,
    verifyMemories,
    verifyTraceLedger,
    traceAttestationEvidence,
    inspector,
    inspectorExcludeContextItem,
    inspectorControlMemory,
    inspectorSearchMemories,
    memoryJudgements,
    memoryJudgement,
    markMemoryJudgementsShown,
    rules,
    addRule,
    retireRule,
    ruleHistory,
    ignoreMarker,
    policyGovernance,
    policyVerify,
    skillsInspect,
    runSkillSource,
    evolveSkill,
    undoSession: async (sessionId, request, signal) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/undo`;
      const { body } = await send('POST', path, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return checkSessionUndo(body, `POST ${path}`);
    },
    forkSession: async (sessionId, request, signal) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/fork`;
      const { body } = await send('POST', path, [200, 201], { body: request, ...(signal === undefined ? {} : { signal }) });
      return checkSessionFork(body, `POST ${path}`);
    },
    listWorktrees: async (cwd, listOptions) => {
      const query = new URLSearchParams({
        cwd,
        ...(listOptions?.includePullRequests === false ? { pr: '0' } : {}),
      });
      const path = `/v1/worktrees?${query.toString()}`;
      const { body } = await send('GET', path, [200], listOptions?.signal === undefined ? {} : { signal: listOptions.signal });
      return checkWorktreeAction(body, `GET ${path}`);
    },
    mutateWorktree: async (cwd, request, signal) => {
      const path = `/v1/worktrees?cwd=${encodeURIComponent(cwd)}`;
      const { body } = await send('POST', path, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return checkWorktreeAction(body, `POST ${path}`);
    },
    mcpQuotaStatus: async (signal) => {
      const path = '/v1/mcp/status';
      const { body } = await send('GET', path, [200], signal === undefined ? {} : { signal });
      return checkMcpQuotaStatus(body, `GET ${path}`);
    },
    reapMcpServers: async (request, signal) => {
      const path = '/v1/mcp/reap';
      const { body } = await send('POST', path, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return checkMcpReap(body, `POST ${path}`);
    },
    consultAdvisor: async (sessionId, request, signal) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/advisor`;
      const { body } = await send('POST', path, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return checkAdvisorConsult(body, `POST ${path}`);
    },
    watchJob: async (sessionId, jobId, request, signal) => {
      const path = `/v1/sessions/${pathSegment(sessionId)}/jobs/${pathSegment(jobId)}/watch`;
      const { body } = await send('POST', path, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return checkJobWatch(body, `POST ${path}`);
    },
    codeGraph: async (request, signal) => {
      const path = '/v1/code-graph';
      const { body } = await send('POST', path, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return checkCodeGraph(body, `POST ${path}`);
    },
    listOracles: async (request, signal) => {
      const path = '/v1/oracles/list';
      const { body } = await send('POST', path, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return checkOracleList(body, `POST ${path}`);
    },
    evolveOracles: async (request, signal) => {
      const path = '/v1/oracles/evolve';
      const { body } = await send('POST', path, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return checkOracleEvolve(body, `POST ${path}`);
    },
    checkOracles: async (request, signal) => {
      const path = '/v1/oracles/check';
      const { body } = await send('POST', path, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return checkOracleCheck(body, `POST ${path}`);
    },
    mutateOracle: async (request, signal) => {
      const path = '/v1/oracles/mutate';
      const { body } = await send('POST', path, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return checkOracleMutate(body, `POST ${path}`);
    },
    runAppProof: async (request, signal) => {
      const path = '/v1/proof/run';
      const { body } = await send('POST', path, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return checkAppProof(body, `POST ${path}`);
    },
    workspaceChanges: async (request, signal) => {
      const path = '/v1/proof/changes';
      const { body } = await send('POST', path, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return checkWorkspaceChanges(body, `POST ${path}`);
    },
    botStatus: async (signal) => {
      const { body } = await send('GET', '/v1/bots/status', [200], signal === undefined ? {} : { signal });
      return body as BotStatusSnapshot;
    },
    streamBotEvents: async (onSnapshot, signal) => {
      const description = 'GET /v1/bots/events';
      const response = await http.request({
        method: 'GET',
        path: '/v1/bots/events',
        headers: await personHeaders(),
        signal,
      });
      if (response.status !== 200) throw new RunApiError(description, response.status, await response.text());
      for await (const event of decodeSse(response.body, { maxEventBytes: SSE_EVENT_MAX_BYTES })) {
        if (event.event !== 'bot.status') continue;
        onSnapshot(parsed(event.data, description) as BotStatusSnapshot);
      }
    },
    createBot: async (request, signal) => {
      const { body } = await send('POST', '/v1/bots', [201], { body: request, ...(signal === undefined ? {} : { signal }) });
      return body as BotRecord;
    },
    getBot: async (botIdOrName, signal) => {
      const { body } = await send('GET', `/v1/bots/${pathSegment(botIdOrName)}`, [200], signal === undefined ? {} : { signal });
      return body as { bot: BotRecord; memory: string };
    },
    updateBot: async (botIdOrName, request, signal) => {
      const { body } = await send('PATCH', `/v1/bots/${pathSegment(botIdOrName)}`, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return body as BotRecord;
    },
    deleteBot: async (botIdOrName, signal) => {
      await send('DELETE', `/v1/bots/${pathSegment(botIdOrName)}`, [200], signal === undefined ? {} : { signal });
    },
    triggerBot: async (botIdOrName, request, signal) => {
      const { body } = await send('POST', `/v1/bots/${pathSegment(botIdOrName)}/run`, [200, 202], { body: request, ...(signal === undefined ? {} : { signal }) });
      return body as BotTriggerResponse;
    },
    createBotRoutine: async (request, signal) => {
      const { body } = await send('POST', '/v1/bots/routines', [200, 201], { body: request, ...(signal === undefined ? {} : { signal }) });
      return body as BotRoutineMutationResponse;
    },
    updateBotRoutine: async (routineId, request, signal) => {
      const { body } = await send('PATCH', `/v1/bots/routines/${pathSegment(routineId)}`, [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return body as BotRoutineMutationResponse;
    },
    deleteBotRoutine: async (routineId, signal) => {
      await send('DELETE', `/v1/bots/routines/${pathSegment(routineId)}`, [200], signal === undefined ? {} : { signal });
    },
    pauseAllBots: async (reason, signal) => {
      const { body } = await send('POST', '/v1/bots/pause-all', [200], { body: reason === undefined ? {} : { reason }, ...(signal === undefined ? {} : { signal }) });
      return body as BotStatusSnapshot;
    },
    resumeAllBots: async (signal) => {
      const { body } = await send('POST', '/v1/bots/resume-all', [200], signal === undefined ? {} : { signal });
      return body as BotStatusSnapshot;
    },
    handoffBot: async (request, signal) => {
      const { body } = await send('POST', '/v1/bots/handoff', [200, 202], { body: request, ...(signal === undefined ? {} : { signal }) });
      return body as BotTriggerResponse;
    },
    listBotInbox: async (unreadOnly, signal) => {
      const path = unreadOnly ? '/v1/bots/inbox?unread=1' : '/v1/bots/inbox';
      const { body } = await send('GET', path, [200], signal === undefined ? {} : { signal });
      return body as { items: BotInboxItem[] };
    },
    markBotInboxRead: async (itemId, signal) => {
      const { body } = await send('POST', `/v1/bots/inbox/${pathSegment(itemId)}/read`, [200], signal === undefined ? {} : { signal });
      return body as BotInboxItem;
    },
    resolveBotInbox: async (itemId, decision, signal) => {
      const { body } = await send('POST', `/v1/bots/inbox/${pathSegment(itemId)}/resolve`, [200], { body: { decision }, ...(signal === undefined ? {} : { signal }) });
      return body as BotInboxItem;
    },
    triggerBotWebhook: async (slug, bearerToken, payload, signal) => {
      const { body } = await send('POST', `/v1/bots/webhook/${pathSegment(slug)}`, [200, 202, 401, 403, 404, 409], {
        body: payload === undefined ? {} : payload,
        ...(bearerToken === undefined ? {} : { headers: { authorization: `Bearer ${bearerToken}` } }),
        ...(signal === undefined ? {} : { signal }),
      });
      return body as BotWebhookTriggerResponse;
    },
    factoryStatus: async (signal) => {
      const { body } = await send('GET', '/v1/factory/status', [200], signal === undefined ? {} : { signal });
      return body as FactoryStatusSnapshot;
    },
    streamFactoryEvents: async (onSnapshot, signal) => {
      const description = 'GET /v1/factory/events';
      const response = await http.request({
        method: 'GET',
        path: '/v1/factory/events',
        headers: await personHeaders(),
        signal,
      });
      if (response.status !== 200) throw new RunApiError(description, response.status, await response.text());
      for await (const event of decodeSse(response.body, { maxEventBytes: SSE_EVENT_MAX_BYTES })) {
        if (event.event !== 'factory.status') continue;
        onSnapshot(parsed(event.data, description) as FactoryStatusSnapshot);
      }
    },
    getFactoryItem: async (idOrNumber, signal) => {
      const { body } = await send('GET', `/v1/factory/items/${pathSegment(idOrNumber)}`, [200], signal === undefined ? {} : { signal });
      return body as { item: FactoryItem };
    },
    createFactoryItem: async (request, signal) => {
      const { body } = await send('POST', '/v1/factory/items', [200, 201], { body: request, ...(signal === undefined ? {} : { signal }) });
      return body as FactoryMutationResponse;
    },
    deleteFactoryItem: async (idOrNumber, signal) => {
      await send('DELETE', `/v1/factory/items/${pathSegment(idOrNumber)}`, [200], signal === undefined ? {} : { signal });
    },
    dispatchFactoryItem: async (idOrNumber, request, signal) => {
      const { body } = await send('POST', `/v1/factory/items/${pathSegment(idOrNumber)}/dispatch`, [200, 202], {
        body: request ?? {},
        ...(signal === undefined ? {} : { signal }),
      });
      return body as FactoryMutationResponse;
    },
    approveFactoryItem: async (idOrNumber, request, signal) => {
      const { body } = await send('POST', `/v1/factory/items/${pathSegment(idOrNumber)}/approve`, [200], {
        body: request ?? {},
        ...(signal === undefined ? {} : { signal }),
      });
      return body as FactoryMutationResponse;
    },
    rejectFactoryItem: async (idOrNumber, request, signal) => {
      const { body } = await send('POST', `/v1/factory/items/${pathSegment(idOrNumber)}/reject`, [200], {
        body: request ?? {},
        ...(signal === undefined ? {} : { signal }),
      });
      return body as FactoryMutationResponse;
    },
    approveAllFactoryItems: async (lane, signal) => {
      const { body } = await send('POST', '/v1/factory/approve-all', [200], {
        body: lane === undefined ? {} : { lane },
        ...(signal === undefined ? {} : { signal }),
      });
      return body as FactoryBatchApproveResponse;
    },
    pauseFactory: async (reason, signal) => {
      const { body } = await send('POST', '/v1/factory/pause', [200], {
        body: reason === undefined ? {} : { reason },
        ...(signal === undefined ? {} : { signal }),
      });
      return body as FactoryStatusSnapshot;
    },
    resumeFactory: async (signal) => {
      const { body } = await send('POST', '/v1/factory/resume', [200], signal === undefined ? {} : { signal });
      return body as FactoryStatusSnapshot;
    },
    updateFactoryConfig: async (request, signal) => {
      const { body } = await send('PATCH', '/v1/factory/config', [200], { body: request, ...(signal === undefined ? {} : { signal }) });
      return body as FactoryConfig;
    },
    guidelines,
    adoptGuideline,
    rollbackGuideline,
    recordContextCharge,
    reportFacts,
    reportReviews,
    storeReview,
    reportCost,
    reportRecompute,
    traceContent,
    toolResult,
    cost,
    costText,
    costBreakdown,
    costBreakdownText,
    trust,
    setTrust,
    clearTrust,
    trustItems,
    streamEvents,
    streamSessionEvents,
    close: () => http.close(),
  };
  return self;
};
