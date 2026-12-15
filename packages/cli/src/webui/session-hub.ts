import { addPlanModel, editModelsSettings, writeTuiSetting } from '@momonga/config';
import type { ResolvedConnection } from '@momonga/config';
import { isReasoningEffort as isReasoningEffortProtocol, LOCAL_SERVER_CANDIDATES } from '@momonga/protocol';
import type { MomongaPaths } from '@momonga/foundation';
import { HOST_READ_BOUND_MS, isRecord, operationLimit, resolveLayoutLocks } from '@momonga/foundation';
import {
  DEFAULT_PERMISSION_MODE,
  agentViewWithFact,
  canDoJob,
  displayMapOf,
  isOpaqueEvent,
  reopenSessionCommand,
} from '@momonga/protocol';
import type {
  AgentAccountView,
  AgentProfileView,
  DetectedLocalServer,
  ElicitationAnswerRecord,
  ImageAttachment,
  InboxDelivery,
  InboxRowView,
  MomongaModelEntry,
  OutputStyle,
  PeerMessageDecision,
  PeerMessageView,
  PermissionMode,
  PlanAccountsResponse,
  ReasoningEffort,
  SessionForkRequest,
  SessionUndoRequest,
} from '@momonga/protocol';
import { TERMINAL_SCROLLBACK_LINES, createEmulator } from '@momonga/terminal';
import type { Emulator, TerminalAttachment } from '@momonga/terminal';
import { listingViewsOf } from '../client/gateway-client.ts';
import type { RunView, SessionView, TrustView } from '../client/views.ts';
import { addProposalOf, foundProposalOf, isLocalServer, kindOf, listedEntryOf, modelsEditOf, serverChoosesWindow, serviceModelsOf } from '../commands/models.ts';
import type { ModelsEdit } from '../commands/models.ts';
import { formatMemoryJudgement, memoryJudgementLevel, shownModelIn } from '../memory/format.ts';
import { wholeNumberWithin } from '../models-check.ts';
import { selectableModes } from '../modes.ts';
import type { CliPorts } from '../ports.ts';
import { isTerminalStatus } from '../run/follow.ts';
import type { Reopen } from '../run/resolve-session.ts';
import { describeFailure } from '../failure.ts';
import { agentAdaptedCommands, agentChoicesOfKind, agentContextPercent, agentCurrentOf, agentSlashCommands } from '../tui/agent-session.ts';
import type { FollowHandlers, StartRunOptions, TuiBackend } from '../tui/backend.ts';
import { createBackgroundSessions } from '../tui/background-sessions.ts';
import type { SessionActivity, SessionSummary } from '../tui/session-list.ts';
import { DEFAULT_SLASH_COMMANDS, sessionSlashCommands } from '../tui/commands/index.ts';
import { skillCommands } from '../tui/commands/skills.ts';
import { acceptedEffortsOf, declaredReasoning } from '../tui/effort.ts';
import { readBranch } from '../tui/git-head.ts';
import { createKeyBindings, fixedKeyBindings } from '../tui/keys/store.ts';
import type { KeyBindings } from '../tui/keys/store.ts';
import { currentOf } from '../tui/settings-screen.tsx';
import { DEFAULT_KEY_TABLE } from '../tui/keys/table.ts';
import { createFoundServers } from '../tui/models/context.ts';
import { runModelsHub } from '../tui/models/hub.ts';
import { writeStart } from '../tui/models/order.ts';
import { SAVING_PHASE, windowProblem, windowPrompt } from '../tui/models/texts.ts';
import { createPlanFlows } from '../tui/plan-flows.ts';
import type { AddModelWay, PlanFlows } from '../tui/plan-flows.ts';
import type { CaptureOutcome, CaptureRequest, LoadingHint, Loaded, OverlayPorts, PickChoice, PickRequest, PickUpdate, TextRequest, WaitingHandlers, WaitingView } from '../tui/picker.tsx';
import { askTrustItems } from '../tui/project-items.ts';
import { parseUserQuestions } from '../tui/question-flow.ts';
import { createAgentViews, endStateOf } from '../tui/screen/agent-views.ts';
import type { AgentViews } from '../tui/screen/agent-views.ts';
import { suggestionAskOf } from '../tui/suggestion.ts';
import type { SuggestionRunEnd } from '../tui/suggestion.ts';
import {
  applyAcpAccountRow,
  applyPlanCatalog,
  applyProviderError,
  applyServiceModels,
  buildModelDropUpProviders,
  entriesOwnedByProvider,
  hasModelProviders,
  initialModelDropUpProviderIndex,
  insertAcpDropUpProvider,
  unkeyedListableLocalAddresses,
} from '../tui/screen/model-drop-up.ts';
import type { ModelDropUpAction, ModelDropUpProvider } from '../tui/screen/model-drop-up.ts';
import type { SelectLine } from '../tui/select.tsx';
import { createTranscriptStore } from '../tui/screen/store.ts';
import type { TranscriptStore } from '../tui/screen/store.ts';
import { isThemeId } from '../tui/screen/theme.ts';
import type { ThemeId } from '../tui/screen/theme.ts';
import type { NotifyMode } from '../tui/screen/notify.ts';
import type { AutoModePort, ShellPort, SlashCommand, SlashContext, WebUiPort } from '../tui/slash.ts';
import { createSlashRegistry, modeToastText, namesOf, parseSlash } from '../tui/slash.ts';
import {
  appendEntry,
  foldChildEvent,
  foldLiveEvent,
  foldReplayedEvent,
  foldSessionRecord,
  runCreated,
  runLeft,
  runStarting,
  sessionTokens,
  subagentEnded,
  subagentStarted,
  toggleThought,
} from '../tui/transcript.ts';
import type { Entry } from '../tui/transcript.ts';
import type { UpdateStatusSource } from '../tui/update-status.ts';
import { shellEnded, shellFailed, shellOutput, shellStarted } from '../tui/user-shell.ts';
import type { RunningShell } from '../tui/user-shell.ts';
import type {
  WebUiEvent,
  WebUiModelDropdown,
  WebUiModelDropdownProvider,
  WebUiOverlayState,
  WebUiPanel,
  WebUiSlashCommandInfo,
  WebUiSnapshot,
  WebUiTerminalState,
} from './types.ts';

type PendingOverlay =
  | {
      readonly id: string;
      readonly kind: 'choose';
      readonly request: PickRequest;
      highlight: number;
      rows: PickRequest['rows'];
      lines: readonly string[];
      altLabel: string | undefined;
      unwatch?: () => void;
      resolve(choice: PickChoice | undefined): void;
    }
  | {
      readonly id: string;
      readonly kind: 'text';
      readonly request: TextRequest;
      error?: string;
      resolve(text: string | undefined): void;
    }
  | {
      readonly id: string;
      readonly kind: 'waiting';
      readonly view: WaitingView;
      readonly handlers: WaitingHandlers;
      delivered: boolean;
    }
  | {
      readonly id: string;
      readonly kind: 'loading';
      readonly title: string;
      readonly line?: string;
      readonly cancellable: boolean;
      cancel(): void;
    }
  | {
      readonly id: string;
      readonly kind: 'capture';
      readonly request: CaptureRequest;
      problem?: string;
      resolve(outcome: CaptureOutcome | undefined): void;
    };

export type WebUiSessionHubOptions = {
  readonly ports: CliPorts;
  readonly paths: MomongaPaths;
  readonly backend: TuiBackend;
  readonly shell: ShellPort;
  readonly autoMode: AutoModePort;
  readonly attachExisting?: boolean;
  readonly reopen?: Reopen;
  readonly initialModel?: string;
  readonly initialPermissionMode?: PermissionMode;
  readonly initialEffort?: ReasoningEffort;
  readonly webuiPort?: WebUiPort;
  readonly updateStatus?: UpdateStatusSource;
  readonly onExternalNotice?: (text: string) => void;
};

const DEFAULT_TERMINAL_COLS = 100;
const DEFAULT_TERMINAL_ROWS = 28;
const SNAPSHOT_THROTTLE_WAIT = 40;

const connectionDraftOf = (connection: ResolvedConnection): Record<string, unknown> => ({
  adapter: connection.adapter,
  ...(connection.baseUrl === undefined ? {} : { baseUrl: connection.baseUrl }),
  provider: connection.provider,
  ...(connection.apiKeyEnv === undefined ? {} : { apiKeyEnv: connection.apiKeyEnv }),
  ...(connection.apiKeySecret === undefined ? {} : { apiKeySecret: connection.apiKeySecret }),
});

const selectLineText = (line: SelectLine): string => (typeof line === 'string' ? line : line.text);

const effortOf = (value: string | undefined): ReasoningEffort | undefined =>
  value !== undefined && isReasoningEffortProtocol(value) ? value : undefined;

const emulatorLinesOf = (emulator: Emulator): string[] => {
  const count = emulator.lineCount();
  const top = emulator.screenTop();
  const { rows } = emulator.size();
  const start = Math.max(0, Math.min(top, count - rows));
  const out: string[] = [];
  for (let i = start; i < count; i += 1) {
    const line = emulator.line(i);
    if (line === undefined) continue;
    let text = '';
    for (const cell of line.cells) {
      if (cell.width === 0) continue;
      text += cell.chars === '' ? ' ' : cell.chars;
    }
    out.push(text.replace(/\s+$/, ''));
  }
  return out;
};

