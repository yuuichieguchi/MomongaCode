import type { PlanProfiles } from '@momonga/config';
import http from 'node:http';
import path from 'node:path';
import { getRequestListener } from '@hono/node-server';
import { SWEEP_INTERVAL_MS, encodeSse, hostPaths, listenUnix, startDeadlineSignal, systemRandom, personCapabilityOf } from '@momonga/foundation';
import { createMarkerOwners } from '@momonga/tools';
import type { MarkerOwners } from '@momonga/tools';
import type { MandateRunVerification, PolicyVerification } from '../process/folder-verification.ts';
import type { GatewayStanding } from '../process/supervised-gateway.ts';
import type { Clock, FileSystem, Redactor, RolePort, KernelLockMechanism } from '@momonga/foundation';
import { DAEMON_CURRENT_EVENT, DAEMON_STOPPING_EVENT, PERSON_CAPABILITY_HEADER } from '@momonga/protocol';
import type { Capabilities, ModelCapabilities, CostBreakdownView, HooksSettings, DaemonCurrentFrame, GatewayCostReportView, RetentionStatusView, RunTraceView } from '@momonga/protocol';
import { isFatalStoreError } from '@momonga/store';
import type { RuntimeStore, Session } from '@momonga/store';
import type { AutoFitKey, PermissionRule } from '@momonga/config';
import { asError } from '../process/as-error.ts';
import type { SandboxKind } from '../process/sandbox-kind.ts';
import type { EvidenceRun } from '../memory/evidence.ts';
import type { SkillFileSystem } from '../memory/skill-promotion.ts';
import type { AgentCatalogPort, AgentProgramPort, SkillsPort, TerminalPort, UserInputPort } from '../ports.ts';
import { createRunRoutes } from './app.ts';
import { moved } from './errors.ts';
import { startClientSweeper } from './client-sweeper.ts';
import { startHookHost } from './hook-host.ts';
import type { HookHost, HookHostOptions, HostRecord, WakeAdmission, WakeInput } from './hook-host.ts';
import type { IssuePort } from './issues.ts';
import { createSessionSlots } from './session-slots.ts';
import type { SessionSlots } from './session-slots.ts';
import type { SuggestionGateway } from './suggestion-routes.ts';
import type { ModelListing, RunAppDeps, RunLimitDefaults, SessionCreateSettings } from './app.ts';
import type { DelegationPort } from './delegation.ts';
import type { LspAdminPort, McpAdminPort } from './input-routes.ts';
import type { ComputerUseAdminPort } from '../process/computer-use-manager.ts';
import type { RunNotifier } from './notifier.ts';
import { startDataVersionPoll } from './data-version-poll.ts';
import { SEARCH_INDEX_BATCH_RUNS, startSearchSweeper } from './search-sweeper.ts';
import { releaseStoppedRunsAtStartup, startApprovalSweeper } from './sweeper.ts';
import { startTerminalSweeper } from './terminal-sweeper.ts';
import { systemTimers } from './timers.ts';
import type { ServiceTimers } from './timers.ts';
import type { ReportRouteDeps } from './report-routes.ts';
import type { SessionInspectorState } from './session-inspector-state.ts';
import type { SessionMessagingService } from './session-messaging.ts';
import { createWorkflowService } from './workflow-service.ts';
import type { WorkflowService } from './workflow-service.ts';
import { createBotService } from './bot-service.ts';
import type { BotService } from './bot-service.ts';
import { createFactoryRuleHandlers } from './factory-rules.ts';
import { createFactoryService } from './factory-service.ts';
import type { FactoryService } from './factory-service.ts';
import { reportOutsideLifetimeEnd } from './lifetime-report.ts';

export { SWEEP_INTERVAL_MS };

export type HookCommandPorts = Pick<HookHostOptions, 'toolEnvironmentOf' | 'shellFolderOf' | 'runCommand' | 'notLiveGenerations' | 'reapGeneration'>;

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const TWO_MIB = 2 * 1024 * 1024;

