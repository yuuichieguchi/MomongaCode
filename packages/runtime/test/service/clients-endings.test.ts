import { describe, expect, it, vi } from 'vitest';
import type { HooksSettings } from '@momonga/protocol';
import { CLIENT_STARTED_AT, NEVER_ISSUED, READY_BOUND_MS, SWEEP_MS, attachBody, expectAccepted, startClientsService } from './clients-harness.ts';
import type { ClientsEnv } from './clients-harness.ts';

const REASONS = ['clear', 'resume', 'prompt_input_exit', 'other'] as const;

const END_HOOKS: HooksSettings = {
  SessionEnd: [
    ...REASONS.map((reason) => ({ matcher: reason, hooks: [{ type: 'command' as const, command: `end-${reason}.sh` }] })),
    { hooks: [{ type: 'command', command: 'end-any.sh' }] },
  ],
};

const endFacts = (env: ClientsEnv, sessionId: string) =>
  env
    .rowsOf(sessionId, 'SessionEnd')
    .map((row) => ({ command: row.command, kind: row.kind, clientId: row.clientId, reason: row.payload['reason'], pid: row.clientPid, startedAt: row.clientStartedAt, values: env.store.hookHost.valuesOf(row.id) }))
    .sort((a, b) => a.command.localeCompare(b.command));

const expectedEnd = (clientId: string, reason: string, values: Record<string, string>, pid: number) =>
  [
    { command: 'end-any.sh', kind: 'event', clientId, reason, pid, startedAt: CLIENT_STARTED_AT, values },
    { command: `end-${reason}.sh`, kind: 'event', clientId, reason, pid, startedAt: CLIENT_STARTED_AT, values },
  ].sort((a, b) => a.command.localeCompare(b.command));

const moveAway = async (env: ClientsEnv, clientId: string, stream: { close(): void }) => {
  expectAccepted(await env.announceMove(clientId));
  stream.close();
  await env.waitForState(clientId, 'awaiting', 'the moved record awaiting');
};

describe('§3.3 DELETE /v1/clients/:clientId', () => {
  it.each(REASONS)('answers 204, closes the record and writes the SessionEnd items matching %s with its values, pid, startedAt and client_id', async (reason) => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id, { values: { SURFACE_ID: 'pane-4' }, pid: 808 }));
    const response = await env.detach(clientId, reason);
    expect(response.status).toBe(204);
    expect(env.stateOf(clientId)).toBe('closed');
    expect(endFacts(env, session.id)).toEqual(expectedEnd(clientId, reason, { SURFACE_ID: 'pane-4' }, 808));
  });

  it('answers 204 and changes nothing for a record already closed', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id));
    expect((await env.detach(clientId, 'prompt_input_exit')).status).toBe(204);
    const again = await env.detach(clientId, 'other');
    expect(again.status).toBe(204);
    expect(env.rowsOf(session.id, 'SessionEnd').map((row) => row.payload['reason'])).toEqual(['prompt_input_exit', 'prompt_input_exit']);
  });

  it('answers 204 and writes nothing for a clientId never issued', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const response = await env.detach(NEVER_ISSUED, 'other');
    expect(response.status).toBe(204);
    expect(env.rowsOf(session.id, 'SessionEnd')).toEqual([]);
  });

  it('closes an awaiting record', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id, { pid: 9 }));
    await moveAway(env, clientId, stream);
    expect((await env.detach(clientId, 'other')).status).toBe(204);
    expect(env.stateOf(clientId)).toBe('closed');
    expect(endFacts(env, session.id)).toEqual(expectedEnd(clientId, 'other', { SURFACE_ID: 'surface-1' }, 9));
  });
});

describe('§3.3 endings of the stream', () => {
  it('(e)→(c) a stream that ends after PATCH { moving: true } leaves the record awaiting and writes no SessionEnd', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    await moveAway(env, clientId, stream);
    expect(env.rowsOf(session.id, 'SessionEnd')).toEqual([]);
  });

  it('(b) a stream that ends without an announcement closes the record with SessionEnd other', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id, { values: { SURFACE_ID: 'gone' }, pid: 61 }));
    stream.close();
    await env.waitForState(clientId, 'closed', 'the record closed by its stream end');
    expect(endFacts(env, session.id)).toEqual(expectedEnd(clientId, 'other', { SURFACE_ID: 'gone' }, 61));
  });

  it('(c) a retiring generation that ends the stream itself leaves the record awaiting', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    env.role.set('retiring');
    env.service.applyRole();
    await env.service.retire(undefined);
    await stream.ended;
    expect(env.stateOf(clientId)).toBe('awaiting');
    expect(env.rowsOf(session.id, 'SessionEnd')).toEqual([]);
  });

  it('(c) a drain that ends the stream leaves the record awaiting', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    env.service.beginDraining();
    await env.closeService();
    await stream.ended;
    expect(env.stateOf(clientId)).toBe('awaiting');
    expect(env.rowsOf(session.id, 'SessionEnd')).toEqual([]);
  });

  it('(d) the serving generation marks the records of a holder found gone awaiting, and leaves its own open', async () => {
    const one = await startClientsService({ generation: 1 });
    const session = await one.createSession();
    const held = await one.attached(attachBody(session.id));
    const two = await startClientsService({ generation: 2, dbPath: one.dbPath, clock: one.clock, goneGenerations: [1] });
    const own = await two.attached(attachBody(session.id));
    const holders = vi.spyOn(two.store.clients, 'holders');
    await two.sweep(SWEEP_MS);
    await two.waitForState(held.clientId, 'awaiting', 'the record of the gone holder marked awaiting');
    expect(holders).toHaveBeenCalled();
    expect(two.stateOf(held.clientId)).toBe('awaiting');
    expect(two.stateOf(own.clientId)).toBe('open');
  });
});

describe('§3.3 the ready-wait bound of an awaiting record', () => {
  it('is closed by the serving generation once the bound has passed, with SessionEnd other, once', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id, { values: { SURFACE_ID: 'late' }, pid: 72 }));
    await moveAway(env, clientId, stream);
    await env.sweep(READY_BOUND_MS - SWEEP_MS);
    expect(env.stateOf(clientId)).toBe('awaiting');
    expect(env.rowsOf(session.id, 'SessionEnd')).toEqual([]);
    await env.sweep(2 * SWEEP_MS);
    expect(env.stateOf(clientId)).toBe('closed');
    expect(endFacts(env, session.id)).toEqual(expectedEnd(clientId, 'other', { SURFACE_ID: 'late' }, 72));
    await env.sweep(READY_BOUND_MS);
    expect(env.rowsOf(session.id, 'SessionEnd')).toHaveLength(2);
  });

  it('closes a record left by a daemon that stopped when a daemon next starts, once', async () => {
    const one = await startClientsService({ generation: 1, hooks: END_HOOKS });
    const session = await one.createSession();
    const { clientId, stream } = await one.attached(attachBody(session.id, { pid: 73 }));
    await one.closeService();
    await stream.ended;
    const two = await startClientsService({ generation: 2, dbPath: one.dbPath, clock: one.clock, hooks: END_HOOKS, goneGenerations: [1] });
    await two.sweep(READY_BOUND_MS + 2 * SWEEP_MS);
    expect(two.stateOf(clientId)).toBe('closed');
    expect(endFacts(two, session.id)).toEqual(expectedEnd(clientId, 'other', { SURFACE_ID: 'surface-1' }, 73));
    await two.sweep(READY_BOUND_MS);
    expect(two.rowsOf(session.id, 'SessionEnd')).toHaveLength(2);
  });
});
