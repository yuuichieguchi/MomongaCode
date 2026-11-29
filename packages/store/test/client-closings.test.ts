import { describe, expect, it } from 'vitest';
import type { ClientRecord, HostRowInput, RuntimeStore } from '@momonga/store';
import { harness, newSession, openStoreAt } from './helpers.ts';
import { STARTED_AT, attach, attachInput, closeEveryExpired, endRow, row, rowsOfEvent } from './client-fixtures.ts';

const endRowsFor = (record: ClientRecord) => [endRow(record.clientId, 'other')];

const endFacts = (store: RuntimeStore, sessionId: string) =>
  rowsOfEvent(store, sessionId, 'SessionEnd').map((written) => ({ clientId: written.clientId, reason: written.payload['reason'], values: store.hookHost.valuesOf(written.id), pid: written.clientPid, startedAt: written.clientStartedAt }));

describe('§5.2 every closing writes the SessionEnd rows of the record it closes in the same transaction', () => {
  it('(b) a stream end seen by the service', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 's1' }, pid: 31 });
    expect(store.clients.streamEnded(record.clientId, 'client', [endRow(record.clientId, 'other')])).toBe('closed');
    expect(endFacts(store, session.id)).toEqual([{ clientId: record.clientId, reason: 'other', values: { SURFACE_ID: 's1' }, pid: 31, startedAt: STARTED_AT }]);
  });

  it('(c) a holder ending the stream closes nothing and writes no rows', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    expect(store.clients.streamEnded(record.clientId, 'holder', [endRow(record.clientId, 'other')])).toBe('awaiting');
    expect(rowsOfEvent(store, session.id, 'SessionEnd')).toEqual([]);
  });

  it('the bound, once per closed record, with each record its own values, pid and startedAt', () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const a = attach(store, session.id, { values: { SURFACE_ID: 'a' }, pid: 1 });
    const b = attach(store, session.id, { values: { SURFACE_ID: 'b' }, pid: 2 });
    store.clients.streamEnded(a.clientId, 'holder');
    store.clients.streamEnded(b.clientId, 'holder');
    clock.advance(200_000);
    expect(closeEveryExpired(store, 120_000, endRowsFor).sort()).toEqual([a.clientId, b.clientId].sort());
    expect(closeEveryExpired(store, 120_000, endRowsFor)).toEqual([]);
    expect(endFacts(store, session.id).sort((x, y) => (x.pid ?? 0) - (y.pid ?? 0))).toEqual([
      { clientId: a.clientId, reason: 'other', values: { SURFACE_ID: 'a' }, pid: 1, startedAt: STARTED_AT },
      { clientId: b.clientId, reason: 'other', values: { SURFACE_ID: 'b' }, pid: 2, startedAt: STARTED_AT },
    ]);
  });

  it('(d) expired: a record left awaiting by a gone holder is closed by the bound when a daemon next starts', () => {
    const h = harness({ generation: 1 });
    const session = newSession(h.store);
    const record = attach(h.store, session.id);
    h.store.close();
    h.clock.advance(500_000);
    const two = openStoreAt(h.dbPath, h.clock, { generation: 2 });
    two.clients.holderGone(1);
    h.clock.advance(200_000);
    expect(closeEveryExpired(two, 120_000, endRowsFor)).toEqual([record.clientId]);
    expect(rowsOfEvent(two, session.id, 'SessionEnd').map((written) => written.clientId)).toEqual([record.clientId]);
  });

  it('detach, (b) and the bound give at most one set of SessionEnd rows per record', () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    store.clients.detach(record.clientId, 'prompt_input_exit', [endRow(record.clientId, 'prompt_input_exit')]);
    store.clients.streamEnded(record.clientId, 'client', [endRow(record.clientId, 'other')]);
    clock.advance(200_000);
    closeEveryExpired(store, 120_000, endRowsFor);
    expect(rowsOfEvent(store, session.id, 'SessionEnd').map((written) => written.payload['reason'])).toEqual(['prompt_input_exit']);
  });
});

