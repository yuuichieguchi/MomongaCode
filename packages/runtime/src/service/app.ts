import type { PlanProfiles } from '@momonga/config';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { MarkerOwners } from '@momonga/tools';
import { ConfigError, assertSessionMcpServers, autoFitDirectoryOf, defaultSecuritySettings, mergeSkillPolicySpec, serverKeyOfLabel, stripCredentialEnv } from '@momonga/config';
import type { ProjectMandate } from '@momonga/config';
import type { AutoFitKey, CredentialRules, PermissionRule } from '@momonga/config';
import { canonicalJson, createRedactor, hostPaths, sha256Hex } from '@momonga/foundation';
import type { Clock, FileSystem, GenerationRole, PathResolver, Redactor } from '@momonga/foundation';
import { isConversationCapabilities, DEFAULT_PERMISSION_MODE, DEFAULT_SESSION_INBOUND_POLICY, SESSION_NAME_MAX_CHARS, AUTO_MODE_UNAVAILABLE, unknownClassifierMessage, PROMPT_BODY_MAX_BYTES, PROMPT_IMAGE_MAX_BYTES, base64ByteLength, RUN_STATUSES, messageOf, agentReadiness, canDoJob, isTargetProbeFailed, displayMapOf, startModelOf, isTargetProbing, modelJobRefusal, modelRefErrorOf, readinessText, resolveStoredModelRef, resolveTypedModelRef, storedModelRef, typedModelText, CLIENT_ID_HEADER, HOOK_BLOCKING_EXIT_CODE, INBOX_FULL_CODE, POLICY_REFUTED_CODE, USER_SHELL_RUN_ACTIVE_CODE, policyRefutedMessage, refusingRefutations, inboxFullMessage, outputReserveFor, interruptedWorkOf, approvalEndingText, SURFACES, SURFACE_HEADER, AGENT_ACCOUNTS_PATH, AGENT_CHECK_ALL, AGENT_CHECK_PARAM, agentCheckingOf, agentChoicesOf, answersRequest, modelRequestRefusal, agentViewOf, isReasoningEffort, REASONING_EFFORTS, SIGN_IN_REQUIRED_CODE } from '@momonga/protocol';
import { ISSUE_PIN } from './issues.ts';
import type { IssuePort, IssueRead } from './issues.ts';
import type { HooksSettings, IssueReference, Mandate, Capabilities, ModelCapabilities, CostBreakdownView, GatewayCostReportView, ModelViews, PermissionMode, ResolvedSecuritySettings, RetentionStatusView, RunStatus, RunTraceView, CompactSessionRequest, MarkWarningsShownRequest, MarkWarningsShownResponse, StartWarningsResponse, SkillInspectEntry, SkillPolicySpec, SkillsInspectResponse, Surface, VigilTraceCondition, PlanAgentAccountsResponse, AgentChecking, AgentSessionView } from '@momonga/protocol';
import { mentionsOf } from '@momonga/context';
import type { AttachedMentions } from '@momonga/context';
import { SkillActivationError, UnknownSkillError, narrowingNotesOf } from '@momonga/skills';
import { JournalThreadError, SESSION_PAGE_ROWS, clientRequestAnswer, inboxRowView, isStoreFullError, knownValue, sameRunRequest } from '@momonga/store';
import type { ContextCharge, ListedSession, Run, RuntimeStore, Session } from '@momonga/store';
import { GatewayRequestError, ModelUnlistedError } from '../gateway-client.ts';
import { sessionModelNotConfiguredText } from '../worker/model-texts.ts';
import { SIGNED_OUT_CODE } from '../acp-agent/calls.ts';
import { handOverEstimateOf, handOverFitOf, handOverTooLargeText } from '../acp-agent/hand-over.ts';
import { AGENT_FAILURE_CODE, agentChoicesUnknownText, agentModeForOwnModelText, unknownAgentChoiceText } from '../acp-agent/texts.ts';
import type { AgentCatalogPort, AgentProgramPort, SkillsPort, TerminalPort, UserInputPort } from '../ports.ts';
import type { FileFact } from '../file-facts.ts';
import { registerUserShellRoutes } from './user-shell-routes.ts';
import { registerTerminalRoutes } from './terminal-routes.ts';
import { registerComputerUseRoutes } from './computer-use-routes.ts';
import type { ComputerUseAdminPort } from '../process/computer-use-manager.ts';
import { registerToolResultRoutes } from './tool-result-routes.ts';
import { registerInspectorRoutes } from './inspector-routes.ts';
import { createSessionInspectorState } from './session-inspector-state.ts';
import type { SessionInspectorState } from './session-inspector-state.ts';
import type { SessionSlotRegistry } from './session-slots.ts';
import { registerSuggestionRoutes } from './suggestion-routes.ts';
import type { ModelNotices } from '../model-warnings.ts';
import type { SuggestionGateway } from './suggestion-routes.ts';
import type { SandboxKind } from '../process/sandbox-kind.ts';
import {
  ApiError,
  agentRefused,
  clientRefused,
  conflict,
  issueUnreadable,
  configError,
  contributionUnavailable,
  errorResponse,
  gatewayAnswer,
  imageInputUnsupported,
  idempotencyKeyReused,
  internalErrorResponse,
  runtimeStoreUnwritable,
  invalidRequest,
  methodNotAllowed,
  modeNotAllowed,
  measuringNotReady,
  modelNotConfigured,
  moved,
  notFound,
  serviceUnavailable,
  skillUnavailable,
  starting,
  targetNotReady,
  targetProbeFailed,
  imageTooLarge,
  unknownSkill,
} from './errors.ts';
import { STREAM_HEADERS, eventStreamResponse } from './event-stream.ts';
import type { EventCoalesceMode, EventSource, StreamNotice } from './event-stream.ts';
import type { RunNotifier } from './notifier.ts';
import { JSON_MEDIA_TYPES, PATCH_MEDIA_TYPES, pageLimitOf, parseCursor, parseIdempotencyKey, readJson, validateBody } from './request.ts';
import { compactInputOf, compactPinOf } from '../worker/compact-pin.ts';
import { deniedConditionOf, deniedConditionText } from '../worker/completion-pin.ts';
import type { AddInboxBody, CreateRunBody, CreateSessionBody, PatchSessionBody, ResolveApprovalBody } from './request.ts';
import { createRecordViews } from '../memory/views.ts';
import type { EvidenceRun } from '../memory/evidence.ts';
import type { SkillFileSystem } from '../memory/skill-promotion.ts';
import { contextChargesText, contextChargesView } from './context-charges.ts';
import { registerGuidelineRoutes } from './guidelines.ts';
import { registerMemoryRoutes } from './memories.ts';
import { registerMarkerRoutes } from './markers.ts';
import { registerRuleRoutes } from './rules.ts';
import type { MandateRunVerification, PolicyVerification } from '../process/folder-verification.ts';
import type { GatewayStanding } from '../process/supervised-gateway.ts';
import { routeClientOf } from './route-client.ts';
import { registerInputRoutes } from './input-routes.ts';
import type { LspAdminPort, McpAdminPort } from './input-routes.ts';
import { canonicalProject } from './project-query.ts';
import { registerReportRoutes } from './report-routes.ts';
import type { ReportRouteDeps } from './report-routes.ts';
import { registerTrustRoutes, undecidedFolderNotice } from './trust.ts';
import { requirePersonCapability } from './person-capability.ts';
import type { ServiceTimers } from './timers.ts';
import { answeredByOf } from './answered-by.ts';
import { createSessionMessagingService } from './session-messaging.ts';
import type { SessionMessagingService } from './session-messaging.ts';
import { registerSessionMessagingRoutes } from './session-messaging-routes.ts';
import { registerWorkflowRoutes } from './workflow-routes.ts';
import type { WorkflowService } from './workflow-service.ts';
import { registerBotRoutes } from './bot-routes.ts';
import type { BotService } from './bot-service.ts';
import { registerFactoryRoutes } from './factory-routes.ts';
import type { FactoryService } from './factory-service.ts';
import { runTermsOf } from './delegation.ts';
import type { DelegationPort, RunTerms, RunTermsRequest } from './delegation.ts';

const projectMandateOf = async (delegation: DelegationPort | undefined, cwd: string, signal: AbortSignal): Promise<ProjectMandate | undefined> => {
  if (delegation === undefined) return undefined;
  try {
    return await delegation.projectMandate(cwd, signal);
  } catch (error) {
    if (error instanceof ConfigError) throw invalidRequest(error.message, 'mandate');
    throw error;
  }
};
import { readAutoClassifierView } from './auto-classifier-view.ts';
import { CLIENTS_ROUTE_PREFIX, registerClientRoutes } from './client-routes.ts';
import type { WakeAdmission, WakeInput } from './hook-host.ts';
import { isTerminalStatus, toJobView, toAgentView, storedRunView, toSessionView, toSkillView } from './views.ts';

export type RunLimitDefaults = { maxSteps: number; maxTotalTokens: number; approvalTtlMs: number; loopThreshold: number };

export type RunServiceDefaults = { runTimeoutMs: number; limits: RunLimitDefaults };

export type ModelListing = { views: ModelViews; start: string | null; roles?: { compaction?: string | undefined } };

export type SessionCreateSettings = {
  defaultMode?: PermissionMode;
  defaultModeOrigin?: 'user' | 'project' | 'local';
  additionalDirectories: readonly string[];
  credentialEnvNames: readonly string[];
  credentials?: CredentialRules;
  autoModeClassifier?: string;
};