export type RunServiceOptions = {
  planProfiles: PlanProfiles;
  startSignal?: AbortSignal;
  markerOwners?: MarkerOwners;
  store: RuntimeStore;
  clock: Clock;
  redactor: Redactor;
  home: string;
  lock: KernelLockMechanism;
  version: string;
  socketPath: string;
  pid: number;
  startedAt: string;
  sandboxKind: (signal: AbortSignal) => Promise<SandboxKind>;
  retention: () => RetentionStatusView;
  protectedRootAreas: readonly string[];
  notifier: RunNotifier;
  modelListing: (signal: AbortSignal) => Promise<ModelListing>;
  delegation?: DelegationPort;
  modelCapabilities: (model: string, signal: AbortSignal) => Promise<ModelCapabilities>;
  agentProgram?: AgentProgramPort;
  sessionCreateSettings: (cwd: string, signal: AbortSignal) => Promise<SessionCreateSettings>;
  sessionReadSettings: (cwd: string, signal: AbortSignal) => Promise<SessionCreateSettings>;
  autoModeKey: (model: string, signal: AbortSignal) => Promise<AutoFitKey | undefined>;
  skills: SkillsPort;
  securitySettings?: RunAppDeps['securitySettings'];
  agents: AgentCatalogPort;
  permissionRules: (session: Session, signal: AbortSignal) => Promise<readonly PermissionRule[]>;
  inspectorState?: SessionInspectorState;
  policyVerification: PolicyVerification;
  mandateVerification: MandateRunVerification;
  gatewayStanding: (signal: AbortSignal) => Promise<GatewayStanding>;
  sessionMessaging?: SessionMessagingService;
  workflow?: WorkflowService;
  bots?: BotService;
  factory?: FactoryService;
  userInput: UserInputPort;
  terminal: TerminalPort;
  gateway: SuggestionGateway;
  evidenceRun: (project: string) => EvidenceRun;
  issues: IssuePort;
  skillFiles: SkillFileSystem;
  platform: NodeJS.Platform;
  defaults: { runTimeoutMs?: number; limits: RunLimitDefaults };
  timers?: ServiceTimers;
  keepAliveMs?: number;
  sweepIntervalMs?: number;
  dataVersionPollMs?: number;
  maxBodyBytes?: number;
  cancelUpstream?: (runId: string, signal: AbortSignal) => Promise<void>;
  releaseStopped(runId: string, signal: AbortSignal): Promise<void>;
  runTrace: (runId: string, signal: AbortSignal) => Promise<RunTraceView | undefined>;
  runCost: (runs: readonly { runId: string; sessionId: string }[], signal: AbortSignal, includeRunless: boolean) => Promise<{ report: GatewayCostReportView; text: string }>;
  runCostBreakdown: (runs: readonly { runId: string; sessionId: string }[], signal: AbortSignal, includeRunless: boolean) => Promise<{ breakdown: CostBreakdownView; text: string }>;
  reportCost: ReportRouteDeps['reportCost'];
  runTraceContent: ReportRouteDeps['runTraceContent'];
  recomputeFacts: ReportRouteDeps['recomputeFacts'];
  agentAccounts: RunAppDeps['agentAccounts'];
  mcp: McpAdminPort;
  lsp?: LspAdminPort;
  computerUse?: ComputerUseAdminPort;
  computerUseControl?: { stopRun(runId: string): Promise<void> };
  fileFacts: RunAppDeps['fileFacts'];
  modelReasoningNotices: RunAppDeps['modelReasoningNotices'];
  role: RolePort;
  work: { runs(): readonly string[]; jobs(): readonly { id: string; command: string }[] };
  ignorableMarkerDirectories: (signal: AbortSignal) => Promise<readonly string[]>;
  files: FileSystem;
  onRequestEnd?: () => void;
  onError?: (error: unknown) => void;
  onFatal?: (error: Error) => void;
  lifetime: AbortSignal;
  hooks: (session: Session) => Promise<HooksSettings>;
  clientReadyBoundMs: number;
  generationIsLive: (generation: number) => Promise<boolean>;
  hookCommands: HookCommandPorts;
};

