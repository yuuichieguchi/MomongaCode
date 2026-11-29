import { describe, expect, it } from 'vitest';
import type { ClientRecord, RuntimeStore } from '@momonga/store';
import { harness, newSession, openStoreAt } from './helpers.ts';
import { STARTED_AT, attach, attachInput, endRow, row, rowsOfEvent } from './client-fixtures.ts';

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
    expect(store.clients.closeExpired(120_000, endRowsFor).sort()).toEqual([a.clientId, b.clientId].sort());
    expect(store.clients.closeExpired(120_000, endRowsFor)).toEqual([]);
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
    expect(two.clients.closeExpired(120_000, endRowsFor)).toEqual([record.clientId]);
    expect(rowsOfEvent(two, session.id, 'SessionEnd').map((written) => written.clientId)).toEqual([record.clientId]);
  });

  it('a close whose rows cannot be written leaves the record not closed and writes no row', () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    store.clients.streamEnded(record.clientId, 'holder');
    clock.advance(200_000);
    expect(() => store.clients.closeExpired(120_000, () => { throw new Error('selection failed'); })).toThrow('selection failed');
    expect(store.clients.get(record.clientId)?.state).toBe('awaiting');
    expect(rowsOfEvent(store, session.id, 'SessionEnd')).toEqual([]);
  });

  it('detach, (b) and the bound give at most one set of SessionEnd rows per record', () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    store.clients.detach(record.clientId, 'prompt_input_exit', [endRow(record.clientId, 'prompt_input_exit')]);
    store.clients.streamEnded(record.clientId, 'client', [endRow(record.clientId, 'other')]);
    clock.advance(200_000);
    store.clients.closeExpired(120_000, endRowsFor);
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
