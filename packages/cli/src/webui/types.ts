import type {
  ActiveSessionView,
  AgentsResponse,
  AgentChoice,
  CodeGraphResponse,
  GatewayHealth,
  GoverningFactView,
  InboxRowView,
  InspectorMemoryRetrievalTrace,
  InspectorSnapshot,
  McpServerView,
  MemoryView,
  MomongaModelEntry,
  MomongaModelList,
  OracleListResponse,
  OutputStyle,
  PeerMessageView,
  PermissionMode,
  ReasoningEffort,
  SkillsResponse,
} from '@momonga/protocol';
import type { ProjectMandateState, SettingsLayer, SettingsSnapshot } from '@momonga/config';
import type { Entry, PendingApproval, PendingElicitation, RunPhase, Subagent, Usage } from '../tui/transcript.ts';
import type { SessionSummary } from '../tui/session-list.ts';
import type { ThemeId } from '../tui/screen/theme.ts';
import type { NetworkView } from '../tui/commands/network.ts';

export type WebUiPanel = 'chat' | 'bots' | 'factory' | 'inspect' | 'codegraph' | 'oracles' | 'models' | 'settings' | 'memory' | 'extensions' | 'terminal';
export type WebUiThemeId = ThemeId;

export type WebUiUserQuestion = {
  readonly key: string;
  readonly header?: string;
  readonly question: string;
  readonly multiSelect: boolean;
  readonly options: readonly { readonly label: string; readonly description?: string }[];
  readonly otherLabel?: string;
};

export type WebUiShownAgent = {
  readonly runId: string;
  readonly agent: string;
  readonly model: string;
  readonly effort?: ReasoningEffort;
  readonly state: string;
};

export type WebUiUpdateStatus =
  | { readonly kind: 'downloading'; readonly version: string; readonly percent?: number }
  | { readonly kind: 'installing'; readonly version: string }
  | { readonly kind: 'ready'; readonly version: string };

export type WebUiOverlayRow = {
  readonly index: number;
  readonly label: string;
  readonly detail?: string;
  readonly badge?: string;
  readonly disabled?: boolean;
  readonly separator?: boolean;
};

export type WebUiOverlayState =
  | {
      readonly id: string;
      readonly kind: 'choose';
      readonly title: string;
      readonly lines: readonly string[];
      readonly rows: readonly WebUiOverlayRow[];
      readonly highlight: number;
      readonly filter: boolean;
      readonly altLabel?: string;
    }
  | {
      readonly id: string;
      readonly kind: 'text';
      readonly title: string;
      readonly lines: readonly string[];
      readonly initial: string;
      readonly hidden: boolean;
      readonly structured: boolean;
      readonly error?: string;
    }
  | {
      readonly id: string;
      readonly kind: 'waiting';
      readonly title: string;
      readonly lines: readonly string[];
      readonly url: string;
      readonly state: string;
      readonly delivered: boolean;
    }
  | {
      readonly id: string;
      readonly kind: 'loading';
      readonly title: string;
      readonly line?: string;
      readonly cancellable: boolean;
    }
  | {
      readonly id: string;
      readonly kind: 'capture';
      readonly title: string;
      readonly problem?: string;
    };

export type WebUiSlashCommandInfo = {
  readonly name: string;
  readonly otherNames?: readonly string[];
  readonly description: string;
  readonly usage?: string;
  readonly subcommands?: readonly { readonly name: string; readonly description: string; readonly usage?: string }[];
  readonly needsSession?: boolean;
};

export type WebUiTrustState = {
  readonly decision: 'trusted' | 'untrusted' | 'pending';
  readonly folder: string;
  readonly pendingItems: number;
};

export type WebUiServerInfo = {
  readonly url: string;
  readonly tokenizedUrl: string;
  readonly lan: boolean;
  readonly lanToggleable: boolean;
  readonly port: number;
  readonly lanUrls: readonly string[];
  readonly tokenizedLanUrls: readonly string[];
  readonly primaryQrSvg?: string;
  readonly lanQrSvgs: readonly { readonly url: string; readonly qrSvg: string }[];
  readonly clients: number;
};

export type WebUiTerminalState = {
  readonly open: boolean;
  readonly cols: number;
  readonly rows: number;
  readonly lines: readonly string[];
  readonly notices?: string;
};

export type WebUiModelDropdownItem = {
  readonly id: string;
  readonly label: string;
  readonly active: boolean;
  readonly disabled?: boolean;
  readonly actionId?: string;
};

export type WebUiModelDropdownProvider = {
  readonly id: string;
  readonly label: string;
  readonly mark?: string;
  readonly active: boolean;
  readonly disabled?: boolean;
  readonly status: 'ready' | 'loading' | 'error';
  readonly models: readonly WebUiModelDropdownItem[];
};

export type WebUiModelDropdown = {
  readonly providers: readonly WebUiModelDropdownProvider[];
  readonly initialProviderIndex: number;
};

