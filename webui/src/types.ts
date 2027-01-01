export type WebUiPanel = 'chat' | 'bots' | 'factory' | 'proof' | 'inspect' | 'codegraph' | 'oracles' | 'models' | 'settings' | 'memory' | 'extensions' | 'terminal';
export type ThemeId = 'auto' | 'dark' | 'light' | 'dark-colorblind' | 'light-colorblind';

export type DesktopBridge = {
  readonly isDesktop: boolean;
  readonly platform: string;
  pickFolder(initialPath?: string): Promise<string | null>;
  openExternal(url: string): void;
  revealPath(path: string): void;
  copyText(text: string): boolean;
  notify(title: string, body: string): void;
  setBotBadge(activeBots: number, pendingApprovals: number): void;
  setLaunchAtLogin(enabled: boolean): Promise<boolean>;
  getLaunchAtLogin(): Promise<boolean>;
  restartServer(): void;
};

declare global {
  interface Window {
    momongaDesktop?: DesktopBridge;
  }
}

export type DesktopStatus = {
  readonly desktopMode: boolean;
  readonly cwd: string;
  readonly recentFolders: readonly string[];
  readonly pausedAll: boolean;
  readonly activeBots: number;
  readonly runningBotRuns: number;
  readonly pendingApprovals: number;
  readonly unreadInbox: number;
};

export type BotRecord = {
  readonly id: string;
  readonly name: string;
  readonly role: 'primary' | 'specialist';
  readonly description: string;
  readonly instructions: string;
  readonly cwd: string;
  readonly model?: string;
  readonly permissionMode: 'auto' | 'manual' | 'acceptEdits' | 'plan';
  readonly worktreeMode: 'isolated' | 'shared';
  readonly overlapPolicy: 'skip' | 'queue_one';
  readonly skills: readonly string[];
  readonly mcpServers: readonly string[];
  readonly maxCostPerRunUsd?: number;
  readonly maxCostPerDayUsd?: number;
  readonly maxHandoffHops: number;
  readonly approvalTimeoutHours: number;
  readonly paused: boolean;
  readonly pausedReason?: string;
  readonly activeRunId?: string;
  readonly lastRunAt?: string;
  readonly lastRunStatus?: string;
  readonly dailySpendUsd: number;
  readonly worktreePath?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
};

export type BotTrigger =
  | { readonly kind: 'schedule'; readonly schedule: { readonly mode: 'every'; readonly intervalSeconds: number } | { readonly mode: 'cron'; readonly expression: string } | { readonly mode: 'at'; readonly isoTime: string }; readonly missedPolicy: 'coalesce' | 'skip' }
  | { readonly kind: 'file_watch'; readonly paths: readonly string[]; readonly debounceMs?: number }
  | { readonly kind: 'git_watch'; readonly refs?: readonly string[] }
  | { readonly kind: 'webhook'; readonly pathSlug: string; readonly enabled: boolean; readonly tokenHint?: string }
  | { readonly kind: 'manual' }
  | { readonly kind: 'handoff'; readonly allowedSenders?: readonly string[] };

export type BotRoutineRecord = {
  readonly id: string;
  readonly botId: string;
  readonly name: string;
  readonly prompt: string;
  readonly trigger: BotTrigger;
  readonly enabled: boolean;
  readonly paused: boolean;
  readonly pausedReason?: string;
  readonly consecutiveFailures: number;
  readonly lastFireAt?: string;
  readonly nextFireAt?: string;
  readonly lastStatus?: string;
};

export type BotRunRecord = {
  readonly id: string;
  readonly botId: string;
  readonly botName: string;
  readonly triggerKind: string;
  readonly prompt: string;
  readonly status: string;
  readonly summary?: string;
  readonly error?: string;
  readonly worktreePath?: string;
  readonly diffSummary?: string;
  readonly startedAt: string;
  readonly finishedAt?: string;
};

