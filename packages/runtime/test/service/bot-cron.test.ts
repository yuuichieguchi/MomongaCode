import { describe, expect, it } from 'vitest';
import { BOT_DEFAULT_MISSED_POLICY } from '@momonga/protocol';
import { computeNextFireAt, evaluateMissedSchedule, parseCronExpression, previewNextFireTimes, validateBotSchedule } from '../../src/service/bot-cron.ts';

describe('bot-cron', () => {
  it('parses valid 5-field cron expressions and rejects invalid ones', () => {
    const parsed = parseCronExpression('*/15 9-17 * * 1-5');
    expect(parsed.minutes.has(0)).toBe(true);
    expect(parsed.minutes.has(15)).toBe(true);
    expect(parsed.minutes.has(30)).toBe(true);
    expect(parsed.minutes.has(45)).toBe(true);
    expect(parsed.hours.has(9)).toBe(true);
    expect(parsed.hours.has(17)).toBe(true);
    expect(parsed.daysOfWeek.has(1)).toBe(true);
    expect(parsed.daysOfWeek.has(5)).toBe(true);
    expect(parsed.daysOfWeek.has(0)).toBe(false);

    expect(() => parseCronExpression('0 9 * *')).toThrow();
    expect(() => parseCronExpression('61 9 * * *')).toThrow();
    expect(() => parseCronExpression('0 25 * * *')).toThrow();
  });

  it('validates every, cron, and at schedules', () => {
    expect(() => validateBotSchedule({ mode: 'every', intervalSeconds: 10 })).not.toThrow();
    expect(() => validateBotSchedule({ mode: 'every', intervalSeconds: 5 })).toThrow();
    expect(() => validateBotSchedule({ mode: 'at', isoTime: 'not-a-date' })).toThrow();
  });

  it('computes next fire timestamps and previews', () => {
    const base = Date.parse('2026-12-31T08:00:00.000Z');
    const nextEvery = computeNextFireAt({ mode: 'every', intervalSeconds: 60 }, base);
    expect(nextEvery).toBe(base + 60_000);

    const previews = previewNextFireTimes({ mode: 'every', intervalSeconds: 120 }, base, 3);
    expect(previews).toEqual([
      '2026-12-31T08:02:00.000Z',
      '2026-12-31T08:04:00.000Z',
      '2026-12-31T08:06:00.000Z',
    ]);
  });

  it('defaults missed schedule policy to skip (Grok Bot behavior) and supports coalesce', () => {
    expect(BOT_DEFAULT_MISSED_POLICY).toBe('skip');
    const schedule = { mode: 'every' as const, intervalSeconds: 300 };
    const nextFire = Date.parse('2026-12-31T08:00:00.000Z');
    const nowAfterSleep = Date.parse('2026-12-31T08:30:00.000Z');

    const defaultResult = evaluateMissedSchedule(schedule, BOT_DEFAULT_MISSED_POLICY, undefined, nextFire, nowAfterSleep);
    expect(defaultResult.fireNow).toBe(false);
    expect(defaultResult.nextFireAt).toBe(nowAfterSleep + 300_000);

    const coalesced = evaluateMissedSchedule(schedule, 'coalesce', undefined, nextFire, nowAfterSleep);
    expect(coalesced.fireNow).toBe(true);
    expect(coalesced.nextFireAt).toBe(nowAfterSleep + 300_000);
  });

  it('finds leap-day cron fire dates across up to 4 years', () => {
    const afterLeap = new Date(2025, 2, 1, 0, 0, 0, 0).getTime();
    const next = computeNextFireAt({ mode: 'cron', expression: '0 0 29 2 *' }, afterLeap);
    expect(next).toBe(new Date(2028, 1, 29, 0, 0, 0, 0).getTime());
  });

  it('caps every-schedule skip grace to half the interval', () => {
    const schedule = { mode: 'every' as const, intervalSeconds: 10 };
    const nextFire = Date.parse('2026-12-31T08:00:00.000Z');
    const lateByEightSec = nextFire + 8_000;
    const result = evaluateMissedSchedule(schedule, 'skip', undefined, nextFire, lateByEightSec);
    expect(result.fireNow).toBe(false);
    expect(result.nextFireAt).toBe(lateByEightSec + 10_000);
  });
});
