import { describe, expect, it } from 'vitest';
import { ConfigError } from '@momonga/config';
import type { HooksSettings } from '@momonga/protocol';
import { closeExpiredClients, startClientSweeper } from '../../src/service/client-sweeper.ts';
import { READY_BOUND_MS, SWEEP_MS, attachBody, expectAccepted, startClientsService } from './clients-harness.ts';
import type { ClientsEnv } from './clients-harness.ts';
import { shellFolderOfSession } from './hook-host-fixtures.ts';
import { pollFor } from './helpers.ts';

const END_HOOKS: HooksSettings = { SessionEnd: [{ hooks: [{ type: 'command', command: 'end-any.sh' }] }] };

const awaitingRecord = async (env: ClientsEnv, sessionId: string): Promise<string> => {
  const { clientId, stream } = await env.attached(attachBody(sessionId));
  expectAccepted(await env.announceMove(clientId));
  stream.close();
  await env.waitForState(clientId, 'awaiting', 'the moved record awaiting');
  return clientId;
};

describe('§3.3 (c) a drain that the client follows to its end', () => {
  it('leaves the record awaiting and writes no SessionEnd when the client ends its stream on the daemon.stopping frame', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    env.service.beginDraining();
    expect(await stream.nextFrame()).toEqual({ event: 'daemon.stopping', data: '{}' });
    stream.close();
    await stream.ended;
    const settled = await pollFor(() => env.stateOf(clientId) !== 'open', 2000, 'the record left open while the drain goes on').then(
      () => true,
      () => false,
    );
    expect({ settled, state: env.stateOf(clientId), ends: env.rowsOf(session.id, 'SessionEnd') }).not.toMatchObject({ state: 'closed' });
    await env.closeService();
    expect(env.stateOf(clientId)).toBe('awaiting');
    expect(env.rowsOf(session.id, 'SessionEnd')).toEqual([]);
  });
});

describe('§3.3 the ready-wait bound when one session has unreadable settings', () => {
  it('closes the expired record of another session with its SessionEnd', async () => {
    const env = await startClientsService({ hooks: END_HOOKS, sweepIntervalMs: 10 * READY_BOUND_MS });
    const broken = await env.createSession();
    const readable = await env.createSession();
    const brokenClient = await awaitingRecord(env, broken.id);
    const readableClient = await awaitingRecord(env, readable.id);
    env.clock.advance(READY_BOUND_MS + SWEEP_MS);
    const reported: unknown[] = [];
    const swept = await closeExpiredClients({
      store: env.store,
      clientReadyBoundMs: READY_BOUND_MS,
      hooksOf: async (sessionId) => {
        if (sessionId === broken.id) throw new ConfigError('/work/broken/.momonga/settings.json: not JSON');
        return END_HOOKS;
      },
      shellFolderOf: shellFolderOfSession(env.store),
      onError: (error: unknown) => void reported.push(error),
    } as Parameters<typeof closeExpiredClients>[0]).then(
      (closed) => ({ failed: false, closed }),
      (error: unknown) => ({ failed: true, closed: [] as string[], error }),
    );
    expect({ readable: env.stateOf(readableClient), ends: env.rowsOf(readable.id, 'SessionEnd').map((row) => row.command) }).toEqual({ readable: 'closed', ends: ['end-any.sh'] });
    expect(swept.closed).toContain(readableClient);
    expect(env.stateOf(brokenClient)).not.toBe('open');
    expect({ broken: env.stateOf(brokenClient), ends: env.rowsOf(broken.id, 'SessionEnd'), reported: reported.map((error) => error instanceof ConfigError) }).toEqual({ broken: 'closed', ends: [], reported: [true] });
  });
});

const UNREADABLE = (): ConfigError => new ConfigError('/work/a/.momonga/settings.json: not JSON');

const configErrors = (errors: readonly unknown[]): unknown[] => errors.filter((error) => error instanceof ConfigError);

const settledWithin = (condition: () => boolean, description: string): Promise<boolean> => pollFor(condition, 2000, description).then(
  () => true,
  () => false,
);

const sweepWith = (env: ClientsEnv, hooksOf: (sessionId: string) => Promise<HooksSettings>, reported: unknown[]) =>
  closeExpiredClients({
    store: env.store,
    clientReadyBoundMs: READY_BOUND_MS,
    hooksOf,
    shellFolderOf: shellFolderOfSession(env.store),
    onError: (error: unknown) => void reported.push(error),
  } as Parameters<typeof closeExpiredClients>[0]).then(
    (closed) => ({ failed: false, closed }),
    (error: unknown) => ({ failed: true, closed: [] as string[], error }),
  );

