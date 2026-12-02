import { describe, expect, it } from 'vitest';
import { resetLineOf } from '../../src/tui/reset-line.ts';

const utc = (text: string): number => Date.parse(`${text}Z`);

describe('the reset line of a usage stop (sign-in.md 13.5, D16)', () => {
  it.each([
    ['a later time of the same Tokyo day', '2026-12-01T03:00:00', '2026-12-01T13:01:00', 'Asia/Tokyo', 'Resets at 22:01 (Asia/Tokyo).'],
    ['the next Tokyo day', '2026-12-01T03:00:00', '2026-12-02T00:00:00', 'Asia/Tokyo', 'Resets at Dec 2, 09:00 (Asia/Tokyo).'],
    ['Tokyo midnight that is still the same UTC day', '2026-12-01T14:59:00', '2026-12-01T15:00:00', 'Asia/Tokyo', 'Resets at Dec 2, 00:00 (Asia/Tokyo).'],
    ['the same Tokyo day that spans two UTC days', '2026-11-30T15:00:00', '2026-12-01T14:59:00', 'Asia/Tokyo', 'Resets at 23:59 (Asia/Tokyo).'],
    ['a later time of the same UTC day, zero-padded', '2026-12-01T00:00:00', '2026-12-01T09:05:00', 'UTC', 'Resets at 09:05 (UTC).'],
    ['one minute after UTC midnight', '2026-12-01T00:00:00', '2026-12-01T00:01:00', 'UTC', 'Resets at 00:01 (UTC).'],
    ['the next UTC day just after midnight', '2026-12-01T23:00:00', '2026-12-02T00:30:00', 'UTC', 'Resets at Dec 2, 00:30 (UTC).'],
    ['exactly UTC midnight of the next day', '2026-12-01T20:00:00', '2026-12-02T00:00:00', 'UTC', 'Resets at Dec 2, 00:00 (UTC).'],
    ['exactly one day later', '2026-12-01T10:00:00', '2026-12-02T10:00:00', 'UTC', 'Resets at Dec 2, 10:00 (UTC).'],
    ['the first day of the next year', '2026-12-31T12:00:00', '2027-01-01T01:02:00', 'UTC', 'Resets at Jan 1, 01:02 (UTC).'],
    ['the same day of the month in the next month', '2026-11-02T10:00:00', '2026-12-02T08:00:00', 'UTC', 'Resets at Dec 2, 08:00 (UTC).'],
    ['a two-digit day of the month', '2026-12-01T10:00:00', '2026-12-12T10:00:00', 'UTC', 'Resets at Dec 12, 10:00 (UTC).'],
    ['the same New York day that spans two UTC days', '2026-12-01T23:00:00', '2026-12-02T04:30:00', 'America/New_York', 'Resets at 23:30 (America/New_York).'],
    ['across the New York daylight-saving start', '2026-03-08T06:30:00', '2026-03-08T07:30:00', 'America/New_York', 'Resets at 03:30 (America/New_York).'],
  ])('%s', (_case, now, end, zone, line) => {
    expect(resetLineOf(utc(end), utc(now), zone)).toBe(line);
  });

  it('gives no line when the end is the current time', () => {
    const now = utc('2026-12-01T03:00:00');
    expect(resetLineOf(now, now, 'Asia/Tokyo')).toBeUndefined();
  });

  it('gives no line when the end is before the current time', () => {
    expect(resetLineOf(utc('2026-12-01T02:59:59'), utc('2026-12-01T03:00:00'), 'Asia/Tokyo')).toBeUndefined();
  });

  it('gives a line one millisecond after the current time', () => {
    const now = utc('2026-12-01T03:00:00');
    expect(resetLineOf(now + 1, now, 'Asia/Tokyo')).toBe('Resets at 12:00 (Asia/Tokyo).');
  });
});
