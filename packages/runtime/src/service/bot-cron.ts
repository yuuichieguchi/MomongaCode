import { BOT_MIN_EVERY_SECONDS } from '@momonga/protocol';
import type { BotMissedPolicy, BotSchedule } from '@momonga/protocol';

export type ParsedCron = {
  readonly minutes: ReadonlySet<number>;
  readonly hours: ReadonlySet<number>;
  readonly daysOfMonth: ReadonlySet<number>;
  readonly months: ReadonlySet<number>;
  readonly daysOfWeek: ReadonlySet<number>;
  readonly domWildcard: boolean;
  readonly dowWildcard: boolean;
};

const MAX_CRON_SEARCH_MINUTES = 4 * 366 * 24 * 60;
const SCHEDULE_GRACE_MS = 60_000;

export const defaultScheduleGraceMs = (schedule: BotSchedule): number =>
  schedule.mode === 'every' ? Math.min(SCHEDULE_GRACE_MS, Math.floor((schedule.intervalSeconds * 1000) / 2)) : SCHEDULE_GRACE_MS;

const parseIntStrict = (raw: string, fieldName: string): number => {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`invalid cron ${fieldName} token: ${raw}`);
  }
  return Number.parseInt(raw, 10);
};

const parseCronField = (
  raw: string,
  min: number,
  max: number,
  fieldName: string,
  mapValue?: (value: number) => number,
): { values: Set<number>; wildcard: boolean } => {
  const trimmed = raw.trim();
  if (trimmed === '') throw new Error(`empty cron ${fieldName} field`);
  const values = new Set<number>();
  const wildcard = trimmed === '*';
  for (const part of trimmed.split(',')) {
    const token = part.trim();
    if (token === '') throw new Error(`empty cron ${fieldName} segment in "${raw}"`);
    const stepSplit = token.split('/');
    if (stepSplit.length > 2) throw new Error(`invalid cron step in ${fieldName}: "${token}"`);
    const rangePart = stepSplit[0]!;
    const step = stepSplit.length === 2 ? parseIntStrict(stepSplit[1]!, fieldName) : 1;
    if (step < 1 || step > max - min + 1) {
      throw new Error(`cron ${fieldName} step out of range: ${step}`);
    }
    let start: number;
    let end: number;
    if (rangePart === '*') {
      start = min;
      end = max;
    } else if (rangePart.includes('-')) {
      const bounds = rangePart.split('-');
      if (bounds.length !== 2) throw new Error(`invalid cron range in ${fieldName}: "${rangePart}"`);
      start = parseIntStrict(bounds[0]!, fieldName);
      end = parseIntStrict(bounds[1]!, fieldName);
      if (start > end) throw new Error(`cron ${fieldName} range start > end: "${rangePart}"`);
    } else {
      start = parseIntStrict(rangePart, fieldName);
      end = stepSplit.length === 2 ? max : start;
    }
    if (start < min || end > max) {
      throw new Error(`cron ${fieldName} value out of range (${min}-${max}): "${token}"`);
    }
    for (let current = start; current <= end; current += step) {
      values.add(mapValue === undefined ? current : mapValue(current));
    }
  }
  if (values.size === 0) throw new Error(`cron ${fieldName} matched no values`);
  return { values, wildcard };
};

export const parseCronExpression = (expression: string): ParsedCron => {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`cron expression must have 5 fields (minute hour day month weekday), got ${fields.length}`);
  }
  const minutes = parseCronField(fields[0]!, 0, 59, 'minute');
  const hours = parseCronField(fields[1]!, 0, 23, 'hour');
  const daysOfMonth = parseCronField(fields[2]!, 1, 31, 'day-of-month');
  const months = parseCronField(fields[3]!, 1, 12, 'month');
  const daysOfWeek = parseCronField(fields[4]!, 0, 7, 'day-of-week', (v) => (v === 7 ? 0 : v));
  return {
    minutes: minutes.values,
    hours: hours.values,
    daysOfMonth: daysOfMonth.values,
    months: months.values,
    daysOfWeek: daysOfWeek.values,
    domWildcard: daysOfMonth.wildcard,
    dowWildcard: daysOfWeek.wildcard,
  };
};

