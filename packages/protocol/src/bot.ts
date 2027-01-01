export const BOT_MANAGE_TOOL_NAME = 'BotManage' as const;

export const BOT_PERMISSION_MODES = ['auto', 'manual', 'acceptEdits', 'plan'] as const;
export type BotPermissionMode = (typeof BOT_PERMISSION_MODES)[number];

export const BOT_OVERLAP_POLICIES = ['skip', 'queue_one'] as const;
export type BotOverlapPolicy = (typeof BOT_OVERLAP_POLICIES)[number];

export const BOT_MISSED_POLICIES = ['coalesce', 'skip'] as const;
export type BotMissedPolicy = (typeof BOT_MISSED_POLICIES)[number];

export const BOT_WORKTREE_MODES = ['isolated', 'shared'] as const;
export type BotWorktreeMode = (typeof BOT_WORKTREE_MODES)[number];

export const BOT_ROLES = ['primary', 'specialist'] as const;
export type BotRole = (typeof BOT_ROLES)[number];

export const BOT_INBOX_KINDS = ['summary', 'approval', 'error', 'alert', 'handoff'] as const;
export type BotInboxKind = (typeof BOT_INBOX_KINDS)[number];

export const BOT_APPROVAL_RESOLUTIONS = ['allow_once', 'always_allow', 'deny', 'expired'] as const;
export type BotApprovalResolution = (typeof BOT_APPROVAL_RESOLUTIONS)[number];

export const BOT_RUN_STATUSES = ['queued', 'running', 'completed', 'failed', 'cancelled', 'skipped'] as const;
export type BotRunStatus = (typeof BOT_RUN_STATUSES)[number];

export const BOT_DEFAULT_PERMISSION_MODE: BotPermissionMode = 'auto';
export const BOT_DEFAULT_OVERLAP_POLICY: BotOverlapPolicy = 'skip';
export const BOT_DEFAULT_MISSED_POLICY: BotMissedPolicy = 'skip';
export const BOT_DEFAULT_MAX_HANDOFF_HOPS = 5;
export const BOT_DEFAULT_APPROVAL_TIMEOUT_HOURS = 24;
export const BOT_AUTO_PAUSE_FAILURE_THRESHOLD = 3;
export const BOT_MAX_RUN_RECORDS = 200;
export const BOT_MAX_INBOX_ITEMS = 500;
export const BOT_MIN_EVERY_SECONDS = 10;

export const defaultBotWorktreeMode = (permissionMode: BotPermissionMode): BotWorktreeMode =>
  permissionMode === 'plan' ? 'shared' : 'isolated';

export type BotSchedule =
  | { readonly mode: 'every'; readonly intervalSeconds: number }
  | { readonly mode: 'cron'; readonly expression: string }
  | { readonly mode: 'at'; readonly isoTime: string };

export type BotTrigger =
  | { readonly kind: 'schedule'; readonly schedule: BotSchedule; readonly missedPolicy: BotMissedPolicy }
  | { readonly kind: 'file_watch'; readonly paths: readonly string[]; readonly debounceMs?: number }
  | { readonly kind: 'git_watch'; readonly refs?: readonly string[] }
  | { readonly kind: 'webhook'; readonly pathSlug: string; readonly enabled: boolean; readonly tokenHint?: string }
  | { readonly kind: 'manual' }
  | { readonly kind: 'handoff'; readonly allowedSenders?: readonly string[] };

export type BotRecord = {
  readonly id: string;
  readonly name: string;
  readonly role: BotRole;
  readonly description: string;
  readonly instructions: string;
  readonly cwd: string;
  readonly model?: string;
  readonly permissionMode: BotPermissionMode;
  readonly allowUnsafeBypass?: boolean;
  readonly worktreeMode: BotWorktreeMode;
  readonly overlapPolicy: BotOverlapPolicy;
  readonly skills: readonly string[];
  readonly mcpServers: readonly string[];
  readonly maxCostPerRunUsd?: number;
  readonly maxCostPerDayUsd?: number;
  readonly maxHandoffHops: number;
  readonly approvalTimeoutHours: number;
  readonly paused: boolean;
  readonly pausedReason?: string;
  readonly sessionId?: string;
  readonly worktreePath?: string;
  readonly activeRunId?: string;
  readonly lastRunAt?: string;
  readonly lastRunStatus?: BotRunStatus;
  readonly dailySpendUsd: number;
  readonly dailySpendDate: string;
  readonly createdAt: string;
  readonly updatedAt: string;
};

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
  readonly lastRunId?: string;
  readonly lastStatus?: BotRunStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type BotRunRecord = {
  readonly id: string;
  readonly botId: string;
  readonly botName: string;
  readonly routineId?: string;
  readonly routineName?: string;
  readonly triggerKind: BotTrigger['kind'];
  readonly prompt: string;
  readonly sessionId?: string;
  readonly runtimeRunId?: string;
  readonly worktreePath?: string;
  readonly diffSummary?: string;
  readonly status: BotRunStatus;
  readonly summary?: string;
  readonly error?: string;
  readonly costUsd?: number;
  readonly hopCount: number;
  readonly fromBotId?: string;
  readonly startedAt: string;
  readonly finishedAt?: string;
};

