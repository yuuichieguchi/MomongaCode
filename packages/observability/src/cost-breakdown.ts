import { describeMoney, moneyAmountOf, moneyTallyOf, unpricedCallsOf } from './money-line.ts';
import { CACHE_READ_TEXT, isCacheReadReported } from './cache-reads.ts';
import type { CallBilling } from './cost.ts';
import type { CallPrice } from './money-line.ts';
import { CACHE_MISS_CAUSES, RUN_ROLE, UNPRICED_CODE_TEXT, escapeTerminalLine } from '@momonga/protocol';
import type { CacheMissCause, PrefixEvent, UnpricedCode } from '@momonga/protocol';

export type BreakdownAnatomy = {
  layers: Readonly<Record<string, number | Readonly<Record<string, number>> | undefined>>;
};

export type BreakdownPrefix = { broken: false } | { broken: true; causes: readonly PrefixEvent[] };

export type BreakdownCall = {
  runId: string;
  step?: number;
  role?: string;
  provider: string;
  model: string;
  target?: string;
  billing: CallBilling;
  at: Date;
  price: CallPrice;
  anatomy?: BreakdownAnatomy;
  prefix?: BreakdownPrefix;
  usage: { inputTokens: number; cachedInputTokens?: number; cacheWriteInputTokens: number; outputTokens: number; reasoningTokens: number };
  timing?: { firstEventMs?: number; durationMs: number };
};

export type TimingSummary = { median: number; p95: number; n: number };

export type RoleBreakdown = {
  calls: number;
  timeToFirstToken: TimingSummary | null;
  duration: TimingSummary | null;
  totalDurationMs: number | null;
  timingNotRecorded: number;
};

export type UnpricedCall = { runId: string; provider: string; model: string; step?: number; code: UnpricedCode; reason: string };

export type InconsistentUsage = { runId: string; provider: string; model: string; step?: number; reason: string };

export type CauseCounts = Partial<Record<CacheMissCause, number>>;

export type CostBreakdown = {
  calls: number;
  layers: { estimated: true; shares: Record<string, number>; tokens: Record<string, number>; callsWithoutAnatomy: number };
  billed: {
    inputTokens: number;
    reportedInputTokens: number | null;
    uncachedInputTokens: number | null;
    cacheReadTokens: number | null;
    cacheWriteTokens: number | null;
    outputTokens: number;
    reasoningTokens: number;
  };
  cacheHitRatio: number | null;
  cacheBreaks: CauseCounts;
  cacheMissCauses: CauseCounts;
  timeToFirstToken: TimingSummary | null;
  duration: TimingSummary | null;
  roles: Record<string, RoleBreakdown>;
  cost: { amount: number | null; currency: 'USD'; unpricedCalls: number; unpriced: Partial<Record<UnpricedCode, number>>; priceNotRecordedCalls: number; legacyPrecisionCalls: number; priceVersions: string[] };
  plan: { calls: number; inputTokens: number; outputTokens: number };
  unpriced: UnpricedCall[];
  inconsistentUsage: InconsistentUsage[];
  cacheReadNotReported: number;
  callsWithoutResponseId: number;
  unjoined: UnjoinedRecord[];
};

export type UnjoinedRecord = { runId: string; step?: number; reason: string };

export type CostBreakdownOptions = { unjoined?: readonly UnjoinedRecord[]; callsWithoutResponseId?: number };

const roleOf = (call: BreakdownCall): string => call.role ?? RUN_ROLE;

const isMain = (call: BreakdownCall): boolean => roleOf(call) === RUN_ROLE;

const countCauses = (causes: readonly CacheMissCause[]): CauseCounts => {
  const counts: CauseCounts = {};
  for (const cause of CACHE_MISS_CAUSES) {
    const count = causes.filter((entry) => entry === cause).length;
    if (count > 0) counts[cause] = count;
  }
  return counts;
};

const breakCausesOf = (prefix: BreakdownPrefix | undefined): CacheMissCause[] => {
  if (prefix === undefined || !prefix.broken) return [];
  return prefix.causes.length === 0 ? ['unexplained'] : [...prefix.causes];
};

