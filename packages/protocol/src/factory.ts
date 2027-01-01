import type { BotRole, BotWorktreeMode } from './bot.ts';

export const FACTORY_MANAGE_TOOL_NAME = 'FactoryManage' as const;

export const FACTORY_LANES = ['build', 'improve'] as const;
export type FactoryLane = (typeof FACTORY_LANES)[number];

export const FACTORY_STAGES = ['intake', 'working', 'review', 'live'] as const;
export type FactoryStage = (typeof FACTORY_STAGES)[number];

export const FACTORY_SUB_STAGES = [
  'queued',
  'finding_cause',
  'writing',
  'verifying',
  'retry_wait',
  'ready_for_approval',
  'deployed',
  'rejected',
  'failed',
] as const;
export type FactorySubStage = (typeof FACTORY_SUB_STAGES)[number];

export const FACTORY_CATEGORIES = [
  'tests',
  'oracles',
  'format',
  'dates',
  'sources',
  'math',
  'tone',
  'memory',
  'files',
  'security',
  'other',
] as const;
export type FactoryCategory = (typeof FACTORY_CATEGORIES)[number];

export const FACTORY_DEFAULT_MAX_CONCURRENT = 3;
export const FACTORY_MAX_CONCURRENT_LIMIT = 12;
export const FACTORY_MAX_RETRIES = 3;
export const FACTORY_MAX_ITEMS = 400;
export const FACTORY_MAX_TREND_BUCKETS = 24;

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
  readonly worktreeMode?: BotWorktreeMode;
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
  readonly role: BotRole;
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

export type FactoryCreateItemRequest = {
  readonly lane: FactoryLane;
  readonly title: string;
  readonly description?: string;
  readonly category?: FactoryCategory;
  readonly cwd: string;
  readonly worktreeMode?: BotWorktreeMode;
  readonly assignedBotId?: string;
  readonly sourceBotRunId?: string;
  readonly dryRun?: boolean;
};

export type FactoryUpdateConfigRequest = {
  readonly autoDispatch?: boolean;
  readonly maxConcurrent?: number;
  readonly scheduleEnabled?: boolean;
};

export type FactoryDispatchRequest = {
  readonly botId?: string;
  readonly dryRun?: boolean;
};

export type FactoryApproveRequest = {
  readonly dryRun?: boolean;
};

export type FactoryRejectRequest = {
  readonly reason?: string;
  readonly requeue?: boolean;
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

export const isFactoryLane = (value: string): value is FactoryLane =>
  (FACTORY_LANES as readonly string[]).includes(value);

export const isFactoryStage = (value: string): value is FactoryStage =>
  (FACTORY_STAGES as readonly string[]).includes(value);

export const isFactoryCategory = (value: string): value is FactoryCategory =>
  (FACTORY_CATEGORIES as readonly string[]).includes(value);