export type RunAppDeps = {
  planProfiles: PlanProfiles;
  store: RuntimeStore;
  clock: Clock;
  home: string;
  personCapability: string;
  version: string;
  modelListing: (signal: AbortSignal) => Promise<ModelListing>;
  modelCapabilities: (model: string, signal: AbortSignal) => Promise<ModelCapabilities>;
  agentProgram?: AgentProgramPort;
  sessionCreateSettings: (cwd: string, signal: AbortSignal) => Promise<SessionCreateSettings>;
  sessionReadSettings: (cwd: string, signal: AbortSignal) => Promise<SessionCreateSettings>;
  autoModeKey: (model: string, signal: AbortSignal) => Promise<AutoFitKey | undefined>;
  skills: SkillsPort;
  securitySettings?: (cwd: string, signal: AbortSignal) => Promise<{
    security: ResolvedSecuritySettings;
    skillPolicies: Readonly<Record<string, SkillPolicySpec>>;
    tracePolicies: readonly VigilTraceCondition[];
  }>;
  agents: AgentCatalogPort;
  permissionRules: (session: Session, signal: AbortSignal) => Promise<readonly PermissionRule[]>;
  policyVerification: PolicyVerification;
  mandateVerification: MandateRunVerification;
  gatewayStanding: (signal: AbortSignal) => Promise<GatewayStanding>;
  userInput: UserInputPort;
  terminal: TerminalPort;
  evidenceRun: (project: string) => EvidenceRun;
  issues: IssuePort;
  skillFiles: SkillFileSystem;
  platform: NodeJS.Platform;
  isDraining(): boolean;
  beginDraining(): void;
  role(): GenerationRole;
  work: { runs(): readonly string[]; jobs(): readonly { id: string; command: string }[] };
  health: { pid: number; startedAt: string; sandbox: (signal: AbortSignal) => Promise<SandboxKind>; retention: () => RetentionStatusView };
  protectedRootAreas: readonly string[];
  defaults: RunServiceDefaults;
  notifier: RunNotifier;
  timers: ServiceTimers;
  keepAliveMs: number;
  maxBodyBytes: number;
  closeSignal: AbortSignal;
  userCommands: SessionSlotRegistry;
  suggestions: SessionSlotRegistry;
  gateway: SuggestionGateway;
  retireSignal: AbortSignal;
  stopping: StreamNotice;
  retireFrame: () => Uint8Array | undefined;
  runTrace: (runId: string, signal: AbortSignal) => Promise<RunTraceView | undefined>;
  runCost: (runs: readonly { runId: string; sessionId: string }[], signal: AbortSignal, includeRunless: boolean) => Promise<{ report: GatewayCostReportView; text: string }>;
  runCostBreakdown: (runs: readonly { runId: string; sessionId: string }[], signal: AbortSignal, includeRunless: boolean) => Promise<{ breakdown: CostBreakdownView; text: string }>;
  reportCost: ReportRouteDeps['reportCost'];
  runTraceContent: ReportRouteDeps['runTraceContent'];
  recomputeFacts: ReportRouteDeps['recomputeFacts'];
  agentAccounts: (checking: AgentChecking, signal: AbortSignal) => Promise<PlanAgentAccountsResponse>;
  mcp: McpAdminPort;
  lsp?: LspAdminPort;
  computerUse?: ComputerUseAdminPort;
  computerUseControl?: { stopRun(runId: string): Promise<void> };
  fileFacts: (session: Session, signal: AbortSignal, clientId: string | undefined) => Promise<readonly FileFact[]>;
  modelReasoningNotices: ModelNotices;
  markerOwners: MarkerOwners;
  ignorableMarkerDirectories: (signal: AbortSignal) => Promise<readonly string[]>;
  files: FileSystem;
  onError: (error: unknown) => void;
  delegation?: DelegationPort;
  redactor?: Redactor;
  inspectorState?: SessionInspectorState;
  sessionMessaging?: SessionMessagingService;
  workflow?: WorkflowService;
  bots?: BotService;
  factory?: FactoryService;
  hooks: (session: Session) => Promise<HooksSettings>;
  shellFolderOf(sessionId: string): string;
  generation: number;
};

export type RunRoutes = { app: Hono; acceptWake(input: WakeInput): Promise<WakeAdmission> };

export type Handler = (context: Context) => Response | Promise<Response>;

export type RouteAccess = { person: readonly string[] };

export type RouteRegistrar = (routePath: string, handlers: Readonly<Record<string, Handler>>, access?: RouteAccess) => void;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const protectedAreaOf = async (areas: readonly string[], target: string, paths: PathResolver): Promise<string | undefined> => {
  for (const area of areas) {
    if (await paths.comparableContains(area, target)) return area;
  }
  return undefined;
};

const CLIENT_CLOSED_REQUEST_STATUS = 499;

const isAbortOf = (error: unknown, signal: AbortSignal): boolean => signal.aborted && (error === signal.reason || (error instanceof Error && error.cause === signal.reason));

const isMeasuringAnswer = (error: unknown): boolean => error instanceof GatewayRequestError && (isTargetProbing(error) || isTargetProbeFailed(error));

const isGatewayUnavailable = (error: unknown): boolean =>
  error instanceof GatewayRequestError && !isMeasuringAnswer(error) && (error.type === 'transport' || error.status >= 500);

const isUntypedServerAnswer = (error: GatewayRequestError): boolean => error.status >= 500 && error.code === `http_${error.status}`;

const isGatewayUnreachable = (error: unknown): boolean => error instanceof GatewayRequestError && (error.type === 'transport' || isUntypedServerAnswer(error));

const gatewayGivenUp = (state: string): ApiError =>
  new ApiError({
    status: 503,
    type: 'server_error',
    code: 'gateway_unavailable',
    message: `The model gateway has stopped and the daemon will not start it again (${state}). Run momonga daemon stop; the next momonga command starts the daemon again.`,
  });

const pricesWhileRestarting = (): ApiError =>
  serviceUnavailable('gateway_unavailable', 'The models cannot be reached while the daemon starts them again, and a run with a money budget or a mandate needs their prices. The request was not run; send it again.');

const measuringAnswerOf = (error: GatewayRequestError): ApiError => {
  if (error.measuring === undefined) throw new TypeError(`the answer ${error.code} carries no measuring state`, { cause: error });
  return measuringNotReady(error.measuring);
};

const listingReadFailure = (error: unknown): unknown => {
  if (error instanceof GatewayRequestError && isTargetProbing(error)) return measuringAnswerOf(error);
  if (error instanceof GatewayRequestError && isTargetProbeFailed(error)) return targetProbeFailed(error.message);
  if (isGatewayUnavailable(error)) return serviceUnavailable('gateway_unavailable', 'the model gateway is unavailable');
  return error;
};

const gatewayReadFailure = (error: unknown): unknown => {
  if (!isMeasuringAnswer(error) && error instanceof ModelUnlistedError) return targetNotReady(readinessText(agentReadiness({ unavailable: error.message })));
  if (isMeasuringAnswer(error) || isGatewayUnreachable(error)) return listingReadFailure(error);
  if (error instanceof GatewayRequestError) return gatewayAnswer({ status: error.status, type: error.type, code: error.code, message: error.message });
  return error;
};

const refuseOversizeImages = (images: readonly { data: string }[] | undefined): void => {
  const oversize = (images ?? []).map((image) => base64ByteLength(image.data)).find((byteLength) => byteLength > PROMPT_IMAGE_MAX_BYTES);
  if (oversize !== undefined) throw imageTooLarge(oversize, PROMPT_IMAGE_MAX_BYTES);
};

const AGENT_COMPACT_COMMAND = 'compact';

const agentCompactCommandOf = (commands: readonly { readonly name: string }[] | undefined): { readonly name: string } | undefined => commands?.find((command) => command.name === AGENT_COMPACT_COMMAND);

const requestedModelOf = (text: string, views: ModelViews): string => {
  const resolution = resolveTypedModelRef(typedModelText(text), views);
  if (resolution.kind === 'found') {
    if (!canDoJob(resolution.model, 'session')) throw invalidRequest(modelJobRefusal(displayIn(views, resolution.model.canon), 'session', resolution.model), 'model');
    return resolution.model.canon;
  }
  throw invalidRequest(modelRefErrorOf(text, resolution, views, 'gateway').message, 'model');
};

const displayIn = (views: ModelViews, model: string): string => displayMapOf(views).get(model) ?? model;

const checkModeAllowed = (mode: PermissionMode, bypassAllowed: boolean, autoModeClassifier: string | undefined, views: ModelViews): void => {
  if (mode === 'auto' && autoModeClassifier !== undefined && resolveStoredModelRef(storedModelRef(autoModeClassifier), views) === undefined) {
    throw conflict(AUTO_MODE_UNAVAILABLE.code, unknownClassifierMessage(autoModeClassifier));
  }
  if (mode === 'bypassPermissions' && !bypassAllowed) {
    throw modeNotAllowed('this session may not use the bypassPermissions mode');
  }
};

const keyedMcpServers = (servers: Record<string, Record<string, unknown>>): Record<string, Record<string, unknown>> => {
  const keyed = new Map<string, Record<string, unknown>>();
  for (const [label, server] of Object.entries(servers)) {
    const derived = serverKeyOfLabel(label, new Set(keyed.keys()));
    if (derived.kind === 'refused') throw invalidRequest(derived.reason, 'mcpServers');
    keyed.set(derived.key, server);
  }
  return Object.fromEntries(keyed);
};

