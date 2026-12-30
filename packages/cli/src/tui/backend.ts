import type { PlanProfiles } from '@momonga/config';
import path from 'node:path';
import type { MomongaPaths } from '@momonga/foundation';
import { createOutboundDispatcher, findOutboundError, findProgramOnPath, hostPaths, outboundFetch, resolveLayoutLocks, routeOf } from '@momonga/foundation';
import { withOutboundNetwork } from '../network.ts';
import type { NetworkCheck, NetworkView } from './commands/network.ts';
import type { FileCandidates } from '@momonga/foundation';
import type { GitHeadPorts } from './git-head.ts';
import { isOpaqueEvent } from '@momonga/protocol';
import type { AdvisorConsultRequest, AdvisorConsultResponse, AppProofRequest, AppProofResponse, CodeGraphRequest, CodeGraphResponse, OracleCheckRequest, OracleCheckResponse, OracleEvolveRequest, OracleEvolveResponse, OracleListResponse, OracleMutateRequest, OracleMutateResponse, OutputStyle, ReasoningEffort, SessionForkRequest, SessionForkResponse, SessionScreen, SessionUndoRequest, SessionUndoResponse, TrustItemsView, WorkspaceChangesResponse, WorktreeActionRequest, WorktreeActionResponse } from '@momonga/protocol';
import type { ActiveSessionView, AddRuleRequest, ComputerUseActionResponse, ComputerUseDoctorView, ComputerUseStatusView, ComputerUseVerifyResponse, ComputerUseViewerCommand, ElicitationAnswerRecord, GatewayHealth, GoverningFactView, ImageAttachment, InboxDelivery, InspectorContextExcludeRequest, InspectorMemoryControlRequest, InspectorMemoryRetrievalTrace, InspectorSnapshot, Mandate, MemoryJudgementView, MemoryView, MomongaModelEntry, MomongaModelList, PeerMessageDecision, PeerMessageState, PeerMessageView, PermissionMode, RuleAddResponse, SendSessionMessageResult, SessionInboundPolicy, SkillsResponse, UserShellRecord, McpServerView, ToolResultPage, AgentsResponse } from '@momonga/protocol';
import { createFromTemplate } from './file-templates.ts';
import type { CreatedFile, TemplateKind } from './file-templates.ts';
import type { EditSettingsResult } from '@momonga/config';
import { createAccountListReader } from '../plan/account-list.ts';
import type { PlanClient } from '../plan/account-list.ts';
import { approveProjectItems, editProjectMandate, writeProjectMcpServer, recordProjectCheck, editSettings, loadSettings, loadUserSettings, projectMandateState, readSettingsSnapshot, settingsWriterPorts } from '@momonga/config';
import type { AcceptedCheck, ApprovedItem, CheckProposal, ProjectMandateState, SettingsLayer, SettingsOperation, SettingsSnapshot, TrustOracle } from '@momonga/config';
import { createLocalGuardPort } from '../commands/local-guard-port.ts';
import { modelDescriber, networkServiceModels, programModelOf, serversDetector } from '../commands/models.ts';
import type { ModelsHost } from '../commands/models.ts';
import { storeSecretValue } from '../commands/secret.ts';
import { createGatewayClient } from '../client/gateway-client.ts';
import type { GatewayClient } from '../client/gateway-client.ts';
import { withIdentityReadFetch } from '../network.ts';
import { loopbackSignInListener } from '../plan/sign-in.ts';
import type { SandboxKind, SignInListener, SignInWaitTimers, StartSignInListener } from '../plan/sign-in.ts';
import { dismissNotice, readDismissedNotices } from './dismissed-notices.ts';
import { ownRunsOf } from './session-list.ts';
import type { SessionActivity, SessionSummary } from './session-list.ts';
import type { DismissedNotices } from './dismissed-notices.ts';
import type { MemoryFilter, RunEventFrame, RuntimeClient, UserShellEnd, UserShellIo } from '../client/runtime-client.ts';
import type { RunView, SessionView, TrustView } from '../client/views.ts';
import type { HistoryStore } from '../history-store.ts';
import { daemonReadyBoundMs, ensureSessionDaemon, restoreDaemon } from '../daemon/ensure-daemon.ts';
import type { NewerListener } from '../daemon/ensure-daemon.ts';
import { ownClientRecord } from '../client/own-record.ts';
import type { ClientRecord } from '../client/client-record.ts';
import { newerListenerOf } from '../handover/stream.ts';
import { folderExistsOnDisk } from '../node-ports.ts';
import { embeddedMxcExecutorSource } from '../sandbox-executables/host.ts';
import { locateSession, newestFirst } from '../run/resolve-session.ts';
import type { LocatedSession } from '../run/resolve-session.ts';
import { sessionSocketResolver } from '../daemon/generations.ts';
import type { CliPorts } from '../ports.ts';
import { followRun, followSession } from '../run/follow.ts';
import type { ChildEnd } from '../run/follow.ts';
import type { BusyInbox } from './busy-input.ts';
import type { NoticeSource } from './notices.ts';
import { createClipboardPrograms } from './screen/clipboard-host.ts';
import type { ClipboardPrograms } from './screen/clipboard-host.ts';
import { cachedProgramSearch, copyThroughRoutes, readClipboardThroughRoutes } from './screen/clipboard.ts';
import type { ClipboardContent, CopyOutcome } from './screen/clipboard.ts';
import { readImageAttachment } from '../images.ts';
import { pendingProjectServerOf } from './project-items.ts';
import { connectSessionRuntime, continuedWithTerminalAsTyped, environmentSnapshot, reopenedAsTyped, runBoundsOf, storedAsTyped } from '../run/open-session.ts';
import type { RunBounds, SessionOptions } from '../run/open-session.ts';
import { fileLinkRootsOf, openFileLink, resolveFileLinks } from './screen/file-links.ts';
import type { FileLinkPlace, FileLinkPorts, FileLinks } from './screen/file-links.ts';
import type { AttachTake, AttachmentOwner, TerminalAttachment } from '@momonga/terminal';

