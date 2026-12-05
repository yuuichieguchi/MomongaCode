import fs from 'node:fs';
import { SAMPLING_FIELDS, INBOX_FULL_CODE, INBOX_MAX_PENDING, emptyInspectorSnapshot, inboxFullMessage, isOpaqueEvent, modelsForJob, parseCanon, imageCapability } from '@momonga/protocol';
import { SCRIPTED_MODEL, SCRIPTED_PROVIDER, createFakeClock, createFakeTimers, testKernelLock } from '@momonga/testkit';
import type { PublicRunEvent, ActiveSessionView, Capabilities, CapabilityOverride, InspectorContextExcludeRequest, InspectorMemoryControlRequest, InspectorMemoryRetrievalTrace, InspectorSnapshot, LocalServerDetection, MomongaModelEntry, MomongaModelList, PeerMessageDecision, PeerMessageState, PeerMessageView, SendSessionMessageResult, SessionInboundPolicy, ToolCallingState, ElicitationAnswerRecord, GoverningFactView, ImageAttachment, InboxDelivery, MemoryJudgementView, MemoryView, PermissionMode, SkillView, InboxRowView, RunStatus } from '@momonga/protocol';
import type { RunEventFrame } from '../src/client/runtime-client.ts';
import type { RunView, SessionView, TrustView } from '../src/client/views.ts';
import { listingViewsOf } from '../src/client/gateway-client.ts';
import { isTerminalStatus } from '../src/run/follow.ts';
import { continuedSessionWithTerminal, locateSession, resolveSession } from '../src/run/resolve-session.ts';
import type { FollowHandlers, PlanBackend, StartRunOptions, TuiBackend, UserInputBackend } from '../src/tui/backend.ts';
import type { ClipboardContent } from '../src/tui/screen/clipboard.ts';
import type { ReasoningCapability, ReasoningEffort, UserShellRecord } from '@momonga/protocol';
import type { PlanProfiles } from '@momonga/config';
import { PLAN_PROFILES, INHERITED_CLASSIFIER, editProjectMandate, writeProjectMcpServer, editSettings, loadUserSettings, projectMandateState, readSettingsSnapshot, settingsWriterPorts } from '@momonga/config';
import type { CheckProposal } from '@momonga/runtime';
import type { TrustItemsView } from '@momonga/protocol';
import { hostPaths, momongaLayout, nodeFileSystem, readRegularFileHead, systemTiming } from '@momonga/foundation';
import { fileLinkRootsOf, openFileLink, resolveFileLinks } from '../src/tui/screen/file-links.ts';
import type { FileLinkPorts } from '../src/tui/screen/file-links.ts';
import type { DetectRequest } from '../src/commands/models.ts';
import type { LocalGuardPort } from '../src/commands/local-guard-port.ts';
import { freshHome } from './fresh-home.ts';
import { listingOf } from './models-shell-harness.ts';
import { PROBING_PLAN } from './fake-models-listing.ts';
import type { AgentView, AutoClassifierView, McpServerView } from '@momonga/protocol';
import { createFromTemplate } from '../src/tui/file-templates.ts';
import { pendingProjectServerOf } from '../src/tui/project-items.ts';
import type { NetworkCheck, NetworkView } from '../src/tui/commands/network.ts';
import type { TemplateFiles } from '../src/tui/file-templates.ts';
import { fakeTerminalPane } from './fake-terminal-pane.ts';
import type { FakeTerminalPane } from './fake-terminal-pane.ts';

const templateFiles: TemplateFiles = {
  readTextIfPresent: async (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined),
  mkdirPrivate: async (directory) => void fs.mkdirSync(directory, { recursive: true, mode: 0o700 }),
  writeText: async (file, text) => fs.writeFileSync(file, text, { mode: 0o600 }),
};

export const SESSION: SessionView = {
  id: 'session-1',
  cwd: '/work/project',
  permissionMode: 'manual',
  model: SCRIPTED_MODEL,
  bypassAllowed: false,
  createdAt: 1,
  envKeys: [],
  activeRunId: null,
  activeRunAt: null,
  latestRunId: null,
  latestRunAt: null,
  additionalDirectories: [],
  lastEventId: 0,
};

export const runView = (overrides: Partial<RunView> = {}): RunView => ({
  id: 'run-1',
  sessionId: SESSION.id,
  ordinal: 1,
  status: 'COMPLETED',
  usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
  step: 1,
  limits: {},
  createdAt: 1,
  deadlineAt: 2,
  cancelRequested: false,
  lastSeq: 1,
  previousRunId: null,
  parentRunId: null,
  parentCallId: null,
  origin: 'trusted',
  history: 'inherit',
  ...overrides,
});

export type FakeReplayedChild = { afterFrames: number; agent: string; runId: string; model: string; frames: readonly RunEventFrame[] };

export type FakeConversationRun = { id: string; status?: RunStatus; frames: readonly RunEventFrame[]; view?: Partial<RunView>; children?: readonly FakeReplayedChild[] };

export type FakeConversation = { session: Partial<SessionView> & { id: string }; firstPrompt: string; runs: readonly FakeConversationRun[] };

export const FAKE_ANSWER_MS = 5;


export type FakeBackend = TuiBackend & {
  readonly terminal: FakeTerminalPane;
  readonly opened: { model: string | undefined; permissionMode: PermissionMode | undefined; effort?: ReasoningEffort }[];
  readonly detections: DetectRequest[];
  readonly secrets: Map<string, string>;
  readonly listings: number[];
  modelsFile(): string;
  readonly calls: string[];
  readonly clientRecordCalls: string[];
  clientId(): string | undefined;
  called(call: string): Promise<void>;
  readonly started: { text: string; options?: StartRunOptions }[];
  readonly suggestions: { runId: string; signal: AbortSignal }[];
  readonly followed: string[];
  readonly elicitationAnswers: { inputId: string; responses: Readonly<Record<string, ElicitationAnswerRecord>> }[];
  readonly openedUrls: string[];
  readonly openUrlCalls: { url: URL; watch: AbortSignal; onFailure(message: string): void; kind?: 'web' | 'file' }[];
  readonly recorded: string[];
  emit(frame: RunEventFrame): void;
  emitFor(runId: string, frame: RunEventFrame): void;
  emitChildFor(runId: string, frame: RunEventFrame, agent: string): void;
  following(): FollowHandlers;
  followingRun(runId: string): FollowHandlers;
  finish(run: RunView): void;
  finishRun(runId: string, run: RunView): void;
  emitPeerMessageHeld(event: PeerMessageHeldNotice): void;
  addExternalRun(run: RunView, frames?: readonly RunEventFrame[]): void;
  readonly inboxRows: InboxRowView[];
  deliverInbox(id: string): void;
  addFromAnotherClient(text: string): void;
  readonly inboxFollowers: { sessionId: string; after: number }[];
  succeed(runId: string, next: RunView): void;
  readonly judgements: Map<string, MemoryJudgementView>;
  connectSessionStream(): void;
  judgeMemory(memoryId: string): void;
  emitSessionRecord(event: SessionRecordEvent): void;
  emitAgentState(fact: import('@momonga/protocol').AgentStateFact): void;
  setSessionAgent(agent: import('@momonga/protocol').AgentSessionView | undefined): void;
  emitModeChanged(mode: PermissionMode): void;
  startWarnings(): Promise<readonly FakeStartWarning[]>;
  markWarningsShown(messages: readonly string[]): Promise<readonly string[]>;
};

export type FakeStartWarning = { message: string; asked: boolean };

export type PeerMessageHeldNotice = Extract<import('@momonga/protocol').SessionEventPayload, { type: 'peer.message.held' }>;

export type SessionRecordEvent = Extract<import('@momonga/protocol').SessionEventPayload, { type: 'hook.completed' | 'notice' }>;

export type SessionStreamHandlers = {
  sessionRecord(event: SessionRecordEvent): void;
  changed(): void;
  opened(): void;
  memoryJudged(memoryId: string): void;
  peerMessageHeld?(event: PeerMessageHeldNotice): void;
  peerMessageResolved?(messageId: string, decision: PeerMessageDecision): void;
  agentState?(fact: import('@momonga/protocol').AgentStateFact): void;
  sessionUpdated?(patch: { name?: string | null; inbound?: SessionInboundPolicy | null }): void;
  modeChanged?(mode: PermissionMode): void;
};

