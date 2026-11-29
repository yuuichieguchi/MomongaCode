import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS, driveFakeTime } from '@momonga/testkit';
import type { Session } from '@momonga/store';
import { SERVER, clientFixture, gatedServer, runOf, sessionOf, toolSetOf as listedSetOf } from './mcp-client-fixtures.ts';
import type { ClientFixture } from './mcp-client-fixtures.ts';
import type { Gate, GateAnswer } from '../../../mcp/test/headers-helper-fakes.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const CONNECT_OPENING = 'server/discover';
const FAILURES_THAT_OPEN = 3;

const unavailableServer = async (): Promise<Gate> => {
  const gate = await gatedServer();
  gate.answer = (): GateAnswer => 503;
  return gate;
};

const plainServer = (gate: Gate) => ({ mcpServers: { [SERVER]: { type: 'http', url: gate.url } } });

const listFailures = (notices: readonly string[]): string[] => notices.filter((notice) => notice.includes('failed to list tools'));

const RECONNECT_BACKOFF_MAX_MS = 5_000;

const toolSetOf = async (f: ClientFixture, session: Session, runId: string, listing: { runStart?: true } = {}) => {
  let done = false;
  const listed = listedSetOf(f, session, runId, listing).finally(() => {
    done = true;
  });
  await driveFakeTime(f.timers, { done: () => done, horizonAt: f.timers.monotonicMs() + RECONNECT_BACKOFF_MAX_MS, description: 'the tool set of the run' });
  return listed;
};

const attemptsOf = (gate: Gate): number => gate.rpc(CONNECT_OPENING).length;

const runStartOf = async (f: ClientFixture, session: Session) => toolSetOf(f, session, await runOf(f.store, session.id), { runStart: true });

describe('the list-failure warning of an unreachable server is shown once per session and server (10.5, K13)', () => {
  it('warns at the first run of a session and not at its next run', async () => {
    const gate = await unavailableServer();
    const f = await clientFixture({ user: plainServer(gate) });
    const session = sessionOf(f.store, f.temp.project);

    const first = await runStartOf(f, session);
    const second = await runStartOf(f, session);

    expect(listFailures(first.notices)).toHaveLength(1);
    expect(listFailures(second.notices)).toEqual([]);
  });

  it('does not warn again after a generation switch', async () => {
    const gate = await unavailableServer();
    const f = await clientFixture({ user: plainServer(gate) });
    const session = sessionOf(f.store, f.temp.project);
    await runStartOf(f, session);
    const next = await clientFixture({ user: {}, temp: f.temp, generation: 2 });

    const later = await runStartOf(next, session);

    expect(listFailures(later.notices)).toEqual([]);
  });
});

describe('a run start tries to connect a server whose breaker is open (10.5, K13)', () => {
  it('reaches the server at every run start, also after three failures opened the breaker', async () => {
    const gate = await unavailableServer();
    const f = await clientFixture({ user: plainServer(gate) });
    const session = sessionOf(f.store, f.temp.project);

    for (const _run of [1, 2, 3, 4, 5]) await runStartOf(f, session);

    expect(attemptsOf(gate)).toBe(5);
  });
});

describe('the run start comes from the caller of the listing, never from the pool cache (10.5)', () => {
  it('fails fast without reaching the server for a listing without runStart, in a run this process never held a pool for', async () => {
    const gate = await unavailableServer();
    const f = await clientFixture({ user: plainServer(gate) });
    const session = sessionOf(f.store, f.temp.project);
    for (let failure = 0; failure < FAILURES_THAT_OPEN; failure += 1) await runStartOf(f, session);
    expect(attemptsOf(gate)).toBe(FAILURES_THAT_OPEN);

    await toolSetOf(f, session, await runOf(f.store, session.id));

    expect(attemptsOf(gate)).toBe(FAILURES_THAT_OPEN);
  });

  it('counts only the listings with runStart as run starts', async () => {
    const gate = await unavailableServer();
    const f = await clientFixture({ user: plainServer(gate) });
    const session = sessionOf(f.store, f.temp.project);
    for (let failure = 0; failure < FAILURES_THAT_OPEN; failure += 1) await runStartOf(f, session);

    await toolSetOf(f, session, await runOf(f.store, session.id));
    await toolSetOf(f, session, await runOf(f.store, session.id));
    await runStartOf(f, session);

    expect(attemptsOf(gate)).toBe(FAILURES_THAT_OPEN + 1);
  });
});
