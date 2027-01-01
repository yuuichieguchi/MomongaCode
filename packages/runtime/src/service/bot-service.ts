import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import type { Clock, FileSystem, KernelLockMechanism, Random } from '@momonga/foundation';
import { hostPaths, systemRandom, uuidv7 } from '@momonga/foundation';
import {
  BOT_AUTO_PAUSE_FAILURE_THRESHOLD,
  BOT_DEFAULT_APPROVAL_TIMEOUT_HOURS,
  BOT_DEFAULT_MAX_HANDOFF_HOPS,
  BOT_DEFAULT_OVERLAP_POLICY,
  BOT_DEFAULT_PERMISSION_MODE,
  BOT_MAX_INBOX_ITEMS,
  BOT_MAX_RUN_RECORDS,
  BOT_WEBHOOK_SLUG_PATTERN,
  defaultBotWorktreeMode,
  isBotOverlapPolicy,
  isBotPermissionMode,
  isBotRole,
  isBotWorktreeMode,
} from '@momonga/protocol';
import type {
  BotCreateRequest,
  BotHandoffRequest,
  BotInboxItem,
  BotInboxResolveDecision,
  BotRecord,
  BotRoutineCreateRequest,
  BotRoutineMutationResponse,
  BotRoutineRecord,
  BotRoutineUpdateRequest,
  BotRunRecord,
  BotStatusSnapshot,
  BotTrigger,
  BotTriggerRequest,
  BotTriggerResponse,
  BotUpdateRequest,
  BotWebhookTriggerResponse,
  WorktreeActionRequest,
  WorktreeActionResponse,
} from '@momonga/protocol';
import { computeNextFireAt, evaluateMissedSchedule, previewNextFireTimes, validateBotSchedule } from './bot-cron.ts';
import {
  botMemoryFileOf,
  hashWebhookToken,
  loadBotMemory,
  loadBotState,
  saveBotMemory,
  saveBotState,
  tokenHintOf,
} from './bot-store.ts';
import type { BotWebhookTokenEntry, PersistedBotState } from './bot-store.ts';
import { conflict, invalidRequest, notFound } from './errors.ts';
import type { ServiceTimers } from './timers.ts';

export type BotExecutionResult = {
  readonly status: 'completed' | 'failed' | 'cancelled';
  readonly summary?: string;
  readonly error?: string;
  readonly costUsd?: number;
  readonly sessionId?: string;
  readonly runtimeRunId?: string;
  readonly worktreePath?: string;
  readonly diffSummary?: string;
};

export type BotExecutionHooks = {
  readonly onApprovalRequested: (approval: {
    readonly approvalId: string;
    readonly tool: string;
    readonly summary: string;
  }) => Promise<void>;
  readonly onRunStarted: (info: {
    readonly sessionId?: string;
    readonly runtimeRunId?: string;
    readonly worktreePath?: string;
  }) => void;
};

export type BotRunnerPort = {
  run(
    input: {
      readonly bot: BotRecord;
      readonly run: BotRunRecord;
      readonly memory: string;
      readonly worktreePath?: string;
      readonly maxCostUsd?: number;
      readonly signal: AbortSignal;
    },
    hooks: BotExecutionHooks,
  ): Promise<BotExecutionResult>;
  resolveApproval(
    input: {
      readonly bot: BotRecord;
      readonly item: BotInboxItem;
      readonly decision: BotInboxResolveDecision | 'expired';
    },
    signal: AbortSignal,
  ): Promise<void>;
  cancelRun?(runtimeRunId: string, signal: AbortSignal): Promise<void>;
};

export type BotWorktreePort = {
  manageWorktree(cwd: string, request: WorktreeActionRequest, signal: AbortSignal): Promise<WorktreeActionResponse>;
};

export type BotGitHeadPort = {
  readRefOid(cwd: string, ref: string, signal: AbortSignal): Promise<string | undefined>;
};

export type BotServiceOptions = {
  readonly files: FileSystem;
  readonly home: string;
  readonly clock: Clock;
  readonly timers: ServiceTimers;
  readonly lock: KernelLockMechanism;
  readonly protectedRootAreas?: readonly string[];
  readonly random?: Random;
  readonly runner?: BotRunnerPort;
  readonly worktree?: BotWorktreePort;
  readonly gitHead?: BotGitHeadPort;
  readonly tickIntervalMs?: number;
  readonly onError?: (error: unknown) => void;
  readonly onChange?: (snapshot: BotStatusSnapshot) => void;
};

export type BotService = {
  start(): Promise<void>;
  stop(): Promise<void>;
  tick(signal?: AbortSignal): Promise<void>;
  snapshot(): BotStatusSnapshot;
  subscribe(listener: (snapshot: BotStatusSnapshot) => void): () => void;
  activeContextFor(sessionId: string, runtimeRunId: string): { readonly botId?: string; readonly hopCount?: number } | undefined;
  listBots(): readonly BotRecord[];
  getBot(botIdOrName: string): BotRecord | undefined;
  createBot(request: BotCreateRequest, signal: AbortSignal): Promise<BotRecord>;
  updateBot(botIdOrName: string, request: BotUpdateRequest, signal: AbortSignal): Promise<BotRecord>;
  deleteBot(botIdOrName: string, signal: AbortSignal): Promise<void>;
  getBotMemory(botIdOrName: string): Promise<string>;
  createRoutine(request: BotRoutineCreateRequest, signal: AbortSignal): Promise<BotRoutineMutationResponse>;
  updateRoutine(routineId: string, request: BotRoutineUpdateRequest, signal: AbortSignal): Promise<BotRoutineMutationResponse>;
  deleteRoutine(routineId: string, signal: AbortSignal): Promise<void>;
  pauseAll(reason?: string, signal?: AbortSignal): Promise<BotStatusSnapshot>;
  resumeAll(signal?: AbortSignal): Promise<BotStatusSnapshot>;
  triggerBot(botIdOrName: string, request: BotTriggerRequest, signal: AbortSignal): Promise<BotTriggerResponse>;
  handoff(request: BotHandoffRequest, signal: AbortSignal): Promise<BotTriggerResponse>;
  triggerWebhook(slug: string, bearerToken: string | undefined, payload: unknown, signal: AbortSignal): Promise<BotWebhookTriggerResponse>;
  listInbox(unreadOnly?: boolean): readonly BotInboxItem[];
  markInboxRead(itemId: string, signal: AbortSignal): Promise<BotInboxItem>;
  resolveInboxApproval(itemId: string, decision: BotInboxResolveDecision, signal: AbortSignal): Promise<BotInboxItem>;
};

const DEFAULT_TICK_INTERVAL_MS = 15_000;
const IGNORED_WATCH_DIRS = new Set(['.git', '.momonga', 'node_modules', '.worktrees', '.momonga-worktrees']);
const MAX_HANDOFF_HOPS_LIMIT = 50;
const MAX_APPROVAL_TIMEOUT_HOURS = 720;

const validateWatchPath = (rawPath: string): void => {
  const trimmed = rawPath.trim();
  if (trimmed === '') {
    throw invalidRequest('file_watch paths must not be empty', 'trigger.paths');
  }
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('~')) {
    throw invalidRequest(`file_watch path "${trimmed}" must be relative to the bot folder`, 'trigger.paths');
  }
  const normalized = trimmed.replaceAll('\\', '/');
  const segments = normalized.split('/').filter((seg) => seg !== '' && seg !== '.');
  if (segments.some((seg) => seg === '..')) {
    throw invalidRequest(`file_watch path "${trimmed}" must not escape the bot folder`, 'trigger.paths');
  }
  if (segments.some((seg) => seg === '.git' || seg === '.momonga')) {
    throw invalidRequest(`file_watch path "${trimmed}" cannot target internal metadata directories`, 'trigger.paths');
  }
};

const assertPositiveFinite = (value: number | undefined, field: string, max?: number): void => {
  if (value === undefined) return;
  if (!Number.isFinite(value) || value <= 0) {
    throw invalidRequest(`${field} must be a positive finite number`, field);
  }
  if (max !== undefined && value > max) {
    throw invalidRequest(`${field} must be <= ${max}`, field);
  }
};

const constantTimeHexEqual = (aHex: string, bHex: string): boolean => {
  const a = Buffer.from(aHex, 'utf8');
  const b = Buffer.from(bHex, 'utf8');
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
};

const todayKey = (nowMs: number): string => new Date(nowMs).toISOString().slice(0, 10);

const sanitizeBotName = (name: string): string => name.trim();

