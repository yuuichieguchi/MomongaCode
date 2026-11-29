import { describe, expect, it } from 'vitest';
import type { RuntimeClient } from '../../src/client/runtime-client.ts';
import type { CliClock } from '../../src/ports.ts';
import { ReconnectBoundExceeded, SessionStreamLost, followSession } from '../../src/run/follow.ts';
import { RECONNECTING_TEXT } from '../../src/tui/screen/waiting-row.tsx';
import { virtualClock } from '../fake-supervisor.ts';
import { errno } from './client-fixtures.ts';

const BOUND_MS = 1000;

describe('main\'s follow loop for the session stream, which the client stream reuses, is unchanged (design §3.3, C2 rows j and k)', () => {
  it('backs off 100, 200, 400 and 800 ms with random 0.5, restores the daemon before each reopen, and fails with SessionStreamLost at the bound', async () => {
    const base = virtualClock();
    const sleeps: number[] = [];
    const clock: CliClock = { ...base, sleep: async (ms, signal) => { sleeps.push(ms); await base.sleep(ms, signal); } };
    let opens = 0;
    let restores = 0;
    const client = {
      streamSessionEvents: async function* () {
        opens += 1;
        yield* [];
        throw errno('ECONNREFUSED');
      },
    } as unknown as RuntimeClient;
    const lost = followSession({
      client,
      clock,
      random: () => 0.5,
      sessionId: 'session-1',
      after: 0,
      reconnectBoundMs: BOUND_MS,
      signal: new AbortController().signal,
      restoreConnection: async () => {
        restores += 1;
      },
      onEvent: () => undefined,
      onDaemonStopping: () => undefined,
    });
    await expect(lost).rejects.toBeInstanceOf(SessionStreamLost);
    await expect(lost).rejects.toThrow('lost the event stream of session session-1 and could not reconnect within 1000 ms');
    expect(sleeps).toEqual([100, 200, 400, 800]);
    expect(restores).toBe(4);
    expect(opens).toBe(5);
  });

  it('keeps the texts the person sees for the streams main has', () => {
    expect(RECONNECTING_TEXT).toBe('reconnecting to the daemon');
    expect(new ReconnectBoundExceeded('run-1', BOUND_MS, undefined).message).toBe('lost the event stream of run run-1 and could not reconnect within 1000 ms');
    expect(new SessionStreamLost('session-1', BOUND_MS, undefined).message).toBe('lost the event stream of session session-1 and could not reconnect within 1000 ms');
  });
});