export type BotInboxItem = {
  readonly id: string;
  readonly botId: string;
  readonly botName: string;
  readonly runId?: string;
  readonly routineId?: string;
  readonly kind: 'summary' | 'approval' | 'error' | 'alert' | 'handoff';
  readonly title: string;
  readonly detail: string;
  readonly read: boolean;
  readonly createdAt: string;
  readonly approvalId?: string;
  readonly approvalTool?: string;
  readonly approvalSummary?: string;
  readonly expiresAt?: string;
  readonly resolution?: 'allow_once' | 'always_allow' | 'deny' | 'expired';
  readonly worktreePath?: string;
  readonly diffSummary?: string;
};

export type BotStatusSnapshot = {
  readonly pausedAll: boolean;
  readonly bots: readonly BotRecord[];
  readonly routines: readonly BotRoutineRecord[];
  readonly runs: readonly BotRunRecord[];
  readonly inbox: readonly BotInboxItem[];
  readonly activeBots: number;
  readonly runningBotRuns: number;
  readonly pendingApprovals: number;
  readonly unreadInbox: number;
};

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
  readonly effort?: string;
  readonly state: string;
};

export type InboxRow = {
  readonly id: string;
  readonly seq: number;
  readonly delivery: 'steer' | 'queue' | 'unknown';
  readonly text: string;
  readonly createdAt: number;
};

export type PeerMessageRow = {
  readonly id: string;
  readonly fromSessionId: string;
  readonly fromSessionName?: string;
  readonly text: string;
  readonly createdAt: number;
};

export type WebUiAgentChoice = {
  readonly value: string;
  readonly name: string;
  readonly description?: string;
};

export type WebUiUpdateStatus =
  | { readonly kind: 'downloading'; readonly version: string; readonly percent?: number }
  | { readonly kind: 'installing'; readonly version: string }
  | { readonly kind: 'ready'; readonly version: string };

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

export type ProjectMandateState = {
  readonly found: boolean;
  readonly file: string;
  readonly approval: string;
  readonly document?: Record<string, unknown>;
};

export type DiffLine = { readonly kind: 'context' | 'add' | 'remove'; readonly text: string };
export type DiffHunk = { readonly oldStart: number; readonly newStart: number; readonly lines: readonly (string | DiffLine)[] };
export type AppliedDiff = { readonly path?: string; readonly hunks?: readonly DiffHunk[] };

export type TranscriptEntry =
  | { readonly kind: 'user'; readonly text: string; readonly peer?: true; readonly attachments?: readonly string[] }
  | { readonly kind: 'assistant'; readonly itemId: string; readonly text: string; readonly open: boolean }
  | { readonly kind: 'thought'; readonly itemId: string; readonly text: string; readonly startedAt: number; readonly endedAt?: number; readonly expanded: boolean }
  | {
      readonly kind: 'tool';
      readonly callId: string;
      readonly name?: string;
      readonly title: string;
      readonly status: string;
      readonly output?: string;
      readonly stored?: { readonly runId: string; readonly callId: string };
      readonly tail?: { readonly hidden: number };
      readonly diff?: AppliedDiff;
      readonly denial?: { readonly reason: string; readonly source?: string };
    }
  | { readonly kind: 'plan'; readonly entries: readonly { readonly content: string; readonly priority: string; readonly status: string }[] }
  | { readonly kind: 'notice'; readonly level: 'info' | 'warning' | 'error'; readonly text: string }
  | { readonly kind: 'error'; readonly text: string }
  | { readonly kind: 'info'; readonly text: string; readonly tone?: 'dim' | 'output' }
  | { readonly kind: 'wait'; readonly text: string; readonly retired?: true };

export type PendingApproval = {
  readonly approvalId: string;
  readonly callId: string;
  readonly options: readonly { readonly optionId: string; readonly name: string; readonly kind?: string }[];
  readonly reason: string;
  readonly suggestedRule?: string;
  readonly held?: true;
};

export type PendingElicitation = {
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
};