export type WebUiSnapshot = {
  readonly version: string;
  readonly cwd: string;
  readonly gitBranch?: string;
  readonly sessionId: string | undefined;
  readonly sessionName: string | undefined;
  readonly runId: string | undefined;
  readonly runStatus: string | undefined;
  readonly busy: boolean;
  readonly phase: RunPhase | undefined;
  readonly model: string | undefined;
  readonly shownModel: string | undefined;
  readonly contextWindow?: number;
  readonly effort: ReasoningEffort | undefined;
  readonly availableEfforts: readonly ReasoningEffort[];
  readonly mode: PermissionMode;
  readonly availableModes: readonly PermissionMode[];
  readonly outputStyle: OutputStyle | undefined;
  readonly theme: WebUiThemeId;
  readonly trust: WebUiTrustState;
  readonly entries: readonly { readonly id: number; readonly entry: Entry }[];
  readonly approval: PendingApproval | undefined;
  readonly queuedApprovalsCount: number;
  readonly elicitation: {
    readonly inputId: string;
    readonly callId: string;
    readonly server: string;
    readonly submitted: boolean;
    readonly title: string;
    readonly requests: readonly {
      readonly key: string;
      readonly kind: string;
      readonly label: string;
      readonly description?: string;
      readonly required: boolean;
      readonly options?: readonly { readonly value: string; readonly label: string }[];
      readonly url?: string;
    }[];
    readonly userQuestions?: readonly WebUiUserQuestion[];
  } | undefined;
  readonly queuedElicitationsCount: number;
  readonly usage: Usage;
  readonly sessionTokens: number;
  readonly contextTokens: number;
  readonly subagents: readonly Subagent[];
  readonly shownAgent?: WebUiShownAgent;
  readonly inbox: readonly InboxRowView[];
  readonly heldPeerMessages: readonly PeerMessageView[];
  readonly sessionActivity: Readonly<Record<string, 'running' | 'waiting'>>;
  readonly agentMode?: string;
  readonly availableAgentModes?: readonly AgentChoice[];
  readonly agentEffort?: string;
  readonly availableAgentEfforts?: readonly AgentChoice[];
  readonly agentContextPercent?: number;
  readonly updateStatus?: WebUiUpdateStatus;
  readonly suggestion: string | null;
  readonly overlay: WebUiOverlayState | undefined;
  readonly terminal: WebUiTerminalState;
  readonly slashCommands: readonly WebUiSlashCommandInfo[];
  readonly shellRunning: boolean;
  readonly shellStartedAt?: number;
};

export type WebUiEvent =
  | { readonly type: 'snapshot'; readonly state: WebUiSnapshot }
  | { readonly type: 'navigate'; readonly panel: WebUiPanel; readonly tab?: string }
  | { readonly type: 'toast'; readonly text: string }
  | { readonly type: 'theme'; readonly theme: WebUiThemeId }
  | { readonly type: 'clipboard'; readonly text: string }
  | { readonly type: 'terminal.frame'; readonly terminal: WebUiTerminalState }
  | { readonly type: 'sessions.changed' }
  | { readonly type: 'bot.status'; readonly pausedAll: boolean; readonly activeBots: number; readonly runningBotRuns: number; readonly pendingApprovals: number; readonly unreadInbox: number }
  | { readonly type: 'factory.status'; readonly pausedEffective: boolean; readonly toApproveCount: number; readonly eligibleBatchApproveCount: number; readonly workingCount: number; readonly rulesLiveToday: number; readonly shippedToday: number; readonly repeatsPerHour: number };

export type WebUiSessionsPayload = {
  readonly sessions: readonly (SessionSummary & { readonly activity?: 'running' | 'waiting' })[];
  readonly active: readonly ActiveSessionView[];
  readonly peerMessages: readonly PeerMessageView[];
};

export type WebUiModelsPayload = {
  readonly models: readonly MomongaModelEntry[];
  readonly catalog: MomongaModelList;
  readonly health: GatewayHealth;
};

export type WebUiSettingRowMeta = {
  readonly key: string;
  readonly label: string;
  readonly section: string;
  readonly readPoint: string;
  readonly kind: string;
  readonly value?: unknown;
  readonly source?: string;
  readonly enumValues?: readonly string[];
  readonly description?: string;
};

export type WebUiSettingsPayload = {
  readonly snapshot: SettingsSnapshot;
  readonly layers: readonly SettingsLayer[];
  readonly sections?: readonly string[];
  readonly rows?: readonly WebUiSettingRowMeta[];
  readonly mandate?: ProjectMandateState;
};

export type WebUiExtensionsPayload = {
  readonly mcp: readonly McpServerView[];
  readonly folderMcp: readonly McpServerView[];
  readonly skills: SkillsResponse;
  readonly agents: AgentsResponse;
  readonly network: NetworkView | undefined;
};

export type WebUiMemoryRulesPayload = {
  readonly memories: readonly MemoryView[];
  readonly rules: readonly GoverningFactView[];
};

export type WebUiInspectSearchPayload = InspectorMemoryRetrievalTrace;
export type WebUiInspectPayload = InspectorSnapshot;
export type WebUiCodeGraphPayload = CodeGraphResponse;
export type WebUiOraclesPayload = OracleListResponse;
export type WebUiPendingElicitation = PendingElicitation;