export type RunService = {
  socketPath: string;
  askAsPerson(method: string, path: string, body: unknown, signal: AbortSignal): Promise<{ status: number; body: unknown }>;
  beginDraining(): void;
  applyRole(): void;
  openRequests(): number;
  userCommands: SessionSlots;
  suggestions: SessionSlots;
  beginRetiring(): void;
  retire(current: DaemonCurrentFrame | undefined): Promise<void>;
  close(): Promise<void>;
  acceptWake(input: WakeInput): Promise<WakeAdmission>;
};

const IN_PROCESS_ORIGIN = 'http://runtime.invalid';

const STREAM_REQUEST = /^\/v1\/(?:runs|sessions)\/[^/?]+\/events(?:\?|$)/;

const CLIENT_STREAM_REQUEST = /^\/v1\/clients(?:\?|$)/;

const isStreamRequest = (request: http.IncomingMessage): boolean =>
  ((request.method === 'GET' || request.method === 'HEAD') && STREAM_REQUEST.test(request.url ?? '')) || (request.method === 'POST' && CLIENT_STREAM_REQUEST.test(request.url ?? ''));

const frameOf = (current: DaemonCurrentFrame): Uint8Array =>
  new TextEncoder().encode(encodeSse({ event: DAEMON_CURRENT_EVENT, data: JSON.stringify({ generation: current.generation, version: current.version }) }));

const STOPPING_FRAME = new TextEncoder().encode(encodeSse({ event: DAEMON_STOPPING_EVENT, data: '{}' }));

const reportToStderr = (error: unknown): void => {
  console.error(error);
};

const assertInsideMomongaHome = async (home: string, socketPath: string, signal: AbortSignal): Promise<void> => {
  const paths = hostPaths(signal);
  const canonicalHome = await paths.canonicalPath(home);
  const socketDirectory = await paths.canonicalPath(path.dirname(socketPath));
  const allowed = path.join(canonicalHome, '.momonga');
  if (!(await paths.comparableContains(allowed, socketDirectory))) {
    throw new Error(`the run socket must live under ${allowed}, but ${socketPath} resolves to ${socketDirectory}`);
  }
};

const closeServer = (server: http.Server): Promise<void> =>
  new Promise((resolve, reject) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });

export const createRunService = async (options: RunServiceOptions): Promise<RunService> => {
  if (!path.isAbsolute(options.home)) throw new TypeError(`home must be an absolute path, received ${JSON.stringify(options.home)}`);
  const startSignal = startDeadlineSignal(options.startSignal);
  await assertInsideMomongaHome(options.home, options.socketPath, startSignal);

  const { generation } = options.store;
  if (generation === undefined) throw new TypeError('the run service needs a store opened with its generation');
  const timers = options.timers ?? systemTimers;
  const onError = options.onError ?? reportToStderr;
  const { onFatal } = options;
  const report = reportOutsideLifetimeEnd(options.lifetime, (error) => {
    if (onFatal !== undefined && isFatalStoreError(error)) onFatal(asError(error));
    else onError(error);
  });
  const closeController = new AbortController();
  const userCommands = createSessionSlots();
  const suggestions = createSessionSlots();
  const retireController = new AbortController();
  let retireFrame: Uint8Array | undefined;
  let draining = false;
  const drainController = new AbortController();
  const startDraining = (): void => {
    draining = true;
    drainController.abort();
  };
  const runTimeoutMs = options.defaults.runTimeoutMs ?? SIX_HOURS_MS;
  const personCapability = await personCapabilityOf({ files: options.files, random: systemRandom, lock: options.lock }, options.home);
  const workflowService =
    options.workflow ??
    createWorkflowService({
      store: options.store,
      clock: options.clock,
      timers,
      files: options.files,
      random: systemRandom,
      lock: options.lock,
      notifier: options.notifier,
      defaults: { runTimeoutMs, limits: options.defaults.limits },
      gateway: options.gateway,
      modelListing: options.modelListing,
      modelReasoningNotices: options.modelReasoningNotices,
    });
  const botService =
    options.bots ??
    createBotService({
      files: options.files,
      home: options.home,
      clock: options.clock,
      timers,
      lock: options.lock,
      protectedRootAreas: options.protectedRootAreas,
      random: systemRandom,
      worktree: workflowService,
      onError: report,
    });
  const factoryRuleHandlers = createFactoryRuleHandlers(options.store.governing);
  const factoryService =
    options.factory ??
    createFactoryService({
      files: options.files,
      home: options.home,
      clock: options.clock,
      timers,
      lock: options.lock,
      bots: botService,
      protectedRootAreas: options.protectedRootAreas,
      random: systemRandom,
      workflow: workflowService,
      checkRuleDraft: factoryRuleHandlers.checkRuleDraft,
      applyRule: factoryRuleHandlers.applyRule,
      onError: report,
    });
  const routes = createRunRoutes({
    store: options.store,
    clock: options.clock,
    home: options.home,
    planProfiles: options.planProfiles,
    personCapability,
    version: options.version,
    modelListing: options.modelListing,
    ...(options.delegation === undefined ? {} : { delegation: options.delegation }),
    modelCapabilities: options.modelCapabilities,
    ...(options.agentProgram === undefined ? {} : { agentProgram: options.agentProgram }),
    sessionCreateSettings: options.sessionCreateSettings,
    sessionReadSettings: options.sessionReadSettings,
    autoModeKey: options.autoModeKey,
    skills: options.skills,
    ...(options.securitySettings === undefined ? {} : { securitySettings: options.securitySettings }),
    agents: options.agents,
    permissionRules: options.permissionRules,
    policyVerification: options.policyVerification,
    mandateVerification: options.mandateVerification,
    gatewayStanding: options.gatewayStanding,
    userInput: options.userInput,
    terminal: options.terminal,
    evidenceRun: options.evidenceRun,
    issues: options.issues,
    skillFiles: options.skillFiles,
    platform: options.platform,
    isDraining: () => draining,
    beginDraining: startDraining,
    role: () => options.role.current(),
    work: options.work,
    health: { pid: options.pid, startedAt: options.startedAt, sandbox: options.sandboxKind, retention: options.retention },
    protectedRootAreas: options.protectedRootAreas,
    defaults: { runTimeoutMs, limits: options.defaults.limits },
    notifier: options.notifier,
    timers,
    keepAliveMs: options.keepAliveMs ?? 15_000,
    maxBodyBytes: options.maxBodyBytes ?? TWO_MIB,
    closeSignal: closeController.signal,
    userCommands,
    suggestions,
    gateway: options.gateway,
    retireSignal: retireController.signal,
    retireFrame: () => retireFrame,
    stopping: { signal: drainController.signal, frame: STOPPING_FRAME },
    runTrace: options.runTrace,
    runCost: options.runCost,
    runCostBreakdown: options.runCostBreakdown,
    reportCost: options.reportCost,
    runTraceContent: options.runTraceContent,
    recomputeFacts: options.recomputeFacts,
    agentAccounts: options.agentAccounts,
    mcp: options.mcp,
    ...(options.lsp === undefined ? {} : { lsp: options.lsp }),
    ...(options.computerUse === undefined ? {} : { computerUse: options.computerUse }),
    ...(options.computerUseControl === undefined ? {} : { computerUseControl: options.computerUseControl }),
    fileFacts: options.fileFacts,
    modelReasoningNotices: options.modelReasoningNotices,
    markerOwners: options.markerOwners ?? createMarkerOwners(),
    ignorableMarkerDirectories: options.ignorableMarkerDirectories,
    files: options.files,
    onError: report,
    redactor: options.redactor,
    ...(options.inspectorState === undefined ? {} : { inspectorState: options.inspectorState }),
    ...(options.sessionMessaging === undefined ? {} : { sessionMessaging: options.sessionMessaging }),
    workflow: workflowService,
    bots: botService,
    factory: factoryService,
    hooks: options.hooks,
    shellFolderOf: options.hookCommands.shellFolderOf,
    generation,
  });
  const { app } = routes;
  const listener = getRequestListener((request, env) => app.fetch(request, env));
  let openRequests = 0;
  let retired = false;
  const answerWhileRetired = (request: http.IncomingMessage, response: http.ServerResponse): void => {
    const target = request.url ?? '';
    const asksHealth = (request.method === 'GET' || request.method === 'HEAD') && (target === '/v1/health' || target.startsWith('/v1/health?'));
    if (asksHealth) {
      const body = JSON.stringify({
        status: 'ok',
        version: options.version,
        apiVersion: 1,
        pid: options.pid,
        startedAt: options.startedAt,
        state: 'retiring',
        role: 'retiring',
        steps: 0,
        jobs: 0,
        interrupts: [],
        retention: options.retention(),
      });
      response.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
      response.end(request.method === 'HEAD' ? undefined : body);
      return;
    }
    const refusal = moved();
    response.writeHead(refusal.status, { 'content-type': 'application/json', connection: 'close', ...refusal.headers });
    response.end(JSON.stringify({ error: { type: refusal.type, code: refusal.code, message: refusal.message } }));
  };
  const openStreams = new Set<http.ServerResponse>();
  let streamsEnded: (() => void) | undefined;
  const server = http.createServer((request, response) => {
    if (retired) {
      answerWhileRetired(request, response);
      return;
    }
    if (options.role.current() === 'retiring') response.setHeader('connection', 'close');
    if (isStreamRequest(request)) {
      openStreams.add(response);
      response.once('close', () => {
        openStreams.delete(response);
        if (openStreams.size === 0) streamsEnded?.();
      });
    } else {
      openRequests += 1;
      const bound = timers.setTimeout(() => request.destroy(new Error(`the request outlasted the run deadline of ${runTimeoutMs} ms`)), runTimeoutMs);
      response.once('close', () => {
        timers.clearTimeout(bound);
        openRequests -= 1;
        options.onRequestEnd?.();
      });
    }
    void listener(request, response);
  });
  await listenUnix(server, options.socketPath, { mechanism: options.lock }, startSignal);

  type Sweepers = { approval: { close(): Promise<void> }; terminal: { close(): Promise<void> }; search: { close(): Promise<void> }; clients: { close(): Promise<void> } };

  const hooksOf = (sessionId: string): Promise<HooksSettings> => {
    const session = options.store.getSession(sessionId);
    if (session === undefined) throw new Error(`session ${sessionId} does not exist, so its hook settings cannot be read`);
    return options.hooks(session);
  };

  const recordHostResult = (entry: HostRecord): void => {
    options.store.hookHost.record(entry.target, entry.type === 'hook' ? { type: 'hook', execution: entry.execution } : { type: 'warning', message: entry.message });
  };

  let hookHost: HookHost | undefined;
  let hostCommits: (() => void) | undefined;

  const sweepClientsAndHooks = async (): Promise<void> => {
    for (const holder of options.store.clients.holders()) {
      if (!(await options.generationIsLive(holder))) options.store.clients.holderGone(holder);
    }
    await hookHost?.tick();
  };
  let sweepers: Sweepers | undefined;
  let sweepersClosing: Promise<void> = Promise.resolve();
  let poll: { close(): void } | undefined;
  let startupRelease: Promise<void> = Promise.resolve();
  let startupReleased = false;

  const closeSweepers = (): Promise<void> => {
    const running = sweepers;
    sweepers = undefined;
    if (running === undefined) return sweepersClosing;
    sweepersClosing = sweepersClosing.then(async () => {
      await running.clients.close();
      await running.search.close();
      await running.terminal.close();
      await running.approval.close();
    });
    return sweepersClosing;
  };

  const startSweepers = (): Sweepers => ({
    approval: startApprovalSweeper({
      store: options.store,
      clock: options.clock,
      timers,
      intervalMs: options.sweepIntervalMs ?? SWEEP_INTERVAL_MS,
      releaseStopped: options.releaseStopped,
      onError: report,
    }),
    terminal: startTerminalSweeper({
      store: options.store,
      timers,
      intervalMs: options.sweepIntervalMs ?? SWEEP_INTERVAL_MS,
      ...(options.cancelUpstream === undefined ? {} : { cancelUpstream: options.cancelUpstream }),
      releaseStopped: options.releaseStopped,
      onError: report,
    }),
    search: startSearchSweeper({
      store: options.store,
      timers,
      intervalMs: options.sweepIntervalMs ?? SWEEP_INTERVAL_MS,
      batchSize: SEARCH_INDEX_BATCH_RUNS,
      redactor: options.redactor,
      onError: report,
    }),
    clients: startClientSweeper({
      store: options.store,
      timers,
      intervalMs: options.sweepIntervalMs ?? SWEEP_INTERVAL_MS,
      clientReadyBoundMs: options.clientReadyBoundMs,
      hooksOf,
      shellFolderOf: options.hookCommands.shellFolderOf,
      hookWork: sweepClientsAndHooks,
      onError: report,
    }),
  });

  let stopping = false;
  let botsActive = false;
  let factoryActive = false;

  const applyRole = (): void => {
    if (stopping || closeController.signal.aborted) return;
    if (options.role.current() !== 'serving') {
      void closeSweepers().catch(report);
      void hookHost?.retire().catch(report);
      if (botsActive) {
        botsActive = false;
        void botService.stop().catch(report);
      }
      if (factoryActive) {
        factoryActive = false;
        void factoryService.stop().catch(report);
      }
      return;
    }
    if (!botsActive) {
      botsActive = true;
      void botService.start().catch(report);
    }
    if (!factoryActive) {
      factoryActive = true;
      void factoryService.start().catch(report);
    }
    hookHost ??= startHookHost({ ...options.hookCommands, store: options.store, generation, hooksOf, acceptWake: routes.acceptWake, record: recordHostResult, onError: report });
    hostCommits ??= options.notifier.subscribe(() => void hookHost?.tick());
    sweepers ??= startSweepers();
    if (startupReleased) return;
    startupReleased = true;
    startupRelease = releaseStoppedRunsAtStartup({
      store: options.store,
      releaseStopped: options.releaseStopped,
      signal: closeController.signal,
      onError: report,
    });
  };

  const stop = async (): Promise<void> => {
    stopping = true;
    factoryActive = false;
    botsActive = false;
    await factoryService.stop().catch(report);
    await botService.stop().catch(report);
    await closeSweepers();
    hostCommits?.();
    await hookHost?.stop();
    closeController.abort();
    await startupRelease;
    poll?.close();
    const closed = closeServer(server);
    server.closeAllConnections();
    await closed;
  };

  try {
    server.on('error', (error) => {
      if (onFatal !== undefined) onFatal(asError(error));
      else onError(error);
    });
    applyRole();
    poll = startDataVersionPoll({
      store: options.store,
      notifier: options.notifier,
      timers,
      intervalMs: options.dataVersionPollMs ?? 1000,
      onError: report,
    });
  const factoryRuleHandlers = createFactoryRuleHandlers(options.store.governing);
  const factoryService =
    options.factory ??
    createFactoryService({
      files: options.files,
      home: options.home,
      clock: options.clock,
      timers,
      lock: options.lock,
      bots: botService,
      protectedRootAreas: options.protectedRootAreas,
      random: systemRandom,
      workflow: workflowService,
      checkRuleDraft: factoryRuleHandlers.checkRuleDraft,
      applyRule: factoryRuleHandlers.applyRule,
      onError: report,
    });
  } catch (error) {
    await stop();
    throw error;
  }

  let closing: Promise<void> | undefined;

  return {
    socketPath: options.socketPath,
    askAsPerson: async (method, requestPath, body, signal) => {
      const response = await app.fetch(
        new Request(new URL(requestPath, IN_PROCESS_ORIGIN), { method, headers: { 'content-type': 'application/json', [PERSON_CAPABILITY_HEADER]: personCapability }, body: JSON.stringify(body), signal }),
      );
      return { status: response.status, body: await response.json() };
    },
    beginDraining: startDraining,
    applyRole,
    openRequests: () => openRequests,
    userCommands,
    suggestions,
    beginRetiring: () => {
      retired = true;
      server.closeIdleConnections();
    },
    retire: (current) => {
      closing ??= (async () => {
        retireFrame = current === undefined ? undefined : frameOf(current);
        const ended = new Promise<void>((resolve) => {
          streamsEnded = resolve;
        });
        retireController.abort();
        if (openStreams.size > 0) await ended;
        await stop();
      })();
      return closing;
    },
    close: () => {
      closing ??= stop();
      return closing;
    },
    acceptWake: routes.acceptWake,
  };
};
