import path from 'node:path';
import { askTrustItems } from './project-items.ts';
import { askProjectCheck } from './project-check.ts';
import { useEffect, useEffectEvent, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { Text, useApp, useStdout } from 'ink';
import { createKeyedSerializer } from '@momonga/foundation';
import { addPlanModel, editModelsSettings } from '@momonga/config';
import type { ResolvedConnection } from '@momonga/config';
import { DEFAULT_PERMISSION_MODE, LOCAL_SERVER_CANDIDATES, PLAN_NOT_ELIGIBLE_CODE, PLAN_USE_NOT_ENABLED_CODE, PROVIDER_RATE_LIMITED_CODE, SETTINGS_MANAGE_TOOL_NAME, SIGN_IN_REQUIRED_CODE, USAGE_LIMIT_CODES, USAGE_PAUSED_CODE, agentReadiness, autoModeNotice, displayMapOf, escapeTerminalLine, isChainCapabilities, isConversationCapabilities, isOpaqueEvent, messageOf, PLAN_DISABLED_STATE } from '@momonga/protocol';
import { agentViewWithFact, answersRequest, canDoJob, modelJobRefusal, modelRequestRefusal } from '@momonga/protocol';
import type { AgentAccountView, AgentProfileView, AgentSessionView, CarriedScreen, SessionScreen, ModelJob, OutputStyle, ReasoningEffort, ChainCapabilities, DetectedLocalServer, ImageAttachment, InboxDelivery, InboxRowView, MemoryJudgementView, MomongaModelEntry, PermissionMode, PlanAccountRef, PlanAccountsResponse, PlanProfileView } from '@momonga/protocol';
import { listingViewsOf } from '../client/gateway-client.ts';
import type { ModelSwitch, RunErrorView, RunView, SessionView } from '../client/views.ts';
import type { RunEventFrame } from '../client/runtime-client.ts';
import { resetLineOf } from './reset-line.ts';
import { describeAttachment, pastedImagePaths } from '../images.ts';
import { describeFailure } from '../failure.ts';
import { handOverLineOf, modelChosen } from './transcript.ts';
import { followMeasurement, modelUnreadText, readinessNoticeOf } from '../readiness.ts';
import { isPrompt } from '../run/prompt-event.ts';
import { isTerminalStatus } from '../run/follow.ts';
import type { ChildEnd } from '../run/follow.ts';
import { describeRunEnd, endReasonLines } from '../run/headless.ts';
import { externalLoginCommandOf } from '../policy-messages.ts';
import type { Reopen } from '../run/resolve-session.ts';
import { profileOf, requestProfilesOf, usageLines } from '../plan/accounts.ts';
import type { FollowHandlers, StartRunOptions, TuiBackend } from './backend.ts';
import { createBackgroundTasks } from './background-tasks.ts';
import type { BackgroundTasks } from './background-tasks.ts';
import { autoNoticeDue } from './notices.ts';
import { formatMemoryJudgement, memoryJudgementLevel } from '../memory/format.ts';
import type { AutoNoticePair } from './notices.ts';
import { DEFAULT_SLASH_COMMANDS, sessionSlashCommands } from './commands/index.ts';
import { createFoundServers } from './models/context.ts';
import { SAVING_PHASE, notConfiguredAnyMoreText, windowProblem, windowPrompt } from './models/texts.ts';
import { createPlanFlows } from './plan-flows.ts';
import type { PlanFlows } from './plan-flows.ts';
import { bannerRows, figureDrawn } from './startup.tsx';
import { TailPoseContext, useTailWag } from './screen/tail-wag.ts';
import type { BannerModel, StartupBanner, StartupConfig } from './startup.tsx';
import { pickConversation } from './commands/resume.ts';
import { Abandoned, currentStep, isAbandoned, untilAborted } from './flow-step.ts';
import { skillCommands } from './commands/skills.ts';
import { createReplayQueue } from './replay.ts';
import type { ReplayQueue } from './replay.ts';
import { applyAction, clearSelection, emptyEditor, enterOf, expandedText, hasSelection, heldMessageOf, insertPaste, insertSpan, insertText, isEditorAction, lineRangeAt, placeCaret, placeMessages, placeText, pushHistory, selectRange, wordRangeAt, withHistory } from './editor.ts';
import type { HeldMessage } from './editor.ts';
import { acceptOf, ghostOf, suggestionAskOf } from './suggestion.ts';
import type { SuggestionRunEnd } from './suggestion.ts';
import { hasMentionToken, imageSpanLabel, NO_CLIPBOARD_PROGRAM_HINT, NO_IMAGE_INPUT_HINT, useAtMenu } from './attach.ts';
import type { AtAct } from './attach.ts';
import { leftShell, SHELL_MARK, shellCommandOf, shellEnded, shellFailed, shellHintForms, shellHistoryText, shellLabel, shellOutput, shellStarted, showShellRecord, typedIntoDraft } from './user-shell.ts';
import { INBOX_FULL_HINT, busyDeliveryOf, busyHintForms, completionHintForms, draftOf, isInboxFull, onFirstLine, waitingRows } from './busy-input.ts';
import type { EditorState } from './editor.ts';
import { editorUnsetHint } from './external-editor.ts';
import type { ExternalEditorPort } from './external-editor.ts';
import { fixedKeyBindings } from './keys/store.ts';
import type { KeyBindings } from './keys/store.ts';
import { chordPressOf, DEFAULT_KEY_TABLE, newlineKeyHint } from './keys/table.ts';
import type { ActionId, KeyContext, KeySpec, KeyTable } from './keys/table.ts';
import { a11yOf, applyA11y, NOTHING_ASKED, statusLine, statusLines } from './screen/a11y.ts';
import type { AskedA11y, StatusFacts } from './screen/a11y.ts';
import { AtList, AttachmentLines, heldAttachments } from './screen/attachments.tsx';
import type { Attachment } from './screen/attachments.tsx';
import { fit, contextPercentOf, Footer, newlineHintText, planBadgeOf, suggestionHintForms } from './screen/footer.tsx';
import type { FooterModel } from './screen/footer.tsx';
import { formatTokens } from '../format-tokens.ts';
import { HistoryView, cutRows } from './screen/history-view.tsx';
import type { ViewSource } from './screen/viewport.ts';
import { CascadingDropUpView, DropUpTooltipView, DropUpView, cascadingDropUpHitAt, cascadingDropUpPlacement, cascadingDropUpTooltipPlacement, dropUpHitAt, dropUpPlacement, firstEnabledDropUpIndex, infoModelTooltipPlacement, nextEnabledDropUpIndex, singlePaneModelItems } from './screen/drop-up.tsx';
import type { CascadingDropUpPlacement, DropUpItem, DropUpKind, DropUpPlacement, DropUpTooltipSource } from './screen/drop-up.tsx';
import { applyAcpAccountRow, applyPlanCatalog, applyProviderError, applyServiceModels, buildModelDropUpProviders, entriesOwnedByProvider, hasModelProviders, initialModelDropUpProviderIndex, insertAcpDropUpProvider, unkeyedListableLocalAddresses } from './screen/model-drop-up.ts';
import type { ModelDropUpAction, ModelDropUpModelItem, ModelDropUpProvider } from './screen/model-drop-up.ts';
import { addProposalOf, foundProposalOf, isLocalServer, kindOf, listedEntryOf, modelsEditOf, serverChoosesWindow, serviceModelsOf } from '../commands/models.ts';
import type { ModelsEdit } from '../commands/models.ts';
import { wholeNumberWithin } from '../models-check.ts';
import { CardText, ChipsRow, InfoRow, PLAIN_MARK, ghostCells, infoControlAt, infoLayout, inputDragOffsetAt, inputOffsetAt, inputRowsOf, keptDraftLine, layoutInput, prefixWidthOf, textColumns } from './screen/input-box.tsx';
import type { InfoControl } from './screen/input-box.tsx';
import { HomeView, HOME_SUGGESTIONS, homeCardAt, homeLayout, homeNoticeLines } from './screen/home.tsx';
import { SidebarView, openSessionIndexOf, resolvedSidebarFocus, sameSidebarTarget, sidebarHitAt, sidebarRowsOf, sidebarSectionAt, sidebarSectionsOf, sidebarShownItemsOf, sidebarTargetsOf, sidebarTopShowing, sidebarWheelTopOf } from './screen/sidebar.tsx';
import type { SidebarFacts, SidebarRow, SidebarScroll, SidebarSectionName, SidebarTarget, SidebarTargetEntry } from './screen/sidebar.tsx';
import { createBackgroundSessions } from './background-sessions.ts';
import type { BackgroundNotice, BackgroundSessionState } from './background-sessions.ts';
import type { SessionActivity, SessionSummary } from './session-list.ts';
import { cutToWidth, displayWidth } from './screen/wrap.ts';
import { Card, cardInnerWidth } from './screen/card.tsx';
import type { CardForm } from './screen/card.tsx';
import { createColumnPointer, hostPlace, hostWidth, inColumnTerminal, screenHostOf, sidebarShownIn } from './screen/host.ts';
import type { HostPlace } from './screen/host.ts';
import { createBranchReader, readBranch } from './git-head.ts';
import { applyEarlyInput } from './screen/early-input.ts';
import type { EarlyInput } from './screen/early-input.ts';
import { untilNextKey } from './screen/input.ts';
import type { ScreenTerminal } from './screen/input.ts';
import type { RowAllocation, RowRequests } from './screen/layout.ts';
import { LAYOUT_CHIPS_ROWS, allocate, drawnTranscriptRows, infoRowOf, inputTextRowAt, inputTopOf, menuRowsCap, panelRowsCap, regionAt, scrollbackRows } from './screen/layout.ts';
import { useTerminalPane } from './screen/use-terminal-pane.ts';
import type { TerminalPaneView } from './screen/use-terminal-pane.ts';
import { useTerminalPointer } from './screen/use-terminal-pointer.ts';
import type { Emulator } from '@momonga/terminal';
import { scrolledBy } from './screen/pane-scroll.ts';
import { SEND_PREFIX, encodeKey, encodePaste } from './terminal/pane-keys.ts';
import { approvalWaitingIndicator } from './terminal-pane-texts.ts';
import { PaneCursor, TerminalPaneRegion } from './screen/terminal-pane.tsx';
import { chordContextsOf, keyRouteOf } from './screen/key-route.ts';
import { SELECT_CONTEXTS, topFor } from './select.tsx';
import type { KeyRoute, KeyRouteFacts } from './screen/key-route.ts';
import { isMenuAction, useSlashMenu } from './screen/menu.tsx';
import { Screen } from './screen/screen.tsx';
import { createTranscriptStore } from './screen/store.ts';
import type { TranscriptState, TranscriptStore } from './screen/store.ts';
import { watchFileLinks } from './screen/file-link-watch.ts';
import { AgentList, agentListDrawn, agentListLines, agentListRequest, chosenIndexOf, viewTargetsOf } from './screen/subagents.tsx';
import type { ViewTarget } from './screen/subagents.tsx';
import { agentHeader, createAgentViews, endStateOf } from './screen/agent-views.ts';
import { acceptedEffortsOf, declaredReasoning, effortChoiceText, effortInForce, effortLine, modelWithEffort, ownEffortOf, sentEffort, shownEffort } from './effort.ts';
import { effortAnswerText, writeModelEffort } from './commands/effort.ts';
import { AGENT_COMMAND_CLASH_NOTE, agentAdaptedCommands, agentChoiceLabel, agentChoicesOfKind, agentContextPercent, agentCurrentOf, agentPillText, agentSlashCommands, nextAgentMode } from './agent-session.ts';
import { writeStart } from './models/order.ts';
import { SCROLLBAR_COLUMNS, TranscriptView } from './screen/transcript-view.tsx';
import { usePromptPointer, usePrompts } from './screen/use-prompts.tsx';
import { useSettingsScreen } from './settings/use-settings-screen.tsx';
import type { KeptInput } from './settings/use-settings-screen.tsx';
import { toolViewShown, toolViewWindow, useToolView, useToolViewOpening } from './screen/tool-view.ts';
import { useInspector } from './inspector/use-inspector.tsx';
import type { InspectorController } from './inspector/use-inspector.tsx';
import { useTranscriptView } from './screen/use-transcript-view.ts';
import { every } from './screen/timers.ts';
import type { ScreenTimers } from './screen/timers.ts';
import { SPINNER_MS } from './terminal/marks.ts';
import { EMPTY_UPDATE_STATUS_SOURCE, updateStatusAnnouncement, updateStatusForms } from './update-status.ts';
import type { UpdateStatusSource } from './update-status.ts';
import { createWaitStore, waitFactsOf } from './screen/waits.ts';
import type { Phase, WaitState } from './screen/waits.ts';
import { DAEMON_STOPPING_TEXT, commandPhaseText, loadingText, WaitingRow, waitingOf } from './screen/waiting-row.tsx';
import type { Loading, WaitingPhase } from './screen/waiting-row.tsx';
import { listedModelOf } from '../commands/models.ts';
import { createSlashRegistry, modeToastText, namesOf, parseSlash, NEEDS_SESSION_NOTE } from './slash.ts';
import type { AutoModePort, SelectedText, ShellPort, SlashCommand, SlashContext, SlashRegistry, WebUiPort } from './slash.ts';
import { createClickCounter, extractSelection } from './screen/selection.ts';
import { CLEAR_SCREEN_AND_HISTORY, COPY_MAX_BYTES, SCROLLBACK_REPRINT_WAIT_MS, WHEEL_ROWS } from './screen/constants.ts';
import { clipboardReadMessage } from './screen/clipboard.ts';
import { copyEditorSelection as copyEditorText, cutEditorSelection as cutEditorText } from './screen/editor-clipboard.ts';
import type { EditorClipboardPorts, EditorTarget } from './screen/editor-clipboard.ts';

const READING_CLIPBOARD = 'reading the clipboard';
import type { KeyEvent, MouseEvent, TerminalEvent } from './terminal/events.ts';
import type { ScreenMode } from './terminal/modes.ts';
import { NEWLINE_HINT } from './terminal/negotiation.ts';
import { UNSTORED_TUI_SETTINGS, useAttention } from './screen/notify.ts';
import { effectiveTuiOf } from './live-tui-settings.ts';
import type { AttentionTerminal, WaitingNotice } from './screen/notify.ts';
import { approvalHeading, approvalWording, elicitationHeading, trustHeading } from './screen/prompt-panel.tsx';
import type { NotifyMode, TuiSettingsPort } from './screen/notify.ts';
import { UNREPORTED_COLOUR_HOST, applyAppearance, applyTheme, surfacedAppearanceOf, surfacesShown } from './screen/theme.ts';
import type { ColourHost, ThemeId } from './screen/theme.ts';
import { appendEntry, BANNER_KEY, toolOf, foldChildEvent, foldLiveEvent, foldReplayedEvent, foldSessionRecord, nextMode, promptTakesFocus, retireWaits, runCreated, runLeft, runStarting, sessionTokens, setThoughtWindow, subagentEnded, subagentStarted, thoughtWindowOf, WAITING_FOR_MODEL } from './transcript.ts';
import { selectableModes } from '../modes.ts';
import type { Entry, FoldStep, Folding } from './transcript.ts';
import type { OwnGeneration } from '../handover/mover.ts';
import { attachmentDigest } from '../handover/record.ts';
import type { HandoverAttachment, HandoverInput, HandoverNote } from '../handover/record.ts';
import { attachmentChangedText, attachmentUnreadableText } from '../handover/texts.ts';
import { createNoteReplay, createOrigins, entryOfNote, isLocalNote, positionOf, restoreToggles, togglesOf, viewOf } from './handover.ts';
import type { LocalNote, NoteReplay, TuiAdoption, TuiMovePort, TuiSnapshot, TuiSurface } from './handover.ts';
import { createHistoryFeed } from './screen/history-feed.ts';
import type { HistoryFeed } from './screen/history-feed.ts';
import { FOLLOWING } from './screen/viewport.ts';
import type { Position } from './screen/viewport.ts';

export type TuiOutcome = { error?: Error; reopen?: string; relaunchResuming?: string; screen?: CarriedScreen; terminalLive?: true };

export type InitialSessions = {
  current(): readonly SessionSummary[] | undefined;
  promise: Promise<readonly SessionSummary[] | undefined>;
};

export type AppProps = {
  backend: TuiBackend;
  terminal: ScreenTerminal;
  attentionTerminal?: AttentionTerminal;
  initialMode: PermissionMode | undefined;
  initialPrompt?: string;
  initialImages?: readonly string[];
  initialSkill?: string;
  reopen?: Reopen;
  screen?: CarriedScreen;
  initialSessions?: InitialSessions;
  startup?: StartupConfig;
  slash?: SlashRegistry;
  tasks?: BackgroundTasks;
  autoMode?: AutoModePort;
  shell?: ShellPort;
  webui?: WebUiPort;
  onRunCreated?: (runId: string) => void;
  onSessionChanged?: () => void;
  keys?: KeyTable;
  keyBindings?: KeyBindings;
  a11y?: AskedA11y;
  externalEditor?: ExternalEditorPort;
  copyOnSelect?: boolean;
  colour?: ColourHost;
  tuiSettings?: TuiSettingsPort;
  keySettleMs?: number;
  earlyInput?: EarlyInput;
  move?: TuiMovePort;
  updateStatus?: UpdateStatusSource;
  adoption?: TuiAdoption;
  now(): number;
  timers: ScreenTimers;
  timeZone?: string;
  onExit(outcome: TuiOutcome): void;
};

const UNKNOWN_ATTENTION_TERMINAL: AttentionTerminal = { osc9: false, tmux: false };

type DeferredInput = { readonly kind: 'key'; readonly event: KeyEvent; readonly pressed: KeyTable; readonly arrival: number } | { readonly kind: 'paste'; readonly text: string };

const unavailableAutoMode: AutoModePort = {
  check() {
    return Promise.reject(new Error('the auto-mode check is not available in this interface'));
  },
  status() {
    return Promise.reject(new Error('the auto-mode status is not available in this interface'));
  },
};

const unavailableShell: ShellPort = {
  run() {
    return Promise.reject(new Error('the shell commands are not available in this interface'));
  },
};

const EXTERNAL_EDITOR_UNAVAILABLE = 'the external editor is not available in this interface';

const unavailableExternalEditor: ExternalEditorPort = {
  edit() {
    return Promise.reject(new Error(EXTERNAL_EDITOR_UNAVAILABLE));
  },
  open() {
    return Promise.reject(new Error(EXTERNAL_EDITOR_UNAVAILABLE));
  },
};

export const STILL_STARTING_HINT = 'Still starting. Your text is kept.';
export const taskRunningHint = (keys: KeyTable): string => {
  const key = keys.keyHint('run.stop');
  return key === '' ? 'A run is working.' : `A run is working. ${key.charAt(0).toUpperCase()}${key.slice(1)} stops it.`;
};
export const EXIT_ARM_MS = 3000;
export const HISTORY_SEARCH_TITLE = 'History';

const isPlainKey = (event: KeyEvent, name: 'enter' | 'escape'): boolean => 'name' in event && event.name === name && !event.ctrl && !event.alt && !event.shift;

const USAGE_LIMIT_SCREEN = 'usage-limit';
const PLAN_BLOCK_SCREEN = 'plan-block';
const TOOL_VIEW_SCREEN = 'tool-view';
const SETTINGS_SCREEN = 'settings';
const TERMINAL_SCREEN = 'terminal';
const TERMINAL_CONTEXTS = ['terminal'] as const;
const SWAPPING_SCREEN = 'swapping';
const EMPTY_SCREEN = '\u001b[H\u001b[J';

type Size = { readonly columns: number; readonly rows: number };

const SEND_MARK_KEY: KeyEvent = { type: 'key', name: 'enter', ctrl: false, alt: false, shift: false, super: false, hyper: false, meta: false };

const sizeChanged = (now: Size, painted: Size | undefined): boolean => painted === undefined || now.columns !== painted.columns || now.rows !== painted.rows;

type InputDrag = { readonly anchor: number; readonly mode: 'char' | 'word' | 'line'; readonly start: number; readonly end: number; readonly selecting: boolean };

const extendedInputSelection = (state: EditorState, drag: InputDrag, offset: number): EditorState => {
  if (drag.mode === 'char') return selectRange(state, drag.anchor, offset);
  const range = drag.mode === 'word' ? wordRangeAt(state, offset) : lineRangeAt(state, offset);
  return offset < drag.start ? selectRange(state, drag.end, range.start) : selectRange(state, drag.start, range.end);
};

const paintDue = (shown: boolean, screen: ScreenMode, size: Size, altScreenHeld: boolean, painted: Size | undefined): boolean =>
  (screen === 'scrollback' && shown) !== altScreenHeld || (shown && sizeChanged(size, painted));

const reprintDue = (screen: ScreenMode, size: Size, printed: Size | undefined, outdated: () => boolean): boolean => screen === 'scrollback' && (sizeChanged(size, printed) || outdated());

type ReprintWait = 'none' | 'waiting' | 'over';

export const exitHint = (key: string): string => `Press ${key} again to exit`;

type ExitAction = Extract<ActionId, 'prompt.interrupt' | 'prompt.exit'>;

const MENU_CONTEXTS: readonly KeyContext[] = ['menu'];
const SHELL_CONTEXTS: readonly KeyContext[] = ['shell'];
const EDITOR_CONTEXTS: readonly KeyContext[] = ['chat', 'global'];
const SUGGESTION_CONTEXTS: readonly KeyContext[] = ['suggestion'];
const AGENT_LIST_CONTEXTS: readonly KeyContext[] = ['agents'];

type ShownSuggestion = { readonly text: string; readonly generation: number; readonly dismissed: boolean };

const RUN_ENDS: Readonly<Partial<Record<RunView['status'], SuggestionRunEnd>>> = { COMPLETED: 'completed', FAILED: 'failed', CANCELLED: 'cancelled', STOPPED: 'stopped' };


const NO_MODEL_NOTE = messageOf('noModelConnected', 'tui');
const RESUBMIT_NOTICE = 'Signed in again. Retrying your last prompt.';

const PLAN_BLOCK_CODES: ReadonlySet<string> = new Set([PLAN_USE_NOT_ENABLED_CODE, PLAN_NOT_ELIGIBLE_CODE]);

const isUsageLimitCode = (code: string): boolean => USAGE_LIMIT_CODES.some((member) => member === code);

const CLEAR_SCREEN = '\u001b[2J\u001b[H';

const errorOf = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

const REPLAY_PREFETCH_CONCURRENCY = 6;

type Replay = { queue: ReplayQueue; before: number; notes: NoteReplay | undefined; coalesce?: 'deltas' };

type RecordedFollowItem =
  | { readonly kind: 'event'; readonly frame: RunEventFrame }
  | { readonly kind: 'childEvent'; readonly frame: RunEventFrame; readonly agent: string }
  | { readonly kind: 'childStarted'; readonly agent: string; readonly childRunId: string; readonly backlog: number; readonly model: string; readonly effort: ReasoningEffort | undefined }
  | { readonly kind: 'childEnded'; readonly agent: string; readonly childRunId: string; readonly end: ChildEnd }
  | { readonly kind: 'daemonStopping' };

type PrefetchedTerminalRun =
  | { readonly ok: true; readonly run: RunView; readonly items: readonly RecordedFollowItem[] }
  | { readonly ok: false; readonly error: unknown };

type ScreenFacts = { overlay: boolean; holdsScreen(): boolean; position: Position; tasks: BackgroundTasks; terminal: ScreenTerminal; flush(): Promise<void>; terminalPane: Pick<TerminalPaneView, 'attached' | 'focused'> };

const modelFactOf = (model: FooterModel | undefined): { model?: FooterModel } => (model === undefined ? {} : { model });

type Pointed =
  | { readonly place: 'panel' | 'menu' | 'agents' | 'viewport' | 'home'; readonly row: number; readonly range: readonly [number, number] | undefined }
  | { readonly place: 'info'; readonly row: number; readonly range: readonly [number, number] | undefined; readonly control: InfoControl };

type Hovered = Pointed & { readonly screen: string; readonly at: MouseEvent };

type SimpleDropUpState = { readonly kind: Exclude<DropUpKind, 'model'>; readonly items: readonly DropUpItem[]; readonly index: number; readonly top: number };

type ModelDropUpState = {
  readonly kind: 'model';
  readonly providers: readonly ModelDropUpProvider[];
  readonly providerIndex: number;
  readonly providerTop: number;
  readonly modelIndex: number;
  readonly modelTop: number;
  readonly activePane: 'providers' | 'models';
  readonly modelsOpen: boolean;
};

type DropUpState = SimpleDropUpState | ModelDropUpState;

const SIDEBAR_CONTEXTS: readonly KeyContext[] = ['sidebar'];
const DROP_UP_AVAILABILITY_BOUND_MS = 2000;
const DROP_UP_CATALOG_BOUND_MS = 5000;

const raceBounded = <T,>(
  timers: ScreenTimers,
  boundMs: number,
  parentSignal: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> => {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      timers.clearTimeout(bound);
      parentSignal.removeEventListener('abort', onParentAbort);
      fn();
    };
    const onAbort = (reason: unknown): void => {
      if (!controller.signal.aborted) controller.abort(reason);
      finish(() => reject(reason instanceof Error ? reason : new Error(String(reason))));
    };
    const onParentAbort = (): void => onAbort(parentSignal.reason);
    const bound = timers.setTimeout(() => onAbort(new Error(`timed out after ${boundMs} ms`)), boundMs);
    if (parentSignal.aborted) {
      onParentAbort();
      return;
    }
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
    work(controller.signal).then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
};

const scrolledDropUpTop = (currentTop: number, itemCount: number, visibleRows: number, delta: number): number => {
  const maxTop = Math.max(0, itemCount - Math.max(1, visibleRows - 1));
  return Math.max(0, Math.min(currentTop + delta, maxTop));
};

const connectionDraftOf = (connection: ResolvedConnection): Record<string, unknown> => ({
  adapter: connection.adapter,
  ...(connection.baseUrl === undefined ? {} : { baseUrl: connection.baseUrl }),
  provider: connection.provider,
  ...(connection.apiKeyEnv === undefined ? {} : { apiKeyEnv: connection.apiKeyEnv }),
  ...(connection.apiKeySecret === undefined ? {} : { apiKeySecret: connection.apiKeySecret }),
});

export function App(props: AppProps) {
  const { backend, terminal, onExit } = props;
  const { exit, waitUntilRenderFlush, suspendTerminal } = useApp();
  const { stdout, write: writeThroughInk } = useStdout();
  const terminalState = useSyncExternalStore(terminal.subscribe, terminal.state);
  const { columns: screenColumns, rows } = terminalState.size;
  const tuiSettings = props.tuiSettings ?? UNSTORED_TUI_SETTINGS;
  const askedA11y = props.a11y ?? NOTHING_ASKED;
  const [sidebarOn, setSidebarOn] = useState<boolean>(tuiSettings.initial.sidebar);
  const sidebarOnRef = useRef<boolean>(tuiSettings.initial.sidebar);
  const a11yInitial = a11yOf({ screenReader: tuiSettings.initial.screenReader, reducedMotion: tuiSettings.initial.reducedMotion }, askedA11y);
  const a11yScreenReaderRef = useRef<boolean>(a11yInitial.screenReader);
  const placeNow = useEffectEvent((): HostPlace => hostPlace(screenHostOf(settings.shown(), inspector.shown), terminal.state(), sidebarOnRef.current && !a11yScreenReaderRef.current));
  const [pointer] = useState(() => createColumnPointer(() => placeNow()));
  const columnTerminal = useMemo(() => inColumnTerminal(terminal, pointer), [terminal, pointer]);
  const [theme, setTheme] = useState<ThemeId>(tuiSettings.initial.theme);
  const [previewedTheme, setPreviewedTheme] = useState<ThemeId | undefined>(undefined);
  const [notify, setNotify] = useState<NotifyMode>(tuiSettings.initial.notify);
  const [copyOnSelect, setCopyOnSelect] = useState<boolean>(props.copyOnSelect ?? tuiSettings.initial.copyOnSelect);
  const settingsManageCallsRef = useRef<Set<string>>(new Set());
  const syncLiveTuiRef = useRef<(() => Promise<void>) | undefined>(undefined);
  applyTheme(previewedTheme ?? theme);
  const [waits] = useState(() =>
    createWaitStore(
      {
        openedAt: props.now(),
        phase: { kind: 'starting' },
        reconnectingSince: undefined,
        loading: undefined,
        commands: [],
        measuring: undefined,
        a11y: { screenReader: tuiSettings.initial.screenReader, reducedMotion: tuiSettings.initial.reducedMotion },
        adopting: props.adoption !== undefined,
      },
      (state) => {
        if (!a11yOf(state.a11y, askedA11y).screenReader || state.adopting) return undefined;
        const run = store.shown().state();
        const shownState = state.loading === undefined ? state : { ...state, loading: { ...state.loading, done: 0 } };
        const shownRun = run.awaitingPrompt ? { ...run, phase: undefined } : run;
        return waitingOf(waitFactsOf(shownState, shownRun, false))?.phase.text;
      },
      (text) => handover.appendWaitLine(text),
      (before, after, text) => {
        if (before.adopting && !after.adopting) return false;
        if (a11yOf(before.a11y, askedA11y).screenReader || !a11yOf(after.a11y, askedA11y).screenReader) return true;
        const run = store.shown();
        return !(run.open() !== undefined && run.state().phase?.kind === 'responding' && text === 'responding');
      },
    ),
  );
  const [, waitsChanged] = useReducer((count: number) => count + 1, 0);
  const waitState = waits.state();
  useEffect(() => {
    const stop = waits.subscribe(waitsChanged);
    if (waits.state() !== waitState) waitsChanged();
    return stop;
  }, [waits, waitState]);
  const { phase, reconnectingSince, measuring, commands, loading, a11y: storedA11y } = waitState;
  const a11y = a11yOf(storedA11y, askedA11y);
  a11yScreenReaderRef.current = a11y.screenReader;
  applyA11y(a11y);
  applyAppearance(surfacedAppearanceOf(props.colour ?? UNREPORTED_COLOUR_HOST, terminalState.backgroundColor, a11y.screenReader));
  const filled = surfacesShown();
  const [branch, setBranch] = useState<string | undefined>(undefined);
  const [branchReader] = useState(() => createBranchReader(() => readBranch(backend.cwd, backend.gitHeadFiles), setBranch));
  const folderTrusted = useRef(false);
  const readBranchWhenTrusted = (): void => {
    if (folderTrusted.current) branchReader.request();
  };
  const trustSettled = (decision: string): void => {
    folderTrusted.current = decision === 'trusted';
    readBranchWhenTrusted();
  };
  useEffect(() => () => branchReader.dispose(), [branchReader]);
  const [store] = useState(() => {
    const created = createTranscriptStore();
    if (props.startup !== undefined) created.append({ kind: 'banner', banner: { config: props.startup, model: { kind: 'unread' }, cwd: backend.cwd, notices: [], figure: true } }, BANNER_KEY);
    return created;
  });
  const [origins] = useState(() => createOrigins(store));
  useEffect(() => origins.stop, [origins]);
  const visible = store.shown();
  useSyncExternalStore(visible.subscribe, visible.version);
  const transcript = visible.state();
  const [agents, setAgents] = useState(() => createAgentViews(backend.planProfiles));
  const agentsRef = useRef(agents);
  const inspectorRef = useRef<InspectorController | undefined>(undefined);
  useSyncExternalStore(agents.subscribe, agents.version);
  const shownAgent = agents.shown();
  const viewedLive = shownAgent?.store ?? store;
  const viewed = viewedLive.shown();
  useSyncExternalStore(viewed.subscribe, viewed.version);
  const [listFocus, setListFocus] = useState<ViewTarget | undefined>(undefined);
  const listFocusRef = useRef<ViewTarget | undefined>(undefined);
  const listTargetsRef = useRef<readonly ViewTarget[]>([]);
  const listSeen = useRef<{ rows: string; drawn: boolean }>({ rows: '', drawn: false });
  const listPress = useRef<{ row: number; col: number } | undefined>(undefined);
  const infoPress = useRef<{ control: InfoControl; row: number; col: number } | undefined>(undefined);
  const homePress = useRef<{ card: number; row: number; col: number } | undefined>(undefined);
  const inputDrag = useRef<InputDrag | undefined>(undefined);
  const [inputClicks] = useState(() => createClickCounter<number>(() => props.now(), (left, right) => left === right));
  const sidebarPress = useRef<{ row: number; col: number } | undefined>(undefined);
  const [sidebarFocus, setSidebarFocus] = useState<SidebarTargetEntry | undefined>(undefined);
  const sidebarFocusRef = useRef<SidebarTargetEntry | undefined>(undefined);
  const [sidebarScroll, setSidebarScrollState] = useState<SidebarScroll>({ sessions: 0, agents: 0 });
  const sidebarScrollRef = useRef<SidebarScroll>({ sessions: 0, agents: 0 });
  const sidebarRevealRef = useRef<{ readonly afterSeq: number } | undefined>(undefined);
  const [sidebarHoveredRow, setSidebarHoveredRow] = useState<number | undefined>(undefined);
  const [dropUp, setDropUpState] = useState<DropUpState | undefined>(undefined);
  const dropUpRef = useRef<DropUpState | undefined>(undefined);
  const [dropUpTooltip, setDropUpTooltipState] = useState<DropUpTooltipSource | undefined>(undefined);
  const dropUpTooltipRef = useRef<DropUpTooltipSource | undefined>(undefined);
  const dropUpCheckRef = useRef<AbortController | undefined>(undefined);
  const dropUpFetchControllersRef = useRef<Map<string, AbortController>>(new Map());
  const dropUpStartedFetchesRef = useRef<Set<string>>(new Set());
  const dropUpEditRef = useRef<ModelsEdit | undefined>(undefined);
  const dropUpOpenSeq = useRef(0);
  const dropUpAllowedRef = useRef(false);
  const sameDropUpTooltip = (a: DropUpTooltipSource | undefined, b: DropUpTooltipSource | undefined): boolean => {
    if (a === b) return true;
    if (a === undefined || b === undefined || a.source !== b.source) return false;
    if (a.source === 'keyboard') return true;
    if (b.source !== 'hover' || a.pane !== b.pane) return false;
    if ('back' in a || 'back' in b) return 'back' in a && 'back' in b;
    return a.index === b.index;
  };
  const setDropUpTooltip = (next: DropUpTooltipSource | undefined): void => {
    if (sameDropUpTooltip(dropUpTooltipRef.current, next)) return;
    dropUpTooltipRef.current = next;
    setDropUpTooltipState(next);
  };
  const cancelDropUpCheck = (): void => {
    dropUpOpenSeq.current += 1;
    dropUpCheckRef.current?.abort();
    dropUpCheckRef.current = undefined;
    for (const controller of dropUpFetchControllersRef.current.values()) controller.abort();
    dropUpFetchControllersRef.current.clear();
    dropUpStartedFetchesRef.current.clear();
    dropUpEditRef.current = undefined;
  };
  const setDropUp = (next: DropUpState | undefined): void => {
    if (next === undefined) {
      cancelDropUpCheck();
      setDropUpTooltip(undefined);
    }
    dropUpRef.current = next;
    setDropUpState(next);
  };
  const [homeFocusCard, setHomeFocusCard] = useState<number | undefined>(undefined);
  const homeFocusRef = useRef<number | undefined>(undefined);
  const [sidebarSessions, setSidebarSessions] = useState<readonly SessionSummary[]>(() => props.initialSessions?.current() ?? []);
  const sidebarSessionsRef = useRef<readonly SessionSummary[]>(sidebarSessions);
  const sessionsReadSeq = useRef(0);
  const renderedScreen = useRef<string | undefined>(undefined);
  const drawnScreen = useRef<string | undefined>(undefined);
  const altScreenHeld = useRef(false);
  const [altScreenShown, setAltScreenShown] = useState(false);
  const arrivals = useRef(0);
  const arrivedScreen = useRef<string | undefined>(undefined);
  const frameWatch = useRef<{ readonly terminal: ScreenTerminal; readonly stop: () => void } | undefined>(undefined);
  const answerMark = useRef<{ readonly arrival: number; sync: boolean } | undefined>(undefined);
  const followingKeys = useRef<Array<{ readonly event: KeyEvent; readonly pressed: KeyTable; readonly arrival: number }>>([]);
  const drainingKeys = useRef(false);
  const afterKeptQueue = useRef<DeferredInput[]>([]);
  const afterKeptScheduled = useRef(false);
  const afterKeptTimer = useRef<unknown>(undefined);
  const unmounted = useRef(false);
  const activeKeyArrival = useRef<number | undefined>(undefined);
  const pendingQueue = useRef<{ readonly arrival: number; cancel(): void } | undefined>(undefined);
  const cancelPendingRun = useRef(false);
  const pendingStartCancel = useRef<{ readonly viewSeq: number; cancelled: boolean } | undefined>(undefined);
  const sessionViewSeq = useRef(0);
  const sessionViewAbort = useRef(new AbortController());
  const sessionSwitchSeq = useRef(0);
  const runSeenSeqRef = useRef(0);
  const seenPromptIdsRef = useRef(new Set<string>());
  const [backgroundActivity, setBackgroundActivity] = useState<ReadonlyMap<string, SessionActivity>>(() => new Map());
  const opSeq = useRef(0);
  const runSeq = useRef(0);
  const { now, timers } = props;
  const baseSlash = props.slash ?? createSlashRegistry(DEFAULT_SLASH_COMMANDS);
  const ownTasks = useRef<BackgroundTasks>(props.tasks ?? createBackgroundTasks());
  const tasks = props.tasks ?? ownTasks.current;
  const lastAutoNotice = useRef<AutoNoticePair | undefined>(undefined);
  const [skillSlash, setSkillSlash] = useState<readonly SlashCommand[]>([]);
  const delegatingFlows: PlanFlows = {
    login: (args) => flows.login(args),
    logout: () => flows.logout(),
    modelPicker: (current) => flows.modelPicker(current),
    addModelWay: (way) => flows.addModelWay(way),
    providerFlow: (profile) => flows.providerFlow(profile),
    catalogPicker: (profile, account) => flows.catalogPicker(profile, account),
    welcome: (listed) => flows.welcome(listed),
    usageLimit: (profile) => flows.usageLimit(profile),
    providerUsageLimit: () => flows.providerUsageLimit(),
    planUseNotEnabled: (profile, account) => flows.planUseNotEnabled(profile, account),
    notEligible: (profile) => flows.notEligible(profile),
  };
  const [agentView, setAgentViewState] = useState<AgentSessionView | undefined>(undefined);
  const agentViewRef = useRef<AgentSessionView | undefined>(undefined);
  const [agentEffort, setAgentEffort] = useState<string | undefined>(undefined);
  const agentShadowNoted = useRef<{ readonly sessionId?: string | undefined; readonly text: string }>({ text: '' });
  const setAgentView = (next: AgentSessionView | undefined): void => {
    agentViewRef.current = next;
    setAgentViewState(next);
  };
  const seenSession = (session: SessionView): void => {
    setAgentView(session.agent);
    setAgentEffort(session.agent === undefined ? undefined : session.effort);
  };
  const ownSlash = [...sessionSlashCommands(baseSlash.list(), delegatingFlows), ...skillSlash];
  const agentSlash = agentSlashCommands(agentView, new Set(ownSlash.flatMap(namesOf)));
  const slash = createSlashRegistry([...agentAdaptedCommands(ownSlash, agentView), ...agentSlash.commands]);
  const [editor, setEditor] = useState<EditorState>(() => applyEarlyInput(emptyEditor(), props.earlyInput?.take() ?? []));
  const [mode, setModeState] = useState<PermissionMode>(props.initialMode ?? DEFAULT_PERMISSION_MODE);
  const [bypassAllowed, setBypassAllowed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState<MomongaModelEntry | undefined>(undefined);
  const [sessionModel, setSessionModel] = useState<string | undefined>(undefined);
  const [sessionEffort, setSessionEffort] = useState<ReasoningEffort | undefined>(undefined);
  const [sessionOutputStyle, setSessionOutputStyle] = useState<OutputStyle | undefined>(undefined);
  const entriesRef = useRef<readonly MomongaModelEntry[]>([]);
  const sessionEffortRef = useRef<ReasoningEffort | undefined>(undefined);
  const effortNotedRef = useRef(false);
  const [entriesVersion, setEntriesVersion] = useState(0);
  const [notices, setNotices] = useState<readonly string[]>([]);
  const noticesRef = useRef<readonly string[]>(notices);
  const screenWarningsRef = useRef<readonly string[]>([]);
  const [displays, setDisplays] = useState<ReadonlyMap<string, string>>(new Map());
  const displaysRef = useRef<ReadonlyMap<string, string>>(new Map());
  const [found] = useState(createFoundServers);
  const [modelChanges] = useState(createKeyedSerializer);
  const unconfiguredModel = useRef(false);
  const capabilities: ChainCapabilities | undefined = model === undefined || !isChainCapabilities(model.capabilities) ? undefined : model.capabilities;
  const [attachments, setAttachmentsState] = useState<readonly Attachment[]>([]);
  const [attachOn, setAttachOn] = useState(tuiSettings.initial.attachFileMentions);
  const [, setSuggestionsOnState] = useState(tuiSettings.initial.promptSuggestions);
  const suggestionsOnRef = useRef(tuiSettings.initial.promptSuggestions);
  const [, setSuggestionState] = useState<ShownSuggestion | undefined>(undefined);
  const suggestionRef = useRef<ShownSuggestion | undefined>(undefined);
  const suggestionGeneration = useRef(0);
  const suggestionAsk = useRef<AbortController | undefined>(undefined);
  const renderedGhost = useRef<number | undefined>(undefined);
  const drawnGhost = useRef<number | undefined>(undefined);
  const arrivedGhost = useRef<number | undefined>(undefined);
  const imageCount = useRef(0);
  const shellRunning = useRef(false);
  const setReconnectingSince = (since: number | undefined): void => waits.update((state) => (state.reconnectingSince === since ? state : { ...state, reconnectingSince: since }));
  const setMeasuring = (next: WaitState['measuring']): void => waits.update((state) => (state.measuring === next ? state : { ...state, measuring: next }));
  const setLoading = (next: Loading | undefined): void => waits.update((state) => (state.loading === next ? state : { ...state, loading: next }));
  const setAdopting = (next: boolean): void => waits.update((state) => (state.adopting === next ? state : { ...state, adopting: next }));
  const addCommand = (command: WaitingPhase): void => waits.update((state) => ({ ...state, commands: [...state.commands, command] }));
  const dropCommand = (command: WaitingPhase): void => waits.update((state) => ({ ...state, commands: state.commands.filter((other) => other !== command) }));
  const [probe, setProbe] = useState<{ sessionId: string | undefined; model: string; retryAfterSeconds: number; announce: boolean; seq: number } | undefined>(undefined);
  const [followedSession, setFollowedSession] = useState<{ id: string; after: number; cwd: string } | undefined>(undefined);
  const [switching, setSwitching] = useState(false);
  const [hovered, setHovered] = useState<Hovered | undefined>(undefined);
  const hoveredRef = useRef<Hovered | undefined>(undefined);
  const [historyGeneration, setHistoryGeneration] = useState(0);
  const { adoption, move } = props;
  const [feed, setFeed] = useState(() => createHistoryFeed(adoption?.record.printed ?? 0));
  const feedRef = useRef(feed);
  const shownFeedRef = useRef<HistoryFeed>(feed);
  const sourceRef = useRef<ViewSource | undefined>(undefined);
  const shownSourceRef = useRef<ViewSource | undefined>(undefined);
  const printedAt = useRef<Size | undefined>(adoption?.record.size ?? terminal.state().size);
  const reprintWait = useRef<ReprintWait>('none');
  const [, reprintWaitEnded] = useReducer((count: number) => count + 1, 0);
  const renderedReprint = useRef(false);
  const reprintWantedIn = (state: { screen: ScreenMode; size: Size }): boolean => {
    const source = shownSourceRef.current;
    return reprintDue(state.screen, state.size, printedAt.current, () => source !== undefined && shownFeedRef.current.outdated(source));
  };
  const [erased, setErased] = useState(false);
  const phaseRef = useRef<Phase['kind']>('starting');
  const modelReadSeq = useRef(0);
  const modelReadingRef = useRef(false);
  const [modelReading, setModelReading] = useState(false);
  const readingRef = useRef(false);
  const switchingRef = useRef(false);
  const toolViewOpening = useToolViewOpening();
  const startsFromRecord = useRef(adoption !== undefined);
  const openedSession = useRef<{ id: string; hasRun: boolean; createdAt: number } | undefined>(undefined);
  const initialPromptSent = useRef(false);
  const exitDecided = useRef<Promise<void> | undefined>(undefined);
  const runIdRef = useRef<string | undefined>(undefined);
  const editorRef = useRef<EditorState>(editor);
  const attachmentsRef = useRef<readonly Attachment[]>([]);
  const [waitingMessages, setWaitingState] = useState<readonly InboxRowView[]>([]);
  const waitingRef = useRef<readonly InboxRowView[]>([]);
  const lastEndedRun = useRef<RunView | undefined>(undefined);
  const followingQueued = useRef(false);
  const betweenRuns = useRef(false);
  const [profiles, setProfiles] = useState<readonly PlanProfileView[]>([]);
  const [servedTarget, setServedTarget] = useState<string | undefined>(undefined);
  const sessionModelRef = useRef<string | undefined>(undefined);
  const signInFailedRun = useRef<{ text: string; options: StartRunOptions; sessionModel: string } | undefined>(undefined);
  const busyRef = useRef(false);
  const promptNotes = useRef<readonly string[]>([]);
  const sentMessages = useRef(new Map<string, { message: HeldMessage; attachments: readonly Attachment[] }>());
  const facts = useRef<ScreenFacts>({ overlay: false, holdsScreen: () => false, position: FOLLOWING, tasks, terminal, flush: waitUntilRenderFlush, terminalPane: { attached: () => false, focused: () => false } });
  const [handover] = useState(() => {
    let suspended = false;
    let undrawn: LocalNote[] = [];
    const appendLocal = (entry: Entry): void => {
      if (isLocalNote(entry)) {
        origins.noted(entry);
        if (suspended) {
          undrawn.push(entry);
          return;
        }
      }
      appendEntry(store, entry);
    };
    const appendWaitLine = (text: string): void => {
      appendEntry(store, { kind: 'wait', text });
    };
    const printedInScrollback = (): number => {
      const handed = feedRef.current.handed();
      let count = 0;
      for (let index = 0; index < handed && index < store.count(); index += 1) {
        if (store.at(index).entry.kind !== 'wait') count += 1;
      }
      return count;
    };
    const snapshot = (): TuiSnapshot | undefined => {
      const opened = openedSession.current;
      if (opened === undefined) return undefined;
      const state = facts.current.terminal.state();
      const current = editorRef.current;
      return {
        kind: 'tui',
        session: opened.id,
        lastSeq: origins.applied(),
        neg: state.negotiation,
        hint: NEWLINE_HINT[state.negotiation],
        size: state.size,
        ...(state.screen === 'fullscreen' ? { view: viewOf(facts.current.position, origins), toggles: togglesOf(store) } : { printed: printedInScrollback() }),
        input: { text: current.text, cursor: current.cursor, historyIndex: current.historyIndex ?? null, draft: current.draft, draftPastes: current.draftPastes.map((paste) => ({ ...paste })), pastes: current.pastes.map((paste) => ({ ...paste })), pasteCount: current.pasteCount, shell: current.shell, draftShell: current.draftShell },
        attachments: heldAttachments(attachmentsRef.current, current.pastes).map((attachment) => ({ file: attachment.file, sha256: attachmentDigest(attachment.image) })),
        notes: origins.notes(),
        ...(facts.current.terminalPane.attached() ? { terminal: { focused: facts.current.terminalPane.focused() } } : {}),
      };
    };
    const quiet = (own: OwnGeneration): boolean => {
      const state = store.state();
      const now = facts.current;
      if (openedSession.current === undefined || phaseRef.current !== 'ready' || now.overlay || now.holdsScreen()) return false;
      if (readingRef.current || switchingRef.current || shellRunning.current || now.tasks.count() > 0) return false;
      if ((state.approval !== undefined && own === 'live') || state.elicitation !== undefined) return false;
      const terminalNow = now.terminal.state();
      if (terminalNow.screen === 'fullscreen') return true;
      if (!feedRef.current.unbroken() || reprintWantedIn(terminalNow)) return false;
      return sourceRef.current === undefined || !feedRef.current.pending(sourceRef.current, store.settledAt);
    };
    const surface: TuiSurface = {
      session: () => openedSession.current?.id,
      quiet,
      snapshot,
      suspend: async () => {
        suspended = true;
        if (facts.current.terminal.state().screen !== 'scrollback') return;
        setErased(true);
        await facts.current.flush();
      },
      resume: () => {
        suspended = false;
        setErased(false);
        const kept = undrawn;
        undrawn = [];
        for (const entry of kept) appendEntry(store, entry);
      },
      say: (text) => appendLocal({ kind: 'info', text }),
      warn: (text) => appendLocal({ kind: 'notice', level: 'warning', text }),
    };
    return { appendLocal, appendWaitLine, surface };
  });
  const fixedKeys = props.keys ?? DEFAULT_KEY_TABLE;
  const fixedBindings = useMemo(() => fixedKeyBindings(fixedKeys), [fixedKeys]);
  const bindings = props.keyBindings ?? fixedBindings;
  const keys = useSyncExternalStore(bindings.subscribe, bindings.table);
  const chord = useRef<KeySpec | undefined>(undefined);
  const warn = useEffectEvent((text: string): void => handover.appendLocal({ kind: 'notice', level: 'warning', text }));
  useEffect(() => bindings.listen((text) => warn(text)), [bindings]);
  const externalEditor = props.externalEditor ?? unavailableExternalEditor;
  const [hint, setHint] = useState<string | undefined>(undefined);
  const armedExit = useRef<{ action: ExitAction; timer: unknown } | undefined>(undefined);
  const waitingNotice = (): WaitingNotice | undefined => {
    if (phase.kind === 'trust') return { heading: trustHeading(phase.path), namesFolder: true };
    const { approval, elicitation } = transcript;
    if (approval !== undefined) return { heading: approvalHeading(approval, approvalWording(approval, (callId) => toolOf(visible, callId)).title), namesFolder: false };
    if (elicitation !== undefined) return { heading: elicitationHeading(elicitation, toolOf(visible, elicitation.callId)?.title ?? elicitation.callId), namesFolder: false };
    return undefined;
  };
  const attention = useAttention({
    terminal,
    cwd: backend.cwd,
    working: busy,
    waiting: waitingNotice(),
    notify,
    attentionTerminal: props.attentionTerminal ?? UNKNOWN_ATTENTION_TERMINAL,
    timers,
    reducedMotion: a11y.reducedMotion,
  });

  const enterPhase = (next: Phase): void => {
    phaseRef.current = next.kind;
    waits.update((state) => ({ ...state, phase: next }));
    const shown = store.byKey(BANNER_KEY)?.entry;
    if (shown?.kind === 'banner') showBanner(bannerModelIn(next.kind, sessionModelRef.current, sessionEffortRef.current, modelReadingRef.current), shown.banner.notices, shown.banner.figure);
  };

  const renewHistory = (): void => {
    printedAt.current = terminal.state().size;
    const fresh = createHistoryFeed();
    feedRef.current = fresh;
    if (agentsRef.current.shown() === undefined) shownFeedRef.current = fresh;
    setFeed(fresh);
    setHistoryGeneration((generation) => generation + 1);
  };

  const setBusyState = (value: boolean): void => {
    busyRef.current = value;
    setBusy(value);
  };

  const setAttachments = (next: readonly Attachment[]): void => {
    attachmentsRef.current = next;
    setAttachmentsState(next);
  };

  const replaceEditor = (next: EditorState): void => {
    editorRef.current = next;
    setEditor(next);
  };

  const append = handover.appendLocal;

  const decideExit = (outcome: TuiOutcome, detach?: 'prompt_input_exit' | 'resume'): Promise<void> => {
    exitDecided.current ??= (async () => {
      const decided = detach === undefined ? outcome : await backend.detachClient(detach).then(() => outcome, (error: unknown): TuiOutcome => ({ error: errorOf(error) }));
      const opened = openedSession.current;
      const terminalLive = pane.live();
      pane.sessionLeft();
      onExit(decided.relaunchResuming === undefined && opened !== undefined && (opened.hasRun || terminalLive) ? { ...decided, reopen: opened.id, ...(terminalLive ? { terminalLive: true } : {}) } : decided);
      exit();
    })();
    return exitDecided.current;
  };

  const exiting = (): boolean => exitDecided.current !== undefined;

  const finish = (outcome: TuiOutcome): void => void decideExit(outcome);

  const leavingScreen = (): CarriedScreen | undefined => (openedSession.current === undefined ? undefined : { carry: openedSession.current.id });

  const relaunchResuming = (sessionId: string): Promise<void> => {
    const leaving = leavingScreen();
    return decideExit({ relaunchResuming: sessionId, ...(leaving === undefined ? {} : { screen: leaving }) }, 'resume');
  };

  const leaveFromPrompt = (): void => void decideExit({}, 'prompt_input_exit');

  const attachClient = (source: 'startup' | 'resume' | 'clear'): Promise<void> => backend.attachClient(source);

  const adoptClient = (clientId: string): Promise<void> => backend.adoptClient(clientId);

  const fail = (error: unknown): void => {
    finish({ error: errorOf(error) });
  };

  const note = (text: string): void => {
    append({ kind: 'info', text });
  };

  const commandOutput = (text: string): void => {
    append({ kind: 'info', text, tone: 'output' });
  };

  const warningNote = (text: string): void => {
    append({ kind: 'notice', level: 'warning', text });
  };

  const failedNote = (text: string): void => {
    append({ kind: 'error', text });
  };

  const runCancellable = <T,>(work: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const step = currentStep();
    opSeq.current += 1;
    const seq = opSeq.current;
    return tasks.run(
      async (signal) => {
        if (signal.aborted) throw new Abandoned();
        try {
          return await untilAborted(signal, work(signal));
        } catch (error) {
          if (signal.aborted) throw new Abandoned();
          throw error;
        }
      },
      step === undefined ? { seq } : { signal: step.signal, seq },
    );
  };

  const waitFor = <T,>(
    phase: string,
    work: (signal: AbortSignal, updatePhase?: (phase: string) => void) => Promise<T>,
    words: string = phase,
  ): Promise<T> => {
    const shown = prompts.waitWords(words);
    const waiting: WaitingPhase = { text: phase, startedAt: now() };
    if (shown === undefined) addCommand(waiting);
    return runCancellable((signal) => work(signal, (next) => shown?.update(next))).finally(() => {
      shown?.done();
      dropCommand(waiting);
    });
  };

  const reportError = (error: unknown): void => {
    append({ kind: 'error', text: describeFailure(error) });
  };

  const reportFlowError = (error: unknown): void => {
    if (!isAbandoned(error)) reportError(error);
  };

  const showSuggestion = (next: ShownSuggestion | undefined): void => {
    suggestionRef.current = next;
    setSuggestionState(next);
  };

  const dropSuggestion = (): void => {
    suggestionAsk.current?.abort();
    suggestionAsk.current = undefined;
    suggestionGeneration.current += 1;
    showSuggestion(undefined);
  };

  const dismissSuggestion = (): void => {
    const shown = suggestionRef.current;
    if (shown !== undefined) showSuggestion({ ...shown, dismissed: true });
  };

  const askSuggestion = useEffectEvent((run: RunView, compaction: boolean): void => {
    const runEnd = RUN_ENDS[run.status];
    if (run.parentRunId !== null || runEnd === undefined) return;
    if (!suggestionAskOf({ enabled: suggestionsOnRef.current, screenReader: a11y.screenReader, runEnd, compaction, draft: editorRef.current.text, queued: waitingRef.current.length, mode })) return;
    const controller = new AbortController();
    const generation = suggestionGeneration.current;
    suggestionAsk.current = controller;
    backend
      .suggest(run.id, controller.signal)
      .then((text) => {
        if (generation !== suggestionGeneration.current) return;
        suggestionAsk.current = undefined;
        if (text !== null) showSuggestion({ text, generation, dismissed: false });
      })
      .catch(reportError);
  });

  useEffect(
    () => () => {
      suggestionAsk.current?.abort();
    },
    [],
  );

  const shownModel = (stored: string): string => displaysRef.current.get(stored) ?? stored;

  const displaysSettled = useRef<Promise<void>>(Promise.resolve());

  const readDisplays = (): Promise<ReadonlyMap<string, string>> => {
    const reading = listDisplays();
    displaysSettled.current = reading.then(
      () => undefined,
      () => undefined,
    );
    return reading;
  };

  const listDisplays = async (): Promise<ReadonlyMap<string, string>> => {
    const entries = await backend.models();
    entriesRef.current = entries;
    setEntriesVersion((version) => version + 1);
    const read = displayMapOf(listingViewsOf(entries));
    displaysRef.current = read;
    setDisplays(read);
    store.update({ shownModels: read });
    return read;
  };

  const bannerOf = (shownModel: BannerModel, shownNotices: readonly string[], figure: boolean): StartupBanner | undefined =>
    props.startup === undefined ? undefined : { config: props.startup, model: shownModel, cwd: backend.cwd, notices: shownNotices, figure };

  const connectedModel = (stored: string, chosen?: ReasoningEffort, reading = modelReadingRef.current): BannerModel => {
    const effort = shownEffort(entriesRef.current, stored, chosen);
    return { kind: 'connected', name: shownModel(stored), ...(effort === undefined ? {} : { effort }), ...(reading ? { reading: true } : {}) };
  };

  const noteEffortChoice = (model: string, chosen: ReasoningEffort | undefined): void => {
    const inForce = effortInForce(entriesRef.current, model, chosen);
    if (inForce === undefined || effortNotedRef.current) return;
    const declared = declaredReasoning(entriesRef.current, model);
    if (!declared.known) return;
    effortNotedRef.current = true;
    const text = effortChoiceText(declared, inForce, shownModel(model));
    if (text !== undefined) note(text);
  };

  const bannerModelIn = (kind: Phase['kind'], model: string | undefined, effort: ReasoningEffort | undefined, reading = modelReadingRef.current): BannerModel => {
    if (kind === 'starting' || kind === 'trust') return { kind: 'unread' };
    return kind === 'ready' && model !== undefined ? connectedModel(model, effort, reading) : { kind: 'not-connected', login: kind === 'unconnected' };
  };

  const showBanner = (shownModel: BannerModel, shownNotices: readonly string[], figure: boolean): void => {
    const banner = bannerOf(shownModel, shownNotices, figure);
    if (banner === undefined) return;
    if (store.byKey(BANNER_KEY) === undefined) store.append({ kind: 'banner', banner }, BANNER_KEY);
    else store.change(BANNER_KEY, () => ({ kind: 'banner', banner }));
  };

  const bannerNotices = (): readonly string[] => [...noticesRef.current, ...screenWarningsRef.current];

  const bannerHanded = (): boolean => {
    const banner = store.byKey(BANNER_KEY);
    if (banner === undefined) return false;
    const index = store.indexOfId(banner.id);
    return index !== undefined && index < feedRef.current.handed();
  };

  const setBannerReading = (next: boolean): void => {
    const value = next && !bannerHanded();
    modelReadingRef.current = value;
    setModelReading(value);
  };

  const syncCurrentBanner = (): void => {
    const shown = store.byKey(BANNER_KEY)?.entry;
    if (shown?.kind !== 'banner') return;
    showBanner(bannerModelIn(phaseRef.current, sessionModelRef.current, sessionEffortRef.current, modelReadingRef.current), bannerNotices(), shown.banner.figure);
  };

  const endMeasuring = (): void => {
    setProbe(undefined);
    setMeasuring(undefined);
  };

  const beginModelRead = (showAnnounce: boolean, unreadAnnounce = showAnnounce): void => {
    modelReadSeq.current += 1;
    const seq = modelReadSeq.current;
    endMeasuring();
    setBannerReading(true);
    syncCurrentBanner();
    void backend.model().then(
      (entry) => showModel(entry, showAnnounce, seq),
      (error: unknown) => modelUnread(error, unreadAnnounce, seq),
    );
  };

  const cancelModelRead = (): void => {
    modelReadSeq.current += 1;
    endMeasuring();
    setBannerReading(false);
    syncCurrentBanner();
  };

  const rereadModel = (): void => beginModelRead(false, true);

  const applyEffort = async (chosen: ReasoningEffort | null): Promise<void> => {
    overlayPorts.closeScreen();
    const session = await runCancellable(() => backend.setEffort(chosen));
    sessionEffortRef.current = ownEffortOf(session.effort);
    setSessionEffort(ownEffortOf(session.effort));
    seenSession(session);
    rereadModel();
  };

  const agentFailed = (error: unknown): void => {
    note(errorOf(error).message);
  };

  const applyAgentEffort = async (chosen: string | null): Promise<void> => {
    overlayPorts.closeScreen();
    const session = await runCancellable(() => backend.setEffort(chosen));
    seenSession(session);
  };

  const applyAgentMode = async (chosen: string): Promise<void> => {
    overlayPorts.closeScreen();
    const session = await runCancellable(() => backend.setAgentMode(chosen));
    seenSession(session);
    const named = agentChoicesOfKind(session.agent, 'mode')?.options.find((choice) => choice.value === chosen);
    if (named !== undefined) view.showToast(agentChoiceLabel(named));
  };

  const applyOutputStyle = async (chosen: OutputStyle | null): Promise<void> => {
    overlayPorts.closeScreen();
    if (backend.setOutputStyle === undefined) return;
    const session = await runCancellable(() => backend.setOutputStyle!(chosen));
    setSessionOutputStyle(session.outputStyle);
  };

  const resetTranscript = (): void => {
    if (sessionModelRef.current === undefined) {
      modelReadSeq.current += 1;
      endMeasuring();
      modelReadingRef.current = false;
      setModelReading(false);
    }
    const fresh = createAgentViews(backend.planProfiles);
    agentsRef.current = fresh;
    setAgents(fresh);
    seenRootRuns.current.clear();
    agentShadowNoted.current = { text: '' };
    externalWakePending.current = false;
    lastEndedRun.current = undefined;
    pendingQueue.current = undefined;
    sentMessages.current.clear();
    if (waitingRef.current.length > 0) setWaitingMessages([]);
    runSeenSeqRef.current = 0;
    seenPromptIdsRef.current.clear();
    dropSuggestion();
    chooseRow(undefined);
    focusSidebar(undefined);
    focusHomeCard(undefined);
    waits.around(() => store.reset());
    renewHistory();
    screenWarningsRef.current = [];
    showBanner(bannerModelIn(phaseRef.current, sessionModelRef.current, sessionEffortRef.current, modelReadingRef.current), bannerNotices(), true);
  };

  const switchScreen = async (next: ScreenMode): Promise<void> => {
    if (terminal.state().screen !== next) {
      switchingRef.current = true;
      setSwitching(true);
      await waitUntilRenderFlush();
      terminal.setScreen(next);
      renewHistory();
      switchingRef.current = false;
      setSwitching(false);
    }
    note(`screen: ${next}`);
  };

  const showAutoNotice = (session: SessionView): void => {
    const view = session.autoClassifier;
    if (session.permissionMode !== 'auto' || view === undefined) return;
    if (!autoNoticeDue(lastAutoNotice.current, view)) return;
    lastAutoNotice.current = { key: view.key, measurement: view.measurement };
    note(autoModeNotice({ view, surface: 'tui', shownModel: displays.get(view.model) ?? view.model }));
  };

  const modelUnread = (error: unknown, announce = true, seq = modelReadSeq.current): void => {
    if (seq !== modelReadSeq.current) return;
    endMeasuring();
    setBannerReading(false);
    syncCurrentBanner();
    if (announce) warningNote(modelUnreadText(error));
  };

  const showModel = (entry: MomongaModelEntry, announce = true, seq = modelReadSeq.current): void => {
    if (seq !== modelReadSeq.current) return;
    endMeasuring();
    setModel(entry);
    entriesRef.current = [...entriesRef.current.filter((known) => known.id !== entry.id), entry];
    setEntriesVersion((version) => version + 1);
    const readiness = agentReadiness(entry.capabilities);
    if (readiness.state === 'probing') {
      setMeasuring({ since: now(), state: readiness.measuring });
      setProbe({ sessionId: openedSession.current?.id, model: entry.id, retryAfterSeconds: readiness.retryAfterSeconds, announce, seq });
      return;
    }
    setBannerReading(false);
    syncCurrentBanner();
    if (announce && entry.id === sessionModelRef.current) noteEffortChoice(entry.id, sessionEffortRef.current);
    const text = readinessNoticeOf(readiness, 'tui');
    if (text !== undefined && announce) append({ kind: 'notice', level: 'warning', text });
  };

  const applySidebarSessions = (listed: readonly SessionSummary[], seq: number): void => {
    sidebarSessionsRef.current = listed;
    setSidebarSessions(listed);
    if (openedSession.current !== undefined) {
      backgroundSessions.syncFromList(listed, openedSession.current.id);
      revealOpenSession(listed, seq);
    }
  };

  const refreshSidebarSessions = (): void => {
    sessionsReadSeq.current += 1;
    const seq = sessionsReadSeq.current;
    void backend.sessions().then(
      (listed) => {
        if (seq !== sessionsReadSeq.current || unmounted.current) return;
        applySidebarSessions(listed, seq);
      },
      () => undefined,
    );
  };

  const showSession = async (session: SessionView, paneFocused: boolean): Promise<void> => {
    const viewSeq = sessionViewSeq.current;
    pane.sessionLeft();
    openedSession.current = { id: session.id, hasRun: session.latestRunId !== null, createdAt: session.createdAt };
    props.onSessionChanged?.();
    pane.sessionShown(session.id, paneFocused);
    inspectorRef.current?.resetSession({ id: session.id, cwd: session.cwd, model: session.model });
    const reading = readDisplays();
    backgroundSessions.syncFromList(sidebarSessionsRef.current, session.id);
    refreshSidebarSessions();
    sidebarRevealRef.current = { afterSeq: sessionsReadSeq.current };
    setFollowedSession((before) => (before?.id === session.id ? before : { id: session.id, after: session.lastEventId, cwd: session.cwd }));
    agentShadowNoted.current = { text: '' };
    setModeState(session.permissionMode);
    seenSession(session);
    sessionModelRef.current = session.model;
    modelReadSeq.current += 1;
    endMeasuring();
    setSessionModel(session.model);
    setSessionEffort(ownEffortOf(session.effort));
    setSessionOutputStyle(session.outputStyle);
    setBypassAllowed(session.bypassAllowed);
    const configured = (await reading).has(session.model);
    if (viewSeq !== sessionViewSeq.current) return;
    unconfiguredModel.current = !configured;
    sessionEffortRef.current = ownEffortOf(session.effort);
    effortNotedRef.current = false;
    const announce = !startsFromRecord.current;
    if (!configured) {
      cancelModelRead();
      showBanner(connectedModel(session.model, ownEffortOf(session.effort), false), bannerNotices(), true);
      if (announce) noteEffortChoice(session.model, ownEffortOf(session.effort));
      if (announce) showAutoNotice(session);
      enterPhase({ kind: 'ready' });
      if (announce) append({ kind: 'notice', level: 'warning', text: notConfiguredAnyMoreText(session.model) });
      return;
    }
    setBannerReading(true);
    showBanner(connectedModel(session.model, ownEffortOf(session.effort), modelReadingRef.current), bannerNotices(), true);
    if (announce) noteEffortChoice(session.model, ownEffortOf(session.effort));
    if (announce) showAutoNotice(session);
    enterPhase({ kind: 'ready' });
    beginModelRead(announce);
  };

  const enterFirstSession = async (session: SessionView, paneFocused: boolean, afterReplay?: Promise<void>): Promise<boolean> => {
    await showSession(session, paneFocused);
    const announce = !startsFromRecord.current;
    startsFromRecord.current = false;
    const history = await backend.loadHistory();
    replaceEditor(withHistory(editorRef.current, history));
    void backend.startupNotices().then(
      async (found) => {
        if (found.length === 0) return;
        if (bannerHanded()) {
          if (afterReplay !== undefined) await afterReplay;
          for (const text of found) append({ kind: 'notice', level: 'warning', text });
          return;
        }
        const next = [...noticesRef.current, ...found];
        noticesRef.current = next;
        setNotices(next);
      },
      (error: unknown) => {
        if (announce) append({ kind: 'notice', level: 'warning', text: `startup notices unavailable: ${errorOf(error).message}` });
      },
    );
    void backend.skills().then(
      ({ skills }) => {
        const taken = new Set(baseSlash.list().flatMap(namesOf));
        const loaded = skillCommands(skills, taken);
        setSkillSlash(loaded.commands);
        if (loaded.shadowed.length > 0 && announce) note(`skills shadowed by a built-in command and reachable only through the model: ${loaded.shadowed.join(', ')}`);
      },
      (error: unknown) => {
        if (announce) append({ kind: 'notice', level: 'warning', text: `skills unavailable: ${errorOf(error).message}` });
      },
    );
    return announce;
  };

  const drawStartWarnings = (announce: boolean, afterReplay?: Promise<void>): void => {
    void backend.startWarnings().then(
      async (given) => {
        const found = given.filter((warning) => !warning.asked).map((warning) => warning.message);
        if (found.length === 0) return;
        if (bannerHanded()) {
          if (afterReplay !== undefined) await afterReplay;
          for (const text of found) append({ kind: 'notice', level: 'warning', text });
          return;
        }
        screenWarningsRef.current = [...screenWarningsRef.current, ...found];
        syncCurrentBanner();
      },
      (error: unknown) => {
        if (announce) append({ kind: 'notice', level: 'warning', text: `startup notices unavailable: ${errorOf(error).message}` });
      },
    );
  };

  const openSession = async (chosen: string | undefined, effort?: ReasoningEffort): Promise<SessionView> => {
    const opened = await backend.openSession(chosen, undefined, effort);
    const announce = await enterFirstSession(opened, false);
    await attachClient('startup');
    drawStartWarnings(announce);
    return opened;
  };

  const runFlow = (work: () => Promise<void>): void => {
    prompts.flow(work).catch(reportFlowError);
  };

  const switchModel = async (chosen: string, effort: ReasoningEffort | undefined): Promise<SessionView> => {
    const session = await backend.setModel(chosen, effort);
    modelChosen(store);
    seenSession(session);
    sessionModelRef.current = session.model;
    setSessionModel(session.model);
    sessionEffortRef.current = ownEffortOf(session.effort);
    setSessionEffort(ownEffortOf(session.effort));
    unconfiguredModel.current = false;
    modelReadSeq.current += 1;
    endMeasuring();
    setBannerReading(true);
    syncCurrentBanner();
    await readDisplays();
    beginModelRead(true);
    return session;
  };

  const noteModelSwitch = async (model: string, previous: string | undefined, switched: SessionView | undefined): Promise<void> => {
    const name = shownModel(model);
    const activeAgent = switched !== undefined ? switched.agent : agentViewRef.current;
    let named = name;
    if (activeAgent !== undefined) {
      const level = switched?.effort ?? agentCurrentOf(activeAgent, 'effort');
      if (level !== undefined) named = modelWithEffort(name, `effort: ${level}`);
    } else {
      const shown = shownEffort(await backend.models(), model, sessionEffortRef.current);
      if (shown !== undefined) named = modelWithEffort(name, effortLine(shown, 'short'));
    }
    note(busyRef.current ? `model: ${named}; the run that is working keeps ${previous === undefined ? previous : shownModel(previous)}, the next run uses ${name}` : `model: ${named}; applies from the next run`);
    if (switched !== undefined) showAutoNotice(switched);
  };

  const changeSessionModel = <T,>(work: () => Promise<T>, signal = new AbortController().signal): Promise<T> =>
    modelChanges('session model', work, signal);

  const applyModel = (chosen: string, effort?: ReasoningEffort): Promise<void> =>
    changeSessionModel(async () => {
      const previous = sessionModelRef.current;
      const switched = await switchModel(chosen, effort);
      await noteModelSwitch(switched.model, previous, switched);
    });

  const rememberProfiles = (listed: PlanAccountsResponse): void => {
    setProfiles(listed.profiles);
  };

  const connectModel = async (chosen: string): Promise<void> => {
    overlayPorts.closeScreen();
    await runCancellable((signal) => changeSessionModel(async () => {
      const previous = sessionModelRef.current;
      if (previous === undefined) {
        await openSession(chosen);
        return;
      }
      const switched = await switchModel(chosen, undefined);
      await noteModelSwitch(switched.model, previous, switched);
    }, signal));
  };

  const switchModelThen = async (chosen: string, effort: ReasoningEffort | undefined, then: () => Promise<void>): Promise<void> => {
    overlayPorts.closeScreen();
    const { model, previous, switched } = await runCancellable((signal) => changeSessionModel(async (): Promise<{ model: string; previous: string | undefined; switched: SessionView | undefined }> => {
      const previous = sessionModelRef.current;
      if (previous !== undefined) {
        const switched = await switchModel(chosen, effort);
        return { model: switched.model, previous, switched };
      }
      const opened = await openSession(chosen, effort);
      return { model: opened.model, previous, switched: opened };
    }, signal));
    const failure = await then().then(
      () => undefined,
      (error: unknown) => ({ error }),
    );
    if (failure === undefined) {
      await noteModelSwitch(model, previous, switched);
      return;
    }
    await noteModelSwitch(model, previous, switched).then(
      () => Promise.reject(failure.error),
      () => Promise.reject(failure.error),
    );
  };

  const dropUpVisibleCap = (): number => {
    const cap = Math.max(menuRowsCap(terminal.state().size.rows - pane.region), 7);
    return Math.max(1, cap >= 3 ? cap - 2 : cap);
  };

  const initialModelIndexOf = (models: readonly ModelDropUpModelItem[]): number => {
    const activeIndex = models.findIndex((item) => item.active && item.disabled !== true);
    return firstEnabledDropUpIndex(models, activeIndex >= 0 ? activeIndex : undefined) ?? 0;
  };

  const startProviderFetch = (seq: number, provider: ModelDropUpProvider, edit: ModelsEdit | undefined): void => {
    if (provider.disabled === true || dropUpStartedFetchesRef.current.has(provider.id)) return;
    if (provider.source.kind !== 'plan-request' && provider.source.kind !== 'plan-acp' && provider.source.kind !== 'service-key') return;
    dropUpStartedFetchesRef.current.add(provider.id);
    const controller = new AbortController();
    dropUpFetchControllersRef.current.set(provider.id, controller);

    const commitProvider = (updated: ModelDropUpProvider): void => {
      dropUpFetchControllersRef.current.delete(provider.id);
      const currentDropUp = dropUpRef.current;
      if (seq !== dropUpOpenSeq.current || controller.signal.aborted || unmounted.current || currentDropUp?.kind !== 'model') return;
      const nextProviders = currentDropUp.providers.map((candidate) => (candidate.id === provider.id ? updated : candidate));
      const isSelected = currentDropUp.providers[currentDropUp.providerIndex]?.id === provider.id;
      if (!isSelected) {
        setDropUp({ ...currentDropUp, providers: nextProviders });
        return;
      }
      const nextModelIndex = initialModelIndexOf(updated.models);
      setDropUp({
        ...currentDropUp,
        providers: nextProviders,
        modelIndex: nextModelIndex,
        modelTop: topFor(nextModelIndex, 0, updated.models.length, dropUpVisibleCap()),
      });
    };

    const { source } = provider;
    void raceBounded(timers, DROP_UP_CATALOG_BOUND_MS, controller.signal, async (boundedSignal) => {
      if (source.kind === 'plan-request') {
        const catalog = await backend.plan.accountModels(source.account.label, { profile: source.profile.id });
        return applyPlanCatalog(provider, catalog, entriesOwnedByProvider(provider, entriesRef.current, edit), sessionModelRef.current, shownModel);
      }
      if (source.kind === 'plan-acp') {
        const row = await backend.plan.agentRow(source.profile, source.listed);
        return applyAcpAccountRow(provider, row, entriesOwnedByProvider(provider, entriesRef.current, edit), sessionModelRef.current, shownModel);
      }
      const listed = await serviceModelsOf(
        backend.modelsHost(boundedSignal, note),
        source.adapter,
        source.connection.baseUrl!,
        source.key,
        boundedSignal,
      );
      return applyServiceModels(provider, listed, entriesOwnedByProvider(provider, entriesRef.current, edit), sessionModelRef.current, shownModel);
    })
      .then((updated) => commitProvider(updated))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const owned = entriesOwnedByProvider(provider, entriesRef.current, edit);
        commitProvider(applyProviderError(provider, describeFailure(error), owned, sessionModelRef.current, shownModel));
      });
  };

  const selectModelDropUpProvider = (
    activeDropUp: ModelDropUpState,
    nextIndex: number,
    nextPane: 'providers' | 'models',
    modelsOpen: boolean = activeDropUp.modelsOpen,
  ): void => {
    const nextProvider = activeDropUp.providers[nextIndex];
    if (nextProvider === undefined) return;
    const models = nextProvider.models;
    const nextModelIndex = initialModelIndexOf(models);
    const cap = dropUpVisibleCap();
    setDropUp({
      ...activeDropUp,
      providerIndex: nextIndex,
      providerTop: topFor(nextIndex, activeDropUp.providerTop, activeDropUp.providers.length, cap),
      modelIndex: nextModelIndex,
      modelTop: topFor(nextModelIndex, 0, models.length, cap),
      activePane: nextPane,
      modelsOpen,
    });
    if (nextProvider.source.kind === 'plan-acp' && nextProvider.status === 'loading') {
      startProviderFetch(dropUpOpenSeq.current, nextProvider, dropUpEditRef.current);
    }
  };

  const openModelDropUp = (): void => {
    if (dropUpRef.current?.kind === 'model') {
      setDropUp(undefined);
      return;
    }
    cancelDropUpCheck();
    const seq = dropUpOpenSeq.current;
    const controller = new AbortController();
    dropUpCheckRef.current = controller;
    void (async () => {
      const [listed, edit] = await Promise.all([
        backend.plan.accounts({ kind: 'none' }).catch((error: unknown) => {
          if (controller.signal.aborted) throw error;
          return { profiles: [], accounts: [] } satisfies PlanAccountsResponse;
        }),
        modelsEditOf(backend.modelsHost(controller.signal, note)).catch((error: unknown) => {
          if (controller.signal.aborted) throw error;
          return undefined;
        }),
        displaysSettled.current,
      ]);
      if (seq !== dropUpOpenSeq.current || controller.signal.aborted || unmounted.current || !dropUpAllowedRef.current) return;
      const typed = unkeyedListableLocalAddresses(edit);
      let detectedServers: DetectedLocalServer[] = [];
      try {
        const detected = await raceBounded(timers, DROP_UP_AVAILABILITY_BOUND_MS, controller.signal, (boundedSignal) =>
          backend.modelsHost(boundedSignal, note).detect({ candidates: LOCAL_SERVER_CANDIDATES, typed, signal: boundedSignal, includeWithoutModels: true }),
        );
        detectedServers = detected.filter(isLocalServer);
      } catch (error) {
        if (seq !== dropUpOpenSeq.current || controller.signal.aborted) return;
        detectedServers = [];
      }
      if (seq !== dropUpOpenSeq.current || controller.signal.aborted || unmounted.current || !dropUpAllowedRef.current) return;
      let providers = buildModelDropUpProviders({
        entries: entriesRef.current,
        current: sessionModelRef.current,
        shownModel,
        listed,
        edit,
        detectedServers,
      });
      const uncheckedAcpProfiles: AgentProfileView[] = listed.profiles.flatMap((profile) =>
        profile.kind === 'acpAgent' && !providers.some((provider) => provider.id === `acp:${profile.id}`) ? [profile] : [],
      );
      const checkedAcpIds = new Set<string>();
      if (!hasModelProviders(providers) && uncheckedAcpProfiles.length > 0) {
        const checked = await raceBounded(timers, DROP_UP_CATALOG_BOUND_MS, controller.signal, async () =>
          Promise.allSettled(uncheckedAcpProfiles.map(async (profile) => ({ profile, row: await backend.plan.agentRow(profile, listed) }))),
        ).catch((): PromiseSettledResult<{ readonly profile: AgentProfileView; readonly row: AgentAccountView }>[] => []);
        if (seq !== dropUpOpenSeq.current || controller.signal.aborted || unmounted.current || !dropUpAllowedRef.current) return;
        for (const outcome of checked) {
          if (outcome.status === 'fulfilled') {
            checkedAcpIds.add(outcome.value.profile.id);
            providers = insertAcpDropUpProvider(providers, outcome.value.profile, listed, outcome.value.row, entriesRef.current, sessionModelRef.current, shownModel);
          }
        }
      }
      dropUpCheckRef.current = undefined;
      dropUpEditRef.current = edit;
      const providerIndex = initialModelDropUpProviderIndex(providers, entriesRef.current);
      const selectedProvider = providers[providerIndex];
      const modelItems = selectedProvider?.models ?? [];
      const modelIndex = initialModelIndexOf(modelItems);
      const cap = dropUpVisibleCap();
      setDropUp({
        kind: 'model',
        providers,
        providerIndex,
        providerTop: topFor(providerIndex, 0, providers.length, cap),
        modelIndex,
        modelTop: topFor(modelIndex, 0, modelItems.length, cap),
        activePane: 'providers',
        modelsOpen: false,
      });
      for (const provider of providers) {
        if (provider.disabled === true) continue;
        if (provider.source.kind === 'plan-request' || provider.source.kind === 'service-key') {
          startProviderFetch(seq, provider, edit);
        }
      }
      for (const profile of uncheckedAcpProfiles) {
        if (checkedAcpIds.has(profile.id)) continue;
        const acpController = new AbortController();
        const controllerKey = `acp-discover:${profile.id}`;
        dropUpFetchControllersRef.current.set(controllerKey, acpController);
        void raceBounded(timers, DROP_UP_CATALOG_BOUND_MS, acpController.signal, () => backend.plan.agentRow(profile, listed))
          .then((row) => {
            dropUpFetchControllersRef.current.delete(controllerKey);
            const currentDropUp = dropUpRef.current;
            if (seq !== dropUpOpenSeq.current || acpController.signal.aborted || unmounted.current || currentDropUp?.kind !== 'model') return;
            if (row.state !== 'active') return;
            const selectedId = currentDropUp.providers[currentDropUp.providerIndex]?.id;
            const nextProviders = insertAcpDropUpProvider(currentDropUp.providers, profile, listed, row, entriesRef.current, sessionModelRef.current, shownModel);
            if (nextProviders.length === currentDropUp.providers.length) return;
            const preservedIndex = selectedId === undefined ? -1 : nextProviders.findIndex((candidate) => candidate.id === selectedId);
            const nextProviderIndex = preservedIndex >= 0 ? preservedIndex : currentDropUp.providerIndex;
            setDropUp({
              ...currentDropUp,
              providers: nextProviders,
              providerIndex: nextProviderIndex,
              providerTop: topFor(nextProviderIndex, currentDropUp.providerTop, nextProviders.length, dropUpVisibleCap()),
            });
          })
          .catch(() => {
            dropUpFetchControllersRef.current.delete(controllerKey);
          });
      }
    })().catch(() => undefined);
  };

  const openEffortDropUp = (): void => {
    cancelDropUpCheck();
    if (dropUpRef.current?.kind === 'effort') {
      setDropUp(undefined);
      return;
    }
    const current = sessionModelRef.current;
    if (current === undefined) return;
    const agentLevels = agentChoicesOfKind(agentViewRef.current, 'effort');
    if (agentViewRef.current !== undefined) {
      if (agentLevels === undefined) return;
      const inForce = agentEffort ?? agentLevels.current;
      const levelItems: DropUpItem[] = agentLevels.options.map((choice) => ({ id: choice.value, label: choice.name, active: choice.value === inForce }));
      const at = Math.max(0, levelItems.findIndex((item) => item.active === true));
      setDropUp({ kind: 'effort', items: levelItems, index: at, top: topFor(at, 0, levelItems.length, dropUpVisibleCap()) });
      return;
    }
    const accepted = acceptedEffortsOf(declaredReasoning(entriesRef.current, current));
    if (accepted.length === 0) return;
    const active = sentEffort(entriesRef.current, current, sessionEffortRef.current);
    const items: DropUpItem[] = accepted.map((level) => ({ id: level, label: level, active: level === active }));
    const index = active === undefined ? 0 : Math.max(0, accepted.indexOf(active));
    setDropUp({ kind: 'effort', items, index, top: topFor(index, 0, items.length, dropUpVisibleCap()) });
  };

  const openModeDropUp = (): void => {
    cancelDropUpCheck();
    if (dropUpRef.current?.kind === 'mode') {
      setDropUp(undefined);
      return;
    }
    if (sessionModelRef.current === undefined) {
      setDropUp(undefined);
      return;
    }
    const agentModes = agentChoicesOfKind(agentViewRef.current, 'mode');
    if (agentViewRef.current !== undefined) {
      if (agentModes === undefined) return;
      const currentMode = agentCurrentOf(agentViewRef.current, 'mode');
      const agentItems: DropUpItem[] = agentModes.options.map((choice) => ({ id: choice.value, label: choice.name, active: choice.value === currentMode }));
      const at = Math.max(0, agentItems.findIndex((item) => item.active === true));
      setDropUp({ kind: 'mode', items: agentItems, index: at, top: topFor(at, 0, agentItems.length, dropUpVisibleCap()) });
      return;
    }
    const available = selectableModes({ bypassAllowed });
    const items: DropUpItem[] = available.map((candidate) => ({ id: candidate, label: candidate, active: candidate === mode }));
    const index = Math.max(0, available.indexOf(mode));
    setDropUp({ kind: 'mode', items, index, top: topFor(index, 0, items.length, dropUpVisibleCap()) });
  };

  const chooseModelDropUpAction = (action: ModelDropUpAction): void => {
    setDropUp(undefined);
    if (action.kind === 'configured') {
      if (action.modelId === sessionModelRef.current) {
        void writeStart({ backend, info: note, wait: waitFor }, action.modelId).catch(reportFlowError);
        return;
      }
      void switchModelThen(action.modelId, undefined, () => writeStart({ backend, info: note, wait: waitFor }, action.modelId)).catch(reportFlowError);
      return;
    }
    runFlow(async () => {
      if (action.kind === 'add-sign-in') {
        await flows.addModelWay({ kind: 'sign-in' });
        return;
      }
      if (action.kind === 'add-search') {
        await flows.addModelWay({ kind: 'search' });
        return;
      }
      if (action.kind === 'add-address') {
        await flows.addModelWay({ kind: 'address' });
        return;
      }
      if (action.kind === 'add-service') {
        await flows.addModelWay({ kind: 'service' });
        return;
      }
      if (action.kind === 'add-program') {
        await flows.addModelWay({ kind: 'program' });
        return;
      }
      if (action.kind === 'add-built-in') {
        await flows.addModelWay({ kind: 'built-in', serverId: action.serverId });
        return;
      }
      if (action.kind === 'plan-catalog') {
        const created = await waitFor(SAVING_PHASE, () => backend.plan.addTarget(action.account, { profile: action.profile, slug: action.slug }));
        await switchModelThen(created.model, undefined, () => writeStart({ backend, info: note, wait: waitFor }, created.model));
        return;
      }
      if (action.kind === 'acp-model') {
        const host = backend.modelsHost(new AbortController().signal, note);
        const known = Object.hasOwn(host.planProfiles, action.profile) ? host.planProfiles[action.profile] : undefined;
        if (known === undefined) throw new Error(`unknown subscription provider ${JSON.stringify(action.profile)}`);
        const created = await waitFor(SAVING_PHASE, (signal) =>
          addPlanModel(host.home, host.settingsFile, { adapter: known.adapter, profile: action.profile, model: action.modelId }, { lock: host.lock(), signal, planProfiles: host.planProfiles }),
        );
        await switchModelThen(created, undefined, () => writeStart({ backend, info: note, wait: waitFor }, created));
        return;
      }
      const saveAddedAndSwitch = async (host: ReturnType<typeof backend.modelsHost>, operations: Parameters<typeof editModelsSettings>[2]): Promise<void> => {
        const written = await waitFor(SAVING_PHASE, (signal) =>
          editModelsSettings(host.home, host.settingsFile, operations, { lock: host.lock(), signal, planProfiles: host.planProfiles }),
        );
        if (written.model === undefined) return;
        await switchModelThen(written.model, undefined, () => writeStart({ backend, info: note, wait: waitFor }, written.model!));
      };
      if (action.kind === 'detected-local') {
        const host = backend.modelsHost(new AbortController().signal, note);
        const edit = await modelsEditOf(host);
        const described = await waitFor('reading this model', (signal) => backend.modelsHost(signal, note).describe(action.server, action.model, signal));
        const serverChooses = serverChoosesWindow(kindOf(action.server));
        let window = described.contextWindow;
        if (!serverChooses && window === undefined) {
          const entered = await overlayPorts.promptText({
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
        return;
      }
      const host = backend.modelsHost(new AbortController().signal, note);
      const edit = await modelsEditOf(host);
      const proposal = addProposalOf(edit, connectionDraftOf(action.connection), listedEntryOf(action.model));
      await saveAddedAndSwitch(host, proposal.operations);
    });
  };

  const chooseDropUpItem = (kind: Exclude<DropUpKind, 'model'>, item: DropUpItem): void => {
    setDropUp(undefined);
    if (kind === 'mode' && agentViewRef.current !== undefined) {
      if (item.id !== agentCurrentOf(agentViewRef.current, 'mode')) applyAgentMode(item.id).catch(agentFailed);
      return;
    }
    if (kind === 'mode') {
      const chosen = item.id as PermissionMode;
      if (chosen !== mode) applyMode(chosen);
      return;
    }
    const current = sessionModelRef.current;
    if (current === undefined) return;
    if (agentViewRef.current !== undefined) {
      void (async () => {
        await writeModelEffort({ backend, info: note, wait: waitFor }, current, item.id);
        await applyAgentEffort(item.id);
        note(`effort: ${item.id} for ${shownModel(current)}; saved`);
      })().catch(reportFlowError);
      return;
    }
    const level = item.id as ReasoningEffort;
    void (async () => {
      await writeModelEffort({ backend, info: note, wait: waitFor }, current, level);
      await applyEffort(level);
      note(effortAnswerText(level, shownModel(current), 'saved'));
    })().catch(reportFlowError);
  };

  const refreshConnection = (): Promise<void> =>
    changeSessionModel(async () => {
      rememberProfiles(await backend.plan.accounts({ kind: 'none' }));
      const current = sessionModelRef.current;
      if (current !== undefined) {
        unconfiguredModel.current = !(await readDisplays()).has(current);
        if (unconfiguredModel.current) cancelModelRead();
        else rereadModel();
        return;
      }
      if ((await backend.models()).length > 0) await openSession(undefined);
      else enterPhase({ kind: 'unconnected' });
    });

  const setWaitingMessages = (rows: readonly InboxRowView[]): void => {
    if (rows.length === 0 && waitingRef.current.length === 0) return;
    waitingRef.current = rows;
    setWaitingState(rows);
  };

  const refreshInbox = async (): Promise<void> => {
    const viewSeq = sessionViewSeq.current;
    const rows = await backend.inbox.list();
    if (viewSeq !== sessionViewSeq.current) return;
    setWaitingMessages(rows);
  };

  const cancelNewest = (): void => {
    const queued = pendingQueue.current;
    const keyArrival = activeKeyArrival.current ?? arrivals.current;
    if (queued !== undefined && queued.arrival === keyArrival) {
      pendingQueue.current = undefined;
      queued.cancel();
      return;
    }
    const runActive = runIdRef.current !== undefined || (busyRef.current && !betweenRuns.current);
    if (tasks.active() && (!runActive || tasks.newestSeq() > runSeq.current)) {
      tasks.abortNewest();
      return;
    }
    const runId = runIdRef.current;
    if (runId !== undefined) {
      backend.cancel(runId).catch(reportError);
      return;
    }
    if (busyRef.current) {
      cancelPendingRun.current = true;
      if (pendingStartCancel.current?.viewSeq === sessionViewSeq.current) pendingStartCancel.current.cancelled = true;
      return;
    }
    tasks.abortNewest();
  };

  const decideTrust = (decision: 'trusted' | 'untrusted'): void => {
    const decide = async (): Promise<void> => {
      await backend.decideTrust(decision);
      trustSettled(decision);
      await connectAtLaunch();
    };
    decide().catch(fail);
  };

  const hostColumnsNow = (): number => hostWidth(screenHostOf(settings.shown(), inspector.shown), terminal.state(), sidebarOnRef.current && !a11yScreenReaderRef.current);
  const prompts = usePrompts({
    backend,
    store: visible,
    terminal: columnTerminal,
    keepTyped: (text) => replaceEditor(typedIntoDraft(editorRef.current, text)),
    columns: hostColumnsNow,
    panelRows: () => panelRowsCap(layoutRows),
    keys,
    screenReader: a11y.screenReader,
    interruptRun: () => cancelAndArmExit('prompt.interrupt'),
    stopActive: () => cancelNewest(),
    reportError,
    toast: (text) => view.showToast(text),
    fail,
    exit: leaveFromPrompt,
    append,
    decideTrust,
    externalEditor,
  });
  const { overlayPorts, overlay } = prompts;
  const settings = useSettingsScreen({
    backend,
    keys,
    screenReader: a11y.screenReader,
    flow: prompts.flow,
    overlayKind: () => prompts.overlayKind(),
    productPanel: () => productPanelShown(),
    drawn: () => screenNow() === drawnScreen.current,
    handOver: (input) => handOverKept(input),
    size: () => terminal.state().size,
  });

  const resubmitAfterSignIn = async (): Promise<void> => {
    const kept = signInFailedRun.current;
    if (kept === undefined) return;
    const [entries, health] = await Promise.all([backend.models(), backend.health()]);
    const entry = entries.find((candidate) => candidate.id === kept.sessionModel);
    if (entry === undefined || !entry.chain.some((member) => health.models[member.model]?.ok === true)) return;
    signInFailedRun.current = undefined;
    note(RESUBMIT_NOTICE);
    await runPrompt(kept.text, kept.options);
  };

  const flows: PlanFlows = createPlanFlows({ ...overlayPorts, backend, info: note, failed: failedNote, toast: (text) => view.showToast(text), warn: warningNote, connected: connectModel, switchedThen: switchModelThen, effort: () => sessionEffortRef.current, setEffort: applyEffort, shownModel, timers, refreshConnection, signedIn: resubmitAfterSignIn, found, model: () => sessionModelRef.current, wait: waitFor, cancellable: runCancellable, invitationAnswered: () => prompts.dismissInvitation(), untilNextKey: () => untilNextKey(terminal.input) });

  const showUsageLimit = async (stopped: RunErrorView, plan: PlanAccountRef): Promise<void> => {
    const listed = await backend.plan.accounts({ kind: 'none' });
    rememberProfiles(listed);
    const profile = profileOf(requestProfilesOf(listed.profiles), plan.profile);
    const resetLine = stopped.resetsAt === undefined ? undefined : resetLineOf(stopped.resetsAt, now(), props.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
    append({ kind: 'notice', level: 'warning', text: [profile.messages.identityLabel, profile.messages.usageLimitMessage, ...(resetLine === undefined ? [] : [resetLine])].join('\n') });
    if (stopped.code !== USAGE_PAUSED_CODE) await prompts.raise(USAGE_LIMIT_SCREEN, () => flows.usageLimit(profile));
  };

  const showProviderUsageLimit = async (stopped: RunErrorView): Promise<void> => {
    const resetLine = stopped.resetsAt === undefined ? undefined : resetLineOf(stopped.resetsAt, now(), props.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
    append({ kind: 'notice', level: 'warning', text: [stopped.message, ...(resetLine === undefined ? [] : [resetLine])].join('\n') });
    await prompts.raise(USAGE_LIMIT_SCREEN, () => flows.providerUsageLimit());
  };

  const showPlanBlock = async (error: { code: string; message: string }, plan: PlanAccountRef): Promise<void> => {
    const listed = await backend.plan.accounts({ kind: 'none' });
    rememberProfiles(listed);
    const profile = profileOf(requestProfilesOf(listed.profiles), plan.profile);
    const loginCommand = externalLoginCommandOf(backend.planProfiles, profile.id);
    const otherAccountLine = error.code === PLAN_NOT_ELIGIBLE_CODE && loginCommand !== undefined ? [`Run ${loginCommand} in a terminal to use another account.`] : [];
    append({ kind: 'notice', level: 'error', text: [profile.messages.identityLabel, error.message, ...otherAccountLine].join('\n') });
    await prompts.raise(PLAN_BLOCK_SCREEN, () => (error.code === PLAN_USE_NOT_ENABLED_CODE ? flows.planUseNotEnabled(profile, plan.account) : flows.notEligible(profile)));
  };

  const connectAtLaunch = async (): Promise<void> => {
    const leaveTrustForOverlay = (): void => {
      if (phaseRef.current === 'trust') enterPhase({ kind: 'starting' });
    };
    const launchOverlayPorts: Pick<typeof overlayPorts, 'choose' | 'promptText'> = {
      choose: (request) => {
        const choice = overlayPorts.choose(request);
        leaveTrustForOverlay();
        return choice;
      },
      promptText: (request) => {
        const typed = overlayPorts.promptText(request);
        leaveTrustForOverlay();
        return typed;
      },
    };
    const { entries, listed } = await prompts.flow(async () => {
      const pending = await backend.trustItems();
      for (const sentence of pending.refused) append({ kind: 'notice', level: 'warning', text: sentence });
      const approved = await askTrustItems(pending.items, launchOverlayPorts.choose);
      if (approved.length > 0) await backend.approveProjectItems(approved);
      const proposal = await backend.checkProposal();
      const check = proposal.ask ? await askProjectCheck(proposal.checks, launchOverlayPorts) : undefined;
      if (check !== undefined) await backend.answerCheck(check);
      const [foundEntries, foundAccounts] = await Promise.all([backend.models(), backend.plan.accounts({ kind: 'none' })]);
      rememberProfiles(foundAccounts);
      if (foundEntries.length === 0) enterPhase(foundAccounts.accounts.length === 0 ? { kind: 'welcome' } : { kind: 'unconnected' });
      return { entries: foundEntries, listed: foundAccounts };
    });
    if (entries.length > 0) {
      await openAtLaunch();
      return;
    }
    if (listed.accounts.length === 0) {
      runFlow(async () => {
        try {
          await flows.welcome(listed.profiles);
        } finally {
          if (sessionModelRef.current === undefined) enterPhase({ kind: 'unconnected' });
        }
      });
      return;
    }
    const usable = listed.accounts.find((account) => account.active && (account.state === 'active' || account.state === PLAN_DISABLED_STATE));
    if (usable !== undefined) runFlow(async () => {
      await flows.catalogPicker(profileOf(listed.profiles, usable.profile), usable.label);
    });
  };

  const syncInitialSessions = useEffectEvent((): void => {
    const initial = props.initialSessions;
    if (initial === undefined) return;
    const ready = initial.current();
    if (ready !== undefined) {
      if (sessionsReadSeq.current === 0 && sidebarSessionsRef.current !== ready) applySidebarSessions(ready, 0);
      return;
    }
    void initial.promise.then((listed) => {
      if (listed === undefined || sessionsReadSeq.current !== 0 || unmounted.current) return;
      applySidebarSessions(listed, 0);
    });
  });

  useEffect(() => {
    syncInitialSessions();
  }, [props.initialSessions]);

  const boot = useEffectEvent(async (): Promise<void> => {
    try {
      const trust = await backend.boot();
      if (props.initialSessions === undefined) refreshSidebarSessions();
      if (trust.decision === null) {
        enterPhase({ kind: 'trust', path: trust.path });
        return;
      }
      trustSettled(trust.decision);
      await connectAtLaunch();
    } catch (error) {
      fail(error);
    }
  });

  useEffect(() => {
    void boot();
  }, [backend]);

  const disarmExit = (): void => {
    const armed = armedExit.current;
    if (armed === undefined) return;
    timers.clearTimeout(armed.timer);
    armedExit.current = undefined;
    setHint(undefined);
  };

  const showHandOver = (modelSwitch: ModelSwitch): void => {
    appendEntry(store, { kind: 'info', tone: 'dim', text: handOverLineOf(escapeTerminalLine(shownModel(modelSwitch.from)), escapeTerminalLine(shownModel(modelSwitch.to))) });
    modelChosen(store);
  };

  const backgroundCallbacksRef = useRef<{
    onChange(states: ReadonlyMap<string, BackgroundSessionState>): void;
    onNotice(notice: BackgroundNotice): void;
    onSessionSettled(sessionId: string): void;
    onError(error: unknown): void;
  }>({
    onChange: () => undefined,
    onNotice: () => undefined,
    onSessionSettled: () => undefined,
    onError: () => undefined,
  });
  backgroundCallbacksRef.current = {
    onChange: (states) => {
      if (unmounted.current) return;
      setBackgroundActivity(new Map([...states.entries()].map(([id, state]) => [id, state.activity])));
    },
    onNotice: (notice) => {
      if (unmounted.current || exiting()) return;
      attention.backgroundEvent(notice);
    },
    onSessionSettled: () => {
      if (unmounted.current || exiting()) return;
      refreshSidebarSessions();
    },
    onError: (error) => {
      if (!unmounted.current && !exiting()) reportError(error);
    },
  };
  const [backgroundSessions] = useState(() =>
    createBackgroundSessions({
      planProfiles: backend.planProfiles,
      follow: (runId, handlers, signal) => backend.follow(runId, handlers, signal),
      successor: (runId) => backend.inbox.successor(runId),
      now,
      onChange: (states) => backgroundCallbacksRef.current.onChange(states),
      onNotice: (notice) => backgroundCallbacksRef.current.onNotice(notice),
      onSessionSettled: (sessionId) => backgroundCallbacksRef.current.onSessionSettled(sessionId),
      onError: (error) => backgroundCallbacksRef.current.onError(error),
    }),
  );
  useEffect(() => () => backgroundSessions.dispose(), [backgroundSessions]);

  const handOverOf = (run: RunView): ModelSwitch | undefined => (run.parentRunId === null ? run.modelSwitch : undefined);

  const followHandlersOf = (runId: string, replay: Replay | undefined, modelSwitch: ModelSwitch | undefined, signal?: AbortSignal): FollowHandlers => {
    const views = agentsRef.current;
    let firstSeq: number | undefined;
    let handOver = modelSwitch;
    const deliver = (work: () => void, position?: number): void => {
      if (signal?.aborted === true) return;
      if (replay === undefined) work();
      else replay.queue.push(() => {
        if (signal?.aborted !== true) work();
      }, position);
    };
    const folding: FoldStep = (step) =>
      waits.around(() => {
        setReconnectingSince(undefined);
        step();
      });
    return {
      onEvent: (frame) => {
        if (signal?.aborted === true) return;
        const event = frame.data;
        if (replay === undefined || runId === runIdRef.current) runSeenSeqRef.current = Math.max(runSeenSeqRef.current, frame.id);
        if (isOpaqueEvent(event)) {
          deliver(() => setReconnectingSince(undefined), undefined);
          return;
        }
        if (event.type === 'tool.permission.requested' || event.type === 'tool.unknown.requested') seenPromptIdsRef.current.add(event.approvalId);
        else if (event.type === 'tool.elicitation.requested') seenPromptIdsRef.current.add(event.inputId);
        const seq = 'seq' in event ? event.seq : undefined;
        firstSeq ??= seq;
        if (replay === undefined) {
          if (event.type === 'tool.call' && event.name === SETTINGS_MANAGE_TOOL_NAME) settingsManageCallsRef.current.add(event.callId);
          else if (event.type === 'tool.completed' && settingsManageCallsRef.current.delete(event.callId) && event.status === 'completed' && event.mutated === true) syncLiveTuiRef.current?.().catch(reportError);
        }
        const first = firstSeq;
        const handing = handOver;
        handOver = undefined;
        const key = 'seq' in event ? { runId: event.runId, seq: event.seq } : undefined;
        const arrived: Folding = {
          phase: folding,
          entries: (step) => {
            if (key !== undefined) origins.at(key, frame.id);
            if (event.type === 'model.responded' && event.target !== undefined) setServedTarget(event.target);
            if (event.type === 'user.message' && event.source !== undefined) refreshInbox().catch(reportError);
            inspectorRef.current?.ingestEvent(event);
            folding(step);
          },
        };
        deliver(
          () => {
            if (handing !== undefined) showHandOver(handing);
            if (replay === undefined) {
              foldLiveEvent(store, event, first, arrived);
              if (isPrompt(event, first)) showPromptNotes();
            } else foldReplayedEvent(store, event, first, (record) => showShellRecord(store, record, now()), arrived);
            if (key !== undefined) replay?.notes?.after(key);
          },
          replay === undefined || seq === undefined ? undefined : replay.before + Math.max(seq, frame.id),
        );
      },
      onChildEvent: (frame, agent) =>
        deliver(() => {
          const event = frame.data;
          if (isOpaqueEvent(event)) {
            setReconnectingSince(undefined);
            return;
          }
          if (event.type === 'tool.permission.requested' || event.type === 'tool.unknown.requested') seenPromptIdsRef.current.add(event.approvalId);
          else if (event.type === 'tool.elicitation.requested') seenPromptIdsRef.current.add(event.inputId);
          const key = 'seq' in event ? { runId: event.runId, seq: event.seq } : undefined;
          if (key !== undefined) origins.at(key, frame.id);
          foldChildEvent(store, event, agent, folding);
          views.event(event);
          if (key !== undefined) replay?.notes?.after(key);
        }),
      onChildStarted: (agent, childRunId, backlog, model, effort) =>
        deliver(() => {
          views.started(agent, childRunId, backlog, model, effort);
          subagentStarted(store, agent, childRunId, now());
        }),
      onChildEnded: (_agent, childRunId, end) =>
        deliver(() => {
          subagentEnded(store, childRunId);
          views.ended(childRunId, end);
          if (!agentListDrawn(store.state().subagents, agentsRef.current.shown()?.runId)) chooseRow(undefined);
        }),
      onReconnecting: () => {
        if (signal?.aborted === true) return;
        waits.update((state) => (state.reconnectingSince === undefined ? { ...state, reconnectingSince: now() } : state));
      },
      onDaemonStopping: () => {
        if (signal?.aborted === true) return;
        append({ kind: 'notice', level: 'info', text: DAEMON_STOPPING_TEXT });
      },
    };
  };

  const replayRecordedRun = (handlers: FollowHandlers, items: readonly RecordedFollowItem[]): void => {
    for (const item of items) {
      switch (item.kind) {
        case 'event':
          handlers.onEvent(item.frame);
          break;
        case 'childEvent':
          handlers.onChildEvent(item.frame, item.agent);
          break;
        case 'childStarted':
          handlers.onChildStarted(item.agent, item.childRunId, item.backlog, item.model, item.effort);
          break;
        case 'childEnded':
          handlers.onChildEnded(item.agent, item.childRunId, item.end);
          break;
        case 'daemonStopping':
          handlers.onDaemonStopping();
          break;
      }
    }
  };

  const follow = (runId: string, replay: Replay | undefined, modelSwitch: ModelSwitch | undefined, signal?: AbortSignal, knownTerminalRun?: RunView): Promise<RunView> => {
    const followOptions = replay === undefined
      ? undefined
      : {
          ...(replay.coalesce === undefined ? {} : { coalesce: replay.coalesce }),
          ...(knownTerminalRun === undefined ? {} : { knownTerminalRun }),
        };
    return backend.follow(runId, followHandlersOf(runId, replay, modelSwitch, signal), signal, followOptions);
  };

  const showRunEnd = (run: RunView): void => {
    if (run.status === 'CANCELLED') append({ kind: 'notice', level: 'info', text: describeRunEnd(run, 'tui', backend.planProfiles) });
    else if (run.status !== 'COMPLETED') append({ kind: 'error', text: describeRunEnd(run, 'tui', backend.planProfiles) });
  };

  const watchRun = async (runId: string, replay: Replay | undefined, resubmit: { text: string; options: StartRunOptions; sessionModel: string } | undefined, modelSwitch: ModelSwitch | undefined, viewSeq = sessionViewSeq.current, viewSignal = sessionViewAbort.current.signal): Promise<RunView> => {
    runIdRef.current = runId;
    const followedAt = now();
    const run = await follow(runId, replay, modelSwitch, viewSignal);
    if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return run;
    readBranchWhenTrusted();
    if (run.parentRunId === null) refreshSidebarSessions();
    await replay?.queue.drained();
    if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return run;
    setReconnectingSince(undefined);
    attention.runEnded(run.status === 'COMPLETED' ? { kind: 'done', elapsedMs: now() - followedAt } : run.status === 'FAILED' ? { kind: 'error', reason: endReasonLines(run, 'tui', backend.planProfiles)[0] } : undefined);
    const stopped = run.error;
    if (run.status === 'FAILED' && stopped?.code === SIGN_IN_REQUIRED_CODE && resubmit !== undefined) signInFailedRun.current = resubmit;
    const plan = stopped?.plan;
    if (stopped !== undefined && plan !== undefined && isUsageLimitCode(stopped.code)) runFlow(() => showUsageLimit(stopped, plan));
    else if (stopped !== undefined && plan !== undefined && PLAN_BLOCK_CODES.has(stopped.code)) runFlow(() => showPlanBlock(stopped, plan));
    else if (stopped !== undefined && plan === undefined && stopped.code === PROVIDER_RATE_LIMITED_CODE) runFlow(() => showProviderUsageLimit(stopped));
    else showRunEnd(run);
    return run;
  };

  const endReading = (): void => {
    readingRef.current = false;
    runIdRef.current = undefined;
    waits.around(() => {
      store.release();
      setReconnectingSince(undefined);
      runLeft(store);
      setLoading(undefined);
      setAdopting(false);
    });
    setBusyState(false);
  };

  const restoreNote = (recorded: HandoverNote): void => {
    const entry = entryOfNote(recorded);
    origins.noted(entry, recorded.anchor);
    appendEntry(store, entry);
  };

  type Restored = { notes: readonly HandoverNote[]; caughtUp(): void };

  const readConversation = async (session: SessionView, enter: (session: SessionView) => Promise<void>, restored: Restored | undefined = undefined): Promise<void> => {
    const viewSeq = sessionViewSeq.current;
    const viewSignal = sessionViewAbort.current.signal;
    readingRef.current = true;
    const runs = await backend.runs();
    if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
    const total = runs.reduce((sum, run) => sum + run.lastSeq, 0);
    const hasActiveRun = runs.some((run) => !isTerminalStatus(run.status));
    const startedAt = now();
    if (hasActiveRun) setBusyState(true);
    const skipEmptyAdoptionLoading = waits.state().adopting && runs.length === 0 && (restored?.notes.length ?? 0) === 0;
    if (!skipEmptyAdoptionLoading) setLoading({ done: 0, total, startedAt });
    const coalesce = restored === undefined || restored.notes.length === 0 ? 'deltas' : undefined;
    const prefetchAbort = new AbortController();
    const onViewAbort = (): void => prefetchAbort.abort();
    if (viewSignal.aborted) prefetchAbort.abort();
    else viewSignal.addEventListener('abort', onViewAbort, { once: true });

    const prefetchTerminalRun = async (run: RunView): Promise<PrefetchedTerminalRun> => {
      const items: RecordedFollowItem[] = [];
      try {
        const ended = await backend.follow(
          run.id,
          {
            onEvent: (frame) => items.push({ kind: 'event', frame }),
            onChildEvent: (frame, agent) => items.push({ kind: 'childEvent', frame, agent }),
            onChildStarted: (agent, childRunId, backlog, model, effort) =>
              items.push({ kind: 'childStarted', agent, childRunId, backlog, model, effort }),
            onChildEnded: (agent, childRunId, end) => items.push({ kind: 'childEnded', agent, childRunId, end }),
            onReconnecting: () => {
              if (!prefetchAbort.signal.aborted) waits.update((state) => (state.reconnectingSince === undefined ? { ...state, reconnectingSince: now() } : state));
            },
            onDaemonStopping: () => items.push({ kind: 'daemonStopping' }),
          },
          prefetchAbort.signal,
          { ...(coalesce === undefined ? {} : { coalesce }), knownTerminalRun: run },
        );
        return { ok: true, run: ended, items };
      } catch (error) {
        return { ok: false, error };
      }
    };

    const terminalRuns = runs.filter((run) => isTerminalStatus(run.status));
    const prefetched = new Map<string, Promise<PrefetchedTerminalRun>>();
    if (terminalRuns.length > 0) {
      const resolvers = new Map<string, PromiseWithResolvers<PrefetchedTerminalRun>>();
      for (const run of terminalRuns) {
        const deferred = Promise.withResolvers<PrefetchedTerminalRun>();
        resolvers.set(run.id, deferred);
        prefetched.set(run.id, deferred.promise);
      }
      let nextIndex = 0;
      const runWorker = async (): Promise<void> => {
        for (;;) {
          const run = terminalRuns[nextIndex];
          nextIndex += 1;
          if (run === undefined) return;
          const deferred = resolvers.get(run.id)!;
          if (prefetchAbort.signal.aborted) {
            deferred.resolve({ ok: false, error: prefetchAbort.signal.reason });
            continue;
          }
          deferred.resolve(await prefetchTerminalRun(run));
        }
      };
      const workerCount = Math.min(REPLAY_PREFETCH_CONCURRENCY, terminalRuns.length);
      for (let i = 0; i < workerCount; i += 1) void runWorker();
    }

    try {
      await enter(session);
    } catch (error) {
      prefetchAbort.abort();
      viewSignal.removeEventListener('abort', onViewAbort);
      if (viewSeq === sessionViewSeq.current) endReading();
      throw error;
    }
    if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) {
      prefetchAbort.abort();
      viewSignal.removeEventListener('abort', onViewAbort);
      return;
    }
    const notes = restored === undefined ? undefined : createNoteReplay(restored.notes, restoreNote);
    let caught = false;
    const caughtUp = (): void => {
      if (caught || viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
      caught = true;
      readingRef.current = false;
      if (hasActiveRun) overlayPorts.closeScreen();
      waits.around(() => {
        notes?.rest();
        restored?.caughtUp();
        store.release();
        setLoading(undefined);
        setAdopting(false);
      });
    };
    const queue = createReplayQueue(
      timers,
      (done) => {
        if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
        waits.around(() => {
          setLoading(done < total ? { done, total, startedAt } : undefined);
          if (done >= total) caughtUp();
        });
      },
      viewSignal,
    );
    store.hold();
    notes?.before();
    if (total === 0) caughtUp();
    try {
      let before = 0;
      for (const run of runs) {
        if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
        if (run.parentRunId === null) seenRootRuns.current.add(run.id);
        if (isTerminalStatus(run.status)) {
          const replayConfig: Replay = { queue, before, notes, ...(coalesce === undefined ? {} : { coalesce }) };
          const outcome = await prefetched.get(run.id)!;
          if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
          if (!outcome.ok) throw outcome.error;
          replayRecordedRun(followHandlersOf(run.id, replayConfig, handOverOf(run), viewSignal), outcome.items);
          const ended = outcome.run;
          queue.push(() => {
            waits.around(() => runLeft(store));
            showRunEnd(ended);
          }, before + run.lastSeq);
        } else {
          runSeenSeqRef.current = 0;
          seenPromptIdsRef.current.clear();
          store.update({ runId: run.id, ...(run.status === 'QUEUED' ? { runStatus: 'QUEUED', phase: { kind: 'queued', text: WAITING_FOR_MODEL, startedAt: now() } } : {}) });
          opSeq.current += 1;
          runSeq.current = opSeq.current;
          const ended = await watchRun(run.id, { queue, before, notes, ...(coalesce === undefined ? {} : { coalesce }) }, undefined, handOverOf(run), viewSeq, viewSignal);
          if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
          const last = await watchQueuedRuns(ended, viewSeq, viewSignal);
          if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
          askSuggestion(last, false);
        }
        before += run.lastSeq;
      }
      await queue.drained();
      if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
      caughtUp();
      for (const record of await backend.userInput.pendingShell()) {
        if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
        showShellRecord(store, record, now());
      }
    } catch (error) {
      if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
      attention.runEnded({ kind: 'error', reason: describeFailure(error) });
      if (!exiting()) reportError(error);
    } finally {
      prefetchAbort.abort();
      viewSignal.removeEventListener('abort', onViewAbort);
      if (viewSeq !== sessionViewSeq.current) return;
      endReading();
      if (externalWakePending.current && !externalWakeRunning.current && !exiting()) void wakeIdleFromInbox();
    }
  };

  const clearScreen = (): void => {
    inspectorRef.current?.close();
    signInFailedRun.current = undefined;
    resetTranscript();
    if (terminal.state().screen === 'scrollback') stdout.write(CLEAR_SCREEN);
  };

  const pendingPromptIdsOf = (state: TranscriptState): Set<string> => {
    const ids = new Set<string>(seenPromptIdsRef.current);
    if (state.approval !== undefined) ids.add(state.approval.approvalId);
    for (const approval of state.queuedApprovals) ids.add(approval.approvalId);
    if (state.elicitation !== undefined) ids.add(state.elicitation.inputId);
    for (const elicitation of state.queuedElicitations) ids.add(elicitation.inputId);
    return ids;
  };

  const detachForegroundSession = (): void => {
    const leavingId = openedSession.current?.id;
    const leavingRunId = runIdRef.current;
    if (leavingId !== undefined && leavingRunId !== undefined) {
      const state = store.state();
      const initialActivity: SessionActivity = waitingNotice() !== undefined || state.subagents.some((subagent) => subagent.awaitingApproval) ? 'waiting' : 'running';
      backgroundSessions.watch(leavingId, leavingRunId, {
        initialActivity,
        knownPromptIds: pendingPromptIdsOf(state),
        seenThrough: runSeenSeqRef.current,
      });
    }
    sessionViewSeq.current += 1;
    sessionViewAbort.current.abort();
    sessionViewAbort.current = new AbortController();
    const wasActive = busyRef.current || readingRef.current || runIdRef.current !== undefined || store.state().phase !== undefined;
    readingRef.current = false;
    runIdRef.current = undefined;
    cancelPendingRun.current = false;
    followingQueued.current = false;
    betweenRuns.current = false;
    externalWakePending.current = false;
    promptNotes.current = [];
    lastEndedRun.current = undefined;
    pendingQueue.current = undefined;
    sentMessages.current.clear();
    if (waitingRef.current.length > 0) setWaitingMessages([]);
    runSeenSeqRef.current = 0;
    seenPromptIdsRef.current.clear();
    if (wasActive) {
      attention.runEnded(undefined);
      waits.around(() => {
        store.release();
        setReconnectingSince(undefined);
        runLeft(store);
        setLoading(undefined);
        setAdopting(false);
      });
      setBusyState(false);
    }
  };

  const refusedWhileWorking = (): boolean => {
    if (busyRef.current) setHint(taskRunningHint(keys));
    return busyRef.current || readingRef.current;
  };

  const refusedWhileShellWorking = (): boolean => {
    if (shellRunning.current) setHint(taskRunningHint(keys));
    return shellRunning.current;
  };

  const startNewSession = async (): Promise<void> => {
    if (refusedWhileShellWorking()) return;
    if (sessionModelRef.current === undefined) {
      clearScreen();
      return;
    }
    const switchSeq = ++sessionSwitchSeq.current;
    detachForegroundSession();
    const viewSeq = sessionViewSeq.current;
    const session = await backend.openSession(sessionModelRef.current, mode);
    if (switchSeq !== sessionSwitchSeq.current || viewSeq !== sessionViewSeq.current || exiting()) return;
    const shown = async (): Promise<void> => {
      clearScreen();
      await showSession(session, false);
      refreshInbox().catch(reportError);
    };
    await Promise.all([attachClient('clear'), shown()]);
    if (switchSeq !== sessionSwitchSeq.current || viewSeq !== sessionViewSeq.current || exiting()) return;
    readBranchWhenTrusted();
  };

  const resumeSession = async (id: string): Promise<void> => {
    if (refusedWhileShellWorking()) return;
    const switchSeq = ++sessionSwitchSeq.current;
    const located = await overlayPorts.read(() => backend.locateSession(id));
    if (located.kind === 'cancelled' || switchSeq !== sessionSwitchSeq.current || exiting()) return;
    if (located.value.folder === 'other') {
      await relaunchResuming(located.value.session.id);
      return;
    }
    if (located.value.session.id === openedSession.current?.id) return;
    backgroundSessions.unwatch(located.value.session.id);
    detachForegroundSession();
    const viewSeq = sessionViewSeq.current;
    const read = await overlayPorts.read(() => backend.resumeSession(id, leavingScreen() ?? 'new'));
    if (read.kind === 'cancelled' || switchSeq !== sessionSwitchSeq.current || viewSeq !== sessionViewSeq.current || exiting()) return;
    await readConversation(read.value, async (session) => {
      clearScreen();
      await Promise.all([showSession(session, false), attachClient('resume')]);
      refreshInbox().catch(reportError);
    });
    if (switchSeq !== sessionSwitchSeq.current || viewSeq !== sessionViewSeq.current || exiting()) return;
    readBranchWhenTrusted();
  };

  const resumePorts = { backend, pick: overlayPorts.pick, info: note, resume: resumeSession, now, columns: hostColumnsNow, current: () => openedSession.current?.id };

  const restoreInput = (input: HandoverInput): void => {
    replaceEditor({ ...editorRef.current, text: input.text, cursor: input.cursor, historyIndex: input.historyIndex ?? undefined, draft: input.draft ?? '', draftPastes: input.draftPastes ?? [], pastes: input.pastes ?? [], pasteCount: input.pasteCount ?? 0, shell: input.shell ?? false, draftShell: input.draftShell ?? false });
  };

  const readRecordedImage = async (file: string): Promise<{ image: ImageAttachment } | { reason: string }> => {
    try {
      return { image: await backend.readImage(file) };
    } catch (error) {
      return { reason: errorOf(error).message };
    }
  };

  const restoreAttachments = async (recorded: readonly HandoverAttachment[]): Promise<void> => {
    const kept: Attachment[] = [];
    for (const { file, sha256 } of recorded) {
      const read = await readRecordedImage(file);
      if ('reason' in read) append({ kind: 'notice', level: 'warning', text: attachmentUnreadableText(file, read.reason) });
      else if (attachmentDigest(read.image) !== sha256) append({ kind: 'notice', level: 'warning', text: attachmentChangedText(file) });
      else kept.push({ file, image: read.image });
    }
    if (kept.length > 0) setAttachments([...attachmentsRef.current, ...kept]);
  };

  const adoptSession = async ({ record, attached }: TuiAdoption): Promise<void> => {
    const replayed = Promise.withResolvers<void>();
    const enter = async (session: SessionView): Promise<void> => {
      const announce = await enterFirstSession(session, record.terminal?.focused === true, replayed.promise);
      restoreInput(record.input);
      if (record.clientId === undefined) await attachClient('resume');
      else await adoptClient(record.clientId);
      drawStartWarnings(announce, replayed.promise);
    };
    const caughtUp = (): void => {
      replayed.resolve();
      if (record.toggles !== undefined) restoreToggles(store, record.toggles);
      if (record.view !== undefined) view.place(positionOf(record.view, origins));
      attached();
      restoreAttachments(record.attachments).catch(reportError);
    };
    try {
      await readConversation(await backend.resumeSession(record.session, undefined), enter, { notes: record.notes, caughtUp });
    } finally {
      replayed.resolve();
    }
  };

  const openAtLaunch = async (): Promise<void> => {
    if (adoption !== undefined) {
      await adoptSession(adoption);
      return;
    }
    const { reopen } = props;
    if (reopen === undefined || reopen.kind === 'pick') {
      await openSession(undefined);
      if (reopen !== undefined) runFlow(() => pickConversation(resumePorts));
      return;
    }
    const screen: SessionScreen = props.screen ?? 'new';
    await readConversation(reopen.kind === 'id' ? await backend.resumeSession(reopen.id, screen) : await backend.continueSession(screen), async (session) => {
      const announce = await enterFirstSession(session, false);
      await attachClient('resume');
      drawStartWarnings(announce);
    });
  };

  const watchQueuedRuns = async (endedRun: RunView, viewSeq = sessionViewSeq.current, viewSignal = sessionViewAbort.current.signal): Promise<RunView> => {
    followingQueued.current = true;
    try {
      for (let ended = endedRun; ; ) {
        if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return ended;
        lastEndedRun.current = ended;
        betweenRuns.current = true;
        await refreshInbox();
        if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return ended;
        const next = await backend.inbox.successor(ended.id);
        betweenRuns.current = false;
        if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return ended;
        if (next === undefined) return ended;
        dropSuggestion();
        if (next.parentRunId === null) seenRootRuns.current.add(next.id);
        runSeenSeqRef.current = 0;
        seenPromptIdsRef.current.clear();
        waits.around(() => {
          runLeft(store);
          runCreated(store, next.id, now());
        });
        opSeq.current += 1;
        runSeq.current = opSeq.current;
        ended = await watchRun(next.id, undefined, undefined, handOverOf(next), viewSeq, viewSignal);
      }
    } finally {
      if (viewSeq === sessionViewSeq.current) {
        betweenRuns.current = false;
        followingQueued.current = false;
      }
    }
  };

  const resumeQueuedRuns = async (): Promise<void> => {
    const ended = lastEndedRun.current;
    if (ended === undefined || followingQueued.current || busyRef.current || readingRef.current) return;
    const viewSeq = sessionViewSeq.current;
    const viewSignal = sessionViewAbort.current.signal;
    setBusyState(true);
    try {
      const last = await watchQueuedRuns(ended, viewSeq, viewSignal);
      if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
      if (last !== ended) askSuggestion(last, false);
    } catch (error) {
      if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
      attention.runEnded({ kind: 'error', reason: describeFailure(error) });
      if (!exiting()) reportError(error);
    } finally {
      if (viewSeq !== sessionViewSeq.current) return;
      runIdRef.current = undefined;
      waits.around(() => {
        setReconnectingSince(undefined);
        runLeft(store);
      });
      setBusyState(false);
    }
  };

  const sendWhileBusy = (delivery: InboxDelivery): void => {
    const draft = draftOf(editorRef.current);
    if (draft === undefined) return;
    const sent = heldAttachments(attachmentsRef.current, editorRef.current.pastes);
    const held = heldMessageOf(editorRef.current);
    replaceEditor(draft.state);
    setAttachments([]);
    backend.recordHistory(draft.text).catch(reportError);
    const refused = (error: unknown): void => {
      replaceEditor(placeMessages(editorRef.current, [held, heldMessageOf(editorRef.current)]));
      setAttachments([...sent, ...attachmentsRef.current]);
      if (!isInboxFull(error)) {
        reportError(error);
        return;
      }
      setHint(INBOX_FULL_HINT);
      refreshInbox().catch(reportError);
    };
    let cancelled = false;
    const adding = backend.inbox.add(delivery, draft.text, sent.map((attachment) => attachment.image), attachOn && hasMentionToken(draft.text));
    if (delivery === 'queue') {
      pendingQueue.current = {
        arrival: activeKeyArrival.current ?? arrivals.current,
        cancel: () => {
          cancelled = true;
          adding.then(
            async (added) => {
              await backend.inbox.withdraw(added.row.id);
              sentMessages.current.delete(added.row.id);
              await refreshInbox();
            },
            () => undefined,
          ).catch(reportError);
        },
      };
    }
    const accepted = async (): Promise<void> => {
      const added = await adding;
      if (cancelled) return;
      sentMessages.current.set(added.row.id, { message: held, attachments: sent });
      setWaitingMessages(added.pending);
      await resumeQueuedRuns();
    };
    accepted().catch(refused);
  };

  const takeBackWaiting = async (): Promise<void> => {
    const rows = waitingRef.current.toSorted((left, right) => left.seq - right.seq);
    const answers = await Promise.all(rows.map((row) => backend.inbox.withdraw(row.id)));
    const withdrawn = answers.filter((answer) => answer.outcome === 'withdrawn').map((answer) => answer.row);
    const records = withdrawn.map((row) => sentMessages.current.get(row.id) ?? { message: { text: row.text, pastes: [] }, attachments: [] });
    for (const row of answers) sentMessages.current.delete(row.row.id);
    const current = editorRef.current;
    const texts = withdrawn.map((row) => row.text);
    replaceEditor(placeMessages(withHistory(current, texts.reduce(pushHistory, current.history)), [...records.map((record) => record.message), heldMessageOf(current)]));
    setAttachments([...records.flatMap((record) => record.attachments), ...attachmentsRef.current]);
    await refreshInbox();
  };

  type Resubmit = { text: string; options: StartRunOptions; sessionModel: string };

  const showPromptNotes = (): void => {
    const shown = promptNotes.current;
    promptNotes.current = [];
    for (const text of shown) note(text);
  };

  const runStarted = async (prepare: () => { start: () => Promise<RunView>; resubmit: Resubmit | undefined }, compaction = false): Promise<void> => {
    const viewSeq = sessionViewSeq.current;
    const viewSignal = sessionViewAbort.current.signal;
    const pending = { viewSeq, cancelled: false };
    pendingStartCancel.current = pending;
    dropSuggestion();
    setBusyState(true);
    runSeenSeqRef.current = 0;
    seenPromptIdsRef.current.clear();
    waits.around(() => runStarting(store, now()));
    opSeq.current += 1;
    runSeq.current = opSeq.current;
    cancelPendingRun.current = false;
    disarmExit();
    attention.runEnded(undefined);
    signInFailedRun.current = undefined;
    const { start, resubmit } = prepare();
    try {
      const started = await start();
      if (pendingStartCancel.current === pending) pendingStartCancel.current = undefined;
      if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) {
        if (pending.cancelled) {
          backend.cancel(started.id).catch(reportError);
        } else if (started.parentRunId === null) {
          backgroundSessions.watch(started.sessionId, started.id, { initialActivity: started.status === 'WAITING_HUMAN' ? 'waiting' : 'running' });
          refreshSidebarSessions();
        }
        return;
      }
      if (started.parentRunId === null) {
        seenRootRuns.current.add(started.id);
        refreshSidebarSessions();
      }
      if (cancelPendingRun.current) {
        cancelPendingRun.current = false;
        backend.cancel(started.id).catch(reportError);
      }
      if (openedSession.current !== undefined) openedSession.current.hasRun = true;
      props.onRunCreated?.(started.id);
      waits.around(() => runCreated(store, started.id, now()));
      const ended = await watchRun(started.id, undefined, resubmit, handOverOf(started), viewSeq, viewSignal);
      if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
      const last = await watchQueuedRuns(ended, viewSeq, viewSignal);
      if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
      askSuggestion(last, compaction && last.id === started.id);
    } catch (error) {
      if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) return;
      attention.runEnded({ kind: 'error', reason: describeFailure(error) });
      if (!exiting()) reportError(error);
    } finally {
      if (pendingStartCancel.current === pending) pendingStartCancel.current = undefined;
      if (viewSeq !== sessionViewSeq.current) return;
      promptNotes.current = [];
      runIdRef.current = undefined;
      waits.around(() => {
        setReconnectingSince(undefined);
        runLeft(store);
      });
      setBusyState(false);
      if (externalWakePending.current && !externalWakeRunning.current && !exiting()) void wakeIdleFromInbox();
    }
  };

  const runPrompt = (text: string, options: StartRunOptions = {}): Promise<void> =>
    runStarted(() => {
      const sent = attachmentsRef.current;
      setAttachments([]);
      promptNotes.current = sent.map((attachment) => `attached ${describeAttachment(attachment.file, attachment.image)}`);
      const runOptions: StartRunOptions = {
        ...options,
        ...(sent.length === 0 ? {} : { images: [...(options.images ?? []), ...sent.map((attachment) => attachment.image)] }),
        ...(attachOn && hasMentionToken(text) ? { attachMentions: true } : {}),
      };
      const runModel = sessionModelRef.current;
      return { start: () => backend.startRun(text, runOptions), resubmit: runModel === undefined ? undefined : { text, options: runOptions, sessionModel: runModel } };
    });

  const runCompaction = (instructions: string | undefined): Promise<void> => runStarted(() => ({ start: () => backend.compact(instructions), resubmit: undefined }), true);

  const pane = useTerminalPane({
    backend,
    sessionId: () => openedSession.current?.id,
    fullscreen: terminalState.screen === 'fullscreen',
    screenReader: a11y.screenReader,
    tooSmall: terminalState.tooSmall,
    rows,
    columns: hostWidth('conversation', terminalState, sidebarOn && !a11y.screenReader),
    note: (text) => note(text),
    unprotectedWarning: (reason) => showUnprotected(reason),
    reportError: (error) => reportError(error),
    focusInput: () => {
      focusSidebar(undefined);
      chooseRow(undefined);
    },
    indicator: waitingNotice() !== undefined || transcript.subagents.some((subagent) => subagent.awaitingApproval) ? approvalWaitingIndicator(keys) : undefined,
  });
  const paneRows = pane.region;
  const paneHasKeys = useEffectEvent((): boolean => pane.focused());
  useEffect(() => terminal.setKeysToChild(() => paneHasKeys()), [terminal]);
  const layoutRows = rows - paneRows;
  const inspector = useInspector({
    backend,
    keys,
    timers,
    now,
    fullscreen: terminalState.screen === 'fullscreen',
    overlays: overlayPorts,
    compact: runCompaction,
    isRunning: () => busyRef.current,
    note,
  });
  inspectorRef.current = inspector;
  const host = screenHostOf(settings.shown(), inspector.shown);
  const place = hostPlace(host, terminalState, sidebarOn && !a11y.screenReader);
  const columns = place.width;

  const runSlash = async (line: string): Promise<boolean> => {
    const parsed = parseSlash(line);
    if (parsed === undefined) return false;
    const command = slash.find(parsed.name);
    if (command === undefined) {
      commandOutput(`unknown command /${parsed.name}; /help lists the commands`);
      return true;
    }
    if (sessionModel === undefined && command.needsSession !== false) {
      commandOutput(NEEDS_SESSION_NOTE);
      return true;
    }
    const context: SlashContext = {
      mode,
      model: sessionModel,
      effort: sessionEffort,
      outputStyle: sessionOutputStyle,
      agent: agentView,
      agentEffort,
      setAgentMode: applyAgentMode,
      setAgentEffort: applyAgentEffort,
      refusedWithoutOwnModel: (subject, job) => {
        let id = sessionModelRef.current;
        if (subject !== undefined) {
          try {
            id = listedModelOf(entriesRef.current, subject);
          } catch {
            return false;
          }
        }
        const entry = entriesRef.current.find((candidate) => candidate.id === id);
        if (entry === undefined) return false;
        if (job === undefined) {
          if (answersRequest(entry, {})) return false;
          commandOutput(modelRequestRefusal(shownModel(entry.id), entry));
          return true;
        }
        if (canDoJob(entry, job)) return false;
        commandOutput(modelJobRefusal(shownModel(entry.id), job, entry));
        return true;
      },
      shownModel,
      setEffort: applyEffort,
      setOutputStyle: applyOutputStyle,
      found,
      wait: waitFor,
      toast: (text) => view.showToast(text),
      refreshConnection,
      bypassAllowed,
      commands: slash.list(),
      backend,
      info: commandOutput,
      startRun: async (task, runOptions) => {
        if (busyRef.current) {
          setHint(taskRunningHint(keys));
          return;
        }
        await runPrompt(task, runOptions);
      },
      compact: runCompaction,
      sessions: { startNew: startNewSession, resume: resumeSession, current: () => openedSession.current?.id, now, columns: hostColumnsNow },
      exit: leaveFromPrompt,
      background: (label, work) => waitFor(commandPhaseText(label), work, label),
      autoMode: props.autoMode ?? unavailableAutoMode,
      shell: props.shell ?? unavailableShell,
      screen: { current: () => terminal.state().screen, set: switchScreen },
      keys,
      negotiation: terminal.state().negotiation,
      display: {
        theme: () => theme,
        previewTheme: setPreviewedTheme,
        storeTheme: async (chosen, signal) => {
          await tuiSettings.save('theme', chosen, signal);
          setTheme(chosen);
        },
        notify: () => notify,
        storeNotify: async (chosen, signal) => {
          await tuiSettings.save('notify', chosen, signal);
          setNotify(chosen);
        },
        a11y: () => a11y,
        storedA11y: (name) => storedA11y[name],
        storeTui: async (name, value, signal) => {
          await tuiSettings.save(name, value, signal);
          if (name === 'copyOnSelect') setCopyOnSelect(value);
          if (name === 'promptSuggestions') {
            suggestionsOnRef.current = value;
            setSuggestionsOnState(value);
            if (!value) dropSuggestion();
          }
          if (name === 'sidebar') {
            sidebarOnRef.current = value;
            setSidebarOn(value);
            if (!value) focusSidebar(undefined);
          }
        },
        promptSuggestions: () => suggestionsOnRef.current,
        storeA11y: async (name, value, signal) => {
          await tuiSettings.save(name, value, signal);
          waits.update((state) => ({ ...state, a11y: { ...state.a11y, [name]: value } }));
        },
        pick: overlayPorts.pick,
      },
      keyBindings: { store: bindings, choose: overlayPorts.choose, captureKey: overlayPorts.captureKey },
      overlays: { choose: overlayPorts.choose, promptText: overlayPorts.promptText, closeScreen: overlayPorts.closeScreen },
      externalEditor,
      clipboard: { selected: selectedText, lastAnswer },
      refusedWhileRunning: refusedWhileWorking,
      status: () => statusLines(statusFacts()),
      openInspector: (tab) => {
        if (phaseRef.current !== 'starting') inspector.open(tab);
      },
      openSettings: (live) => settings.open(context, live),
      pane: { open: () => pane.open('command'), close: () => pane.close() },
      ...(props.webui === undefined ? {} : { webui: props.webui }),
      setMode: async (chosen) => {
        overlayPorts.closeScreen();
        const session = await runCancellable(() => backend.setMode(chosen));
        setModeState(session.permissionMode);
        view.showToast(modeToastText(session.permissionMode));
        showAutoNotice(session);
      },
      setModel: applyModel,
      showAutoNotice,
    };
    await command.run(parsed.args, context);
    return true;
  };

  const submit = async (text: string, held: HeldMessage = { text, pastes: [] }): Promise<void> => {
    if (text.trim().startsWith('/')) {
      await runSlash(text);
      return;
    }
    if (busyRef.current) {
      setHint(taskRunningHint(keys));
      return;
    }
    if (sessionModel === undefined) {
      note(NO_MODEL_NOTE);
      return;
    }
    dropSuggestion();
    if (unconfiguredModel.current) {
      replaceEditor(placeMessages(editorRef.current, [held]));
      await flows.modelPicker(sessionModel);
      if (unconfiguredModel.current || editorRef.current.text !== held.text) return;
      replaceEditor(placeText(editorRef.current, ''));
      await runPrompt(text);
      return;
    }
    await runPrompt(text);
  };

  const submitSafely = (text: string, held: HeldMessage): void => {
    prompts.flow(() => submit(text, held)).catch(reportFlowError);
  };

  const sendInitialPrompt = useEffectEvent((): void => {
    if (initialPromptSent.current) return;
    initialPromptSent.current = true;
    if (adoption !== undefined) return;
    const { initialPrompt, initialImages, initialSkill } = props;
    const send = async (): Promise<void> => {
      if (initialImages !== undefined && initialImages.length > 0) await attach(initialImages);
      if (initialPrompt === undefined) return;
      if (initialSkill === undefined) await submit(initialPrompt);
      else await runPrompt(initialPrompt, { skill: initialSkill });
    };
    prompts.flow(send).catch(reportFlowError);
  });

  const reading = loading !== undefined;
  useEffect(() => {
    if (phase.kind === 'ready' && !reading) sendInitialPrompt();
  }, [phase.kind, reading]);

  const attach = async (files: readonly string[]): Promise<void> => {
    const added: Attachment[] = [];
    for (const file of files) added.push({ file, image: await backend.readImage(file) });
    setAttachments([...attachmentsRef.current, ...added]);
  };

  const selectedText = (): SelectedText | undefined => {
    const { selection, source } = view;
    if (selection === undefined) return undefined;
    const extract = extractSelection(source, selection, COPY_MAX_BYTES);
    return extract.complete ? { kind: 'text', text: extract.text } : { kind: 'too-large', bytes: extract.bytes };
  };

  const lastAnswer = (): string | undefined => {
    for (let index = store.count() - 1; index >= 0; index -= 1) {
      const { entry } = store.at(index);
      if (entry.kind === 'assistant' && !entry.open) return entry.text;
    }
    return undefined;
  };

  const applyMode = (chosen: PermissionMode): void => {
    backend
      .setMode(chosen)
      .then((session) => {
        setModeState(session.permissionMode);
        view.showToast(modeToastText(session.permissionMode));
        showAutoNotice(session);
      }, reportError);
  };

  const cycleMode = (): void => {
    if (agentViewRef.current !== undefined) {
      const next = nextAgentMode(agentViewRef.current);
      if (next !== undefined) applyAgentMode(next).catch(agentFailed);
      return;
    }
    applyMode(nextMode({ current: mode, bypassAllowed }));
  };


  const unconnected = phase.kind === 'unconnected';
  const beforeConversation = phase.kind === 'trust' || phase.kind === 'welcome';
  const modelsUnread = phase.kind === 'trust';
  const syncBanner = useEffectEvent((): void => {
    if (store.byKey(BANNER_KEY) !== undefined || (sessionModel === undefined && (unconnected || beforeConversation)))
      showBanner(bannerModelIn(phaseRef.current, sessionModel, sessionEffort, modelReadingRef.current), bannerNotices(), true);
  });

  const measured = useEffectEvent((entry: MomongaModelEntry, announce: boolean, seq: number): void => showModel(entry, announce, seq));
  const measurementFailed = useEffectEvent((error: unknown, announce: boolean, seq: number): void => modelUnread(error, announce, seq));
  useEffect(() => {
    if (probe === undefined) return undefined;
    const { announce, seq } = probe;
    return followMeasurement(
      { read: () => backend.model(), timers },
      probe.retryAfterSeconds,
      (entry) => measured(entry, announce, seq),
      (error) => measurementFailed(error, announce, seq),
      (state) => waits.update((before) => (before.measuring === undefined ? before : { ...before, measuring: { since: before.measuring.since, state } })),
    );
  }, [probe, backend, timers]);

  const fileLinksFailed = useEffectEvent((error: unknown): void => reportError(error));
  useEffect(() => {
    const watching = new AbortController();
    const watchStore = (watched: TranscriptStore): (() => void) => watchFileLinks(watched, (candidates, signal) => backend.fileLinks(candidates, signal), watching.signal, (error) => fileLinksFailed(error));
    const unwatchMain = watchStore(store);
    const unwatchAgents = agents.watch(watchStore);
    return () => {
      watching.abort();
      unwatchMain();
      unwatchAgents();
    };
  }, [store, backend, agents]);

  const seenRootRuns = useRef(new Set<string>());
  const externalWakePending = useRef(false);
  const externalWakeRunning = useRef(false);
  const wakeIdleFromInbox = useEffectEvent(async (): Promise<void> => {
    if (busyRef.current || readingRef.current || switchingRef.current || externalWakeRunning.current) {
      externalWakePending.current = true;
      return;
    }
    const viewSeq = sessionViewSeq.current;
    const viewSignal = sessionViewAbort.current.signal;
    externalWakeRunning.current = true;
    try {
      while (!exiting() && !viewSignal.aborted && viewSeq === sessionViewSeq.current && !busyRef.current && !readingRef.current && !switchingRef.current) {
        externalWakePending.current = false;
        const runs = await backend.runs();
        if (viewSignal.aborted || viewSeq !== sessionViewSeq.current) break;
        const unseen = runs.find((run) => run.parentRunId === null && !seenRootRuns.current.has(run.id));
        if (unseen === undefined) {
          if (!externalWakePending.current) break;
          continue;
        }
        seenRootRuns.current.add(unseen.id);
        await runStarted(() => ({ start: async () => unseen, resubmit: undefined }));
      }
    } catch (error) {
      if (!exiting() && !viewSignal.aborted && viewSeq === sessionViewSeq.current) reportError(error);
    } finally {
      externalWakeRunning.current = false;
    }
  });
  const inboxChanged = useEffectEvent((): void => {
    refreshInbox().catch(reportError);
    if (busyRef.current || readingRef.current || switchingRef.current || externalWakeRunning.current) {
      externalWakePending.current = true;
      return;
    }
    void wakeIdleFromInbox();
  });
  const inboxStreamLost = useEffectEvent((error: unknown): void => reportError(error));
  const printedJudgements = useRef(new Set<string>());
  const judgementsPrinted = useRef<Promise<void>>(Promise.resolve());
  const printJudgements = useEffectEvent((judgements: readonly MemoryJudgementView[], signal: AbortSignal): Promise<void> => {
    const settled = displaysSettled.current;
    const printed = judgementsPrinted.current.then(() => settled).then(() => printDueJudgements(judgements, signal));
    judgementsPrinted.current = printed.then(
      () => undefined,
      () => undefined,
    );
    return printed.then((memoryIds) => (memoryIds.length === 0 ? undefined : backend.markMemoryJudgementsShown(memoryIds)));
  });
  const printDueJudgements = (judgements: readonly MemoryJudgementView[], signal: AbortSignal): readonly string[] => {
    if (signal.aborted) return [];
    const due = judgements
      .filter((judgement) => !printedJudgements.current.has(judgement.memoryId))
      .map((judgement) => ({ memoryId: judgement.memoryId, level: memoryJudgementLevel(judgement), text: formatMemoryJudgement(judgement, shownModel) }));
    if (due.length === 0) return [];
    for (const line of due) {
      printedJudgements.current.add(line.memoryId);
      append({ kind: 'notice', level: line.level, text: line.text });
    }
    return due.map((line) => line.memoryId);
  };
  useEffect(() => {
    if (followedSession === undefined) return undefined;
    const following = new AbortController();
    const lost = (error: unknown): void => {
      if (!following.signal.aborted) inboxStreamLost(error);
    };
    backend.inbox
      .follow(
        followedSession.id,
        followedSession.after,
        {
          changed: () => inboxChanged(),
          opened: () => {
            backend
              .memoryJudgements(followedSession.cwd)
              .then((judgements) => printJudgements(judgements.filter((judgement) => judgement.owed), following.signal))
              .catch(lost);
          },
          memoryJudged: (memoryId) => {
            backend
              .memoryJudgement(memoryId)
              .then((judgement) => printJudgements(judgement.closed ? [] : [judgement], following.signal))
              .catch(lost);
          },
          sessionRecord: (event) => foldSessionRecord(store, event),
          agentState: (fact) => {
            const held = agentViewRef.current;
            if (held !== undefined) setAgentView(agentViewWithFact(held, fact));
          },
          modeChanged: (nextMode) => setModeState(nextMode),
          peerMessageHeld: (event) => {
            const sender = event.fromName === null ? event.fromSessionId : `${event.fromName} (${event.fromSessionId})`;
            append({
              kind: 'notice',
              level: 'warning',
              text: `Held message ${event.messageId} from ${sender} (${event.fromCwd}): "${event.preview}" — ${event.reason}. Approve: /sessions approve ${event.messageId} | Reject: /sessions reject ${event.messageId}`,
            });
            if (notify !== 'off') terminal.bell();
          },
        },
        following.signal,
      )
      .catch(lost);
    return () => following.abort();
  }, [followedSession, backend, store]);

  useEffect(
    () =>
      terminal.subscribeScreen((request) => {
        if (request.type === 'notice') warn(request.text);
      }),
    [terminal],
  );

  const knownModel = model ?? entriesRef.current.find((known) => known.id === sessionModel);
  const imageInput = capabilities?.imageInput === true || (knownModel !== undefined && (isConversationCapabilities(knownModel.capabilities) || (isChainCapabilities(knownModel.capabilities) && knownModel.capabilities.imageInput === true)));

  const slashMenu = useSlashMenu({ editor, commands: slash.list(), active: phase.kind === 'ready' || phase.kind === 'unconnected', height: layoutRows });
  const shellDraft = editor.shell;
  const atMenu = useAtMenu({
    editor,
    active: phase.kind === 'ready' && !shellDraft,
    attachOn,
    rowsCap: menuRowsCap(layoutRows),
    keys,
    candidates: (signal) => backend.userInput.fileCandidates(signal),
    pause: () => new Promise<void>((resolve) => void timers.setTimeout(resolve, 0)),
    reportError,
  });

  const toggleAttach = async (): Promise<void> => {
    const next = !attachOn;
    await runCancellable((signal) => tuiSettings.save('attachFileMentions', next, signal));
    setAttachOn(next);
  };

  const applyAtAct = (act: AtAct): void => {
    if (act.kind === 'place') replaceEditor(placeCaret(placeText(editorRef.current, act.text), act.cursor));
    else if (act.kind === 'toggle') runFlow(toggleAttach);
  };

  const pasteFromClipboard = async (): Promise<void> => {
    const content = await waitFor(READING_CLIPBOARD, (signal) => backend.userInput.readClipboard(signal));
    if (content.kind === 'unsupported') setHint(NO_CLIPBOARD_PROGRAM_HINT);
    else if (content.kind === 'failed') setHint(clipboardReadMessage(content));
    else if (content.kind === 'text') replaceEditor(insertPaste(editorRef.current, content.text));
    else if (content.kind === 'image' && !imageInput) setHint(NO_IMAGE_INPUT_HINT);
    else if (content.kind === 'image') {
      imageCount.current += 1;
      const label = imageSpanLabel(imageCount.current);
      const next = insertSpan(editorRef.current, label);
      replaceEditor(next);
      setAttachments([...heldAttachments(attachmentsRef.current, next.pastes), { file: label, image: content.image, label }]);
    }
  };

  const clearOtherSelections = (): void => {
    view.clearSelection();
    if (pane.selection() !== undefined) pane.select(undefined);
  };

  const editorClipboard: EditorClipboardPorts = {
    copy: (text) => backend.copyToClipboard(text),
    read: (signal) => backend.userInput.readClipboard(signal),
    toast: (text) => view.showToast(text),
    reportError,
  };

  const mainEditorTarget: EditorTarget = { get: () => editorRef.current, set: replaceEditor, active: () => !unmounted.current };

  const copyEditorSelection = (state: EditorState): void => copyEditorText(editorClipboard, state);

  const cutEditorSelection = (current: EditorState): void => cutEditorText(editorClipboard, mainEditorTarget, current);

  const runShell = (): void => {
    const outcome = enterOf(editorRef.current);
    if (outcome.kind === 'blank') return;
    if (outcome.kind === 'newline') {
      replaceEditor(outcome.state);
      return;
    }
    const asked = shellCommandOf(editorRef.current);
    if (asked === undefined) return;
    if (phase.kind === 'starting') {
      setHint(STILL_STARTING_HINT);
      return;
    }
    if (busyRef.current || shellRunning.current) {
      setHint(taskRunningHint(keys));
      return;
    }
    if (readingRef.current) return;
    if (sessionModel === undefined) {
      note(NEEDS_SESSION_NOTE);
      return;
    }
    const remembered = shellHistoryText(asked);
    replaceEditor(emptyEditor(pushHistory(editorRef.current.history, remembered)));
    backend.recordHistory(remembered).catch(reportError);
    const command: WaitingPhase = { text: commandPhaseText(shellLabel(asked)), startedAt: now() };
    shellRunning.current = true;
    addCommand(command);
    const running = shellStarted(store, asked, now());
    const work = async (signal: AbortSignal): Promise<void> => {
      const stop = (): void => {
        backend.userInput.stopShell().catch(reportError);
      };
      signal.addEventListener('abort', stop, { once: true });
      try {
        const io = { onUnprotected: (reason: string) => showUnprotected(reason), onOutput: (text: string) => shellOutput(store, running, text) };
        shellEnded(store, running, await backend.userInput.shell(asked.command, asked.include, io), now());
      } catch (error) {
        shellFailed(store, running, now());
        throw error;
      } finally {
        signal.removeEventListener('abort', stop);
        shellRunning.current = false;
        dropCommand(command);
      }
    };
    opSeq.current += 1;
    tasks.run(work, { seq: opSeq.current }).catch(reportError);
  };

  const leaveShell = (): void => replaceEditor(leftShell(editorRef.current));

  const unprotectedShown = useRef(false);
  const showUnprotected = (reason: string): void => {
    if (unprotectedShown.current) return;
    unprotectedShown.current = true;
    note(reason);
  };
  const placeMenuText = (text: string): void => replaceEditor(placeText(editorRef.current, text));

  const exitOnSecondPress = (action: ExitAction): void => {
    if (armedExit.current?.action === action) {
      disarmExit();
      leaveFromPrompt();
      return;
    }
    armedExit.current = { action, timer: timers.setTimeout(disarmExit, EXIT_ARM_MS) };
    setHint(exitHint(keys.hintFor(action)));
  };

  const cancelAndArmExit = (action: ExitAction): void => {
    cancelNewest();
    exitOnSecondPress(action);
  };

  useEffect(
    () => () => {
      if (armedExit.current !== undefined) timers.clearTimeout(armedExit.current.timer);
    },
    [timers],
  );

  const searchHistory = async (): Promise<void> => {
    const entries = editorRef.current.history.toReversed();
    if (entries.length === 0) return;
    const chosen = await overlayPorts.pick({ title: HISTORY_SEARCH_TITLE, rows: entries.map((entry) => ({ label: entry.replaceAll('\n', ' ') })), decideOn: 'enter', filter: true });
    const entry = chosen === undefined ? undefined : entries[chosen];
    if (entry !== undefined) replaceEditor(placeText(editorRef.current, entry));
  };

  const editExternally = async (): Promise<void> => {
    const outcome = await externalEditor.edit(expandedText(editorRef.current), 'draft');
    if (outcome.kind === 'unset') setHint(editorUnsetHint(keys));
    else replaceEditor(placeText(editorRef.current, outcome.text));
  };

  const onEnter = (): void => {
    const outcome = enterOf(editorRef.current);
    if (outcome.kind === 'blank') return;
    if (outcome.kind === 'newline') {
      replaceEditor(outcome.state);
      return;
    }
    const command = outcome.text.trim().startsWith('/');
    if (shellRunning.current && !command) {
      setHint(taskRunningHint(keys));
      return;
    }
    if (phase.kind === 'starting') {
      setHint(STILL_STARTING_HINT);
      return;
    }
    if (!command && readingRef.current) return;
    if (!command && busyRef.current) {
      const delivery = busyDeliveryOf(keys, 'prompt.submit');
      if (delivery === undefined) setHint(taskRunningHint(keys));
      else sendWhileBusy(delivery);
      return;
    }
    if (!command && sessionModel === undefined) {
      note(NO_MODEL_NOTE);
      return;
    }
    setAttachments(heldAttachments(attachmentsRef.current, editorRef.current.pastes));
    const held = heldMessageOf(editorRef.current);
    replaceEditor(outcome.state);
    backend.recordHistory(outcome.text).catch(reportError);
    submitSafely(outcome.text, held);
  };

  const chooseRow = (target: ViewTarget | undefined): void => {
    listFocusRef.current = target;
    setListFocus(target);
  };

  const focusSidebar = (entry: SidebarTargetEntry | undefined): void => {
    sidebarFocusRef.current = entry;
    setSidebarFocus(entry);
  };

  const syncLiveTui = useEffectEvent(async (): Promise<void> => {
    const next = effectiveTuiOf(await backend.settings());
    setTheme(next.theme);
    setNotify(next.notify);
    if (props.copyOnSelect === undefined) setCopyOnSelect(next.copyOnSelect);
    suggestionsOnRef.current = next.promptSuggestions;
    setSuggestionsOnState(next.promptSuggestions);
    if (!next.promptSuggestions) dropSuggestion();
    sidebarOnRef.current = next.sidebar;
    setSidebarOn(next.sidebar);
    if (!next.sidebar) focusSidebar(undefined);
    waits.update((state) => ({ ...state, a11y: { screenReader: next.screenReader, reducedMotion: next.reducedMotion } }));
  });
  syncLiveTuiRef.current = syncLiveTui;

  const sidebarFactsNow = (): SidebarFacts => ({ ...sidebarFactsRef.current, scroll: sidebarScrollRef.current });

  const scrollSidebar = (section: SidebarSectionName, top: number): void => {
    if (section === 'sessions') sidebarRevealRef.current = undefined;
    if (sidebarScrollRef.current[section] === top) return;
    const next = { ...sidebarScrollRef.current, [section]: top };
    sidebarScrollRef.current = next;
    setSidebarScrollState(next);
  };

  const revealOpenSession = (listed: readonly SessionSummary[], seq: number): void => {
    const reveal = sidebarRevealRef.current;
    const opened = openedSession.current;
    if (reveal === undefined || seq < reveal.afterSeq || opened === undefined) return;
    sidebarRevealRef.current = undefined;
    const facts: SidebarFacts = { ...sidebarFactsNow(), sessions: listed, currentSessionId: opened.id, currentCreatedAt: opened.createdAt };
    const top = sidebarTopShowing(facts, 'sessions', openSessionIndexOf(listed, opened.id, opened.createdAt));
    if (top === sidebarScrollRef.current.sessions) return;
    const next = { ...sidebarScrollRef.current, sessions: top };
    sidebarScrollRef.current = next;
    setSidebarScrollState(next);
  };

  const focusHomeCard = (index: number | undefined): void => {
    homeFocusRef.current = index;
    setHomeFocusCard(index);
  };

  const sidebarLinesRef = useRef<readonly SidebarRow[]>([]);
  const sidebarFactsRef = useRef<SidebarFacts>({
    width: 0,
    rows: 0,
    folder: '',
    currentSessionId: undefined,
    currentCreatedAt: undefined,
    currentTitle: undefined,
    currentLive: false,
    currentHasRuns: false,
    sessions: [],
    subagents: [],
    shownAgentId: undefined,
    version: props.startup?.version,
    filled: false,
    scroll: { sessions: 0, agents: 0 },
  });
  const sidebarShownRef = useRef(false);
  const homeShownRef = useRef(false);
  const homeFolderRef = useRef(path.basename(backend.cwd));
  const homeNoticesCountRef = useRef(0);

  const toggleSidebar = (): void => {
    const next = !sidebarOnRef.current;
    sidebarOnRef.current = next;
    setSidebarOn(next);
    if (!next) focusSidebar(undefined);
    if (props.tuiSettings !== undefined) void runCancellable((signal) => tuiSettings.save('sidebar', next, signal)).catch(reportFlowError);
  };

  const activateSidebarTarget = (target: SidebarTarget): void => {
    focusSidebar(undefined);
    if (target.kind === 'more') {
      const facts = sidebarFactsNow();
      const shown = sidebarShownItemsOf(facts, target.section);
      const page = shown.end - shown.start;
      scrollSidebar(target.section, sidebarWheelTopOf(facts, target.section, target.direction === 'up' ? -page : page));
      return;
    }
    if (target.kind === 'action') {
      switch (target.action) {
        case 'new':
          void startNewSession().catch(reportError);
          break;
        case 'resume':
          runFlow(() => pickConversation(resumePorts));
          break;
        case 'settings':
          void runSlash('/config').catch(reportError);
          break;
      }
      return;
    }
    if (target.kind === 'session') {
      if (phaseRef.current !== 'ready' && phaseRef.current !== 'unconnected') return;
      if (target.id !== openedSession.current?.id) void resumeSession(target.id).catch(reportError);
      return;
    }
    openView(target.target);
  };

  const listRows = (): readonly ViewTarget[] => listTargetsRef.current;

  const openView = (target: ViewTarget): void => {
    agentsRef.current.open(target.kind === 'main' ? undefined : target.runId);
    chooseRow(undefined);
  };

  const onSidebarKey = (event: KeyEvent, pressed: KeyTable): void => {
    const facts = sidebarFactsNow();
    const targets = sidebarTargetsOf(facts);
    const current = resolvedSidebarFocus(targets, sidebarFocusRef.current);
    if (current !== undefined) focusSidebar(current);
    const pos = current === undefined ? -1 : targets.indexOf(current);
    const sidebarAction = pressed.actionOf(SIDEBAR_CONTEXTS, event);
    const focusEntry = (index: number): void => {
      const entry = targets[index];
      if (entry === undefined) return;
      focusSidebar(entry);
      if (entry.section === 'fixed') return;
      const top = sidebarTopShowing(facts, entry.section, entry.index);
      if (top !== sidebarSectionsOf(facts)[entry.section].top) scrollSidebar(entry.section, top);
    };
    if (sidebarAction === 'sidebar.up') focusEntry(pos <= 0 ? 0 : pos - 1);
    else if (sidebarAction === 'sidebar.down') focusEntry(pos < 0 ? 0 : Math.min(pos + 1, targets.length - 1));
    else if (sidebarAction === 'sidebar.open' && current !== undefined) activateSidebarTarget(current.target);
    else if (sidebarAction === 'sidebar.close') focusSidebar(undefined);
    else {
      const editorAction = pressed.actionOf(EDITOR_CONTEXTS, event);
      if (editorAction === 'sidebar.focus') focusSidebar(undefined);
      else if (editorAction === 'sidebar.toggle') toggleSidebar();
      else {
        focusSidebar(undefined);
        routeKey(keyRouteOf(routeFacts()), event, pressed);
      }
    }
  };

  const onListKey = (event: KeyEvent, pressed: KeyTable): void => {
    const rowsShown = listRows();
    const chosen = chosenIndexOf(rowsShown, listFocusRef.current);
    const listAction = pressed.actionOf(AGENT_LIST_CONTEXTS, event);
    const rowAt = (index: number): ViewTarget => {
      const target = rowsShown[index];
      if (target === undefined) throw new Error(`the list of views has no row ${index}`);
      return target;
    };
    if (listAction === 'agents.next') chooseRow(rowAt(Math.min(chosen + 1, rowsShown.length - 1)));
    else if (listAction === 'agents.previous') chooseRow(chosen === 0 ? undefined : rowAt(chosen - 1));
    else if (listAction === 'agents.open') {
      if (listSeen.current.drawn) openView(rowAt(chosen));
    }
    else if (pressed.actionOf(EDITOR_CONTEXTS, event) === 'run.stop') chooseRow(undefined);
    else {
      chooseRow(undefined);
      routeKey(keyRouteOf(routeFacts()), event, pressed);
    }
  };

  const onEditorAction = (action: ActionId | undefined, typed: string | undefined, event: KeyEvent, pressed: KeyTable): void => {
    const starting = phase.kind === 'starting';
    const working = (busyRef.current && !betweenRuns.current) || tasks.active() || commands.length > 0;
    const current = editorRef.current;
    if (action === 'sidebar.toggle') {
      toggleSidebar();
      return;
    }
    if (action === 'terminal.toggle') {
      if (sessionModel === undefined) note(NEEDS_SESSION_NOTE);
      else pane.open('chord');
      return;
    }
    if (action === 'sidebar.focus') {
      if (sidebarShownRef.current) {
        const first = sidebarTargetsOf(sidebarFactsNow())[0];
        if (first !== undefined) focusSidebar(first);
      }
      return;
    }
    const selectionAction = pressed.selectionActionOf(event, { selected: hasSelection(current), busy: working });
    if (selectionAction === 'editor.copy') {
      copyEditorSelection(current);
      return;
    }
    if (selectionAction === 'editor.cut') {
      cutEditorSelection(current);
      return;
    }
    if ((action === 'run.stop' || action === 'shell.leave') && hasSelection(current)) {
      replaceEditor(clearSelection(current));
      return;
    }
    if (homeShownRef.current && current.text === '' && !busyRef.current) {
      const cardFocused = homeFocusRef.current;
      if (cardFocused !== undefined) {
        if (action === 'prompt.submit') {
          const item = HOME_SUGGESTIONS[cardFocused];
          focusHomeCard(undefined);
          if (item !== undefined) replaceEditor(placeText(current, item.label));
          return;
        }
        if (action === 'editor.right' || action === 'prompt.queue') {
          focusHomeCard((cardFocused + 1) % HOME_SUGGESTIONS.length);
          return;
        }
        if (action === 'editor.left') {
          focusHomeCard((cardFocused - 1 + HOME_SUGGESTIONS.length) % HOME_SUGGESTIONS.length);
          return;
        }
        if (action === 'run.stop') {
          focusHomeCard(undefined);
          return;
        }
      } else if (action === 'prompt.queue') {
        focusHomeCard(0);
        return;
      }
    }
    if (homeFocusRef.current !== undefined) focusHomeCard(undefined);
    if (action === 'prompt.submit') onEnter();
    else if (action === 'prompt.queue' || action === 'prompt.steer') {
      const delivery = busyDeliveryOf(keys, action);
      if (busyRef.current && delivery !== undefined) sendWhileBusy(delivery);
    } else if (action === 'editor.up' && waitingRef.current.length > 0 && onFirstLine(current)) runFlow(takeBackWaiting);
    else if (action === 'transcript.detail') {
      if (!starting) toolView.showNewest();
    } else if (action === 'inspector.open') {
      if (!starting) inspector.open();
    } else if (action === 'run.stop') {
      const keyArrival = activeKeyArrival.current ?? arrivals.current;
      if (pendingQueue.current?.arrival === keyArrival || working) cancelNewest();
      else if (current.text === '' && drawnGhostNow() !== undefined) dismissSuggestion();
    } else if (action === 'prompt.interrupt') {
      if (starting) finish({});
      else if (armedExit.current?.action === action) exitOnSecondPress(action);
      else if (working) cancelAndArmExit(action);
      else if (current.text === '') exitOnSecondPress(action);
      else replaceEditor(emptyEditor(current.history));
    } else if (action === 'prompt.exit') {
      if (current.text !== '') replaceEditor(applyAction(current, 'editor.deleteAfter'));
      else if (!starting) exitOnSecondPress(action);
    } else if (action === 'history.search') runFlow(searchHistory);
    else if (action === 'editor.external') runFlow(editExternally);
    else if (action === 'screen.repaint') writeThroughInk('');
    else if (action === 'prompt.pasteImage') runFlow(pasteFromClipboard);
    else if (action === 'editor.deleteBefore' && current.text === '' && attachmentsRef.current.length > 0) setAttachments(attachmentsRef.current.slice(0, -1));
    else if (action === 'editor.down' && current.text === '' && applyAction(current, action) === current && !sidebarShownRef.current && listRows().length > 0) chooseRow({ kind: 'main' });
    else if (isEditorAction(action)) {
      const next = applyAction(current, action);
      replaceEditor(next);
      if (hasSelection(next)) clearOtherSelections();
    } else if (action === undefined && typed !== undefined) replaceEditor(typedIntoDraft(current, typed));
  };

  const baseRouteFacts = (): Omit<KeyRouteFacts, 'suggestionShown'> => ({
    terminalFocused: pane.focused(),
    trust: phase.kind === 'trust',
    toolView: toolViewShown(toolViewOpening, viewedLive, transcriptWidth, panel !== undefined || switching),
    overlay: prompts.overlayKind(),
    settings: settings.shown(),
    inspector: inspector.shown,
    welcome: phase.kind === 'welcome',
    prompt: prompts.promptStage(),
    detail: prompts.detailShown(panelFacts),
    sidebarFocused: sidebarFocusRef.current !== undefined && sidebarShownRef.current,
    shellDraft: editorRef.current.shell,
    menuOpen: slashMenu.isOpen(editorRef.current) || atMenu.isOpen(editorRef.current) || dropUpRef.current !== undefined,
    agentsChosen: !sidebarShownRef.current && listFocusRef.current !== undefined && listRows().length > 0,
    fullscreen,
  });

  const ghostNow = (base: Omit<KeyRouteFacts, 'suggestionShown'>): string | undefined => {
    const shown = suggestionRef.current;
    if (shown === undefined || shown.dismissed || !suggestionsOnRef.current || a11y.screenReader || mode === 'plan' || phase.kind !== 'ready' || busyRef.current || readingRef.current || shownAgent !== undefined || !inputShown || keyRouteOf({ ...base, suggestionShown: false }) !== 'editor') return undefined;
    const { text, cursor } = editorRef.current;
    const remainder = ghostOf(shown.text, text, cursor);
    if (remainder === undefined) return undefined;
    const pw = prefixWidthOf(editorRef.current.shell ? SHELL_MARK : PLAIN_MARK);
    return ghostCells(remainder, textColumns(columns, pw), layoutInput(text, cursor, columns, pw).caretCol) === '' ? undefined : remainder;
  };

  const routeFacts = (): KeyRouteFacts => {
    const base = baseRouteFacts();
    return { ...base, suggestionShown: ghostNow(base) !== undefined };
  };

  const judgedGhost = (): number | undefined => (arrivals.current > 0 ? arrivedGhost.current : drawnGhost.current);

  const drawnGhostNow = (): string | undefined => {
    const shown = suggestionRef.current;
    const ghost = ghostNow(baseRouteFacts());
    return shown !== undefined && ghost !== undefined && judgedGhost() === shown.generation ? ghost : undefined;
  };

  const onDraftKey = (route: 'shell' | 'menu' | 'suggestion' | 'editor', event: KeyEvent, pressed: KeyTable, action: ActionId | undefined, typed: string | undefined): void => {
    if (route === 'shell') {
      const shellAction = pressed.actionOf(SHELL_CONTEXTS, event);
      if (shellAction === 'shell.run') runShell();
      else if (shellAction === 'shell.leave' && hasSelection(editorRef.current)) replaceEditor(clearSelection(editorRef.current));
      else if (shellAction === 'shell.leave' || (action === 'editor.deleteBefore' && editorRef.current.text === '')) leaveShell();
      else if (action !== 'prompt.submit' && action !== 'prompt.queue' && action !== 'prompt.steer') onEditorAction(action, typed, event, pressed);
      return;
    }
    if (route === 'menu') {
      const activeDropUp = dropUpRef.current;
      if (activeDropUp !== undefined) {
        const menuAction = pressed.actionOf(MENU_CONTEXTS, event);
        if (menuAction === 'menu.close') {
          setDropUp(undefined);
          return;
        }
        if (activeDropUp.kind === 'model') {
          if (menuAction === 'menu.left') {
            if (activeDropUp.activePane === 'models') setDropUp({ ...activeDropUp, activePane: 'providers' });
            setDropUpTooltip({ source: 'keyboard' });
            return;
          }
          if (menuAction === 'menu.right') {
            const selected = activeDropUp.providers[activeDropUp.providerIndex];
            if (activeDropUp.activePane === 'providers' && selected !== undefined && selected.disabled !== true && selected.models.length > 0) {
              selectModelDropUpProvider(activeDropUp, activeDropUp.providerIndex, 'models', true);
            }
            setDropUpTooltip({ source: 'keyboard' });
            return;
          }
          if (menuAction === 'menu.up' || menuAction === 'menu.down') {
            const direction = menuAction === 'menu.up' ? 'up' : 'down';
            if (activeDropUp.activePane === 'providers') {
              if (activeDropUp.providers.length > 0) {
                const nextIndex = nextEnabledDropUpIndex(activeDropUp.providers, activeDropUp.providerIndex, direction);
                selectModelDropUpProvider(activeDropUp, nextIndex, 'providers', activeDropUp.modelsOpen);
              }
            } else {
              const models = activeDropUp.providers[activeDropUp.providerIndex]?.models ?? [];
              if (models.length > 0) {
                const nextModelIndex = nextEnabledDropUpIndex(models, activeDropUp.modelIndex, direction);
                setDropUp({
                  ...activeDropUp,
                  modelIndex: nextModelIndex,
                  modelTop: topFor(nextModelIndex, activeDropUp.modelTop, models.length, dropUpVisibleCap()),
                });
              }
            }
            setDropUpTooltip({ source: 'keyboard' });
            return;
          }
          if (menuAction === 'menu.run' || menuAction === 'menu.complete') {
            const selected = activeDropUp.providers[activeDropUp.providerIndex];
            if (activeDropUp.activePane === 'providers') {
              if (selected !== undefined && selected.disabled !== true && selected.models.length > 0) {
                selectModelDropUpProvider(activeDropUp, activeDropUp.providerIndex, 'models', true);
                setDropUpTooltip({ source: 'keyboard' });
              }
              return;
            }
            const item = selected?.models[activeDropUp.modelIndex];
            if (item !== undefined && item.disabled !== true && item.action !== undefined) chooseModelDropUpAction(item.action);
            else if (item === undefined) setDropUp(undefined);
            return;
          }
          setDropUp(undefined);
        } else {
          if (menuAction === 'menu.up' || menuAction === 'menu.down') {
            const count = activeDropUp.items.length;
            if (count > 0) {
              const index = nextEnabledDropUpIndex(activeDropUp.items, activeDropUp.index, menuAction === 'menu.up' ? 'up' : 'down');
              setDropUp({ ...activeDropUp, index, top: topFor(index, activeDropUp.top, count, dropUpVisibleCap()) });
            }
            return;
          }
          if (menuAction === 'menu.run' || menuAction === 'menu.complete') {
            const item = activeDropUp.items[activeDropUp.index];
            if (item !== undefined && item.disabled !== true) chooseDropUpItem(activeDropUp.kind, item);
            else if (item === undefined) setDropUp(undefined);
            return;
          }
          setDropUp(undefined);
        }
      }
      const menuAction = pressed.actionOf(MENU_CONTEXTS, event);
      const atAct = isMenuAction(menuAction) ? atMenu.act(editorRef.current, menuAction) : undefined;
      if (atAct !== undefined) {
        applyAtAct(atAct);
        return;
      }
      const menuAct = isMenuAction(menuAction) ? slashMenu.act(editorRef.current, menuAction) : undefined;
      if (menuAct?.kind === 'handled') return;
      if (menuAct !== undefined) placeMenuText(menuAct.text);
      if (menuAct?.kind === 'complete') return;
      if (menuAction === 'menu.left' || menuAction === 'menu.right') {
        onEditorAction(pressed.actionOf(EDITOR_CONTEXTS, event), typed, event, pressed);
        return;
      }
    }
    if (route === 'suggestion' && pressed.actionOf(SUGGESTION_CONTEXTS, event) === 'suggestion.accept') {
      const ghost = drawnGhostNow();
      if (ghost !== undefined) {
        replaceEditor(acceptOf(editorRef.current, ghost));
        showSuggestion(undefined);
        return;
      }
    }
    onEditorAction(action, typed, event, pressed);
  };

  const focusedEmulator = (): Emulator => {
    const emulator = pane.emulator();
    if (emulator === undefined) throw new Error('a focused terminal pane has an emulator');
    return emulator;
  };

  const onTerminalKey = (event: KeyEvent, pressed: KeyTable): void => {
    const action = pressed.actionOf(TERMINAL_CONTEXTS, event);
    if (action === 'terminal.toggle') {
      pane.unfocus();
      return;
    }
    if (action === 'terminal.copy') {
      panePointer.copySelection();
      return;
    }
    const emulator = focusedEmulator();
    const encoded = encodeKey(action === 'terminal.sendPrefix' ? SEND_PREFIX : event, emulator.modes());
    if (encoded.kind === 'send') {
      pane.send(encoded.bytes);
      pane.userInput();
    } else if (encoded.kind === 'scroll') {
      const page = emulator.size().rows - 1;
      pane.scrollTo(scrolledBy(pane.view(), emulator, encoded.direction === 'up' ? -page : page));
    }
  };

  const routeKey = (route: KeyRoute, event: KeyEvent, pressed: KeyTable): void => {
    const action = pressed.actionOf(EDITOR_CONTEXTS, event);
    const typed = pressed.typedOf(event);
    switch (route) {
      case 'terminal':
        onTerminalKey(event, pressed);
        return;
      case 'trust':
        if (phase.kind === 'trust') prompts.trustKey(phase.path, event, pressed);
        return;
      case 'tool-view':
        if (!toolView.key(event, pressed)) routeKey(keyRouteOf({ ...routeFacts(), toolView: false }), event, pressed);
        return;
      case 'overlay':
        prompts.overlayKey(event, pressed);
        return;
      case 'settings':
        settings.key(event, pressed);
        return;
      case 'inspector':
        inspector.key(event, pressed);
        return;
      case 'welcome':
        return;
      case 'sidebar':
        onSidebarKey(event, pressed);
        return;
      case 'agents':
        onListKey(event, pressed);
        return;
      case 'prompt':
      case 'shell':
      case 'menu':
      case 'suggestion':
      case 'editor':
        if (action === 'mode.cycle') {
          if (dropUpRef.current !== undefined) setDropUp(undefined);
          if (sessionModel !== undefined) cycleMode();
        } else if (route === 'prompt') prompts.runPromptKey(event, pressed);
        else onDraftKey(route, event, pressed, action, typed);
    }
  };

  const screenNow = (): string => {
    if (pane.focused()) return TERMINAL_SCREEN;
    if (toolView.shown) return TOOL_VIEW_SCREEN;
    if (settings.shown() && prompts.overlayKind() === undefined) return SETTINGS_SCREEN;
    const base = prompts.screenId(phase.kind === 'trust');
    if (base !== 'prompt') return base;
    if (inspector.shown) return 'inspector';
    if (phase.kind === 'starting') return 'starting';
    if (phase.kind === 'welcome') return 'welcome';
    return base;
  };

  const judgedScreen = (): string | undefined => (arrivals.current > 0 ? arrivedScreen.current : drawnScreen.current);

  const isLaunchScreen = (): boolean => drawnScreen.current === undefined || judgedScreen() === 'starting' || judgedScreen() === 'trust' || judgedScreen() === 'welcome';

  const returningToPrompt = (): boolean => screenNow() === 'prompt' && !isLaunchScreen();

  const applyReturningPromptKey = (event: KeyEvent, pressed: KeyTable): void => {
    const action = pressed.actionOf(EDITOR_CONTEXTS, event);
    const typed = pressed.typedOf(event);
    if (!isEditorAction(action) && (action !== undefined || typed === undefined)) return;
    disarmExit();
    setHint(undefined);
    const current = editorRef.current;
    if (action === 'editor.deleteBefore' && current.text === '') {
      if (current.shell) leaveShell();
      else if (attachmentsRef.current.length > 0) setAttachments(attachmentsRef.current.slice(0, -1));
      else replaceEditor(applyAction(current, action));
      return;
    }
    if (isEditorAction(action)) replaceEditor(applyAction(current, action));
    else if (typed !== undefined) replaceEditor(typedIntoDraft(current, typed));
  };

  const followsAnswer = (event: KeyEvent): boolean => {
    const mark = answerMark.current;
    if (!isPlainKey(event, 'escape') || mark === undefined) return false;
    return mark.sync || (arrivals.current > 0 && mark.arrival === arrivals.current);
  };

  const markAnswer = (event: KeyEvent, pressed: KeyTable, arrival: number): void => {
    if (!isPlainKey(event, 'escape') && !isPlainKey(event, 'enter') && pressed.actionOf(EDITOR_CONTEXTS, event) !== 'prompt.queue' && prompts.overlayKind() !== 'kept') return;
    const mark = { arrival, sync: true };
    answerMark.current = mark;
    queueMicrotask(() => {
      mark.sync = false;
    });
  };

  const withKeyArrival = (arrival: number, work: () => void): void => {
    const previous = activeKeyArrival.current;
    activeKeyArrival.current = arrival;
    try {
      work();
    } finally {
      activeKeyArrival.current = previous;
    }
  };

  const deliverEsc = (event: KeyEvent, pressed: KeyTable, arrival: number): void => {
    withKeyArrival(arrival, () => {
      if (screenNow() === TERMINAL_SCREEN && screenNow() !== judgedScreen()) return;
      if (screenNow() !== judgedScreen() && (isLaunchScreen() || prompts.isProductPanel(phase.kind === 'trust'))) {
        prompts.undrawnKey(event, pressed);
        return;
      }
      actOnKey(event, pressed);
    });
  };

  const onImmediateKey = (event: KeyEvent, pressed: KeyTable, arrival: number): void => {
    withKeyArrival(arrival, () => {
      if (screenNow() !== judgedScreen()) {
        if (screenNow() === TERMINAL_SCREEN) return;
        if (isPlainKey(event, 'escape') && !isLaunchScreen() && !prompts.isProductPanel(phase.kind === 'trust')) {
          actOnKey(event, pressed);
          markAnswer(event, pressed, arrival);
          return;
        }
        if (returningToPrompt()) {
          applyReturningPromptKey(event, pressed);
          return;
        }
        prompts.undrawnKey(event, pressed);
        return;
      }
      actOnKey(event, pressed);
      markAnswer(event, pressed, arrival);
    });
  };

  const flushAfterKept = useEffectEvent((): void => {
    afterKeptScheduled.current = false;
    afterKeptTimer.current = undefined;
    if (unmounted.current) {
      afterKeptQueue.current = [];
      return;
    }
    const batch = afterKeptQueue.current.splice(0);
    for (const entry of batch) {
      if (entry.kind === 'paste') deliverPaste(entry.text);
      else onImmediateKey(entry.event, entry.pressed, entry.arrival);
    }
  });

  const shouldDeferAfterKept = (): boolean => afterKeptQueue.current.length > 0 || (answerMark.current?.sync === true && prompts.overlayKind() === 'kept');

  const deferAfterKept = (item: DeferredInput): void => {
    afterKeptQueue.current.push(item);
    if (afterKeptScheduled.current) return;
    afterKeptScheduled.current = true;
    queueMicrotask(() => {
      if (!afterKeptScheduled.current || unmounted.current) return;
      afterKeptTimer.current = timers.setTimeout(flushAfterKept, 0);
    });
  };

  const deliverFollowing = useEffectEvent((item: { readonly event: KeyEvent; readonly pressed: KeyTable; readonly arrival: number }): void => {
    if (isPlainKey(item.event, 'escape')) deliverEsc(item.event, item.pressed, item.arrival);
    else onImmediateKey(item.event, item.pressed, item.arrival);
  });

  const drainFollowingKeys = (): void => {
    if (drainingKeys.current) return;
    drainingKeys.current = true;
    const step = (): void => {
      if (unmounted.current) {
        drainingKeys.current = false;
        return;
      }
      const next = followingKeys.current.shift();
      if (next === undefined) {
        drainingKeys.current = false;
        return;
      }
      deliverFollowing(next);
      if (followingKeys.current.length > 0) void waitUntilRenderFlush().then(step);
      else drainingKeys.current = false;
    };
    void waitUntilRenderFlush().then(step);
  };

  const productPanelShown = (): boolean => screenNow() !== SETTINGS_SCREEN && prompts.isProductPanel(phase.kind === 'trust');

  const onKey = (event: KeyEvent, pressed: KeyTable): void => {
    const arrival = arrivals.current;
    if (pendingQueue.current !== undefined && pendingQueue.current.arrival !== arrival && !drainingKeys.current && followingKeys.current.length === 0) {
      pendingQueue.current = undefined;
    }
    if (drainingKeys.current || followsAnswer(event)) {
      followingKeys.current.push({ event, pressed, arrival });
      drainFollowingKeys();
      return;
    }
    if (settings.joinsKept({ kind: 'key', event, pressed })) return;
    if (shouldDeferAfterKept()) {
      deferAfterKept({ kind: 'key', event, pressed, arrival });
      return;
    }
    onImmediateKey(event, pressed, arrival);
  };

  const actOnKey = (event: KeyEvent, pressed: KeyTable): void => {
    bindings.poll(now());
    const action = pressed.actionOf(EDITOR_CONTEXTS, event);
    const route = keyRouteOf(routeFacts());
    const interrupts = route === 'prompt' && (action === 'prompt.interrupt' || pressed.actionOf(SELECT_CONTEXTS, event, 'plain') === 'select.interrupt');
    if (interrupts && armedExit.current?.action === 'prompt.interrupt') {
      exitOnSecondPress('prompt.interrupt');
      return;
    }
    if (armedExit.current === undefined || armedExit.current.action !== action) {
      disarmExit();
      setHint(undefined);
    }
    routeKey(route, event, pressed);
  };

  const deliverPaste = (text: string): void => {
    const activeScreen = screenNow();
    if (activeScreen === TERMINAL_SCREEN) {
      if (activeScreen !== drawnScreen.current) return;
      pane.send(encodePaste(text, focusedEmulator().modes()));
      pane.userInput();
      return;
    }
    if (activeScreen !== drawnScreen.current && !returningToPrompt()) {
      prompts.undrawnPaste(text);
      return;
    }
    if (activeScreen === SETTINGS_SCREEN) {
      settings.paste(text);
      return;
    }
    if (prompts.paste(text)) return;
    if (activeScreen !== 'prompt' && activeScreen !== 'starting') return;
    disarmExit();
    setHint(undefined);
    const paths = imageInput ? pastedImagePaths(text) : undefined;
    if (paths !== undefined) {
      attach(paths).catch(reportError);
      return;
    }
    replaceEditor(insertPaste(editorRef.current, text));
  };

  const onPaste = (text: string): void => {
    if (settings.joinsKept({ kind: 'paste', text })) return;
    if (shouldDeferAfterKept()) {
      deferAfterKept({ kind: 'paste', text });
      return;
    }
    deliverPaste(text);
  };

  const settingsDrawn = (): boolean => screenNow() === SETTINGS_SCREEN && screenNow() === drawnScreen.current;

  const settingsPointerTakes = (): boolean => settingsDrawn() && terminal.state().screen === 'fullscreen';

  const handOverKept = (input: KeptInput): void => {
    if (input.kind === 'click') {
      if (settingsDrawn()) settings.pointed(input.target);
      return;
    }
    if (productPanelShown()) {
      if (input.kind === 'key') prompts.undrawnKey(input.event, input.pressed);
      else prompts.undrawnPaste(input.text);
      return;
    }
    arrive();
    if (input.kind === 'key') onKey(input.event, input.pressed);
    else onPaste(input.text);
  };

  const paintIsDue = (): boolean => {
    const now = terminal.state();
    return paintDue(settings.shown(), now.screen, now.size, altScreenHeld.current, settings.paintedSize());
  };

  const paintSettings = (): void => {
    if (!paintIsDue()) return;
    const now = terminal.state();
    const shown = settings.shown();
    const wantsAltScreen = now.screen === 'scrollback' && shown;
    if (wantsAltScreen && !altScreenHeld.current) terminal.enable('alt-screen');
    if (!wantsAltScreen && altScreenHeld.current && now.screen === 'scrollback') terminal.disable('alt-screen');
    if (terminal.state().enabled.includes('alt-screen')) stdout.write(EMPTY_SCREEN);
    altScreenHeld.current = wantsAltScreen;
    setAltScreenShown(wantsAltScreen);
    if (shown) settings.paintedAt(now.size);
  };

  const reprintIsDue = (): boolean => {
    const now = terminal.state();
    return reprintWait.current === 'over' && !now.tooSmall && !settings.shown() && !altScreenHeld.current && reprintWantedIn(now);
  };

  const reprint = (): void => {
    if (!reprintIsDue()) return;
    reprintWait.current = 'none';
    retireWaits(store);
    stdout.write(CLEAR_SCREEN_AND_HISTORY);
    renewHistory();
  };

  const settleScreen = (): void => {
    paintSettings();
    reprint();
  };

  const settleScreenIfDue = useEffectEvent((): void => {
    if (paintIsDue() || reprintIsDue()) suspendTerminal(settleScreen).catch(reportError);
  });

  const arrive = useEffectEvent((): void => {
    arrivals.current += 1;
    arrivedScreen.current = drawnScreen.current;
    arrivedGhost.current = drawnGhost.current;
  });

  const onTyped = useEffectEvent((event: TerminalEvent): boolean => {
    move?.probe();
    if (event.type === 'paste') onPaste(event.text);
    else if (event.type === 'key') onKey(event, keys);
    return event.type === 'paste' || event.type === 'key';
  });

  const stopEarly = useEffectEvent((): void => {
    const extra = props.earlyInput?.stop() ?? [];
    if (extra.length === 0) return;
    replaceEditor(applyEarlyInput(editorRef.current, extra));
  });
  const onPaneKeys = useEffectEvent((event: TerminalEvent): boolean => {
    if (!pane.focused() || (event.type !== 'key' && event.type !== 'paste')) return false;
    return onTyped(event);
  });
  useEffect(() => terminal.input.claim('terminal-keys', (event) => onPaneKeys(event)), [terminal]);
  useEffect(() => {
    const stopTyping = terminal.input.claim('typing', (event) => onTyped(event));
    stopEarly();
    return stopTyping;
  }, [terminal]);

  const servedMember = (model ?? entriesRef.current.find((known) => known.id === sessionModel))?.chain.find((member) => member.model === servedTarget);
  const servedPlan = servedMember?.billing === 'plan' ? servedMember.plan : undefined;
  const servedProfile = servedPlan === undefined ? undefined : profiles.find((profile) => profile.id === servedPlan.profile);
  const planLabel = phase.kind !== 'ready' || servedProfile === undefined ? undefined : planBadgeOf(servedProfile.messages.planInUseLabel);
  const planAnnouncement = phase.kind !== 'ready' || servedProfile === undefined ? undefined : [sessionModel === undefined ? '' : (displays.get(sessionModel) ?? sessionModel), servedProfile.messages.planInUseLabel, ...usageLines(servedProfile)].join(' · ');
  const fullscreen = terminalState.screen === 'fullscreen';
  const panelFacts = { trustPath: phase.kind === 'trust' ? phase.path : undefined, ready: phase.kind === 'ready' };
  const settingsShown = settings.shown();
  const swappingScreens = paintDue(settingsShown, terminalState.screen, terminalState.size, altScreenShown, settings.paintedSize());
  useEffect(
    () => () => {
      if (altScreenHeld.current) terminal.disable('alt-screen');
    },
    [terminal],
  );
  const shownPanel = settingsShown && prompts.overlayKind() === undefined ? undefined : prompts.panel(panelFacts);
  const panel = shownPanel?.view;
  const conversationArea = !beforeConversation;
  const inputShown = conversationArea && panel === undefined;
  const footerModel = (): FooterModel | undefined => {
    if (sessionModel === undefined) return undefined;
    const name = shownModel(sessionModel);
    if (agentView !== undefined) {
      const level = agentEffort ?? agentCurrentOf(agentView, 'effort');
      return level === undefined ? { name } : { name, effort: `effort: ${level}` };
    }
    const shown = shownEffort(entriesRef.current, sessionModel, sessionEffort);
    return shown?.kind === 'sent' ? { name, effort: effortLine(shown, 'short') } : { name };
  };
  const completionOpen = slashMenu.open || atMenu.open;
  const menuShown = inputShown && completionOpen;
  const shownAttachments = heldAttachments(attachments, editor.pastes);
  const waitingLines = inputShown ? waitingRows(waitingMessages, cardInnerWidth(columns)) : [];
  const keptDraft = !inputShown && panel !== undefined ? keptDraftLine(editor.text) : undefined;
  const chipsShown = inputShown && !a11y.screenReader;
  const segmentsShown = phase.kind === 'ready' && overlay === undefined && !a11y.screenReader;
  const activeModeHint = !inputShown || inspector.shown || phase.kind !== 'ready' ? undefined : shellDraft ? shellHintForms(keys) : !busy ? undefined : slashMenu.open || atMenu.open ? completionHintForms(keys) : busyHintForms(keys, waitingMessages.length > 0);
  const waiting = waitingOf(waitFactsOf(waitState, transcript, overlay !== undefined));
  const listBase = { subagents: transcript.subagents, shown: shownAgent?.runId, keys, screenReader: a11y.screenReader, columns };
  const awaitingApproval = transcript.subagents.some((subagent) => subagent.runId === shownAgent?.runId && subagent.awaitingApproval);
  const headerText =
    shownAgent === undefined
      ? undefined
      : agentHeader(
          {
            agent: shownAgent.agent,
            state: shownAgent.loading !== undefined ? loadingText(shownAgent.loading.applied, shownAgent.loading.backlog) : shownAgent.end !== undefined ? endStateOf(shownAgent.end) : awaitingApproval ? 'waiting for approval' : 'running',
            model: shownModel(viewed.state().answeringTarget ?? shownAgent.model),
            effort: shownEffort(entriesRef.current, shownAgent.model, shownAgent.effort, viewed.state().answeringTarget),
          },
          columns,
        );
  const sidebarShown = sidebarShownIn(host, terminalState, sidebarOn && !a11y.screenReader);
  sidebarShownRef.current = sidebarShown;
  const onlyEntry = visible.count() === 1 ? visible.at(0).entry : undefined;
  const transcriptWidth = fullscreen ? Math.max(1, columns - SCROLLBAR_COLUMNS) : columns;
  const toolViewWillShow = toolViewShown(toolViewOpening, viewedLive, transcriptWidth, panel !== undefined || switching);
  dropUpAllowedRef.current = fullscreen && inputShown && !a11y.screenReader && !slashMenu.open && !atMenu.open && !settingsShown && !inspector.shown && !toolViewWillShow;
  const emptyConversation = visible.count() === 0 || onlyEntry?.kind === 'banner';
  const emptyAdoption = waitState.adopting && props.adoption !== undefined && Object.keys(props.adoption.record.lastSeq).length === 0 && props.adoption.record.notes.length === 0;
  const readingNonEmpty = loading !== undefined || (readingRef.current && !emptyAdoption);
  const emptyHome = fullscreen && !a11y.screenReader && (phase.kind === 'ready' || (phase.kind === 'starting' && props.reopen === undefined && (props.adoption === undefined || emptyAdoption))) && shownAgent === undefined && !readingNonEmpty && onlyEntry?.kind === 'banner';
  const homeShown = emptyHome && panel === undefined && !inspector.shown && !toolViewWillShow;
  const homeFolder = path.basename(backend.cwd);
  const homeNotices = onlyEntry?.kind === 'banner' ? onlyEntry.banner.notices : [];
  const homeNoticeRowsCount = homeNoticeLines(homeNotices, columns).length;
  homeShownRef.current = homeShown;
  homeFolderRef.current = homeFolder;
  homeNoticesCountRef.current = homeNoticeRowsCount;
  const sessionTitle = (() => {
    for (let index = 0; index < visible.count(); index += 1) {
      const { entry } = visible.at(index);
      if (entry.kind === 'user') {
        const first = entry.text.split('\n')[0]?.trim() ?? '';
        if (first !== '') return first;
      }
    }
    const currentId = openedSession.current?.id;
    return currentId === undefined ? undefined : sidebarSessions.find((session) => session.id === currentId)?.firstPrompt;
  })();
  const chatHeaderShown = fullscreen && !a11y.screenReader && phase.kind === 'ready' && shownAgent === undefined && (!emptyConversation || readingNonEmpty) && !inspector.shown && !toolViewWillShow && headerText === undefined;
  const cardForm: CardForm = a11y.screenReader ? 'bare' : filled ? 'filled' : 'outlined';
  const cardMark = shellDraft ? SHELL_MARK : PLAIN_MARK;
  const cardPrefixWidth = prefixWidthOf(cardMark);
  const footerWidth = columns;
  const ghost = ghostNow(baseRouteFacts());
  const rowRequests: RowRequests = {
    header: headerText === undefined && !chatHeaderShown ? 0 : 1,
    waiting: waiting === undefined || a11y.screenReader ? 0 : 1,
    inputRows: inputRowsOf(editor, columns, cardPrefixWidth),
    invitation: 0,
    menu: !menuShown ? 0 : atMenu.open ? atMenu.rows : slashMenu.rows,
    subagents: sidebarShown ? 0 : agentListRequest({ ...listBase, focus: listFocus === undefined ? undefined : 0 }),
    footerSecond: 0,
    suggestionHint: 0,
    lines: inputShown ? shownAttachments.length + waitingLines.length : keptDraft === undefined ? 0 : 1,
    panel: shownPanel?.rows,
    chips: chipsShown ? LAYOUT_CHIPS_ROWS : 0,
    spacer: 1,
  };
  const allocation = allocate(layoutRows, rowRequests);
  const slotFrame = { width: transcriptWidth, rows: panelRowsCap(layoutRows - 1), border: false };
  const slotToolView = fullscreen || panel !== undefined ? undefined : toolViewWindow(toolViewOpening, viewedLive, slotFrame, switching);
  const slotRows = panel !== undefined ? undefined : inspector.shown ? panelRowsCap(layoutRows - 1) : slotToolView?.rows;
  const regionAllocation: RowAllocation = fullscreen ? allocation : scrollbackRows(layoutRows, rowRequests, slotRows);
  const settingsPanelRows = shownPanel === undefined ? 0 : Math.min(shownPanel.rows, panelRowsCap(layoutRows));
  const settingsAllocation: RowAllocation = { header: 0, viewport: layoutRows - settingsPanelRows, waiting: 0, invitation: 0, top: 0, menu: 0, lines: 0, chips: 0, input: settingsPanelRows, spacer: 0, info: 0, bottom: 0, footer: 0, subagents: 0, suggestionHint: 0 };
  const listFacts = { ...listBase, rows: regionAllocation.subagents };
  const listTargets = agentListDrawn(transcript.subagents, shownAgent?.runId) ? viewTargetsOf(transcript.subagents) : [];
  const listRowsKey = listTargets.map((target) => (target.kind === 'main' ? 'main' : target.runId)).join(' ');
  if (listSeen.current.rows !== listRowsKey) listSeen.current = { rows: listRowsKey, drawn: false };
  const shownFocus = listFocus === undefined || listTargets.length === 0 ? undefined : chosenIndexOf(listTargets, listFocus);
  const listLines = agentListLines({ ...listFacts, focus: shownFocus, now: 0 });
  const agentFeed = useMemo(() => createHistoryFeed(), [shownAgent, historyGeneration]);
  const shownFeed = shownAgent === undefined ? feed : agentFeed;
  shownFeedRef.current = shownFeed;
  const transcriptAllocation = panel === undefined ? allocation : allocate(layoutRows, { ...rowRequests, panel: 0 });
  const followedStart = fullscreen && panel !== undefined && !inspector.shown && !toolViewWillShow && (phase.kind === 'starting' || beforeConversation) && onlyEntry?.kind === 'banner' ? onlyEntry.banner : undefined;
  const listFollows = followedStart !== undefined;
  const figureFits = followedStart === undefined ? true : bannerRows({ ...followedStart, figure: true }, transcriptWidth).length <= allocation.viewport;
  const homeFigureShown = homeShown && homeLayout(columns, allocation.viewport, homeFolder, homeNoticeRowsCount).showFigure;
  useEffect(() => {
    syncBanner();
  }, [sessionModel, sessionEffort, entriesVersion, notices, unconnected, beforeConversation, modelsUnread, displays, modelReading]);
  useEffect(() => {
    if (dropUp !== undefined && (!fullscreen || !inputShown || a11y.screenReader || slashMenu.open || atMenu.open || settingsShown || inspector.shown || toolViewWillShow)) {
      setDropUp(undefined);
    }
  }, [dropUp, fullscreen, inputShown, a11y.screenReader, slashMenu.open, atMenu.open, settingsShown, inspector.shown, toolViewWillShow]);
  const tailPose = useTailWag(!a11y.reducedMotion && !a11y.screenReader && props.reopen === undefined && props.adoption === undefined && loading === undefined && ((figureFits && onlyEntry?.kind === 'banner' && figureDrawn(onlyEntry.banner, transcriptWidth)) || homeFigureShown), timers);
  const codeCopyButton =
    fullscreen &&
    tuiSettings.initial.mouse &&
    !a11y.screenReader &&
    (terminalState.negotiation === 'unknown' || terminalState.enabled.includes('mouse'));
  const view = useTranscriptView({
    store: viewed,
    terminal: columnTerminal,
    fullscreen: fullscreen && !switching,
    width: transcriptWidth,
    allocation,
    paneRows,
    viewport: transcriptAllocation.viewport,
    copyOnSelect,
    now,
    copy: (text) => backend.copyToClipboard(text),
    openLink: ({ kind, url }) => {
      const onFailure = (message: string): void => reportError(new Error(message));
      if (kind === 'file') backend.openFile(url, untilNextKey(terminal.input), onFailure);
      else backend.openUrl(url, untilNextKey(terminal.input), onFailure);
    },
    reportError,
    keyFacts: () => ({ panelOpen: panel !== undefined || toolView.shown || inspector.shown, menuOpen: slashMenu.isOpen(editorRef.current) || atMenu.isOpen(editorRef.current) || dropUpRef.current !== undefined, inputEmpty: editorRef.current.text === '' }),
    keys,
    a11y,
    bannerFigure: figureFits,
    filled,
    hideBannerChrome: fullscreen && !a11y.screenReader && (phase.kind === 'ready' || phase.kind === 'unconnected' || (phase.kind === 'starting' && panel === undefined)),
    codeCopyButton,
    timers,
    partlyHanded: () => shownFeed.partlyHanded(),
    reprintGeneration: historyGeneration,
    onSelect: () => {
      if (hasSelection(editorRef.current)) replaceEditor(clearSelection(editorRef.current));
    },
  });
  const followRows = listFollows ? drawnTranscriptRows(allocation.viewport, view.window.rows.length) : undefined;
  const paneTop = settingsShown ? settingsAllocation.viewport : allocation.header + (panel === undefined ? allocation.viewport : (followRows ?? allocation.viewport));
  const panePointer = useTerminalPointer({
    terminal: columnTerminal,
    pane,
    paneTop,
    columns: hostWidth('conversation', terminalState, sidebarOn && !a11y.screenReader),
    fullscreen,
    copyOnSelect,
    dropUpOpen: () => dropUpRef.current !== undefined,
    now,
    copy: (text) => backend.copyToClipboard(text),
    openLink: (url) => backend.openUrl(url, untilNextKey(terminal.input), (message) => reportError(new Error(message))),
    showToast: (text) => view.showToast(text),
    reportError,
    onSelect: () => {
      if (hasSelection(editorRef.current)) replaceEditor(clearSelection(editorRef.current));
    },
  });
  shownSourceRef.current = view.source;
  const reprintWanted = reprintDue(terminalState.screen, terminalState.size, printedAt.current, () => shownFeed.outdated(view.source));
  const reprintBlank = reprintWanted && !settingsShown;
  const handsOut = (): boolean => !settings.shown() && !altScreenHeld.current && !reprintWanted;
  const handedFeed: HistoryFeed = {
    ...shownFeed,
    pending: (source, settled) => handsOut() && shownFeed.pending(source, settled),
    plan: (source, settled) => (handsOut() ? shownFeed.plan(source, settled) : []),
    next: (source, settled, within) => (handsOut() ? shownFeed.next(source, settled, within) : []),
  };
  useEffect(
    () =>
      terminal.subscribe(() => {
        if (sizeChanged(terminal.state().size, printedAt.current)) printedAt.current = undefined;
      }),
    [terminal],
  );
  useEffect(() => {
    if (!reprintWanted || reprintWait.current !== 'none') return undefined;
    reprintWait.current = 'waiting';
    const wait = timers.setTimeout(() => {
      reprintWait.current = 'over';
      reprintWaitEnded();
    }, SCROLLBACK_REPRINT_WAIT_MS);
    return () => {
      if (reprintWait.current === 'waiting') timers.clearTimeout(wait);
      reprintWait.current = 'none';
    };
  }, [reprintWanted, historyGeneration, timers]);
  const pointerAllocation = settingsShown ? settingsAllocation : followRows === undefined ? allocation : { ...allocation, viewport: followRows };
  const toolView = useToolView({
    opening: toolViewOpening,
    store: viewedLive,
    terminal: columnTerminal,
    now,
    timers,
    keys,
    a11y,
    frame: fullscreen ? { width: transcriptWidth, rows: allocation.viewport, border: false } : slotFrame,
    yielded: panel !== undefined || switching,
    window: fullscreen && !switching ? view.window : undefined,
    allocation,
    paneRows,
    readStoredResult: (stored, offset) => backend.toolResult(stored.runId, stored.callId, offset),
    reportError,
  });
  renderedGhost.current = ghost === undefined ? undefined : suggestionRef.current?.generation;
  const shownHint = hint ?? view.toast;
  const footerOverlay = overlay?.kind === 'kept' ? overlay.shown : overlay;
  const panelModel = footerOverlay?.kind === 'pick' && footerOverlay.request.showModelInFooter === true && !a11y.screenReader ? footerModel() : undefined;
  const updateSource = props.updateStatus ?? EMPTY_UPDATE_STATUS_SOURCE;
  const currentUpdateStatus = useSyncExternalStore(updateSource.subscribe, updateSource.current);
  const [updateTick, setUpdateTick] = useState(0);
  const updateAnimating = (currentUpdateStatus?.kind === 'downloading' || currentUpdateStatus?.kind === 'installing') && !a11y.reducedMotion;
  useEffect(() => {
    if (!updateAnimating) return undefined;
    return every(timers, SPINNER_MS, () => setUpdateTick((tick) => tick + 1));
  }, [updateAnimating, timers]);
  const updateForms = currentUpdateStatus === undefined || a11y.screenReader ? undefined : updateStatusForms(currentUpdateStatus, { tick: updateTick, reducedMotion: a11y.reducedMotion });
  const suggestionForms = ghost === undefined ? undefined : suggestionHintForms(keys);
  const footerFacts = segmentsShown
    ? {
        mode: agentView === undefined ? mode : agentPillText(agentView),
        tokens: sessionTokens(transcript),
        contextPercent: agentView === undefined ? contextPercentOf(transcript.contextTokens, capabilities?.contextWindow) : agentContextPercent(agentView),
        plan: planLabel,
        answer: shownHint,
        statusHint: activeModeHint ?? (updateForms !== undefined && updateForms.length > 0 ? undefined : suggestionForms),
        newline: editor.text === '' ? undefined : newlineHintText(newlineKeyHint(keys, terminalState.negotiation)),
        ...(updateForms === undefined ? {} : { update: updateForms }),
        ...modelFactOf(footerModel()),
      }
    : undefined;
  const sidebarFacts: SidebarFacts = {
    width: place.sidebarWidth,
    rows,
    folder: homeFolder,
    currentSessionId: openedSession.current?.id,
    currentCreatedAt: openedSession.current?.createdAt,
    currentTitle: sessionTitle,
    currentLive: busy,
    currentAwaiting: waitingNotice() !== undefined || transcript.subagents.some((subagent) => subagent.awaitingApproval),
    currentHasRuns: openedSession.current?.hasRun === true || transcript.phase !== undefined || busy,
    sessions: sidebarSessions,
    sessionActivity: backgroundActivity,
    subagents: transcript.subagents,
    shownAgentId: shownAgent?.runId,
    version: props.startup?.version,
    filled,
    scroll: sidebarScroll,
  };
  sidebarFactsRef.current = sidebarFacts;
  const sidebarLines = sidebarShown ? sidebarRowsOf(sidebarFacts) : [];
  sidebarLinesRef.current = sidebarLines;
  const sidebarFocusedRow = (() => {
    const focused = resolvedSidebarFocus(sidebarTargetsOf(sidebarFacts), sidebarFocus);
    if (focused === undefined) return undefined;
    const row = sidebarLines.findIndex((line) => line.target !== undefined && sameSidebarTarget(line.target, focused.target));
    return row === -1 ? undefined : row;
  })();
  useEffect(() => {
    const stored = sidebarFocusRef.current;
    if (stored === undefined) return;
    const found = resolvedSidebarFocus(sidebarTargetsOf(sidebarFactsRef.current), stored);
    if (found === undefined) return;
    if (sameSidebarTarget(found.target, stored.target) && found.section === stored.section && found.index === stored.index) return;
    sidebarFocusRef.current = found;
    setSidebarFocus(found);
  });
  const dropUpShown = fullscreen && inputShown && regionAllocation.info > 0 && !a11y.screenReader && !slashMenu.open && !atMenu.open ? dropUp : undefined;
  const infoAnchorLayout = dropUpShown === undefined ? undefined : infoLayout({ mode: agentView === undefined ? mode : agentPillText(agentView), tokens: 0, contextPercent: undefined, answer: undefined, newline: undefined, ...modelFactOf(footerModel()) }, columns, filled);
  const dropUpAnchor =
    dropUpShown === undefined || infoAnchorLayout === undefined
      ? undefined
      : dropUpShown.kind === 'mode'
        ? infoAnchorLayout.mode?.from
        : dropUpShown.kind === 'effort'
          ? (infoAnchorLayout.effort?.to ?? infoAnchorLayout.model?.to)
          : infoAnchorLayout.model?.to;
  const dropUpModelAnchor = dropUpShown?.kind === 'model' ? infoAnchorLayout?.model : undefined;
  const dropUpAlign = dropUpShown?.kind === 'mode' ? 'left' : 'right';
  const dropUpAnchorRow = infoRowOf(regionAllocation, paneRows);
  const dropUpMaxRows = Math.max(0, Math.min(Math.max(menuRowsCap(layoutRows), 7), dropUpAnchorRow - 1 - regionAllocation.header));
  const simpleDropUpPlacement: DropUpPlacement | undefined =
    dropUpShown !== undefined && dropUpShown.kind !== 'model' && dropUpAnchor !== undefined
      ? dropUpPlacement(dropUpShown.items, columns, dropUpAnchor, dropUpAnchorRow, dropUpMaxRows, dropUpAlign)
      : undefined;
  const cascadingDropUpRenderedPlacement: CascadingDropUpPlacement | undefined =
    dropUpShown !== undefined && dropUpShown.kind === 'model' && dropUpModelAnchor !== undefined
      ? cascadingDropUpPlacement(dropUpShown.providers, dropUpShown.providerIndex, dropUpShown.providerTop, dropUpShown.activePane, dropUpShown.modelsOpen, columns, screenColumns, place.offset, dropUpModelAnchor, dropUpAnchorRow, dropUpMaxRows)
      : undefined;
  const dropUpTooltipPlacementShown =
    dropUpShown !== undefined && dropUpShown.kind === 'model' && cascadingDropUpRenderedPlacement !== undefined
      ? cascadingDropUpTooltipPlacement(
          dropUpShown.providers,
          dropUpShown.providerIndex,
          dropUpShown.providerTop,
          dropUpShown.modelIndex,
          dropUpShown.modelTop,
          dropUpShown.activePane,
          cascadingDropUpRenderedPlacement,
          dropUpTooltip,
          place.offset,
          screenColumns,
        )
      : undefined;
  usePromptPointer({
    terminal: columnTerminal,
    active: fullscreen && !switching,
    allocation: pointerAllocation,
    paneRows,
    panelOpen: panel !== undefined,
    menuOpen: inputShown && completionOpen && !settingsShown,
    panelPress: (row, col) => {
      if (screenNow() === drawnScreen.current) prompts.press(panelFacts, row, col);
    },
    panelWheel: (wheelRows) => prompts.wheel(panelFacts, wheelRows),
    menuPress: (row) => {
      if (atMenu.open) {
        const atAct = atMenu.press(editorRef.current, row);
        if (atAct !== undefined) applyAtAct(atAct);
        return;
      }
      const act = slashMenu.press(row, allocation.menu);
      if (act?.kind === 'complete') placeMenuText(act.text);
    },
    menuWheel: (wheelRows) => slashMenu.wheel(wheelRows),
  });
  const infoAt = (event: MouseEvent): InfoControl | undefined => {
    if (!segmentsShown || cardForm === 'bare') return undefined;
    const hit = regionAt(allocation, event.row, paneRows);
    return hit?.region === 'info' ? infoControlAt(footerFacts, columns, filled, event.col) : undefined;
  };
  const homeCardHitAt = (event: MouseEvent): number | undefined => {
    if (!homeShown) return undefined;
    const hit = regionAt(allocation, event.row, paneRows);
    return hit?.region === 'viewport' ? homeCardAt(columns, allocation.viewport, homeFolderRef.current, homeNoticesCountRef.current, hit.row + 1, event.col) : undefined;
  };
  const handleDropUpHover = (screenRow: number, localCol: number): boolean => {
    const activeDropUp = dropUpRef.current;
    if (activeDropUp === undefined || dropUpShown === undefined) return false;
    if (activeDropUp.kind === 'model' && cascadingDropUpRenderedPlacement !== undefined) {
      const dropHit = cascadingDropUpHitAt(
        activeDropUp.providers,
        activeDropUp.providerIndex,
        activeDropUp.providerTop,
        activeDropUp.modelTop,
        cascadingDropUpRenderedPlacement,
        screenRow,
        localCol,
      );
      if (dropHit === 'outside') {
        if (dropUpTooltipRef.current?.source === 'hover') setDropUpTooltip(undefined);
        return false;
      }
      if (dropHit.pane === 'providers') {
        if (typeof dropHit.hit === 'object' && dropHit.hit.kind === 'item') {
          setDropUpTooltip({ source: 'hover', pane: 'providers', index: dropHit.hit.index });
          const provider = activeDropUp.providers[dropHit.hit.index];
          if (
            provider !== undefined &&
            provider.disabled !== true &&
            (dropHit.hit.index !== activeDropUp.providerIndex || activeDropUp.activePane !== 'providers' || !activeDropUp.modelsOpen)
          ) {
            selectModelDropUpProvider(activeDropUp, dropHit.hit.index, 'providers', true);
          }
        } else {
          setDropUpTooltip(undefined);
        }
      } else if (typeof dropHit.hit === 'object' && dropHit.hit.kind === 'item') {
        setDropUpTooltip({ source: 'hover', pane: 'models', index: dropHit.hit.index });
        const item = activeDropUp.providers[activeDropUp.providerIndex]?.models[dropHit.hit.index];
        if (item !== undefined && item.disabled !== true && (dropHit.hit.index !== activeDropUp.modelIndex || activeDropUp.activePane !== 'models')) {
          setDropUp({ ...activeDropUp, modelsOpen: true, activePane: 'models', modelIndex: dropHit.hit.index });
        }
      } else if (dropHit.hit === 'back') {
        setDropUpTooltip({ source: 'hover', pane: 'models', back: true });
      } else {
        setDropUpTooltip(undefined);
      }
      return true;
    }
    if (activeDropUp.kind !== 'model' && simpleDropUpPlacement !== undefined) {
      const dropHit = dropUpHitAt(activeDropUp.items, activeDropUp.top, simpleDropUpPlacement, screenRow, localCol);
      if (dropHit === 'outside') return false;
      if (dropHit !== 'frame' && dropHit !== 'more-up' && dropHit !== 'more-down' && dropHit.index !== activeDropUp.index && activeDropUp.items[dropHit.index]?.disabled !== true) {
        setDropUp({ ...activeDropUp, index: dropHit.index });
      }
      return true;
    }
    return false;
  };
  const handleDropUpWheel = (screenRow: number, localCol: number, button: 'wheel-up' | 'wheel-down'): boolean => {
    const activeDropUp = dropUpRef.current;
    if (activeDropUp === undefined || dropUpShown === undefined) return false;
    const delta = button === 'wheel-up' ? -WHEEL_ROWS : WHEEL_ROWS;
    if (activeDropUp.kind === 'model' && cascadingDropUpRenderedPlacement !== undefined) {
      const dropHit = cascadingDropUpHitAt(
        activeDropUp.providers,
        activeDropUp.providerIndex,
        activeDropUp.providerTop,
        activeDropUp.modelTop,
        cascadingDropUpRenderedPlacement,
        screenRow,
        localCol,
      );
      if (dropHit === 'outside') return false;
      if (dropUpTooltipRef.current?.source === 'hover') setDropUpTooltip(undefined);
      if (dropHit.pane === 'providers') {
        const visibleRows = cascadingDropUpRenderedPlacement.mode === 'two-pane' ? cascadingDropUpRenderedPlacement.providers.visibleRows : cascadingDropUpRenderedPlacement.pane.visibleRows;
        const nextTop = scrolledDropUpTop(activeDropUp.providerTop, activeDropUp.providers.length, visibleRows, delta);
        if (nextTop !== activeDropUp.providerTop) setDropUp({ ...activeDropUp, providerTop: nextTop });
      } else {
        const selected = activeDropUp.providers[activeDropUp.providerIndex];
        const modelCount = cascadingDropUpRenderedPlacement.mode === 'single-pane' ? singlePaneModelItems(selected).length : (selected?.models.length ?? 0);
        const visibleRows = cascadingDropUpRenderedPlacement.mode === 'two-pane' ? (cascadingDropUpRenderedPlacement.models?.visibleRows ?? 0) : cascadingDropUpRenderedPlacement.pane.visibleRows;
        const nextTop = scrolledDropUpTop(activeDropUp.modelTop, modelCount, visibleRows, delta);
        if (nextTop !== activeDropUp.modelTop) setDropUp({ ...activeDropUp, modelTop: nextTop });
      }
      return true;
    }
    if (activeDropUp.kind !== 'model' && simpleDropUpPlacement !== undefined) {
      if (dropUpHitAt(activeDropUp.items, activeDropUp.top, simpleDropUpPlacement, screenRow, localCol) !== 'outside') {
        const nextTop = scrolledDropUpTop(activeDropUp.top, activeDropUp.items.length, simpleDropUpPlacement.visibleRows, delta);
        if (nextTop !== activeDropUp.top) setDropUp({ ...activeDropUp, top: nextTop });
        return true;
      }
      return false;
    }
    return false;
  };
  const handleDropUpPress = (screenRow: number, localCol: number): boolean => {
    const activeDropUp = dropUpRef.current;
    if (activeDropUp === undefined || dropUpShown === undefined) return false;
    if (activeDropUp.kind === 'model' && cascadingDropUpRenderedPlacement !== undefined) {
      const dropHit = cascadingDropUpHitAt(
        activeDropUp.providers,
        activeDropUp.providerIndex,
        activeDropUp.providerTop,
        activeDropUp.modelTop,
        cascadingDropUpRenderedPlacement,
        screenRow,
        localCol,
      );
      if (dropHit === 'outside') return false;
      if (dropHit.pane === 'providers') {
        if (dropHit.hit === 'more-up' || dropHit.hit === 'more-down') {
          setDropUpTooltip(undefined);
          const visibleRows = cascadingDropUpRenderedPlacement.mode === 'two-pane' ? cascadingDropUpRenderedPlacement.providers.visibleRows : cascadingDropUpRenderedPlacement.pane.visibleRows;
          const nextTop = scrolledDropUpTop(activeDropUp.providerTop, activeDropUp.providers.length, visibleRows, dropHit.hit === 'more-up' ? -1 : 1);
          if (nextTop !== activeDropUp.providerTop) setDropUp({ ...activeDropUp, providerTop: nextTop });
        } else if (dropHit.hit !== 'frame') {
          const provider = activeDropUp.providers[dropHit.hit.index];
          if (provider !== undefined && provider.disabled !== true) {
            setDropUpTooltip(undefined);
            selectModelDropUpProvider(activeDropUp, dropHit.hit.index, 'models', true);
          }
        }
      } else if (dropHit.hit === 'back') {
        setDropUpTooltip(undefined);
        setDropUp({ ...activeDropUp, activePane: 'providers', modelsOpen: false });
      } else if (dropHit.hit === 'more-up' || dropHit.hit === 'more-down') {
        setDropUpTooltip(undefined);
        const selected = activeDropUp.providers[activeDropUp.providerIndex];
        const modelCount = cascadingDropUpRenderedPlacement.mode === 'single-pane' ? singlePaneModelItems(selected).length : (selected?.models.length ?? 0);
        const visibleRows = cascadingDropUpRenderedPlacement.mode === 'two-pane' ? (cascadingDropUpRenderedPlacement.models?.visibleRows ?? 0) : cascadingDropUpRenderedPlacement.pane.visibleRows;
        const nextTop = scrolledDropUpTop(activeDropUp.modelTop, modelCount, visibleRows, dropHit.hit === 'more-up' ? -1 : 1);
        if (nextTop !== activeDropUp.modelTop) setDropUp({ ...activeDropUp, modelTop: nextTop });
      } else if (dropHit.hit !== 'frame') {
        const item = activeDropUp.providers[activeDropUp.providerIndex]?.models[dropHit.hit.index];
        if (item !== undefined && item.disabled !== true && item.action !== undefined) chooseModelDropUpAction(item.action);
      }
      return true;
    }
    if (activeDropUp.kind !== 'model' && simpleDropUpPlacement !== undefined) {
      const dropHit = dropUpHitAt(activeDropUp.items, activeDropUp.top, simpleDropUpPlacement, screenRow, localCol);
      if (dropHit === 'outside') return false;
      if (dropHit === 'more-up' || dropHit === 'more-down') {
        const nextTop = scrolledDropUpTop(activeDropUp.top, activeDropUp.items.length, simpleDropUpPlacement.visibleRows, dropHit === 'more-up' ? -1 : 1);
        if (nextTop !== activeDropUp.top) setDropUp({ ...activeDropUp, top: nextTop });
      } else if (dropHit !== 'frame') {
        const item = activeDropUp.items[dropHit.index];
        if (item !== undefined && item.disabled !== true) chooseDropUpItem(activeDropUp.kind, item);
      }
      return true;
    }
    return false;
  };
  const onInputPress = useEffectEvent((event: TerminalEvent): boolean => {
    if (!fullscreen || switching || panel !== undefined || inspector.shown) {
      inputDrag.current = undefined;
      return false;
    }
    if (event.type !== 'mouse' || event.button !== 'left') return false;
    const pressedHome = homePress.current;
    if (event.kind === 'release' && pressedHome !== undefined) {
      homePress.current = undefined;
      if (homeCardHitAt(event) === pressedHome.card) {
        focusHomeCard(undefined);
        const item = HOME_SUGGESTIONS[pressedHome.card];
        if (item !== undefined) replaceEditor(placeText(editorRef.current, item.label));
      }
      return true;
    }
    const pressedInfo = infoPress.current;
    if (event.kind === 'release' && pressedInfo !== undefined) {
      infoPress.current = undefined;
      if (event.row === pressedInfo.row && event.col === pressedInfo.col && infoAt(event) === pressedInfo.control) {
        if (pressedInfo.control === 'send') onKey(SEND_MARK_KEY, chordPressOf(keys, 'prompt.submit'));
        else if (pressedInfo.control === 'mode') {
          if (sessionModel !== undefined) openModeDropUp();
        } else if (pressedInfo.control === 'model' && phase.kind === 'ready') {
          openModelDropUp();
        } else if (pressedInfo.control === 'effort' && phase.kind === 'ready') {
          openEffortDropUp();
        } else if (pressedInfo.control === 'attach' && phase.kind === 'ready' && !shellDraft) {
          const current = editorRef.current;
          const insert = current.cursor === 0 || /\s/.test(current.text.slice(Math.max(0, current.cursor - 1), current.cursor)) ? '@' : ' @';
          replaceEditor(typedIntoDraft(current, insert));
        }
      }
      return true;
    }
    const dragging = inputDrag.current;
    if (dragging !== undefined && event.kind === 'move') {
      const offset = inputDragOffsetAt(editorRef.current, columns, allocation.input, inputTextRowAt(allocation, event.row, paneRows), event.col, cardPrefixWidth);
      const next = extendedInputSelection(editorRef.current, dragging, offset);
      replaceEditor(next);
      if (hasSelection(next) && !dragging.selecting) inputDrag.current = { ...dragging, selecting: true };
      return true;
    }
    if (dragging !== undefined && event.kind === 'release') {
      inputDrag.current = undefined;
      if (dragging.selecting && hasSelection(editorRef.current) && copyOnSelect) copyEditorSelection(editorRef.current);
      return true;
    }
    if (event.kind !== 'press') return false;
    inputDrag.current = undefined;
    homePress.current = undefined;
    infoPress.current = undefined;
    const hit = inputShown ? regionAt(allocation, event.row, paneRows) : undefined;
    if (dropUpRef.current !== undefined) {
      if (hit?.region === 'info') {
        const control = infoAt(event);
        if (control === 'mode' || control === 'model' || control === 'effort') {
          infoPress.current = { control, row: event.row, col: event.col };
          return true;
        }
      }
      setDropUp(undefined);
      return true;
    }
    const homeCard = homeCardHitAt(event);
    if (homeCard !== undefined) {
      homePress.current = { card: homeCard, row: event.row, col: event.col };
      return true;
    }
    if (!inputShown) return false;
    if (hit?.region === 'info') {
      const control = infoAt(event);
      if (control !== undefined) {
        infoPress.current = { control, row: event.row, col: event.col };
        return true;
      }
      return false;
    }
    if (hit?.region !== 'input') return false;
    const offset = inputOffsetAt(editorRef.current, columns, allocation.input, hit.row, event.col, cardPrefixWidth);
    if (offset === undefined) return true;
    clearOtherSelections();
    const count = inputClicks(offset);
    const current = editorRef.current;
    if (count === 1) {
      const placed = placeCaret(current, offset);
      replaceEditor(placed);
      inputDrag.current = { anchor: placed.cursor, mode: 'char', start: placed.cursor, end: placed.cursor, selecting: false };
      return true;
    }
    const range = count === 2 ? wordRangeAt(current, offset) : lineRangeAt(current, offset);
    const selected = selectRange(current, range.start, range.end);
    replaceEditor(selected);
    inputDrag.current = { anchor: range.start, mode: count === 2 ? 'word' : 'line', start: range.start, end: range.end, selecting: hasSelection(selected) };
    return true;
  });
  useEffect(() => columnTerminal.input.claim('input-caret', (event) => onInputPress(event)), [columnTerminal]);
  const sidebarTargetAt = (event: MouseEvent): SidebarTarget | undefined => {
    if (!sidebarShownRef.current || event.col > placeNow().sidebarWidth) return undefined;
    return sidebarHitAt(sidebarLinesRef.current, event.row)?.target;
  };
  const onSidebarPointer = useEffectEvent((event: TerminalEvent): boolean => {
    if (!fullscreen || switching || toolView.shown || inspector.shown || settingsShown) return false;
    if (event.type === 'mouse' && (event.button === 'wheel-up' || event.button === 'wheel-down')) {
      if (panel === undefined && dropUpRef.current !== undefined) {
        const localCol = event.col - placeNow().offset;
        if (handleDropUpWheel(event.row, localCol, event.button)) return true;
      }
      if (!sidebarShownRef.current || event.col > placeNow().sidebarWidth) return false;
      const facts = sidebarFactsNow();
      const section = sidebarSectionAt(facts, event.row - 1);
      if (section === undefined) return false;
      scrollSidebar(section, sidebarWheelTopOf(facts, section, event.button === 'wheel-up' ? -WHEEL_ROWS : WHEEL_ROWS));
      return true;
    }
    if (event.type !== 'mouse' || event.button !== 'left') return false;
    const pressed = sidebarPress.current;
    if (event.kind === 'press') {
      if (dropUpRef.current !== undefined) {
        const currentPlace = placeNow();
        if (panel === undefined) {
          const localCol = event.col - currentPlace.offset;
          if (handleDropUpPress(event.row, localCol)) return true;
        }
        const inMainColumn = event.col > currentPlace.offset && event.col <= currentPlace.offset + currentPlace.width;
        if (!inMainColumn) {
          setDropUp(undefined);
          sidebarPress.current = undefined;
          return true;
        }
      }
      sidebarPress.current = sidebarTargetAt(event) === undefined ? undefined : { row: event.row, col: event.col };
      return sidebarPress.current !== undefined;
    }
    if (pressed === undefined) return false;
    if (event.kind === 'move') {
      if (event.row !== pressed.row || event.col !== pressed.col) sidebarPress.current = undefined;
      return true;
    }
    if (event.kind !== 'release') return false;
    sidebarPress.current = undefined;
    const target = event.row === pressed.row && event.col === pressed.col ? sidebarTargetAt(event) : undefined;
    if (target !== undefined) activateSidebarTarget(target);
    return true;
  });
  useEffect(() => terminal.input.claim('sidebar-pointer', (event) => onSidebarPointer(event)), [terminal]);
  const onSettingsPointer = useEffectEvent((event: TerminalEvent): boolean => {
    if (event.type !== 'mouse' || !settings.shown()) return false;
    if (prompts.overlayKind() !== undefined && regionAt(settingsAllocation, event.row, paneRows)?.region === 'input') return false;
    if (settingsPointerTakes()) settings.pointer(event);
    return true;
  });
  useEffect(() => columnTerminal.input.claim('settings', (event) => onSettingsPointer(event)), [columnTerminal]);
  const listTargetAt = (screenRow: number): ViewTarget | undefined => {
    if (sidebarShown) return undefined;
    const hit = regionAt(allocation, screenRow, paneRows);
    return hit?.region === 'subagents' ? listLines[hit.row]?.target : undefined;
  };
  const onListPointer = useEffectEvent((event: TerminalEvent): boolean => {
    if (!fullscreen || switching || toolView.shown || event.type !== 'mouse' || event.button !== 'left') return false;
    const pressed = listPress.current;
    if (event.kind === 'press') {
      listPress.current = listTargetAt(event.row) === undefined ? undefined : { row: event.row, col: event.col };
      return listPress.current !== undefined;
    }
    if (pressed === undefined) return false;
    if (event.kind === 'move') {
      if (event.row !== pressed.row || event.col !== pressed.col) listPress.current = undefined;
      return true;
    }
    if (event.kind !== 'release') return false;
    listPress.current = undefined;
    const target = event.row === pressed.row && event.col === pressed.col ? listTargetAt(event.row) : undefined;
    if (target !== undefined) openView(target);
    return true;
  });
  useEffect(() => columnTerminal.input.claim('agent-list', (event) => onListPointer(event)), [columnTerminal]);
  const screenOfHover = `${terminalState.screen} ${screenColumns}x${rows}`;
  const drawnHoverAt = (event: MouseEvent): Pointed | undefined => {
    if (panel === undefined && !inspector.shown) {
      const infoControl = infoAt(event);
      if (infoControl !== undefined) return { place: 'info', row: event.row, range: undefined, control: infoControl };
      const homeCard = homeCardHitAt(event);
      if (homeCard !== undefined) return { place: 'home', row: homeCard, range: undefined };
    }
    const listed = regionAt(allocation, event.row, paneRows);
    if (listed !== undefined && listTargetAt(event.row) !== undefined) return { place: 'agents', row: listed.row, range: undefined };
    const shown = view.hoverAt(event);
    if (shown !== undefined) return { place: 'viewport', row: shown.row, range: shown.range };
    const expand = regionAt(allocation, event.row, paneRows);
    return expand?.region === 'viewport' && toolView.expandsAt(event.row) ? { place: 'viewport', row: expand.row, range: undefined } : undefined;
  };
  const hoverAt = (event: MouseEvent): Pointed | undefined => {
    if (!fullscreen || switching || toolView.shown) return undefined;
    const pointed = regionAt(pointerAllocation, event.row, paneRows);
    if (settingsShown) {
      if (pointed?.region === 'input' && panel !== undefined) return prompts.hover(panelFacts, pointed.row, event.col) ? { place: 'panel', row: pointed.row, range: undefined } : undefined;
      if (prompts.overlayKind() === undefined) settings.hover(event.row);
      return undefined;
    }
    if (pointed?.region === 'input' && panel !== undefined) return prompts.hover(panelFacts, pointed.row, event.col) ? { place: 'panel', row: pointed.row, range: undefined } : undefined;
    if (pointed?.region === 'menu' && inputShown && completionOpen) return (atMenu.open ? atMenu.hover(editorRef.current, pointed.row) : slashMenu.hover(pointed.row, allocation.menu)) ? { place: 'menu', row: pointed.row, range: undefined } : undefined;
    const target = listTargetAt(event.row);
    const chosen = listFocusRef.current;
    const sameRow = chosen !== undefined && target !== undefined && (chosen.kind === 'main' ? target.kind === 'main' : target.kind === 'agent' && target.runId === chosen.runId);
    if (target !== undefined && !sameRow && keyRouteOf(routeFacts()) === 'agents') chooseRow(target);
    return drawnHoverAt(event);
  };
  const keepHover = (next: Hovered | undefined): void => {
    const before = hoveredRef.current;
    const beforeControl = before?.place === 'info' ? before.control : undefined;
    const nextControl = next?.place === 'info' ? next.control : undefined;
    if (before?.place === next?.place && beforeControl === nextControl && before?.row === next?.row && before?.range?.[0] === next?.range?.[0] && before?.range?.[1] === next?.range?.[1] && before?.screen === next?.screen) return;
    hoveredRef.current = next;
    setHovered(next);
  };
  const onPointer = useEffectEvent((event: TerminalEvent): void => {
    if (event.type === 'focus' && event.direction === 'in') readBranchWhenTrusted();
    if (event.type === 'focus' && event.direction === 'out') {
      setDropUpTooltip(undefined);
      setSidebarHoveredRow(undefined);
      keepHover(undefined);
    }
    if (event.type !== 'mouse' || event.kind !== 'move' || event.button !== 'none') return;
    if (fullscreen && !switching && !toolView.shown && !inspector.shown && !settingsShown && panel === undefined && dropUpShown !== undefined) {
      const localCol = event.col - placeNow().offset;
      if (handleDropUpHover(event.row, localCol)) {
        setSidebarHoveredRow(undefined);
        keepHover({ place: 'menu', row: event.row, range: undefined, screen: screenOfHover, at: { ...event, col: localCol } });
        return;
      }
    }
    if (fullscreen && !switching && !toolView.shown && !inspector.shown && !settingsShown && sidebarShownRef.current && event.col <= placeNow().sidebarWidth) {
      setSidebarHoveredRow(sidebarHitAt(sidebarLinesRef.current, event.row)?.row);
      keepHover(undefined);
      return;
    }
    setSidebarHoveredRow(undefined);
    const pointed = pointer(event);
    if (pointed?.type !== 'mouse') {
      keepHover(undefined);
      return;
    }
    const at = hoverAt(pointed);
    keepHover(at === undefined ? undefined : { ...at, screen: screenOfHover, at: pointed });
  });
  useEffect(() => terminal.input.observe((event) => onPointer(event)), [terminal]);
  const shownHover = hovered !== undefined && hovered.screen === screenOfHover && fullscreen && !switching && !toolView.shown ? drawnHoverAt(hovered.at) : undefined;
  const infoModelTooltipPlacementShown = (() => {
    if (
      dropUpShown !== undefined ||
      !fullscreen ||
      !inputShown ||
      regionAllocation.info <= 0 ||
      cardForm === 'bare' ||
      a11y.screenReader ||
      slashMenu.open ||
      atMenu.open ||
      settingsShown ||
      inspector.shown ||
      toolView.shown ||
      panel !== undefined ||
      shownHover?.place !== 'info' ||
      shownHover.control !== 'model' ||
      footerFacts?.model === undefined
    ) {
      return undefined;
    }
    const infoModel = infoLayout(footerFacts, columns, filled).model;
    return infoModel === undefined
      ? undefined
      : infoModelTooltipPlacement(footerFacts.model.name, infoModel.label, infoModel.to, dropUpAnchorRow, place.offset, screenColumns);
  })();
  const activeEditorSelected = (): boolean => {
    const route = keyRouteOf(routeFacts());
    if (route === 'editor' || route === 'shell' || route === 'menu' || route === 'suggestion') return hasSelection(editorRef.current);
    if (route === 'overlay' || route === 'prompt') return prompts.hasEditorSelection();
    return false;
  };
  const onChord = useEffectEvent((event: TerminalEvent): boolean => {
    if (event.type !== 'key') return false;
    if (chord.current === undefined && activeEditorSelected() && keys.selectionActionOf(event, { selected: true, busy: busyRef.current }) === 'editor.cut') return false;
    const step = keys.chordStep(chordContextsOf(routeFacts()), chord.current, event);
    chord.current = step.kind === 'pending' ? step.prefix : undefined;
    if (step.kind === 'none') return false;
    if (step.kind === 'action' && !view.act(step.id)) onKey(event, chordPressOf(keys, step.id));
    return true;
  });
  useEffect(() => terminal.input.claim('chord', (event) => onChord(event)), [terminal]);
  useEffect(
    () =>
      terminal.input.observeArrivals?.(() => arrive()),
    [terminal],
  );
  if (frameWatch.current?.terminal !== terminal) {
    frameWatch.current?.stop();
    frameWatch.current = {
      terminal,
      stop: terminal.input.observeFrames(() => {
        drawnScreen.current = renderedScreen.current;
        drawnGhost.current = renderedGhost.current;
        if (listSeen.current.rows !== '') listSeen.current.drawn = true;
        settings.framed();
        if (renderedScreen.current === SWAPPING_SCREEN || renderedReprint.current) queueMicrotask(() => settleScreenIfDue());
      }),
    };
  }
  useEffect(
    () => () => {
      unmounted.current = true;
      cancelDropUpCheck();
      frameWatch.current?.stop();
      frameWatch.current = undefined;
      followingKeys.current = [];
      drainingKeys.current = false;
      afterKeptQueue.current = [];
      afterKeptScheduled.current = false;
    },
    [],
  );
  useEffect(
    () => () => {
      if (afterKeptTimer.current !== undefined) {
        timers.clearTimeout(afterKeptTimer.current);
        afterKeptTimer.current = undefined;
      }
    },
    [timers],
  );
  useEffect(() => {
    move?.check();
  });
  useEffect(() => move?.attach(handover.surface), [move, handover]);
  useEffect(() => tasks.subscribe(() => move?.check()), [tasks, move]);
  const keepHistory = useEffectEvent((): void => {
    if (a11y.screenReader && terminalState.screen === 'fullscreen') switchScreen('scrollback').catch(reportError);
  });
  useEffect(() => {
    keepHistory();
  }, [a11y.screenReader, terminalState.screen]);
  const shadowedAgentText = agentSlash.shadowed.length === 0 ? '' : `${AGENT_COMMAND_CLASH_NOTE} ${agentSlash.shadowed.join(', ')}`;
  useEffect(() => {
    const sessionId = followedSession?.id;
    if (shadowedAgentText === agentShadowNoted.current.text && sessionId === agentShadowNoted.current.sessionId) return;
    agentShadowNoted.current = { sessionId, text: shadowedAgentText };
    if (shadowedAgentText !== '') note(shadowedAgentText);
  }, [shadowedAgentText, followedSession?.id]);
  const statusFacts = (): StatusFacts => {
    const percent = agentView === undefined ? contextPercentOf(transcript.contextTokens, capabilities?.contextWindow) : agentContextPercent(agentView);
    const currentModel = footerModel();
    return { mode: agentView === undefined ? mode : (agentPillText(agentView) ?? 'unknown'), tokens: formatTokens(sessionTokens(transcript)), context: percent === undefined ? 'unknown' : `${percent}%`, ...(currentModel?.effort === undefined ? {} : { model: modelWithEffort(currentModel.name, currentModel.effort) }) };
  };
  const say = useEffectEvent((text: string | undefined): void => {
    if (a11y.screenReader && text !== undefined) note(text);
  });
  useEffect(() => waits.opened(), [waits]);
  const skipAdoptedStatus = useRef(adoption !== undefined);
  const sayStatus = useEffectEvent((): void => {
    if (phase.kind !== 'ready') return;
    if (skipAdoptedStatus.current) {
      skipAdoptedStatus.current = false;
      return;
    }
    say(statusLine(statusFacts()));
  });
  const agentStatusMode = agentView === undefined ? undefined : agentPillText(agentView);
  useEffect(() => {
    sayStatus();
  }, [mode, agentStatusMode, phase.kind, a11y.screenReader]);
  useEffect(() => {
    say(shownHint);
  }, [shownHint]);
  useEffect(() => {
    say(planAnnouncement);
  }, [planAnnouncement]);
  const announcedUpdate = useRef<string | undefined>(undefined);
  const updateAnnouncement = currentUpdateStatus === undefined ? undefined : updateStatusAnnouncement(currentUpdateStatus);
  useEffect(() => {
    if (!a11y.screenReader || updateAnnouncement === undefined) {
      announcedUpdate.current = undefined;
      return;
    }
    if (announcedUpdate.current === updateAnnouncement.key) return;
    announcedUpdate.current = updateAnnouncement.key;
    say(updateAnnouncement.text);
  }, [a11y.screenReader, updateAnnouncement?.key, updateAnnouncement?.text]);
  const thoughtWindow = thoughtWindowOf(allocation.viewport);
  useEffect(() => {
    setThoughtWindow(store, thoughtWindow);
    if (viewedLive !== store) setThoughtWindow(viewedLive, thoughtWindow);
  }, [store, viewedLive, thoughtWindow]);

  const chatHeaderRow = () => {
    const inner = Math.max(1, place.mainWidth - 4);
    const modeKey = keys.hintFor('mode.cycle');
    const shownMode = agentView === undefined ? mode : agentPillText(agentView);
    const right = sessionModel === undefined || shownMode === undefined ? '' : modeKey === '' ? `mode: ${shownMode}` : `mode: ${shownMode} (${modeKey})`;
    const rightWidth = displayWidth(right);
    const leftMax = right === '' ? inner : Math.max(0, inner - rightWidth - 2);
    const left = sessionTitle === undefined || leftMax === 0 ? '' : cutToWidth(escapeTerminalLine(sessionTitle), leftMax);
    const gap = Math.max(0, inner - displayWidth(left) - rightWidth);
    return (
      <Text wrap="truncate">
        {left === '' ? null : <Text bold>{left}</Text>}
        {gap > 0 ? ' '.repeat(gap) : null}
        {right === '' ? null : <Text dimColor>{right}</Text>}
      </Text>
    );
  };
  const inspectorCloseHint = keys.keyHint('inspector.close');
  const inspectorInputHint = inspector.shown ? (inspectorCloseHint === '' ? 'inspector open' : `${inspectorCloseHint} to return`) : undefined;
  facts.current = { overlay: overlay !== undefined, holdsScreen: () => settings.shown() || altScreenHeld.current, position: shownAgent === undefined ? view.position : FOLLOWING, tasks, terminal, flush: waitUntilRenderFlush, terminalPane: pane };
  feedRef.current = feed;
  listTargetsRef.current = listTargets;
  sourceRef.current = shownAgent === undefined ? view.source : undefined;
  renderedScreen.current = swappingScreens ? SWAPPING_SCREEN : screenNow();
  const paneCursor = pane.cursorAt(paneTop, place.offset);
  renderedReprint.current = reprintBlank;
  return (
    <TailPoseContext value={tailPose}>
      <Screen
        view={switching || erased || swappingScreens || reprintBlank || terminalState.tooSmall ? 'blank' : terminalState.screen}
        columns={screenColumns}
        rows={rows}
        host={host}
        sidebar={sidebarOn && !a11y.screenReader}
        fullWidthHeader={chatHeaderShown}
        allocation={regionAllocation}
        paneRows={paneRows}
        panel={panel ?? (fullscreen ? undefined : inspector.shown ? inspector.view(regionAllocation.input, columns) : toolView.shown ? toolView.view : undefined)}
        panelFollows={followRows}
        settings={settingsShown ? settings.view(layoutRows - settingsPanelRows, columns) : undefined}
        regions={{
          sidebar: sidebarShown ? <SidebarView lines={sidebarLines} width={place.sidebarWidth} filled={filled} focusedRow={sidebarFocusedRow} hoveredRow={sidebarHoveredRow} /> : undefined,
          header:
            headerText !== undefined ? (
              <Text bold wrap="truncate">
                {escapeTerminalLine(headerText)}
              </Text>
            ) : chatHeaderShown ? (
              chatHeaderRow()
            ) : null,
          transcript: homeShown ? (
            <HomeView width={columns} height={allocation.viewport} folder={homeFolder} notices={homeNotices} filled={filled} highlighted={homeFocusCard ?? (shownHover?.place === 'home' ? shownHover.row : undefined)} />
          ) : fullscreen && inspector.shown ? (
            inspector.view(panel === undefined ? allocation.viewport : (followRows ?? allocation.viewport), columns)
          ) : fullscreen && toolView.shown ? (
            toolView.view
          ) : fullscreen ? (
            <TranscriptView window={view.window} height={panel === undefined ? allocation.viewport : followRows ?? drawnTranscriptRows(transcriptAllocation.viewport, view.window.rows.length)} width={transcriptWidth} entries={viewed.count()} following={view.position.following} selection={view.selection} hovered={shownHover?.place === 'viewport' ? shownHover : undefined} />
          ) : (
            <HistoryView key={`${historyGeneration}:${shownAgent?.runId ?? ''}`} store={viewed} source={view.source} feed={handedFeed} frames={terminal.input.observeFrames} columns={transcriptWidth} budget={regionAllocation.viewport} />
          ),
          waiting: waiting === undefined || a11y.screenReader ? null : <WaitingRow waiting={waiting} now={now} timers={timers} keys={keys} reducedMotion={a11y.reducedMotion} onTick={() => bindings.poll(now())} />,
          invitation: null,
          chips: !chipsShown ? null : (
            <>
              {regionAllocation.chips > 1 ? <Text> </Text> : null}
              <ChipsRow folder={homeFolder} branch={branch} columns={columns} filled={filled} />
            </>
          ),
          card: inputShown ? (
            <Card
              form={cardForm}
              width={columns}
              rows={{ menu: regionAllocation.menu, lines: regionAllocation.lines, input: regionAllocation.input, spacer: cardForm === 'bare' ? 0 : regionAllocation.spacer, info: cardForm === 'bare' ? 0 : regionAllocation.info }}
              limit={fullscreen ? 'exact' : 'atMost'}
              parts={{
                menu: !menuShown ? null : atMenu.open ? <AtList labels={atMenu.labels} index={atMenu.index} /> : slashMenu.view(regionAllocation.menu),
                lines: (
                  <>
                    <AttachmentLines attachments={shownAttachments} keys={keys} />
                    {waitingLines.map((line, index) => (
                      <Text key={index} dimColor wrap="truncate">
                        {line}
                      </Text>
                    ))}
                  </>
                ),
                input: (
                  <CardText
                    editor={editor}
                    mark={cardMark}
                    columns={columns}
                    left={place.offset}
                    top={inputTopOf(fullscreen ? allocation : { ...regionAllocation, top: cardForm === 'bare' ? 0 : regionAllocation.top, viewport: cutRows(shownFeed.live(view.source, viewed.settledAt), regionAllocation.viewport, transcriptWidth).length }, paneRows)}
                    rows={regionAllocation.input}
                    inactiveHint={inspectorInputHint}
                    ghost={ghost}
                    caret={!pane.focused()}
                  />
                ),
                spacer: <Text> </Text>,
                info: cardForm === 'bare' ? null : <InfoRow facts={footerFacts} columns={columns} filled={filled} lit={shownHover?.place === 'info' ? shownHover.control : undefined} />,
              }}
            />
          ) : null,
          keptDraft:
            keptDraft === undefined ? null : (
              <Text dimColor wrap="truncate">
                {keptDraft}
              </Text>
            ),
          footer: <Footer facts={footerFacts} panelModel={panelModel} showModel={panel !== undefined} hint={a11y.screenReader ? undefined : hint} update={updateForms} unconnected={phase.kind === 'unconnected'} width={footerWidth} keys={keys} />,
          subagents: sidebarShown ? null : <AgentList {...listFacts} focus={shownFocus} now={now} timers={timers} hovered={shownHover?.place === 'agents' ? shownHover.row : undefined} />,
          suggestionHint: null,
          terminal: paneRows === 0 ? null : <TerminalPaneRegion border={pane.border} lines={pane.lines()} />,
          terminalCursor: paneCursor === undefined ? null : <PaneCursor at={paneCursor} />,
          floating:
            dropUpShown !== undefined && dropUpShown.kind === 'model' && cascadingDropUpRenderedPlacement !== undefined ? (
              <>
                <CascadingDropUpView
                  providers={dropUpShown.providers}
                  providerIndex={dropUpShown.providerIndex}
                  providerTop={dropUpShown.providerTop}
                  modelIndex={dropUpShown.modelIndex}
                  modelTop={dropUpShown.modelTop}
                  activePane={dropUpShown.activePane}
                  placement={cascadingDropUpRenderedPlacement}
                  screenOffset={place.offset}
                  filled={filled}
                />
                {dropUpTooltipPlacementShown !== undefined ? <DropUpTooltipView placement={dropUpTooltipPlacementShown} filled={filled} /> : null}
              </>
            ) : dropUpShown !== undefined && dropUpShown.kind !== 'model' && simpleDropUpPlacement !== undefined && simpleDropUpPlacement.visibleRows > 0 ? (
              <DropUpView items={dropUpShown.items} index={dropUpShown.index} top={dropUpShown.top} placement={simpleDropUpPlacement} screenOffset={place.offset} filled={filled} />
            ) : infoModelTooltipPlacementShown !== undefined ? (
              <DropUpTooltipView placement={infoModelTooltipPlacementShown} filled={filled} />
            ) : undefined,
        }}
      />
    </TailPoseContext>
  );
}
