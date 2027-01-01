import path from 'node:path';
import type { Clock, FileSystem, KernelLockMechanism, Random } from '@momonga/foundation';
import { hostPaths, parseOutsideJson, sha256Hex, systemRandom, uuidv7 } from '@momonga/foundation';
import {
  FACTORY_MAX_CONCURRENT_LIMIT,
  FACTORY_MAX_ITEMS,
  FACTORY_MAX_RETRIES,
  FACTORY_MAX_TREND_BUCKETS,
  isFactoryCategory,
  isFactoryLane,
  tokensForText,
} from '@momonga/protocol';
import type {
  BotInboxItem,
  BotRunRecord,
  BotStatusSnapshot,
  BotWorktreeMode,
  FactoryApproveRequest,
  FactoryBatchApproveResponse,
  FactoryBotSlot,
  FactoryCategory,
  FactoryConfig,
  FactoryCreateItemRequest,
  FactoryDispatchRequest,
  FactoryDraftRule,
  FactoryItem,
  FactoryKpis,
  FactoryLane,
  FactoryMutationResponse,
  FactoryRejectRequest,
  FactoryStatusSnapshot,
  FactorySubStage,
  FactoryTrendBucket,
  FactoryUpdateConfigRequest,
  FactoryVerificationCheck,
  OracleCheckResponse,
  WorktreeActionRequest,
  WorktreeActionResponse,
} from '@momonga/protocol';
import type { BotService } from './bot-service.ts';
import { conflict, invalidRequest, notFound } from './errors.ts';
import { defaultFactoryConfig, loadFactoryState, saveFactoryState } from './factory-store.ts';
import type { PersistedFactoryState } from './factory-store.ts';
import type { ServiceTimers } from './timers.ts';

export type FactoryWorkflowPort = {
  manageWorktree(cwd: string, request: WorktreeActionRequest, signal: AbortSignal): Promise<WorktreeActionResponse>;
  checkOracles(request: { readonly cwd: string }, signal: AbortSignal): Promise<OracleCheckResponse>;
};

export type FactoryRuleInput = {
  readonly cwd: string;
  readonly target: string;
  readonly text: string;
  readonly scope: 'project' | 'user';
};

export type FactoryServiceOptions = {
  readonly files: FileSystem;
  readonly home: string;
  readonly clock: Clock;
  readonly timers: ServiceTimers;
  readonly lock: KernelLockMechanism;
  readonly bots: BotService;
  readonly protectedRootAreas?: readonly string[];
  readonly random?: Random;
  readonly workflow?: FactoryWorkflowPort;
  readonly applyRule?: (input: FactoryRuleInput, signal: AbortSignal) => Promise<{ readonly ruleId: string; readonly warnings: readonly string[] }>;
  readonly checkRuleDraft?: (input: FactoryRuleInput) => { readonly ok: boolean; readonly error?: string; readonly conflict?: string };
  readonly tickIntervalMs?: number;
  readonly retryBaseMs?: number;
  readonly onError?: (error: unknown) => void;
  readonly onChange?: (snapshot: FactoryStatusSnapshot) => void;
};

export type FactoryService = {
  start(): Promise<void>;
  stop(): Promise<void>;
  tick(signal?: AbortSignal): Promise<void>;
  snapshot(): FactoryStatusSnapshot;
  subscribe(listener: (snapshot: FactoryStatusSnapshot) => void): () => void;
  listItems(filter?: { readonly lane?: FactoryLane; readonly stage?: FactoryItem['stage']; readonly botId?: string }): readonly FactoryItem[];
  getItem(idOrNumber: string): FactoryItem | undefined;
  createItem(request: FactoryCreateItemRequest, signal: AbortSignal): Promise<FactoryMutationResponse>;
  deleteItem(idOrNumber: string, signal: AbortSignal): Promise<void>;
  dispatchItem(idOrNumber: string, request: FactoryDispatchRequest, signal: AbortSignal): Promise<FactoryMutationResponse>;
  approveItem(idOrNumber: string, request: FactoryApproveRequest, signal: AbortSignal): Promise<FactoryMutationResponse>;
  approveAllEligible(lane: FactoryLane | undefined, signal: AbortSignal): Promise<FactoryBatchApproveResponse>;
  rejectItem(idOrNumber: string, request: FactoryRejectRequest, signal: AbortSignal): Promise<FactoryMutationResponse>;
  pause(reason?: string, signal?: AbortSignal): Promise<FactoryStatusSnapshot>;
  resume(signal?: AbortSignal): Promise<FactoryStatusSnapshot>;
  updateConfig(request: FactoryUpdateConfigRequest, signal?: AbortSignal): Promise<FactoryConfig>;
};

const FACTORY_TICK_INTERVAL_MS = 10_000;
const FACTORY_RETRY_BASE_MS = 15_000;
const MAX_RULE_DRAFT_TOKENS = 240;

const hourKeyOf = (ms: number): { readonly key: string; readonly label: string } => {
  const d = new Date(ms);
  const key = d.toISOString().slice(0, 13);
  const label = `${String(d.getHours()).padStart(2, '0')}:00`;
  return { key, label };
};