const missCausesOf = (calls: readonly BreakdownCall[]): CacheMissCause[] => {
  const misses: CacheMissCause[] = [];
  const byRun = new Map<string, BreakdownCall[]>();
  for (const call of calls) {
    let list = byRun.get(call.runId);
    if (list === undefined) {
      list = [];
      byRun.set(call.runId, list);
    }
    list.push(call);
  }
  for (const runCalls of byRun.values()) {
    const ordered = runCalls.sort((left, right) => left.at.getTime() - right.at.getTime());
    let previousMain: BreakdownCall | undefined;
    let sideTargetsSincePreviousMain = new Set<string>();
    for (const call of ordered) {
      if (!isMain(call)) {
        if (call.target !== undefined) sideTargetsSincePreviousMain.add(call.target);
        continue;
      }
      if (call.usage.cachedInputTokens === 0) {
        const [recorded] = breakCausesOf(call.prefix);
        if (recorded !== undefined) misses.push(recorded);
        else if (previousMain !== undefined && previousMain.target !== undefined && call.target !== undefined && previousMain.target !== call.target) misses.push('target_changed');
        else if (previousMain !== undefined && call.target !== undefined && sideTargetsSincePreviousMain.has(call.target)) misses.push('side_call');
        else misses.push('unexplained');
      }
      previousMain = call;
      sideTargetsSincePreviousMain = new Set();
    }
  }
  return misses;
};

const MEDIAN_RANK = 0.5;
const P95_RANK = 0.95;

const nearestRank = (sorted: readonly number[], rank: number): number => sorted[Math.ceil(rank * sorted.length) - 1] as number;

const summarize = (values: readonly number[]): TimingSummary | null => {
  if (values.length === 0) return null;
  const sorted = values.toSorted((left, right) => left - right);
  return { median: nearestRank(sorted, MEDIAN_RANK), p95: nearestRank(sorted, P95_RANK), n: sorted.length };
};

const layerEntriesOf = (anatomy: BreakdownAnatomy): [string, number][] =>
  Object.entries(anatomy.layers).flatMap(([name, value]): [string, number][] => {
    if (value === undefined) return [];
    if (typeof value === 'number') return [[name, value]];
    return Object.entries(value).map(([inner, tokens]): [string, number] => [`${name}.${inner}`, tokens]);
  });

