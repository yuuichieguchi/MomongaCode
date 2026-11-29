import { describe, expect, it } from 'vitest';
import type { HooksSettings } from '@momonga/protocol';
import { CLIENT_STARTED_AT, KEEP_ALIVE_MS, NEVER_ISSUED, attachBody, expectAccepted, startClientsService } from './clients-harness.ts';
import type { ClientsEnv } from './clients-harness.ts';

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const START_HOOKS: HooksSettings = {
  SessionStart: [
    { matcher: 'startup', hooks: [{ type: 'command', command: 'on-startup.sh' }] },
    { matcher: 'resume', hooks: [{ type: 'command', command: 'on-resume.sh' }] },
    { matcher: 'clear', hooks: [{ type: 'command', command: 'on-clear.sh' }] },
    { hooks: [{ type: 'command', command: 'on-any-start.sh' }] },
  ],
  SessionEnd: [
    { matcher: 'clear', hooks: [{ type: 'command', command: 'end-clear.sh' }] },
    { matcher: 'resume', hooks: [{ type: 'command', command: 'end-resume.sh' }] },
    { hooks: [{ type: 'command', command: 'end-any.sh' }] },
  ],
};

const startCommands = (env: ClientsEnv, sessionId: string) =>
  env.rowsOf(sessionId, 'SessionStart').map((row) => ({ command: row.command, kind: row.kind, clientId: row.clientId, source: row.payload['source'] })).sort((a, b) => a.command.localeCompare(b.command));

describe('§3.3 POST /v1/clients opens a record and holds its stream', () => {
  it.each(['startup', 'resume', 'clear', 'command'] as const)('answers 201 with client.attached first for %s and opens the record with the reported fields, held by the serving generation', async (source) => {
    const env = await startClientsService({ generation: 7 });
    const session = await env.createSession();
    const kind = source === 'command' ? 'command' : 'tui';
    const { clientId } = await env.attached(attachBody(session.id, { kind, source, follows: source !== 'command', values: { SURFACE_ID: 's-9', EMPTY: '' }, pid: 913, startedAt: CLIENT_STARTED_AT }));
    expect(clientId).toMatch(UUIDV7);
    expect(env.store.clients.get(clientId)).toEqual({
      clientId,
      sessionId: session.id,
      kind,
      source,
      follows: source !== 'command',
      values: { SURFACE_ID: 's-9', EMPTY: '' },
      pid: 913,
      startedAt: CLIENT_STARTED_AT,
      state: 'open',
      holder: 7,
    });
  });

  it('sends keep-alive comments after client.attached', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { stream } = await env.attached(attachBody(session.id));
    await env.sweep(KEEP_ALIVE_MS);
    const next = await stream.nextFrame();
    expect(next).toEqual({ comment: 'keep-alive' });
  });

  it('gives a new clientId at every attach', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const first = await env.attached(attachBody(session.id));
    const second = await env.attached(attachBody(session.id));
    expect(second.clientId).not.toBe(first.clientId);
    expect([env.stateOf(first.clientId), env.stateOf(second.clientId)]).toEqual(['open', 'open']);
  });

  it('opens a record with no session for a folder command', async () => {
    const env = await startClientsService();
    const { clientId } = await env.attached(attachBody(undefined, { kind: 'command', source: 'command', follows: false }));
    expect(env.store.clients.get(clientId)).toMatchObject({ sessionId: null, kind: 'command', source: 'command', state: 'open' });
  });
});