export type FakeBackendOptions = {
  planProfiles?: PlanProfiles;
  promptAttachments?: readonly Record<string, unknown>[];
  answerTimers?: { setTimeout(run: () => void, ms: number): unknown };
  storedResults?: Readonly<Record<string, string>>;
  agents?: readonly AgentView[];
  network?: NetworkView;
  networkCheck?: NetworkCheck;
  trust?: TrustView;
  trustItems?: TrustItemsView;
  checkProposal?: CheckProposal;
  session?: Partial<SessionView>;
  contextWindow?: number;
  imageInput?: boolean;
  history?: readonly string[];
  skills?: readonly SkillView[];
  skillWarnings?: readonly string[];
  memories?: readonly MemoryView[];
  rules?: readonly GoverningFactView[];
  openUrlFailure?: Error;
  fileLinksIn?: { home: string };
  images?: Readonly<Record<string, ImageAttachment>>;
  chain?: readonly string[];
  detected?: readonly LocalServerDetection[];
  detect?: (request: DetectRequest) => Promise<readonly LocalServerDetection[]>;
  programModel?: string;
  localGuard?: LocalGuardPort;
  startupNotices?: readonly string[];
  startWarnings?: readonly FakeStartWarning[];
  startWarningsHeld?: Promise<void>;
  startWarningsFailure?: Error;
  warningsShown?: (messages: readonly string[]) => readonly string[];
  classifierViews?: Readonly<Record<string, AutoClassifierView | null>>;
  modelPending?: Promise<void>;
  modelFailure?: Error;
  modelOfFailures?: Readonly<Record<string, Error>>;
  setModelFailure?: Error;
  sessionFailure?: Error;
  modelsLockFailure?: Error;
  openSessionFailure?: Error;
  sessionModelFailures?: Readonly<Record<string, Error>>;
  models?: readonly string[];
  choiceModels?: readonly string[];
  conversationModels?: readonly string[];
  modelsHeld?: () => Promise<void> | undefined;
  sessionsHeld?: () => Promise<void> | undefined;
  windows?: Readonly<Record<string, number>>;
  toolCalling?: Readonly<Record<string, ToolCallingState>>;
  reasoning?: Readonly<Record<string, ReasoningCapability>>;
  listedProbing?: boolean;
  probing?: readonly string[];
  chains?: Readonly<Record<string, readonly string[]>>;
  conversations?: readonly FakeConversation[];
  settingsPlace?: { home: string; projectDir: string };
  files?: readonly string[];
  clipboard?: ClipboardContent;
  copyOutcome?: { kind: 'failed'; cause: string };
  shell?: UserInputBackend['shell'];
  pendingShell?: readonly UserShellRecord[];
  mcpServers?: readonly McpServerView[];
  memoryJudgements?: readonly MemoryJudgementView[];
  owedReadFailure?: Error;
  owedReadHeld?: Promise<void>;
  markShownFailure?: Error;
  markShownHeld?: Promise<void>;
  sessionStreamHeld?: boolean;
  inspectorSnapshot?: InspectorSnapshot;
  onInspectorControl?: (snapshot: InspectorSnapshot, request: InspectorContextExcludeRequest | InspectorMemoryControlRequest) => InspectorSnapshot;
  inspectorSearchTrace?: (query: string) => InspectorMemoryRetrievalTrace;
  activeSessions?: readonly ActiveSessionView[];
  peerMessages?: readonly PeerMessageView[];
  sendSessionMessage?: (to: string, text: string, delivery?: InboxDelivery) => Promise<SendSessionMessageResult> | SendSessionMessageResult;
  onSessionUpdate?: (patch: { name?: string | null; inbound?: SessionInboundPolicy | null }) => void;
  suggest?: (runId: string, signal: AbortSignal) => Promise<string | null>;
  sandboxUsability?: Readonly<Partial<Record<FakeSandboxKind, FakeSandboxUsability>>>;
  startedRuns?: readonly Partial<RunView>[];
};

export type FakeSandboxKind = 'seatbelt' | 'bubblewrap' | 'mxc' | 'none';

export type FakeSandboxUsability = { usable: true } | { usable: false; reason: string };

export const MAC_SANDBOX_USABILITY: Readonly<Record<FakeSandboxKind, FakeSandboxUsability>> = {
  seatbelt: { usable: true },
  bubblewrap: { usable: false, reason: 'bwrap is not available at /usr/bin/bwrap; the sandbox launchers looked for are /usr/bin/sandbox-exec (seatbelt) and /usr/bin/bwrap (bubblewrap)' },
  mxc: { usable: false, reason: 'this build has no Windows sandbox program' },
  none: { usable: true },
};

const OLLAMA_DEFAULT_TAG = 'latest';

const SERVER_PROVIDERS: ReadonlySet<string> = new Set(['ollama', 'lmstudio', 'apple']);

const serverKindOf = (provider: string): string => provider.split('-')[0] ?? provider;

export const listedEntryOf = (id: string, capabilities: MomongaModelEntry['chain'][number]['capabilities'], members: readonly string[] = [id]): MomongaModelEntry => {
  const parsed = parseCanon(id) ?? { provider: SCRIPTED_PROVIDER, ownName: id };
  return {
    id,
    object: 'model',
    provider: parsed.provider,
    ownName: parsed.ownName,
    ...(serverKindOf(parsed.provider) === 'ollama' ? { defaultTag: OLLAMA_DEFAULT_TAG } : {}),
    naming: SERVER_PROVIDERS.has(serverKindOf(parsed.provider)) ? 'server' : 'account',
    billing: 'local',
    capabilities,
    state: 'available',
    chain: members.map((member) => ({ model: member, counter: `counter of ${member}`, billing: 'local', adapter: 'chat-completions', answers: 'model', upstream: parseCanon(member)?.ownName ?? member, capabilities, sampling: { renders: SAMPLING_FIELDS } })),
  };
};

export const capabilitiesOf = ({ imageInput, imageTokens, ...overrides }: CapabilityOverride = {}): Capabilities =>
  ({ ...{
      contextWindow: 8192,
      maxOutputTokens: 2048,
      toolCalling: 'native',
      structuredOutput: 'none',
      streaming: true,
      stopSequences: true,
      imageInput: false,
      parallelToolCalls: false,
      schemaDialect: 'json-schema-2020-12',
      tokenCounting: 'estimated',
      usageReported: true,
      maxConcurrency: 1,
      source: 'declared',
    }, ...overrides, ...imageCapability(imageInput ?? false, imageTokens) })

const noPlanRoute = (route: string) => async (): Promise<never> => {
  throw new Error(`the fake backend serves no plan route ${route}`);
};

const NO_PLAN: PlanBackend = {
  accounts: async () => ({ profiles: [], accounts: [] }),
  agentRow: noPlanRoute('agent-accounts'),
  signInBegin: noPlanRoute('sign-in/begin'),
  signInComplete: noPlanRoute('sign-in/complete'),
  signInCancel: noPlanRoute('sign-in/cancel'),
  signOut: noPlanRoute('sign-out'),
  rename: noPlanRoute('accounts/rename'),
  setActive: noPlanRoute('accounts/active'),
  resume: noPlanRoute('accounts/resume'),
  resetHost: noPlanRoute('host/reset'),
  accountModels: noPlanRoute('accounts/models'),
  addTarget: noPlanRoute('accounts/targets'),
};

export const PROMPT_SEQ = 0;

const promptFrame = (runId: string, sessionId: string, text: string, attachments: readonly Record<string, unknown>[] | undefined): RunEventFrame => ({
  id: PROMPT_SEQ,
  event: 'user.message',
  data: { type: 'user.message', text, runId, sessionId, step: 0, createdAt: 1, id: PROMPT_SEQ, seq: PROMPT_SEQ, ...(attachments === undefined ? {} : { attachments }) } as PublicRunEvent,
});

