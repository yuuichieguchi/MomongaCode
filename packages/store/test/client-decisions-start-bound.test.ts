import { describe, expect, it } from 'vitest';
import * as decisions from '../src/client-decisions.ts';
import type { ClientState } from '../src/client-decisions.ts';

type DaemonStart = (startedBefore: boolean, othersLive: readonly boolean[]) => boolean;
type BoundPassed = (state: ClientState, awaitingSince: number | null, now: number, boundMs: number) => boolean;

const decision = <T>(name: string): T => {
  const found = (decisions as Record<string, unknown>)[name];
  if (typeof found !== 'function') throw new Error(`client-decisions does not export ${name}`);
  return found as T;
};

const BOUND_MS = 120_000;
const SINCE = 1_000;

describe('§5.2 daemon stop: whether a start is a daemon start', () => {
  it.each([
    [false, [], true],
    [false, [false], true],
    [false, [false, false], true],
    [false, [true], false],
    [false, [false, true], false],
    [false, [true, true], false],
    [true, [], false],
    [true, [false], false],
    [true, [false, false], false],
    [true, [true], false],
    [true, [false, true], false],
  ] as const)('started before %s, other generations live %j: %s', (startedBefore, othersLive, expected) => {
    expect(decision<DaemonStart>('daemonStart')(startedBefore, othersLive)).toBe(expected);
  });
});

describe('§3.3 whether the ready-wait bound of a record has passed', () => {
  it.each([
    ['awaiting', SINCE, SINCE, false],
    ['awaiting', SINCE, SINCE + BOUND_MS - 1, false],
    ['awaiting', SINCE, SINCE + BOUND_MS, false],
    ['awaiting', SINCE, SINCE + BOUND_MS + 1, true],
    ['awaiting', SINCE, SINCE + 10 * BOUND_MS, true],
    ['awaiting', 0, BOUND_MS, false],
    ['awaiting', 0, BOUND_MS + 1, true],
    ['awaiting', null, SINCE + 10 * BOUND_MS, false],
    ['open', SINCE, SINCE + 10 * BOUND_MS, false],
    ['open', null, SINCE + 10 * BOUND_MS, false],
    ['closed', SINCE, SINCE + 10 * BOUND_MS, false],
    ['closed', null, SINCE + 10 * BOUND_MS, false],
  ] as const)('state %s, awaiting since %s, now %s: %s', (state, awaitingSince, now, expected) => {
    expect(decision<BoundPassed>('boundPassed')(state, awaitingSince, now, BOUND_MS)).toBe(expected);
  });
});