export type WebUiOverlayRow = {
  readonly index: number;
  readonly label: string;
  readonly detail?: string;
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

export type SlashCommandInfo = {
  readonly name: string;
  readonly otherNames?: readonly string[];
  readonly description: string;
  readonly usage?: string;
  readonly subcommands?: readonly { readonly name: string; readonly description: string; readonly usage?: string }[];
  readonly needsSession?: boolean;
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
  readonly phase: { readonly kind: string; readonly text: string; readonly startedAt: number } | undefined;
  readonly model: string | undefined;
  readonly shownModel: string | undefined;
  readonly contextWindow?: number;
  readonly effort: string | undefined;
  readonly availableEfforts: readonly string[];
  readonly mode: string;
  readonly availableModes: readonly string[];
  readonly outputStyle: string | undefined;
  readonly theme: ThemeId;
  readonly trust: { readonly decision: 'trusted' | 'untrusted' | 'pending'; readonly folder: string; readonly pendingItems: number };
  readonly entries: readonly { readonly id: number; readonly entry: TranscriptEntry }[];
  readonly approval: PendingApproval | undefined;
  readonly queuedApprovalsCount: number;
  readonly elicitation: PendingElicitation | undefined;
  readonly queuedElicitationsCount: number;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number; readonly totalTokens: number };
  readonly sessionTokens: number;
  readonly contextTokens: number;
  readonly subagents: readonly { readonly runId: string; readonly agent: string; readonly title: string | undefined; readonly awaitingApproval: boolean }[];
  readonly shownAgent?: WebUiShownAgent;
  readonly inbox: readonly InboxRow[];
  readonly heldPeerMessages: readonly PeerMessageRow[];
  readonly sessionActivity: Readonly<Record<string, 'running' | 'waiting'>>;
  readonly agentMode?: string;
  readonly availableAgentModes?: readonly WebUiAgentChoice[];
  readonly agentEffort?: string;
  readonly availableAgentEfforts?: readonly WebUiAgentChoice[];
  readonly agentContextPercent?: number;
  readonly updateStatus?: WebUiUpdateStatus;
  readonly suggestion: string | null;
  readonly overlay: WebUiOverlayState | undefined;
  readonly terminal: WebUiTerminalState;
  readonly slashCommands: readonly SlashCommandInfo[];
  readonly shellRunning: boolean;
  readonly shellStartedAt?: number;
};