export type BotInboxItem = {
  readonly id: string;
  readonly botId: string;
  readonly botName: string;
  readonly runId?: string;
  readonly routineId?: string;
  readonly kind: BotInboxKind;
  readonly title: string;
  readonly detail: string;
  readonly read: boolean;
  readonly createdAt: string;
  readonly approvalId?: string;
  readonly approvalTool?: string;
  readonly approvalSummary?: string;
  readonly expiresAt?: string;
  readonly resolution?: BotApprovalResolution;
  readonly resolvedAt?: string;
  readonly worktreePath?: string;
  readonly diffSummary?: string;
  readonly fromBotId?: string;
  readonly hopCount?: number;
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

export type BotCreateRequest = {
  readonly name: string;
  readonly role?: BotRole;
  readonly description?: string;
  readonly instructions?: string;
  readonly cwd: string;
  readonly model?: string;
  readonly permissionMode?: BotPermissionMode;
  readonly allowUnsafeBypass?: boolean;
  readonly worktreeMode?: BotWorktreeMode;
  readonly overlapPolicy?: BotOverlapPolicy;
  readonly skills?: readonly string[];
  readonly mcpServers?: readonly string[];
  readonly maxCostPerRunUsd?: number;
  readonly maxCostPerDayUsd?: number;
  readonly maxHandoffHops?: number;
  readonly approvalTimeoutHours?: number;
  readonly paused?: boolean;
  readonly memory?: string;
};

export type BotUpdateRequest = {
  readonly name?: string;
  readonly role?: BotRole;
  readonly description?: string;
  readonly instructions?: string;
  readonly cwd?: string;
  readonly model?: string | null;
  readonly permissionMode?: BotPermissionMode;
  readonly allowUnsafeBypass?: boolean;
  readonly worktreeMode?: BotWorktreeMode;
  readonly overlapPolicy?: BotOverlapPolicy;
  readonly skills?: readonly string[];
  readonly mcpServers?: readonly string[];
  readonly maxCostPerRunUsd?: number | null;
  readonly maxCostPerDayUsd?: number | null;
  readonly maxHandoffHops?: number;
  readonly approvalTimeoutHours?: number;
  readonly paused?: boolean;
  readonly pausedReason?: string | null;
  readonly memory?: string;
};

export type BotRoutineCreateRequest = {
  readonly botId: string;
  readonly name: string;
  readonly prompt: string;
  readonly trigger: BotTrigger;
  readonly enabled?: boolean;
  readonly dryRun?: boolean;
};

export type BotRoutineUpdateRequest = {
  readonly name?: string;
  readonly prompt?: string;
  readonly trigger?: BotTrigger;
  readonly enabled?: boolean;
  readonly paused?: boolean;
  readonly pausedReason?: string | null;
  readonly dryRun?: boolean;
};

export type BotRoutineMutationResponse = {
  readonly routine: BotRoutineRecord;
  readonly dryRun?: boolean;
  readonly webhookToken?: string;
  readonly nextFirePreviews?: readonly string[];
};

export type BotTriggerRequest = {
  readonly prompt?: string;
  readonly routineId?: string;
  readonly dryRun?: boolean;
  readonly hopCount?: number;
  readonly fromBotId?: string;
};

export type BotTriggerResponse = {
  readonly accepted: boolean;
  readonly dryRun?: boolean;
  readonly status: BotRunStatus | 'dry_run';
  readonly run?: BotRunRecord;
  readonly message: string;
};

export type BotHandoffRequest = {
  readonly toBot: string;
  readonly prompt: string;
  readonly fromBotId?: string;
  readonly hopCount?: number;
  readonly dryRun?: boolean;
};

export type BotInboxResolveDecision = 'allow_once' | 'always_allow' | 'deny';

export type BotInboxResolveRequest = {
  readonly decision: BotInboxResolveDecision;
};

export type BotWebhookTriggerResponse = {
  readonly ok: boolean;
  readonly accepted: boolean;
  readonly status: number;
  readonly message: string;
  readonly runId?: string;
};

export const isBotPermissionMode = (value: string): value is BotPermissionMode =>
  (BOT_PERMISSION_MODES as readonly string[]).includes(value);

export const isBotOverlapPolicy = (value: string): value is BotOverlapPolicy =>
  (BOT_OVERLAP_POLICIES as readonly string[]).includes(value);

export const isBotMissedPolicy = (value: string): value is BotMissedPolicy =>
  (BOT_MISSED_POLICIES as readonly string[]).includes(value);

export const isBotWorktreeMode = (value: string): value is BotWorktreeMode =>
  (BOT_WORKTREE_MODES as readonly string[]).includes(value);

export const isBotRole = (value: string): value is BotRole =>
  (BOT_ROLES as readonly string[]).includes(value);

export const isBotInboxResolveDecision = (value: string): value is BotInboxResolveDecision =>
  value === 'allow_once' || value === 'always_allow' || value === 'deny';

export const BOT_WEBHOOK_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/;