export type WebUiSessionHub = {
  boot(): Promise<void>;
  syncFromBackend(): Promise<void>;
  notifyExternalRun(runId: string): void;
  notifySessionChanged(): void;
  snapshot(): WebUiSnapshot;
  subscribe(listener: (event: WebUiEvent) => void): () => void;
  decideTrust(decision: 'trusted' | 'untrusted'): Promise<WebUiSnapshot>;
  reviewTrustItems(): Promise<void>;
  submitPrompt(text: string, images?: readonly ImageAttachment[], delivery?: InboxDelivery): Promise<void>;
  runSlash(input: string): Promise<void>;
  cancelRun(): Promise<void>;
  compact(instructions?: string): Promise<void>;
  withdrawInbox(id: string): Promise<void>;
  selectAgent(runId: string | null): void;
  history(): Promise<readonly string[]>;
  syncBackgroundSessions(listed: readonly SessionSummary[]): void;
  sessionActivity(): Readonly<Record<string, SessionActivity>>;
  resolveApproval(approvalId: string, optionId: string): Promise<void>;
  resolveElicitation(inputId: string, responses: Readonly<Record<string, ElicitationAnswerRecord>>): Promise<void>;
  resolveOverlay(
    overlayId: string,
    answer: { index?: number; alt?: boolean; text?: string; cancel?: boolean; keySpec?: string; remove?: boolean },
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  toggleThoughtEntry(itemId: string): void;
  setMode(mode: PermissionMode): Promise<void>;
  setAgentMode(mode: string): Promise<void>;
  setModel(model: string, effort?: ReasoningEffort): Promise<void>;
  setEffort(effort: string | null): Promise<void>;
  setOutputStyle(style: OutputStyle | null): Promise<void>;
  addModelWay(way: AddModelWay): Promise<void>;
  openModelSettings(): Promise<void>;
  modelDropdown(): Promise<WebUiModelDropdown>;
  isInteractiveModelDropdownAction(actionId: string): boolean;
  runModelDropdownAction(actionId: string): Promise<void>;
  newSession(): Promise<void>;
  resumeSession(id: string): Promise<void>;
  renameSession(name: string | null): Promise<void>;
  undoSession(request: SessionUndoRequest): Promise<unknown>;
  forkSession(request: SessionForkRequest): Promise<unknown>;
  sendSessionMessage(to: string, text: string, delivery?: InboxDelivery): Promise<unknown>;
  resolvePeerMessage(messageId: string, decision: PeerMessageDecision): Promise<unknown>;
  runUserShell(command: string, include: boolean): Promise<void>;
  stopUserShell(): Promise<void>;
  refreshDisplaySettings(): Promise<void>;
  openTerminal(cols?: number, rows?: number): Promise<WebUiTerminalState>;
  closeTerminal(): Promise<WebUiTerminalState>;
  writeTerminal(data: string): void;
  resizeTerminal(cols: number, rows: number): void;
  navigate(panel: WebUiPanel, tab?: string): void;
  dispose(): void;
};

export const createWebUiSessionHub = (options: WebUiSessionHubOptions): WebUiSessionHub => {
  const { ports, paths, backend, shell, autoMode } = options;
  const store: TranscriptStore = createTranscriptStore();
  const found = createFoundServers();
  let agentViews: AgentViews = createAgentViews(backend.planProfiles);
  let unwatchAgentViews: (() => void) | undefined;
  const listeners = new Set<(event: WebUiEvent) => void>();
  const keyBindings: KeyBindings =
    ports.files !== undefined && paths.keybindingsFile !== undefined
      ? createKeyBindings({
          file: paths.keybindingsFile,
          shownFile: paths.keybindingsFile,
          style: ports.platform === 'darwin' ? 'macos' : 'standard',
          files: {
            stat: async (file) => ((await ports.files.exists(file)) ? ports.files.stat(file) : undefined),
            read: (file) => ports.files.readText(file),
            write: (file, text, mode) => ports.files.writeTextAtomically(file, text, mode),
          },
        })
      : fixedKeyBindings(DEFAULT_KEY_TABLE);

  let disposed = false;
  let currentTheme: ThemeId = 'auto';
  let notifyMode: NotifyMode = 'off';
  let a11yState = { screenReader: false, reducedMotion: false };
  let promptSuggestionsEnabled = true;
  let cachedSkillCommands: readonly SlashCommand[] = [];
  let inboxItems: readonly InboxRowView[] = [];
  let heldPeerMessages: readonly PeerMessageView[] = [];
  let backgroundActivity: Readonly<Record<string, SessionActivity>> = {};
  let trustView: TrustView | undefined;
  let pendingTrustItems = 0;
  let sessionView: SessionView | undefined;
  let activeRunId: string | undefined;
  let busy = false;
  let suggestion: string | null = null;
  let shellRunning = false;
  let shellStartedAt: number | undefined;
  let currentOverlay: PendingOverlay | undefined;
  let availableEfforts: readonly ReasoningEffort[] = [];
  let modelDisplayMap: ReadonlyMap<string, string> = new Map();
  let modelContextWindows: ReadonlyMap<string, number> = new Map();
  let gitBranch: string | undefined;
  const modelDropdownActions = new Map<string, ModelDropUpAction>();
  let runAbort: AbortController | undefined;
  let sessionInboxAbort: AbortController | undefined;
  let snapshotTimer: unknown = undefined;
  let snapshotDirty = false;
  let emulator: Emulator | undefined;
  let terminalAttachment: TerminalAttachment | undefined;
  let terminalOpen = false;
  let terminalCols = DEFAULT_TERMINAL_COLS;
  let terminalRows = DEFAULT_TERMINAL_ROWS;
  let terminalNotices: string | undefined;
  let terminalBytesQueue: Promise<void> = Promise.resolve();
  const seenRunIds = new Set<string>();

  const resetAgentViews = (): void => {
    unwatchAgentViews?.();
    agentViews = createAgentViews(backend.planProfiles);
    unwatchAgentViews = agentViews.subscribe(() => scheduleSnapshot());
  };
  unwatchAgentViews = agentViews.subscribe(() => scheduleSnapshot());

  const unsubscribeUpdateStatus = options.updateStatus?.subscribe(() => scheduleSnapshot());

  const backgroundSessions = createBackgroundSessions({
    planProfiles: backend.planProfiles,
    follow: (runId, handlers, signal) => backend.follow(runId, handlers, signal),
    successor: (runId) => backend.inbox.successor(runId),
    now: () => ports.clock.now(),
    onChange: (states) => {
      const next: Record<string, SessionActivity> = {};
      for (const [sid, state] of states) next[sid] = state.activity;
      backgroundActivity = next;
      emit({ type: 'sessions.changed' });
      scheduleSnapshot();
    },
    onNotice: (notice) => {
      if (notice.kind === 'waiting') emitToast(`Background session waiting: ${notice.heading}`);
      else if (notice.kind === 'done') emitToast('Background session finished.');
      else emitToast(`Background session failed: ${notice.reason ?? 'error'}`);
    },
    onSessionSettled: () => emit({ type: 'sessions.changed' }),
    onError: () => undefined,
  });

  const emit = (event: WebUiEvent): void => {
    if (disposed) return;
    for (const listener of [...listeners]) listener(event);
  };

  const emitToast = (text: string): void => {
    emit({ type: 'toast', text });
  };

  const scheduleSnapshot = (): void => {
    if (disposed) return;
    if (snapshotTimer !== undefined) {
      snapshotDirty = true;
      return;
    }
    emit({ type: 'snapshot', state: buildSnapshot() });
    snapshotTimer = ports.timers.setTimeout(() => {
      snapshotTimer = undefined;
      if (snapshotDirty && !disposed) {
        snapshotDirty = false;
        emit({ type: 'snapshot', state: buildSnapshot() });
      }
    }, SNAPSHOT_THROTTLE_WAIT);
  };

  const flushSnapshotNow = (): void => {
    if (snapshotTimer !== undefined) {
      ports.timers.clearTimeout(snapshotTimer);
      snapshotTimer = undefined;
    }
    snapshotDirty = false;
    emit({ type: 'snapshot', state: buildSnapshot() });
  };

  const refreshBranch = async (): Promise<void> => {
    if (backend.gitHeadFiles === undefined) return;
    gitBranch = await readBranch(backend.cwd, backend.gitHeadFiles).catch(() => undefined);
  };

  const refreshModelsMetadata = async (): Promise<void> => {
    try {
      const models = await backend.models();
      modelDisplayMap = displayMapOf(listingViewsOf(models));
      const windows = new Map<string, number>();
      for (const entry of models) {
        const caps: unknown = entry.capabilities;
        if (typeof caps === 'object' && caps !== null && 'contextWindow' in caps && typeof caps.contextWindow === 'number') {
          windows.set(entry.id, caps.contextWindow);
        }
      }
      modelContextWindows = windows;
      if (sessionView !== undefined) {
        const declared = declaredReasoning(models, sessionView.model);
        availableEfforts = declared.known ? acceptedEffortsOf(declared) : [];
      }
    } catch {
      // Gateway may not have models ready yet
    }
  };

  const shownModel = (modelId: string): string => modelDisplayMap.get(modelId) ?? modelId;

  const currentMode = (): PermissionMode => sessionView?.permissionMode ?? options.initialPermissionMode ?? DEFAULT_PERMISSION_MODE;
  const currentBypassAllowed = (): boolean => sessionView?.bypassAllowed ?? false;

  const buildTerminalState = (): WebUiTerminalState => ({
    open: terminalOpen,
    cols: terminalCols,
    rows: terminalRows,
    lines: emulator === undefined ? [] : emulatorLinesOf(emulator),
    ...(terminalNotices === undefined ? {} : { notices: terminalNotices }),
  });

  const buildOverlayState = (): WebUiOverlayState | undefined => {
    if (currentOverlay === undefined) return undefined;
    switch (currentOverlay.kind) {
      case 'choose':
        return {
          id: currentOverlay.id,
          kind: 'choose',
          title: currentOverlay.request.title ?? 'Select an option',
          lines: currentOverlay.lines,
          rows: currentOverlay.rows.map((row, index) => ({
            index,
            label: row.label,
            ...(row.description === undefined ? {} : { detail: row.description }),
            ...(row.disabled === undefined ? {} : { disabled: row.disabled }),
            ...(row.separator === true ? { separator: true } : {}),
          })),
          highlight: currentOverlay.highlight,
          filter: currentOverlay.request.filter ?? currentOverlay.rows.length >= 10,
          ...(currentOverlay.altLabel === undefined ? {} : { altLabel: currentOverlay.altLabel }),
        };
      case 'text':
        return {
          id: currentOverlay.id,
          kind: 'text',
          title: currentOverlay.request.title,
          lines: currentOverlay.request.lines ?? [],
          initial: currentOverlay.request.initial ?? '',
          hidden: currentOverlay.request.hidden === true,
          structured: currentOverlay.request.structured === true,
          ...(currentOverlay.error === undefined ? {} : { error: currentOverlay.error }),
        };
      case 'waiting':
        return {
          id: currentOverlay.id,
          kind: 'waiting',
          title: currentOverlay.view.title,
          lines: currentOverlay.view.lines,
          url: currentOverlay.view.url.toString(),
          state: currentOverlay.view.state,
          delivered: currentOverlay.delivered,
        };
      case 'loading':
        return {
          id: currentOverlay.id,
          kind: 'loading',
          title: currentOverlay.title,
          ...(currentOverlay.line === undefined ? {} : { line: currentOverlay.line }),
          cancellable: currentOverlay.cancellable,
        };
      case 'capture':
        return {
          id: currentOverlay.id,
          kind: 'capture',
          title: currentOverlay.request.title,
          ...(currentOverlay.problem === undefined ? {} : { problem: currentOverlay.problem }),
        };
    }
  };

  const buildElicitationState = (targetStore: TranscriptStore): WebUiSnapshot['elicitation'] => {
    const pending = targetStore.state().elicitation;
    if (pending === undefined) return undefined;
    const req = pending.flow.requests[pending.flow.index];
    const parsedQuestions = parseUserQuestions(pending.server, pending.flow.requests);
    return {
      inputId: pending.inputId,
      callId: pending.callId,
      server: pending.server,
      submitted: pending.submitted,
      title: `${pending.server}: ${req?.message ?? 'Input required'}`,
      requests: pending.flow.fields.map((field) => ({
        key: field.name,
        kind: field.kind,
        label: field.title,
        ...(field.description === undefined ? {} : { description: field.description }),
        required: field.required,
        ...(field.options.length > 0
          ? { options: field.options.map((opt) => ({ value: opt.value, label: opt.label })) }
          : {}),
        ...(req?.mode === 'url' ? { url: req.url } : {}),
      })),
      ...(parsedQuestions === undefined
        ? {}
        : {
            userQuestions: parsedQuestions.map((q) => ({
              key: q.key,
              ...(q.meta.header ? { header: q.meta.header } : {}),
              question: q.question,
              multiSelect: q.meta.multiSelect,
              options: q.meta.options.map((opt) => ({
                label: opt.label,
                ...(opt.description === undefined ? {} : { description: opt.description }),
              })),
              ...(q.meta.otherLabel ? { otherLabel: q.meta.otherLabel } : {}),
            })),
          }),
    };
  };

  const slashInfoOf = (cmd: SlashCommand): WebUiSlashCommandInfo => ({
    name: cmd.name,
    ...(cmd.otherNames === undefined ? {} : { otherNames: cmd.otherNames }),
    description: cmd.description,
    ...(cmd.usage === undefined ? {} : { usage: cmd.usage }),
    ...(cmd.subcommands === undefined
      ? {}
      : {
          subcommands: cmd.subcommands.map((sub) => ({
            name: sub.name,
            description: sub.description,
            ...(sub.usage === undefined ? {} : { usage: sub.usage }),
          })),
        }),
    ...(cmd.needsSession === undefined ? {} : { needsSession: cmd.needsSession }),
  });

  const clearOverlay = (overlayId?: string): void => {
    if (currentOverlay === undefined) return;
    if (overlayId !== undefined && currentOverlay.id !== overlayId) return;
    if (currentOverlay.kind === 'choose') currentOverlay.unwatch?.();
    currentOverlay = undefined;
    flushSnapshotNow();
  };

  const overlays: OverlayPorts = {
    pick: async (request) => {
      const chosen = await overlays.choose(request);
      return chosen?.index;
    },
    choose: (request) =>
      new Promise<PickChoice | undefined>((resolve) => {
        if (disposed) {
          resolve(undefined);
          return;
        }
        const id = ports.uuid();
        const entry: Extract<PendingOverlay, { kind: 'choose' }> = {
          id,
          kind: 'choose',
          request,
          highlight: request.initial ?? 0,
          rows: request.rows,
          lines: (request.lines ?? []).map(selectLineText),
          altLabel: request.alt?.label,
          resolve: (choice) => {
            clearOverlay(id);
            resolve(choice);
          },
        };
        if (request.watch !== undefined) {
          entry.unwatch = request.watch((update: PickUpdate) => {
            if (currentOverlay?.id !== id || currentOverlay.kind !== 'choose') return;
            currentOverlay.rows = update.rows;
            if (update.lines !== undefined) currentOverlay.lines = update.lines.map(selectLineText);
            currentOverlay.highlight = update.highlight;
            if ('alt' in update) currentOverlay.altLabel = update.alt?.label;
            flushSnapshotNow();
          });
        }
        currentOverlay = entry;
        flushSnapshotNow();
      }),
    captureKey: (request) =>
      new Promise<CaptureOutcome | undefined>((resolve) => {
        if (disposed) {
          resolve(undefined);
          return;
        }
        const id = ports.uuid();
        currentOverlay = {
          id,
          kind: 'capture',
          request,
          resolve: (outcome) => {
            clearOverlay(id);
            resolve(outcome);
          },
        };
        flushSnapshotNow();
      }),
    promptText: (request) =>
      new Promise<string | undefined>((resolve) => {
        if (disposed) {
          resolve(undefined);
          return;
        }
        const id = ports.uuid();
        currentOverlay = {
          id,
          kind: 'text',
          request,
          resolve: (value) => {
            clearOverlay(id);
            resolve(value);
          },
        };
        flushSnapshotNow();
      }),
    waiting: (view, handlers) => {
      const id = ports.uuid();
      currentOverlay = { id, kind: 'waiting', view, handlers, delivered: false };
      flushSnapshotNow();
    },
    closeWaiting: () => {
      if (currentOverlay?.kind === 'waiting') clearOverlay(currentOverlay.id);
    },
    delivered: () => {
      if (currentOverlay?.kind === 'waiting') {
        currentOverlay.delivered = true;
        flushSnapshotNow();
      }
    },
    loading: async <T>(title: string, read: () => Promise<T>, hint: LoadingHint): Promise<Loaded<T>> => {
      const id = ports.uuid();
      let cancelled = false;
      let cancelWaiter: (() => void) | undefined;
      const cancelPromise = new Promise<'cancelled'>((resolve) => {
        cancelWaiter = () => {
          cancelled = true;
          resolve('cancelled');
        };
      });
      currentOverlay = {
        id,
        kind: 'loading',
        title,
        cancellable: hint === 'readingAndCancel',
        cancel: () => cancelWaiter?.(),
      };
      flushSnapshotNow();
      try {
        const result = await Promise.race([
          read().then((value): Loaded<T> => ({ kind: 'read', value })),
          cancelPromise.then((): Loaded<T> => ({ kind: 'cancelled' })),
        ]);
        return cancelled ? { kind: 'cancelled' } : result;
      } finally {
        clearOverlay(id);
      }
    },
    read: async <T>(read: () => Promise<T>): Promise<Loaded<T>> => ({ kind: 'read', value: await read() }),
    closeScreen: () => {
      if (currentOverlay !== undefined) {
        if (currentOverlay.kind === 'choose' || currentOverlay.kind === 'text' || currentOverlay.kind === 'capture') currentOverlay.resolve(undefined);
        else if (currentOverlay.kind === 'waiting') currentOverlay.handlers.cancel();
        else if (currentOverlay.kind === 'loading') currentOverlay.cancel();
        clearOverlay();
      }
    },
  };

  const appendInfo = (text: string): void => {
    appendEntry(store, { kind: 'info', text });
    flushSnapshotNow();
  };

  const appendError = (text: string): void => {
    appendEntry(store, { kind: 'error', text });
    flushSnapshotNow();
  };

  const followHandlersOf = (runId: string, replay: boolean): FollowHandlers => {
    let firstSeq: number | undefined;
    const folding = {
      phase: (step: () => void) => step(),
      entries: (step: () => void) => step(),
    };
    return {
      onEvent: (frame) => {
        const event = frame.data;
        if (isOpaqueEvent(event)) return;
        if (firstSeq === undefined && 'seq' in event) firstSeq = event.seq;
        if (replay) {
          foldReplayedEvent(store, event, firstSeq, (record) => {
            appendEntry(store, { kind: 'info', text: `$ ${record.command}\n${record.output}`, tone: 'output' });
          }, folding);
        } else {
          foldLiveEvent(store, event, firstSeq, folding);
        }
        if (event.type === 'run.status' && isTerminalStatus(event.to)) {
          if (activeRunId === runId) {
            busy = false;
            runLeft(store);
          }
        }
        scheduleSnapshot();
      },
      onChildEvent: (frame, agent) => {
        const event = frame.data;
        if (isOpaqueEvent(event)) return;
        foldChildEvent(store, event, agent, folding.entries);
        try {
          agentViews.event(event);
        } catch {
          // Historical replayed child may not have an active AgentView
        }
        scheduleSnapshot();
      },
      onChildStarted: (agent, childRunId, backlog, model, effort) => {
        subagentStarted(store, agent, childRunId, ports.clock.now());
        if (!replay) {
          agentViews.started(agent, childRunId, backlog, model, effort);
        }
        scheduleSnapshot();
      },
      onChildEnded: (_agent, childRunId, end) => {
        subagentEnded(store, childRunId);
        try {
          agentViews.ended(childRunId, end);
        } catch {
          // Historical replayed child may not have an active AgentView
        }
        scheduleSnapshot();
      },
      onReconnecting: () => {
        emitToast('Reconnecting to daemon...');
      },
      onDaemonStopping: () => {
        appendEntry(store, { kind: 'notice', level: 'info', text: 'The daemon is stopping.' });
        flushSnapshotNow();
      },
    };
  };

  const followLiveRun = async (runId: string): Promise<void> => {
    if (seenRunIds.has(runId) && busy && activeRunId === runId) return;
    seenRunIds.add(runId);
    activeRunId = runId;
    busy = true;
    runAbort?.abort();
    const controller = new AbortController();
    runAbort = controller;
    flushSnapshotNow();
    try {
      const finished = await backend.follow(runId, followHandlersOf(runId, false), controller.signal);
      if (controller.signal.aborted || disposed) return;
      activeRunId = finished.id;
      busy = false;
      runLeft(store);
      if (finished.status === 'FAILED' && finished.error !== undefined) {
        appendError(finished.error.message);
      } else if (finished.status === 'CANCELLED') {
        appendEntry(store, { kind: 'notice', level: 'info', text: 'Run cancelled.' });
      }
      sessionView = await backend.session().catch(() => sessionView);
      await Promise.all([refreshModelsMetadata(), refreshInbox(), refreshPeerMessages()]);
      const runEnd: SuggestionRunEnd =
        finished.status === 'COMPLETED' ? 'completed' : finished.status === 'FAILED' ? 'failed' : finished.status === 'CANCELLED' ? 'cancelled' : 'stopped';
      suggestion = suggestionAskOf({
        enabled: promptSuggestionsEnabled,
        screenReader: a11yState.screenReader,
        runEnd,
        compaction: false,
        draft: '',
        queued: inboxItems.length,
        mode: currentMode(),
      })
        ? await backend.suggest(finished.id, controller.signal).catch(() => null)
        : null;
      flushSnapshotNow();
      emit({ type: 'sessions.changed' });
    } catch (error) {
      if (!controller.signal.aborted && !disposed) {
        busy = false;
        runLeft(store);
        appendError(describeFailure(error));
        flushSnapshotNow();
      }
    }
  };

  const refreshSkills = async (): Promise<void> => {
    const listed = await backend.skills?.().catch(() => ({ skills: [] }));
    const taken = new Set(slashRegistry.list().flatMap(namesOf));
    cachedSkillCommands = listed === undefined ? [] : skillCommands(listed.skills, taken).commands;
  };

  const refreshInbox = async (): Promise<void> => {
    inboxItems = await backend.inbox.list().catch(() => []);
  };

  const refreshPeerMessages = async (): Promise<void> => {
    heldPeerMessages = (await backend.peerMessages?.('held').catch(() => [])) ?? [];
  };

  const refreshDisplaySettings = async (): Promise<void> => {
    const snap = await backend.settings?.().catch(() => undefined);
    if (snap === undefined || !Array.isArray(snap.layers) || !isRecord(snap.defaults)) return;
    const themeVal = currentOf(snap, ['tui', 'theme']).value;
    if (typeof themeVal === 'string' && isThemeId(themeVal)) currentTheme = themeVal;
    const notifyVal = currentOf(snap, ['tui', 'notify']).value;
    if (notifyVal === 'auto' || notifyVal === 'bell' || notifyVal === 'off') notifyMode = notifyVal;
    const srVal = currentOf(snap, ['tui', 'screenReader']).value;
    const rmVal = currentOf(snap, ['tui', 'reducedMotion']).value;
    if (typeof srVal === 'boolean' || typeof rmVal === 'boolean') {
      a11yState = {
        screenReader: typeof srVal === 'boolean' ? srVal : a11yState.screenReader,
        reducedMotion: typeof rmVal === 'boolean' ? rmVal : a11yState.reducedMotion,
      };
    }
    const psVal = currentOf(snap, ['tui', 'promptSuggestions']).value;
    if (typeof psVal === 'boolean') promptSuggestionsEnabled = psVal;
  };

  const replayCurrentSession = async (): Promise<void> => {
    runAbort?.abort();
    store.reset();
    resetAgentViews();
    seenRunIds.clear();
    inboxItems = [];
    heldPeerMessages = [];
    activeRunId = undefined;
    busy = false;
    suggestion = null;
    if (sessionView === undefined) {
      flushSnapshotNow();
      return;
    }
    await Promise.all([refreshModelsMetadata(), refreshInbox(), refreshPeerMessages(), refreshSkills()]);
    const runs = await backend.runs().catch(() => []);
    let runningRun: RunView | undefined;
    for (const run of runs) {
      if (run.parentRunId !== null) continue;
      seenRunIds.add(run.id);
      if (isTerminalStatus(run.status)) {
        await backend.follow(run.id, followHandlersOf(run.id, true), undefined, { coalesce: 'deltas', knownTerminalRun: run }).catch(() => undefined);
      } else {
        runningRun = run;
      }
    }
    if (runningRun !== undefined) {
      runCreated(store, runningRun.id, runningRun.createdAt);
      void followLiveRun(runningRun.id);
    }
    flushSnapshotNow();
  };

  const startSessionEventsWatcher = (): void => {
    sessionInboxAbort?.abort();
    if (sessionView === undefined) return;
    const controller = new AbortController();
    sessionInboxAbort = controller;
    void backend.inbox
      .follow(
        sessionView.id,
        sessionView.lastEventId,
        {
          opened: () => undefined,
          changed: () => {
            void refreshInbox().then(flushSnapshotNow);
          },
          memoryJudged: (memoryId) => {
            void backend
              .memoryJudgement?.(memoryId)
              .then((judgement) => {
                if (judgement === undefined || disposed) return;
                appendEntry(store, {
                  kind: 'notice',
                  level: memoryJudgementLevel(judgement),
                  text: formatMemoryJudgement(judgement, shownModelIn(modelDisplayMap)),
                });
                flushSnapshotNow();
                void backend.markMemoryJudgementsShown?.([memoryId]).catch(() => undefined);
              })
              .catch(() => undefined);
          },
          peerMessageHeld: () => {
            void refreshPeerMessages().then(() => {
              emitToast('New peer message awaiting approval.');
              flushSnapshotNow();
            });
          },
          peerMessageResolved: () => {
            void refreshPeerMessages().then(flushSnapshotNow);
          },
          sessionRecord: (event) => {
            foldSessionRecord(store, event);
            scheduleSnapshot();
          },
          agentState: (fact) => {
            if (sessionView !== undefined && sessionView.agent !== undefined) {
              sessionView = { ...sessionView, agent: agentViewWithFact(sessionView.agent, fact) };
              flushSnapshotNow();
            }
          },
          sessionUpdated: (patch) => {
            if (sessionView !== undefined) {
              sessionView = { ...sessionView, ...patch };
              flushSnapshotNow();
              emit({ type: 'sessions.changed' });
            }
          },
          modeChanged: (nextMode) => {
            if (sessionView !== undefined) {
              sessionView = { ...sessionView, permissionMode: nextMode };
              flushSnapshotNow();
            }
          },
        },
        controller.signal,
      )
      .catch(() => undefined);
  };

  const ensureActiveSession = async (): Promise<SessionView> => {
    if (sessionView !== undefined) return sessionView;
    const opened =
      options.reopen === undefined
        ? await backend.openSession(options.initialModel, options.initialPermissionMode, options.initialEffort)
        : options.reopen.kind === 'id'
          ? await backend.resumeSession(options.reopen.id)
          : await backend.continueSession();
    sessionView = opened;
    await replayCurrentSession();
    startSessionEventsWatcher();
    return opened;
  };

  const refreshTrust = async (): Promise<void> => {
    await backend.boot();
    trustView = await backend.trust();
    if (trustView.decision === 'trusted') {
      const items = await backend.trustItems().catch(() => undefined);
      pendingTrustItems = items?.items.length ?? 0;
    } else {
      pendingTrustItems = 0;
    }
  };

  const syncFromBackend = async (): Promise<void> => {
    await Promise.all([refreshTrust(), refreshBranch()]);
    if (trustView?.decision !== 'trusted' && trustView?.decision !== 'untrusted') {
      flushSnapshotNow();
      return;
    }
    try {
      sessionView = await backend.session();
      await replayCurrentSession();
      startSessionEventsWatcher();
    } catch {
      await ensureActiveSession();
    }
  };

  const refreshConnection = async (): Promise<void> => {
    await refreshModelsMetadata();
    flushSnapshotNow();
  };

  const waitOverlay = async <T>(phase: string, work: (signal: AbortSignal, updatePhase?: (phase: string) => void) => Promise<T>): Promise<T> => {
    const controller = new AbortController();
    const loaded = await overlays.loading(phase, () => work(controller.signal), 'readingAndCancel');
    if (loaded.kind === 'cancelled') {
      controller.abort();
      throw new Error('Cancelled');
    }
    return loaded.value;
  };

  const buildFlows = (): PlanFlows =>
    createPlanFlows({
      ...overlays,
      backend,
      info: appendInfo,
      failed: appendError,
      warn: (text) => {
        appendEntry(store, { kind: 'notice', level: 'warning', text });
        flushSnapshotNow();
      },
      toast: emitToast,
      connected: async (nextModel) => {
        if (sessionView === undefined) {
          sessionView = await backend.openSession(nextModel, options.initialPermissionMode, options.initialEffort);
          await replayCurrentSession();
          startSessionEventsWatcher();
        } else {
          sessionView = await backend.setModel(nextModel);
          await refreshModelsMetadata();
          flushSnapshotNow();
        }
      },
      switchedThen: async (nextModel, nextEffort, then) => {
        await setModelInternal(nextModel, nextEffort);
        await then();
      },
      effort: () => effortOf(sessionView?.effort),
      setEffort: setEffortInternal,
      shownModel,
      timers: ports.timers,
      refreshConnection,
      signedIn: refreshConnection,
      found,
      model: () => sessionView?.model,
      wait: waitOverlay,
      cancellable: async <T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> => work(new AbortController().signal),
      invitationAnswered: () => undefined,
      untilNextKey: () => new AbortController().signal,
    });

  const setModeInternal = async (mode: PermissionMode): Promise<void> => {
    const view = await ensureActiveSession();
    sessionView = view.permissionMode === mode ? view : await backend.setMode(mode);
    emitToast(modeToastText(mode));
    flushSnapshotNow();
  };

  const setModelInternal = async (model: string, effort?: ReasoningEffort): Promise<void> => {
    if (sessionView === undefined) {
      sessionView = await backend.openSession(model, options.initialPermissionMode, effort ?? options.initialEffort);
      await replayCurrentSession();
      startSessionEventsWatcher();
      return;
    }
    sessionView = await backend.setModel(model, effort);
    await refreshModelsMetadata();
    emitToast(`model: ${shownModel(sessionView.model)}`);
    flushSnapshotNow();
  };

  const setEffortInternal = async (effort: string | null): Promise<void> => {
    await ensureActiveSession();
    sessionView = await backend.setEffort(effort);
    flushSnapshotNow();
  };

  const setAgentModeInternal = async (mode: string): Promise<void> => {
    await ensureActiveSession();
    sessionView = await backend.setAgentMode(mode);
    flushSnapshotNow();
  };

  const flows = buildFlows();
  const baseCommands = sessionSlashCommands(DEFAULT_SLASH_COMMANDS, flows);
  const slashRegistry = createSlashRegistry(baseCommands);

  const visibleCommands = (): readonly SlashCommand[] => {
    const taken = new Set(slashRegistry.list().flatMap(namesOf));
    const agentAdded = agentSlashCommands(sessionView?.agent, taken).commands;
    return agentAdaptedCommands([...slashRegistry.list(), ...cachedSkillCommands, ...agentAdded], sessionView?.agent);
  };

  const webBackend: TuiBackend = {
    ...backend,
    copyToClipboard: async (text) => {
      emit({ type: 'clipboard', text });
      return backend.copyToClipboard(text);
    },
  };

  const buildSlashContext = (): SlashContext => ({
    bypassAllowed: currentBypassAllowed(),
    mode: currentMode(),
    model: sessionView?.model,
    effort: effortOf(sessionView?.effort),
    ...(sessionView?.outputStyle === undefined ? {} : { outputStyle: sessionView.outputStyle }),
    ...(sessionView?.agent === undefined ? {} : { agent: sessionView.agent }),
    ...(sessionView?.agent === undefined ? {} : { agentEffort: sessionView.effort }),
    setAgentMode: async (mode) => {
      await setAgentModeInternal(mode);
    },
    setAgentEffort: async (effort) => {
      await setEffortInternal(effort);
    },
    refusedWithoutOwnModel: () => false,
    shownModel,
    setEffort: setEffortInternal,
    setOutputStyle: async (style) => {
      await ensureActiveSession();
      if (backend.setOutputStyle !== undefined) {
        sessionView = await backend.setOutputStyle(style);
        flushSnapshotNow();
      }
    },
    found,
    wait: async <T>(phase: string, work: (signal: AbortSignal, updatePhase?: (phase: string) => void) => Promise<T>): Promise<T> => {
      const controller = new AbortController();
      const loaded = await overlays.loading(phase, () => work(controller.signal), 'readingAndCancel');
      if (loaded.kind === 'cancelled') {
        controller.abort();
        throw new Error('Cancelled');
      }
      return loaded.value;
    },
    toast: emitToast,
    refreshConnection: async () => {
      await refreshModelsMetadata();
      flushSnapshotNow();
    },
    commands: visibleCommands(),
    backend: webBackend,
    info: appendInfo,
    startRun: async (text, runOptions) => {
      await submitPrompt(text, undefined, runOptions);
    },
    compact: async (instructions) => {
      await compact(instructions);
    },
    exit: () => {
      emitToast('Web UI session stays active in the browser; close the tab or press Ctrl+C in the terminal to stop.');
    },
    setMode: setModeInternal,
    setModel: setModelInternal,
    showAutoNotice: () => undefined,
    background: async <T>(_label: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> => work(new AbortController().signal),
    autoMode,
    shell,
    screen: { current: () => 'fullscreen', set: async () => undefined },
    keys: keyBindings.table(),
    negotiation: 'plain',
    display: {
      theme: () => currentTheme,
      previewTheme: (theme) => {
        emit({ type: 'theme', theme: theme ?? currentTheme });
      },
      storeTheme: async (theme, signal) => {
        currentTheme = theme;
        emit({ type: 'theme', theme });
        flushSnapshotNow();
        await writeTuiSetting(paths.home, paths.settingsFile, 'theme', theme, { lock: resolveLayoutLocks(paths).mechanism, signal });
      },
      notify: () => notifyMode,
      storeNotify: async (mode, signal) => {
        notifyMode = mode;
        await writeTuiSetting(paths.home, paths.settingsFile, 'notify', mode, { lock: resolveLayoutLocks(paths).mechanism, signal });
      },
      a11y: () => a11yState,
      storedA11y: (name) => a11yState[name],
      storeA11y: async (name, value, signal) => {
        a11yState = { ...a11yState, [name]: value };
        await writeTuiSetting(paths.home, paths.settingsFile, name, value, { lock: resolveLayoutLocks(paths).mechanism, signal });
      },
      storeTui: async (name, value, signal) => {
        if (name === 'promptSuggestions') {
          promptSuggestionsEnabled = value;
          if (!value) {
            suggestion = null;
            flushSnapshotNow();
          }
        }
        await writeTuiSetting(paths.home, paths.settingsFile, name, value, { lock: resolveLayoutLocks(paths).mechanism, signal });
      },
      promptSuggestions: () => promptSuggestionsEnabled,
      pick: overlays.pick,
    },
    keyBindings: {
      store: keyBindings,
      choose: overlays.choose,
      captureKey: overlays.captureKey,
    },
    overlays: {
      choose: overlays.choose,
      promptText: overlays.promptText,
      closeScreen: overlays.closeScreen,
    },
    externalEditor: {
      open: async () => ({ kind: 'unset' }),
    },
    clipboard: {
      selected: () => undefined,
      lastAnswer: () => {
        const activeStore = agentViews.shown()?.store ?? store;
        for (let i = activeStore.count() - 1; i >= 0; i -= 1) {
          const entry = activeStore.at(i).entry;
          if (entry.kind === 'assistant') return entry.text;
        }
        return undefined;
      },
    },
    refusedWhileRunning: () => {
      if (!busy) return false;
      emitToast('A run is currently in progress. Stop it first.');
      return true;
    },
    status: () => [
      `mode: ${currentMode()}`,
      `session: ${sessionView?.id ?? 'none'}`,
      `model: ${sessionView === undefined ? 'none' : shownModel(sessionView.model)}`,
    ],
    sessions: {
      startNew: newSession,
      resume: resumeSession,
      current: () => sessionView?.id,
      now: () => ports.clock.now(),
      columns: () => DEFAULT_TERMINAL_COLS,
    },
    openInspector: (tab) => {
      emit({ type: 'navigate', panel: 'inspect', ...(tab === undefined ? {} : { tab }) });
    },
    openSettings: async () => {
      emit({ type: 'navigate', panel: 'settings' });
    },
    pane: {
      open: () => {
        void openTerminal().then(() => emit({ type: 'navigate', panel: 'terminal' })).catch((err) => appendError(describeFailure(err)));
      },
      close: () => {
        void closeTerminal().catch((err) => appendError(describeFailure(err)));
      },
    },
    ...(options.webuiPort === undefined ? {} : { webui: options.webuiPort }),
  });

  const submitPrompt = async (
    text: string,
    images?: readonly ImageAttachment[],
    runOptions?: StartRunOptions,
    delivery?: InboxDelivery,
  ): Promise<void> => {
    const trimmed = text.trim();
    if (trimmed === '' && (images === undefined || images.length === 0)) return;
    if (trimmed !== '') void backend.recordHistory?.(trimmed).catch(() => undefined);
    const view = await ensureActiveSession();
    if (busy) {
      await backend.inbox.add(delivery ?? 'steer', trimmed, images);
      await refreshInbox();
      emitToast(delivery === 'queue' ? 'Follow-up message queued.' : 'Steer message queued.');
      flushSnapshotNow();
      return;
    }
    suggestion = null;
    runStarting(store, ports.clock.now());
    flushSnapshotNow();
    try {
      const created = await backend.startRun(trimmed, {
        ...runOptions,
        ...(images !== undefined && images.length > 0 ? { images } : {}),
      });
      runCreated(store, created.id, created.createdAt);
      void followLiveRun(created.id);
    } catch (error) {
      busy = false;
      runLeft(store);
      appendError(describeFailure(error));
      flushSnapshotNow();
    }
    if (view.id !== sessionView?.id) sessionView = view;
  };

  const compact = async (instructions?: string): Promise<void> => {
    await ensureActiveSession();
    if (busy) {
      emitToast('Wait for the current run to finish before compacting.');
      return;
    }
    runStarting(store, ports.clock.now());
    flushSnapshotNow();
    try {
      const run = await backend.compact(instructions);
      runCreated(store, run.id, run.createdAt);
      void followLiveRun(run.id);
    } catch (error) {
      busy = false;
      runLeft(store);
      appendError(describeFailure(error));
      flushSnapshotNow();
    }
  };

  const newSession = async (): Promise<void> => {
    if (busy) {
      emitToast('Wait for the current run to finish first.');
      return;
    }
    sessionView = await backend.openSession(sessionView?.model ?? options.initialModel, currentMode(), effortOf(sessionView?.effort) ?? options.initialEffort);
    await replayCurrentSession();
    startSessionEventsWatcher();
    emit({ type: 'sessions.changed' });
  };

  const resumeSession = async (id: string): Promise<void> => {
    if (busy) {
      emitToast('Wait for the current run to finish first.');
      return;
    }
    const located = await backend.locateSession(id);
    if (located.folder === 'other') {
      appendInfo(`Session ${id} belongs to another folder (${located.session.cwd}). Run:\n${reopenSessionCommand(located.session.id)}`);
      return;
    }
    sessionView = await backend.resumeSession(located.session.id);
    await replayCurrentSession();
    startSessionEventsWatcher();
    emit({ type: 'sessions.changed' });
  };

  const openTerminal = async (cols = DEFAULT_TERMINAL_COLS, rows = DEFAULT_TERMINAL_ROWS): Promise<WebUiTerminalState> => {
    const view = await ensureActiveSession();
    if (terminalOpen && terminalAttachment !== undefined) return buildTerminalState();
    terminalCols = cols;
    terminalRows = rows;
    const signal = new AbortController().signal;
    const existing = await backend.terminal.lookup(view.id, signal);
    const location = existing ?? (await backend.terminal.open(view.id, { cols, rows }, signal)).location;
    if (existing === undefined) terminalNotices = undefined;
    emulator = createEmulator({ cols, rows, scrollback: TERMINAL_SCROLLBACK_LINES });
    emulator.onChange(() => {
      emit({ type: 'terminal.frame', terminal: buildTerminalState() });
    });
    terminalAttachment = await backend.terminal.attach(
      location,
      { cols, rows, take: 'always' },
      {
        onMessage: (message, bytes) => {
          if (message.op === 'snapshot' || message.op === 'output') {
            if (bytes !== undefined && bytes.length > 0) {
              terminalBytesQueue = terminalBytesQueue.then(() => emulator?.write(bytes)).catch(() => undefined);
            }
          } else if (message.op === 'ended') {
            terminalOpen = false;
            emit({ type: 'terminal.frame', terminal: buildTerminalState() });
          } else if (message.op === 'error') {
            terminalNotices = message.cause;
            emit({ type: 'terminal.frame', terminal: buildTerminalState() });
          }
        },
        onClose: () => {
          terminalOpen = false;
          terminalAttachment = undefined;
          emit({ type: 'terminal.frame', terminal: buildTerminalState() });
        },
      },
      signal,
    );
    terminalOpen = true;
    flushSnapshotNow();
    return buildTerminalState();
  };

  const closeTerminal = async (): Promise<WebUiTerminalState> => {
    if (sessionView !== undefined) {
      await backend.terminal.close(sessionView.id, new AbortController().signal).catch(() => false);
    }
    terminalOpen = false;
    terminalAttachment = undefined;
    emulator?.dispose();
    emulator = undefined;
    flushSnapshotNow();
    return buildTerminalState();
  };

  const buildSnapshot = (): WebUiSnapshot => {
    const shownView = agentViews.shown();
    const activeStore = shownView?.store ?? store;
    const entries: { id: number; entry: Entry }[] = [];
    for (let i = 0; i < activeStore.count(); i += 1) {
      const item = activeStore.at(i);
      if (item.entry.kind !== 'retired') entries.push({ id: item.id, entry: item.entry });
    }
    const st = store.state();
    const activeSt = activeStore.state();
    const trustDecision = trustView?.decision === 'trusted' ? 'trusted' : trustView?.decision === 'untrusted' ? 'untrusted' : 'pending';
    const contextWindow = sessionView === undefined ? undefined : modelContextWindows.get(sessionView.model);
    const acpAgent = sessionView?.agent;
    const availableAgentModes = agentChoicesOfKind(acpAgent, 'mode')?.options;
    const agentMode = agentCurrentOf(acpAgent, 'mode');
    const availableAgentEfforts = agentChoicesOfKind(acpAgent, 'effort')?.options;
    const agentEffort = agentCurrentOf(acpAgent, 'effort');
    const agentCtxPct = agentContextPercent(acpAgent);
    const rawUpdate = options.updateStatus?.current();
    const updateStatus =
      rawUpdate === undefined
        ? undefined
        : rawUpdate.kind === 'downloading'
          ? {
              kind: 'downloading' as const,
              version: rawUpdate.version,
              ...(rawUpdate.percent === undefined ? {} : { percent: rawUpdate.percent }),
            }
          : rawUpdate.kind === 'installing'
            ? { kind: 'installing' as const, version: rawUpdate.version }
            : { kind: 'ready' as const, version: rawUpdate.version };

    return {
      version: ports.version,
      cwd: backend.cwd,
      ...(gitBranch === undefined ? {} : { gitBranch }),
      sessionId: sessionView?.id,
      sessionName: sessionView?.name ?? undefined,
      runId: activeRunId ?? st.runId,
      runStatus: st.runStatus,
      busy,
      phase: activeSt.phase,
      model: sessionView?.model,
      shownModel: sessionView === undefined ? undefined : shownModel(sessionView.model),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      effort: effortOf(sessionView?.effort),
      availableEfforts,
      mode: currentMode(),
      availableModes: selectableModes({ bypassAllowed: currentBypassAllowed() }),
      outputStyle: sessionView?.outputStyle,
      theme: currentTheme,
      trust: { decision: trustDecision, folder: trustView?.path ?? backend.cwd, pendingItems: pendingTrustItems },
      entries,
      approval: activeSt.approval,
      queuedApprovalsCount: activeSt.queuedApprovals.length,
      elicitation: buildElicitationState(activeStore),
      queuedElicitationsCount: activeSt.queuedElicitations.length,
      usage: st.usage,
      sessionTokens: sessionTokens(st),
      contextTokens: st.contextTokens,
      subagents: st.subagents,
      ...(shownView === undefined
        ? {}
        : {
            shownAgent: {
              runId: shownView.runId,
              agent: shownView.agent,
              model: shownModel(shownView.model),
              ...(shownView.effort === undefined ? {} : { effort: shownView.effort }),
              state: shownView.end === undefined ? 'running' : endStateOf(shownView.end),
            },
          }),
      inbox: inboxItems,
      heldPeerMessages,
      sessionActivity: backgroundActivity,
      ...(agentMode === undefined ? {} : { agentMode }),
      ...(availableAgentModes === undefined ? {} : { availableAgentModes }),
      ...(agentEffort === undefined ? {} : { agentEffort }),
      ...(availableAgentEfforts === undefined ? {} : { availableAgentEfforts }),
      ...(agentCtxPct === undefined ? {} : { agentContextPercent: agentCtxPct }),
      ...(updateStatus === undefined ? {} : { updateStatus }),
      suggestion: promptSuggestionsEnabled && !busy && currentMode() !== 'plan' && shownView === undefined ? suggestion : null,
      overlay: buildOverlayState(),
      terminal: buildTerminalState(),
      slashCommands: visibleCommands().map(slashInfoOf),
      shellRunning,
      ...(shellStartedAt === undefined ? {} : { shellStartedAt }),
    };
  };

  const reviewTrustItemsInternal = async (): Promise<void> => {
    const listed = await backend.trustItems().catch(() => undefined);
    if (listed === undefined || listed.items.length === 0) {
      pendingTrustItems = 0;
      flushSnapshotNow();
      return;
    }
    const chosen = await askTrustItems(listed.items, overlays.choose);
    if (chosen.length > 0) await backend.approveProjectItems?.(chosen);
    await refreshTrust();
    flushSnapshotNow();
  };

  return {
    boot: async () => {
      await Promise.all([refreshDisplaySettings(), keyBindings.load().catch(() => undefined)]);
      if (options.attachExisting) {
        await syncFromBackend();
        return;
      }
      await Promise.all([refreshTrust(), refreshBranch()]);
      if (trustView?.decision === 'trusted' || trustView?.decision === 'untrusted') {
        await ensureActiveSession();
      } else {
        flushSnapshotNow();
      }
    },
    syncFromBackend,
    notifyExternalRun: (runId) => {
      if (!seenRunIds.has(runId)) void followLiveRun(runId);
    },
    notifySessionChanged: () => {
      void syncFromBackend();
    },
    snapshot: buildSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    decideTrust: async (decision) => {
      await backend.decideTrust(decision);
      await refreshTrust();
      await ensureActiveSession();
      flushSnapshotNow();
      if (decision === 'trusted' && pendingTrustItems > 0) void reviewTrustItemsInternal();
      return buildSnapshot();
    },
    reviewTrustItems: reviewTrustItemsInternal,
    submitPrompt: (text, images, delivery) => submitPrompt(text, images, undefined, delivery),
    runSlash: async (input) => {
      const parsed = parseSlash(input);
      if (parsed === undefined) {
        await submitPrompt(input);
        return;
      }
      const command = slashRegistry.find(parsed.name);
      if (command === undefined) {
        const skill = (await backend.skills().catch(() => ({ skills: [] }))).skills.find((item) => item.name === parsed.name);
        if (skill !== undefined) {
          await submitPrompt(parsed.args === '' ? `/${skill.name}` : parsed.args, undefined, { skill: skill.name });
          return;
        }
        appendInfo(`Unknown command /${parsed.name}. Try /help.`);
        return;
      }
      if (command.needsSession !== false && sessionView === undefined) {
        await ensureActiveSession();
      }
      try {
        await command.run(parsed.args, buildSlashContext());
      } catch (error) {
        appendError(describeFailure(error));
      }
      flushSnapshotNow();
    },
    cancelRun: async () => {
      const targetRunId = agentViews.shown()?.runId ?? activeRunId;
      if (targetRunId === undefined) return;
      await backend.cancel(targetRunId);
      emitToast('Cancelling run...');
    },
    compact,
    withdrawInbox: async (id) => {
      await backend.inbox.withdraw(id);
      await refreshInbox();
      flushSnapshotNow();
    },
    selectAgent: (runId) => {
      try {
        agentViews.open(runId ?? undefined);
      } catch (error) {
        emitToast(describeFailure(error));
        return;
      }
      flushSnapshotNow();
    },
    history: async () => (await backend.loadHistory?.().catch(() => [])) ?? [],
    syncBackgroundSessions: (listed) => {
      backgroundSessions.syncFromList(listed, sessionView?.id);
    },
    sessionActivity: () => backgroundActivity,
    resolveApproval: async (approvalId, optionId) => {
      await backend.resolveApproval(approvalId, optionId);
      flushSnapshotNow();
    },
    resolveElicitation: async (inputId, responses) => {
      await backend.resolveElicitation(inputId, responses);
      flushSnapshotNow();
    },
    resolveOverlay: async (overlayId, answer) => {
      if (currentOverlay === undefined || currentOverlay.id !== overlayId) {
        return { ok: false, error: 'Overlay is no longer active.' };
      }
      if (currentOverlay.kind === 'capture') {
        if (answer.cancel === true) {
          currentOverlay.resolve(undefined);
          return { ok: true };
        }
        if (answer.remove === true) {
          currentOverlay.resolve({ kind: 'remove' });
          return { ok: true };
        }
        if (answer.keySpec !== undefined) {
          const problem = currentOverlay.request.problemOf(answer.keySpec);
          if (problem !== undefined) {
            currentOverlay.problem = problem;
            flushSnapshotNow();
            return { ok: false, error: problem };
          }
          currentOverlay.resolve({ kind: 'key', spec: answer.keySpec });
          return { ok: true };
        }
        return { ok: false, error: 'Press a key, backspace to remove, or escape to cancel.' };
      }
      if (currentOverlay.kind === 'choose') {
        if (answer.cancel === true || answer.index === undefined) {
          currentOverlay.resolve(undefined);
          return { ok: true };
        }
        if (answer.index < 0 || answer.index >= currentOverlay.rows.length) {
          return { ok: false, error: 'Selection index is out of range.' };
        }
        currentOverlay.resolve({ index: answer.index, alt: answer.alt === true });
        return { ok: true };
      }
      if (currentOverlay.kind === 'text') {
        if (answer.cancel === true || answer.text === undefined) {
          currentOverlay.resolve(undefined);
          return { ok: true };
        }
        const validationError = currentOverlay.request.validate(answer.text);
        if (validationError !== undefined) {
          currentOverlay.error = validationError;
          flushSnapshotNow();
          return { ok: false, error: validationError };
        }
        currentOverlay.resolve(answer.text);
        return { ok: true };
      }
      if (currentOverlay.kind === 'waiting') {
        if (answer.cancel === true) {
          currentOverlay.handlers.cancel();
          clearOverlay(overlayId);
          return { ok: true };
        }
        if (answer.text !== undefined) {
          currentOverlay.handlers.deliver(answer.text);
          currentOverlay.delivered = true;
          flushSnapshotNow();
          return { ok: true };
        }
        return { ok: false, error: 'Provide the pasted redirect URL or cancel.' };
      }
      if (answer.cancel === true && currentOverlay.cancellable) {
        currentOverlay.cancel();
        clearOverlay(overlayId);
        return { ok: true };
      }
      return { ok: false, error: 'This loading overlay cannot be answered.' };
    },
    toggleThoughtEntry: (itemId) => {
      toggleThought(agentViews.shown()?.store ?? store, itemId);
      flushSnapshotNow();
    },
    setMode: setModeInternal,
    setAgentMode: setAgentModeInternal,
    setModel: setModelInternal,
    setEffort: setEffortInternal,
    addModelWay: async (way) => {
      try {
        await flows.addModelWay(way);
      } catch (error) {
        if (error instanceof Error && error.message !== 'Cancelled') appendError(describeFailure(error));
      }
      flushSnapshotNow();
    },
    openModelSettings: async () => {
      try {
        await runModelsHub({
          backend,
          overlays: { choose: overlays.choose, promptText: overlays.promptText, closeScreen: overlays.closeScreen },
          found,
          model: sessionView?.model,
          info: appendInfo,
          refreshConnection,
          wait: waitOverlay,
        });
      } catch (error) {
        if (error instanceof Error && error.message !== 'Cancelled') appendError(describeFailure(error));
      }
      flushSnapshotNow();
    },
    modelDropdown: async (): Promise<WebUiModelDropdown> => {
      const limit = operationLimit(new AbortController().signal, HOST_READ_BOUND_MS, 'Web UI model dropdown', ports.timers);
      try {
        const entries: readonly MomongaModelEntry[] = await backend.models().catch(() => []);
        const listed: PlanAccountsResponse = backend.plan !== undefined
          ? await backend.plan.accounts({ kind: 'none' }).catch(() => ({ profiles: [], accounts: [] }))
          : { profiles: [], accounts: [] };
        const edit: ModelsEdit | undefined = backend.modelsHost !== undefined
          ? await modelsEditOf(backend.modelsHost(limit.signal, appendInfo)).catch(() => undefined)
          : undefined;
        const detectedServers: DetectedLocalServer[] = [];
        if (backend.modelsHost !== undefined) {
          const typed = unkeyedListableLocalAddresses(edit);
          const detected = await backend
            .modelsHost(limit.signal, appendInfo)
            .detect({ candidates: LOCAL_SERVER_CANDIDATES, typed, signal: limit.signal, includeWithoutModels: true })
            .catch(() => []);
          for (const item of detected) {
            if (isLocalServer(item)) detectedServers.push(item);
          }
        }
        let providers: ModelDropUpProvider[] = buildModelDropUpProviders({
          entries,
          current: sessionView?.model,
          shownModel,
          listed,
          edit,
          detectedServers,
        });
        const uncheckedAcpProfiles: AgentProfileView[] = listed.profiles.flatMap((profile) =>
          profile.kind === 'acpAgent' && !providers.some((provider) => provider.id === `acp:${profile.id}`) ? [profile] : [],
        );
        if (!hasModelProviders(providers) && uncheckedAcpProfiles.length > 0 && backend.plan !== undefined) {
          const checked = await Promise.allSettled(
            uncheckedAcpProfiles.map(async (profile) => ({ profile, row: await backend.plan.agentRow(profile, listed) })),
          );
          for (const outcome of checked) {
            if (outcome.status === 'fulfilled') {
              providers = insertAcpDropUpProvider(providers, outcome.value.profile, listed, outcome.value.row, entries, sessionView?.model, shownModel);
            }
          }
        }
        providers = await Promise.all(
          providers.map(async (provider): Promise<ModelDropUpProvider> => {
            if (provider.disabled === true || provider.status !== 'loading') return provider;
            const owned = entriesOwnedByProvider(provider, entries, edit);
            try {
              if (provider.source.kind === 'plan-request' && backend.plan !== undefined) {
                const catalog = await backend.plan.accountModels(provider.source.account.label, { profile: provider.source.profile.id });
                return applyPlanCatalog(provider, catalog, owned, sessionView?.model, shownModel);
              }
              if (provider.source.kind === 'plan-acp' && backend.plan !== undefined) {
                const row: AgentAccountView = await backend.plan.agentRow(provider.source.profile, provider.source.listed);
                return applyAcpAccountRow(provider, row, owned, sessionView?.model, shownModel);
              }
              if (provider.source.kind === 'service-key' && backend.modelsHost !== undefined && provider.source.connection.baseUrl !== undefined) {
                const listedService = await serviceModelsOf(
                  backend.modelsHost(limit.signal, appendInfo),
                  provider.source.adapter,
                  provider.source.connection.baseUrl,
                  provider.source.key,
                  limit.signal,
                );
                return applyServiceModels(provider, listedService, owned, sessionView?.model, shownModel);
              }
            } catch (error) {
              return applyProviderError(provider, describeFailure(error), owned, sessionView?.model, shownModel);
            }
            return provider;
          }),
        );
        modelDropdownActions.clear();
        const serialized: WebUiModelDropdownProvider[] = providers.map((provider) => ({
          id: provider.id,
          label: provider.label,
          ...(provider.mark === undefined ? {} : { mark: provider.mark }),
          active: provider.active,
          ...(provider.disabled === undefined ? {} : { disabled: provider.disabled }),
          status: provider.status,
          models: provider.models.map((item) => {
            let actionId: string | undefined;
            if (item.action !== undefined) {
              actionId = ports.uuid();
              modelDropdownActions.set(actionId, item.action);
            }
            return {
              id: item.id,
              label: item.label,
              active: item.active,
              ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
              ...(actionId === undefined ? {} : { actionId }),
            };
          }),
        }));
        return {
          providers: serialized,
          initialProviderIndex: initialModelDropUpProviderIndex(providers, entries),
        };
      } finally {
        limit.dispose();
      }
    },
    isInteractiveModelDropdownAction: (actionId) => {
      const action = modelDropdownActions.get(actionId);
      return action !== undefined && action.kind !== 'configured';
    },
    runModelDropdownAction: async (actionId) => {
      const action = modelDropdownActions.get(actionId);
      if (action === undefined) throw new Error('Model option expired; reopen the model menu.');
      if (action.kind === 'configured') {
        await setModelInternal(action.modelId);
        return;
      }
      try {
        if (action.kind === 'add-sign-in') {
          await flows.addModelWay({ kind: 'sign-in' });
        } else if (action.kind === 'add-search') {
          await flows.addModelWay({ kind: 'search' });
        } else if (action.kind === 'add-address') {
          await flows.addModelWay({ kind: 'address' });
        } else if (action.kind === 'add-service') {
          await flows.addModelWay({ kind: 'service' });
        } else if (action.kind === 'add-program') {
          await flows.addModelWay({ kind: 'program' });
        } else if (action.kind === 'add-built-in') {
          await flows.addModelWay({ kind: 'built-in', serverId: action.serverId });
        } else if (action.kind === 'plan-catalog') {
          const created = await waitOverlay(SAVING_PHASE, () => backend.plan.addTarget(action.account, { profile: action.profile, slug: action.slug }));
          await setModelInternal(created.model);
        } else if (action.kind === 'acp-model') {
          const host = backend.modelsHost(new AbortController().signal, appendInfo);
          const known = Object.hasOwn(host.planProfiles, action.profile) ? host.planProfiles[action.profile] : undefined;
          if (known === undefined) throw new Error(`unknown subscription provider ${JSON.stringify(action.profile)}`);
          const created = await waitOverlay(SAVING_PHASE, (signal) =>
            addPlanModel(host.home, host.settingsFile, { adapter: known.adapter, profile: action.profile, model: action.modelId }, { lock: host.lock(), signal, planProfiles: host.planProfiles }),
          );
          await setModelInternal(created);
        } else {
          const saveAddedAndSwitch = async (host: ReturnType<typeof backend.modelsHost>, operations: Parameters<typeof editModelsSettings>[2]): Promise<void> => {
            const written = await waitOverlay(SAVING_PHASE, (signal) =>
              editModelsSettings(host.home, host.settingsFile, operations, { lock: host.lock(), signal, planProfiles: host.planProfiles }),
            );
            if (written.model !== undefined) await setModelInternal(written.model);
          };
          if (action.kind === 'detected-local') {
            const host = backend.modelsHost(new AbortController().signal, appendInfo);
            const edit = await modelsEditOf(host);
            const described = await waitOverlay('reading this model', (signal) => backend.modelsHost(signal, appendInfo).describe(action.server, action.model, signal));
            const serverChooses = serverChoosesWindow(kindOf(action.server));
            let window = described.contextWindow;
            if (!serverChooses && window === undefined) {
              const entered = await overlays.promptText({
                title: windowPrompt(action.display, described.ceiling),
                validate: (text) => (wholeNumberWithin(text, described.ceiling) === undefined ? windowProblem(described.ceiling) : undefined),
              });
              if (entered === undefined) return;
              window = wholeNumberWithin(entered, described.ceiling);
              if (window === undefined) return;
            }
            const proposal = foundProposalOf(edit, { args: [], options: window === undefined ? {} : { window: String(window) } }, action.server, {
              ...described,
              ...(window === undefined ? {} : { contextWindow: window }),
            });
            await saveAddedAndSwitch(host, proposal.operations);
          } else {
            const host = backend.modelsHost(new AbortController().signal, appendInfo);
            const edit = await modelsEditOf(host);
            const proposal = addProposalOf(edit, connectionDraftOf(action.connection), listedEntryOf(action.model));
            await saveAddedAndSwitch(host, proposal.operations);
          }
        }
      } catch (error) {
        if (error instanceof Error && error.message !== 'Cancelled') appendError(describeFailure(error));
      }
      flushSnapshotNow();
    },
    setOutputStyle: async (style) => {
      await ensureActiveSession();
      if (backend.setOutputStyle !== undefined) {
        sessionView = await backend.setOutputStyle(style);
        flushSnapshotNow();
      }
    },
    newSession,
    resumeSession,
    renameSession: async (name) => {
      await ensureActiveSession();
      if (backend.renameSession !== undefined) {
        sessionView = await backend.renameSession(name);
        flushSnapshotNow();
        emit({ type: 'sessions.changed' });
      }
    },
    undoSession: async (request) => {
      await ensureActiveSession();
      if (backend.undoSession === undefined) throw new Error('Session undo is not available.');
      const res = await backend.undoSession(request);
      await replayCurrentSession();
      return res;
    },
    forkSession: async (request) => {
      await ensureActiveSession();
      if (backend.forkSession === undefined) throw new Error('Session fork is not available.');
      const forked = await backend.forkSession(request);
      emit({ type: 'sessions.changed' });
      return forked;
    },
    sendSessionMessage: async (to, text, delivery) => {
      await ensureActiveSession();
      if (backend.sendSessionMessage === undefined) throw new Error('Session messaging is not available.');
      return backend.sendSessionMessage(to, text, delivery);
    },
    resolvePeerMessage: async (messageId, decision) => {
      await ensureActiveSession();
      if (backend.resolvePeerMessage === undefined) throw new Error('Peer message resolution is not available.');
      const res = await backend.resolvePeerMessage(messageId, decision);
      await refreshPeerMessages();
      flushSnapshotNow();
      return res;
    },
    runUserShell: async (command, include) => {
      await ensureActiveSession();
      const running = shellStarted(store, { command, include }, ports.clock.now());
      shellRunning = true;
      shellStartedAt = ports.clock.now();
      flushSnapshotNow();
      try {
        const end = await backend.userInput.shell(command, include, {
          onOutput: (chunk) => {
            shellOutput(store, running, chunk);
            scheduleSnapshot();
          },
          onUnprotected: (reason) => {
            appendEntry(store, { kind: 'notice', level: 'warning', text: reason });
            flushSnapshotNow();
          },
        });
        shellEnded(store, running, end, ports.clock.now());
      } catch (error) {
        shellFailed(store, running, ports.clock.now());
        appendError(describeFailure(error));
      } finally {
        shellRunning = false;
        shellStartedAt = undefined;
        flushSnapshotNow();
      }
    },
    stopUserShell: async () => {
      await backend.userInput.stopShell();
      shellRunning = false;
      shellStartedAt = undefined;
      flushSnapshotNow();
    },
    refreshDisplaySettings: async () => {
      await refreshDisplaySettings();
      if (!promptSuggestionsEnabled) suggestion = null;
      flushSnapshotNow();
    },
    openTerminal,
    closeTerminal,
    writeTerminal: (data) => {
      terminalAttachment?.input(new TextEncoder().encode(data));
    },
    resizeTerminal: (cols, rows) => {
      terminalCols = cols;
      terminalRows = rows;
      emulator?.resize(cols, rows);
      terminalAttachment?.resize(cols, rows);
      emit({ type: 'terminal.frame', terminal: buildTerminalState() });
    },
    navigate: (panel, tab) => {
      emit({ type: 'navigate', panel, ...(tab === undefined ? {} : { tab }) });
    },
    dispose: () => {
      disposed = true;
      unwatchAgentViews?.();
      unsubscribeUpdateStatus?.();
      backgroundSessions.dispose();
      if (snapshotTimer !== undefined) {
        ports.timers.clearTimeout(snapshotTimer);
        snapshotTimer = undefined;
      }
      runAbort?.abort();
      sessionInboxAbort?.abort();
      overlays.closeScreen();
      emulator?.dispose();
      emulator = undefined;
      terminalAttachment = undefined;
      listeners.clear();
    },
  };
};
