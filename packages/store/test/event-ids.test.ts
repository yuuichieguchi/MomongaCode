import { describe, expect, it } from 'vitest';
import type { HostRow, RuntimeStore } from '@momonga/store';
import { createFakeClock } from '@momonga/testkit';
import { START_MS, enqueue, harness, mustClaim, newSession, openStoreAt } from './helpers.ts';
import { UUIDV7, attach, attachInput, endRow, row, rowsOfEvent, startRow, closeEveryExpired, timeOf } from './client-fixtures.ts';
import { OPTIONS, DIGEST } from './approval-fixture.ts';

const startRows = () => [startRow('startup'), { ...startRow('startup'), command: 'start-two.sh' }];

const attachWithStart = (store: RuntimeStore, sessionId: string): HostRow[] => {
  const result = store.clients.attach(attachInput(sessionId), { rows: startRows() });
  if (result.kind !== 'attached') throw new Error(`expected the client to attach, got ${result.kind}`);
  return result.rows;
};

const sharedEventId = (rows: readonly HostRow[]): string => {
  expect(rows.length).toBeGreaterThan(0);
  const ids = new Set(rows.map((written) => written.eventId));
  expect(ids.size).toBe(1);
  const [id] = [...ids];
  expect(id).toMatch(UUIDV7);
  return String(id);
};

const issueBetween = (store: RuntimeStore, sessionId: string): string => sharedEventId(attachWithStart(store, sessionId));

const endRowsOf = (clientId: string) => [endRow(clientId, 'other'), { ...endRow(clientId, 'other'), command: 'end-two.sh' }];

describe('§6.5 the event series issues ids in strictly increasing order', () => {
  it('gives two events of one millisecond the time parts T and T+1', () => {
    const { store } = harness();
    const session = newSession(store);
    const first = issueBetween(store, session.id);
    const second = issueBetween(store, session.id);
    expect(timeOf(first)).toBe(START_MS);
    expect(timeOf(second)).toBe(START_MS + 1);
    expect(second > first).toBe(true);
  });

  it('keeps increasing in a second store handle of the same database with the clock set back', () => {
    const h = harness({ generation: 1 });
    const session = newSession(h.store);
    const first = issueBetween(h.store, session.id);
    h.store.close();
    const two = openStoreAt(h.dbPath, createFakeClock(START_MS - 60_000), { generation: 2 });
    const next = issueBetween(two, session.id);
    expect(timeOf(next)).toBe(START_MS + 1);
    expect(next > first).toBe(true);
  });

  it('is not moved by the client and run series, and does not move them', async () => {
    const { store } = harness();
    const session = newSession(store);
    attach(store, session.id);
    attach(store, session.id);
    await enqueue(store, session.id);
    await enqueue(store, session.id);
    const event = issueBetween(store, session.id);
    expect(timeOf(event)).toBe(START_MS);
    const record = attach(store, session.id);
    store.clients.detach(record.clientId, 'other', endRowsOf(record.clientId));
    const run = await enqueue(store, session.id);
    expect(timeOf(record.clientId)).toBe(START_MS + 3);
    expect(timeOf(run.id)).toBe(START_MS + 2);
    expect(timeOf(issueBetween(store, session.id))).toBe(START_MS + 2);
  });
});

describe('§6.5 a row keeps the event id it was written with', () => {
  it('is never updated by later events, a start or a finish', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const [written] = attachWithStart(store, session.id);
    if (written === undefined) throw new Error('expected a row');
    const id = sharedEventId([written]);
    issueBetween(store, session.id);
    expect(store.hookHost.start(written.id, 1)).toMatchObject({ kind: 'started', row: { eventId: id } });
    store.hookHost.finish(written.id, 1, { kind: 'exited', code: 0 });
    expect(store.hookHost.get(written.id)?.eventId).toBe(id);
  });

  it('is given again to the host when the row runs again after its generation released it', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const [written] = attachWithStart(store, session.id);
    if (written === undefined) throw new Error('expected a row');
    const id = sharedEventId([written]);
    store.hookHost.start(written.id, 1);
    store.hookHost.release(written.id, 1);
    issueBetween(store, session.id);
    expect(store.hookHost.startable(2).find((candidate) => candidate.id === written.id)?.eventId).toBe(id);
    expect(store.hookHost.start(written.id, 2)).toMatchObject({ kind: 'started', row: { eventId: id } });
  });

  it('is given again by another generation after the generation that ran it is gone', () => {
    const h = harness({ generation: 1 });
    const session = newSession(h.store);
    const [written] = attachWithStart(h.store, session.id);
    if (written === undefined) throw new Error('expected a row');
    const id = sharedEventId([written]);
    h.store.hookHost.start(written.id, 1);
    h.store.close();
    const two = openStoreAt(h.dbPath, h.clock, { generation: 2 });
    two.hookHost.generationGone(1);
    issueBetween(two, session.id);
    expect(two.hookHost.start(written.id, 2)).toMatchObject({ kind: 'started', row: { eventId: id } });
  });
});