export type SandboxUsability = { usable: true } | { usable: false; reason: string };

export type FollowHandlers = {
  onEvent(frame: RunEventFrame): void;
  onChildEvent(frame: RunEventFrame, agent: string): void;
  onChildStarted(agent: string, runId: string, backlog: number, model: string, effort: ReasoningEffort | undefined): void;
  onChildEnded(agent: string, runId: string, end: ChildEnd): void;
  onReconnecting(attempt: number): void;
  onDaemonStopping(): void;
};

export type { SessionActivity, SessionSummary };

export type FollowRunOptions = {
  coalesce?: 'deltas';
  knownTerminalRun?: RunView;
};

export type StartRunOptions = { skill?: string; images?: readonly ImageAttachment[]; attachMentions?: boolean; mandate?: Mandate; synthetic?: 'command_prompt' };

export type UserInputBackend = {
  fileCandidates(signal: AbortSignal): Promise<FileCandidates>;
  shell(command: string, include: boolean, io: UserShellIo): Promise<UserShellEnd>;
  stopShell(): Promise<void>;
  pendingShell(): Promise<readonly UserShellRecord[]>;
  readClipboard(signal: AbortSignal): Promise<ClipboardContent>;
};

export type { SandboxKind, SignInListener, StartSignInListener };

export type PlanBackend = PlanClient;

export type TerminalPaneLocation = { terminalId: string; socket: string; version: string };

export type TerminalPaneOpened = { location: TerminalPaneLocation; notices?: { rules: true; unprotected?: string } };

export type TerminalPaneAttachRequest = { cols: number; rows: number; take: AttachTake };

export type TerminalPanePort = {
  lookup(sessionId: string, signal: AbortSignal): Promise<TerminalPaneLocation | undefined>;
  open(sessionId: string, size: { cols: number; rows: number }, signal: AbortSignal): Promise<TerminalPaneOpened>;
  close(sessionId: string, signal: AbortSignal): Promise<boolean>;
  live(signal: AbortSignal): Promise<ReadonlySet<string>>;
  attach(location: TerminalPaneLocation, request: TerminalPaneAttachRequest, owner: AttachmentOwner, signal: AbortSignal): Promise<TerminalAttachment>;
};

export const createTerminalPanePort = (runtime: () => Pick<RuntimeClient, 'terminal' | 'openTerminal' | 'closeTerminal' | 'terminals'>, ports: Pick<CliPorts, 'personCapability' | 'terminalHost'>, home: string): TerminalPanePort => ({
  lookup: async (sessionId, signal) => {
    const found = await runtime().terminal(sessionId, signal);
    return found === null ? undefined : found;
  },
  open: async (sessionId, size, signal) => {
    const opened = await runtime().openTerminal(sessionId, size, signal);
    return { location: opened.terminal, ...(opened.notices === undefined ? {} : { notices: opened.notices }) };
  },
  close: (sessionId, signal) => runtime().closeTerminal(sessionId, signal),
  live: async (signal) => new Set((await runtime().terminals(signal)).map((terminal) => terminal.sessionId)),
  attach: async (location, request, owner, signal) => {
    const capability = await ports.personCapability(home);
    const client = await ports.terminalHost.connect({ socketPath: location.socket, capability }, signal);
    if (signal.aborted) {
      client.dispose();
      signal.throwIfAborted();
    }
    const attachment = client.attach({ terminalId: location.terminalId, ...request }, owner);
    signal.addEventListener('abort', () => client.dispose(), { once: true });
    return attachment;
  },
});