describe('§3.2 a row keeps the values of its event', () => {
  it('a reconnect with other values changes the record, not a row written before it', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 'old' } });
    const [written] = store.hookHost.write(session.id, [row({ kind: 'queue', clientId: record.clientId })]).written;
    if (written === undefined) throw new Error('expected a row');
    store.clients.streamEnded(record.clientId, 'holder');
    store.clients.attach(attachInput(session.id, { source: 'reconnect', clientId: record.clientId, values: { SURFACE_ID: 'new' } }));
    expect(store.clients.get(record.clientId)?.values).toEqual({ SURFACE_ID: 'new' });
    expect(store.hookHost.valuesOf(written.id)).toEqual({ SURFACE_ID: 'old' });
  });

  it('an event row run again by another generation still carries the values of its event', () => {
    const h = harness({ generation: 1 });
    const session = newSession(h.store);
    const record = attach(h.store, session.id, { values: { SURFACE_ID: 'old' } });
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'event', clientId: record.clientId })]).written;
    if (written === undefined) throw new Error('expected a row');
    h.store.hookHost.start(written.id, 1);
    h.store.close();
    const two = openStoreAt(h.dbPath, h.clock, { generation: 2 });
    two.clients.holderGone(1);
    two.clients.attach(attachInput(session.id, { source: 'reconnect', clientId: record.clientId, values: { SURFACE_ID: 'new' } }));
    two.hookHost.generationGone(1);
    expect(two.hookHost.start(written.id, 2)).toMatchObject({ kind: 'started' });
    expect(two.hookHost.valuesOf(written.id)).toEqual({ SURFACE_ID: 'old' });
  });

  it('after the close and the end of every earlier row, neither the record nor a row gives the values', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 's1' } });
    const [before] = store.hookHost.write(session.id, [row({ kind: 'queue', clientId: record.clientId })]).written;
    if (before === undefined) throw new Error('expected a row');
    const closed = store.clients.detach(record.clientId, 'other', [endRow(record.clientId, 'other')]);
    if (closed.kind !== 'closed') throw new Error('expected the record to close');
    const [end] = closed.rows;
    if (end === undefined) throw new Error('expected a SessionEnd row');
    for (const id of [before.id, end.id]) {
      store.hookHost.start(id, 1);
      store.hookHost.finish(id, 1, { kind: 'exited', code: 0 });
    }
    expect(store.clients.get(record.clientId)?.values).toBeNull();
    expect(store.hookHost.valuesOf(before.id)).toBeNull();
    expect(store.hookHost.valuesOf(end.id)).toBeNull();
  });
});

describe('§3.1 what a reconnect updates', () => {
  it('takes the reported follows, values, pid and startedAt', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { follows: true, values: { SURFACE_ID: 'a' }, pid: 1 });
    store.clients.streamEnded(record.clientId, 'holder');
    store.clients.attach(attachInput(session.id, { source: 'reconnect', clientId: record.clientId, follows: false, values: { SURFACE_ID: 'b' }, pid: 2, startedAt: '2026-11-28T12:00:00.000Z' }));
    expect(store.clients.get(record.clientId)).toMatchObject({ follows: false, values: { SURFACE_ID: 'b' }, pid: 2, startedAt: '2026-11-28T12:00:00.000Z', state: 'open' });
  });

  it('keeps the sessionId, kind and source of the attach, and is not refused for other ones', () => {
    const { store } = harness();
    const session = newSession(store);
    const other = newSession(store);
    const record = attach(store, session.id, { kind: 'tui', source: 'resume' });
    store.clients.streamEnded(record.clientId, 'holder');
    const result = store.clients.attach(attachInput(other.id, { source: 'reconnect', clientId: record.clientId, kind: 'acp' }));
    expect(result.kind).toBe('attached');
    expect(store.clients.get(record.clientId)).toMatchObject({ sessionId: session.id, kind: 'tui', source: 'resume', state: 'open' });
  });
});

type ExpiredList = (boundMs: number) => ClientRecord[];
type CloseOneExpired = (clientId: string, boundMs: number, rows: readonly HostRowInput[]) => boolean;

const clientsMethod = <T>(store: RuntimeStore, name: string): T => {
  const method = (store.clients as unknown as Record<string, unknown>)[name];
  if (typeof method !== 'function') throw new Error(`store.clients has no ${name}`);
  return (method as (...args: never[]) => unknown).bind(store.clients) as T;
};

const BOUND_MS = 120_000;

const awaitingRecord = (store: RuntimeStore, sessionId: string, overrides: Parameters<typeof attach>[2] = {}): ClientRecord => {
  const record = attach(store, sessionId, overrides);
  store.clients.streamEnded(record.clientId, 'holder');
  return record;
};