const checkedMcpServers = (given: Record<string, Record<string, unknown>>): Record<string, Record<string, unknown>> => {
  const servers = keyedMcpServers(given);
  for (const [name, server] of Object.entries(servers)) {
    try {
      assertSessionMcpServers({ [name]: server });
    } catch (error) {
      if (error instanceof Error) throw invalidRequest(`the MCP server ${JSON.stringify(name)} is refused: ${error.message}`, 'mcpServers');
      throw error;
    }
  }
  return servers;
};

const parseStatusFilter = (raw: string | null): RunStatus[] | undefined => {
  if (raw === null) return undefined;
  const statuses = raw.split(',');
  for (const status of statuses) {
    if (!(RUN_STATUSES as readonly string[]).includes(status)) throw invalidRequest(`unknown run status ${JSON.stringify(status)}`, 'status');
  }
  return statuses as RunStatus[];
};

export const createRunApp = (deps: RunAppDeps): Hono => createRunRoutes(deps).app;

export const createRunRoutes = (deps: RunAppDeps): RunRoutes => {
  const { store, notifier } = deps;
  const app = new Hono();

  const requireSession = (id: string) => {
    const session = store.getSession(id);
    if (session === undefined) throw notFound(`session ${id} does not exist`);
    return session;
  };

  const requireRun = (id: string): Run => {
    const run = store.getRun(id);
    if (run === undefined) throw notFound(`run ${id} does not exist`);
    return run;
  };

  const requirePerson = (context: Context): void => requirePersonCapability(context.req.raw, deps.personCapability);

  const clientIdOf = (context: Context, session: Session): string | undefined => routeClientOf(store.clients, context.req.raw, { kind: 'session', sessionId: session.id });

  const refuseClosedClient = (context: Context, routePath: string): void => {
    const clientId = context.req.header(CLIENT_ID_HEADER);
    if (clientId === undefined || routePath.startsWith(CLIENTS_ROUTE_PREFIX)) return;
    const answer = clientRequestAnswer(store.clients.get(clientId)?.state);
    if (answer.kind === 'refused') throw clientRefused(answer.code, clientId);
  };

  const route: RouteRegistrar = (routePath, handlers, access) => {
    app.all(routePath, (context) => {
      const method = context.req.method;
      const handler = method === 'HEAD' ? handlers['GET'] : handlers[method];
      if (handler === undefined) throw methodNotAllowed(handlers['GET'] === undefined ? Object.keys(handlers) : [...Object.keys(handlers), 'HEAD']);
      if (access?.person.includes(method) === true) requirePerson(context);
      refuseClosedClient(context, routePath);
      return handler(context);
    });
  };

  const health: Handler = async (context) =>
  json({
    status: 'ok',
    version: deps.version,
    apiVersion: 1,
    pid: deps.health.pid,
    startedAt: deps.health.startedAt,
    state: deps.isDraining() ? 'draining' : deps.role() === 'retiring' ? 'retiring' : 'running',
    role: deps.role(),
    steps: deps.work.runs().length,
    jobs: deps.work.jobs().length,
    interrupts: interruptedWorkOf(deps.work.runs(), deps.work.jobs()),
    sandbox: await deps.health.sandbox(context.req.raw.signal),
    retention: deps.health.retention(),
  });

  const drainingError = () => serviceUnavailable('draining', 'the service is draining and accepts no new work');

  const refusalOfRole: Readonly<Record<GenerationRole, (() => ApiError) | undefined>> = { starting, serving: undefined, retiring: moved };

  const newWorkRefusal = (): ApiError | undefined => (deps.isDraining() ? drainingError() : refusalOfRole[deps.role()]?.());

  const refuseNewWork = (): void => {
    const refusal = newWorkRefusal();
    if (refusal !== undefined) throw refusal;
  };

  const refuseWhileRetiring = (): void => {
    if (deps.isDraining()) throw drainingError();
    if (deps.role() === 'retiring') throw moved();
  };

  const gatewayListing = async (signal: AbortSignal): Promise<ModelListing> => {
    try {
      return await deps.modelListing(signal);
    } catch (error) {
      throw listingReadFailure(error);
    }
  };

  const settingsThrough = async <Loaded>(load: () => Promise<Loaded>): Promise<Loaded> => {
    try {
      return await load();
    } catch (error) {
      if (error instanceof ConfigError) throw configError(error.message);
      throw error;
    }
  };

  const sessionSettingsOf = (cwd: string, signal: AbortSignal): Promise<SessionCreateSettings> => settingsThrough(() => deps.sessionCreateSettings(cwd, signal));

  const sessionReadSettingsOf = (cwd: string, signal: AbortSignal): Promise<SessionCreateSettings> => settingsThrough(() => deps.sessionReadSettings(cwd, signal));

  const listedSessionOf = (id: string): ListedSession => {
    const listed = store.getListedSession(id);
    if (listed === undefined) throw notFound(`session ${id} does not exist`);
    return listed;
  };

  const agentFactsOf = (session: Session, profile: string): AgentSessionView => {
    const reportedFor = store.readAgentSession(session.id)?.profile;
    return agentViewOf(reportedFor === undefined || reportedFor === profile ? store.readAgentState(session.id) : {}, deps.agentProgram?.checkedState(profile), session.agentMode);
  };

  const agentViewOfSession = async (session: Session, signal: AbortSignal): Promise<AgentSessionView | undefined> => {
    const target = await deps.agentProgram?.target(session.model, signal);
    return target === undefined ? undefined : agentFactsOf(session, target.profile);
  };

  const requireAgentChoice = (view: AgentSessionView, category: 'mode' | 'thought_level', value: string, display: string): void => {
    const choices = agentChoicesOf(view, category);
    const param = category === 'mode' ? 'agentMode' : 'effort';
    if (choices === undefined) throw invalidRequest(agentChoicesUnknownText(category === 'mode' ? 'modes' : 'thinking levels', display), param);
    const available = choices.options.map((option) => option.value);
    if (!available.includes(value)) throw invalidRequest(unknownAgentChoiceText(category === 'mode' ? 'mode' : 'effort', value, display, available), param);
  };

  const checkedChoices = async (view: (profile: string) => AgentSessionView, model: string, choices: { readonly effort?: string | null | undefined; readonly agentMode?: string | undefined }, signal: AbortSignal): Promise<void> => {
    const target = await deps.agentProgram?.target(model, signal);
    const display = displayIn((await gatewayListing(signal)).views, model);
    if (target === undefined) {
      if (choices.agentMode !== undefined) throw invalidRequest(agentModeForOwnModelText(display), 'agentMode');
      if (typeof choices.effort === 'string' && !isReasoningEffort(choices.effort)) throw invalidRequest(unknownAgentChoiceText('effort', choices.effort, display, REASONING_EFFORTS), 'effort');
      return;
    }
    if (typeof choices.effort === 'string') requireAgentChoice(view(target.profile), 'thought_level', choices.effort, display);
    if (choices.agentMode !== undefined) requireAgentChoice(view(target.profile), 'mode', choices.agentMode, display);
  };

  const refuseHandOverTooLarge = async (session: Session, model: string, signal: AbortSignal): Promise<void> => {
    const target = await deps.agentProgram?.target(model, signal);
    if (target === undefined || (await deps.agentProgram?.target(session.model, signal))?.profile === target.profile) return;
    const window = store.readAgentWindow(target.profile);
    if (window === undefined) return;
    const estimate = handOverEstimateOf(store, session.id);
    if (handOverFitOf(estimate, window).kind !== 'over') return;
    const listing = await gatewayListing(signal);
    const role = listing.roles?.compaction;
    const capable = role !== undefined && listing.views.some((view) => view.canon === role && canDoJob(view, 'compaction'));
    if (!capable) throw invalidRequest(handOverTooLargeText(displayIn(listing.views, model), estimate, window), 'model');
  };

  const sendAgentMode = async (session: Session, mode: string, signal: AbortSignal): Promise<Session> => {
    const target = await deps.agentProgram?.target(session.model, signal);
    const live = target === undefined ? undefined : deps.agentProgram?.sessions.live(session.id);
    if (target === undefined || live === undefined || live.profile !== target.profile) {
      const kept = store.setAgentMode(session.id, mode);
      if (kept.kind === 'not_found') throw notFound(`session ${session.id} does not exist`);
      return kept.session;
    }
    const answer = await live.setMode(mode);
    if (answer.kind === 'refused') throw answer.error.code === SIGNED_OUT_CODE ? agentRefused('sign_in', SIGN_IN_REQUIRED_CODE, target.program.signInText) : agentRefused('failed', AGENT_FAILURE_CODE, answer.error.message);
    if (answer.kind === 'ended') throw agentRefused('failed', AGENT_FAILURE_CODE, live.endText(answer.end));
    const cleared = store.setAgentMode(session.id, null);
    if (cleared.kind === 'not_found') throw notFound(`session ${session.id} does not exist`);
    return cleared.session;
  };

  const sessionViewOf = async (session: Session, signal: AbortSignal, loaded?: SessionCreateSettings) => {
    const agent = await agentViewOfSession(session, signal);
    const view = { ...toSessionView(store, listedSessionOf(session.id)), ...(agent === undefined ? {} : { agent }) };
    if (session.permissionMode !== 'auto') return view;
    const settings = loaded ?? (await sessionReadSettingsOf(session.cwd, signal));
    const model = settings.autoModeClassifier ?? session.model;
    const key = await deps.autoModeKey(model, signal);
    if (key === undefined) return view;
    const autoClassifier = await readAutoClassifierView({ model, key, directory: autoFitDirectoryOf(deps.home) });
    return { ...view, autoClassifier };
  };

  const createSession: Handler = async (context) => {
    refuseNewWork();
    const body = validateBody<CreateSessionBody>('CreateSessionRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    const paths = hostPaths(context.req.raw.signal);
    const resolved = await paths.canonicalDirectory(body.cwd);
    if (!resolved.ok) throw invalidRequest(`cwd ${body.cwd} ${resolved.reason}`, 'cwd');
    const cwd = resolved.path;
    const cwdArea = await protectedAreaOf(deps.protectedRootAreas, cwd, paths);
    if (cwdArea !== undefined) throw invalidRequest(`cwd ${body.cwd} is inside ${cwdArea} and cannot be a session root`, 'cwd');
    const { views, start } = await gatewayListing(context.req.raw.signal);
    const model = body.model !== undefined ? requestedModelOf(body.model, views) : startModelOf({ count: views.length, start });
    if (model === undefined) throw targetNotReady(messageOf('noModelConnected', 'cli'));
    await checkedChoices((profile) => agentViewOf({}, deps.agentProgram?.checkedState(profile), null), model, { effort: body.effort, agentMode: body.agentMode }, context.req.raw.signal);
    const settings = await sessionSettingsOf(cwd, context.req.raw.signal);
    const additionalDirectories: string[] = [];
    const seen = new Set<string>([await paths.comparablePath(cwd)]);
    for (const entry of settings.additionalDirectories) {
      const area = await protectedAreaOf(deps.protectedRootAreas, entry, paths);
      if (area !== undefined) {
        throw configError(`additionalDirectories entry ${entry} is inside ${area} and cannot be a session root`, 'additionalDirectories');
      }
      const key = await paths.comparablePath(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      additionalDirectories.push(entry);
    }
    const permissionMode = body.permissionMode ?? settings.defaultMode ?? DEFAULT_PERMISSION_MODE;
    const bypassAllowed =
      body.bypassAllowed === true || (settings.defaultMode === 'bypassPermissions' && settings.defaultModeOrigin === 'user');
    checkModeAllowed(permissionMode, bypassAllowed, settings.autoModeClassifier, views);
    const stripped = stripCredentialEnv(body.env, settings.credentialEnvNames, settings.credentials);
    const mcpServers = checkedMcpServers(body.mcpServers ?? {});
    const carried = body.screen === undefined ? undefined : requireSession(body.screen.carry);
    refuseNewWork();
    const saved = await deps.agentProgram?.target(model, context.req.raw.signal);
    const effort = body.effort ?? saved?.effort;
    const agentMode = body.agentMode ?? saved?.mode;
    const session = store.createSession({ cwd, env: stripped.env, permissionMode, model, ...(effort === undefined ? {} : { effort }), ...(agentMode === undefined ? {} : { agentMode }), ...(body.outputStyle === undefined ? {} : { outputStyle: body.outputStyle }), bypassAllowed, ...(body.sandboxNetwork === undefined ? {} : { sandboxNetwork: body.sandboxNetwork }), additionalDirectories, mcpServers, ...(carried === undefined ? {} : { carryWarningsFrom: carried.id }) });
    const notice = body.terminalUi === false ? await undecidedFolderNotice(store.trust, cwd, context.req.raw.signal) : {};
    return json({ session: await sessionViewOf(session, context.req.raw.signal, settings), strippedEnvKeys: stripped.removed, ...notice }, 201, { location: `/v1/sessions/${session.id}` });
  };

  const everySession = (filter: { cwd?: string }): ListedSession[] => {
    const sessions: ListedSession[] = [];
    let cursor: string | null = null;
    do {
      const page = store.listSessions({ ...filter, limit: SESSION_PAGE_ROWS, cursor });
      sessions.push(...page.sessions);
      cursor = page.next;
    } while (cursor !== null);
    return sessions;
  };

  const sessionPageOf = (context: Context, filter: { cwd?: string }): Response => {
    const limit = pageLimitOf(context.req.query('limit'), SESSION_PAGE_ROWS);
    try {
      const page = store.listSessions({ ...filter, limit, cursor: context.req.query('cursor') ?? null });
      return json({ sessions: page.sessions.map((session) => toSessionView(store, session)), next: page.next });
    } catch (error) {
      if (error instanceof RangeError) throw invalidRequest(error.message, 'cursor');
      throw error;
    }
  };

  const listSessions: Handler = async (context) => {
    const requested = context.req.query('cwd');
    if (requested === undefined) return sessionPageOf(context, {});
    return sessionPageOf(context, { cwd: await canonicalProject(requested, 'cwd', context.req.raw.signal) });
  };

  const listSessionSummaries: Handler = async (context) => {
    const requested = context.req.query('cwd');
    const sessions =
      requested === undefined
        ? store.listSessionSummaries({})
        : store.listSessionSummaries({ cwd: await canonicalProject(requested, 'cwd', context.req.raw.signal) });
    return json({ sessions });
  };

  const getSession: Handler = async (context) => json({ session: await sessionViewOf(requireSession(context.req.param('id') ?? ''), context.req.raw.signal) });

  const patchSession: Handler = async (context) => {
    const session = requireSession(context.req.param('id') ?? '');
    requireRootSession(session);
    const body = validateBody<PatchSessionBody>('PatchSessionRequest', await readJson(context.req.raw, PATCH_MEDIA_TYPES, deps.maxBodyBytes));
    if (body.permissionMode !== undefined) {
      const settings = await sessionReadSettingsOf(session.cwd, context.req.raw.signal);
      checkModeAllowed(body.permissionMode, session.bypassAllowed, settings.autoModeClassifier, (await gatewayListing(context.req.raw.signal)).views);
    }
    const model = body.model === undefined ? undefined : requestedModelOf(body.model, (await gatewayListing(context.req.raw.signal)).views);
    if (model !== undefined && model !== session.model) await refuseHandOverTooLarge(session, model, context.req.raw.signal);
    await checkedChoices((profile) => agentFactsOf(session, profile), model ?? session.model, { effort: body.effort, agentMode: body.agentMode }, context.req.raw.signal);
    const mcpServers = body.mcpServers === undefined ? undefined : checkedMcpServers(body.mcpServers);
    const screen = body.screen === undefined || body.screen === 'new' ? body.screen : { carry: requireSession(body.screen.carry).id };
    let nextName: string | null | undefined;
    if (body.name !== undefined) {
      if (body.name === null) nextName = null;
      else {
        const trimmed = body.name.trim();
        if (trimmed === '') throw invalidRequest('session name must not be empty', 'name');
        if (trimmed.length > SESSION_NAME_MAX_CHARS) throw invalidRequest(`session name must be at most ${SESSION_NAME_MAX_CHARS} characters`, 'name');
        nextName = trimmed;
      }
    }
    let current = session;
    if (screen !== undefined) store.warnings.enterScreen(session.id, screen);
    if (model !== undefined) {
      const switched = store.setModel(session.id, model);
      if (switched.kind === 'not_found') throw notFound(`session ${session.id} does not exist`);
      current = switched.session;
    }
    const switchedAway = model !== undefined && model !== session.model;
    const effort = body.effort === undefined && switchedAway && current.effort !== null ? null : body.effort;
    if (switchedAway && body.agentMode === undefined && current.agentMode !== null) {
      const cleared = store.setAgentMode(session.id, null);
      if (cleared.kind === 'not_found') throw notFound(`session ${session.id} does not exist`);
      current = cleared.session;
    }
    if (effort !== undefined) {
      const result = store.setEffort(session.id, effort);
      if (result.kind === 'not_found') throw notFound(`session ${session.id} does not exist`);
      current = result.session;
    }
    if (body.agentMode !== undefined) current = await sendAgentMode(current, body.agentMode, context.req.raw.signal);
    if (body.outputStyle !== undefined) {
      const result = store.setOutputStyle(session.id, body.outputStyle);
      if (result.kind === 'not_found') throw notFound(`session ${session.id} does not exist`);
      current = result.session;
    }
    if (mcpServers !== undefined) {
      const replaced = store.setSessionMcpServers(session.id, mcpServers);
      if (replaced.kind === 'not_found') throw notFound(`session ${session.id} does not exist`);
      current = replaced.session;
    }
    if (body.permissionMode !== undefined) {
      const result = store.setPermissionMode(session.id, body.permissionMode);
      if (result.kind === 'not_found') throw notFound(`session ${session.id} does not exist`);
      current = result.session;
    }
    if (nextName !== undefined || body.inbound !== undefined) {
      const updated = store.setSessionMeta(session.id, {
        ...(nextName === undefined ? {} : { name: nextName }),
        ...(body.inbound === undefined ? {} : { inboundPolicy: body.inbound }),
      });
      if (updated.kind === 'not_found') throw notFound(`session ${session.id} does not exist`);
      current = updated.session;
    }
    return json({ session: await sessionViewOf(current, context.req.raw.signal) });
  };

  const listRuns: Handler = (context) => {
    const session = requireSession(context.req.param('id') ?? '');
    const statuses = parseStatusFilter(context.req.query('status') ?? null);
    return json({ runs: store.listRuns(session.id, statuses).map((run) => storedRunView(store, run)) });
  };

  const activationOf = async (session: Session, name: string, signal: AbortSignal) => {
    const skills = await deps.skills.load(session, signal);
    try {
      return await skills.activate(name);
    } catch (error) {
      if (error instanceof UnknownSkillError) throw unknownSkill(error.message);
      if (error instanceof SkillActivationError) throw skillUnavailable(error.message);
      throw error;
    }
  };

  const listSkills: Handler = async (context) => {
    const skills = await deps.skills.load(requireSession(context.req.param('id') ?? ''), context.req.raw.signal);
    return json({ skills: skills.skills.map(toSkillView), warnings: [...skills.warnings] });
  };

  const inspectSkills: Handler = async (context) => {
    const url = new URL(context.req.url);
    const rawProject = url.searchParams.get('project');
    if (rawProject === null || rawProject === '') throw invalidRequest('the folder query parameter is required', 'project');
    const signal = context.req.raw.signal;
    const project = await canonicalProject(rawProject, 'project', signal);
    const nameFilter = url.searchParams.get('name');
    const skillSession = { cwd: project } as Session;
    const skillSet = await deps.skills.load(skillSession, signal);
    const securityConfig = (await deps.securitySettings?.(project, signal)) ?? {
      security: defaultSecuritySettings(),
      skillPolicies: {},
      tracePolicies: [],
    };
    const rules = await deps.permissionRules(skillSession, signal);
    const denyRules = rules.filter((rule) => rule.effect === 'deny');
    const entries: SkillInspectEntry[] = skillSet.skills.map((skill) => {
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
    const filtered = nameFilter === null || nameFilter === '' ? entries : entries.filter((entry) => entry.name === nameFilter);
    if (nameFilter !== null && nameFilter !== '' && filtered.length === 0) {
      throw notFound(`skill ${nameFilter} does not exist`);
    }
    const response: SkillsInspectResponse = {
      project,
      security: securityConfig.security,
      tracePolicies: [...securityConfig.tracePolicies],
      skills: filtered,
    };
    return json(response);
  };

  const startWarnings: Handler = async (context) => {
    const session = requireSession(context.req.param('id') ?? '');
    requireRootSession(session);
    const facts = await deps.fileFacts(session, context.req.raw.signal, clientIdOf(context, session));
    const { shown } = store.warnings.mark({ sessionId: session.id, candidates: facts.map((fact) => fact.message) });
    const response: StartWarningsResponse = { shown: shown.map((message) => ({ message, asked: facts.some((fact) => fact.message === message && fact.asked) })) };
    return json(response);
  };

  const markWarningsShown: Handler = async (context) => {
    const session = requireSession(context.req.param('id') ?? '');
    requireRootSession(session);
    const body = validateBody<MarkWarningsShownRequest>('MarkWarningsShownRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    const response: MarkWarningsShownResponse = store.warnings.mark({ sessionId: session.id, candidates: body.messages });
    return json(response);
  };

  const listAgents: Handler = async (context) => {
    const agents = await deps.agents.load(requireSession(context.req.param('id') ?? ''), context.req.raw.signal);
    return json({ agents: agents.agents.map(toAgentView), warnings: [...agents.warnings] });
  };

  const capabilitiesOf = async (session: Session, signal: AbortSignal): Promise<ModelCapabilities> => {
    try {
      return await deps.modelCapabilities(session.model, signal);
    } catch (error) {
      throw gatewayReadFailure(error);
    }
  };

  const requireImageInput = async (session: Session, images: readonly unknown[] | undefined, signal: AbortSignal): Promise<void> => {
    if (images === undefined || images.length === 0) return;
    const capabilities = await capabilitiesOf(session, signal);
    if (isConversationCapabilities(capabilities)) return;
    if (!capabilities.imageInput) throw imageInputUnsupported(displayIn((await gatewayListing(signal)).views, session.model));
  };

  const locatedIssue = (url: string): IssueReference => {
    try {
      return deps.issues.locate(url);
    } catch (error) {
      throw invalidRequest(error instanceof Error ? error.message : String(error), 'issue');
    }
  };

  const issueOf = async (session: Session, body: CreateRunBody, signal: AbortSignal): Promise<IssueRead | undefined> => {
    if (body.issue === undefined) return undefined;
    if (body.mandate?.profile === undefined) {
      throw invalidRequest('a run from an issue runs under a named mandate: name one of the mandates declared under mandates in the user settings', 'mandate');
    }
    const reference = locatedIssue(body.issue.url);
    try {
      return { reference, content: await deps.issues.read(reference, signal) };
    } catch (error) {
      signal.throwIfAborted();
      throw issueUnreadable(reference.url, error instanceof Error ? error.message : String(error));
    }
  };

  const agentWindowOf = async (session: Session, signal: AbortSignal): Promise<number | undefined> => {
    const target = await deps.agentProgram?.target(session.model, signal);
    return target === undefined ? undefined : deps.store.readAgentWindow(target.profile);
  };

  const attachedTo = async (session: Session, text: string, attachMentions: boolean | undefined, signal: AbortSignal): Promise<AttachedMentions> => {
    if (attachMentions !== true || mentionsOf(text).length === 0) return { attachments: [], images: [] };
    const capabilities = await capabilitiesOf(session, signal);
    if (isConversationCapabilities(capabilities)) return deps.userInput.attach(session, text, { ceiling: (await agentWindowOf(session, signal)) ?? Number.POSITIVE_INFINITY, imageInput: true, signal });
    return deps.userInput.attach(session, text, { ceiling: capabilities.contextWindow - outputReserveFor(capabilities), imageInput: capabilities.imageInput, signal });
  };

  const refuseDeniedConditions = async (session: Session, mandate: Mandate | undefined, signal: AbortSignal): Promise<void> => {
    const conditions = (mandate?.completion?.conditions ?? []).map(({ command }) => ({ command, source: 'request' as const }));
    if (conditions.length === 0) return;
    const denied = deniedConditionOf(await deps.permissionRules(session, signal), knownValue(session.permissionMode, `the permission mode of session ${session.id}`), conditions);
    if (denied !== undefined) throw invalidRequest(deniedConditionText(denied), 'mandate');
  };

  const refuseRefutedMandate = async (session: Session, mandate: Mandate | undefined, signal: AbortSignal): Promise<void> => {
    if (mandate?.scope === undefined) return;
    const verdict = await deps.mandateVerification({ cwd: session.cwd, mode: knownValue(session.permissionMode, `the permission mode of session ${session.id}`), mandate }, signal);
    if (refusingRefutations(verdict).length > 0) throw conflict(POLICY_REFUTED_CODE, policyRefutedMessage(verdict));
  };

  const standingOfGateway = async (signal: AbortSignal): Promise<GatewayStanding> => {
    try {
      return await deps.gatewayStanding(signal);
    } catch (error) {
      signal.throwIfAborted();
      throw serviceUnavailable('gateway_unavailable', `The models cannot be reached, and the supervisor of the daemon could not be asked why: ${error instanceof Error ? error.message : String(error)}. The request was not run; send it again.`);
    }
  };

  const listingUnlessRestarting = async (signal: AbortSignal): Promise<ModelListing | undefined> => {
    try {
      return await deps.modelListing(signal);
    } catch (error) {
      if (!isGatewayUnavailable(error)) throw listingReadFailure(error);
      const standing = await standingOfGateway(signal);
      if (standing.kind === 'given-up') throw gatewayGivenUp(standing.state);
      return undefined;
    }
  };

  const admittedTermsOf = async (session: Session, request: RunTermsRequest, signal: AbortSignal): Promise<RunTerms> => {
    await sessionSettingsOf(session.cwd, signal);
    const listing = await listingUnlessRestarting(signal);
    const sessionModel = listing === undefined ? undefined : resolveStoredModelRef(storedModelRef(session.model), listing.views);
    if (listing !== undefined && sessionModel === undefined) throw modelNotConfigured(sessionModelNotConfiguredText(session.model));
    if (listing !== undefined && sessionModel !== undefined && !canDoJob(sessionModel, 'session')) {
      throw invalidRequest(modelJobRefusal(displayIn(listing.views, sessionModel.canon), 'session', sessionModel), 'model');
    }
    const { delegation } = deps;
    const terms = await runTermsOf({
      request,
      defaults: deps.defaults,
      settings: delegation === undefined ? {} : await settingsThrough(() => delegation.settings(signal)),
      ...(delegation === undefined ? {} : { project: () => projectMandateOf(delegation, session.cwd, signal) }),
      billing: async () => {
        if (sessionModel === undefined) throw pricesWhileRestarting();
        if (delegation === undefined) return { metered: false, priced: false };
        return delegation.chainBilling(sessionModel.canon, signal);
      },
    });
    await refuseDeniedConditions(session, terms.mandate, signal);
    await refuseRefutedMandate(session, terms.mandate, signal);
    return terms;
  };

  const modelViewOfSession = async (session: Session, signal: AbortSignal) => {
    const listing = await listingUnlessRestarting(signal);
    return listing === undefined ? undefined : resolveStoredModelRef(storedModelRef(session.model), listing.views);
  };

  const reportedView = async (runId: string, signal: AbortSignal) => {
    const { report, run } = await store.journalFacts.report({ runId }, signal);
    return { ...storedRunView(store, run), report };
  };

  const createRun: Handler = async (context) => {
    const session = requireSession(context.req.param('id') ?? '');
    requireRootSession(session);
    const clientId = clientIdOf(context, session);
    const idempotencyKey = parseIdempotencyKey(context.req.header('idempotency-key') ?? null);
    const parsed = await readJson(context.req.raw, JSON_MEDIA_TYPES, PROMPT_BODY_MAX_BYTES);
    const body = validateBody<CreateRunBody>('CreateRunRequest', parsed);
    refuseOversizeImages(body.images);
    const idempotency = idempotencyKey === undefined ? undefined : { idempotencyKey, requestDigest: sha256Hex(canonicalJson(parsed)) };
    const replay = async (): Promise<Response | undefined> => {
      const found = idempotency === undefined ? undefined : store.findRunByIdempotencyKey(session.id, idempotency.idempotencyKey);
      if (idempotency === undefined || found === undefined) return undefined;
      if (!sameRunRequest(found, idempotency.requestDigest)) throw idempotencyKeyReused();
      return json({ run: await reportedView(found.run.id, context.req.raw.signal) }, 202, { location: `/v1/runs/${found.run.id}`, 'idempotent-replayed': 'true' });
    };
    const replayOf = async (refusal: ApiError): Promise<Response> => {
      const replayed = await replay();
      if (replayed === undefined) throw refusal;
      return replayed;
    };
    const replayWhileRefusing = (): Promise<Response> | undefined => {
      const refusal = newWorkRefusal();
      return refusal === undefined ? undefined : replayOf(refusal);
    };
    const refused = replayWhileRefusing();
    if (refused !== undefined) return refused;
    const replayed = await replay();
    if (replayed !== undefined) return replayed;
    const terms = await admittedTermsOf(
      session,
      { ...(body.mandate === undefined ? {} : { mandate: body.mandate }), ...(body.limits === undefined ? {} : { limits: body.limits }), ...(body.timeoutMs === undefined ? {} : { timeoutMs: body.timeoutMs }) },
      context.req.raw.signal,
    );
    if (body.skill !== undefined) {
      const sessionView = await modelViewOfSession(session, context.req.raw.signal);
      if (sessionView !== undefined && !answersRequest(sessionView, {})) throw invalidRequest(modelRequestRefusal(displayIn((await gatewayListing(context.req.raw.signal)).views, sessionView.canon), sessionView), 'skill');
    }
    const skill = body.skill === undefined ? undefined : await activationOf(session, body.skill, context.req.raw.signal);
    await requireImageInput(session, body.images, context.req.raw.signal);
    const attached = await attachedTo(session, body.input, body.attachMentions, context.req.raw.signal);
    const issue = await issueOf(session, body, context.req.raw.signal);
    const images = [...(body.images ?? []), ...attached.images];
    const attachments = [...attached.attachments, ...(issue === undefined ? [] : [{ type: 'forge_issue' as const, issue: issue.reference.url, content: issue.content }])];
    const refusedDuringChecks = replayWhileRefusing();
    if (refusedDuringChecks !== undefined) return refusedDuringChecks;
    const runInput = {
      input: body.input,
      ...idempotency,
      timeoutMs: terms.timeoutMs,
      limits: terms.limits,
      pins: issue === undefined ? {} : { [ISSUE_PIN]: issue.reference },
      history: body.history ?? 'inherit',
      ...(skill === undefined ? {} : { skill }),
      ...(images.length === 0 ? {} : { images }),
      ...(attachments.length === 0 ? {} : { attachments }),
      ...(terms.mandate === undefined ? {} : { mandate: terms.mandate }),
      ...(body.synthetic === undefined ? {} : { synthetic: body.synthetic }),
      ...(clientId === undefined ? {} : { clientId }),
    };
    const result = issue !== undefined && body.issue?.once === true ? await store.createIssueRunAndEnqueue(session.id, runInput, issue.reference.url) : await store.createRunAndEnqueue(session.id, runInput);
    if (result.kind === 'not_found') throw notFound(`session ${session.id} does not exist`);
    if (result.kind === 'key_reused') throw idempotencyKeyReused();
    if (result.kind === 'client_closed' || result.kind === 'client_unknown') throw clientRefused(result.kind, clientId ?? '');
    if (result.kind === 'already_started') throw conflict('issue_already_started', `the issue ${body.issue?.url ?? ''} was started in this folder before, by run ${result.runId}, and starts once`);
    return json({ run: await reportedView(result.run.id, context.req.raw.signal) }, 202, {
      location: `/v1/runs/${result.run.id}`,
      ...(result.kind === 'existing' ? { 'idempotent-replayed': 'true' } : {}),
    });
  };

  const compactSession: Handler = async (context) => {
    const session = requireSession(context.req.param('id') ?? '');
    requireRootSession(session);
    const clientId = clientIdOf(context, session);
    refuseNewWork();
    const body = validateBody<CompactSessionRequest>('CompactSessionRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    const terms = await admittedTermsOf(session, {}, context.req.raw.signal);
    const sessionView = await modelViewOfSession(session, context.req.raw.signal);
    const agentView = await agentViewOfSession(session, context.req.raw.signal);
    const conversationTarget = sessionView === undefined && (await deps.agentProgram?.target(session.model, context.req.raw.signal)) !== undefined;
    const isConversation = sessionView?.outputKind === 'conversation' || conversationTarget;
    const agentCompacts = isConversation && agentView !== undefined && agentCompactCommandOf(agentView.commands) !== undefined;
    if ((sessionView !== undefined && !canDoJob(sessionView, 'compaction') && !agentCompacts) || (conversationTarget && !agentCompacts)) {
      const display = sessionView === undefined ? session.model : displayIn((await gatewayListing(context.req.raw.signal)).views, sessionView.canon);
      throw invalidRequest(modelJobRefusal(display, 'compaction', sessionView ?? { outputKind: 'conversation' }), 'model');
    }
    refuseNewWork();
    if (store.userShell.runActive(session.id)) throw conflict(USER_SHELL_RUN_ACTIVE_CODE, 'a run of this session is working; the compaction starts when it has ended');
    const result = await store.createRunAndEnqueue(session.id, {
      input: compactInputOf(body.instructions),
      timeoutMs: terms.timeoutMs,
      limits: terms.limits,
      pins: agentCompacts ? {} : compactPinOf(body.instructions),
      history: 'inherit',
      ...(clientId === undefined ? {} : { clientId }),
    });
    if (result.kind === 'not_found') throw notFound(`session ${session.id} does not exist`);
    if (result.kind === 'key_reused') throw idempotencyKeyReused();
    if (result.kind === 'client_closed' || result.kind === 'client_unknown') throw clientRefused(result.kind, clientId ?? '');
    return json({ run: storedRunView(store, result.run) }, 202, { location: `/v1/runs/${result.run.id}` });
  };

  const refuseRunStartedByInbox = (session: Session): void => {
    if (deps.isDraining()) throw drainingError();
    if (!store.userShell.runActive(session.id)) refuseNewWork();
  };

  const addInbox: Handler = async (context) => {
    const session = requireSession(context.req.param('id') ?? '');
    requireRootSession(session);
    const clientId = clientIdOf(context, session);
    refuseRunStartedByInbox(session);
    const body = validateBody<AddInboxBody>('AddInboxRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, PROMPT_BODY_MAX_BYTES));
    refuseOversizeImages(body.images);
    await requireImageInput(session, body.images, context.req.raw.signal);
    const terms = await admittedTermsOf(session, {}, context.req.raw.signal);
    const attached = await attachedTo(session, body.text, body.attachMentions, context.req.raw.signal);
    const images = [...(body.images ?? []), ...attached.images];
    refuseRunStartedByInbox(session);
    const result = await store.inbox.add(session.id, {
      delivery: body.delivery,
      text: body.text,
      ...(images.length === 0 ? {} : { images }),
      ...(attached.attachments.length === 0 ? {} : { attachments: attached.attachments }),
      run: { timeoutMs: terms.timeoutMs, limits: terms.limits, pins: {} },
      ...(clientId === undefined ? {} : { clientId }),
    });
    if (result.kind === 'not_found') throw notFound(`session ${session.id} does not exist`);
    if (result.kind === 'full') throw conflict(INBOX_FULL_CODE, inboxFullMessage());
    if (result.kind === 'client_closed' || result.kind === 'client_unknown') throw clientRefused(result.kind, clientId ?? '');
    return json({ row: inboxRowView(result.row), pending: result.pending.map(inboxRowView) }, 201);
  };

  const listInbox: Handler = (context) => {
    const session = requireSession(context.req.param('id') ?? '');
    return json({ pending: store.inbox.list(session.id).map(inboxRowView) });
  };

  const withdrawInbox: Handler = (context) => {
    const id = context.req.param('id') ?? '';
    const result = store.inbox.withdraw(id);
    if (result.kind === 'not_found') throw notFound(`waiting message ${id} does not exist`);
    return json({ outcome: result.kind, row: inboxRowView(result.row), pending: result.pending.map(inboxRowView) });
  };

  const runSuccessor: Handler = (context) => {
    const run = requireRun(context.req.param('id') ?? '');
    const next = store.inbox.successorOf(run.id);
    return json({ successor: next === undefined ? null : storedRunView(store, next) });
  };

  const listChildRuns: Handler = (context) => {
    const run = requireRun(context.req.param('id') ?? '');
    return json({ runs: store.listChildRuns(run.id).map((run) => storedRunView(store, run)) });
  };

  const listJobs: Handler = (context) => {
    const session = requireSession(context.req.param('id') ?? '');
    return json({ jobs: store.jobs.listForSession(session.id).map(toJobView) });
  };

  const requireRootSession = (session: Session): void => {
    if (store.rootSessionId(session.id) !== session.id) {
      throw conflict('child_session', `session ${session.id} belongs to a subagent run and takes no direct requests`);
    }
  };

  const runAnsweredBy: Handler = async (context) => json({ answeredBy: await answeredByOf(store, requireRun(context.req.param('id') ?? '').id, context.req.raw.signal) });

  const getRun: Handler = async (context) => json({ run: await reportedView(requireRun(context.req.param('id') ?? '').id, context.req.raw.signal) });

  const cancelRun: Handler = async (context) => {
    const id = context.req.param('id') ?? '';
    const result = await store.requestCancel(id);
    if (result.kind === 'not_found') throw notFound(`run ${id} does not exist`);
    if (result.kind === 'status_unknown') throw conflict('value_unknown', `run ${id} has a status this build does not know, so it is not cancelled by this build`);
    void deps.computerUseControl?.stopRun(id).catch(() => undefined);
    const settled = isTerminalStatus(result.run.status) && !result.changed;
    return json({ run: await reportedView(result.run.id, context.req.raw.signal) }, settled ? 200 : 202);
  };

  const runTrace: Handler = async (context) => {
    const run = requireRun(context.req.param('id') ?? '');
    const trace = await deps.runTrace(run.id, context.req.raw.signal);
    if (trace === undefined) throw notFound(`run ${run.id} has no recorded trace`);
    return json(trace);
  };

  const cost: Handler = async (context) => {
    const runId = context.req.query('run');
    const sessionId = context.req.query('session');
    const requestedCwd = context.req.query('cwd');
    const given = [runId, sessionId, requestedCwd].filter((value) => value !== undefined);
    if (given.length > 1) throw invalidRequest('pass at most one of run, session and cwd', 'run');
    const runsOfSession = (id: string) => store.listRuns(id).map((run) => ({ runId: run.id, sessionId: run.sessionId }));
    let runs: { runId: string; sessionId: string }[];
    let charges: ContextCharge[];
    if (runId !== undefined) {
      const run = requireRun(runId);
      runs = [{ runId: run.id, sessionId: run.sessionId }];
      charges = store.contextCharges.list({ runIds: [run.id] });
    } else if (sessionId !== undefined) {
      runs = runsOfSession(requireSession(sessionId).id);
      charges = store.contextCharges.list({ runIds: runs.map((run) => run.runId) });
    } else if (requestedCwd !== undefined) {
      const cwd = await canonicalProject(requestedCwd, 'cwd', context.req.raw.signal);
      runs = everySession({ cwd }).flatMap((session) => runsOfSession(session.id));
      charges = store.contextCharges.list({ project: cwd });
    } else {
      runs = everySession({}).flatMap((session) => runsOfSession(session.id));
      charges = store.contextCharges.list();
    }
    const format = context.req.query('format') ?? 'json';
    if (format !== 'json' && format !== 'text') throw invalidRequest('format must be json or text', 'format');
    const breakdownParam = context.req.query('breakdown');
    if (breakdownParam !== undefined && breakdownParam !== '1') throw invalidRequest('breakdown must be 1 when given', 'breakdown');
    if (breakdownParam === '1') {
      const { breakdown, text: breakdownText } = await deps.runCostBreakdown(runs, context.req.raw.signal, given.length === 0);
      if (format === 'json') return json(breakdown);
      return new Response(`${breakdownText}\n`, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    const { report, text } = await deps.runCost(runs, context.req.raw.signal, given.length === 0);
    const contextCharges = contextChargesView(charges);
    if (format === 'json') return json({ ...report, contextCharges });
    const chargesText = contextChargesText(contextCharges, report.total.inputTokens + report.total.outputTokens);
    return new Response(`${text}${chargesText === '' ? '' : `\n${chargesText}`}\n`, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  };

  const listRunApprovals: Handler = async (context) => {
    const run = requireRun(context.req.param('id') ?? '');
    return json({ approvals: await store.pendingApprovalViews(run.id), settled: await store.settledApprovalViews(run.id) });
  };

  const getApproval: Handler = async (context) => {
    const id = context.req.param('id') ?? '';
    const approval = await store.approvalView(id);
    if (approval === undefined) throw notFound(`approval ${id} does not exist`);
    return json({ approval });
  };

  const surfaceOf = (presented: string | undefined): Surface | undefined => SURFACES.find((surface) => surface === presented);

  const resolveApproval: Handler = async (context) => {
    const id = context.req.param('id') ?? '';
    const body = validateBody<ResolveApprovalBody>('ResolveApprovalRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    const result = await store.resolveApproval(id, body.optionId, surfaceOf(context.req.header(SURFACE_HEADER)));
    switch (result.kind) {
      case 'not_found':
        throw notFound(`approval ${id} does not exist`);
      case 'approval_not_pending':
        throw conflict('approval_not_pending', `approval ${id} is not pending: it was ${result.approval === undefined ? result.status : approvalEndingText(result.approval)}`);
      case 'request_missing':
        throw conflict('approval_not_pending', `approval ${id} has no recorded permission request`);
      case 'run_cancelled':
        throw conflict('run_cancelled', `the run of approval ${id} was cancelled`);
      case 'option_not_offered':
        throw invalidRequest(`option ${body.optionId} was not offered for approval ${id}`, 'optionId');
      case 'ok': {
        const approval = await store.approvalView(result.approval.id);
        if (approval === undefined) throw new Error(`approval ${result.approval.id} vanished after it was resolved`);
        return json({ approval, run: storedRunView(store, result.run) });
      }
    }
  };

  const streamOf = (context: Context, source: EventSource, cursor: number, watch: (wake: () => void) => () => void, coalesce?: EventCoalesceMode): Response =>
    context.req.method === 'HEAD'
      ? new Response(null, { status: 200, headers: STREAM_HEADERS })
      : eventStreamResponse({
          source,
          cursor,
          watch,
          timers: deps.timers,
          keepAliveMs: deps.keepAliveMs,
          signals: [deps.closeSignal, deps.retireSignal, context.req.raw.signal],
          finalFrame: deps.retireFrame,
          stopping: deps.stopping,
          onError: deps.onError,
          ...(coalesce === undefined ? {} : { coalesce }),
        });

  const coalesceOf = (context: Context): EventCoalesceMode | undefined => {
    const value = context.req.query('coalesce');
    if (value === undefined) return undefined;
    if (value === 'deltas') return value;
    throw invalidRequest('coalesce must be deltas', 'coalesce');
  };

  const runEvents: Handler = (context) => {
    const run = requireRun(context.req.param('id') ?? '');
    const cursor = parseCursor(context.req.raw, run.lastSeq);
    const coalesce = coalesceOf(context);
    const source: EventSource = {
      read: (after, limit) => {
        const current = requireRun(run.id);
        return { events: store.readRunEventStream(run.id, after, limit), endsAt: isTerminalStatus(current.status) ? current.lastSeq : undefined };
      },
      cursorOf: (event) => {
        if (!('seq' in event) || event.seq === null) throw new Error(`run ${run.id} stream read a session event`);
        return event.seq;
      },
    };
    return streamOf(context, source, cursor, (wake) => notifier.watchRun(run.id, wake), coalesce);
  };

  const sessionEvents: Handler = (context) => {
    const session = requireSession(context.req.param('id') ?? '');
    const cursor = parseCursor(context.req.raw, store.sessionMaxEventId(session.id));
    const source: EventSource = {
      read: (after, limit) => ({ events: store.readSessionEventStream(session.id, after, limit), endsAt: undefined }),
      cursorOf: (event) => event.id,
    };
    return streamOf(context, source, cursor, (wake) => notifier.watchSession(session.id, wake));
  };

  const sessionMessaging =
    deps.sessionMessaging ??
    createSessionMessagingService({
      store,
      notifier,
      clock: deps.clock,
      platform: deps.platform,
      defaults: deps.defaults,
      defaultInbound: async () => DEFAULT_SESSION_INBOUND_POLICY,
      isTrusted: async (cwd, signal) => (await store.trust.decisionAsked(cwd, signal)).decision === 'trusted',
      isDraining: deps.isDraining,
      role: deps.role,
    });

  const hooksOfSession = (sessionId: string): Promise<HooksSettings> => deps.hooks(requireSession(sessionId));

  registerClientRoutes(route, {
    store,
    hooksOf: hooksOfSession,
    shellFolderOf: deps.shellFolderOf,
    refuseNewWork,
    maxBodyBytes: deps.maxBodyBytes,
    holderSignals: [deps.closeSignal, deps.retireSignal],
    heldStreamOf: (context, options) =>
      eventStreamResponse({
        source: { read: () => ({ events: [], endsAt: undefined }), cursorOf: () => 0 },
        cursor: 0,
        watch: () => () => undefined,
        timers: deps.timers,
        keepAliveMs: deps.keepAliveMs,
        signals: [context.req.raw.signal],
        holderSignals: options.holderSignals,
        finalFrame: deps.retireFrame,
        stopping: deps.stopping,
        onError: deps.onError,
        opening: options.opening,
        onHolderEnded: options.onHolderEnded,
        onClosed: options.onClosed,
      }),
    onError: deps.onError,
  });

  const typedTextRefusalOf = (error: unknown): ApiError | undefined => {
    if (error instanceof ApiError) return error;
    if (error instanceof JournalThreadError) return contributionUnavailable(error.message);
    if (error instanceof Error && isStoreFullError(error)) return runtimeStoreUnwritable(error);
    if (error instanceof GatewayRequestError && error.status >= 400 && error.status < 600) return gatewayAnswer({ status: error.status, type: error.type, code: error.code, message: error.message });
    return undefined;
  };

  const refuseWake = (input: WakeInput, refusal: ApiError): WakeAdmission => {
    store.hookHost.finish(input.rowId, deps.generation, { kind: 'exited', code: HOOK_BLOCKING_EXIT_CODE });
    return { kind: 'refused', message: refusal.message };
  };

  const acceptWake = async (input: WakeInput): Promise<WakeAdmission> => {
    if (deps.isDraining()) return refuseWake(input, drainingError());
    let terms: RunTerms;
    try {
      terms = await admittedTermsOf(requireSession(input.sessionId), {}, deps.closeSignal);
    } catch (error) {
      const refusal = typedTextRefusalOf(error);
      if (refusal === undefined) throw error;
      return refuseWake(input, refusal);
    }
    if (deps.isDraining()) return refuseWake(input, drainingError());
    const woke = await store.hookHost.wake(input.rowId, deps.generation, { text: input.text, run: { timeoutMs: terms.timeoutMs, limits: terms.limits, pins: {} } });
    switch (woke.kind) {
      case 'accepted':
        return { kind: 'accepted' };
      case 'refused':
        return { kind: 'refused', message: inboxFullMessage() };
      case 'condition_ended':
        return { kind: 'condition_ended' };
    }
  };

  route('/v1/health', { GET: health });
  route('/v1/sessions', { GET: listSessions, POST: createSession }, { person: ['POST'] });
  registerSessionMessagingRoutes(route, { service: sessionMessaging, maxBodyBytes: deps.maxBodyBytes });
  route('/v1/sessions/summaries', { GET: listSessionSummaries });
  route('/v1/sessions/:id', { GET: getSession, PATCH: patchSession }, { person: ['PATCH'] });
  route('/v1/sessions/:id/runs', { GET: listRuns, POST: createRun });
  route('/v1/sessions/:id/compact', { POST: compactSession });
  route('/v1/sessions/:id/skills', { GET: listSkills });
  route('/v1/skills/inspect', { GET: inspectSkills });
  route('/v1/sessions/:id/agents', { GET: listAgents });
  route('/v1/sessions/:id/warnings/start', { POST: startWarnings }, { person: ['POST'] });
  route('/v1/sessions/:id/warnings/shown', { POST: markWarningsShown }, { person: ['POST'] });
  route('/v1/sessions/:id/jobs', { GET: listJobs });
  route('/v1/sessions/:id/events', { GET: sessionEvents });
  route('/v1/sessions/:id/inbox', { GET: listInbox, POST: addInbox });
  route('/v1/inbox/:id/withdraw', { POST: withdrawInbox });
  route('/v1/runs/:id/successor', { GET: runSuccessor });
  route('/v1/runs/:id', { GET: getRun });
  route('/v1/runs/:id/answered-by', { GET: runAnsweredBy });
  route('/v1/runs/:id/children', { GET: listChildRuns });
  route('/v1/runs/:id/cancel', { POST: cancelRun });
  route('/v1/runs/:id/trace', { GET: runTrace });
  registerToolResultRoutes(route, { store });
  route('/v1/cost', { GET: cost });
  route(AGENT_ACCOUNTS_PATH, {
    GET: async (context) => {
      const checking = agentCheckingOf(context.req.queries(AGENT_CHECK_PARAM) ?? []);
      if (checking === undefined) throw invalidRequest(`${AGENT_CHECK_PARAM} names one subscription provider or ${AGENT_CHECK_ALL}`, AGENT_CHECK_PARAM);
      return json(await deps.agentAccounts(checking, context.req.raw.signal));
    },
  });
  route('/v1/runs/:id/approvals', { GET: listRunApprovals });
  route('/v1/runs/:id/events', { GET: runEvents });
  route('/v1/approvals/:id', { GET: getApproval, POST: resolveApproval }, { person: ['POST'] });
  registerReportRoutes(route, {
    store,
    sandboxKind: (signal) => deps.health.sandbox(signal),
    permissionRules: deps.permissionRules,
    policyVerification: deps.policyVerification,
    now: () => deps.clock.now(),
    maxBodyBytes: deps.maxBodyBytes,
    reportCost: deps.reportCost,
    runTraceContent: deps.runTraceContent,
    recomputeFacts: deps.recomputeFacts,
  });
  const inspectorState = deps.inspectorState ?? createSessionInspectorState(deps.clock);
  registerTrustRoutes(route, { store, maxBodyBytes: deps.maxBodyBytes, home: deps.home, planProfiles: deps.planProfiles });
  registerMemoryRoutes(route, {
    store,
    views: createRecordViews({ store, evidenceRun: deps.evidenceRun }),
    evidenceRun: deps.evidenceRun,
    skillFiles: deps.skillFiles,
    platform: deps.platform,
    maxBodyBytes: deps.maxBodyBytes,
    closeSignal: deps.closeSignal,
    home: deps.home,
    inspectorState,
  });
  registerInspectorRoutes(route, {
    store,
    clock: deps.clock,
    redactor: deps.redactor ?? createRedactor({ credentials: [] }),
    modelCapabilities: deps.modelCapabilities,
    runCostBreakdown: deps.runCostBreakdown,
    evidenceRun: deps.evidenceRun,
    sandboxKind: (signal) => deps.health.sandbox(signal),
    maxBodyBytes: deps.maxBodyBytes,
    closeSignal: deps.closeSignal,
    inspectorState,
  });
  registerGuidelineRoutes(route, { store, maxBodyBytes: deps.maxBodyBytes });
  registerRuleRoutes(route, {
    store,
    clock: deps.clock,
    modelListing: deps.modelListing,
    modelCapabilities: deps.modelCapabilities,
    maxBodyBytes: deps.maxBodyBytes,
    refuseWhileRetiring,
    policyVerification: deps.policyVerification,
  });
  registerMarkerRoutes(route, { markerDirectories: deps.ignorableMarkerDirectories, owners: deps.markerOwners, files: deps.files });
  registerUserShellRoutes(route, { store, userInput: deps.userInput, userCommands: deps.userCommands, maxBodyBytes: deps.maxBodyBytes, closeSignal: deps.closeSignal });
  registerTerminalRoutes(route, { store, terminal: deps.terminal, platform: deps.platform, maxBodyBytes: deps.maxBodyBytes, closeSignal: deps.closeSignal, refuseWhileRetiring });
  registerComputerUseRoutes(route, { store, ...(deps.computerUse === undefined ? {} : { computerUse: deps.computerUse }), platform: deps.platform, maxBodyBytes: deps.maxBodyBytes, closeSignal: deps.closeSignal, refuseWhileRetiring });
  registerSuggestionRoutes(route, {
    store,
    gateway: deps.gateway,
    notifier,
    modelReasoningNotices: deps.modelReasoningNotices,
    suggestions: deps.suggestions,
    clock: deps.clock,
    timers: deps.timers,
    defaults: deps.defaults,
    maxBodyBytes: deps.maxBodyBytes,
    closeSignal: deps.closeSignal,
  });
  registerInputRoutes(route, { store, mcp: deps.mcp, ...(deps.lsp === undefined ? {} : { lsp: deps.lsp }), maxBodyBytes: deps.maxBodyBytes, closeSignal: deps.closeSignal, refuseWhileRetiring });
  if (deps.workflow !== undefined) {
    registerWorkflowRoutes(route, {
      workflow: deps.workflow,
      maxBodyBytes: deps.maxBodyBytes,
      closeSignal: deps.closeSignal,
      refuseWhileRetiring,
    });
  }
  if (deps.bots !== undefined) {
    registerBotRoutes(route, {
      bots: deps.bots,
      maxBodyBytes: deps.maxBodyBytes,
      closeSignal: deps.closeSignal,
      refuseWhileRetiring,
      timers: deps.timers,
      keepAliveMs: deps.keepAliveMs,
    });
  }
  if (deps.factory !== undefined) {
    registerFactoryRoutes(route, {
      factory: deps.factory,
      maxBodyBytes: deps.maxBodyBytes,
      closeSignal: deps.closeSignal,
      refuseWhileRetiring,
      timers: deps.timers,
      keepAliveMs: deps.keepAliveMs,
    });
  }

  app.notFound(() => errorResponse(notFound('no such route')));
  app.onError((error, context) => {
    if (isAbortOf(error, context.req.raw.signal)) return new Response(null, { status: CLIENT_CLOSED_REQUEST_STATUS });
    if (error instanceof ApiError) return errorResponse(error);
    if (error instanceof JournalThreadError) return errorResponse(contributionUnavailable(error.message));
    if (isStoreFullError(error)) return errorResponse(runtimeStoreUnwritable(error));
    if (error instanceof GatewayRequestError && error.status >= 400 && error.status < 600) return errorResponse(gatewayAnswer({ status: error.status, type: error.type, code: error.code, message: error.message }));
    deps.onError(error);
    return internalErrorResponse();
  });

  return { app, acceptWake };
};