export type TuiBackend = {
  readonly planProfiles: PlanProfiles;
  readonly cwd: string;
  readonly gitHeadFiles: GitHeadPorts;
  attachClient(source: 'startup' | 'resume' | 'clear'): Promise<void>;
  detachClient(reason: 'prompt_input_exit' | 'resume'): Promise<void>;
  announceClientMove(): Promise<void>;
  adoptClient(clientId: string): Promise<void>;
  clientId(): string | undefined;
  boot(): Promise<TrustView>;
  decideTrust(decision: 'trusted' | 'untrusted'): Promise<void>;
  trust(): Promise<TrustView>;
  clearTrust(): Promise<void>;
  trustItems(server?: string): Promise<TrustItemsView>;
  approveProjectItems(approved: readonly ApprovedItem[]): Promise<void>;
  checkProposal(): Promise<CheckProposal>;
  answerCheck(answer: AcceptedCheck): Promise<void>;
  projectMandate(): Promise<ProjectMandateState>;
  writeProjectMandate(document: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<void>;
  writeProjectMcpServer(name: string, server: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<void>;
  openSession(model?: string, permissionMode?: PermissionMode, effort?: ReasoningEffort): Promise<SessionView>;
  resumeSession(id: string, screen?: SessionScreen): Promise<SessionView>;
  locateSession(id: string): Promise<LocatedSession>;
  continueSession(screen?: SessionScreen): Promise<SessionView>;
  sessions(): Promise<readonly SessionSummary[]>;
  session(): Promise<SessionView>;
  runs(): Promise<readonly RunView[]>;
  toolResult(runId: string, callId: string, offset: number): Promise<ToolResultPage>;
  setMode(mode: PermissionMode): Promise<SessionView>;
  models(): Promise<readonly MomongaModelEntry[]>;
  setModel(model: string, effort?: ReasoningEffort): Promise<SessionView>;
  setEffort(effort: string | null): Promise<SessionView>;
  setAgentMode(mode: string): Promise<SessionView>;
  setOutputStyle?(outputStyle: OutputStyle | null): Promise<SessionView>;
  activeSessions?(): Promise<ActiveSessionView[]>;
  sendSessionMessage?(to: string, text: string, delivery?: InboxDelivery): Promise<SendSessionMessageResult>;
  peerMessages?(state?: PeerMessageState): Promise<PeerMessageView[]>;
  resolvePeerMessage?(messageId: string, decision: PeerMessageDecision): Promise<PeerMessageView>;
  renameSession?(name: string | null): Promise<SessionView>;
  setSessionInbound?(inbound: SessionInboundPolicy | null): Promise<SessionView>;
  startRun(text: string, options?: StartRunOptions): Promise<RunView>;
  compact(instructions?: string): Promise<RunView>;
  follow(runId: string, handlers: FollowHandlers, signal?: AbortSignal, options?: FollowRunOptions): Promise<RunView>;
  cancel(runId: string): Promise<void>;
  suggest(runId: string, signal: AbortSignal): Promise<string | null>;
  readonly inbox: BusyInbox;
  readonly userInput: UserInputBackend;
  resolveApproval(approvalId: string, optionId: string): Promise<void>;
  resolveElicitation(inputId: string, responses: Readonly<Record<string, ElicitationAnswerRecord>>): Promise<void>;
  openUrl(url: URL, watch: AbortSignal, onFailure: (message: string) => void): void;
  openFile(url: URL, watch: AbortSignal, onFailure: (message: string) => void): void;
  fileLinks(candidates: readonly string[], signal: AbortSignal): Promise<FileLinks>;
  checkReadableFile?(filePath: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
  copyToClipboard(text: string): Promise<CopyOutcome>;
  terminal: TerminalPanePort;
  computerUse?: {
    status(signal: AbortSignal): Promise<ComputerUseStatusView>;
    doctor(signal: AbortSignal, options?: { prompt?: boolean }): Promise<ComputerUseDoctorView>;
    toggle(enabled: boolean, signal: AbortSignal): Promise<ComputerUseActionResponse>;
    viewer(action: ComputerUseViewerCommand, signal: AbortSignal): Promise<ComputerUseActionResponse>;
    takeover(sessionKey: string | undefined, signal: AbortSignal): Promise<ComputerUseActionResponse>;
    resume(sessionKey: string | undefined, signal: AbortSignal): Promise<ComputerUseActionResponse>;
    stop(signal: AbortSignal): Promise<ComputerUseActionResponse>;
    verify(specPath: string, signal: AbortSignal): Promise<ComputerUseVerifyResponse>;
  };
  skills(): Promise<SkillsResponse>;
  agents(): Promise<AgentsResponse>;
  network(signal: AbortSignal): Promise<NetworkView>;
  checkNetwork(url: URL, signal: AbortSignal): Promise<NetworkCheck>;
  createFromTemplate(kind: TemplateKind, name: string): Promise<CreatedFile>;
  memories(filter?: MemoryFilter): Promise<MemoryView[]>;
  memory(id: string): Promise<MemoryView>;
  memoryJudgement(memoryId: string): Promise<MemoryJudgementView>;
  memoryJudgements(project: string): Promise<MemoryJudgementView[]>;
  markMemoryJudgementsShown(memoryIds: readonly string[]): Promise<void>;
  editMemory(id: string, text: string): Promise<MemoryView>;
  acceptMemory(id: string): Promise<MemoryView>;
  rejectMemory(id: string): Promise<MemoryView>;
  restoreMemory(id: string): Promise<MemoryView>;
  deleteMemory(id: string): Promise<void>;
  memoryHistory(id: string): Promise<MemoryView[]>;
  inspector(): Promise<InspectorSnapshot>;
  inspectorExcludeContextItem(request: InspectorContextExcludeRequest): Promise<InspectorSnapshot>;
  inspectorControlMemory(request: InspectorMemoryControlRequest): Promise<InspectorSnapshot>;
  inspectorSearchMemories(query: string): Promise<InspectorMemoryRetrievalTrace>;
  rules(): Promise<GoverningFactView[]>;
  addRule(request: AddRuleRequest): Promise<RuleAddResponse>;
  retireRule(id: string): Promise<GoverningFactView>;
  ruleHistory(id: string): Promise<GoverningFactView[]>;
  ignoreMarker(name: string): Promise<void>;
  model(): Promise<MomongaModelEntry>;
  modelOf(model: string): Promise<MomongaModelEntry>;
  startupNotices(): Promise<readonly string[]>;
  startWarnings(): Promise<readonly { message: string; asked: boolean }[]>;
  markWarningsShown(messages: readonly string[]): Promise<readonly string[]>;
  readImage(file: string): Promise<ImageAttachment>;
  loadHistory(): Promise<readonly string[]>;
  recordHistory(text: string): Promise<void>;
  readonly plan: PlanBackend;
  health(): Promise<GatewayHealth>;
  sandbox(): Promise<SandboxKind>;
  sandboxUsability(kind: SandboxKind, signal: AbortSignal): Promise<SandboxUsability>;
  startSignInListener: StartSignInListener;
  signInTimers: SignInWaitTimers;
  modelList(): Promise<MomongaModelList>;
  modelsHost(signal: AbortSignal, onWarning: (message: string) => void): ModelsHost;
  storeSecret(name: string, value: string, signal: AbortSignal): Promise<void>;
  dismissedNotices(): Promise<DismissedNotices>;
  dismissNotice(key: string): Promise<void>;
  settings(): Promise<SettingsSnapshot>;
  editSettings(layer: SettingsLayer, operation: SettingsOperation, signal: AbortSignal): Promise<EditSettingsResult>;
  mcpServers(): Promise<readonly McpServerView[]>;
  folderMcpServers(): Promise<readonly McpServerView[]>;
  pendingProjectServer(name: string): Promise<ApprovedItem | undefined>;
  undoSession?(request: SessionUndoRequest, signal?: AbortSignal): Promise<SessionUndoResponse>;
  forkSession?(request: SessionForkRequest, signal?: AbortSignal): Promise<SessionForkResponse>;
  manageWorktree?(request: WorktreeActionRequest, signal?: AbortSignal): Promise<WorktreeActionResponse>;
  consultAdvisor?(request: AdvisorConsultRequest, signal?: AbortSignal): Promise<AdvisorConsultResponse>;
  codeGraph?(request: Omit<CodeGraphRequest, 'cwd'>, signal?: AbortSignal): Promise<CodeGraphResponse>;
  listOracles?(signal?: AbortSignal): Promise<OracleListResponse>;
  evolveOracles?(request: Omit<OracleEvolveRequest, 'cwd'>, signal?: AbortSignal): Promise<OracleEvolveResponse>;
  checkOracles?(request: Omit<OracleCheckRequest, 'cwd'>, signal?: AbortSignal): Promise<OracleCheckResponse>;
  mutateOracle?(request: Omit<OracleMutateRequest, 'cwd'>, signal?: AbortSignal): Promise<OracleMutateResponse>;
  runAppProof?(request: Omit<AppProofRequest, 'cwd'>, signal?: AbortSignal): Promise<AppProofResponse>;
  workspaceChanges?(signal?: AbortSignal): Promise<WorkspaceChangesResponse>;
  initInstruction(): Promise<string>;
  close(): Promise<void>;
};

const replacedBy = (document: Readonly<Record<string, unknown>>) => (current: Record<string, unknown>): boolean => {
  for (const key of Object.keys(current)) delete current[key];
  Object.assign(current, document);
  return true;
};

export const createTuiBackend = (
  ports: CliPorts,
  paths: MomongaPaths,
  options: SessionOptions & RunBounds,
  history: HistoryStore,
  noticeSources: readonly NoticeSource[],
  clipboard: ClipboardPrograms = createClipboardPrograms(),
  onNewer: NewerListener | undefined = newerListenerOf(ports),
): TuiBackend => {
  let client: RuntimeClient | undefined;
  let session: SessionView | undefined;
  let booting: Promise<TrustView> | undefined;
  const closing = new AbortController();
  const stopNotices: string[] = [];
  const onNotice = (message: string): void => void stopNotices.push(message);

  const runtime = (): RuntimeClient => {
    if (client === undefined) throw new Error('the daemon connection is not open yet');
    return client;
  };

  const current = (): SessionView => {
    if (session === undefined) throw new Error('the session is not open yet');
    return session;
  };

  let clientRecord: Promise<ClientRecord> | undefined;
  let recordNow: ClientRecord | undefined;
  let readyBoundPromise: Promise<number> | undefined;
  const readyBoundMs = (): Promise<number> => {
    readyBoundPromise ??= daemonReadyBoundMs(ports, onNotice).catch((error) => {
      readyBoundPromise = undefined;
      throw error;
    });
    return readyBoundPromise;
  };
  const ownRecord = (): Promise<ClientRecord> => {
    clientRecord ??= (async () => {
      recordNow = await ownClientRecord(ports, paths.home, {
        client: runtime(),
        kind: 'tui',
        follows: true,
        reconnectBoundMs: await readyBoundMs(),
        restoreConnection: restoreDaemon(ports, paths, onNewer),
        signal: closing.signal,
      });
      return recordNow;
    })();
    return clientRecord;
  };

  const withGateway = async <T>(use: (gateway: GatewayClient) => Promise<T>): Promise<T> => {
    const gateway = createGatewayClient({ resolveSocket: sessionSocketResolver(ports, paths, 'gateway') });
    try {
      return await use(gateway);
    } finally {
      await gateway.close();
    }
  };

  const fileLinkPlace = (): FileLinkPlace => {
    const view = current();
    return { cwd: view.cwd, home: ports.home, additionalDirectories: view.additionalDirectories };
  };

  const fileLinkPortsOf = (signal: AbortSignal): FileLinkPorts => ({ paths: hostPaths(signal), files: ports.files });

  const clipboardPrograms = cachedProgramSearch((name) => findProgramOnPath(name, ports.env, ports.files));

  const conversationRuns = (sessionId: string): Promise<RunView[]> => ownRunsOf(runtime(), sessionId);

  const terminalPane = createTerminalPanePort(runtime, ports, paths.home);

  let sessionSwitchSeq = 0;
  let lastLocated: { wanted: string; located: LocatedSession } | undefined;

  const adopt = (view: SessionView): SessionView => {
    session = view;
    return view;
  };

  const adoptIfCurrent = (seq: number, view: SessionView): SessionView => (seq === sessionSwitchSeq ? adopt(view) : view);

  const accountList = createAccountListReader({ gateway: (use) => withGateway(use), agents: (checking) => runtime().agentAccounts(checking) });

  const plan: PlanBackend = {
    accounts: (checking) => accountList.accounts(checking),
    agentRow: (profile, listed) => accountList.agentRow(profile, listed),
    signInBegin: (request) => withGateway((gateway) => gateway.plan.signInBegin(request)),
    signInComplete: (request) => withGateway((gateway) => gateway.plan.signInComplete(request)),
    signInCancel: (request) => withGateway((gateway) => gateway.plan.signInCancel(request)),
    signOut: (request) => withGateway((gateway) => gateway.plan.signOut(request)),
    rename: (request) => withGateway((gateway) => gateway.plan.rename(request)),
    setActive: (request) => withGateway((gateway) => gateway.plan.setActive(request)),
    resume: (account, request) => withGateway((gateway) => gateway.plan.resume(account, request)),
    resetHost: () => withGateway((gateway) => gateway.plan.resetHost()),
    accountModels: (account, request) => withGateway((gateway) => gateway.plan.accountModels(account, request)),
    addTarget: (account, request) => withGateway((gateway) => gateway.plan.addTarget(account, request)),
  };

  const trustOracle: TrustOracle = { isTrusted: async (folder) => (await runtime().trust(folder)).decision === 'trusted' };

  return {
    cwd: ports.cwd,
    gitHeadFiles: { lstat: (file) => ports.files.lstat(file), readRegularFileHead: (file, maxBytes) => ports.files.readRegularFileHead(file, maxBytes) },
    planProfiles: ports.planProfiles,
    plan,
    health: () => withGateway((gateway) => gateway.health()),
    sandbox: async () => (await runtime().health()).sandbox,
    sandboxUsability: async (kind, signal) => {
      const { nodeSandboxUsability } = await import('@momonga/runtime');
      const mxcSource = embeddedMxcExecutorSource();
      const usability = nodeSandboxUsability({ platform: ports.platform, env: ports.env, timing: ports.timers, ...(mxcSource === undefined ? {} : { mxcExecutable: () => mxcSource(paths, resolveLayoutLocks(paths)) }) });
      return usability(kind, AbortSignal.any([closing.signal, signal]));
    },
    startSignInListener: loopbackSignInListener(ports.timers, closing.signal),
    signInTimers: ports.timers,
    modelList: () => withGateway((gateway) => gateway.modelList(closing.signal)),
    modelsHost: (signal, onWarning) => {
      const interrupt = AbortSignal.any([closing.signal, signal]);
      return {
        home: paths.home,
        settingsFile: paths.settingsFile,
        planProfiles: ports.planProfiles,
        lock: () => resolveLayoutLocks(paths).mechanism,
        platform: ports.platform,
        interrupt,
        files: ports.files,
        listing: () => withGateway((gateway) => gateway.modelList(interrupt)),
        detect: (request) => withIdentityReadFetch(ports, request.signal, (fetch) => serversDetector(ports, fetch)(request)),
        describe: (server, model, signal) => withIdentityReadFetch(ports, signal, (fetch) => modelDescriber(fetch)(server, model, signal)),
        programModel: (program, measuring) => programModelOf(ports, paths, program, measuring, onWarning),
        serviceModels: networkServiceModels(ports),
        localGuard: createLocalGuardPort(paths.guard, ports.platform, process.arch, ports),
      };
    },
    storeSecret: (name, value, signal) => storeSecretValue(ports, name, value, AbortSignal.any([closing.signal, signal])),
    dismissedNotices: () => readDismissedNotices(ports.files, paths.state, onNotice),
    dismissNotice: (key) => dismissNotice(ports.files, paths.state, key, new Date(ports.clock.now()), closing.signal, onNotice),
    settings: async () => readSettingsSnapshot({ planProfiles: ports.planProfiles, env: ports.env, home: paths.home, projectDir: ports.cwd, trusted: (await runtime().trust(ports.cwd)).decision === 'trusted', signal: closing.signal }),
    editSettings: async (layer, operation, signal) => editSettings({ home: paths.home, projectDir: ports.cwd }, layer, operation, { planProfiles: ports.planProfiles, env: ports.env, lock: resolveLayoutLocks(paths).mechanism, trusted: (await runtime().trust(ports.cwd)).decision === 'trusted', signal }),
    mcpServers: () => runtime().mcpServers(current().id),
    folderMcpServers: async () => runtime().folderMcpServers({ cwd: ports.cwd, env: await environmentSnapshot(ports, closing.signal) }),
    pendingProjectServer: (name) => pendingProjectServerOf({ home: paths.home, projectDir: ports.cwd, trust: trustOracle, signal: closing.signal, planProfiles: ports.planProfiles }, name),
    initInstruction: async () => (await import('@momonga/runtime')).INIT_INSTRUCTION,
    boot: () => {
      booting ??= (async () => {
        await ensureSessionDaemon(ports, paths, { signal: closing.signal, ...(onNewer === undefined ? {} : { onNewer }) });
        client = connectSessionRuntime(ports, paths, 'tui', onNewer, () => restoreDaemon(ports, paths, onNewer)(closing.signal));
        return client.trust(ports.cwd);
      })();
      return booting;
    },
    decideTrust: async (decision) => {
      await runtime().setTrust(ports.cwd, decision);
    },
    trust: () => runtime().trust(ports.cwd),
    trustItems: (server) => runtime().trustItems(ports.cwd, server),
    approveProjectItems: (approval) => approveProjectItems(paths.home, ports.cwd, approval, settingsWriterPorts(paths.home, { lock: resolveLayoutLocks(paths).mechanism, signal: closing.signal })),
    checkProposal: async () => {
      const trusted = await trustOracle.isTrusted(ports.cwd, closing.signal);
      const loaded = await loadSettings({ env: ports.env, home: paths.home, projectDir: ports.cwd, cli: {}, trust: trustOracle, signal: closing.signal, planProfiles: ports.planProfiles });
      const { checkProposalOf } = await import('@momonga/runtime');
      return checkProposalOf({ projectDir: ports.cwd, trusted, settings: loaded.settings, signal: closing.signal });
    },
    answerCheck: (answer) => recordProjectCheck(paths.home, ports.cwd, answer, settingsWriterPorts(paths.home, { lock: resolveLayoutLocks(paths).mechanism, signal: closing.signal })),
    projectMandate: async () => projectMandateState({ projectDir: ports.cwd, approvals: (await loadUserSettings({ env: ports.env, home: paths.home, signal: closing.signal, planProfiles: ports.planProfiles })).settings.projectApprovals, signal: closing.signal }),
    writeProjectMcpServer: (name, server, signal) =>
      writeProjectMcpServer(ports.cwd, name, server, { planProfiles: ports.planProfiles, env: ports.env, home: paths.home, trust: trustOracle, ...settingsWriterPorts(paths.home, { lock: resolveLayoutLocks(paths).mechanism, signal: AbortSignal.any([closing.signal, signal]) }) }),
    writeProjectMandate: (document, signal) =>
      editProjectMandate(ports.cwd, replacedBy(document), { home: paths.home, trust: trustOracle, ...settingsWriterPorts(paths.home, { lock: resolveLayoutLocks(paths).mechanism, signal: AbortSignal.any([closing.signal, signal]) }) }),
    clearTrust: async () => {
      const shown = await runtime().trust(ports.cwd);
      await runtime().clearTrust(shown.inheritedFrom ?? shown.path);
    },
    openSession: async (model, permissionMode, effort) => {
      const seq = ++sessionSwitchSeq;
      lastLocated = undefined;
      const chosen = model ?? options.model;
      const chosenEffort = effort ?? options.effort;
      const chosenMode = permissionMode ?? options.permissionMode;
      const created = await runtime().createSession({
        cwd: ports.cwd,
        terminalUi: true,
        env: await environmentSnapshot(ports, closing.signal),
        ...(chosenMode === undefined ? {} : { permissionMode: chosenMode }),
        ...(options.bypassAllowed === undefined ? {} : { bypassAllowed: options.bypassAllowed }),
        ...(options.sandboxNetwork === undefined ? {} : { sandboxNetwork: options.sandboxNetwork }),
        ...(chosen === undefined ? {} : { model: chosen }),
        ...(chosenEffort === undefined ? {} : { effort: chosenEffort }),
        ...(session === undefined ? {} : { screen: { carry: session.id } }),
      });
      return adoptIfCurrent(seq, created.session);
    },
    resumeSession: async (id, screen) => {
      const seq = ++sessionSwitchSeq;
      const cached = lastLocated;
      lastLocated = undefined;
      if (cached !== undefined && cached.wanted === id && cached.located.folder === 'this') {
        return adoptIfCurrent(seq, await storedAsTyped(runtime(), cached.located.session, options, screen));
      }
      return adoptIfCurrent(seq, await reopenedAsTyped(runtime(), ports.cwd, ports.platform, { kind: 'id', id }, options, screen));
    },
    locateSession: async (id) => {
      const located = await locateSession(runtime(), ports.cwd, id, folderExistsOnDisk);
      lastLocated = { wanted: id, located };
      return located;
    },
    continueSession: async (screen) => {
      const seq = ++sessionSwitchSeq;
      lastLocated = undefined;
      return adoptIfCurrent(seq, await continuedWithTerminalAsTyped(runtime(), ports.cwd, await terminalPane.live(closing.signal), options, screen));
    },
    sessions: async () => {
      const [summaries, live] = await Promise.all([
        runtime().sessionSummaries(ports.cwd, closing.signal),
        terminalPane.live(closing.signal),
      ]);
      return newestFirst(summaries.filter((summary) => summary.runs > 0 || live.has(summary.id)));
    },
    session: async () => adopt(await runtime().getSession(current().id)),
    runs: () => conversationRuns(current().id),
    toolResult: (runId, callId, offset) => runtime().toolResult(runId, callId, offset),
    setMode: async (mode) => {
      session = await runtime().setPermissionMode(current().id, mode);
      return session;
    },
    models: () => withGateway((gateway) => gateway.models()),
    setModel: async (model, effort) => {
      session = await (effort === undefined ? runtime().setModel(current().id, model) : runtime().updateSession(current().id, { model, effort }));
      return session;
    },
    setEffort: async (effort) => {
      session = await runtime().setEffort(current().id, effort);
      return session;
    },
    setAgentMode: async (mode) => {
      session = await runtime().setAgentMode(current().id, mode);
      return session;
    },
    setOutputStyle: async (outputStyle) => {
      session = await runtime().setOutputStyle(current().id, outputStyle);
      return session;
    },
    activeSessions: () => runtime().activeSessions({ callerSessionId: current().id }),
    sendSessionMessage: (to, text, delivery) => runtime().sendSessionMessage({ to, text, ...(delivery === undefined ? {} : { delivery }), fromSessionId: current().id }),
    peerMessages: (state) => runtime().peerMessages(current().id, state),
    resolvePeerMessage: (messageId, decision) => runtime().resolvePeerMessage(current().id, messageId, decision),
    renameSession: async (name) => adopt(await runtime().renameSession(current().id, name)),
    setSessionInbound: async (inbound) => adopt(await runtime().setSessionInbound(current().id, inbound)),
    startRun: async (text, runOptions = {}) => (await runtime().createRun(current().id, text, { history: 'inherit', ...runBoundsOf(options), ...runOptions })).run,
    compact: (instructions) => runtime().compact(current().id, instructions),
    follow: async (runId, handlers, signal, followOptions) =>
      followRun({
        client: runtime(),
        clock: ports.clock,
        random: ports.random,
        runId,
        ...(followOptions?.coalesce === undefined ? {} : { coalesce: followOptions.coalesce }),
        ...(followOptions?.knownTerminalRun === undefined ? {} : { knownTerminalRun: followOptions.knownTerminalRun }),
        reconnectBoundMs: await readyBoundMs(),
        restoreConnection: restoreDaemon(ports, paths, onNewer),
        onEvent: handlers.onEvent,
        onChildEvent: handlers.onChildEvent,
        onChildStarted: handlers.onChildStarted,
        onChildEnded: handlers.onChildEnded,
        onReconnecting: handlers.onReconnecting,
        onDaemonStopping: handlers.onDaemonStopping,
        signal: signal === undefined ? closing.signal : AbortSignal.any([closing.signal, signal]),
      }),
    cancel: async (runId) => {
      await runtime().cancel(runId);
    },
    suggest: async (runId, signal) => {
      try {
        const client = runtime();
        return await client.suggestion(current().id, runId, signal);
      } catch {
        return null;
      }
    },
    inbox: {
      add: (delivery, text, images, attachMentions) => runtime().inboxAdd(current().id, delivery, text, images, attachMentions),
      withdraw: (id) => runtime().inboxWithdraw(id),
      list: () => runtime().inboxList(current().id),
      successor: (runId) => runtime().runSuccessor(runId),
      follow: async (sessionId, after, handlers, signal) =>
        followSession({
          client: runtime(),
          clock: ports.clock,
          random: ports.random,
          sessionId,
          after,
          reconnectBoundMs: await readyBoundMs(),
          restoreConnection: restoreDaemon(ports, paths, onNewer),
          onOpen: handlers.opened,
          onEvent: (frame) => {
            if (frame.data.type === 'inbox.changed') handlers.changed();
            if (!isOpaqueEvent(frame.data)) {
              if (frame.data.type === 'memory.judged') handlers.memoryJudged(frame.data.memoryId);
              else if (frame.data.type === 'peer.message.held') handlers.peerMessageHeld?.(frame.data);
              else if ((frame.data.type === 'hook.completed' || frame.data.type === 'notice') && !('runId' in frame.data)) handlers.sessionRecord(frame.data);
              else if (frame.data.type === 'agent.state') {
                const { type: _type, ...fact } = frame.data;
                handlers.agentState?.(fact);
              } else if (frame.data.type === 'peer.message.resolved') handlers.peerMessageResolved?.(frame.data.messageId, frame.data.decision);
              else if (frame.data.type === 'session.updated') {
                handlers.sessionUpdated?.({
                  ...(frame.data.name === undefined ? {} : { name: frame.data.name }),
                  ...(frame.data.inbound === undefined ? {} : { inbound: frame.data.inbound }),
                });
              } else if (frame.data.type === 'mode.changed' && frame.data.mode !== 'unknown') handlers.modeChanged?.(frame.data.mode);
            }
          },
          onDaemonStopping: () => undefined,
          signal,
        }),
    },
    userInput: {
      fileCandidates: async (signal) => {
        const { hostNoneSandboxLaunch, listFileCandidates } = await import('@momonga/runtime');
        const launch = await hostNoneSandboxLaunch({ home: paths.home, platform: ports.platform, env: ports.env }, signal);
        return listFileCandidates({ root: ports.cwd, env: ports.env, trusted: (await runtime().trust(ports.cwd)).decision === 'trusted', signal }, launch);
      },
      shell: (command, include, io) => runtime().userShell(current().id, command, include, io),
      stopShell: () => runtime().stopUserShell(current().id),
      pendingShell: () => runtime().pendingUserShell(current().id),
      readClipboard: (signal) => readClipboardThroughRoutes({ env: ports.env, findProgram: clipboardPrograms, capture: clipboard.capture }, ports.timers, signal),
    },
    resolveApproval: async (approvalId, optionId) => {
      await runtime().resolveApproval(approvalId, optionId);
    },
    resolveElicitation: async (inputId, responses) => {
      await runtime().resolveElicitation(inputId, responses);
    },
    openUrl: (url, watch, onFailure) => ports.openUrl(url, AbortSignal.any([closing.signal, watch]), onFailure),
    openFile: (url, watch, onFailure) => {
      const signal = AbortSignal.any([closing.signal, watch]);
      const filePorts = fileLinkPortsOf(signal);
      openFileLink(url, () => fileLinkRootsOf(fileLinkPlace(), filePorts), filePorts, ports.openUrl, signal, onFailure);
    },
    fileLinks: async (candidates, signal) => {
      const filePorts = fileLinkPortsOf(AbortSignal.any([closing.signal, signal]));
      return resolveFileLinks(candidates, await fileLinkRootsOf(fileLinkPlace(), filePorts), filePorts);
    },
    checkReadableFile: async (filePath) => {
      const resolved = path.resolve(ports.cwd, filePath);
      try {
        const info = await ports.files.stat(resolved);
        if (!info.isFile()) return { ok: false, message: `cannot polish ${filePath}: not a regular file` };
        await ports.files.readText(resolved);
        return { ok: true };
      } catch {
        return { ok: false, message: `cannot polish ${filePath}: file does not exist or is not readable` };
      }
    },
    terminal: terminalPane,
    computerUse: {
      status: (signal) => runtime().computerUseStatus(current().id, signal),
      doctor: (signal, options) => runtime().computerUseDoctor(signal, options),
      toggle: (enabled, signal) => runtime().computerUseToggle(current().id, enabled, signal),
      viewer: (action, signal) => runtime().computerUseViewer(current().id, action, signal),
      takeover: (sessionKey, signal) => runtime().computerUseTakeover(current().id, sessionKey, signal),
      resume: (sessionKey, signal) => runtime().computerUseResume(current().id, sessionKey, signal),
      stop: (signal) => runtime().computerUseStop(current().id, signal),
      verify: (specPath, signal) => runtime().computerUseVerify(current().id, specPath, signal),
    },
    copyToClipboard: async (text) => {
      const terminal = ports.terminal;
      if (terminal === undefined) throw new Error('the clipboard request needs a terminal');
      return copyThroughRoutes({ env: ports.env, findProgram: clipboardPrograms, pipe: clipboard.pipe, writeTerminal: (sequence) => void terminal.stdout.write(sequence) }, text);
    },
    skills: () => runtime().skills(current().id),
    agents: () => runtime().agents(current().id),
    network: async (signal) => ({
      settings: (await loadUserSettings({ env: ports.env, home: paths.home, signal, planProfiles: ports.planProfiles })).settings.network,
      env: ports.env,
      trust: await withOutboundNetwork(ports, signal, async (network) => network.trust),
    }),
    checkNetwork: (url, signal) =>
      withOutboundNetwork(ports, signal, async (network) => {
        const { DEFAULT_STEP_TIMEOUT_MS } = await import('@momonga/gateway');
        const dispatcher = createOutboundDispatcher(network, { connectReplyTimeoutMs: DEFAULT_STEP_TIMEOUT_MS, headersTimeout: DEFAULT_STEP_TIMEOUT_MS, bodyTimeout: DEFAULT_STEP_TIMEOUT_MS });
        const route = routeOf(url, network.config);
        try {
          const response = await outboundFetch(dispatcher)(url, { method: 'HEAD', signal });
          await response.body?.cancel();
          return { route, result: { kind: 'answered', status: response.status } };
        } catch (error) {
          const found = findOutboundError(error);
          if (found === undefined) throw error;
          return { route, result: { kind: 'failed', hop: found.hop, text: found.message } };
        } finally {
          await dispatcher.close();
        }
      }),
    createFromTemplate: (kind, name) => createFromTemplate(ports.files, paths.home, kind, name),
    memories: (filter) => runtime().memories(filter),
    memory: (id) => runtime().memory(id),
    memoryJudgement: (memoryId) => runtime().memoryJudgement(memoryId),
    memoryJudgements: (project) => runtime().memoryJudgements(project),
    markMemoryJudgementsShown: (memoryIds) => runtime().markMemoryJudgementsShown(memoryIds),
    editMemory: (id, text) => runtime().editMemory(id, { text }),
    acceptMemory: (id) => runtime().acceptMemory(id),
    rejectMemory: (id) => runtime().rejectMemory(id),
    restoreMemory: (id) => runtime().restoreMemory(id),
    deleteMemory: (id) => runtime().deleteMemory(id),
    memoryHistory: (id) => runtime().memoryHistory(id),
    inspector: () => runtime().inspector(current().id),
    inspectorExcludeContextItem: (request) => runtime().inspectorExcludeContextItem(current().id, request),
    inspectorControlMemory: (request) => runtime().inspectorControlMemory(current().id, request),
    inspectorSearchMemories: (query) => runtime().inspectorSearchMemories(current().id, { query }),
    rules: () => runtime().rules(current().cwd),
    addRule: (request) => runtime().addRule(request),
    retireRule: (id) => runtime().retireRule(id),
    ruleHistory: (id) => runtime().ruleHistory(id),
    ignoreMarker: (name) => runtime().ignoreMarker(name),
    model: () => withGateway((gateway) => gateway.modelOf(current().model)),
    modelOf: (model) => withGateway((gateway) => gateway.modelOf(model)),
    startupNotices: async () => [...stopNotices.splice(0), ...(await Promise.all(noticeSources.map((source) => source({ runtime: runtime(), session: current() })))).flat()],
    startWarnings: () => runtime().startWarnings(current().id),
    markWarningsShown: (messages) => runtime().markWarningsShown(current().id, messages),
    readImage: (file) => readImageAttachment(ports.files, ports.cwd, file),
    loadHistory: () => history.load(),
    recordHistory: (text) => history.append(text),
    clientId: () => recordNow?.clientId,
    attachClient: async (source) => {
      const sessionId = current().id;
      await (await ownRecord()).open({ sessionId, source });
    },
    detachClient: async (reason) => {
      if (clientRecord !== undefined) await (await clientRecord).detach(reason);
    },
    announceClientMove: async () => {
      if (clientRecord !== undefined) await (await clientRecord).announceMove();
    },
    adoptClient: async (clientId) => {
      const sessionId = current().id;
      await (await ownRecord()).adopt({ sessionId, clientId });
    },
    undoSession: (request, signal) => runtime().undoSession(current().id, request, signal),
    forkSession: (request, signal) => runtime().forkSession(current().id, request, signal),
    manageWorktree: (request, signal) =>
      request.action === 'list'
        ? runtime().listWorktrees(ports.cwd, {
            ...(request.includePullRequests === undefined ? {} : { includePullRequests: request.includePullRequests }),
            ...(signal === undefined ? {} : { signal }),
          })
        : runtime().mutateWorktree(ports.cwd, request, signal),
    consultAdvisor: (request, signal) => runtime().consultAdvisor(current().id, request, signal),
    codeGraph: (request, signal) => runtime().codeGraph({ cwd: ports.cwd, ...request }, signal),
    listOracles: (signal) => runtime().listOracles({ cwd: ports.cwd }, signal),
    evolveOracles: (request, signal) => runtime().evolveOracles({ cwd: ports.cwd, ...request }, signal),
    checkOracles: (request, signal) => runtime().checkOracles({ cwd: ports.cwd, ...request }, signal),
    mutateOracle: (request, signal) => runtime().mutateOracle({ cwd: ports.cwd, ...request }, signal),
    runAppProof: (request, signal) => runtime().runAppProof({ cwd: ports.cwd, ...request }, signal),
    workspaceChanges: (signal) => runtime().workspaceChanges({ cwd: ports.cwd }, signal),
    close: async () => {
      closing.abort();
      clipboard.stop();
      await client?.close();
    },
  };
};
