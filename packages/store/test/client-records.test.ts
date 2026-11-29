import { describe, expect, it } from 'vitest';
import { harness, newSession, openStoreAt } from './helpers.ts';
import { STARTED_AT, UUIDV7, attach, attachInput, closeEveryExpired, endRow, rowsOfEvent, startRow } from './client-fixtures.ts';

describe('§3.1 a client record', () => {
  it('opens on attach with every reported field and the holder generation', () => {
    const { store } = harness({ generation: 3 });
    const session = newSession(store);
    const record = attach(store, session.id, { kind: 'tui', source: 'startup', follows: true, values: { SURFACE_ID: 's1' }, pid: 77, startedAt: STARTED_AT });
    expect(record.clientId).toMatch(UUIDV7);
    expect(store.clients.get(record.clientId)).toEqual({
      clientId: record.clientId,
      sessionId: session.id,
      kind: 'tui',
      source: 'startup',
      follows: true,
      values: { SURFACE_ID: 's1' },
      pid: 77,
      startedAt: STARTED_AT,
      state: 'open',
      holder: 3,
    });
  });

  it('opens a record with no session for a folder command', () => {
    const { store } = harness();
    const record = attach(store, undefined, { kind: 'command', source: 'command', follows: false });
    expect(store.clients.get(record.clientId)).toMatchObject({ sessionId: null, kind: 'command', source: 'command', state: 'open' });
  });

  it.each(['startup', 'resume', 'clear', 'command'] as const)('gives a new clientId at every %s attach', (source) => {
    const { store, clock } = harness();
    const session = newSession(store);
    const first = attach(store, session.id, { source });
    clock.advance(1);
    const second = attach(store, session.id, { source });
    expect(second.clientId).not.toBe(first.clientId);
    expect(store.clients.get(first.clientId)?.state).toBe('open');
    expect(store.clients.get(second.clientId)?.state).toBe('open');
  });
});

describe('§3.3 reconnect', () => {
  it('reopens an awaiting record with the same id and takes the reported values, pid and startedAt', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    expect(store.clients.streamEnded(record.clientId, 'holder')).toBe('awaiting');
    const later = '2026-11-28T11:40:00.000Z';
    const result = store.clients.attach(attachInput(session.id, { source: 'reconnect', clientId: record.clientId, values: { SURFACE_ID: 'surface-2' }, pid: 5151, startedAt: later }));
    expect(result).toMatchObject({ kind: 'attached', record: { clientId: record.clientId } });
    expect(store.clients.get(record.clientId)).toMatchObject({ state: 'open', values: { SURFACE_ID: 'surface-2' }, pid: 5151, startedAt: later });
  });

  it('refuses a closed record with client_closed', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    store.clients.detach(record.clientId, 'other');
    expect(store.clients.attach(attachInput(session.id, { source: 'reconnect', clientId: record.clientId }))).toEqual({ kind: 'refused', code: 'client_closed' });
  });

  it('refuses an open record with client_attached and leaves it unchanged', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { pid: 10 });
    expect(store.clients.attach(attachInput(session.id, { source: 'reconnect', clientId: record.clientId, pid: 11 }))).toEqual({ kind: 'refused', code: 'client_attached' });
    expect(store.clients.get(record.clientId)).toMatchObject({ state: 'open', pid: 10 });
  });

  it('refuses a clientId never issued with client_unknown', () => {
    const { store } = harness();
    const session = newSession(store);
    expect(store.clients.attach(attachInput(session.id, { source: 'reconnect', clientId: '0190f000-0000-7000-8000-000000000000' }))).toEqual({ kind: 'refused', code: 'client_unknown' });
  });

  it('keeps the record open through a reconnect, so nothing closes and no SessionEnd is owed', () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    store.clients.streamEnded(record.clientId, 'holder');
    store.clients.attach(attachInput(session.id, { source: 'reconnect', clientId: record.clientId }));
    clock.advance(1_000_000);
    expect(closeEveryExpired(store, 120_000)).toEqual([]);
    expect(store.clients.get(record.clientId)?.state).toBe('open');
  });
});

describe('§3.3 detach', () => {
  it('closes an open record and writes its SessionEnd rows in the same call', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    const result = store.clients.detach(record.clientId, 'prompt_input_exit', [endRow(record.clientId, 'prompt_input_exit')]);
    expect(result).toMatchObject({ kind: 'closed' });
    expect(store.clients.get(record.clientId)?.state).toBe('closed');
    expect(rowsOfEvent(store, session.id, 'SessionEnd').map((written) => ({ clientId: written.clientId, reason: written.payload['reason'] }))).toEqual([{ clientId: record.clientId, reason: 'prompt_input_exit' }]);
  });

  it('is idempotent for a closed record and writes no second SessionEnd', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    store.clients.detach(record.clientId, 'other', [endRow(record.clientId, 'other')]);
    expect(store.clients.detach(record.clientId, 'other', [endRow(record.clientId, 'other')])).toEqual({ kind: 'unchanged' });
    expect(rowsOfEvent(store, session.id, 'SessionEnd')).toHaveLength(1);
  });

  it('changes nothing for a clientId never issued', () => {
    const { store } = harness();
    const session = newSession(store);
    expect(store.clients.detach('0190f000-0000-7000-8000-000000000000', 'other', [endRow('0190f000-0000-7000-8000-000000000000', 'other')])).toEqual({ kind: 'unchanged' });
    expect(rowsOfEvent(store, session.id, 'SessionEnd')).toEqual([]);
  });

  it('closes a record with no session', () => {
    const { store } = harness();
    const record = attach(store, undefined, { kind: 'command', source: 'command', follows: false });
    expect(store.clients.detach(record.clientId, 'other')).toMatchObject({ kind: 'closed' });
    expect(store.clients.get(record.clientId)?.state).toBe('closed');
  });
});

