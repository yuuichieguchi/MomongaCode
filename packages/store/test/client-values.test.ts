import { describe, expect, it } from 'vitest';
import { harness, newSession } from './helpers.ts';
import { STARTED_AT, attach, attachInput, endRow, row } from './client-fixtures.ts';

describe('§3.2 values at the event', () => {
  it('a row of an event while the record is open carries its values, also when the hook runs after the close', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 's1' } });
    const [written] = store.hookHost.write(session.id, [row({ kind: 'queue', clientId: record.clientId })]).written;
    if (written === undefined) throw new Error('expected a row');
    store.clients.detach(record.clientId, 'other');
    expect(store.hookHost.start(written.id, 1)).toMatchObject({ kind: 'started' });
    expect(store.hookHost.valuesOf(written.id)).toEqual({ SURFACE_ID: 's1' });
  });

  it('a row of an event while the record is awaiting carries its values', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 's1' } });
    store.clients.streamEnded(record.clientId, 'holder');
    const [written] = store.hookHost.write(session.id, [row({ kind: 'event', clientId: record.clientId })]).written;
    if (written === undefined) throw new Error('expected a row');
    expect(store.hookHost.valuesOf(written.id)).toEqual({ SURFACE_ID: 's1' });
  });

  it('a row of an event after the record closed carries no values', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 's1' } });
    store.clients.detach(record.clientId, 'other');
    const [written] = store.hookHost.write(session.id, [row({ kind: 'event', clientId: record.clientId })]).written;
    if (written === undefined) throw new Error('expected a row');
    expect(store.hookHost.valuesOf(written.id)).toBeNull();
    expect(written).toMatchObject({ clientId: record.clientId, clientPid: null, clientStartedAt: null });
  });

  it('a row carries the pid and startedAt of the record at the event', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { pid: 100, startedAt: STARTED_AT });
    const [written] = store.hookHost.write(session.id, [row({ kind: 'event', clientId: record.clientId })]).written;
    if (written === undefined) throw new Error('expected a row');
    store.clients.streamEnded(record.clientId, 'holder');
    store.clients.attach(attachInput(session.id, { source: 'reconnect', clientId: record.clientId, pid: 200, startedAt: '2026-11-28T12:00:00.000Z' }));
    expect(store.hookHost.get(written.id)).toMatchObject({ clientPid: 100, clientStartedAt: STARTED_AT });
  });

  it('the SessionEnd of a record carries its values and its pid', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 's1' }, pid: 100 });
    const result = store.clients.detach(record.clientId, 'prompt_input_exit', [endRow(record.clientId, 'prompt_input_exit')]);
    if (result.kind !== 'closed') throw new Error(`expected the record to close, got ${result.kind}`);
    const [written] = result.rows;
    if (written === undefined) throw new Error('expected a SessionEnd row');
    expect(store.hookHost.valuesOf(written.id)).toEqual({ SURFACE_ID: 's1' });
    expect(written).toMatchObject({ clientPid: 100, clientStartedAt: STARTED_AT });
  });
});

describe('§3.1 deleting the values of a record (plan C1)', () => {
  it('keeps the values of a closed record until its SessionEnd rows have ended, then deletes them', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 's1' } });
    const result = store.clients.detach(record.clientId, 'other', [endRow(record.clientId, 'other')]);
    if (result.kind !== 'closed') throw new Error(`expected the record to close, got ${result.kind}`);
    const [written] = result.rows;
    if (written === undefined) throw new Error('expected a SessionEnd row');
    expect(store.clients.get(record.clientId)?.values).toEqual({ SURFACE_ID: 's1' });
    store.hookHost.start(written.id, 1);
    expect(store.clients.get(record.clientId)?.values).toEqual({ SURFACE_ID: 's1' });
    store.hookHost.finish(written.id, 1, { kind: 'exited', code: 0 });
    expect(store.clients.get(record.clientId)?.values).toBeNull();
  });

  it('keeps them while a row of an event from before the close has not ended', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 's1' } });
    const [before] = store.hookHost.write(session.id, [row({ kind: 'queue', clientId: record.clientId })]).written;
    if (before === undefined) throw new Error('expected a row');
    store.clients.detach(record.clientId, 'other');
    expect(store.clients.get(record.clientId)?.values).toEqual({ SURFACE_ID: 's1' });
    store.hookHost.start(before.id, 1);
    store.hookHost.finish(before.id, 1, { kind: 'exited', code: 0 });
    expect(store.clients.get(record.clientId)?.values).toBeNull();
  });

  it('deletes them at the close when no row of an event from before it is unfinished', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 's1' } });
    expect(store.clients.get(record.clientId)?.values).toEqual({ SURFACE_ID: 's1' });
    store.clients.detach(record.clientId, 'other');
    expect(store.clients.get(record.clientId)?.values).toBeNull();
  });

  it('does not keep them for a run or a waiting inbox row that names the closed record', async () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 's1' } });
    const created = await store.createRunAndEnqueue(session.id, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {}, clientId: record.clientId });
    expect(created.kind).toBe('created');
    const added = await store.inbox.add(session.id, { delivery: 'queue', text: 'later', run: { timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {} }, clientId: record.clientId });
    expect(added.kind).toBe('added');
    store.clients.detach(record.clientId, 'other');
    expect(store.clients.get(record.clientId)?.values).toBeNull();
  });

  it('keeps the values of a record that is not closed', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 's1' } });
    store.clients.streamEnded(record.clientId, 'holder');
    expect(store.clients.get(record.clientId)?.values).toEqual({ SURFACE_ID: 's1' });
  });
});