describe('§3.3 each expired record is closed in its own transaction', () => {
  it('lists the awaiting records whose bound has passed, and no open, closed or still waiting one', () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const expired = awaitingRecord(store, session.id);
    const open = attach(store, session.id);
    const closed = awaitingRecord(store, session.id);
    store.clients.detach(closed.clientId, 'other');
    clock.advance(BOUND_MS + 1);
    const recent = awaitingRecord(store, session.id);
    expect(clientsMethod<ExpiredList>(store, 'expired')(BOUND_MS).map((record) => record.clientId)).toEqual([expired.clientId]);
    expect([open.clientId, recent.clientId].map((id) => store.clients.get(id)?.state)).toEqual(['open', 'awaiting']);
  });

  it('closes one expired record with its rows and leaves another expired record awaiting', () => {
    const { store, clock } = harness();
    const one = newSession(store);
    const two = newSession(store);
    const first = awaitingRecord(store, one.id, { pid: 1 });
    const second = awaitingRecord(store, two.id, { pid: 2 });
    clock.advance(BOUND_MS + 1);
    expect(clientsMethod<CloseOneExpired>(store, 'closeExpiredOne')(first.clientId, BOUND_MS, [endRow(first.clientId, 'other')])).toBe(true);
    expect(store.clients.get(first.clientId)?.state).toBe('closed');
    expect(endFacts(store, one.id)).toEqual([{ clientId: first.clientId, reason: 'other', values: { SURFACE_ID: 'surface-1' }, pid: 1, startedAt: STARTED_AT }]);
    expect(store.clients.get(second.clientId)?.state).toBe('awaiting');
    expect(rowsOfEvent(store, two.id, 'SessionEnd')).toEqual([]);
  });

  it('a record whose rows cannot be written stays awaiting with no row, and the close of another expired record still succeeds', () => {
    const { store, clock } = harness();
    const one = newSession(store);
    const two = newSession(store);
    const failing = awaitingRecord(store, one.id);
    const other = awaitingRecord(store, two.id);
    clock.advance(BOUND_MS + 1);
    const closeOne = clientsMethod<CloseOneExpired>(store, 'closeExpiredOne');
    expect(() => closeOne(failing.clientId, BOUND_MS, [row({ kind: 'notAKind' as never, event: 'SessionEnd', clientId: failing.clientId })])).toThrow();
    expect(store.clients.get(failing.clientId)?.state).toBe('awaiting');
    expect(rowsOfEvent(store, one.id, 'SessionEnd')).toEqual([]);
    expect(closeOne(other.clientId, BOUND_MS, [endRow(other.clientId, 'other')])).toBe(true);
    expect(store.clients.get(other.clientId)?.state).toBe('closed');
  });

  it('closes a listed record with no rows when it is given none', () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const record = awaitingRecord(store, session.id, { values: { SURFACE_ID: 'kept' } });
    clock.advance(BOUND_MS + 1);
    expect(clientsMethod<CloseOneExpired>(store, 'closeExpiredOne')(record.clientId, BOUND_MS, [])).toBe(true);
    expect(store.clients.get(record.clientId)).toMatchObject({ state: 'closed', values: null });
    expect(rowsOfEvent(store, session.id, 'SessionEnd')).toEqual([]);
  });

  it('does not close a record reopened by a reconnect between the listing and the close', () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const record = awaitingRecord(store, session.id);
    clock.advance(BOUND_MS + 1);
    expect(clientsMethod<ExpiredList>(store, 'expired')(BOUND_MS).map((listed) => listed.clientId)).toEqual([record.clientId]);
    store.clients.attach(attachInput(session.id, { source: 'reconnect', clientId: record.clientId }));
    expect(clientsMethod<CloseOneExpired>(store, 'closeExpiredOne')(record.clientId, BOUND_MS, [endRow(record.clientId, 'other')])).toBe(false);
    expect(store.clients.get(record.clientId)?.state).toBe('open');
    expect(rowsOfEvent(store, session.id, 'SessionEnd')).toEqual([]);
  });

  it('does not close a record that was reopened and is awaiting again within the bound', () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const record = awaitingRecord(store, session.id);
    clock.advance(BOUND_MS + 1);
    expect(clientsMethod<ExpiredList>(store, 'expired')(BOUND_MS).map((listed) => listed.clientId)).toEqual([record.clientId]);
    store.clients.attach(attachInput(session.id, { source: 'reconnect', clientId: record.clientId }));
    store.clients.streamEnded(record.clientId, 'holder');
    expect(clientsMethod<CloseOneExpired>(store, 'closeExpiredOne')(record.clientId, BOUND_MS, [endRow(record.clientId, 'other')])).toBe(false);
    expect(store.clients.get(record.clientId)?.state).toBe('awaiting');
    expect(rowsOfEvent(store, session.id, 'SessionEnd')).toEqual([]);
  });

  it('does not close again a record detached between the listing and the close', () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const record = awaitingRecord(store, session.id);
    clock.advance(BOUND_MS + 1);
    store.clients.detach(record.clientId, 'prompt_input_exit', [endRow(record.clientId, 'prompt_input_exit')]);
    expect(clientsMethod<CloseOneExpired>(store, 'closeExpiredOne')(record.clientId, BOUND_MS, [endRow(record.clientId, 'other')])).toBe(false);
    expect(rowsOfEvent(store, session.id, 'SessionEnd').map((written) => written.payload['reason'])).toEqual(['prompt_input_exit']);
  });
});