describe('§3.3 replaces', () => {
  it.each(['clear', 'resume'] as const)('closes the named record and writes its SessionEnd rows in the call that opens the new record (%s)', (source) => {
    const { store, clock } = harness();
    const old = newSession(store);
    const next = newSession(store);
    const leaving = attach(store, old.id);
    clock.advance(1);
    const opened = attach(store, next.id, { source, replaces: leaving.clientId }, { rows: [startRow(source)], replacedRows: [endRow(leaving.clientId, source)] });
    expect(store.clients.get(leaving.clientId)?.state).toBe('closed');
    expect(store.clients.get(opened.clientId)?.state).toBe('open');
    expect(rowsOfEvent(store, old.id, 'SessionEnd').map((written) => ({ clientId: written.clientId, reason: written.payload['reason'] }))).toEqual([{ clientId: leaving.clientId, reason: source }]);
    expect(rowsOfEvent(store, next.id, 'SessionStart').map((written) => written.clientId)).toEqual([opened.clientId]);
  });

  it('opens the new record when the named record is already closed, and writes no second SessionEnd', () => {
    const { store, clock } = harness();
    const old = newSession(store);
    const next = newSession(store);
    const leaving = attach(store, old.id);
    store.clients.detach(leaving.clientId, 'other', [endRow(leaving.clientId, 'other')]);
    clock.advance(1);
    const opened = attach(store, next.id, { source: 'clear', replaces: leaving.clientId }, { replacedRows: [endRow(leaving.clientId, 'clear')] });
    expect(store.clients.get(opened.clientId)?.state).toBe('open');
    expect(rowsOfEvent(store, old.id, 'SessionEnd').map((written) => written.payload['reason'])).toEqual(['other']);
  });

  it('opens the new record when the named record was never issued', () => {
    const { store } = harness();
    const next = newSession(store);
    const opened = attach(store, next.id, { source: 'resume', replaces: '0190f000-0000-7000-8000-000000000000' });
    expect(store.clients.get(opened.clientId)?.state).toBe('open');
  });
});

describe('§3.3 endings of the stream', () => {
  it('(b) the stream ending by itself closes the record', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    expect(store.clients.streamEnded(record.clientId, 'client')).toBe('closed');
    expect(store.clients.get(record.clientId)?.state).toBe('closed');
  });

  it('(c) the holder ending the stream marks the record awaiting and owes nothing', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    expect(store.clients.streamEnded(record.clientId, 'holder')).toBe('awaiting');
    expect(store.clients.get(record.clientId)?.state).toBe('awaiting');
  });

  it('(d) a holder found gone leaves its records awaiting and others untouched', () => {
    const dir = harness({ generation: 1 });
    const one = dir.store;
    const session = newSession(one);
    const held = attach(one, session.id);
    one.close();
    const two = openStoreAt(dir.dbPath, dir.clock, { generation: 2 });
    const own = attach(two, session.id);
    expect(two.clients.holderGone(1)).toEqual([held.clientId]);
    expect(two.clients.get(held.clientId)?.state).toBe('awaiting');
    expect(two.clients.get(own.clientId)?.state).toBe('open');
  });

  it('(e) the stream of a client that announced a move ending leaves the record awaiting', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    store.clients.announceMove(record.clientId);
    expect(store.clients.streamEnded(record.clientId, 'client')).toBe('awaiting');
  });
});

describe('§3.3 the ready-wait bound of an awaiting record', () => {
  it('closes an awaiting record once the bound has passed, and names it once', () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    store.clients.streamEnded(record.clientId, 'holder');
    clock.advance(119_000);
    expect(closeEveryExpired(store, 120_000)).toEqual([]);
    expect(store.clients.get(record.clientId)?.state).toBe('awaiting');
    clock.advance(2_000);
    expect(closeEveryExpired(store, 120_000)).toEqual([record.clientId]);
    expect(closeEveryExpired(store, 120_000)).toEqual([]);
    expect(store.clients.get(record.clientId)?.state).toBe('closed');
  });

  it('measures the bound from the moment the record became awaiting, not from the attach', () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    clock.advance(500_000);
    store.clients.streamEnded(record.clientId, 'holder');
    clock.advance(1_000);
    expect(closeEveryExpired(store, 120_000)).toEqual([]);
  });

  it('never closes an open record', () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    clock.advance(1_000_000);
    expect(closeEveryExpired(store, 120_000)).toEqual([]);
    expect(store.clients.get(record.clientId)?.state).toBe('open');
  });
});

describe('§4 SessionStart rows at attach', () => {
  it.each(['startup', 'resume', 'clear'] as const)('writes the SessionStart rows of a %s attach with the new clientId in the attach call', (source) => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { source }, { rows: [startRow(source)] });
    expect(rowsOfEvent(store, session.id, 'SessionStart').map((written) => ({ clientId: written.clientId, source: written.payload['source'] }))).toEqual([{ clientId: record.clientId, source }]);
  });
});