describe('§4 SessionStart rows written by the attach (§5.2, §9.1)', () => {
  it.each(['startup', 'resume', 'clear'] as const)('writes the SessionStart items whose matcher matches %s, as event rows of the new clientId, and marks the session announced', async (source) => {
    const env = await startClientsService({ hooks: START_HOOKS });
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id, { source }));
    expect(startCommands(env, session.id)).toEqual(
      [
        { command: 'on-any-start.sh', kind: 'event', clientId, source },
        { command: `on-${source}.sh`, kind: 'event', clientId, source },
      ].sort((a, b) => a.command.localeCompare(b.command)),
    );
    expect(env.store.getSession(session.id)?.startAnnounced).toBe(true);
  });

  it('keeps the values, pid and startedAt of the attach on its SessionStart rows', async () => {
    const env = await startClientsService({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'on-any-start.sh' }] }] } });
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id, { values: { SURFACE_ID: 'pane-3' }, pid: 321 }));
    const rows = env.rowsOf(session.id, 'SessionStart');
    expect(rows.map((row) => ({ clientId: row.clientId, pid: row.clientPid, startedAt: row.clientStartedAt, values: env.store.hookHost.valuesOf(row.id) }))).toEqual([
      { clientId, pid: 321, startedAt: CLIENT_STARTED_AT, values: { SURFACE_ID: 'pane-3' } },
    ]);
  });

  it('writes no SessionStart rows for a command attach and leaves the session not announced', async () => {
    const env = await startClientsService({ hooks: START_HOOKS });
    const session = await env.createSession();
    await env.attached(attachBody(session.id, { kind: 'command', source: 'command', follows: false }));
    expect(env.rowsOf(session.id, 'SessionStart')).toEqual([]);
    expect(env.store.getSession(session.id)?.startAnnounced).toBe(false);
  });

  it('writes no SessionStart rows for a reconnect', async () => {
    const env = await startClientsService({ hooks: START_HOOKS });
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    expectAccepted(await env.announceMove(clientId));
    stream.close();
    await env.waitForState(clientId, 'awaiting', 'the moved record awaiting');
    await env.attached(attachBody(session.id, { source: 'reconnect', clientId }));
    expect(env.rowsOf(session.id, 'SessionStart')).toHaveLength(2);
  });

  it('writes no rows for a record without a session', async () => {
    const env = await startClientsService({ hooks: START_HOOKS });
    const session = await env.createSession();
    await env.attached(attachBody(undefined, { kind: 'command', source: 'command', follows: false }));
    expect(env.store.hookHost.rowsOf(session.id)).toEqual([]);
  });
});

describe('§3.3 reconnect', () => {
  const awaitingRecord = async (env: ClientsEnv, sessionId: string, overrides = {}) => {
    const { clientId, stream } = await env.attached(attachBody(sessionId, { kind: 'tui', source: 'resume', follows: true, values: { SURFACE_ID: 'old' }, pid: 100, ...overrides }));
    expectAccepted(await env.announceMove(clientId));
    stream.close();
    await env.waitForState(clientId, 'awaiting', 'the moved record awaiting');
    return clientId;
  };

  it('reopens an awaiting record with the same id, takes follows, values, pid and startedAt, and keeps session, kind and source', async () => {
    const env = await startClientsService({ hooks: START_HOOKS });
    const session = await env.createSession();
    const other = await env.createSession();
    const clientId = await awaitingRecord(env, session.id);
    const rowsBefore = env.store.hookHost.rowsOf(session.id).length;
    const later = '2026-11-28T11:40:00.000Z';
    const reopened = await env.attached(attachBody(other.id, { kind: 'acp', source: 'reconnect', clientId, follows: false, values: { SURFACE_ID: 'new' }, pid: 200, startedAt: later }));
    expect(reopened.clientId).toBe(clientId);
    expect(env.store.clients.get(clientId)).toMatchObject({ sessionId: session.id, kind: 'tui', source: 'resume', follows: false, values: { SURFACE_ID: 'new' }, pid: 200, startedAt: later, state: 'open' });
    expect(env.store.hookHost.rowsOf(session.id)).toHaveLength(rowsBefore);
    expect(env.store.hookHost.rowsOf(other.id)).toEqual([]);
  });

  it('answers 409 client_closed for a closed record', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id));
    expect((await env.detach(clientId, 'other')).status).toBe(204);
    const refused = await env.openClient(attachBody(session.id, { source: 'reconnect', clientId }));
    expect({ status: refused.status, code: refused.json?.error?.code }).toEqual({ status: 409, code: 'client_closed' });
  });

  it('answers 409 client_attached for an open record and leaves it unchanged', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id, { pid: 10 }));
    const refused = await env.openClient(attachBody(session.id, { source: 'reconnect', clientId, pid: 11 }));
    expect({ status: refused.status, code: refused.json?.error?.code }).toEqual({ status: 409, code: 'client_attached' });
    expect(env.store.clients.get(clientId)).toMatchObject({ state: 'open', pid: 10 });
  });

  it('answers 404 client_unknown for a clientId never issued', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const refused = await env.openClient(attachBody(session.id, { source: 'reconnect', clientId: NEVER_ISSUED }));
    expect({ status: refused.status, code: refused.json?.error?.code }).toEqual({ status: 404, code: 'client_unknown' });
  });
});