describe('§3.3 settings that cannot be read when a record is closed', () => {
  it('detach: answers 204, closes the record with no SessionEnd row and no values, and reports the error once; a second detach reports nothing', async () => {
    const env = await startClientsService({ hooks: END_HOOKS, sweepIntervalMs: 10 * READY_BOUND_MS });
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id, { values: { SURFACE_ID: 'pane-9' } }));
    env.hooksFailures.set(session.id, UNREADABLE());
    const first = await env.detach(clientId, 'prompt_input_exit');
    expect({ status: first.status, state: env.stateOf(clientId), ends: env.rowsOf(session.id, 'SessionEnd'), reported: configErrors(env.errors).length }).toEqual({ status: 204, state: 'closed', ends: [], reported: 1 });
    expect(env.store.clients.get(clientId)?.values).toBeNull();
    const second = await env.detach(clientId, 'other');
    expect({ status: second.status, reported: configErrors(env.errors).length, ends: env.rowsOf(session.id, 'SessionEnd') }).toEqual({ status: 204, reported: 1, ends: [] });
  });

  it('detach: no SessionEnd of that record is written later, also after the settings are readable again', async () => {
    const env = await startClientsService({ hooks: END_HOOKS, sweepIntervalMs: 10 * READY_BOUND_MS });
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id));
    env.hooksFailures.set(session.id, UNREADABLE());
    expect((await env.detach(clientId, 'prompt_input_exit')).status).toBe(204);
    env.hooksFailures.delete(session.id);
    expect((await env.detach(clientId, 'prompt_input_exit')).status).toBe(204);
    env.clock.advance(READY_BOUND_MS + SWEEP_MS);
    const reported: unknown[] = [];
    await sweepWith(env, async () => END_HOOKS, reported);
    expect({ state: env.stateOf(clientId), ends: env.rowsOf(session.id, 'SessionEnd'), reported }).toEqual({ state: 'closed', ends: [], reported: [] });
  });

  it('the client ending its stream: closes the record with no SessionEnd row and reports the error once', async () => {
    const env = await startClientsService({ hooks: END_HOOKS, sweepIntervalMs: 10 * READY_BOUND_MS });
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    env.hooksFailures.set(session.id, UNREADABLE());
    stream.close();
    await stream.ended;
    const settled = await settledWithin(() => env.stateOf(clientId) === 'closed' && configErrors(env.errors).length > 0, 'the record closed by its stream end');
    expect({ settled, state: env.stateOf(clientId), ends: env.rowsOf(session.id, 'SessionEnd'), reported: configErrors(env.errors).length }).toEqual({ settled: true, state: 'closed', ends: [], reported: 1 });
    env.hooksFailures.delete(session.id);
    expect((await env.detach(clientId, 'other')).status).toBe(204);
    expect(env.rowsOf(session.id, 'SessionEnd')).toEqual([]);
  });

  it('the bound: closes the record with no SessionEnd row, reports once, and a later sweep with readable settings writes none', async () => {
    const env = await startClientsService({ hooks: END_HOOKS, sweepIntervalMs: 10 * READY_BOUND_MS });
    const session = await env.createSession();
    const clientId = await awaitingRecord(env, session.id);
    env.clock.advance(READY_BOUND_MS + SWEEP_MS);
    const reported: unknown[] = [];
    const swept = await sweepWith(env, async () => {
      throw UNREADABLE();
    }, reported);
    expect({ failed: swept.failed, closed: swept.closed, state: env.stateOf(clientId), ends: env.rowsOf(session.id, 'SessionEnd'), reported: configErrors(reported).length }).toEqual({ failed: false, closed: [clientId], state: 'closed', ends: [], reported: 1 });
    env.clock.advance(READY_BOUND_MS + SWEEP_MS);
    const later: unknown[] = [];
    await sweepWith(env, async () => END_HOOKS, later);
    expect({ ends: env.rowsOf(session.id, 'SessionEnd'), later }).toEqual({ ends: [], later: [] });
  });

  it('replaces: the old record is closed with no SessionEnd row and the error reported once, the new record is opened with its SessionStart', async () => {
    const hooks: HooksSettings = { ...END_HOOKS, SessionStart: [{ hooks: [{ type: 'command', command: 'start-any.sh' }] }] };
    const env = await startClientsService({ hooks, sweepIntervalMs: 10 * READY_BOUND_MS });
    const leaving = await env.createSession();
    const next = await env.createSession();
    const old = await env.attached(attachBody(leaving.id));
    env.hooksFailures.set(leaving.id, UNREADABLE());
    const opened = await env.openClient(attachBody(next.id, { source: 'clear', replaces: old.clientId }));
    expect(opened.status).toBe(201);
    expect({ old: env.stateOf(old.clientId), ends: env.rowsOf(leaving.id, 'SessionEnd'), starts: env.rowsOf(next.id, 'SessionStart').map((row) => row.command), reported: configErrors(env.errors).length }).toEqual({
      old: 'closed',
      ends: [],
      starts: ['start-any.sh'],
      reported: 1,
    });
    opened.close();
  });

  it('a failure that is not a ConfigError on detach leaves the record open and is reported', async () => {
    const env = await startClientsService({ hooks: END_HOOKS, sweepIntervalMs: 10 * READY_BOUND_MS });
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id));
    const failure = new Error('the session vanished from the settings cache');
    env.hooksFailures.set(session.id, failure);
    await env.detach(clientId, 'prompt_input_exit');
    expect({ state: env.stateOf(clientId), ends: env.rowsOf(session.id, 'SessionEnd'), reported: env.errors.includes(failure) }).toEqual({ state: 'open', ends: [], reported: true });
  });

  it('a failure that is not a ConfigError in the sweep leaves that record awaiting, is reported, and the expired record of another session is still closed with its SessionEnd', async () => {
    const env = await startClientsService({ hooks: END_HOOKS, sweepIntervalMs: 10 * READY_BOUND_MS });
    const failing = await env.createSession();
    const readable = await env.createSession();
    const failingClient = await awaitingRecord(env, failing.id);
    const readableClient = await awaitingRecord(env, readable.id);
    env.clock.advance(READY_BOUND_MS + SWEEP_MS);
    const failure = new Error('the session vanished from the settings cache');
    const reported: unknown[] = [];
    const swept = await sweepWith(env, async (sessionId) => {
      if (sessionId === failing.id) throw failure;
      return END_HOOKS;
    }, reported);
    expect({
      failed: swept.failed,
      closed: swept.closed,
      failing: env.stateOf(failingClient),
      readable: env.stateOf(readableClient),
      ends: env.rowsOf(readable.id, 'SessionEnd').map((row) => row.command),
      failingEnds: env.rowsOf(failing.id, 'SessionEnd'),
      reported,
    }).toEqual({ failed: false, closed: [readableClient], failing: 'awaiting', readable: 'closed', ends: ['end-any.sh'], failingEnds: [], reported: [failure] });
  });

  it('the sweeper still runs its hook work in a sweep where one record could not be closed', async () => {
    const env = await startClientsService({ hooks: END_HOOKS, sweepIntervalMs: 10 * READY_BOUND_MS });
    const failing = await env.createSession();
    const readable = await env.createSession();
    const failingClient = await awaitingRecord(env, failing.id);
    const readableClient = await awaitingRecord(env, readable.id);
    env.clock.advance(READY_BOUND_MS + SWEEP_MS);
    const failure = new Error('the session vanished from the settings cache');
    const reported: unknown[] = [];
    let hookWork = 0;
    const sweeper = startClientSweeper({
      store: env.store,
      timers: env.timers,
      intervalMs: SWEEP_MS,
      clientReadyBoundMs: READY_BOUND_MS,
      hooksOf: async (sessionId) => {
        if (sessionId === failing.id) throw failure;
        return END_HOOKS;
      },
      shellFolderOf: shellFolderOfSession(env.store),
      hookWork: async () => {
        hookWork += 1;
      },
      onError: (error) => void reported.push(error),
    });
    await env.timers.advanceAsync(SWEEP_MS);
    await pollFor(() => hookWork > 0 || reported.length > 0, 2000, 'the sweep ran').catch(() => undefined);
    await sweeper.close();
    expect({ hookWork: hookWork > 0, failing: env.stateOf(failingClient), readable: env.stateOf(readableClient), reported }).toEqual({ hookWork: true, failing: 'awaiting', readable: 'closed', reported: [failure] });
  });
});
