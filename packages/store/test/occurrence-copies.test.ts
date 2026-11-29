import { describe, expect, it } from 'vitest';
import type { RuntimeStore } from '@momonga/store';
import { harness, mustClaim, newSession, openStoreAt } from './helpers.ts';
import { STARTED_AT, attach, attachInput, row } from './client-fixtures.ts';

const failedRunOf = async (store: RuntimeStore, sessionId: string, clientId: string) => {
  const created = await store.createRunAndEnqueue(sessionId, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 10 }, pins: {}, clientId });
  if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
  const claim = mustClaim(store, 'w1');
  return { run: created.run, claim };
};

const stopFailureOf = (store: RuntimeStore, sessionId: string) => {
  const found = store.hookHost.occurrences(sessionId).find((occurrence) => occurrence.event === 'StopFailure');
  if (found === undefined) throw new Error('expected a StopFailure occurrence');
  return found;
};

const fail = async (store: RuntimeStore, claim: ReturnType<typeof mustClaim>) => {
  expect((await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'x', message: 'y' } })).kind).toBe('ok');
};

describe('§5.2 a run-end occurrence keeps the copy of its moment', () => {
  it('rows reached after the record closed carry the values, pid and startedAt of the moment the run ended', async () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 'at-end' }, pid: 41 });
    const { claim } = await failedRunOf(store, session.id, record.clientId);
    await fail(store, claim);
    store.clients.detach(record.clientId, 'other');
    expect(store.clients.get(record.clientId)?.values).toBeNull();
    const occurrence = stopFailureOf(store, session.id);
    expect(store.hookHost.occurrenceValuesOf(occurrence.id)).toEqual({ SURFACE_ID: 'at-end' });
    const [written] = store.hookHost.reach(occurrence.id, [row({ kind: 'queue', event: 'StopFailure', clientId: record.clientId })]).written;
    if (written === undefined) throw new Error('expected a row');
    expect(store.hookHost.valuesOf(written.id)).toEqual({ SURFACE_ID: 'at-end' });
    expect(written).toMatchObject({ clientPid: 41, clientStartedAt: STARTED_AT });
  });

  it('rows reached after a reconnect with other values carry the values of the moment the run ended', async () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 'at-end' }, pid: 41 });
    const { claim } = await failedRunOf(store, session.id, record.clientId);
    await fail(store, claim);
    store.clients.streamEnded(record.clientId, 'holder');
    store.clients.attach(attachInput(session.id, { source: 'reconnect', clientId: record.clientId, values: { SURFACE_ID: 'later' }, pid: 42, startedAt: '2026-11-28T12:00:00.000Z' }));
    const [written] = store.hookHost.reach(stopFailureOf(store, session.id).id, [row({ kind: 'event', event: 'StopFailure', clientId: record.clientId })]).written;
    if (written === undefined) throw new Error('expected a row');
    expect(store.hookHost.valuesOf(written.id)).toEqual({ SURFACE_ID: 'at-end' });
    expect(written).toMatchObject({ clientPid: 41, clientStartedAt: STARTED_AT });
  });

  it('a run that ended after its record closed gives rows with no values and no client fields', async () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 's1' } });
    const { claim } = await failedRunOf(store, session.id, record.clientId);
    store.clients.detach(record.clientId, 'other');
    await fail(store, claim);
    const occurrence = stopFailureOf(store, session.id);
    expect(occurrence).toMatchObject({ clientId: record.clientId, clientPid: null, clientStartedAt: null });
    expect(store.hookHost.occurrenceValuesOf(occurrence.id)).toBeNull();
    const [written] = store.hookHost.reach(occurrence.id, [row({ kind: 'event', event: 'StopFailure', clientId: record.clientId })]).written;
    if (written === undefined) throw new Error('expected a row');
    expect(store.hookHost.valuesOf(written.id)).toBeNull();
    expect(written).toMatchObject({ clientPid: null, clientStartedAt: null });
  });

  it('child occurrences take the root run client record at their own moment', async () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 'at-start' }, pid: 41 });
    const { run } = await failedRunOf(store, session.id, record.clientId);
    const child = await store.createChildRun({ parentRunId: run.id, parentCallId: 'call_1', input: 'sub', pins: { agent: { name: 'helper' } }, model: 'fm' });
    if (child.kind !== 'created') throw new Error(`expected a child run, got ${child.kind}`);
    const childClaim = mustClaim(store, 'w2');
    store.clients.streamEnded(record.clientId, 'holder');
    store.clients.attach(attachInput(session.id, { source: 'reconnect', clientId: record.clientId, values: { SURFACE_ID: 'at-stop' }, pid: 42 }));
    await store.transition(childClaim, ['RUNNING'], 'COMPLETED');
    const of = (event: string) => {
      const found = store.hookHost.occurrences(session.id).find((occurrence) => occurrence.event === event);
      if (found === undefined) throw new Error(`expected a ${event} occurrence`);
      return { values: store.hookHost.occurrenceValuesOf(found.id), pid: found.clientPid };
    };
    expect(of('SubagentStart')).toEqual({ values: { SURFACE_ID: 'at-start' }, pid: 41 });
    expect(of('SubagentStop')).toEqual({ values: { SURFACE_ID: 'at-stop' }, pid: 42 });
  });

  it('keeps the copy until the occurrence was reached and its rows finished', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id, { values: { SURFACE_ID: 'at-end' } });
    const { claim } = await failedRunOf(store, session.id, record.clientId);
    await fail(store, claim);
    store.clients.detach(record.clientId, 'other');
    const occurrence = stopFailureOf(store, session.id);
    const [written] = store.hookHost.reach(occurrence.id, [row({ kind: 'event', event: 'StopFailure', clientId: record.clientId })]).written;
    if (written === undefined) throw new Error('expected a row');
    store.hookHost.start(written.id, 1);
    expect(store.hookHost.valuesOf(written.id)).toEqual({ SURFACE_ID: 'at-end' });
    store.hookHost.finish(written.id, 1, { kind: 'exited', code: 0 });
    expect(store.hookHost.valuesOf(written.id)).toBeNull();
    expect(store.hookHost.occurrenceValuesOf(occurrence.id)).toBeNull();
  });

  it('keeps the copy of an occurrence not yet reached across a store reopen', async () => {
    const h = harness();
    const session = newSession(h.store);
    const record = attach(h.store, session.id, { values: { SURFACE_ID: 'at-end' }, pid: 41 });
    const { claim } = await failedRunOf(h.store, session.id, record.clientId);
    await fail(h.store, claim);
    h.store.close();
    const reopened = openStoreAt(h.dbPath, h.clock);
    const occurrence = stopFailureOf(reopened, session.id);
    expect(reopened.hookHost.occurrenceValuesOf(occurrence.id)).toEqual({ SURFACE_ID: 'at-end' });
    expect(occurrence).toMatchObject({ clientPid: 41, clientStartedAt: STARTED_AT });
  });
});