describe('§6.5 the event id of a session event is issued in the transaction that writes its rows', () => {
  it('gives every SessionStart row of one attach one id, and another attach a greater one', () => {
    const { store } = harness();
    const session = newSession(store);
    const first = sharedEventId(attachWithStart(store, session.id));
    const second = sharedEventId(attachWithStart(store, session.id));
    expect(second > first).toBe(true);
  });

  it('a detach with a reason gives every SessionEnd row of the record one id issued at the close', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    const before = issueBetween(store, session.id);
    const closed = store.clients.detach(record.clientId, 'prompt_input_exit', endRowsOf(record.clientId));
    if (closed.kind !== 'closed') throw new Error('expected the record to close');
    const id = sharedEventId(closed.rows);
    expect(sharedEventId(rowsOfEvent(store, session.id, 'SessionEnd'))).toBe(id);
    expect(id > before).toBe(true);
    expect(issueBetween(store, session.id) > id).toBe(true);
  });

  it('a stream ended by the client gives every SessionEnd row one id issued at the close', () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    const before = issueBetween(store, session.id);
    expect(store.clients.streamEnded(record.clientId, 'client', endRowsOf(record.clientId))).toBe('closed');
    const id = sharedEventId(rowsOfEvent(store, session.id, 'SessionEnd'));
    expect(id > before).toBe(true);
    expect(issueBetween(store, session.id) > id).toBe(true);
  });

  it('the awaiting bound gives each closed record its own id, shared by that record rows', () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    const b = attach(store, session.id);
    store.clients.streamEnded(a.clientId, 'holder');
    store.clients.streamEnded(b.clientId, 'holder');
    const before = issueBetween(store, session.id);
    clock.advance(200_000);
    expect(closeEveryExpired(store, 120_000, (record) => endRowsOf(record.clientId)).sort()).toEqual([a.clientId, b.clientId].sort());
    const ends = rowsOfEvent(store, session.id, 'SessionEnd');
    const ofA = sharedEventId(ends.filter((written) => written.clientId === a.clientId));
    const ofB = sharedEventId(ends.filter((written) => written.clientId === b.clientId));
    expect(ofA).not.toBe(ofB);
    expect(ofA > before && ofB > before).toBe(true);
  });

  it('replaces writes the SessionEnd of the old record and the SessionStart of the new one with two ids', () => {
    const { store } = harness();
    const session = newSession(store);
    const old = attach(store, session.id);
    const result = store.clients.attach(attachInput(session.id, { source: 'clear', replaces: old.clientId }), { rows: [startRow('clear')], replacedRows: endRowsOf(old.clientId) });
    if (result.kind !== 'attached') throw new Error(`expected the client to attach, got ${result.kind}`);
    const end = sharedEventId(rowsOfEvent(store, session.id, 'SessionEnd'));
    const start = sharedEventId(rowsOfEvent(store, session.id, 'SessionStart'));
    expect(end).not.toBe(start);
  });
});

const requestedWithRows = async (store: RuntimeStore, sessionId: string, clientId: string, event: 'PermissionRequest' | 'Notification') => {
  const created = await store.createRunAndEnqueue(sessionId, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {}, clientId });
  if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
  const claim = mustClaim(store, 'w1');
  store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
  const kind = event === 'PermissionRequest' ? 'permission' : 'event';
  const rows = [
    { kind, event, command: 'a.sh', payload: {}, clientId, cwd: '/work/a', permissionMode: 'manual' },
    { kind, event, command: 'b.sh', payload: {}, clientId, cwd: '/work/a', permissionMode: 'manual' },
  ] as const;
  const requested = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event: { subjectDigest: DIGEST, reason: 'edits', shown: { title: 'approval', input: {} } } }, rows);
  if (requested.kind !== 'ok') throw new Error(`expected an approval, got ${requested.kind}`);
  return rowsOfEvent(store, sessionId, event);
};