describe('§3.3 replaces', () => {
  it.each(['clear', 'resume'] as const)('closes the named record with reason %s and writes its SessionEnd rows beside the new record and its SessionStart rows', async (source) => {
    const env = await startClientsService({ hooks: START_HOOKS });
    const old = await env.createSession();
    const next = await env.createSession();
    const leaving = await env.attached(attachBody(old.id, { values: { SURFACE_ID: 'pane-1' }, pid: 55 }));
    const opened = await env.attached(attachBody(next.id, { source, replaces: leaving.clientId, values: { SURFACE_ID: 'pane-1' }, pid: 55 }));
    expect(env.stateOf(leaving.clientId)).toBe('closed');
    expect(env.stateOf(opened.clientId)).toBe('open');
    expect(
      env
        .rowsOf(old.id, 'SessionEnd')
        .map((row) => ({ command: row.command, clientId: row.clientId, reason: row.payload['reason'] }))
        .sort((a, b) => a.command.localeCompare(b.command)),
    ).toEqual([
      { command: 'end-any.sh', clientId: leaving.clientId, reason: source },
      { command: `end-${source}.sh`, clientId: leaving.clientId, reason: source },
    ]);
    expect(startCommands(env, next.id).map((row) => row.clientId)).toEqual([opened.clientId, opened.clientId]);
  });

  it('never leaves two open records of one client', async () => {
    const env = await startClientsService();
    const old = await env.createSession();
    const next = await env.createSession();
    const leaving = await env.attached(attachBody(old.id));
    const opened = await env.attached(attachBody(next.id, { source: 'clear', replaces: leaving.clientId }));
    expect([leaving.clientId, opened.clientId].map((id) => env.stateOf(id))).toEqual(['closed', 'open']);
  });

  it('opens the new record and writes no second SessionEnd when the named record is already closed', async () => {
    const env = await startClientsService({ hooks: START_HOOKS });
    const old = await env.createSession();
    const next = await env.createSession();
    const leaving = await env.attached(attachBody(old.id));
    expect((await env.detach(leaving.clientId, 'other')).status).toBe(204);
    const opened = await env.attached(attachBody(next.id, { source: 'clear', replaces: leaving.clientId }));
    expect(env.stateOf(opened.clientId)).toBe('open');
    expect(env.rowsOf(old.id, 'SessionEnd').map((row) => row.payload['reason'])).toEqual(['other']);
  });

  it('opens the new record when the named record was never issued', async () => {
    const env = await startClientsService();
    const next = await env.createSession();
    const opened = await env.attached(attachBody(next.id, { source: 'resume', replaces: NEVER_ISSUED }));
    expect(env.stateOf(opened.clientId)).toBe('open');
  });
});

describe('§3.3 a retiring generation', () => {
  it('refuses an attach with 503 moved and opens no record', async () => {
    const env = await startClientsService({ hooks: START_HOOKS });
    const session = await env.createSession();
    env.role.set('retiring');
    env.service.applyRole();
    const refused = await env.openClient(attachBody(session.id));
    expect({ status: refused.status, code: refused.json?.error?.code }).toEqual({ status: 503, code: 'moved' });
    expect(env.store.hookHost.rowsOf(session.id)).toEqual([]);
    expect(env.store.getSession(session.id)?.startAnnounced).toBe(false);
  });

  it('refuses a reconnect with 503 moved and leaves the awaiting record awaiting', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    expectAccepted(await env.announceMove(clientId));
    stream.close();
    await env.waitForState(clientId, 'awaiting', 'the moved record awaiting');
    env.role.set('retiring');
    env.service.applyRole();
    const refused = await env.openClient(attachBody(session.id, { source: 'reconnect', clientId }));
    expect({ status: refused.status, code: refused.json?.error?.code }).toEqual({ status: 503, code: 'moved' });
    expect(env.stateOf(clientId)).toBe('awaiting');
  });
});