export const FAKE_INIT_INSTRUCTION = 'Read this repository, then write AGENTS.md.';

export type FolderTrustFakeOptions = {
  settingsPlace: () => { home: string; projectDir: string };
  trust: TrustView | undefined;
  trustItems: TrustItemsView | undefined;
  cwd: () => string;
  record: (call: string) => void;
  planProfiles: PlanProfiles;
};

export const folderTrustFakes = ({ settingsPlace, trust, trustItems, cwd, record, planProfiles }: FolderTrustFakeOptions): Pick<TuiBackend, 'decideTrust' | 'trust' | 'clearTrust' | 'trustItems' | 'approveProjectItems' | 'projectMandate' | 'writeProjectMandate' | 'writeProjectMcpServer'> => {
  let trustNow: TrustView | undefined;
  return {
    decideTrust: async (decision) => {
      record(`trust:${decision}`);
      trustNow = { path: cwd(), decision };
    },
    trust: async () => trustNow ?? trust ?? { path: cwd(), decision: 'trusted' },
    clearTrust: async () => {
      record('trust:clear');
      trustNow = { path: cwd(), decision: null };
    },
    trustItems: async (server) => {
      if (server !== undefined) record(`trustItems:${server}`);
      return trustItems ?? { items: [], refused: [] };
    },
    approveProjectItems: async (approval) => {
      record(`approve:${JSON.stringify(approval)}`);
    },
    projectMandate: async () => projectMandateState({ projectDir: settingsPlace().projectDir, approvals: (await loadUserSettings({ planProfiles, env: process.env, home: settingsPlace().home, signal: new AbortController().signal })).settings.projectApprovals, signal: new AbortController().signal }),
    writeProjectMandate: (document, signal) =>
      editProjectMandate(
        settingsPlace().projectDir,
        (current) => {
          for (const key of Object.keys(current)) delete current[key];
          Object.assign(current, document);
          return true;
        },
        { home: settingsPlace().home, trust: { isTrusted: () => (trust?.decision ?? 'trusted') === 'trusted' }, ...settingsWriterPorts(settingsPlace().home, { lock: testKernelLock(), signal }) },
      ),
    writeProjectMcpServer: (name, server, signal) =>
      writeProjectMcpServer(settingsPlace().projectDir, name, server, { planProfiles, env: process.env, home: settingsPlace().home, trust: { isTrusted: () => (trust?.decision ?? 'trusted') === 'trusted' }, ...settingsWriterPorts(settingsPlace().home, { lock: testKernelLock(), signal }) }),
  };
};