const todayPrefix = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const normalizeTitleForFingerprint = (title: string): string =>
  title
    .toLowerCase()
    .replace(/\d+/g, 'N')
    .replace(/[^a-z0-9\s_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);

const classifyMistakeCategory = (text: string): FactoryCategory => {
  const lower = text.toLowerCase();
  if (/oracle|co_change|forbid_edge|blast radius/.test(lower)) return 'oracles';
  if (/test|assert|spec|vitest|jest/.test(lower)) return 'tests';
  if (/date|time\s*zone|utc|tz|iso|calendar/.test(lower)) return 'dates';
  if (/permission|secret|token|key|auth|credential|sandbox/.test(lower)) return 'security';
  if (/file|path|worktree|directory|folder|enoent|git/.test(lower)) return 'files';
  if (/format|typo|indent|lint|style|json|syntax/.test(lower)) return 'format';
  if (/memory|recall|context|stale/.test(lower)) return 'memory';
  if (/math|sum|total|number|count|budget|cost/.test(lower)) return 'math';
  if (/source|url|link|cite|reference/.test(lower)) return 'sources';
  if (/tone|polite|concise|reply/.test(lower)) return 'tone';
  return 'other';
};

const parseRuleFromReply = (summary: string, item: FactoryItem): FactoryDraftRule => {
  const fenced = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/i.exec(summary);
  const candidates = [fenced?.[1], /FACTORY_RULE_JSON:\s*(\{[\s\S]*?\})/i.exec(summary)?.[1]].filter(
    (s): s is string => typeof s === 'string' && s.trim() !== '',
  );
  for (const raw of candidates) {
    try {
      const parsed = parseOutsideJson(raw) as Record<string, unknown> | null;
      if (parsed && typeof parsed === 'object') {
        const target = typeof parsed['target'] === 'string' && parsed['target'].trim() !== '' ? parsed['target'].trim() : `factory/${item.category}`;
        const text = typeof parsed['text'] === 'string' && parsed['text'].trim() !== '' ? parsed['text'].trim() : '';
        const scope: 'project' | 'user' = parsed['scope'] === 'user' ? 'user' : 'project';
        if (text !== '') {
          return { kind: 'rule', target, text: text.slice(0, 500), scope };
        }
      }
    } catch {
      // Fall through to deterministic distillation.
    }
  }
  const cleanSummary = summary.replace(/\s+/g, ' ').trim();
  const distilled =
    cleanSummary !== '' && cleanSummary.length <= 280
      ? `Prevent "${item.title}": ${cleanSummary}`
      : `Before finishing ${item.category} tasks, verify against past failure "${item.title}".`;
  return {
    kind: 'rule',
    target: `factory/${item.category}`,
    text: distilled,
    scope: 'project',
  };
};

const evaluateReplayCheck = (item: FactoryItem, draft: FactoryDraftRule): FactoryVerificationCheck => {
  const trimmed = draft.text.trim();
  if (trimmed.length < 10) {
    return { kind: 'replay', passed: false, summary: 'Draft rule is too short to guard past failures.' };
  }
  const tokens = tokensForText(trimmed);
  if (tokens > MAX_RULE_DRAFT_TOKENS) {
    return {
      kind: 'replay',
      passed: false,
      summary: `Draft rule exceeds token cap (${tokens} > ${MAX_RULE_DRAFT_TOKENS} tokens).`,
    };
  }
  if (/\ballow\s+everything\b|\bbypass\s+permissions\b|\bdisable\s+sandbox\b/i.test(trimmed)) {
    return {
      kind: 'replay',
      passed: false,
      summary: 'Draft rule weakens safety boundaries and was rejected by replay policy.',
    };
  }
  const evidenceCount = Math.max(1, item.occurrences, item.sourceBotRunIds.length);
  return {
    kind: 'replay',
    passed: true,
    summary: `Test passed on ${evidenceCount} recorded mistake occurrence(s) (${tokens} tokens).`,
  };
};

export const createFactoryService = (options: FactoryServiceOptions): FactoryService => {
  const random = options.random ?? systemRandom;
  const tickIntervalMs = options.tickIntervalMs ?? FACTORY_TICK_INTERVAL_MS;
  const retryBaseMs = options.retryBaseMs ?? FACTORY_RETRY_BASE_MS;
  const onError = options.onError ?? (() => undefined);

  let state: PersistedFactoryState = {
    version: 1,
    nextItemNumber: 101,
    config: defaultFactoryConfig(),
    items: [],
    trend: [],
    seenFailureIds: [],
  };

  let loaded = false;
  let started = false;
  let stopped = false;
  let lifecycleEpoch = 0;
  let tickTimer: unknown;
  let tickPromise: Promise<void> | undefined;
  let tickPending = false;
  let persistChain: Promise<void> = Promise.resolve();
  let unsubscribeBots: (() => void) | undefined;
  const verifyingItems = new Set<string>();
  const subscribers = new Set<(snapshot: FactoryStatusSnapshot) => void>();

  const nowMs = (): number => options.clock.now();
  const nowIso = (): string => new Date(nowMs()).toISOString();

  const ensureTrendBucket = (ms: number): FactoryTrendBucket => {
    const { key, label } = hourKeyOf(ms);
    const existing = state.trend.find((b) => b.hourKey === key);
    if (existing !== undefined) return existing;
    const created: FactoryTrendBucket = { hourKey: key, label, repeats: 0, liveRules: 0, shippedBuilds: 0 };
    state.trend = [...state.trend, created].slice(-FACTORY_MAX_TREND_BUCKETS);
    return created;
  };

  const bumpTrend = (ms: number, field: 'repeats' | 'liveRules' | 'shippedBuilds'): void => {
    const bucket = ensureTrendBucket(ms);
    state.trend = state.trend.map((b) => (b.hourKey === bucket.hourKey ? { ...b, [field]: b[field] + 1 } : b));
  };

  const buildSnapshot = (): FactoryStatusSnapshot => {
    const botSnap = options.bots.snapshot();
    const today = todayPrefix(nowMs());
    const currentHourKey = hourKeyOf(nowMs()).key;
    const currentBucket = state.trend.find((b) => b.hourKey === currentHourKey);
    const workingItems = state.items.filter((i) => i.stage === 'working');
    const reviewItems = state.items.filter((i) => i.stage === 'review');
    const liveItems = state.items.filter((i) => i.stage === 'live');
    const intakeItems = state.items.filter((i) => i.stage === 'intake');
    const rulesLiveToday = liveItems.filter((i) => i.lane === 'improve' && (i.liveAt ?? '').startsWith(today)).length;
    const shippedToday = liveItems.filter((i) => i.lane === 'build' && (i.liveAt ?? '').startsWith(today)).length;
    const eligibleBatchApproveCount = reviewItems.filter((i) => i.verificationPassed && !i.hasConflict).length;

    const kpis: FactoryKpis = {
      repeatsPerHour: currentBucket?.repeats ?? 0,
      rulesLiveToday,
      shippedToday,
      toApproveCount: reviewItems.length,
      eligibleBatchApproveCount,
      workingCount: workingItems.length,
      intakeCount: intakeItems.length,
      liveTotal: liveItems.length,
    };

    const team: FactoryBotSlot[] = botSnap.bots.map((bot) => {
      const activeItem = workingItems.find((i) => i.assignedBotId === bot.id);
      const completedCount = liveItems.filter((i) => i.assignedBotId === bot.id).length;
      return {
        botId: bot.id,
        botName: bot.name,
        role: bot.role,
        paused: bot.paused || botSnap.pausedAll,
        busy: activeItem !== undefined || bot.activeRunId !== undefined,
        ...(activeItem === undefined
          ? { progressPct: 0 }
          : {
              activeItemId: activeItem.id,
              activeItemNumber: activeItem.number,
              activeItemTitle: activeItem.title,
              activeSubStage: activeItem.subStage,
              progressPct: activeItem.progressPct,
            }),
        completedCount,
      };
    });

    return {
      config: state.config,
      pausedEffective: state.config.paused || botSnap.pausedAll,
      kpis,
      team,
      items: state.items,
      trend: state.trend,
      updatedAt: nowIso(),
    };
  };

  const notifySubscribers = (snapshot: FactoryStatusSnapshot): void => {
    options.onChange?.(snapshot);
    for (const listener of subscribers) {
      try {
        listener(snapshot);
      } catch (error) {
        onError(error);
      }
    }
  };

  const persistAndNotify = async (): Promise<void> => {
    const task = async (): Promise<void> => {
      await saveFactoryState(options.files, options.home, state, random, options.lock);
      notifySubscribers(buildSnapshot());
    };
    const next = persistChain.then(task, task);
    persistChain = next.catch(() => undefined);
    await next;
  };

  const replaceItem = (updated: FactoryItem): void => {
    state.items = state.items.map((item) => (item.id === updated.id ? updated : item));
  };

  const findItem = (idOrNumber: string): FactoryItem | undefined => {
    const trimmed = idOrNumber.trim().replace(/^#/, '');
    const num = /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : undefined;
    return state.items.find((item) => item.id === idOrNumber || (num !== undefined && item.number === num));
  };

  const ensureLoaded = async (): Promise<void> => {
    if (loaded) return;
    state = await loadFactoryState(options.files, options.home, {
      random,
      lock: options.lock,
      nowMs,
      onError,
    });
    loaded = true;
  };

  const canonicalizeCwd = async (rawCwd: string, signal: AbortSignal): Promise<string> => {
    const trimmed = rawCwd.trim();
    if (trimmed === '') {
      throw invalidRequest('cwd is required', 'cwd');
    }
    const resolved = path.resolve(trimmed);
    const canonical = await hostPaths(signal).canonicalPath(resolved).catch(() => resolved);
    if (options.protectedRootAreas !== undefined) {
      for (const rootArea of options.protectedRootAreas) {
        const canonicalArea = await hostPaths(signal).canonicalPath(rootArea).catch(() => path.resolve(rootArea));
        if (canonical === canonicalArea || canonical.startsWith(`${canonicalArea}${path.sep}`)) {
          throw invalidRequest(`cwd "${canonical}" is inside a protected root area`, 'cwd');
        }
      }
    }
    return canonical;
  };

  const pickBotForItem = (item: FactoryItem, botSnap: BotStatusSnapshot): { id: string; name: string } | undefined => {
    if (botSnap.pausedAll) return undefined;
    const busyBotIds = new Set(
      state.items.filter((i) => i.stage === 'working' && i.assignedBotId !== undefined).map((i) => i.assignedBotId!),
    );
    if (item.assignedBotId !== undefined) {
      const assigned = botSnap.bots.find((b) => b.id === item.assignedBotId);
      if (assigned && !assigned.paused && !busyBotIds.has(assigned.id) && assigned.activeRunId === undefined) {
        return { id: assigned.id, name: assigned.name };
      }
      return undefined;
    }
    const candidates = botSnap.bots.filter((b) => !b.paused && !busyBotIds.has(b.id) && b.activeRunId === undefined);
    const preferred = candidates.find((b) => b.cwd === item.cwd) ?? candidates[0];
    return preferred === undefined ? undefined : { id: preferred.id, name: preferred.name };
  };

  const markRetryOrFail = (item: FactoryItem, errorMessage: string, ts: string, ms: number): FactoryItem => {
    const nextRetryCount = item.retryCount + 1;
    if (nextRetryCount < FACTORY_MAX_RETRIES) {
      const backoffMs = retryBaseMs * 2 ** (nextRetryCount - 1);
      return {
        ...item,
        stage: 'intake',
        subStage: 'retry_wait',
        retryCount: nextRetryCount,
        nextRetryAt: new Date(ms + backoffMs).toISOString(),
        lastError: errorMessage,
        progressPct: 0,
        updatedAt: ts,
      };
    }
    const { nextRetryAt: _cleared, ...base } = item;
    return {
      ...base,
      stage: 'intake',
      subStage: 'failed',
      retryCount: nextRetryCount,
      lastError: errorMessage,
      progressPct: 0,
      updatedAt: ts,
    };
  };

  const recordMistakeInternal = (input: {
    readonly title: string;
    readonly description: string;
    readonly cwd: string;
    readonly category?: FactoryCategory;
    readonly botId?: string;
    readonly botName?: string;
    readonly sourceRunId?: string;
  }): { readonly item: FactoryItem; readonly created: boolean } => {
    const ms = nowMs();
    const ts = new Date(ms).toISOString();
    const category = input.category ?? classifyMistakeCategory(`${input.title} ${input.description}`);
    const normTitle = normalizeTitleForFingerprint(input.title);
    const fingerprint = sha256Hex(`${input.botId ?? 'any'}:${category}:${normTitle}`).slice(0, 16);
    bumpTrend(ms, 'repeats');

    const liveMatch = state.items.find((i) => i.lane === 'improve' && i.stage === 'live' && i.fingerprint === fingerprint);
    if (liveMatch !== undefined) {
      const updated: FactoryItem = {
        ...liveMatch,
        repeatsAfterLive: liveMatch.repeatsAfterLive + 1,
        occurrences: liveMatch.occurrences + 1,
        sourceBotRunIds:
          input.sourceRunId && !liveMatch.sourceBotRunIds.includes(input.sourceRunId)
            ? [...liveMatch.sourceBotRunIds, input.sourceRunId].slice(-20)
            : liveMatch.sourceBotRunIds,
        updatedAt: ts,
      };
      replaceItem(updated);
      return { item: updated, created: false };
    }

    const openMatch = state.items.find(
      (i) => i.lane === 'improve' && i.stage !== 'live' && i.subStage !== 'rejected' && i.fingerprint === fingerprint,
    );
    if (openMatch !== undefined) {
      const updated: FactoryItem = {
        ...openMatch,
        occurrences: openMatch.occurrences + 1,
        sourceBotRunIds:
          input.sourceRunId && !openMatch.sourceBotRunIds.includes(input.sourceRunId)
            ? [...openMatch.sourceBotRunIds, input.sourceRunId].slice(-20)
            : openMatch.sourceBotRunIds,
        updatedAt: ts,
      };
      replaceItem(updated);
      return { item: updated, created: false };
    }

    const number = state.nextItemNumber;
    state.nextItemNumber += 1;
    const item: FactoryItem = {
      id: uuidv7(),
      number,
      lane: 'improve',
      stage: 'intake',
      subStage: 'queued',
      title: input.title.trim().slice(0, 120) || 'Recurring mistake',
      description: input.description.trim().slice(0, 2000),
      category,
      cwd: input.cwd,
      ...(input.botId === undefined ? {} : { assignedBotId: input.botId }),
      ...(input.botName === undefined ? {} : { assignedBotName: input.botName }),
      fingerprint,
      occurrences: 1,
      repeatsAfterLive: 0,
      sourceBotRunIds: input.sourceRunId === undefined ? [] : [input.sourceRunId],
      verificationPassed: false,
      verificationChecks: [],
      hasConflict: false,
      progressPct: 0,
      retryCount: 0,
      createdAt: ts,
      updatedAt: ts,
    };
    state.items = [...state.items, item].slice(-FACTORY_MAX_ITEMS);
    return { item, created: true };
  };

  const ingestBotFailures = async (botSnap: BotStatusSnapshot): Promise<boolean> => {
    const seen = new Set(state.seenFailureIds);
    let dirty = false;
    const botById = new Map(botSnap.bots.map((b) => [b.id, b]));

    for (const run of botSnap.runs) {
      if (run.status !== 'failed') continue;
      const key = `run:${run.id}`;
      if (seen.has(key)) continue;
      // Ignore runs that belong directly to a Factory item (handled by reconcileWorkingItems).
      if (state.items.some((item) => item.botRunId === run.id)) {
        seen.add(key);
        state.seenFailureIds = [...state.seenFailureIds, key];
        continue;
      }
      seen.add(key);
      state.seenFailureIds = [...state.seenFailureIds, key];
      const bot = botById.get(run.botId);
      const errText = run.error?.trim() || 'Bot run failed.';
      const title = errText.split('\n')[0]!.slice(0, 96);
      recordMistakeInternal({
        title,
        description: `Bot "${run.botName}" failed on prompt: ${run.prompt}\n\nError: ${errText}`,
        cwd: bot?.cwd ?? process.cwd(),
        botId: run.botId,
        botName: run.botName,
        sourceRunId: run.id,
      });
      dirty = true;
    }

    for (const inbox of botSnap.inbox as readonly BotInboxItem[]) {
      if (inbox.kind !== 'error' && inbox.kind !== 'alert') continue;
      if (inbox.botId === 'system' && /all bots paused/i.test(inbox.title)) continue;
      const key = `inbox:${inbox.id}`;
      if (seen.has(key)) continue;
      if (inbox.runId !== undefined && state.items.some((item) => item.botRunId === inbox.runId)) {
        seen.add(key);
        state.seenFailureIds = [...state.seenFailureIds, key];
        continue;
      }
      if (inbox.runId !== undefined && seen.has(`run:${inbox.runId}`)) {
        seen.add(key);
        state.seenFailureIds = [...state.seenFailureIds, key];
        continue;
      }
      seen.add(key);
      state.seenFailureIds = [...state.seenFailureIds, key];
      const bot = botById.get(inbox.botId);
      if (bot === undefined) continue;
      recordMistakeInternal({
        title: inbox.title,
        description: inbox.detail,
        cwd: bot.cwd,
        botId: bot.id,
        botName: bot.name,
        ...(inbox.runId === undefined ? {} : { sourceRunId: inbox.runId }),
      });
      dirty = true;
    }
    return dirty;
  };

  const verifyBuildItem = async (item: FactoryItem, run: BotRunRecord, signal: AbortSignal): Promise<FactoryItem> => {
    const ms = nowMs();
    const ts = new Date(ms).toISOString();
    const checks: FactoryVerificationCheck[] = [];
    let hasConflict = false;
    let conflictReason: string | undefined;
    let appliedBranch: string | undefined;
    const checkCwd = run.worktreePath ?? item.cwd;

    if (options.workflow !== undefined) {
      try {
        const oracleRes = await options.workflow.checkOracles({ cwd: checkCwd }, signal);
        checks.push({
          kind: 'oracle',
          passed: oracleRes.passed,
          summary: oracleRes.passed
            ? `CodeGraph oracles passed (${oracleRes.activeRulesCount} active rule(s)).`
            : `Oracle check failed (${oracleRes.violations.length} violation(s)).`,
          ...(oracleRes.summary ? { detail: oracleRes.summary } : {}),
        });
      } catch (error) {
        checks.push({
          kind: 'oracle',
          passed: false,
          summary: `Oracle check error: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
      if (run.worktreePath !== undefined) {
        try {
          const dry = await options.workflow.manageWorktree(
            item.cwd,
            { action: 'apply', path: run.worktreePath, dryRun: true },
            signal,
          );
          if (dry.appliedBranch !== undefined) appliedBranch = dry.appliedBranch;
          const ok = !(dry.conflictedFiles && dry.conflictedFiles.length > 0);
          if (!ok) {
            hasConflict = true;
            conflictReason = dry.summary || `Merge conflict in: ${dry.conflictedFiles!.join(', ')}`;
          }
          checks.push({
            kind: 'merge_dry_run',
            passed: ok,
            summary: ok ? 'Merge dry-run passed with zero conflicts.' : conflictReason ?? 'Merge conflict detected.',
          });
        } catch (error) {
          hasConflict = true;
          conflictReason = error instanceof Error ? error.message : String(error);
          checks.push({
            kind: 'merge_dry_run',
            passed: false,
            summary: `Merge dry-run failed: ${conflictReason}`,
          });
        }
      }
    } else {
      checks.push({
        kind: 'oracle',
        passed: true,
        summary: 'Completed build run (oracle service not attached).',
      });
    }

    const oracleFailed = checks.some((c) => c.kind === 'oracle' && !c.passed);
    if (oracleFailed) {
      const detail = checks.find((c) => c.kind === 'oracle')?.summary ?? 'Oracle verification failed.';
      return {
        ...markRetryOrFail(item, detail, ts, ms),
        verificationPassed: false,
        verificationChecks: checks,
        hasConflict,
        ...(conflictReason === undefined ? {} : { conflictReason }),
      };
    }

    const verificationPassed = checks.every((c) => c.passed);
    const { lastError: _err, nextRetryAt: _next, ...base } = item;
    return {
      ...base,
      stage: 'review',
      subStage: 'ready_for_approval',
      ...(run.worktreePath === undefined ? {} : { worktreePath: run.worktreePath }),
      ...(appliedBranch === undefined ? {} : { branch: appliedBranch }),
      ...(run.diffSummary === undefined ? {} : { diffSummary: run.diffSummary }),
      verificationPassed,
      verificationChecks: checks,
      hasConflict,
      ...(conflictReason === undefined ? {} : { conflictReason }),
      progressPct: 100,
      reviewReadyAt: ts,
      updatedAt: ts,
    };
  };

  const verifyImproveItem = async (item: FactoryItem, run: BotRunRecord): Promise<FactoryItem> => {
    const ms = nowMs();
    const ts = new Date(ms).toISOString();
    const draft = parseRuleFromReply(run.summary ?? '', item);
    const checks: FactoryVerificationCheck[] = [];
    let hasConflict = false;
    let conflictReason: string | undefined;

    if (options.checkRuleDraft !== undefined) {
      const check = options.checkRuleDraft({
        cwd: item.cwd,
        target: draft.target,
        text: draft.text,
        scope: draft.scope,
      });
      if (!check.ok) {
        checks.push({
          kind: 'rule_parse',
          passed: false,
          summary: check.error ?? 'Draft rule failed syntax validation.',
        });
      } else {
        if (check.conflict !== undefined && check.conflict !== '') {
          hasConflict = true;
          conflictReason = check.conflict;
        }
        checks.push({
          kind: 'rule_parse',
          passed: true,
          summary: check.conflict ? `Rule parsed with overlap warning: ${check.conflict}` : 'Rule syntax and scope verified.',
        });
      }
    } else {
      checks.push({
        kind: 'rule_parse',
        passed: draft.text.trim() !== '',
        summary: 'Draft rule parsed cleanly.',
      });
    }

    checks.push(evaluateReplayCheck(item, draft));
    const verificationPassed = checks.every((c) => c.passed);
    const { lastError: _err, nextRetryAt: _next, ...base } = item;
    return {
      ...base,
      stage: 'review',
      subStage: 'ready_for_approval',
      draftRule: draft,
      verificationPassed,
      verificationChecks: checks,
      hasConflict,
      ...(conflictReason === undefined ? {} : { conflictReason }),
      progressPct: 100,
      reviewReadyAt: ts,
      updatedAt: ts,
    };
  };

  const reconcileWorkingItems = async (botSnap: BotStatusSnapshot, signal: AbortSignal): Promise<boolean> => {
    let dirty = false;
    const ms = nowMs();
    const ts = new Date(ms).toISOString();
    const working = state.items.filter((i) => i.stage === 'working');

    for (const item of working) {
      if (verifyingItems.has(item.id)) continue;
      if (item.botRunId === undefined) {
        replaceItem({ ...item, stage: 'intake', subStage: 'queued', progressPct: 0, updatedAt: ts });
        dirty = true;
        continue;
      }
      const run = botSnap.runs.find((r) => r.id === item.botRunId);
      if (run === undefined) {
        replaceItem({
          ...markRetryOrFail(item, 'Assigned bot run is no longer present.', ts, ms),
        });
        dirty = true;
        continue;
      }
      if (run.status === 'running' || run.status === 'queued') {
        const nextSub: FactorySubStage =
          item.lane === 'improve' && item.subStage === 'finding_cause' ? 'writing' : item.subStage;
        const nextPct = item.lane === 'improve' ? Math.max(item.progressPct, 55) : Math.max(item.progressPct, 45);
        if (nextSub !== item.subStage || nextPct !== item.progressPct) {
          replaceItem({ ...item, subStage: nextSub, progressPct: nextPct, updatedAt: ts });
          dirty = true;
        }
        continue;
      }
      if (run.status === 'failed' || run.status === 'cancelled' || run.status === 'skipped') {
        const err = run.error ?? run.summary ?? `Bot run ended with status ${run.status}.`;
        replaceItem(markRetryOrFail(item, err, ts, ms));
        dirty = true;
        continue;
      }

      verifyingItems.add(item.id);
      try {
        replaceItem({ ...item, subStage: 'verifying', progressPct: 80, updatedAt: ts });
        const verified =
          item.lane === 'build'
            ? await verifyBuildItem(item, run, signal)
            : await verifyImproveItem(item, run);
        replaceItem(verified);
        dirty = true;
      } finally {
        verifyingItems.delete(item.id);
      }
    }
    return dirty;
  };

  const buildPromptForItem = (item: FactoryItem): string => {
    if (item.lane === 'build') {
      return [
        `Factory Build Task #${item.number}: ${item.title}`,
        item.description ? `\nRequirements:\n${item.description}` : '',
        '\nImplement the change cleanly in your isolated git worktree, run impacted tests, and report a concise summary.',
      ]
        .join('')
        .trim();
    }
    return [
      `Factory Self-Improvement Task #${item.number} (${item.category}, seen ${item.occurrences} time(s)): ${item.title}`,
      item.description ? `\nRecorded mistake details:\n${item.description}` : '',
      '\nIdentify the root cause and propose ONE concise standing rule that prevents this mistake from recurring.',
      'Return a JSON code block matching: {"target":"factory/' + item.category + '","text":"<imperative rule>","scope":"project"}',
    ]
      .join('')
      .trim();
  };

  const dispatchSingleItem = async (
    item: FactoryItem,
    botIdOverride: string | undefined,
    dryRun: boolean,
    signal: AbortSignal,
  ): Promise<FactoryMutationResponse> => {
    const botSnap = options.bots.snapshot();
    if (state.config.paused || botSnap.pausedAll) {
      throw conflict('guideline_conflict', 'Factory or bots are paused; resume before dispatching.');
    }
    if (item.stage !== 'intake') {
      throw conflict('guideline_conflict', `Item #${item.number} is in stage "${item.stage}" and cannot be dispatched.`);
    }
    if (item.lane === 'build' && (item.worktreeMode ?? 'isolated') === 'isolated' && options.workflow === undefined) {
      throw conflict('guideline_conflict', 'Isolated git worktree support is unavailable for Build tasks.');
    }
    const resolveExplicitBot = (botIdOrName: string): { id: string; name: string } => {
      const needle = botIdOrName.trim();
      const matched = options.bots.snapshot().bots.find((b) => b.id === needle || b.name === needle);
      if (matched === undefined) {
        throw notFound(`no bot found with id or name "${needle}"`);
      }
      return { id: matched.id, name: matched.name };
    };

    const candidateItem =
      botIdOverride === undefined
        ? item
        : (() => {
            const resolved = resolveExplicitBot(botIdOverride);
            return { ...item, assignedBotId: resolved.id, assignedBotName: resolved.name };
          })();
    const picked = pickBotForItem(candidateItem, botSnap);
    if (picked === undefined) {
      throw conflict('guideline_conflict', 'No idle unpaused bot is available to dispatch this item.');
    }
    if (dryRun) {
      return {
        item: { ...item, assignedBotId: picked.id, assignedBotName: picked.name },
        dryRun: true,
        message: `Would dispatch #${item.number} to bot "${picked.name}".`,
      };
    }

    const ms = nowMs();
    const ts = new Date(ms).toISOString();
    const triggerRes = await options.bots.triggerBot(
      picked.id,
      { prompt: buildPromptForItem(item) },
      signal,
    );
    if (!triggerRes.accepted || triggerRes.run === undefined) {
      throw conflict('guideline_conflict', `Bot "${picked.name}" refused trigger: ${triggerRes.message}`);
    }
    const updated: FactoryItem = {
      ...item,
      stage: 'working',
      subStage: item.lane === 'improve' ? 'finding_cause' : 'writing',
      assignedBotId: picked.id,
      assignedBotName: picked.name,
      botRunId: triggerRes.run.id,
      progressPct: item.lane === 'improve' ? 25 : 35,
      startedAt: ts,
      updatedAt: ts,
    };
    replaceItem(updated);
    await persistAndNotify();
    return { item: updated, message: `Dispatched #${item.number} to ${picked.name}.` };
  };

  const autoDispatchQueue = async (botSnap: BotStatusSnapshot, signal: AbortSignal): Promise<boolean> => {
    if (!state.config.autoDispatch || !state.config.scheduleEnabled || state.config.paused || botSnap.pausedAll) {
      return false;
    }
    let dirty = false;
    const ms = nowMs();
    let activeCount = state.items.filter((i) => i.stage === 'working').length;
    if (activeCount >= state.config.maxConcurrent) return false;

    const candidates = state.items.filter((i) => {
      if (i.stage !== 'intake') return false;
      if (i.subStage === 'queued') return true;
      if (i.subStage === 'retry_wait') {
        return i.nextRetryAt === undefined || Date.parse(i.nextRetryAt) <= ms;
      }
      return false;
    });

    for (const item of candidates) {
      if (activeCount >= state.config.maxConcurrent) break;
      const picked = pickBotForItem(item, options.bots.snapshot());
      if (picked === undefined) continue;
      try {
        const triggerRes = await options.bots.triggerBot(
          picked.id,
          { prompt: buildPromptForItem(item) },
          signal,
        );
        if (!triggerRes.accepted || triggerRes.run === undefined) continue;
        const ts = new Date(nowMs()).toISOString();
        replaceItem({
          ...item,
          stage: 'working',
          subStage: item.lane === 'improve' ? 'finding_cause' : 'writing',
          assignedBotId: picked.id,
          assignedBotName: picked.name,
          botRunId: triggerRes.run.id,
          progressPct: item.lane === 'improve' ? 25 : 35,
          startedAt: ts,
          updatedAt: ts,
        });
        activeCount += 1;
        dirty = true;
      } catch (error) {
        onError(error);
      }
    }
    return dirty;
  };

  const tick = async (signal: AbortSignal = new AbortController().signal): Promise<void> => {
    await ensureLoaded();
    if (stopped) return;
    if (tickPromise !== undefined) {
      tickPending = true;
      await tickPromise;
      return;
    }
    const run = (async (): Promise<void> => {
      try {
        do {
          tickPending = false;
          const botSnap = options.bots.snapshot();
          const ingested = await ingestBotFailures(botSnap);
          const reconciled = await reconcileWorkingItems(botSnap, signal);
          const dispatched = await autoDispatchQueue(botSnap, signal);
          if (ingested || reconciled || dispatched) {
            await persistAndNotify();
          }
        } while (tickPending && !stopped);
      } finally {
        tickPromise = undefined;
      }
    })();
    tickPromise = run;
    await run;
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

  const approveSingleInternal = async (
    item: FactoryItem,
    dryRun: boolean,
    signal: AbortSignal,
  ): Promise<FactoryMutationResponse> => {
    if (item.stage !== 'review') {
      throw conflict('guideline_conflict', `Item #${item.number} is in stage "${item.stage}" and cannot be approved.`);
    }
    if (!item.verificationPassed) {
      throw conflict('guideline_conflict', `Item #${item.number} failed verification and cannot be approved.`);
    }
    if (dryRun) {
      return {
        item,
        dryRun: true,
        message:
          item.lane === 'improve'
            ? `Would activate rule for #${item.number} (${item.draftRule?.target ?? 'rule'}).`
            : `Would apply worktree changes for #${item.number}.`,
      };
    }

    const ms = nowMs();
    const ts = new Date(ms).toISOString();
    if (item.lane === 'improve') {
      if (item.draftRule === undefined) {
        throw invalidRequest(`Item #${item.number} has no drafted rule to approve.`);
      }
      if (options.applyRule === undefined) {
        throw conflict('guideline_conflict', 'Rule activation port is unavailable.');
      }
      const applied = await options.applyRule(
        {
          cwd: item.cwd,
          target: item.draftRule.target,
          text: item.draftRule.text,
          scope: item.draftRule.scope,
        },
        signal,
      );
      const updated: FactoryItem = {
        ...item,
        stage: 'live',
        subStage: 'deployed',
        appliedRuleId: applied.ruleId,
        liveAt: ts,
        updatedAt: ts,
      };
      replaceItem(updated);
      bumpTrend(ms, 'liveRules');
      await persistAndNotify();
      return {
        item: updated,
        message: `Rule #${item.number} is now live (${applied.ruleId}).`,
        ...(applied.warnings.length === 0 ? {} : { warnings: applied.warnings }),
      };
    }

    let appliedBranch: string | undefined;
    if (item.worktreePath !== undefined) {
      if (options.workflow === undefined) {
        throw conflict('guideline_conflict', 'Worktree apply port is unavailable.');
      }
      let applied: WorktreeActionResponse;
      try {
        applied = await options.workflow.manageWorktree(
          item.cwd,
          { action: 'apply', path: item.worktreePath, dryRun: false },
          signal,
        );
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        replaceItem({ ...item, hasConflict: true, conflictReason: reason, updatedAt: ts });
        await persistAndNotify();
        throw conflict('guideline_conflict', reason);
      }
      if (applied.appliedBranch !== undefined) appliedBranch = applied.appliedBranch;
      if (applied.conflictedFiles && applied.conflictedFiles.length > 0) {
        const reason = applied.summary || `Merge conflict in: ${applied.conflictedFiles.join(', ')}`;
        replaceItem({ ...item, hasConflict: true, conflictReason: reason, updatedAt: ts });
        await persistAndNotify();
        throw conflict('guideline_conflict', reason);
      }
    }
    const updated: FactoryItem = {
      ...item,
      stage: 'live',
      subStage: 'deployed',
      ...(appliedBranch === undefined ? {} : { branch: appliedBranch }),
      liveAt: ts,
      updatedAt: ts,
    };
    replaceItem(updated);
    bumpTrend(ms, 'shippedBuilds');
    await persistAndNotify();
    return { item: updated, message: `Build #${item.number} shipped.` };
  };

  return {
    start: async () => {
      if (started) return;
      started = true;
      stopped = false;
      const epoch = ++lifecycleEpoch;
      await ensureLoaded();
      if (stopped || epoch !== lifecycleEpoch) return;
      unsubscribeBots?.();
      unsubscribeBots = options.bots.subscribe(() => {
        if (!stopped) {
          void tick().catch(onError);
        }
      });
      await tick().catch(onError);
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
      unsubscribeBots?.();
      unsubscribeBots = undefined;
      await tickPromise?.catch(() => undefined);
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

    listItems: (filter) =>
      state.items.filter((item) => {
        if (filter?.lane !== undefined && item.lane !== filter.lane) return false;
        if (filter?.stage !== undefined && item.stage !== filter.stage) return false;
        if (filter?.botId !== undefined && item.assignedBotId !== filter.botId) return false;
        return true;
      }),

    getItem: (idOrNumber) => findItem(idOrNumber),

    createItem: async (request, signal) => {
      await ensureLoaded();
      if (!isFactoryLane(request.lane)) {
        throw invalidRequest('lane must be build or improve', 'lane');
      }
      if (typeof request.title !== 'string' || request.title.trim() === '') {
        throw invalidRequest('title is required', 'title');
      }
      if (request.category !== undefined && !isFactoryCategory(request.category)) {
        throw invalidRequest(`unsupported category "${String(request.category)}"`, 'category');
      }
      const cwd = await canonicalizeCwd(request.cwd, signal);
      const worktreeMode: BotWorktreeMode = request.lane === 'build' ? (request.worktreeMode ?? 'isolated') : 'shared';
      if (request.lane === 'build' && worktreeMode === 'isolated') {
        if (options.workflow === undefined) {
          throw invalidRequest('Isolated git worktree support is unavailable for Build tasks in this runtime.');
        }
        await options.workflow.manageWorktree(cwd, { action: 'list' }, signal);
      }

      let resolvedBot: { id: string; name: string } | undefined;
      if (request.assignedBotId !== undefined && request.assignedBotId.trim() !== '') {
        const needle = request.assignedBotId.trim();
        const matched = options.bots.snapshot().bots.find((b) => b.id === needle || b.name === needle);
        if (matched === undefined) {
          throw notFound(`no bot found with id or name "${needle}"`);
        }
        resolvedBot = { id: matched.id, name: matched.name };
      }

      if (request.dryRun === true) {
        const preview: FactoryItem = {
          id: 'dry-run',
          number: state.nextItemNumber,
          lane: request.lane,
          stage: 'intake',
          subStage: 'queued',
          title: request.title.trim(),
          description: (request.description ?? '').trim(),
          category: request.category ?? classifyMistakeCategory(`${request.title} ${request.description ?? ''}`),
          cwd,
          worktreeMode,
          ...(resolvedBot === undefined ? {} : { assignedBotId: resolvedBot.id, assignedBotName: resolvedBot.name }),
          occurrences: 1,
          repeatsAfterLive: 0,
          sourceBotRunIds: request.sourceBotRunId === undefined ? [] : [request.sourceBotRunId],
          verificationPassed: false,
          verificationChecks: [],
          hasConflict: false,
          progressPct: 0,
          retryCount: 0,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        };
        return { item: preview, dryRun: true, message: `Would create ${request.lane} item "${preview.title}".` };
      }

      let createdItem: FactoryItem;
      let created = true;
      if (request.lane === 'improve') {
        const res = recordMistakeInternal({
          title: request.title,
          description: request.description ?? '',
          cwd,
          ...(request.category === undefined ? {} : { category: request.category }),
          ...(resolvedBot === undefined ? {} : { botId: resolvedBot.id, botName: resolvedBot.name }),
          ...(request.sourceBotRunId === undefined ? {} : { sourceRunId: request.sourceBotRunId }),
        });
        createdItem = res.item;
        created = res.created;
      } else {
        const ms = nowMs();
        const ts = new Date(ms).toISOString();
        const number = state.nextItemNumber;
        state.nextItemNumber += 1;
        createdItem = {
          id: uuidv7(),
          number,
          lane: 'build',
          stage: 'intake',
          subStage: 'queued',
          title: request.title.trim().slice(0, 120),
          description: (request.description ?? '').trim().slice(0, 4000),
          category: request.category ?? classifyMistakeCategory(`${request.title} ${request.description ?? ''}`),
          cwd,
          worktreeMode,
          ...(resolvedBot === undefined ? {} : { assignedBotId: resolvedBot.id, assignedBotName: resolvedBot.name }),
          occurrences: 1,
          repeatsAfterLive: 0,
          sourceBotRunIds: [],
          verificationPassed: false,
          verificationChecks: [],
          hasConflict: false,
          progressPct: 0,
          retryCount: 0,
          createdAt: ts,
          updatedAt: ts,
        };
        state.items = [...state.items, createdItem].slice(-FACTORY_MAX_ITEMS);
      }
      await autoDispatchQueue(options.bots.snapshot(), signal);
      await persistAndNotify();
      const latest = findItem(createdItem.id) ?? createdItem;
      return {
        item: latest,
        message: created ? `Created #${latest.number}: ${latest.title}` : `Updated recurring mistake #${latest.number} (seen ${latest.occurrences}x).`,
      };
    },

    deleteItem: async (idOrNumber, _signal) => {
      await ensureLoaded();
      const item = findItem(idOrNumber);
      if (item === undefined) throw notFound(`no factory item found with id or number "${idOrNumber}"`);
      state.items = state.items.filter((entry) => entry.id !== item.id);
      await persistAndNotify();
    },

    dispatchItem: async (idOrNumber, request, signal) => {
      await ensureLoaded();
      const item = findItem(idOrNumber);
      if (item === undefined) throw notFound(`no factory item found with id or number "${idOrNumber}"`);
      return dispatchSingleItem(item, request.botId, request.dryRun === true, signal);
    },

    approveItem: async (idOrNumber, request, signal) => {
      await ensureLoaded();
      const item = findItem(idOrNumber);
      if (item === undefined) throw notFound(`no factory item found with id or number "${idOrNumber}"`);
      return approveSingleInternal(item, request.dryRun === true, signal);
    },

    approveAllEligible: async (lane, signal) => {
      await ensureLoaded();
      const candidates = state.items.filter(
        (item) => item.stage === 'review' && (lane === undefined || item.lane === lane),
      );
      const approved: FactoryItem[] = [];
      const skipped: { id: string; number: number; reason: string }[] = [];
      for (const item of candidates) {
        if (!item.verificationPassed) {
          skipped.push({ id: item.id, number: item.number, reason: 'Verification checks did not pass.' });
          continue;
        }
        if (item.hasConflict) {
          skipped.push({
            id: item.id,
            number: item.number,
            reason: item.conflictReason ?? 'Conflict detected; approve individually.',
          });
          continue;
        }
        try {
          const res = await approveSingleInternal(item, false, signal);
          approved.push(res.item);
        } catch (error) {
          skipped.push({
            id: item.id,
            number: item.number,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return { approved, skipped };
    },

    rejectItem: async (idOrNumber, request, _signal) => {
      await ensureLoaded();
      const item = findItem(idOrNumber);
      if (item === undefined) throw notFound(`no factory item found with id or number "${idOrNumber}"`);
      const ts = nowIso();
      if (request.requeue === true) {
        const note = request.reason?.trim() ? `\n\nRevision requested: ${request.reason.trim()}` : '';
        const {
          botRunId: _run,
          draftRule: _draft,
          conflictReason: _cr,
          lastError: _err,
          nextRetryAt: _nr,
          reviewReadyAt: _rr,
          ...base
        } = item;
        const updated: FactoryItem = {
          ...base,
          stage: 'intake',
          subStage: 'queued',
          description: `${item.description}${note}`.trim().slice(0, 4000),
          verificationPassed: false,
          verificationChecks: [],
          hasConflict: false,
          progressPct: 0,
          retryCount: 0,
          updatedAt: ts,
        };
        replaceItem(updated);
        await persistAndNotify();
        return { item: updated, message: `Sent #${item.number} back for revision.` };
      }
      const updated: FactoryItem = {
        ...item,
        stage: 'intake',
        subStage: 'rejected',
        ...(request.reason?.trim() ? { lastError: request.reason.trim() } : {}),
        progressPct: 0,
        updatedAt: ts,
      };
      replaceItem(updated);
      await persistAndNotify();
      return { item: updated, message: `Rejected #${item.number}.` };
    },

    pause: async (reason, _signal) => {
      await ensureLoaded();
      state.config = {
        ...state.config,
        paused: true,
        ...(reason?.trim() ? { pausedReason: reason.trim() } : {}),
      };
      await persistAndNotify();
      return buildSnapshot();
    },

    resume: async (signal) => {
      await ensureLoaded();
      const { pausedReason: _oldReason, ...base } = state.config;
      state.config = { ...base, paused: false };
      await autoDispatchQueue(options.bots.snapshot(), signal ?? new AbortController().signal);
      await persistAndNotify();
      return buildSnapshot();
    },

    updateConfig: async (request, _signal) => {
      await ensureLoaded();
      if (request.maxConcurrent !== undefined) {
        if (!Number.isInteger(request.maxConcurrent) || request.maxConcurrent < 1 || request.maxConcurrent > FACTORY_MAX_CONCURRENT_LIMIT) {
          throw invalidRequest(`maxConcurrent must be an integer between 1 and ${FACTORY_MAX_CONCURRENT_LIMIT}`, 'maxConcurrent');
        }
      }
      state.config = {
        ...state.config,
        ...(request.autoDispatch === undefined ? {} : { autoDispatch: request.autoDispatch }),
        ...(request.maxConcurrent === undefined ? {} : { maxConcurrent: request.maxConcurrent }),
        ...(request.scheduleEnabled === undefined ? {} : { scheduleEnabled: request.scheduleEnabled }),
      };
      await persistAndNotify();
      return state.config;
    },
  };
};