const validateTrigger = (trigger: BotTrigger, existingSlugs: ReadonlySet<string>, ownSlug?: string): void => {
  if (trigger.kind === 'schedule') {
    try {
      validateBotSchedule(trigger.schedule);
    } catch (error) {
      throw invalidRequest(error instanceof Error ? error.message : String(error), 'trigger.schedule');
    }
    return;
  }
  if (trigger.kind === 'webhook') {
    if (!BOT_WEBHOOK_SLUG_PATTERN.test(trigger.pathSlug)) {
      throw invalidRequest(
        'webhook pathSlug must be 2-64 chars of lowercase letters, digits, hyphens, or underscores',
        'trigger.pathSlug',
      );
    }
    if (trigger.pathSlug !== ownSlug && existingSlugs.has(trigger.pathSlug)) {
      throw conflict('guideline_conflict', `webhook slug "${trigger.pathSlug}" is already in use`);
    }
    return;
  }
  if (trigger.kind === 'file_watch') {
    if (trigger.paths.length === 0) {
      throw invalidRequest('file_watch trigger requires at least one path', 'trigger.paths');
    }
    for (const entry of trigger.paths) {
      validateWatchPath(entry);
    }
  }
};

type QueuedTrigger = {
  readonly queuedRunId?: string;
  readonly routineId?: string;
  readonly routineName?: string;
  readonly triggerKind: BotTrigger['kind'];
  readonly prompt: string;
  readonly hopCount: number;
  readonly fromBotId?: string;
};

type ActiveRunHandle = {
  readonly runId: string;
  readonly controller: AbortController;
  promise: Promise<void>;
  runtimeRunId?: string;
};