const matchesCron = (parsed: ParsedCron, date: Date): boolean => {
  if (!parsed.months.has(date.getMonth() + 1)) return false;
  if (!parsed.hours.has(date.getHours())) return false;
  if (!parsed.minutes.has(date.getMinutes())) return false;
  const domMatch = parsed.daysOfMonth.has(date.getDate());
  const dowMatch = parsed.daysOfWeek.has(date.getDay());
  if (parsed.domWildcard && parsed.dowWildcard) return true;
  if (parsed.domWildcard) return dowMatch;
  if (parsed.dowWildcard) return domMatch;
  return domMatch || dowMatch;
};

export const validateBotSchedule = (schedule: BotSchedule): void => {
  if (schedule.mode === 'every') {
    if (!Number.isInteger(schedule.intervalSeconds) || schedule.intervalSeconds < BOT_MIN_EVERY_SECONDS) {
      throw new Error(`every schedule intervalSeconds must be an integer >= ${BOT_MIN_EVERY_SECONDS}`);
    }
    return;
  }
  if (schedule.mode === 'cron') {
    parseCronExpression(schedule.expression);
    return;
  }
  const parsed = Date.parse(schedule.isoTime);
  if (Number.isNaN(parsed)) {
    throw new Error(`at schedule isoTime is not a valid ISO timestamp: ${schedule.isoTime}`);
  }
};

export const computeNextFireAt = (schedule: BotSchedule, fromMs: number): number | undefined => {
  validateBotSchedule(schedule);
  if (schedule.mode === 'every') {
    return fromMs + schedule.intervalSeconds * 1000;
  }
  if (schedule.mode === 'at') {
    const target = Date.parse(schedule.isoTime);
    return target > fromMs ? target : undefined;
  }
  const parsed = parseCronExpression(schedule.expression);
  const cursor = new Date(fromMs);
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);
  for (let step = 0; step < MAX_CRON_SEARCH_MINUTES; step += 1) {
    if (matchesCron(parsed, cursor)) return cursor.getTime();
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  return undefined;
};

export const previewNextFireTimes = (schedule: BotSchedule, fromMs: number, count = 3): string[] => {
  const results: string[] = [];
  let cursor = fromMs;
  for (let i = 0; i < count; i += 1) {
    const next = computeNextFireAt(schedule, cursor);
    if (next === undefined) break;
    results.push(new Date(next).toISOString());
    cursor = next;
  }
  return results;
};

export type MissedEvaluation = {
  readonly fireNow: boolean;
  readonly nextFireAt: number | undefined;
};

export const evaluateMissedSchedule = (
  schedule: BotSchedule,
  missedPolicy: BotMissedPolicy,
  _lastFireMs: number | undefined,
  nextFireMs: number,
  nowMs: number,
  graceMs = defaultScheduleGraceMs(schedule),
): MissedEvaluation => {
  if (nowMs < nextFireMs) {
    return { fireNow: false, nextFireAt: nextFireMs };
  }
  if (schedule.mode === 'at') {
    const lateness = nowMs - nextFireMs;
    if (missedPolicy === 'skip' && lateness > graceMs) {
      return { fireNow: false, nextFireAt: undefined };
    }
    return { fireNow: true, nextFireAt: undefined };
  }
  const lateness = nowMs - nextFireMs;
  const nextAfterNow = computeNextFireAt(schedule, nowMs);
  if (missedPolicy === 'skip' && lateness > graceMs) {
    return { fireNow: false, nextFireAt: nextAfterNow };
  }
  return { fireNow: true, nextFireAt: nextAfterNow };
};