export type ServerInfo = {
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

export type SessionSummary = {
  readonly id: string;
  readonly name?: string | null;
  readonly createdAt: number;
  readonly runs: number;
  readonly firstPrompt: string;
  readonly activity?: 'running' | 'waiting';
};

export type WebUiEvent =
  | { readonly type: 'snapshot'; readonly state: WebUiSnapshot }
  | { readonly type: 'navigate'; readonly panel: WebUiPanel; readonly tab?: string }
  | { readonly type: 'toast'; readonly text: string }
  | { readonly type: 'theme'; readonly theme: ThemeId }
  | { readonly type: 'clipboard'; readonly text: string }
  | { readonly type: 'terminal.frame'; readonly terminal: WebUiTerminalState }
  | { readonly type: 'sessions.changed' }
  | { readonly type: 'bot.status'; readonly pausedAll: boolean; readonly activeBots: number; readonly runningBotRuns: number; readonly pendingApprovals: number; readonly unreadInbox: number }
  | { readonly type: 'factory.status'; readonly pausedEffective: boolean; readonly toApproveCount: number; readonly eligibleBatchApproveCount: number; readonly workingCount: number; readonly rulesLiveToday: number; readonly shippedToday: number; readonly repeatsPerHour: number };

export type FactoryLane = 'build' | 'improve';
export type FactoryStage = 'intake' | 'working' | 'review' | 'live';
export type FactorySubStage =
  | 'queued'
  | 'finding_cause'
  | 'writing'
  | 'verifying'
  | 'retry_wait'
  | 'ready_for_approval'
  | 'deployed'
  | 'rejected'
  | 'failed';
export type FactoryCategory = 'tests' | 'oracles' | 'format' | 'dates' | 'sources' | 'math' | 'tone' | 'memory' | 'files' | 'security' | 'other';

export type FactoryVerificationCheck = {
  readonly kind: 'oracle' | 'replay' | 'merge_dry_run' | 'proof' | 'rule_parse';
  readonly passed: boolean;
  readonly summary: string;
  readonly detail?: string;
};

export type FactoryDraftRule = {
  readonly kind: 'rule' | 'skill';
  readonly target: string;
  readonly text: string;
  readonly scope: 'project' | 'user';
  readonly skillName?: string;
};

export type FactoryItem = {
  readonly id: string;
  readonly number: number;
  readonly lane: FactoryLane;
  readonly stage: FactoryStage;
  readonly subStage: FactorySubStage;
  readonly title: string;
  readonly description: string;
  readonly category: FactoryCategory;
  readonly cwd: string;
  readonly worktreeMode?: 'isolated' | 'shared';
  readonly assignedBotId?: string;
  readonly assignedBotName?: string;
  readonly fingerprint?: string;
  readonly occurrences: number;
  readonly repeatsAfterLive: number;
  readonly sourceBotRunIds: readonly string[];
  readonly botRunId?: string;
  readonly worktreePath?: string;
  readonly branch?: string;
  readonly diffSummary?: string;
  readonly draftRule?: FactoryDraftRule;
  readonly appliedRuleId?: string;
  readonly appliedSkillPath?: string;
  readonly verificationPassed: boolean;
  readonly verificationChecks: readonly FactoryVerificationCheck[];
  readonly hasConflict: boolean;
  readonly conflictReason?: string;
  readonly progressPct: number;
  readonly retryCount: number;
  readonly nextRetryAt?: string;
  readonly lastError?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly startedAt?: string;
  readonly reviewReadyAt?: string;
  readonly liveAt?: string;
};

export type FactoryTrendBucket = {
  readonly hourKey: string;
  readonly label: string;
  readonly repeats: number;
  readonly liveRules: number;
  readonly shippedBuilds: number;
};

export type FactoryBotSlot = {
  readonly botId: string;
  readonly botName: string;
  readonly role: 'primary' | 'specialist';
  readonly paused: boolean;
  readonly busy: boolean;
  readonly activeItemId?: string;
  readonly activeItemNumber?: number;
  readonly activeItemTitle?: string;
  readonly activeSubStage?: FactorySubStage;
  readonly progressPct: number;
  readonly completedCount: number;
};

export type FactoryConfig = {
  readonly autoDispatch: boolean;
  readonly maxConcurrent: number;
  readonly paused: boolean;
  readonly pausedReason?: string;
  readonly scheduleEnabled: boolean;
};

export type FactoryKpis = {
  readonly repeatsPerHour: number;
  readonly rulesLiveToday: number;
  readonly shippedToday: number;
  readonly toApproveCount: number;
  readonly eligibleBatchApproveCount: number;
  readonly workingCount: number;
  readonly intakeCount: number;
  readonly liveTotal: number;
};

export type FactoryStatusSnapshot = {
  readonly config: FactoryConfig;
  readonly pausedEffective: boolean;
  readonly kpis: FactoryKpis;
  readonly team: readonly FactoryBotSlot[];
  readonly items: readonly FactoryItem[];
  readonly trend: readonly FactoryTrendBucket[];
  readonly updatedAt: string;
};

export type FactoryMutationResponse = {
  readonly item: FactoryItem;
  readonly dryRun?: boolean;
  readonly message: string;
  readonly warnings?: readonly string[];
};

export type FactoryBatchApproveResponse = {
  readonly approved: readonly FactoryItem[];
  readonly skipped: readonly { readonly id: string; readonly number: number; readonly reason: string }[];
};