export const createBotService = (options: BotServiceOptions): BotService => {
  const random = options.random ?? systemRandom;
  const tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
  const onError = options.onError ?? (() => undefined);

  let state: PersistedBotState = {
    version: 1,
    pausedAll: false,
    bots: [],
    routines: [],
    runs: [],
    inbox: [],
    webhookTokens: [],
  };
  let loaded = false;
  let started = false;
  let stopped = false;
  let lifecycleEpoch = 0;
  let tickTimer: unknown;
  let ticking = false;
  let persistChain: Promise<void> = Promise.resolve();
  const subscribers = new Set<(snapshot: BotStatusSnapshot) => void>();

  const activeRuns = new Map<string, ActiveRunHandle>();
  const queuedByBot = new Map<string, QueuedTrigger>();
  const fileSnapshots = new Map<string, string>();
  const filePendingChange = new Map<string, { signature: string; detectedAtMs: number }>();
  const gitSnapshots = new Map<string, string>();

  const nowMs = (): number => options.clock.now();
  const nowIso = (): string => new Date(nowMs()).toISOString();

  const resolveCanonicalBotCwd = async (rawCwd: string, signal: AbortSignal): Promise<string> => {
    if (!path.isAbsolute(rawCwd)) {
      throw invalidRequest('bot folder (cwd) must be an absolute path', 'cwd');
    }
    const paths = hostPaths(signal);
    const resolved = await paths.canonicalDirectory(rawCwd);
    if (!resolved.ok) {
      throw invalidRequest(`bot folder (cwd) ${rawCwd} ${resolved.reason}`, 'cwd');
    }
    for (const area of options.protectedRootAreas ?? []) {
      if (await paths.comparableContains(area, resolved.path)) {
        throw invalidRequest(`bot folder (cwd) ${rawCwd} is inside ${area} and cannot be used`, 'cwd');
      }
    }
    return resolved.path;
  };

  const buildSnapshot = (): BotStatusSnapshot => {
    const activeBots = state.pausedAll ? 0 : state.bots.filter((bot) => !bot.paused).length;
    const runningBotRuns = state.runs.filter((run) => run.status === 'running').length;
    const pendingApprovals = state.inbox.filter((item) => item.kind === 'approval' && item.resolution === undefined).length;
    const unreadInbox = state.inbox.filter((item) => !item.read).length;
    return {
      pausedAll: state.pausedAll,
      bots: [...state.bots],
      routines: [...state.routines],
      runs: [...state.runs].reverse(),
      inbox: [...state.inbox].reverse(),
      activeBots,
      runningBotRuns,
      pendingApprovals,
      unreadInbox,
    };
  };

  const notifySubscribers = (): void => {
    const snap = buildSnapshot();
    options.onChange?.(snap);
    for (const listener of subscribers) {
      try {
        listener(snap);
      } catch (error) {
        onError(error);
      }
    }
  };

  const persistAndNotify = async (): Promise<void> => {
    const snapshotState: PersistedBotState = {
      version: 1,
      pausedAll: state.pausedAll,
      bots: [...state.bots],
      routines: [...state.routines],
      runs: [...state.runs],
      inbox: [...state.inbox],
      webhookTokens: [...state.webhookTokens],
    };
    const nextPersist = persistChain
      .catch(() => undefined)
      .then(() => saveBotState(options.files, options.home, snapshotState, options.lock, random));
    persistChain = nextPersist;
    await nextPersist;
    notifySubscribers();
  };

  const ensureLoaded = async (): Promise<void> => {
    if (loaded) return;
    state = await loadBotState(options.files, options.home, {
      random,
      lock: options.lock,
      nowMs,
      onError,
    });
    let reconciled = false;
    const ts = nowIso();
    state.runs = state.runs.map((run) => {
      if (run.status === 'running' || run.status === 'queued') {
        reconciled = true;
        return {
          ...run,
          status: 'failed',
          error: 'Interrupted by daemon restart.',
          finishedAt: ts,
        };
      }
      return run;
    });
    state.bots = state.bots.map((bot) => {
      if (bot.activeRunId === undefined && bot.lastRunStatus !== 'running') return bot;
      reconciled = true;
      const { activeRunId: _ignored, ...rest } = bot;
      return { ...rest, lastRunStatus: 'failed', updatedAt: ts };
    });
    loaded = true;
    if (reconciled) {
      await persistAndNotify();
    }
  };

  const findBot = (botIdOrName: string): BotRecord | undefined => {
    const needle = botIdOrName.trim();
    return state.bots.find((bot) => bot.id === needle || bot.name.toLowerCase() === needle.toLowerCase());
  };

  const requireBot = (botIdOrName: string): BotRecord => {
    const bot = findBot(botIdOrName);
    if (bot === undefined) throw notFound(`no bot found with id or name "${botIdOrName}"`);
    return bot;
  };

  const replaceBot = (updated: BotRecord): void => {
    state.bots = state.bots.map((bot) => (bot.id === updated.id ? updated : bot));
  };

  const replaceRoutine = (updated: BotRoutineRecord): void => {
    state.routines = state.routines.map((routine) => (routine.id === updated.id ? updated : routine));
  };

  const replaceRun = (updated: BotRunRecord): void => {
    state.runs = state.runs.map((run) => (run.id === updated.id ? updated : run));
  };

  const pushRun = (record: BotRunRecord): void => {
    state.runs = [...state.runs, record].slice(-BOT_MAX_RUN_RECORDS);
  };

  const pushInbox = (item: BotInboxItem): void => {
    state.inbox = [...state.inbox, item].slice(-BOT_MAX_INBOX_ITEMS);
  };

  const pushCoalescedAlert = (item: BotInboxItem): void => {
    const alreadyUnread = state.inbox.some(
      (entry) => entry.kind === 'alert' && !entry.read && entry.botId === item.botId && entry.title === item.title,
    );
    if (alreadyUnread) return;
    pushInbox(item);
  };

  const rollDailySpendIfNeeded = (bot: BotRecord, currentNowMs: number): BotRecord => {
    const today = todayKey(currentNowMs);
    if (bot.dailySpendDate === today) return bot;
    const updated: BotRecord = { ...bot, dailySpendUsd: 0, dailySpendDate: today };
    replaceBot(updated);
    return updated;
  };

  const worktreeNameForBot = (bot: BotRecord): string => {
    const slug = bot.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || bot.id.slice(0, 8);
    return `bot-${slug}-${bot.id.slice(0, 6)}`;
  };

  const ensureWorktreeForBot = async (bot: BotRecord, signal: AbortSignal): Promise<string | undefined> => {
    if (bot.worktreeMode !== 'isolated') {
      return undefined;
    }
    if (options.worktree === undefined) {
      throw new Error(
        `Isolated git worktree support is unavailable for bot "${bot.name}". Switch worktreeMode to "shared" or "plan" mode.`,
      );
    }
    if (bot.worktreePath !== undefined && bot.worktreePath.trim() !== '') {
      try {
        await options.files.stat(bot.worktreePath);
        return bot.worktreePath;
      } catch {
        // Recreate below if removed externally.
      }
    }
    let createdPath: string | undefined;
    try {
      const res = await options.worktree.manageWorktree(
        bot.cwd,
        { action: 'create', name: worktreeNameForBot(bot) },
        signal,
      );
      createdPath = res.createdPath ?? res.worktrees.find((wt) => wt.managed && wt.branch?.includes(bot.id.slice(0, 6)))?.path;
    } catch (error) {
      throw new Error(
        `Could not create isolated git worktree in ${bot.cwd}: ${error instanceof Error ? error.message : String(error)}. Initialize a git repository or switch the bot to shared or plan mode.`,
        { cause: error },
      );
    }
    if (createdPath === undefined || createdPath === bot.cwd) {
      throw new Error(
        `Could not isolate a git worktree in ${bot.cwd}. Initialize a git repository or switch the bot to shared or plan mode.`,
      );
    }
    const canonical = await hostPaths(signal).canonicalPath(createdPath).catch(() => createdPath!);
    const latestBot = state.bots.find((b) => b.id === bot.id);
    if (latestBot !== undefined) {
      replaceBot({ ...latestBot, worktreePath: canonical, updatedAt: nowIso() });
    }
    return canonical;
  };

  const recordRoutineOutcome = (routineId: string | undefined, status: BotRunRecord['status'], runId: string, errorText?: string): void => {
    if (routineId === undefined) return;
    const routine = state.routines.find((entry) => entry.id === routineId);
    if (routine === undefined) return;
    const ts = nowIso();
    if (status === 'completed') {
      replaceRoutine({
        ...routine,
        consecutiveFailures: 0,
        lastRunId: runId,
        lastStatus: status,
        updatedAt: ts,
      });
      return;
    }
    if (status === 'failed') {
      const nextFailures = routine.consecutiveFailures + 1;
      const shouldAutoPause = nextFailures >= BOT_AUTO_PAUSE_FAILURE_THRESHOLD;
      replaceRoutine({
        ...routine,
        consecutiveFailures: nextFailures,
        lastRunId: runId,
        lastStatus: status,
        paused: shouldAutoPause ? true : routine.paused,
        ...(shouldAutoPause ? { pausedReason: `auto-paused after ${nextFailures} consecutive failures` } : {}),
        updatedAt: ts,
      });
      if (shouldAutoPause) {
        pushInbox({
          id: uuidv7(),
          botId: routine.botId,
          botName: state.bots.find((b) => b.id === routine.botId)?.name ?? routine.botId,
          routineId: routine.id,
          runId,
          kind: 'alert',
          title: `Routine "${routine.name}" auto-paused`,
          detail: `Paused automatically after ${nextFailures} consecutive failures. Last error: ${errorText ?? 'unknown error'}`,
          read: false,
          createdAt: ts,
        });
      }
      return;
    }
    replaceRoutine({ ...routine, lastRunId: runId, lastStatus: status, updatedAt: ts });
  };

  const startExecution = async (
    botInput: BotRecord,
    trigger: QueuedTrigger,
    outerSignal: AbortSignal,
  ): Promise<BotTriggerResponse> => {
    const bot = rollDailySpendIfNeeded(botInput, nowMs());
    if (bot.maxCostPerDayUsd !== undefined && bot.dailySpendUsd >= bot.maxCostPerDayUsd) {
      const ts = nowIso();
      pushInbox({
        id: uuidv7(),
        botId: bot.id,
        botName: bot.name,
        ...(trigger.routineId === undefined ? {} : { routineId: trigger.routineId }),
        kind: 'alert',
        title: `Daily budget reached for ${bot.name}`,
        detail: `Spent $${bot.dailySpendUsd.toFixed(4)} today (limit $${bot.maxCostPerDayUsd.toFixed(4)}). Run was skipped.`,
        read: false,
        createdAt: ts,
      });
      await persistAndNotify();
      return {
        accepted: false,
        status: 'skipped',
        message: `daily budget reached for bot ${bot.name}`,
      };
    }

    const remainingDayBudget =
      bot.maxCostPerDayUsd === undefined ? undefined : Math.max(0, bot.maxCostPerDayUsd - bot.dailySpendUsd);
    const maxCostUsd =
      bot.maxCostPerRunUsd !== undefined && remainingDayBudget !== undefined
        ? Math.min(bot.maxCostPerRunUsd, remainingDayBudget)
        : (bot.maxCostPerRunUsd ?? remainingDayBudget);

    const runId = trigger.queuedRunId ?? uuidv7();
    const startedAt = nowIso();
    const existingQueued = trigger.queuedRunId === undefined ? undefined : state.runs.find((r) => r.id === trigger.queuedRunId);
    const runRecord: BotRunRecord =
      existingQueued !== undefined
        ? {
            ...existingQueued,
            status: 'running',
            ...(bot.sessionId === undefined ? {} : { sessionId: bot.sessionId }),
            ...(bot.worktreePath === undefined ? {} : { worktreePath: bot.worktreePath }),
            startedAt,
          }
        : {
            id: runId,
            botId: bot.id,
            botName: bot.name,
            ...(trigger.routineId === undefined ? {} : { routineId: trigger.routineId }),
            ...(trigger.routineName === undefined ? {} : { routineName: trigger.routineName }),
            triggerKind: trigger.triggerKind,
            prompt: trigger.prompt,
            ...(bot.sessionId === undefined ? {} : { sessionId: bot.sessionId }),
            ...(bot.worktreePath === undefined ? {} : { worktreePath: bot.worktreePath }),
            status: 'running',
            hopCount: trigger.hopCount,
            ...(trigger.fromBotId === undefined ? {} : { fromBotId: trigger.fromBotId }),
            startedAt,
          };
    const controller = new AbortController();
    const handle: ActiveRunHandle = {
      runId,
      controller,
      promise: Promise.resolve(),
    };
    activeRuns.set(bot.id, handle);

    if (existingQueued !== undefined) {
      replaceRun(runRecord);
    } else {
      pushRun(runRecord);
    }
    replaceBot({ ...bot, activeRunId: runId, lastRunAt: startedAt, lastRunStatus: 'running', updatedAt: startedAt });
    try {
      await persistAndNotify();
    } catch (error) {
      activeRuns.delete(bot.id);
      throw error;
    }

    const runner = options.runner;
    const execute = async (): Promise<void> => {
      try {
        const currentBot = state.bots.find((b) => b.id === bot.id) ?? bot;
        const worktreePath = await ensureWorktreeForBot(currentBot, controller.signal);
        if (worktreePath !== undefined) {
          const currentRun = state.runs.find((r) => r.id === runId);
          if (currentRun !== undefined) {
            replaceRun({ ...currentRun, worktreePath });
          }
        }
        const memory = await loadBotMemory(options.files, options.home, bot.id);
        let result: BotExecutionResult;
        if (runner === undefined) {
          result = {
            status: 'completed',
            summary: `Bot "${bot.name}" recorded run (no runtime runner attached).`,
            ...(worktreePath === undefined ? {} : { worktreePath }),
          };
        } else {
          result = await runner.run(
            {
              bot: state.bots.find((b) => b.id === bot.id) ?? currentBot,
              run: state.runs.find((r) => r.id === runId) ?? runRecord,
              memory,
              ...(worktreePath === undefined ? {} : { worktreePath }),
              ...(maxCostUsd === undefined ? {} : { maxCostUsd }),
              signal: controller.signal,
            },
            {
              onRunStarted: (info) => {
                if (!state.bots.some((b) => b.id === bot.id)) return;
                if (info.runtimeRunId !== undefined) handle.runtimeRunId = info.runtimeRunId;
                const latestRun = state.runs.find((r) => r.id === runId);
                if (latestRun !== undefined) {
                  replaceRun({
                    ...latestRun,
                    ...(info.sessionId === undefined ? {} : { sessionId: info.sessionId }),
                    ...(info.runtimeRunId === undefined ? {} : { runtimeRunId: info.runtimeRunId }),
                    ...(info.worktreePath === undefined ? {} : { worktreePath: info.worktreePath }),
                  });
                }
                const latestBot = state.bots.find((b) => b.id === bot.id);
                if (latestBot !== undefined && info.sessionId !== undefined) {
                  replaceBot({ ...latestBot, sessionId: info.sessionId, updatedAt: nowIso() });
                }
                void persistAndNotify().catch(onError);
              },
              onApprovalRequested: async (approval) => {
                const latestBot = state.bots.find((b) => b.id === bot.id);
                if (latestBot === undefined) return;
                const createdMs = nowMs();
                const expiresAt = new Date(createdMs + latestBot.approvalTimeoutHours * 3_600_000).toISOString();
                pushInbox({
                  id: uuidv7(),
                  botId: latestBot.id,
                  botName: latestBot.name,
                  runId,
                  ...(trigger.routineId === undefined ? {} : { routineId: trigger.routineId }),
                  kind: 'approval',
                  title: `Approval needed: ${approval.tool}`,
                  detail: approval.summary,
                  read: false,
                  createdAt: new Date(createdMs).toISOString(),
                  approvalId: approval.approvalId,
                  approvalTool: approval.tool,
                  approvalSummary: approval.summary,
                  expiresAt,
                  ...(worktreePath === undefined ? {} : { worktreePath }),
                });
                await persistAndNotify();
              },
            },
          );
        }

        if (!state.bots.some((b) => b.id === bot.id)) {
          return;
        }
        const finishedAt = nowIso();
        const latestRun = state.runs.find((r) => r.id === runId) ?? runRecord;
        const finalStatus = controller.signal.aborted ? 'cancelled' : result.status;
        const updatedRun: BotRunRecord = {
          ...latestRun,
          status: finalStatus,
          finishedAt,
          ...(result.summary === undefined ? {} : { summary: result.summary }),
          ...(result.error === undefined ? {} : { error: result.error }),
          ...(result.costUsd === undefined ? {} : { costUsd: result.costUsd }),
          ...(result.sessionId === undefined ? {} : { sessionId: result.sessionId }),
          ...(result.runtimeRunId === undefined ? {} : { runtimeRunId: result.runtimeRunId }),
          ...(result.worktreePath === undefined ? {} : { worktreePath: result.worktreePath }),
          ...(result.diffSummary === undefined ? {} : { diffSummary: result.diffSummary }),
        };
        replaceRun(updatedRun);

        const latestBot = rollDailySpendIfNeeded(state.bots.find((b) => b.id === bot.id) ?? bot, nowMs());
        const nextDailySpend = latestBot.dailySpendUsd + (result.costUsd ?? 0);
        const { activeRunId: _ignoredActiveRun, ...botWithoutActive } = latestBot;
        replaceBot({
          ...botWithoutActive,
          dailySpendUsd: nextDailySpend,
          lastRunStatus: finalStatus,
          ...(result.sessionId === undefined ? {} : { sessionId: result.sessionId }),
          ...(result.worktreePath === undefined ? {} : { worktreePath: result.worktreePath }),
          updatedAt: finishedAt,
        });

        recordRoutineOutcome(trigger.routineId, finalStatus, runId, result.error);

        if (finalStatus === 'completed') {
          pushInbox({
            id: uuidv7(),
            botId: latestBot.id,
            botName: latestBot.name,
            runId,
            ...(trigger.routineId === undefined ? {} : { routineId: trigger.routineId }),
            kind: 'summary',
            title: `${latestBot.name} completed run`,
            detail: result.summary ?? 'Completed with no summary.',
            read: false,
            createdAt: finishedAt,
            ...(result.worktreePath === undefined ? {} : { worktreePath: result.worktreePath }),
            ...(result.diffSummary === undefined ? {} : { diffSummary: result.diffSummary }),
          });
        } else if (finalStatus === 'failed') {
          pushInbox({
            id: uuidv7(),
            botId: latestBot.id,
            botName: latestBot.name,
            runId,
            ...(trigger.routineId === undefined ? {} : { routineId: trigger.routineId }),
            kind: 'error',
            title: `${latestBot.name} run failed`,
            detail: result.error ?? 'Unknown error',
            read: false,
            createdAt: finishedAt,
          });
        }
        if (activeRuns.get(bot.id) === handle) activeRuns.delete(bot.id);
        await persistAndNotify();
      } catch (error) {
        if (!state.bots.some((b) => b.id === bot.id)) {
          return;
        }
        const finishedAt = nowIso();
        const message = error instanceof Error ? error.message : String(error);
        const finalStatus = controller.signal.aborted ? 'cancelled' : 'failed';
        const latestRun = state.runs.find((r) => r.id === runId) ?? runRecord;
        replaceRun({ ...latestRun, status: finalStatus, finishedAt, error: message });
        const latestBot = state.bots.find((b) => b.id === bot.id) ?? bot;
        const { activeRunId: _ignoredActiveRun, ...botWithoutActive } = latestBot;
        replaceBot({ ...botWithoutActive, lastRunStatus: finalStatus, updatedAt: finishedAt });
        recordRoutineOutcome(trigger.routineId, finalStatus, runId, message);
        if (finalStatus === 'failed') {
          pushInbox({
            id: uuidv7(),
            botId: latestBot.id,
            botName: latestBot.name,
            runId,
            ...(trigger.routineId === undefined ? {} : { routineId: trigger.routineId }),
            kind: 'error',
            title: `${latestBot.name} run failed`,
            detail: message,
            read: false,
            createdAt: finishedAt,
          });
        }
        if (activeRuns.get(bot.id) === handle) activeRuns.delete(bot.id);
        await persistAndNotify();
      } finally {
        if (activeRuns.get(bot.id) === handle) activeRuns.delete(bot.id);
        const queued = queuedByBot.get(bot.id);
        if (queued !== undefined && !stopped && !state.pausedAll) {
          queuedByBot.delete(bot.id);
          const refreshedBot = state.bots.find((b) => b.id === bot.id);
          if (refreshedBot !== undefined && !refreshedBot.paused) {
            void startExecution(refreshedBot, queued, outerSignal).catch(onError);
          }
        }
      }
    };

    handle.promise = execute();
    return {
      accepted: true,
      status: 'running',
      run: runRecord,
      message: `started run ${runId} for bot ${bot.name}`,
    };
  };

  const dispatchTrigger = async (
    bot: BotRecord,
    trigger: QueuedTrigger,
    signal: AbortSignal,
  ): Promise<BotTriggerResponse> => {
    if (state.pausedAll) {
      return { accepted: false, status: 'skipped', message: 'all bots are paused' };
    }
    if (bot.paused) {
      return { accepted: false, status: 'skipped', message: `bot ${bot.name} is paused` };
    }
    if (activeRuns.has(bot.id)) {
      if (bot.overlapPolicy === 'queue_one' && !queuedByBot.has(bot.id)) {
        const queuedRunId = uuidv7();
        queuedByBot.set(bot.id, { ...trigger, queuedRunId });
        const queuedRecord: BotRunRecord = {
          id: queuedRunId,
          botId: bot.id,
          botName: bot.name,
          ...(trigger.routineId === undefined ? {} : { routineId: trigger.routineId }),
          ...(trigger.routineName === undefined ? {} : { routineName: trigger.routineName }),
          triggerKind: trigger.triggerKind,
          prompt: trigger.prompt,
          status: 'queued',
          hopCount: trigger.hopCount,
          ...(trigger.fromBotId === undefined ? {} : { fromBotId: trigger.fromBotId }),
          startedAt: nowIso(),
        };
        pushRun(queuedRecord);
        await persistAndNotify();
        return {
          accepted: true,
          status: 'queued',
          run: queuedRecord,
          message: `bot ${bot.name} is busy; queued one follow-up run`,
        };
      }
      const skippedRecord: BotRunRecord = {
        id: uuidv7(),
        botId: bot.id,
        botName: bot.name,
        ...(trigger.routineId === undefined ? {} : { routineId: trigger.routineId }),
        ...(trigger.routineName === undefined ? {} : { routineName: trigger.routineName }),
        triggerKind: trigger.triggerKind,
        prompt: trigger.prompt,
        status: 'skipped',
        summary: `Skipped because bot ${bot.name} already has an active run (${bot.overlapPolicy}).`,
        hopCount: trigger.hopCount,
        ...(trigger.fromBotId === undefined ? {} : { fromBotId: trigger.fromBotId }),
        startedAt: nowIso(),
        finishedAt: nowIso(),
      };
      pushRun(skippedRecord);
      await persistAndNotify();
      return {
        accepted: false,
        status: 'skipped',
        run: skippedRecord,
        message: `skipped: bot ${bot.name} already has an active run`,
      };
    }
    return startExecution(bot, trigger, signal);
  };

  const computeFileSignature = async (cwd: string, watchPaths: readonly string[], excludePath?: string): Promise<string> => {
    const entries: string[] = [];
    const normalizedExclude = excludePath === undefined ? undefined : path.resolve(excludePath);
    const visit = async (target: string, depth: number): Promise<void> => {
      if (depth > 4) return;
      if (normalizedExclude !== undefined) {
        const resolvedTarget = path.resolve(target);
        if (resolvedTarget === normalizedExclude || resolvedTarget.startsWith(`${normalizedExclude}${path.sep}`)) {
          return;
        }
      }
      try {
        const stat = await options.files.stat(target);
        if (!stat.isDirectory()) {
          entries.push(`${path.relative(cwd, target)}:${stat.size}:${Math.floor(stat.mtimeMs)}`);
          return;
        }
        const dirents = await options.files.readdirEntries(target);
        for (const dirent of dirents) {
          if (IGNORED_WATCH_DIRS.has(dirent.name)) continue;
          await visit(path.join(target, dirent.name), depth + 1);
        }
      } catch {
        // Missing watched path is non-fatal.
      }
    };
    for (const rel of watchPaths) {
      const full = path.isAbsolute(rel) ? rel : path.join(cwd, rel);
      await visit(full, 0);
    }
    entries.sort();
    return entries.join('|');
  };

  const sweepExpiredApprovals = async (currentNowMs: number, signal: AbortSignal): Promise<boolean> => {
    let changed = false;
    for (const item of state.inbox) {
      if (item.kind !== 'approval' || item.resolution !== undefined || item.expiresAt === undefined) continue;
      if (Date.parse(item.expiresAt) > currentNowMs) continue;
      const resolvedAt = new Date(currentNowMs).toISOString();
      state.inbox = state.inbox.map((entry) =>
        entry.id === item.id ? { ...entry, resolution: 'expired', resolvedAt, read: false } : entry,
      );
      pushInbox({
        id: uuidv7(),
        botId: item.botId,
        botName: item.botName,
        ...(item.runId === undefined ? {} : { runId: item.runId }),
        ...(item.routineId === undefined ? {} : { routineId: item.routineId }),
        kind: 'alert',
        title: `Approval expired: ${item.approvalTool ?? item.title}`,
        detail: `Automatically denied after expiring at ${item.expiresAt}.`,
        read: false,
        createdAt: resolvedAt,
      });
      const bot = state.bots.find((b) => b.id === item.botId);
      if (bot !== undefined && options.runner !== undefined) {
        await options.runner.resolveApproval({ bot, item, decision: 'expired' }, signal).catch(onError);
      }
      changed = true;
    }
    return changed;
  };

  const tick = async (signal: AbortSignal = new AbortController().signal): Promise<void> => {
    await ensureLoaded();
    if (ticking || stopped) return;
    ticking = true;
    try {
      const currentNowMs = nowMs();
      const expiredChanged = await sweepExpiredApprovals(currentNowMs, signal);
      if (state.pausedAll) {
        if (expiredChanged) await persistAndNotify();
        return;
      }

      let stateDirty = expiredChanged;
      for (const routine of [...state.routines]) {
        if (!routine.enabled || routine.paused) continue;
        const bot = state.bots.find((b) => b.id === routine.botId);
        if (bot === undefined || bot.paused) continue;

        if (routine.trigger.kind === 'schedule') {
          const nextFireMs =
            routine.nextFireAt === undefined
              ? computeNextFireAt(routine.trigger.schedule, currentNowMs)
              : Date.parse(routine.nextFireAt);
          if (nextFireMs === undefined) continue;
          if (routine.nextFireAt === undefined) {
            replaceRoutine({ ...routine, nextFireAt: new Date(nextFireMs).toISOString() });
            stateDirty = true;
            continue;
          }
          const lastFireMs = routine.lastFireAt === undefined ? undefined : Date.parse(routine.lastFireAt);
          const evaluated = evaluateMissedSchedule(
            routine.trigger.schedule,
            routine.trigger.missedPolicy,
            lastFireMs,
            nextFireMs,
            currentNowMs,
          );
          if (evaluated.fireNow) {
            const ts = new Date(currentNowMs).toISOString();
            const { nextFireAt: _oldNext, ...routineBase } = routine;
            replaceRoutine({
              ...routineBase,
              lastFireAt: ts,
              ...(evaluated.nextFireAt === undefined ? {} : { nextFireAt: new Date(evaluated.nextFireAt).toISOString() }),
              ...(evaluated.nextFireAt === undefined && routine.trigger.schedule.mode === 'at' ? { enabled: false } : {}),
              updatedAt: ts,
            });
            stateDirty = true;
            await dispatchTrigger(
              bot,
              {
                routineId: routine.id,
                routineName: routine.name,
                triggerKind: 'schedule',
                prompt: routine.prompt,
                hopCount: 0,
              },
              signal,
            );
          } else if (evaluated.nextFireAt !== nextFireMs) {
            const { nextFireAt: _oldNext, ...routineBase } = routine;
            replaceRoutine({
              ...routineBase,
              ...(evaluated.nextFireAt === undefined ? { enabled: false } : { nextFireAt: new Date(evaluated.nextFireAt).toISOString() }),
              updatedAt: new Date(currentNowMs).toISOString(),
            });
            stateDirty = true;
          }
        } else if (routine.trigger.kind === 'file_watch') {
          const sig = await computeFileSignature(bot.cwd, routine.trigger.paths, bot.worktreePath);
          const previous = fileSnapshots.get(routine.id);
          if (previous === undefined) {
            fileSnapshots.set(routine.id, sig);
            continue;
          }
          const debounceMs = routine.trigger.debounceMs ?? 0;
          if (sig === previous) {
            filePendingChange.delete(routine.id);
          } else {
            const pending = filePendingChange.get(routine.id);
            if (pending === undefined || pending.signature !== sig) {
              filePendingChange.set(routine.id, { signature: sig, detectedAtMs: currentNowMs });
            }
            const readyMs = (filePendingChange.get(routine.id)?.detectedAtMs ?? currentNowMs) + debounceMs;
            if (currentNowMs >= readyMs) {
              fileSnapshots.set(routine.id, sig);
              filePendingChange.delete(routine.id);
              const ts = new Date(currentNowMs).toISOString();
              replaceRoutine({ ...routine, lastFireAt: ts, updatedAt: ts });
              stateDirty = true;
              await dispatchTrigger(
                bot,
                {
                  routineId: routine.id,
                  routineName: routine.name,
                  triggerKind: 'file_watch',
                  prompt: routine.prompt,
                  hopCount: 0,
                },
                signal,
              );
            }
          }
        } else if (routine.trigger.kind === 'git_watch' && options.gitHead !== undefined) {
          const refs = routine.trigger.refs && routine.trigger.refs.length > 0 ? routine.trigger.refs : ['HEAD'];
          const oids: string[] = [];
          for (const ref of refs) {
            const oid = await options.gitHead.readRefOid(bot.cwd, ref, signal).catch(() => undefined);
            oids.push(`${ref}:${oid ?? ''}`);
          }
          const sig = oids.join('|');
          const previous = gitSnapshots.get(routine.id);
          if (previous === undefined) {
            gitSnapshots.set(routine.id, sig);
            continue;
          }
          if (sig !== previous) {
            gitSnapshots.set(routine.id, sig);
            const ts = new Date(currentNowMs).toISOString();
            replaceRoutine({ ...routine, lastFireAt: ts, updatedAt: ts });
            stateDirty = true;
            await dispatchTrigger(
              bot,
              {
                routineId: routine.id,
                routineName: routine.name,
                triggerKind: 'git_watch',
                prompt: `${routine.prompt}\n\n(Triggered by git ref change: ${sig})`,
                hopCount: 0,
              },
              signal,
            );
          }
        }
      }

      if (stateDirty) await persistAndNotify();
    } finally {
      ticking = false;
    }
  };

  const scheduleNextTick = (epoch: number): void => {
    if (stopped || epoch !== lifecycleEpoch) return;
    if (tickTimer !== undefined) {
      options.timers.clearTimeout(tickTimer);
      tickTimer = undefined;
    }
    tickTimer = options.timers.setTimeout(() => {
      tickTimer = undefined;
      if (stopped || epoch !== lifecycleEpoch) return;
      void tick()
        .catch(onError)
        .finally(() => scheduleNextTick(epoch));
    }, tickIntervalMs);
  };

  const webhookSlugs = (): Set<string> => new Set(state.webhookTokens.map((entry) => entry.slug));

  return {
    start: async () => {
      if (started) return;
      started = true;
      stopped = false;
      const epoch = ++lifecycleEpoch;
      await ensureLoaded();
      if (stopped || epoch !== lifecycleEpoch) return;
      scheduleNextTick(epoch);
    },

    stop: async () => {
      stopped = true;
      started = false;
      lifecycleEpoch += 1;
      if (tickTimer !== undefined) {
        options.timers.clearTimeout(tickTimer);
        tickTimer = undefined;
      }
      queuedByBot.clear();
      const ts = nowIso();
      let cancelledQueued = false;
      state.runs = state.runs.map((run) => {
        if (run.status === 'queued') {
          cancelledQueued = true;
          return { ...run, status: 'cancelled', finishedAt: ts, summary: 'Cancelled during daemon shutdown.' };
        }
        return run;
      });
      for (const handle of activeRuns.values()) {
        handle.controller.abort();
      }
      await Promise.allSettled([...activeRuns.values()].map((h) => h.promise));
      if (cancelledQueued) {
        await persistAndNotify().catch(onError);
      }
      await persistChain.catch(() => undefined);
    },

    tick,

    snapshot: () => buildSnapshot(),

    subscribe: (listener) => {
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },

    activeContextFor: (sessionId, runtimeRunId) => {
      const running = state.runs.find((r) => r.status === 'running' && r.runtimeRunId === runtimeRunId);
      if (running !== undefined) {
        return { botId: running.botId, hopCount: running.hopCount };
      }
      const bot = state.bots.find((b) => b.sessionId === sessionId);
      if (bot !== undefined) {
        return { botId: bot.id, hopCount: 0 };
      }
      return undefined;
    },

    listBots: () => [...state.bots],

    getBot: (botIdOrName) => findBot(botIdOrName),

    createBot: async (request, signal) => {
      await ensureLoaded();
      const name = sanitizeBotName(request.name);
      if (name === '') throw invalidRequest('bot name is required', 'name');
      if (state.bots.some((b) => b.name.toLowerCase() === name.toLowerCase())) {
        throw conflict('guideline_conflict', `a bot named "${name}" already exists`);
      }
      if (request.role !== undefined && !isBotRole(request.role)) {
        throw invalidRequest(`invalid bot role "${String(request.role)}"`, 'role');
      }
      if (request.permissionMode !== undefined && !isBotPermissionMode(request.permissionMode)) {
        throw invalidRequest(`invalid permissionMode "${String(request.permissionMode)}"`, 'permissionMode');
      }
      if (request.worktreeMode !== undefined && !isBotWorktreeMode(request.worktreeMode)) {
        throw invalidRequest(`invalid worktreeMode "${String(request.worktreeMode)}"`, 'worktreeMode');
      }
      if (request.overlapPolicy !== undefined && !isBotOverlapPolicy(request.overlapPolicy)) {
        throw invalidRequest(`invalid overlapPolicy "${String(request.overlapPolicy)}"`, 'overlapPolicy');
      }
      assertPositiveFinite(request.maxCostPerRunUsd, 'maxCostPerRunUsd');
      assertPositiveFinite(request.maxCostPerDayUsd, 'maxCostPerDayUsd');
      assertPositiveFinite(request.maxHandoffHops, 'maxHandoffHops', MAX_HANDOFF_HOPS_LIMIT);
      assertPositiveFinite(request.approvalTimeoutHours, 'approvalTimeoutHours', MAX_APPROVAL_TIMEOUT_HOURS);

      const canonicalCwd = await resolveCanonicalBotCwd(request.cwd, signal);
      const permissionMode = request.permissionMode ?? BOT_DEFAULT_PERMISSION_MODE;
      const worktreeMode = request.worktreeMode ?? defaultBotWorktreeMode(permissionMode);
      const ts = nowIso();
      const id = uuidv7();
      const record: BotRecord = {
        id,
        name,
        role: request.role ?? 'specialist',
        description: request.description ?? '',
        instructions: request.instructions ?? '',
        cwd: canonicalCwd,
        ...(request.model === undefined ? {} : { model: request.model }),
        permissionMode,
        ...(request.allowUnsafeBypass === true ? { allowUnsafeBypass: true } : {}),
        worktreeMode,
        overlapPolicy: request.overlapPolicy ?? BOT_DEFAULT_OVERLAP_POLICY,
        skills: [...(request.skills ?? [])],
        mcpServers: [...(request.mcpServers ?? [])],
        ...(request.maxCostPerRunUsd === undefined ? {} : { maxCostPerRunUsd: request.maxCostPerRunUsd }),
        ...(request.maxCostPerDayUsd === undefined ? {} : { maxCostPerDayUsd: request.maxCostPerDayUsd }),
        maxHandoffHops: request.maxHandoffHops ?? BOT_DEFAULT_MAX_HANDOFF_HOPS,
        approvalTimeoutHours: request.approvalTimeoutHours ?? BOT_DEFAULT_APPROVAL_TIMEOUT_HOURS,
        paused: request.paused === true,
        dailySpendUsd: 0,
        dailySpendDate: todayKey(nowMs()),
        createdAt: ts,
        updatedAt: ts,
      };
      state.bots = [...state.bots, record];
      if (request.memory !== undefined) {
        await saveBotMemory(options.files, options.home, id, request.memory, options.lock, random);
      }
      await persistAndNotify();
      return record;
    },

    updateBot: async (botIdOrName, request, signal) => {
      await ensureLoaded();
      const existing = requireBot(botIdOrName);
      const nextName = request.name === undefined ? existing.name : sanitizeBotName(request.name);
      if (nextName === '') throw invalidRequest('bot name cannot be empty', 'name');
      if (
        nextName.toLowerCase() !== existing.name.toLowerCase() &&
        state.bots.some((b) => b.name.toLowerCase() === nextName.toLowerCase())
      ) {
        throw conflict('guideline_conflict', `a bot named "${nextName}" already exists`);
      }
      if (request.role !== undefined && !isBotRole(request.role)) {
        throw invalidRequest(`invalid bot role "${String(request.role)}"`, 'role');
      }
      if (request.permissionMode !== undefined && !isBotPermissionMode(request.permissionMode)) {
        throw invalidRequest(`invalid permissionMode "${String(request.permissionMode)}"`, 'permissionMode');
      }
      if (request.worktreeMode !== undefined && !isBotWorktreeMode(request.worktreeMode)) {
        throw invalidRequest(`invalid worktreeMode "${String(request.worktreeMode)}"`, 'worktreeMode');
      }
      if (request.overlapPolicy !== undefined && !isBotOverlapPolicy(request.overlapPolicy)) {
        throw invalidRequest(`invalid overlapPolicy "${String(request.overlapPolicy)}"`, 'overlapPolicy');
      }
      if (request.maxCostPerRunUsd !== null) assertPositiveFinite(request.maxCostPerRunUsd, 'maxCostPerRunUsd');
      if (request.maxCostPerDayUsd !== null) assertPositiveFinite(request.maxCostPerDayUsd, 'maxCostPerDayUsd');
      assertPositiveFinite(request.maxHandoffHops, 'maxHandoffHops', MAX_HANDOFF_HOPS_LIMIT);
      assertPositiveFinite(request.approvalTimeoutHours, 'approvalTimeoutHours', MAX_APPROVAL_TIMEOUT_HOURS);

      const nextCwd = request.cwd === undefined ? existing.cwd : await resolveCanonicalBotCwd(request.cwd, signal);
      const nextWorktreeMode = request.worktreeMode ?? existing.worktreeMode;
      const nextBypass = request.allowUnsafeBypass ?? existing.allowUnsafeBypass;
      const cwdChanged = nextCwd !== existing.cwd;
      const worktreeModeChanged = nextWorktreeMode !== existing.worktreeMode;
      const bypassChanged = nextBypass !== existing.allowUnsafeBypass;

      const nextModel = request.model === null ? undefined : (request.model ?? existing.model);
      const nextRunBudget = request.maxCostPerRunUsd === null ? undefined : (request.maxCostPerRunUsd ?? existing.maxCostPerRunUsd);
      const nextDayBudget = request.maxCostPerDayUsd === null ? undefined : (request.maxCostPerDayUsd ?? existing.maxCostPerDayUsd);
      const nextPausedReason = request.pausedReason === null ? undefined : (request.pausedReason ?? existing.pausedReason);

      const {
        model: _oldModel,
        maxCostPerRunUsd: _oldRunBudget,
        maxCostPerDayUsd: _oldDayBudget,
        pausedReason: _oldPausedReason,
        allowUnsafeBypass: _oldBypass,
        worktreePath: _oldWorktreePath,
        sessionId: _oldSessionId,
        ...existingBase
      } = existing;
      const keepWorktree = !cwdChanged && !worktreeModeChanged && existing.worktreePath !== undefined;
      const keepSession = !cwdChanged && !worktreeModeChanged && !bypassChanged && existing.sessionId !== undefined;
      const updated: BotRecord = {
        ...existingBase,
        name: nextName,
        role: request.role ?? existing.role,
        description: request.description ?? existing.description,
        instructions: request.instructions ?? existing.instructions,
        cwd: nextCwd,
        ...(nextModel === undefined ? {} : { model: nextModel }),
        permissionMode: request.permissionMode ?? existing.permissionMode,
        ...(nextBypass === undefined ? {} : { allowUnsafeBypass: nextBypass }),
        worktreeMode: nextWorktreeMode,
        overlapPolicy: request.overlapPolicy ?? existing.overlapPolicy,
        skills: request.skills === undefined ? existing.skills : [...request.skills],
        mcpServers: request.mcpServers === undefined ? existing.mcpServers : [...request.mcpServers],
        ...(nextRunBudget === undefined ? {} : { maxCostPerRunUsd: nextRunBudget }),
        ...(nextDayBudget === undefined ? {} : { maxCostPerDayUsd: nextDayBudget }),
        maxHandoffHops: request.maxHandoffHops ?? existing.maxHandoffHops,
        approvalTimeoutHours: request.approvalTimeoutHours ?? existing.approvalTimeoutHours,
        paused: request.paused ?? existing.paused,
        ...(nextPausedReason === undefined ? {} : { pausedReason: nextPausedReason }),
        ...(keepWorktree ? { worktreePath: existing.worktreePath } : {}),
        ...(keepSession ? { sessionId: existing.sessionId } : {}),
        updatedAt: nowIso(),
      };
      replaceBot(updated);
      if (request.memory !== undefined) {
        await saveBotMemory(options.files, options.home, existing.id, request.memory, options.lock, random);
      }
      await persistAndNotify();
      return updated;
    },

    deleteBot: async (botIdOrName, signal) => {
      await ensureLoaded();
      const existing = requireBot(botIdOrName);
      const active = activeRuns.get(existing.id);
      if (active !== undefined) {
        active.controller.abort();
        if (active.runtimeRunId !== undefined && options.runner?.cancelRun !== undefined) {
          await options.runner.cancelRun(active.runtimeRunId, signal).catch(onError);
        }
      }
      queuedByBot.delete(existing.id);
      const removedRoutineIds = new Set(state.routines.filter((r) => r.botId === existing.id).map((r) => r.id));
      for (const rid of removedRoutineIds) {
        fileSnapshots.delete(rid);
        filePendingChange.delete(rid);
        gitSnapshots.delete(rid);
      }
      state.bots = state.bots.filter((b) => b.id !== existing.id);
      state.routines = state.routines.filter((r) => r.botId !== existing.id);
      state.runs = state.runs.filter((r) => r.botId !== existing.id);
      state.inbox = state.inbox.filter((item) => item.botId !== existing.id);
      state.webhookTokens = state.webhookTokens.filter((entry) => !removedRoutineIds.has(entry.routineId));
      await options.files.rm(botMemoryFileOf(options.home, existing.id)).catch(() => undefined);
      if (existing.worktreePath !== undefined && options.worktree !== undefined) {
        await options.worktree
          .manageWorktree(existing.cwd, { action: 'remove', name: worktreeNameForBot(existing) }, signal)
          .catch(() => undefined);
      }
      await persistAndNotify();
    },

    getBotMemory: async (botIdOrName) => {
      await ensureLoaded();
      const bot = requireBot(botIdOrName);
      return loadBotMemory(options.files, options.home, bot.id);
    },

    createRoutine: async (request, _signal) => {
      await ensureLoaded();
      const bot = requireBot(request.botId);
      const name = request.name.trim();
      if (name === '') throw invalidRequest('routine name is required', 'name');
      if (request.prompt.trim() === '') throw invalidRequest('routine prompt is required', 'prompt');
      validateTrigger(request.trigger, webhookSlugs());
      const currentMs = nowMs();
      const ts = new Date(currentMs).toISOString();
      const nextFirePreviews =
        request.trigger.kind === 'schedule' ? previewNextFireTimes(request.trigger.schedule, currentMs, 3) : [];
      let rawWebhookToken: string | undefined;
      let storedTrigger = request.trigger;
      if (request.trigger.kind === 'webhook') {
        rawWebhookToken = `mbg_${random.hex(24)}`;
        storedTrigger = { ...request.trigger, tokenHint: tokenHintOf(rawWebhookToken) };
      }
      const routine: BotRoutineRecord = {
        id: uuidv7(),
        botId: bot.id,
        name,
        prompt: request.prompt,
        trigger: storedTrigger,
        enabled: request.enabled ?? true,
        paused: false,
        consecutiveFailures: 0,
        ...(nextFirePreviews[0] === undefined ? {} : { nextFireAt: nextFirePreviews[0] }),
        createdAt: ts,
        updatedAt: ts,
      };
      if (request.dryRun === true) {
        return {
          routine,
          dryRun: true,
          nextFirePreviews,
        };
      }
      state.routines = [...state.routines, routine];
      if (request.trigger.kind === 'webhook' && rawWebhookToken !== undefined) {
        const entry: BotWebhookTokenEntry = {
          slug: request.trigger.pathSlug,
          routineId: routine.id,
          tokenSha256: hashWebhookToken(rawWebhookToken),
          tokenHint: tokenHintOf(rawWebhookToken),
          createdAt: ts,
        };
        state.webhookTokens = [...state.webhookTokens, entry];
      }
      await persistAndNotify();
      return {
        routine,
        ...(rawWebhookToken === undefined ? {} : { webhookToken: rawWebhookToken }),
        nextFirePreviews,
      };
    },

    updateRoutine: async (routineId, request, _signal) => {
      await ensureLoaded();
      const existing = state.routines.find((entry) => entry.id === routineId);
      if (existing === undefined) throw notFound(`no routine found with id "${routineId}"`);
      if (request.name !== undefined && request.name.trim() === '') {
        throw invalidRequest('routine name cannot be empty', 'name');
      }
      if (request.prompt !== undefined && request.prompt.trim() === '') {
        throw invalidRequest('routine prompt cannot be empty', 'prompt');
      }
      const ownSlug = existing.trigger.kind === 'webhook' ? existing.trigger.pathSlug : undefined;
      let nextTrigger = request.trigger ?? existing.trigger;
      validateTrigger(nextTrigger, webhookSlugs(), ownSlug);
      const currentMs = nowMs();
      const ts = new Date(currentMs).toISOString();
      const nextFirePreviews =
        nextTrigger.kind === 'schedule' ? previewNextFireTimes(nextTrigger.schedule, currentMs, 3) : [];
      let rawWebhookToken: string | undefined;
      if (request.dryRun !== true && request.trigger !== undefined) {
        if (existing.trigger.kind === 'webhook' && nextTrigger.kind !== 'webhook') {
          state.webhookTokens = state.webhookTokens.filter((entry) => entry.routineId !== routineId);
        } else if (existing.trigger.kind !== 'webhook' && nextTrigger.kind === 'webhook') {
          rawWebhookToken = `mbg_${random.hex(24)}`;
          nextTrigger = { ...nextTrigger, tokenHint: tokenHintOf(rawWebhookToken) };
          state.webhookTokens = [
            ...state.webhookTokens.filter((entry) => entry.routineId !== routineId),
            {
              slug: nextTrigger.pathSlug,
              routineId,
              tokenSha256: hashWebhookToken(rawWebhookToken),
              tokenHint: tokenHintOf(rawWebhookToken),
              createdAt: ts,
            },
          ];
        } else if (existing.trigger.kind === 'webhook' && nextTrigger.kind === 'webhook') {
          const prevEntry = state.webhookTokens.find((entry) => entry.routineId === routineId);
          nextTrigger = {
            ...nextTrigger,
            ...(prevEntry === undefined ? {} : { tokenHint: prevEntry.tokenHint }),
          };
          if (prevEntry !== undefined && prevEntry.slug !== nextTrigger.pathSlug) {
            state.webhookTokens = state.webhookTokens.map((entry) =>
              entry.routineId === routineId ? { ...entry, slug: (nextTrigger as Extract<BotTrigger, { kind: 'webhook' }>).pathSlug } : entry,
            );
          }
        }
      }
      const nextPausedReason = request.pausedReason === null ? undefined : (request.pausedReason ?? existing.pausedReason);
      const { pausedReason: _oldPausedReason, nextFireAt: _oldNextFire, ...existingBase } = existing;
      const nextNextFire =
        nextTrigger.kind === 'schedule' ? nextFirePreviews[0] : undefined;
      const updated: BotRoutineRecord = {
        ...existingBase,
        name: request.name === undefined ? existing.name : request.name.trim(),
        prompt: request.prompt ?? existing.prompt,
        trigger: nextTrigger,
        enabled: request.enabled ?? existing.enabled,
        paused: request.paused ?? existing.paused,
        consecutiveFailures: request.paused === false ? 0 : existing.consecutiveFailures,
        ...(request.paused === false || nextPausedReason === undefined ? {} : { pausedReason: nextPausedReason }),
        ...(nextNextFire === undefined ? {} : { nextFireAt: nextNextFire }),
        updatedAt: ts,
      };
      if (request.dryRun === true) {
        return { routine: updated, dryRun: true, nextFirePreviews };
      }
      if (nextTrigger.kind !== 'file_watch') {
        fileSnapshots.delete(routineId);
        filePendingChange.delete(routineId);
      }
      if (nextTrigger.kind !== 'git_watch') {
        gitSnapshots.delete(routineId);
      }
      replaceRoutine(updated);
      await persistAndNotify();
      return {
        routine: updated,
        ...(rawWebhookToken === undefined ? {} : { webhookToken: rawWebhookToken }),
        nextFirePreviews,
      };
    },

    deleteRoutine: async (routineId, _signal) => {
      await ensureLoaded();
      if (!state.routines.some((entry) => entry.id === routineId)) {
        throw notFound(`no routine found with id "${routineId}"`);
      }
      state.routines = state.routines.filter((entry) => entry.id !== routineId);
      state.webhookTokens = state.webhookTokens.filter((entry) => entry.routineId !== routineId);
      fileSnapshots.delete(routineId);
      filePendingChange.delete(routineId);
      gitSnapshots.delete(routineId);
      await persistAndNotify();
    },

    pauseAll: async (reason, signal = new AbortController().signal) => {
      await ensureLoaded();
      state.pausedAll = true;
      queuedByBot.clear();
      const ts = nowIso();
      state.runs = state.runs.map((run) =>
        run.status === 'queued'
          ? { ...run, status: 'cancelled', finishedAt: ts, summary: 'Cancelled by Pause All.' }
          : run,
      );
      for (const handle of activeRuns.values()) {
        handle.controller.abort();
        if (handle.runtimeRunId !== undefined && options.runner?.cancelRun !== undefined) {
          await options.runner.cancelRun(handle.runtimeRunId, signal).catch(onError);
        }
      }
      pushInbox({
        id: uuidv7(),
        botId: 'system',
        botName: 'System',
        kind: 'alert',
        title: 'All bots paused',
        detail: reason ?? 'Emergency pause activated. Active bot runs were cancelled.',
        read: false,
        createdAt: ts,
      });
      await persistAndNotify();
      return buildSnapshot();
    },

    resumeAll: async () => {
      await ensureLoaded();
      state.pausedAll = false;
      pushInbox({
        id: uuidv7(),
        botId: 'system',
        botName: 'System',
        kind: 'alert',
        title: 'Bots resumed',
        detail: 'Global bot scheduling resumed.',
        read: false,
        createdAt: nowIso(),
      });
      await persistAndNotify();
      return buildSnapshot();
    },

    triggerBot: async (botIdOrName, request, signal) => {
      await ensureLoaded();
      const bot = requireBot(botIdOrName);
      const routine =
        request.routineId === undefined ? undefined : state.routines.find((entry) => entry.id === request.routineId);
      const prompt = request.prompt ?? routine?.prompt ?? '';
      if (prompt.trim() === '') {
        throw invalidRequest('a prompt or routineId with a prompt is required', 'prompt');
      }
      if (request.dryRun === true) {
        return {
          accepted: true,
          dryRun: true,
          status: 'dry_run',
          message: `dry-run: would run bot "${bot.name}" in ${bot.worktreeMode} worktree mode (${bot.permissionMode})`,
        };
      }
      return dispatchTrigger(
        bot,
        {
          ...(routine === undefined ? {} : { routineId: routine.id, routineName: routine.name }),
          triggerKind: routine?.trigger.kind ?? 'manual',
          prompt,
          hopCount: request.hopCount ?? 0,
          ...(request.fromBotId === undefined ? {} : { fromBotId: request.fromBotId }),
        },
        signal,
      );
    },

    handoff: async (request, signal) => {
      await ensureLoaded();
      const targetBot = requireBot(request.toBot);
      const handoffRoutines = state.routines.filter((r) => r.botId === targetBot.id && r.trigger.kind === 'handoff');
      if (handoffRoutines.length > 0) {
        const activeHandoffs = handoffRoutines.filter((r) => r.enabled && !r.paused);
        if (activeHandoffs.length === 0) {
          return {
            accepted: false,
            status: 'skipped',
            message: `handoff blocked: handoff routines for "${targetBot.name}" are disabled or paused`,
          };
        }
        const senderBot = request.fromBotId === undefined ? undefined : findBot(request.fromBotId);
        const senderMatches = (allowed: readonly string[]): boolean => {
          if (request.fromBotId === undefined) return false;
          const lowerRaw = request.fromBotId.toLowerCase();
          const lowerName = senderBot?.name.toLowerCase();
          const lowerId = senderBot?.id.toLowerCase();
          return allowed.some((entry) => {
            const needle = entry.trim().toLowerCase();
            return needle === lowerRaw || (lowerName !== undefined && needle === lowerName) || (lowerId !== undefined && needle === lowerId);
          });
        };
        const permitted = activeHandoffs.some((r) => {
          if (r.trigger.kind !== 'handoff') return false;
          const allowed = r.trigger.allowedSenders;
          return allowed === undefined || allowed.length === 0 || senderMatches(allowed);
        });
        if (!permitted) {
          pushCoalescedAlert({
            id: uuidv7(),
            botId: targetBot.id,
            botName: targetBot.name,
            kind: 'alert',
            title: `Handoff denied for ${targetBot.name}`,
            detail: `Sender "${request.fromBotId ?? 'unknown'}" is not in allowedSenders.`,
            read: false,
            createdAt: nowIso(),
            ...(request.fromBotId === undefined ? {} : { fromBotId: request.fromBotId }),
          });
          await persistAndNotify();
          return {
            accepted: false,
            status: 'skipped',
            message: `handoff blocked: sender "${request.fromBotId ?? 'unknown'}" is not allowed for "${targetBot.name}"`,
          };
        }
      }
      const nextHop = (request.hopCount ?? 0) + 1;
      if (nextHop > targetBot.maxHandoffHops) {
        const ts = nowIso();
        pushInbox({
          id: uuidv7(),
          botId: targetBot.id,
          botName: targetBot.name,
          kind: 'alert',
          title: `Handoff hop limit exceeded for ${targetBot.name}`,
          detail: `Blocked handoff at hop ${nextHop} (maxHandoffHops=${targetBot.maxHandoffHops}) to stop loops.`,
          read: false,
          createdAt: ts,
          ...(request.fromBotId === undefined ? {} : { fromBotId: request.fromBotId }),
          hopCount: nextHop,
        });
        await persistAndNotify();
        return {
          accepted: false,
          status: 'skipped',
          message: `handoff blocked: hop count ${nextHop} exceeds maxHandoffHops (${targetBot.maxHandoffHops})`,
        };
      }
      if (request.dryRun === true) {
        return {
          accepted: true,
          dryRun: true,
          status: 'dry_run',
          message: `dry-run: would hand off to "${targetBot.name}" at hop ${nextHop}/${targetBot.maxHandoffHops}`,
        };
      }
      pushInbox({
        id: uuidv7(),
        botId: targetBot.id,
        botName: targetBot.name,
        kind: 'handoff',
        title: `Handoff to ${targetBot.name} (hop ${nextHop})`,
        detail: request.prompt,
        read: false,
        createdAt: nowIso(),
        ...(request.fromBotId === undefined ? {} : { fromBotId: request.fromBotId }),
        hopCount: nextHop,
      });
      await persistAndNotify();
      return dispatchTrigger(
        targetBot,
        {
          triggerKind: 'handoff',
          prompt: request.prompt,
          hopCount: nextHop,
          ...(request.fromBotId === undefined ? {} : { fromBotId: request.fromBotId }),
        },
        signal,
      );
    },

    triggerWebhook: async (slug, bearerToken, payload, signal) => {
      await ensureLoaded();
      const entry = state.webhookTokens.find((item) => item.slug === slug);
      if (entry === undefined) {
        pushCoalescedAlert({
          id: uuidv7(),
          botId: 'system',
          botName: 'System',
          kind: 'alert',
          title: `Rejected unknown webhook "${slug}"`,
          detail: 'Webhook request did not match any configured routine.',
          read: false,
          createdAt: nowIso(),
        });
        await persistAndNotify();
        return { ok: false, accepted: false, status: 404, message: `unknown webhook "${slug}"` };
      }
      if (bearerToken === undefined || bearerToken.trim() === '') {
        pushCoalescedAlert({
          id: uuidv7(),
          botId: 'system',
          botName: 'System',
          routineId: entry.routineId,
          kind: 'alert',
          title: `Unauthorized webhook "${slug}"`,
          detail: 'Missing Bearer token; request rejected with 401.',
          read: false,
          createdAt: nowIso(),
        });
        await persistAndNotify();
        return { ok: false, accepted: false, status: 401, message: 'missing Bearer token' };
      }
      const presentedHash = hashWebhookToken(bearerToken.trim());
      if (!constantTimeHexEqual(presentedHash, entry.tokenSha256)) {
        pushCoalescedAlert({
          id: uuidv7(),
          botId: 'system',
          botName: 'System',
          routineId: entry.routineId,
          kind: 'alert',
          title: `Forbidden webhook "${slug}"`,
          detail: 'Invalid Bearer token; request rejected with 403.',
          read: false,
          createdAt: nowIso(),
        });
        await persistAndNotify();
        return { ok: false, accepted: false, status: 403, message: 'invalid Bearer token' };
      }
      const routine = state.routines.find((r) => r.id === entry.routineId);
      if (routine === undefined || !routine.enabled || routine.paused || routine.trigger.kind !== 'webhook' || !routine.trigger.enabled) {
        return { ok: false, accepted: false, status: 409, message: 'webhook routine is disabled or paused' };
      }
      const bot = state.bots.find((b) => b.id === routine.botId);
      if (bot === undefined) {
        return { ok: false, accepted: false, status: 404, message: 'webhook target bot not found' };
      }
      const ts = nowIso();
      replaceRoutine({ ...routine, lastFireAt: ts, updatedAt: ts });
      const payloadSummary = payload === undefined ? '' : `\n\nWebhook payload:\n${JSON.stringify(payload).slice(0, 4000)}`;
      const res = await dispatchTrigger(
        bot,
        {
          routineId: routine.id,
          routineName: routine.name,
          triggerKind: 'webhook',
          prompt: `${routine.prompt}${payloadSummary}`,
          hopCount: 0,
        },
        signal,
      );
      return {
        ok: true,
        accepted: res.accepted,
        status: res.accepted ? 202 : 200,
        message: res.message,
        ...(res.run === undefined ? {} : { runId: res.run.id }),
      };
    },

    listInbox: (unreadOnly = false) => {
      const items = [...state.inbox].reverse();
      return unreadOnly ? items.filter((item) => !item.read) : items;
    },

    markInboxRead: async (itemId) => {
      await ensureLoaded();
      const item = state.inbox.find((entry) => entry.id === itemId);
      if (item === undefined) throw notFound(`no inbox item found with id "${itemId}"`);
      const updated: BotInboxItem = { ...item, read: true };
      state.inbox = state.inbox.map((entry) => (entry.id === itemId ? updated : entry));
      await persistAndNotify();
      return updated;
    },

    resolveInboxApproval: async (itemId, decision, signal) => {
      await ensureLoaded();
      const item = state.inbox.find((entry) => entry.id === itemId);
      if (item === undefined) throw notFound(`no inbox item found with id "${itemId}"`);
      if (item.kind !== 'approval') throw invalidRequest('inbox item is not an approval card', 'id');
      if (item.resolution !== undefined) {
        throw conflict('approval_not_pending', `approval card "${itemId}" is already resolved (${item.resolution})`);
      }
      const bot = state.bots.find((b) => b.id === item.botId);
      if (bot !== undefined && options.runner !== undefined) {
        await options.runner.resolveApproval({ bot, item, decision }, signal);
      }
      const resolvedAt = nowIso();
      const updated: BotInboxItem = { ...item, resolution: decision, resolvedAt, read: true };
      state.inbox = state.inbox.map((entry) => (entry.id === itemId ? updated : entry));
      await persistAndNotify();
      return updated;
    },
  };
};