export const buildCostBreakdown = (calls: readonly BreakdownCall[], options: CostBreakdownOptions): CostBreakdown => {
  const layerTokens = new Map<string, number>();
  let callsWithoutAnatomy = 0;
  const totals = { inputTokens: 0, outputTokens: 0, reasoningTokens: 0 };
  const split = { calls: 0, reportedInputTokens: 0, uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const byRole = new Map<string, { calls: number; firstEvents: number[]; durations: number[]; notRecorded: number }>();
  const unpriced: UnpricedCall[] = [];
  const inconsistentUsage: InconsistentUsage[] = [];
  const plan = { calls: 0, inputTokens: 0, outputTokens: 0 };
  let cacheReadNotReported = 0;
  for (const call of calls) {
    if (call.anatomy === undefined) {
      callsWithoutAnatomy += 1;
    } else {
      for (const [name, tokens] of layerEntriesOf(call.anatomy)) layerTokens.set(name, (layerTokens.get(name) ?? 0) + tokens);
    }
    const { usage } = call;
    const identity = { runId: call.runId, provider: call.provider, model: call.model, ...(call.step === undefined ? {} : { step: call.step }) };
    if (!isCacheReadReported(usage)) {
      cacheReadNotReported += 1;
    } else if (usage.cachedInputTokens + usage.cacheWriteInputTokens > usage.inputTokens) {
      inconsistentUsage.push({
        ...identity,
        reason: `cached input (${usage.cachedInputTokens}) and written input (${usage.cacheWriteInputTokens}) together exceed the input (${usage.inputTokens})`,
      });
    } else {
      split.calls += 1;
      split.reportedInputTokens += usage.inputTokens;
      split.cacheReadTokens += usage.cachedInputTokens;
      split.cacheWriteTokens += usage.cacheWriteInputTokens;
      split.uncachedInputTokens += usage.inputTokens - usage.cachedInputTokens - usage.cacheWriteInputTokens;
    }
    totals.inputTokens += usage.inputTokens;
    totals.outputTokens += usage.outputTokens;
    totals.reasoningTokens += usage.reasoningTokens;
    const role = roleOf(call);
    const group = byRole.get(role) ?? { calls: 0, firstEvents: [], durations: [], notRecorded: 0 };
    byRole.set(role, group);
    group.calls += 1;
    if (call.timing === undefined) {
      group.notRecorded += 1;
    } else {
      if (call.timing.firstEventMs !== undefined) group.firstEvents.push(call.timing.firstEventMs);
      group.durations.push(call.timing.durationMs);
    }
    if (call.price.kind === 'unpriced' && call.price.code === 'plan') {
      plan.calls += 1;
      plan.inputTokens += usage.inputTokens;
      plan.outputTokens += usage.outputTokens;
    } else if (call.price.kind === 'unpriced') {
      unpriced.push({ ...identity, code: call.price.code, reason: call.price.reason });
    }
  }
  const money = moneyTallyOf(calls.map((call) => call.price));
  const splitAbsent = calls.length > 0 && split.calls === 0;
  const billed = {
    inputTokens: totals.inputTokens,
    reportedInputTokens: splitAbsent ? null : split.reportedInputTokens,
    uncachedInputTokens: splitAbsent ? null : split.uncachedInputTokens,
    cacheReadTokens: splitAbsent ? null : split.cacheReadTokens,
    cacheWriteTokens: splitAbsent ? null : split.cacheWriteTokens,
    outputTokens: totals.outputTokens,
    reasoningTokens: totals.reasoningTokens,
  };
  const roles: Record<string, RoleBreakdown> = Object.fromEntries(
    [...byRole].map(([role, group]) => [
      role,
      {
        calls: group.calls,
        timeToFirstToken: summarize(group.firstEvents),
        duration: summarize(group.durations),
        totalDurationMs: group.durations.length === 0 ? null : group.durations.reduce((sum, value) => sum + value, 0),
        timingNotRecorded: group.notRecorded,
      },
    ]),
  );
  const main = roles[RUN_ROLE];
  const layerTotal = [...layerTokens.values()].reduce((sum, tokens) => sum + tokens, 0);
  return {
    calls: calls.length,
    layers: {
      estimated: true,
      shares: layerTotal === 0 ? {} : Object.fromEntries([...layerTokens].map(([name, tokens]) => [name, tokens / layerTotal])),
      tokens: Object.fromEntries(layerTokens),
      callsWithoutAnatomy,
    },
    billed,
    cacheHitRatio: split.reportedInputTokens === 0 || inconsistentUsage.length > 0 ? null : split.cacheReadTokens / split.reportedInputTokens,
    cacheBreaks: countCauses(calls.filter(isMain).flatMap((call) => breakCausesOf(call.prefix))),
    cacheMissCauses: countCauses(missCausesOf(calls)),
    timeToFirstToken: main?.timeToFirstToken ?? null,
    duration: main?.duration ?? null,
    roles,
    cost: {
      amount: moneyAmountOf(money),
      currency: 'USD',
      unpricedCalls: unpricedCallsOf(money.unpriced),
      unpriced: money.unpriced,
      priceNotRecordedCalls: money.priceNotRecorded,
      legacyPrecisionCalls: money.legacyPrecisionCalls,
      priceVersions: [...money.meteredPriceVersions],
    },
    plan,
    unpriced,
    inconsistentUsage,
    cacheReadNotReported,
    callsWithoutResponseId: options.callsWithoutResponseId ?? 0,
    unjoined: [...(options.unjoined ?? [])],
  };
};

const percent = (share: number): string => `${(share * 100).toFixed(1)}%`;

const roleLine = (role: string, entry: RoleBreakdown): string => {
  const total = entry.totalDurationMs === null ? 'not recorded' : `${entry.totalDurationMs} ms`;
  const notRecorded = entry.timingNotRecorded === 0 ? '' : `; ${entry.timingNotRecorded} call(s) with no timing recorded`;
  return `role ${role}: ${entry.calls} call(s), total duration ${total}, ${timingLine('time to first token', entry.timeToFirstToken)}, ${timingLine('duration', entry.duration)}${notRecorded}`;
};

const timingLine = (label: string, summary: TimingSummary | null): string =>
  summary === null ? `${label}: not recorded` : `${label}: median ${summary.median} ms, p95 ${summary.p95} ms (n=${summary.n})`;

const causeLine = (label: string, counts: CauseCounts): string[] => {
  const entries = CACHE_MISS_CAUSES.flatMap((cause) => (counts[cause] === undefined ? [] : [`${cause} ${counts[cause]}`]));
  return entries.length === 0 ? [] : [`${label}: ${entries.join(', ')}`];
};

const splitLineOf = (breakdown: CostBreakdown): string => {
  const { billed } = breakdown;
  if (billed.reportedInputTokens === null || billed.uncachedInputTokens === null || billed.cacheReadTokens === null || billed.cacheWriteTokens === null) {
    return CACHE_READ_TEXT.splitUnavailable({ notReported: breakdown.cacheReadNotReported > 0, inconsistent: breakdown.inconsistentUsage.length > 0 });
  }
  return CACHE_READ_TEXT.split({
    reportedInputTokens: billed.reportedInputTokens,
    splitCalls: breakdown.calls - breakdown.cacheReadNotReported - breakdown.inconsistentUsage.length,
    calls: breakdown.calls,
    uncached: billed.uncachedInputTokens,
    cacheRead: billed.cacheReadTokens,
    cacheWrite: billed.cacheWriteTokens,
  });
};

const hitRatioLineOf = (breakdown: CostBreakdown): string => {
  if (breakdown.cacheHitRatio !== null) return `cache hit ratio: ${percent(breakdown.cacheHitRatio)}`;
  if (breakdown.inconsistentUsage.length > 0) return 'cache hit ratio: none (a call has inconsistent usage)';
  if (breakdown.calls > 0 && breakdown.cacheReadNotReported === breakdown.calls) return CACHE_READ_TEXT.hitRatioNotReported;
  return 'cache hit ratio: none (no input)';
};

export const formatCostBreakdown = (breakdown: CostBreakdown): string => {
  const { billed } = breakdown;
  const shares = Object.entries(breakdown.layers.shares).filter(([, tokens]) => tokens > 0);
  const layerLine =
    shares.length === 0
      ? 'layers (estimated): not recorded'
      : `layers (estimated): ${shares.map(([name, share]) => `${name} ${percent(share)}`).join(', ')}`;
  const withoutAnatomy =
    breakdown.layers.callsWithoutAnatomy === 0 ? '' : `, ${breakdown.layers.callsWithoutAnatomy} of ${breakdown.calls} call(s) have no recorded layers`;
  const cost = `cost: ${describeMoney({ calls: breakdown.calls, unpriced: breakdown.cost.unpriced, priceNotRecorded: breakdown.cost.priceNotRecordedCalls, amount: breakdown.cost.amount, meteredPriceVersions: breakdown.cost.priceVersions, legacyPrecisionCalls: breakdown.cost.legacyPrecisionCalls })}`;
  return [
    `calls: ${breakdown.calls}`,
    `${layerLine}${withoutAnatomy}`,
    ...(breakdown.inconsistentUsage.length === 0
      ? []
      : [`billed tokens by kind are incomplete: ${breakdown.inconsistentUsage.length} of ${breakdown.calls} call(s) report more cached and written input than input and are excluded from the input figures`]),
    ...(breakdown.cacheReadNotReported === 0 ? [] : [CACHE_READ_TEXT.breakdownExclusion(breakdown.cacheReadNotReported, breakdown.calls)]),
    `billed tokens: input ${billed.inputTokens}; output ${billed.outputTokens} (reasoning ${billed.reasoningTokens})`,
    splitLineOf(breakdown),
    hitRatioLineOf(breakdown),
    ...causeLine('cache breaks by cause', breakdown.cacheBreaks),
    ...causeLine('cache-miss causes', breakdown.cacheMissCauses),
    timingLine('time to first token', breakdown.timeToFirstToken),
    timingLine('duration', breakdown.duration),
    ...Object.entries(breakdown.roles).map(([role, entry]) => roleLine(role, entry)),
    ...(breakdown.callsWithoutResponseId === 0
      ? []
      : [`${breakdown.callsWithoutResponseId} calls recorded before response ids: layers and timing not recorded`]),
    cost,
    ...(breakdown.plan.calls === 0
      ? []
      : [`${UNPRICED_CODE_TEXT.plan}: ${breakdown.plan.calls} call(s), ${breakdown.plan.inputTokens} input + ${breakdown.plan.outputTokens} output tokens`]),
    ...breakdown.unpriced.map(
      (entry) => `unpriced: ${entry.provider}/${entry.model} (run ${entry.runId}${entry.step === undefined ? '' : `, step ${entry.step}`}): ${entry.reason}`,
    ),
    ...breakdown.inconsistentUsage.map(
      (entry) => `inconsistent usage: ${entry.provider}/${entry.model} (run ${entry.runId}${entry.step === undefined ? '' : `, step ${entry.step}`}): ${entry.reason}`,
    ),
    ...breakdown.unjoined.map((entry) => `unjoined: run ${entry.runId}${entry.step === undefined ? '' : `, step ${entry.step}`}: ${entry.reason}`),
  ]
    .map(escapeTerminalLine)
    .join('\n');
};