describe('§6.5 the event id of a wait is issued when its rows are written', () => {
  it.each(['PermissionRequest', 'Notification'] as const)('every %s row of one wait shares one id issued in that transaction', async (event) => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    const before = issueBetween(store, session.id);
    const rows = await requestedWithRows(store, session.id, record.clientId, event);
    expect(rows).toHaveLength(2);
    const id = sharedEventId(rows);
    expect(id > before).toBe(true);
    expect(issueBetween(store, session.id) > id).toBe(true);
  });
});

const occurrenceOf = (store: RuntimeStore, sessionId: string, event: string) => {
  const found = store.hookHost.occurrences(sessionId).find((occurrence) => occurrence.event === event);
  if (found === undefined) throw new Error(`expected a ${event} occurrence`);
  return found;
};

const reachWithRows = (store: RuntimeStore, occurrenceId: string) => store.hookHost.reach(occurrenceId, [row({ kind: 'event', command: 'a.sh' }), row({ kind: 'event', command: 'b.sh' })]).written;

const expectIssuedAtTheEnd = (store: RuntimeStore, sessionId: string, event: string, before: string) => {
  const occurrence = occurrenceOf(store, sessionId, event);
  expect(occurrence.eventId).toMatch(UUIDV7);
  const eventId = occurrence.eventId;
  if (eventId === null) throw new Error('no event id');
  expect(eventId > before).toBe(true);
  const between = issueBetween(store, sessionId);
  expect(eventId < between).toBe(true);
  const reached = reachWithRows(store, occurrence.id);
  expect(reached).toHaveLength(2);
  expect(sharedEventId(reached)).toBe(occurrence.eventId);
  expect(occurrenceOf(store, sessionId, event).eventId).toBe(occurrence.eventId);
};

describe('§6.5 the event id of a run-end occurrence is issued in the transaction that ends or starts the run', () => {
  it('StopFailure', async () => {
    const { store } = harness();
    const session = newSession(store);
    await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    const before = issueBetween(store, session.id);
    expect((await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'server_error', message: 'x' } })).kind).toBe('ok');
    expectIssuedAtTheEnd(store, session.id, 'StopFailure', before);
  });

  it('StopCancelled', async () => {
    const { store } = harness();
    const session = newSession(store);
    await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    const before = issueBetween(store, session.id);
    expect((await store.transition(claim, ['RUNNING'], 'STOPPED', { stopReason: 'budget' })).kind).toBe('ok');
    expectIssuedAtTheEnd(store, session.id, 'StopCancelled', before);
  });

  it('SubagentStart and SubagentStop', async () => {
    const { store } = harness();
    const session = newSession(store);
    const parent = await enqueue(store, session.id);
    mustClaim(store, 'w1');
    const child = await store.createChildRun({ parentRunId: parent.id, parentCallId: 'call_1', input: 'sub', pins: { agent: { name: 'helper' } }, model: 'fm' });
    if (child.kind !== 'created') throw new Error(`expected a child run, got ${child.kind}`);
    const beforeStart = issueBetween(store, session.id);
    const childClaim = mustClaim(store, 'w2');
    expectIssuedAtTheEnd(store, session.id, 'SubagentStart', beforeStart);
    const beforeStop = issueBetween(store, session.id);
    await store.transition(childClaim, ['RUNNING'], 'COMPLETED');
    expectIssuedAtTheEnd(store, session.id, 'SubagentStop', beforeStop);
  });

  it('keeps an id for an occurrence for which no command is selected', async () => {
    const { store } = harness();
    const session = newSession(store);
    await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'x', message: 'y' } });
    const occurrence = occurrenceOf(store, session.id, 'StopFailure');
    store.hookHost.reach(occurrence.id, []);
    expect(occurrenceOf(store, session.id, 'StopFailure').eventId).toBe(occurrence.eventId);
    expect(occurrence.eventId).toMatch(UUIDV7);
  });
});