export const fakeBackend = (options: FakeBackendOptions = {}): FakeBackend => {
  const planProfiles = options.planProfiles ?? PLAN_PROFILES;
  const answerLater = (): Promise<void> => new Promise((resolve) => (options.answerTimers ?? systemTiming).setTimeout(resolve, FAKE_ANSWER_MS));
  const settingsPlace = (): { home: string; projectDir: string } => {
    if (options.settingsPlace === undefined) throw new Error('the fake backend was given no settings place');
    return options.settingsPlace;
  };
  const terminal = fakeTerminalPane(answerLater);
  const calls: string[] = [];
  const clientRecordCalls: string[] = [];
  let heldClientId: string | undefined;
  const started: { text: string; options?: StartRunOptions }[] = [];
  const suggestions: FakeBackend['suggestions'] = [];
  const followed: string[] = [];
  const elicitationAnswers: FakeBackend['elicitationAnswers'] = [];
  const openedUrls: string[] = [];
  const openUrlCalls: FakeBackend['openUrlCalls'] = [];
  let memories: MemoryView[] = [...(options.memories ?? [])];
  let rules: GoverningFactView[] = [...(options.rules ?? [])];
  const recorded: string[] = [];
  type FollowWaiter = {
    readonly handlers: FollowHandlers;
    readonly resolve: (run: RunView) => void;
    readonly reject: (error: unknown) => void;
  };
  const followWaiters = new Map<string, Set<FollowWaiter>>();
  let latestFollowedRunId: string | undefined;
  let handlers: FollowHandlers | undefined;
  let lastHandlers: FollowHandlers | undefined;
  let finishRun: ((run: RunView) => void) | undefined;
  let session: SessionView = { ...SESSION, ...options.session };
  const fileLinkPortsOf = (signal: AbortSignal): FileLinkPorts => ({ paths: hostPaths(signal), files: nodeFileSystem });
  const openUrl = (url: URL, watch: AbortSignal, onFailure: (message: string) => void, kind?: 'web' | 'file'): void => {
    openedUrls.push(url.href);
    openUrlCalls.push({ url, watch, onFailure, ...(kind === undefined ? {} : { kind }) });
    const failure = options.openUrlFailure;
    if (failure !== undefined) queueMicrotask(() => onFailure(failure.message));
  };
  const opened: FakeBackend['opened'] = [];
  type MutableFakeRun = { id: string; status: RunStatus; frames: RunEventFrame[]; view?: Partial<RunView>; children?: readonly FakeReplayedChild[]; fresh?: boolean };
  type MutableFakeConversation = { session: Partial<SessionView> & { id: string }; firstPrompt: string; runs: MutableFakeRun[] };
  const conversations: MutableFakeConversation[] = (options.conversations ?? []).map((conversation) => ({
    session: { ...conversation.session },
    firstPrompt: conversation.firstPrompt,
    runs: conversation.runs.map((run) => ({ ...run, status: run.status ?? 'COMPLETED', frames: [...run.frames] })),
  }));
  const viewOf = (conversation: MutableFakeConversation): SessionView => {
    const newest = conversation.runs.at(-1);
    const active = conversation.runs.find((run) => !isTerminalStatus(run.status));
    const view = { ...SESSION, cwd: session.cwd, ...conversation.session };
    return { ...view, latestRunId: newest === undefined ? null : newest.id, latestRunAt: newest === undefined ? null : view.createdAt, activeRunId: active === undefined ? null : active.id, activeRunAt: active === undefined ? null : view.createdAt };
  };
  const stored = { listSessions: async (cwd?: string) => conversations.map(viewOf).filter((view) => cwd === undefined || view.cwd === cwd) };
  const conversationRun = (runId: string): { conversation: MutableFakeConversation; run: MutableFakeRun; view: RunView } | undefined => {
    for (const conversation of conversations) {
      const index = conversation.runs.findIndex((run) => run.id === runId);
      const run = conversation.runs[index];
      if (run !== undefined) return { conversation, run, view: runView({ id: run.id, sessionId: conversation.session.id, ordinal: index + 1, status: run.status, lastSeq: run.frames.length, ...run.view }) };
    }
    return undefined;
  };
  const adopt = (view: SessionView): SessionView => {
    session = view;
    return session;
  };

  const toolCallingOf = (model: string): { toolCalling?: ToolCallingState } => {
    const toolCalling = options.toolCalling?.[model];
    return toolCalling === undefined ? {} : { toolCalling };
  };
  const reasoningOf = (model: string): { reasoning?: ReasoningCapability } => {
    const reasoning = options.reasoning?.[model];
    return reasoning === undefined ? {} : { reasoning };
  };
  const listedCapabilities = (model: string): Capabilities => ({ ...capabilitiesOf({ contextWindow: options.windows?.[model] ?? options.contextWindow ?? 8192 }), ...toolCallingOf(model), ...reasoningOf(model) });

  let modelsHome: string | undefined;
  const homeOfModels = (): string => {
    modelsHome ??= options.settingsPlace?.home ?? freshHome();
    return modelsHome;
  };
  const modelsFile = (): string => momongaLayout(homeOfModels(), process.platform, {}).settingsFile;
  const detections: DetectRequest[] = [];
  const secrets = new Map<string, string>();
  const listings: number[] = [];
  const writtenListing = (): MomongaModelList | undefined => {
    const readHome = modelsHome ?? options.settingsPlace?.home;
    return readHome !== undefined && fs.existsSync(momongaLayout(readHome, process.platform, {}).settingsFile) ? listingOf(readHome, planProfiles) : undefined;
  };
  const writtenEntries = (): MomongaModelEntry[] => writtenListing()?.data ?? [];
  const configuredClassifier = (): string | undefined => {
    const readHome = modelsHome ?? options.settingsPlace?.home;
    if (readHome === undefined) return undefined;
    const file = momongaLayout(readHome, process.platform, {}).settingsFile;
    if (!fs.existsSync(file)) return undefined;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { autoMode?: { classifier?: unknown } };
    const value = parsed.autoMode?.classifier;
    return typeof value === 'string' && value !== INHERITED_CLASSIFIER ? value : undefined;
  };
  const withCurrentClassifier = (view: SessionView): SessionView => {
    if (view.permissionMode !== 'auto') {
      const { autoClassifier: _dropped, ...rest } = view;
      return rest;
    }
    const target = configuredClassifier() ?? view.model;
    const classifierView = options.classifierViews?.[target];
    if (classifierView === undefined) return view;
    const { autoClassifier: _replaced, ...unviewed } = view;
    return classifierView === null ? unviewed : { ...unviewed, autoClassifier: classifierView };
  };
  const savedEffortOf = (id: string): { effort?: ReasoningEffort } => {
    const effort = writtenEntries().find((entry) => entry.id === id)?.effort;
    return effort === undefined ? {} : { effort };
  };
  let measured = false;
  void options.modelPending?.then(() => {
    measured = true;
  });
  const listedModels = async (): Promise<MomongaModelEntry[]> => {
    const written = writtenEntries();
    const scripted = (options.models ?? [session.model]).map((id) => {
      if (options.conversationModels?.includes(id) === true) {
        const conversation = { outputKind: 'conversation' } as const;
        const entry = listedEntryOf(id, conversation, [id]);
        return { ...entry, outputKind: 'conversation' as const, billing: 'plan' as const, chain: entry.chain.map((member) => ({ ...member, billing: 'plan' as const, adapter: 'acp-agent' as const, capabilities: conversation })) };
      }
      if (options.choiceModels?.includes(id) === true) {
        const caps = { ...listedCapabilities(id), outputKind: 'choice' as const };
        return { ...listedEntryOf(id, caps, [id]), outputKind: 'choice' as const };
      }
      return { ...listedEntryOf(id, options.listedProbing === true || (options.probing?.includes(id) === true && !measured) ? PROBING_PLAN : listedCapabilities(id), options.chains?.[id] ?? options.chain ?? [id]), ...savedEffortOf(id) };
    });
    return [...scripted, ...written.filter((entry) => !scripted.some((other) => other.id === entry.id))];
  };
  const modelListing = async (): Promise<MomongaModelList> => {
    const written = writtenListing();
    const data = await listedModels();
    const start = written?.start ?? modelsForJob(listingViewsOf(data), 'start')[0]?.canon ?? null;
    return { object: 'list', data, start, roles: written?.roles ?? {} };
  };

  const waiters: { call: string; resolve: () => void }[] = [];

  const inboxRows: InboxRowView[] = [];
  const inboxFollowers: { sessionId: string; after: number }[] = [];
  const inboxListeners = new Set<() => void>();
  const sessionStreams: { sessionId: string; handlers: SessionStreamHandlers | undefined }[] = [];
  const judgements = new Map<string, MemoryJudgementView>((options.memoryJudgements ?? []).map((judgement) => [judgement.memoryId, judgement]));
  const latestSessionStream = (): SessionStreamHandlers => {
    const handlers = sessionStreams.at(-1)?.handlers;
    if (handlers === undefined) throw new Error('the app follows no session stream with handlers for its connection and for memory.judged');
    return handlers;
  };
  const peerMessagesList: PeerMessageView[] = [...(options.peerMessages ?? [])];
  const externalRuns: RunView[] = [];
  const externalRunFrames = new Map<string, readonly RunEventFrame[]>();
  const connectSessionStream = (): void => {
    const latest = sessionStreams.at(-1);
    const handlers = latestSessionStream();
    record(`session-stream-open:${latest?.sessionId ?? ''}`);
    handlers.opened();
  };
  const pendingRowOf = (delivery: InboxRowView['delivery'], text: string, images: readonly ImageAttachment[]): InboxRowView => ({
    id: `row-${inboxRows.length + 1}`,
    sessionId: session.id,
    delivery,
    text,
    ...(images.length === 0 ? {} : { images: images.map((image) => ({ mediaType: image.mediaType, byteLength: image.data.length })) }),
    seq: inboxRows.length + 1,
    state: 'pending',
    createdAt: 1,
    settledAt: null,
  });
  const successors = new Map<string, RunView>();
  const pendingInbox = (): InboxRowView[] => inboxRows.filter((row) => row.state === 'pending' && row.sessionId === session.id);
  const settleInbox = (id: string, state: 'delivered' | 'withdrawn'): InboxRowView => {
    const index = inboxRows.findIndex((row) => row.id === id);
    const found = inboxRows[index];
    if (found === undefined) throw new Error(`no inbox row ${id}`);
    const settled: InboxRowView = found.state === 'pending' ? { ...found, state, settledAt: 2 } : found;
    inboxRows[index] = settled;
    return settled;
  };

  const record = (call: string): void => {
    calls.push(call);
    for (const waiter of waiters.filter((candidate) => candidate.call === call)) waiter.resolve();
  };

  const syncLatestFollow = (): void => {
    const active = latestFollowedRunId === undefined ? undefined : [...(followWaiters.get(latestFollowedRunId) ?? [])].at(-1);
    if (active !== undefined) {
      handlers = active.handlers;
      finishRun = (run) => finishTarget(latestFollowedRunId!, run);
      return;
    }
    for (const [id, set] of [...followWaiters.entries()].reverse()) {
      const candidate = [...set].at(-1);
      if (candidate !== undefined) {
        latestFollowedRunId = id;
        handlers = candidate.handlers;
        finishRun = (run) => finishTarget(id, run);
        return;
      }
    }
    handlers = undefined;
    finishRun = undefined;
  };

  const emitFor = (runId: string, frame: RunEventFrame): void => {
    const kept = conversationRun(runId);
    if (kept !== undefined) {
      kept.run.frames.push(frame);
      if (!isOpaqueEvent(frame.data)) {
        if (frame.data.type === 'tool.permission.requested' || frame.data.type === 'tool.unknown.requested' || frame.data.type === 'tool.elicitation.requested') kept.run.status = 'WAITING_HUMAN';
        else if (frame.data.type === 'tool.permission.resolved' || frame.data.type === 'tool.permission.cancelled' || frame.data.type === 'tool.unknown.resolved' || frame.data.type === 'tool.unknown.cancelled' || frame.data.type === 'tool.elicitation.resolved' || frame.data.type === 'tool.elicitation.cancelled') kept.run.status = 'RUNNING';
        else if (frame.data.type === 'run.status') kept.run.status = frame.data.to;
      }
    }
    const waitersForRun = followWaiters.get(runId);
    if (waitersForRun === undefined || waitersForRun.size === 0) throw new Error(`no run ${runId} is being followed`);
    for (const waiter of [...waitersForRun]) waiter.handlers.onEvent(frame);
  };

  const emitChildFor = (runId: string, frame: RunEventFrame, agent: string): void => {
    const waitersForRun = followWaiters.get(runId);
    if (waitersForRun === undefined || waitersForRun.size === 0) throw new Error(`no run ${runId} is being followed`);
    for (const waiter of [...waitersForRun]) waiter.handlers.onChildEvent(frame, agent);
  };

  const finishTarget = (runId: string, run: RunView): void => {
    const kept = conversationRun(runId);
    if (kept !== undefined) {
      kept.run.status = run.status;
      kept.run.view = { ...kept.run.view, ...run, id: runId, sessionId: kept.conversation.session.id };
    }
    const waitersForRun = followWaiters.get(runId);
    if (waitersForRun === undefined || waitersForRun.size === 0) throw new Error(`no run ${runId} is being followed`);
    followWaiters.delete(runId);
    syncLatestFollow();
    for (const waiter of [...waitersForRun]) waiter.resolve(run);
  };

  const emit = (frame: RunEventFrame): void => {
    const targetId = !isOpaqueEvent(frame.data) && 'runId' in frame.data && followWaiters.has(frame.data.runId) ? frame.data.runId : latestFollowedRunId;
    if (targetId !== undefined && followWaiters.has(targetId)) {
      emitFor(targetId, frame);
      return;
    }
    if (lastHandlers === undefined) throw new Error('no run is being followed');
    lastHandlers.onEvent(frame);
  };

  return { planProfiles,
    cwd: session.cwd,
    gitHeadFiles: { lstat: (file) => nodeFileSystem.lstat(file), readRegularFileHead },
    calls,
    suggestions,
    suggest: async (runId: string, signal: AbortSignal): Promise<string | null> => {
      suggestions.push({ runId, signal });
      return options.suggest === undefined ? null : options.suggest(runId, signal);
    },
    clientRecordCalls,
    clientId: () => heldClientId,
    attachClient: async (source) => {
      clientRecordCalls.push(`attach:${source}:${session.id}`);
      heldClientId = `client-${clientRecordCalls.length}`;
    },
    detachClient: async (reason) => {
      clientRecordCalls.push(`detach:${reason}`);
      heldClientId = undefined;
    },
    announceClientMove: async () => void clientRecordCalls.push('moving'),
    adoptClient: async (clientId) => {
      clientRecordCalls.push(`adopt:${clientId}:${session.id}`);
      heldClientId = clientId;
    },
    opened,
    detections,
    secrets,
    listings,
    modelsFile,
    started,
    followed,
    elicitationAnswers,
    openedUrls,
    openUrlCalls,
    recorded,
    called: (call) =>
      new Promise<void>((resolve) => {
        if (calls.includes(call)) resolve();
        else waiters.push({ call, resolve });
      }),
    emit,
    emitFor,
    emitChildFor,
    following: () => {
      if (handlers === undefined) throw new Error('no run is being followed');
      return handlers;
    },
    followingRun: (runId: string) => {
      const active = [...(followWaiters.get(runId) ?? [])].at(-1);
      if (active === undefined) throw new Error(`no run ${runId} is being followed`);
      return active.handlers;
    },
    finish: (run) => {
      if (finishRun === undefined) throw new Error('no run is being followed');
      finishRun(run);
    },
    finishRun: finishTarget,
    boot: async () => {
      record('boot');
      return options.trust ?? { path: session.cwd, decision: 'trusted' };
    },
    ...folderTrustFakes({ settingsPlace, trust: options.trust, trustItems: options.trustItems, cwd: () => session.cwd, record, planProfiles }),
    checkProposal: async () => options.checkProposal ?? { ask: false },
    answerCheck: async (answer) => {
      record(`check:${JSON.stringify(answer)}`);
    },
    openSession: async (model, permissionMode, effort) => {
      record('openSession');
      opened.push({ model, permissionMode, ...(effort === undefined ? {} : { effort }) });
      await answerLater();
      if (options.openSessionFailure !== undefined) throw options.openSessionFailure;
      if (opened.length === 1) return model === undefined ? session : adopt({ ...session, model, ...(effort === undefined ? {} : { effort }) });
      return adopt({ ...session, id: `session-${opened.length}`, latestRunId: null, latestRunAt: null, activeRunId: null, activeRunAt: null, ...(model === undefined ? {} : { model }), ...(permissionMode === undefined ? {} : { permissionMode }), ...(effort === undefined ? {} : { effort }) });
    },
    resumeSession: async (id: string, screen?: unknown) => {
      record(`screen:resume:${id}:${screen === undefined ? 'none' : JSON.stringify(screen)}`);
      record(`resume:${id}`);
      return adopt(await resolveSession(stored, session.cwd, id, process.platform, async () => true));
    },
    locateSession: async (id) => {
      record(`locate:${id}`);
      return locateSession(stored, session.cwd, id, async () => true);
    },
    continueSession: async (screen?: unknown) => {
      record(`screen:continue:${screen === undefined ? 'none' : JSON.stringify(screen)}`);
      record('continue');
      return adopt(await continuedSessionWithTerminal(stored, session.cwd, await terminal.live(new AbortController().signal)));
    },
    sessions: async () => {
      await options.sessionsHeld?.();
      return conversations
        .filter((conversation) => conversation.runs.length > 0 && viewOf(conversation).cwd === session.cwd)
        .map((conversation) => {
          const active = conversation.runs.find((run) => !isTerminalStatus(run.status));
          return {
            id: conversation.session.id,
            createdAt: viewOf(conversation).createdAt,
            runs: conversation.runs.length,
            firstPrompt: conversation.firstPrompt,
            ...(active === undefined ? {} : { activeRunId: active.id, activity: (active.status === 'WAITING_HUMAN' ? 'waiting' : 'running') as 'waiting' | 'running', activeRunLastSeq: active.frames.length }),
          };
        })
        .sort((left, right) => right.createdAt - left.createdAt);
    },
    runs: async () => [
      ...(conversations.find((conversation) => conversation.session.id === session.id)?.runs ?? []).flatMap((run) => conversationRun(run.id)?.view ?? []),
      ...externalRuns,
    ],
    toolResult: async (runId, callId, offset) => {
      const text = options.storedResults?.[`${runId}/${callId}`];
      if (text === undefined) throw new Error(`the fake holds no stored result for ${runId}/${callId}`);
      return { text, offset, next: null, totalBytes: new TextEncoder().encode(text).length };
    },
    models: async () => {
      await answerLater();
      await options.modelsHeld?.();
      return listedModels();
    },
    modelList: async () => {
      await answerLater();
      listings.push(listings.length);
      return modelListing();
    },
    modelsHost: (signal) => ({
      home: homeOfModels(),
      settingsFile: modelsFile(),
      planProfiles,
      lock: options.modelsLockFailure === undefined ? testKernelLock : () => {
        throw options.modelsLockFailure;
      },
      platform: 'linux',
      interrupt: signal,
      files: {
        readText: (file) => fs.promises.readFile(file, 'utf8'),
        readTextIfPresent: async (file) => (fs.existsSync(file) ? fs.promises.readFile(file, 'utf8') : undefined),
      },
      listing: modelListing,
      detect: async (request) => {
        detections.push(request);
        return options.detect === undefined ? [...(options.detected ?? [])] : options.detect(request);
      },
      describe: async (_server, model) => model,
      programModel: async () => {
        if (options.programModel === undefined) throw new Error('the fake backend starts no server program');
        return options.programModel;
      },
      ...(options.localGuard === undefined ? {} : { localGuard: options.localGuard }),
      serviceModels: async () => {
        throw new Error('the fake backend reads the models of no service');
      },
    }),
    storeSecret: async (name, value) => {
      record(`secret:${name}`);
      secrets.set(name, value);
    },
    setAgentMode: async (mode: string) => {
      record(`agentMode:${mode}`);
      await answerLater();
      const { agent } = session;
      session = { ...session, agent: { ...(agent ?? {}), mode } };
      return session;
    },
    setEffort: async (effort: string | null) => {
      record(`effort:${effort ?? 'none chosen'}`);
      await answerLater();
      const { effort: _dropped, ...rest } = session;
      session = effort === null ? rest : { ...rest, effort };
      return session;
    },
    setModel: async (model: string, effort?: ReasoningEffort) => {
      record(effort === undefined ? `model:${model}` : `model:${model} effort:${effort}`);
      await answerLater();
      if (options.setModelFailure !== undefined) throw options.setModelFailure;
      const { effort: _dropped, ...rest } = session;
      session = model === session.model && effort === undefined ? { ...session } : { ...rest, model, ...(effort === undefined ? {} : { effort }) };
      const classifierView = options.classifierViews?.[model];
      if (classifierView !== undefined) {
        const { autoClassifier: _replaced, ...unviewed } = session;
        session = classifierView === null ? unviewed : { ...unviewed, autoClassifier: classifierView };
      }
      return session;
    },
    setMode: async (mode: PermissionMode) => {
      record(`mode:${mode}`);
      session = withCurrentClassifier({ ...session, permissionMode: mode });
      return session;
    },
    activeSessions: async () => {
      record('active-sessions');
      await answerLater();
      return [...(options.activeSessions ?? [])];
    },
    sendSessionMessage: async (to, text, delivery) => {
      record(`session-send:${to}:${delivery ?? 'steer'}:${text}`);
      await answerLater();
      if (options.sendSessionMessage !== undefined) return options.sendSessionMessage(to, text, delivery);
      const found = (options.activeSessions ?? []).find((entry) => entry.id === to || entry.name === to);
      return {
        id: 'peer-msg-1',
        outcome: found?.inbound === 'refuse' ? 'refused' : found?.inbound === 'hold' ? 'held' : delivery === 'queue' ? 'queued' : 'delivered',
        toSessionId: found?.id ?? to,
        toName: found?.name ?? null,
      };
    },
    peerMessages: async (state) => {
      record(`peer-messages:${state ?? 'all'}`);
      await answerLater();
      return state === undefined ? [...peerMessagesList] : peerMessagesList.filter((m) => m.state === state);
    },
    resolvePeerMessage: async (messageId, decision) => {
      record(`peer-resolve:${messageId}:${decision}`);
      await answerLater();
      const index = peerMessagesList.findIndex((m) => m.id === messageId);
      const found = index >= 0 ? peerMessagesList[index] : undefined;
      const resolved: PeerMessageView = {
        ...(found ?? {
          id: messageId,
          fromSessionId: 'session-other',
          fromName: 'other',
          fromCwd: session.cwd,
          fromRunId: null,
          toSessionId: session.id,
          delivery: 'steer',
          text: 'hello',
          tainted: false,
          trusted: true,
          reason: null,
          createdAt: 1,
        }),
        state: decision === 'accept' ? 'delivered' : 'rejected',
        settledAt: 2,
      };
      if (index >= 0) peerMessagesList[index] = resolved;
      sessionStreams.at(-1)?.handlers?.peerMessageResolved?.(messageId, decision);
      return resolved;
    },
    renameSession: async (name) => {
      record(`session-rename:${name ?? 'clear'}`);
      await answerLater();
      const { name: _dropped, ...rest } = session;
      session = name === null ? rest : { ...rest, name };
      options.onSessionUpdate?.({ name });
      sessionStreams.at(-1)?.handlers?.sessionUpdated?.({ name });
      return session;
    },
    setSessionInbound: async (inbound) => {
      record(`session-inbound:${inbound ?? 'default'}`);
      await answerLater();
      const { inbound: _dropped, ...rest } = session;
      session = inbound === null ? rest : { ...rest, inbound };
      options.onSessionUpdate?.({ inbound });
      sessionStreams.at(-1)?.handlers?.sessionUpdated?.({ inbound });
      return session;
    },
    session: async () => {
      record('session');
      await answerLater();
      if (options.sessionFailure !== undefined) throw options.sessionFailure;
      session = withCurrentClassifier(session);
      return session;
    },
    startRun: async (text, runOptions = {}) => {
      started.push({ text, ...(Object.keys(runOptions).length === 0 ? {} : { options: runOptions }) });
      const usedIds = new Set(conversations.flatMap((c) => c.runs.map((r) => r.id)));
      let n = started.length;
      while (usedIds.has(`run-${n}`)) n += 1;
      const defaultId = `run-${n}`;
      const created = runView({ id: defaultId, status: 'QUEUED', sessionId: session.id, ...options.startedRuns?.[started.length - 1] });
      const prompt = promptFrame(created.id, session.id, text, options.promptAttachments);
      const entry: MutableFakeRun = { id: created.id, status: created.status, frames: [prompt], view: created, fresh: true };
      const existing = conversations.find((conversation) => conversation.session.id === session.id);
      if (existing === undefined) conversations.push({ session: { ...session }, firstPrompt: text, runs: [entry] });
      else existing.runs.push(entry);
      return created;
    },
    compact: async (instructions) => {
      const promptText = instructions === undefined ? '/compact' : `/compact ${instructions}`;
      record(instructions === undefined ? 'compact' : `compact:${instructions}`);
      const usedIds = new Set(conversations.flatMap((c) => c.runs.map((r) => r.id)));
      const defaultId = !usedIds.has('run-1') ? 'run-1' : `run-compact-${usedIds.size + 1}`;
      const created = runView({ id: defaultId, status: 'QUEUED', sessionId: session.id });
      const prompt = promptFrame(created.id, session.id, promptText, options.promptAttachments);
      const entry: MutableFakeRun = { id: created.id, status: created.status, frames: [prompt], view: created, fresh: true };
      const existing = conversations.find((conversation) => conversation.session.id === session.id);
      if (existing === undefined) conversations.push({ session: { ...session }, firstPrompt: promptText, runs: [entry] });
      else existing.runs.push(entry);
      return created;
    },
    follow: (runId, followHandlers, signal) => {
      followed.push(runId);
      lastHandlers = followHandlers;
      const kept = conversationRun(runId);
      const extRun = kept === undefined ? externalRuns.find((run) => run.id === runId) : undefined;
      const extFrames = extRun === undefined ? undefined : externalRunFrames.get(runId);
      if (signal?.aborted === true) return Promise.reject(new DOMException('Aborted', 'AbortError'));
      if (kept !== undefined && kept.run.fresh === true) {
        kept.run.fresh = false;
        const prompt = kept.run.frames[0];
        if (prompt !== undefined) followHandlers.onEvent(prompt);
        for (const extra of kept.run.frames.slice(1)) followHandlers.onEvent(extra);
      } else if (kept !== undefined) {
        const replayChildren = (afterFrames: number): void => {
          for (const child of kept.run.children ?? []) {
            if (child.afterFrames !== afterFrames) continue;
            followHandlers.onChildStarted(child.agent, child.runId, 0, child.model, undefined);
            for (const frame of child.frames) followHandlers.onChildEvent(frame, child.agent);
          }
        };
        replayChildren(0);
        kept.run.frames.forEach((frame, index) => {
          followHandlers.onEvent(frame);
          replayChildren(index + 1);
        });
      }
      if (extFrames !== undefined) for (const frame of extFrames) followHandlers.onEvent(frame);
      if (kept !== undefined && isTerminalStatus(kept.view.status)) return Promise.resolve(kept.view);
      if (extRun !== undefined && isTerminalStatus(extRun.status)) return Promise.resolve(extRun);
      return new Promise<RunView>((resolve, reject) => {
        const set = followWaiters.get(runId) ?? new Set<FollowWaiter>();
        const waiter: FollowWaiter = { handlers: followHandlers, resolve, reject };
        set.add(waiter);
        followWaiters.set(runId, set);
        latestFollowedRunId = runId;
        syncLatestFollow();
        signal?.addEventListener(
          'abort',
          () => {
            set.delete(waiter);
            if (set.size === 0) followWaiters.delete(runId);
            syncLatestFollow();
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
      });
    },
    inboxRows,
    deliverInbox: (id) => void settleInbox(id, 'delivered'),
    inboxFollowers,
    addFromAnotherClient: (text) => {
      inboxRows.push(pendingRowOf('queue', text, []));
      for (const listener of inboxListeners) listener();
    },
    succeed: (runId, next) => void successors.set(runId, next),
    judgements,
    connectSessionStream,
    emitPeerMessageHeld: (event) => latestSessionStream().peerMessageHeld?.(event),
    addExternalRun: (run, frames) => {
      externalRuns.push(run);
      if (frames !== undefined) externalRunFrames.set(run.id, frames);
      for (const listener of inboxListeners) listener();
    },
    judgeMemory: (memoryId) => latestSessionStream().memoryJudged(memoryId),
    emitSessionRecord: (event) => latestSessionStream().sessionRecord(event),
    emitAgentState: (fact) => latestSessionStream().agentState?.(fact),
    setSessionAgent: (agent) => {
      const { agent: _dropped, ...rest } = session;
      session = agent === undefined ? rest : { ...rest, agent };
    },
    emitModeChanged: (mode) => {
      session = withCurrentClassifier({ ...session, permissionMode: mode });
      latestSessionStream().modeChanged?.(mode);
    },
    memoryJudgement: async (memoryId: string) => {
      record(`memory-judgement:${memoryId}`);
      await answerLater();
      const found = judgements.get(memoryId);
      if (found === undefined) throw new Error(`memory ${memoryId} has no judgement`);
      return found;
    },
    memoryJudgements: async (project: string) => {
      record(`memory-judgements:${project}`);
      await answerLater();
      await options.owedReadHeld;
      if (options.owedReadFailure !== undefined) throw options.owedReadFailure;
      return [...judgements.values()].filter((judgement) => judgement.owed);
    },
    markMemoryJudgementsShown: async (memoryIds: readonly string[]) => {
      record(`memory-judgements-shown:${memoryIds.join(',')}`);
      await answerLater();
      await options.markShownHeld;
      if (options.markShownFailure !== undefined) throw options.markShownFailure;
    },
    userInput: {
      fileCandidates: async () => ({ entries: [...(options.files ?? [])], truncated: false }),
      shell: async (command, include, io) => {
        record(`shell:${include ? '!' : '!!'}:${command}`);
        if (options.shell !== undefined) return options.shell(command, include, io);
        io.onOutput(`out of ${command}\n`);
        return { kind: 'exit', record: { command, exitCode: 0, output: `out of ${command}`, include } };
      },
      stopShell: async () => {
        record('shell-stop');
      },
      pendingShell: async () => options.pendingShell ?? [],
      readClipboard: async () => {
        record('clipboard-read');
        return options.clipboard ?? { kind: 'empty' };
      },
    },
    inbox: {
      add: async (delivery, text, images = [], attachMentions = false) => {
        record(`inbox:${delivery}:${text}`);
        if (attachMentions) record(`inbox-mentions:${text}`);
        if (pendingInbox().length >= INBOX_MAX_PENDING) throw Object.assign(new Error(inboxFullMessage()), { code: INBOX_FULL_CODE });
        const row = pendingRowOf(delivery, text, images);
        inboxRows.push(row);
        return { row, pending: pendingInbox() };
      },
      withdraw: async (id) => {
        record(`inbox-withdraw:${id}`);
        const row = settleInbox(id, 'withdrawn');
        return { outcome: row.state === 'delivered' ? 'already_delivered' : 'withdrawn', row, pending: pendingInbox() };
      },
      list: async () => pendingInbox(),
      successor: async (runId) => successors.get(runId),
      follow: (sessionId: string, after: number, given: (() => void) | SessionStreamHandlers, signal: AbortSignal) => {
        inboxFollowers.push({ sessionId, after });
        const handlers = typeof given === 'function' ? undefined : given;
        const changed = typeof given === 'function' ? given : () => given.changed();
        const stream = { sessionId, handlers };
        sessionStreams.push(stream);
        inboxListeners.add(changed);
        if (handlers !== undefined && options.sessionStreamHeld !== true) queueMicrotask(() => {
          if (!signal.aborted) connectSessionStream();
        });
        return new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            inboxListeners.delete(changed);
            stream.handlers = undefined;
            reject(signal.reason);
          });
        });
      },
    },
    cancel: async (runId) => {
      record(`cancel:${runId}`);
    },
    resolveApproval: async (approvalId, optionId) => {
      record(`approve:${approvalId}:${optionId}`);
    },
    resolveElicitation: async (inputId, responses) => {
      record(`elicit:${inputId}`);
      elicitationAnswers.push({ inputId, responses });
    },
    openUrl: (url, watch, onFailure) => openUrl(url, watch, onFailure, 'web'),
    openFile: (url, watch, onFailure) => {
      const place = options.fileLinksIn;
      if (place === undefined) throw new Error('this fake backend was not given a place for file links');
      const filePorts = fileLinkPortsOf(watch);
      openFileLink(url, () => fileLinkRootsOf({ cwd: session.cwd, home: place.home, additionalDirectories: session.additionalDirectories }, filePorts), filePorts, openUrl, watch, onFailure);
    },
    fileLinks: async (candidates, signal) => {
      const place = options.fileLinksIn;
      if (place === undefined) return new Map();
      const filePorts = fileLinkPortsOf(signal);
      return resolveFileLinks(candidates, await fileLinkRootsOf({ cwd: session.cwd, home: place.home, additionalDirectories: session.additionalDirectories }, filePorts), filePorts);
    },
    terminal,
    copyToClipboard: async (text) => {
      record(`copy:${text}`);
      return options.copyOutcome ?? { kind: 'copied', characters: [...text].length };
    },
    skills: async () => ({ skills: [...(options.skills ?? [])], warnings: [...(options.skillWarnings ?? [])] }),
    agents: async () => ({ agents: [...(options.agents ?? [])], warnings: [] }),
    network: async () => {
      if (options.network === undefined) throw new Error('the fake backend was given no network view');
      return options.network;
    },
    checkNetwork: async () => {
      if (options.networkCheck === undefined) throw new Error('the fake backend was given no network check');
      return options.networkCheck;
    },
    createFromTemplate: (kind, name) => createFromTemplate(templateFiles, settingsPlace().home, kind, name),
    memories: async () => memories,
    memory: async (id) => {
      const found = memories.find((memory) => memory.id === id);
      if (found === undefined) throw new Error(`memory ${id} does not exist`);
      return found;
    },
    editMemory: async (id, text) => {
      record(`memory-edit:${id}:${text}`);
      const found = memories.find((memory) => memory.id === id);
      if (found === undefined) throw new Error(`memory ${id} does not exist`);
      const updated: MemoryView = { ...found, id: `${id}-edited`, text, keptAt: found.keptAt + 1 };
      memories = [updated, ...memories.filter((memory) => memory.id !== id)];
      return updated;
    },
    acceptMemory: async (id) => {
      record(`memory-accept:${id}`);
      const found = memories.find((memory) => memory.id === id);
      if (found === undefined) throw new Error(`memory ${id} does not exist`);
      const updated: MemoryView = { ...found, state: 'active' };
      memories = memories.map((m) => (m.id === id ? updated : m));
      return updated;
    },
    rejectMemory: async (id) => {
      record(`memory-reject:${id}`);
      const found = memories.find((memory) => memory.id === id);
      if (found === undefined) throw new Error(`memory ${id} does not exist`);
      const updated: MemoryView = { ...found, state: 'rejected' };
      memories = memories.map((m) => (m.id === id ? updated : m));
      return updated;
    },
    restoreMemory: async (id) => {
      record(`memory-restore:${id}`);
      const found = memories.find((memory) => memory.id === id);
      if (found === undefined) throw new Error(`memory ${id} does not exist`);
      const updated: MemoryView = { ...found, state: 'active' };
      memories = memories.map((m) => (m.id === id ? updated : m));
      return updated;
    },
    deleteMemory: async (id) => {
      record(`memory-delete:${id}`);
      memories = memories.filter((memory) => memory.id !== id);
    },
    memoryHistory: async (id) => {
      record(`memory-history:${id}`);
      return memories.filter((memory) => memory.id === id);
    },
    inspector: async () => {
      record('inspector');
      if (options.inspectorSnapshot !== undefined) {
        return {
          ...options.inspectorSnapshot,
          memory: {
            ...options.inspectorSnapshot.memory,
            allMemories: options.inspectorSnapshot.memory.allMemories.length > 0 ? options.inspectorSnapshot.memory.allMemories : memories,
          },
        };
      }
      const empty = emptyInspectorSnapshot({
        session: {
          id: session.id,
          cwd: session.cwd,
          model: session.model,
          provider: parseCanon(session.model)?.provider ?? SCRIPTED_PROVIDER,
          permissionMode: session.permissionMode,
          sandbox: 'seatbelt',
          contextWindow: options.windows?.[session.model] ?? 128000,
        },
        now: 1,
      });
      return {
        ...empty,
        memory: { ...empty.memory, allMemories: memories },
      };
    },
    inspectorExcludeContextItem: async (request) => {
      record(`inspector-exclude:${request.callId}:${String(request.excluded)}`);
      const current = options.inspectorSnapshot ?? emptyInspectorSnapshot({ session: { id: session.id, cwd: session.cwd, model: session.model }, now: 1 });
      if (options.onInspectorControl !== undefined) {
        return options.onInspectorControl(current, request);
      }
      const evicted = new Set(current.context.evictedCallIds);
      if (request.excluded) evicted.add(request.callId);
      else evicted.delete(request.callId);
      const next: InspectorSnapshot = {
        ...current,
        context: {
          ...current.context,
          evictedCallIds: [...evicted],
          items: current.context.items.map((item) => (item.callId === request.callId ? { ...item, evicted: request.excluded } : item)),
        },
      };
      return next;
    },
    inspectorControlMemory: async (request) => {
      record(`inspector-memory-control:${request.memoryId}:${request.action}`);
      const current = options.inspectorSnapshot ?? emptyInspectorSnapshot({ session: { id: session.id, cwd: session.cwd, model: session.model }, now: 1 });
      if (options.onInspectorControl !== undefined) {
        return options.onInspectorControl(current, request);
      }
      const excluded = new Set(current.memory.sessionControls.excludedIds);
      const pinned = new Set(current.memory.sessionControls.pinnedIds);
      if (request.action === 'exclude') {
        excluded.add(request.memoryId);
        pinned.delete(request.memoryId);
      } else if (request.action === 'include') {
        excluded.delete(request.memoryId);
      } else if (request.action === 'pin') {
        pinned.add(request.memoryId);
        excluded.delete(request.memoryId);
      } else {
        pinned.delete(request.memoryId);
      }
      return {
        ...current,
        memory: {
          ...current.memory,
          sessionControls: { excludedIds: [...excluded], pinnedIds: [...pinned] },
          active: current.memory.active.map((m) =>
            m.id === request.memoryId ? { ...m, excluded: excluded.has(m.id), pinned: pinned.has(m.id) } : m,
          ),
        },
      };
    },
    inspectorSearchMemories: async (query) => {
      record(`inspector-memory-search:${query}`);
      if (options.inspectorSearchTrace !== undefined) return options.inspectorSearchTrace(query);
      const matched = memories.filter((m) => m.text.toLowerCase().includes(query.toLowerCase()));
      return {
        query,
        terms: query.trim() === '' ? [] : query.trim().split(/\s+/),
        executedAt: 1,
        latencyMs: 2,
        budgetTokens: null,
        usedTokens: matched.length * 10,
        matchCapped: false,
        touchedCap: null,
        moreAvailable: false,
        candidateCount: memories.length,
        selectedCount: matched.length,
        candidates: memories.map((m, i) => ({
          id: m.id,
          summary: m.text.slice(0, 80),
          kind: String(m.kind),
          status: m.status,
          matched: matched.includes(m),
          tier: matched.includes(m) ? 1 : 2,
          rank: i + 1,
          tokens: 10,
          decision: matched.includes(m) ? 'included' : 'excluded',
          reason: matched.includes(m) ? 'query_match' : 'no_term_match',
          pinned: false,
          sessionExcluded: false,
        })),
      };
    },
    rules: async () => rules,
    addRule: async (request) => {
      record(`rule-add:${request.target}`);
      const fact: GoverningFactView = {
        id: `rule-${rules.length + 1}`,
        kind: request.kind,
        target: request.target,
        text: request.text,
        scope: request.scope,
        validFrom: 0,
        validUntil: request.validUntil ?? null,
        retiredAt: null,
        supersedes: request.supersedes ?? [],
        enforcement: request.enforcement ?? null,
        source: { kind: 'command', at: 0 },
      };
      rules = [...rules, fact];
      return { fact, size: [], warnings: [] };
    },
    retireRule: async (id) => {
      record(`rule-retire:${id}`);
      const found = rules.find((fact) => fact.id === id);
      if (found === undefined) throw new Error(`rule ${id} does not exist`);
      const retired = { ...found, retiredAt: 1 };
      rules = rules.map((fact) => (fact.id === id ? retired : fact));
      return retired;
    },
    ignoreMarker: async (name) => {
      record(`marker-ignore:${name}`);
    },
    ruleHistory: async (id) => rules.filter((fact) => fact.id === id),
    model: async () => {
      await answerLater();
      if (options.modelPending !== undefined) await options.modelPending;
      if (options.modelFailure !== undefined) throw options.modelFailure;
      const sessionFailure = options.sessionModelFailures?.[session.model];
      if (sessionFailure !== undefined) throw sessionFailure;
      if (options.conversationModels?.includes(session.model) === true) return (await listedModels()).find((listed) => listed.id === session.model) as MomongaModelEntry;
      const capabilities = { ...capabilitiesOf({ contextWindow: options.windows?.[session.model] ?? options.contextWindow ?? 8192, ...(options.imageInput === true ? { imageInput: true, imageTokens: { pixelsPerToken: 750, maxTokens: 1600, minTokens: 1 } } : {}) }), ...toolCallingOf(session.model), ...reasoningOf(session.model) };
      return { ...listedEntryOf(session.model, capabilities, options.chain ?? [session.model]), ...savedEffortOf(session.model) };
    },
    modelOf: async (model: string) => {
      await answerLater();
      if (options.modelPending !== undefined) await options.modelPending;
      const failure = options.modelOfFailures?.[model];
      if (failure !== undefined) throw failure;
      const entry = (await listedModels()).find((listed) => listed.id === model);
      if (entry === undefined) throw new Error(`the fake gateway does not list the model ${model}`);
      return entry;
    },
    startupNotices: async () => [...(options.startupNotices ?? [])],
    startWarnings: async () => {
      clientRecordCalls.push(`start-warnings:${session.id}`);
      await options.startWarningsHeld;
      if (options.startWarningsFailure !== undefined) throw options.startWarningsFailure;
      return [...(options.startWarnings ?? [])];
    },
    markWarningsShown: async (messages: readonly string[]) => {
      clientRecordCalls.push(`warnings-shown:${session.id}:${JSON.stringify(messages)}`);
      return [...(options.warningsShown?.(messages) ?? messages)];
    },
    readImage: async (file) => {
      const image = options.images?.[file];
      if (image === undefined) throw new Error(`no such image ${file}`);
      return image;
    },
    loadHistory: async () => options.history ?? [],
    recordHistory: async (text) => {
      recorded.push(text);
    },
    plan: NO_PLAN,
    health: async () => ({
      ok: true,
      models: Object.fromEntries((options.chain ?? options.models ?? [session.model]).map((model) => [model, { ok: true, breaker: 'closed' as const }])),
      version: '0.0.0',
      apiVersion: 1,
      pid: 1,
      startedAt: '2026-11-10T00:00:00.000Z',
      state: 'running',
      activeRequests: 0,
    }),
    sandbox: async () => 'seatbelt',
    sandboxUsability: async (kind: FakeSandboxKind) => {
      record(`sandbox-usability:${kind}`);
      return { ...MAC_SANDBOX_USABILITY, ...options.sandboxUsability }[kind];
    },
    startSignInListener: async () => {
      throw new Error('the fake backend opens no sign-in listener');
    },
    signInTimers: createFakeTimers(createFakeClock(0)),
    dismissedNotices: async () => ({}),
    dismissNotice: async () => undefined,
    settings: async () => readSettingsSnapshot({ planProfiles, env: process.env, ...settingsPlace(), trusted: (options.trust?.decision ?? 'trusted') === 'trusted', signal: new AbortController().signal }),
    editSettings: (layer, operation, signal) => editSettings(settingsPlace(), layer, operation, { planProfiles, env: process.env, trusted: (options.trust?.decision ?? 'trusted') === 'trusted', lock: testKernelLock(), signal }),
    mcpServers: async () => {
      record('mcpServers');
      return options.mcpServers ?? [];
    },
    folderMcpServers: async () => {
      record('folderMcpServers');
      return options.mcpServers ?? [];
    },
    pendingProjectServer: (name) => pendingProjectServerOf({ planProfiles, ...settingsPlace(), trust: { isTrusted: async () => (options.trust?.decision ?? 'trusted') === 'trusted' }, signal: new AbortController().signal }, name),
    initInstruction: async () => FAKE_INIT_INSTRUCTION,
    close: async () => {
      record('close');
    },
  };
};
