import { describe, expect, it } from 'vitest';
import type { RuntimeStore } from '@momonga/store';
import { enqueue, harness, mustClaim, newSession, openStoreAt } from './helpers.ts';
import { attach, row } from './client-fixtures.ts';

const PERMISSION_OPTIONS = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' as const },
];

const pendingApproval = async (store: RuntimeStore, sessionId: string, clientId: string) => {
  const created = await store.createRunAndEnqueue(sessionId, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {}, clientId });
  if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
  const claim = mustClaim(store, 'w1');
  store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
  const requested = await store.requestApproval(claim, { callId: 'call_1', options: PERMISSION_OPTIONS, event: { subjectDigest: 'a'.repeat(64), reason: 'edits', shown: { title: 'approval', input: {} } } });
  if (requested.kind !== 'ok') throw new Error(`expected an approval, got ${requested.kind}`);
  return { run: created.run, approval: requested.approval };
};

describe('§5.2 queue rows', () => {
  it('runs one at a time per session, in seq order', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const { written } = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'a.sh' }), row({ kind: 'queue', command: 'b.sh' })]);
    const [first, second] = written;
    if (first === undefined || second === undefined) throw new Error('expected two rows');
    expect(first.seq).toBeLessThan(second.seq);
    expect(store.hookHost.startable(1).map((candidate) => candidate.id)).toEqual([first.id]);
    expect(store.hookHost.start(second.id, 1)).toEqual({ kind: 'not_runnable' });
    expect(store.hookHost.start(first.id, 1)).toMatchObject({ kind: 'started' });
    expect(store.hookHost.startable(1)).toEqual([]);
    store.hookHost.finish(first.id, 1, { kind: 'exited', code: 0 });
    expect(store.hookHost.startable(1).map((candidate) => candidate.id)).toEqual([second.id]);
  });

  it('drops a running queue row whose generation is gone and never runs it twice', () => {
    const h = harness({ generation: 1 });
    const session = newSession(h.store);
    const { written } = h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'a.sh' }), row({ kind: 'queue', command: 'b.sh' })]);
    const [first, second] = written;
    if (first === undefined || second === undefined) throw new Error('expected two rows');
    h.store.hookHost.start(first.id, 1);
    h.store.close();
    const two = openStoreAt(h.dbPath, h.clock, { generation: 2 });
    two.hookHost.generationGone(1);
    expect(two.hookHost.get(first.id)?.status).toBe('dropped');
    expect(two.hookHost.startable(2).map((candidate) => candidate.id)).toEqual([second.id]);
  });

  it('keeps 256 waiting rows, dropping the oldest waiting one and recording one warning per run', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    const running = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'running.sh', runId: run.id })]).written[0];
    if (running === undefined) throw new Error('expected a row');
    store.hookHost.start(running.id, 1);
    const waiting = store.hookHost.write(session.id, Array.from({ length: 256 }, (_, index) => row({ kind: 'queue', command: `w${index}.sh`, runId: run.id }))).written;
    expect(waiting).toHaveLength(256);
    const overflow = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'late1.sh', event: 'Stop', runId: run.id }), row({ kind: 'queue', command: 'late2.sh', event: 'Stop', runId: run.id })]);
    expect(overflow.dropped.map((dropped) => ({ id: dropped.row.id, warning: dropped.warning }))).toEqual([
      { id: waiting[0]?.id, warning: 'Dropped a queued async hook "w0.sh" (Notification): the queue of 256 is full.' },
      { id: waiting[1]?.id, warning: null },
    ]);
    expect(store.hookHost.get(running.id)?.status).toBe('running');
  });

  it('records one drop warning per client record for rows of session events', () => {
    const { store } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    const b = attach(store, session.id);
    store.hookHost.write(session.id, Array.from({ length: 256 }, (_, index) => row({ kind: 'queue', event: 'SessionStart', command: `w${index}.sh`, clientId: a.clientId })));
    const overflow = store.hookHost.write(session.id, [row({ kind: 'queue', event: 'SessionStart', clientId: a.clientId }), row({ kind: 'queue', event: 'SessionStart', clientId: b.clientId }), row({ kind: 'queue', event: 'SessionStart', clientId: a.clientId })]);
    expect(overflow.dropped.map((dropped) => dropped.warning !== null)).toEqual([true, false, false]);
  });
});

describe('§5.2 event rows', () => {
  it('starts every event row of one event in parallel', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const { written } = store.hookHost.write(session.id, [row({ kind: 'event', command: 'a.sh' }), row({ kind: 'event', command: 'b.sh' })]);
    expect(store.hookHost.startable(1).map((candidate) => candidate.id).sort()).toEqual(written.map((candidate) => candidate.id).sort());
  });

  it('is run again by the serving generation when the generation that ran it is gone, until completed', () => {
    const h = harness({ generation: 1 });
    const session = newSession(h.store);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'event' })]).written;
    if (written === undefined) throw new Error('expected a row');
    h.store.hookHost.start(written.id, 1);
    h.store.close();
    const two = openStoreAt(h.dbPath, h.clock, { generation: 2 });
    expect(two.hookHost.startable(2)).toEqual([]);
    two.hookHost.generationGone(1);
    expect(two.hookHost.start(written.id, 2)).toMatchObject({ kind: 'started' });
    two.hookHost.finish(written.id, 2, { kind: 'exited', code: 0 });
    expect(two.hookHost.get(written.id)?.status).toBe('done');
    expect(two.hookHost.start(written.id, 2)).toEqual({ kind: 'not_runnable' });
  });

  it('is run again after its generation released it', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const [written] = store.hookHost.write(session.id, [row({ kind: 'event' })]).written;
    if (written === undefined) throw new Error('expected a row');
    store.hookHost.start(written.id, 1);
    store.hookHost.release(written.id, 1);
    expect(store.hookHost.get(written.id)?.status).toBe('waiting');
  });

  it('ends as timed out and is not run again after its own timeout', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const [written] = store.hookHost.write(session.id, [row({ kind: 'event' })]).written;
    if (written === undefined) throw new Error('expected a row');
    store.hookHost.start(written.id, 1);
    store.hookHost.finish(written.id, 1, { kind: 'timed_out' });
    expect(store.hookHost.get(written.id)?.status).toBe('done');
    expect(store.hookHost.startable(1)).toEqual([]);
  });
});

describe('§5.2 daemon stop (K18d)', () => {
  it('drops waiting and running queue rows when a generation starts after a daemon stop, and keeps every other row', () => {
    const h = harness({ generation: 1 });
    const session = newSession(h.store);
    const { written } = h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'run.sh' }), row({ kind: 'queue', command: 'wait.sh' }), row({ kind: 'event', command: 'end.sh' })]);
    const [running, waiting, event] = written;
    if (running === undefined || waiting === undefined || event === undefined) throw new Error('expected three rows');
    h.store.hookHost.start(running.id, 1);
    h.store.close();
    const two = openStoreAt(h.dbPath, h.clock, { generation: 2 });
    two.hookHost.generationStarted([]);
    expect(two.hookHost.get(running.id)?.status).toBe('dropped');
    expect(two.hookHost.get(waiting.id)?.status).toBe('dropped');
    expect(two.hookHost.get(event.id)?.status).not.toBe('dropped');
  });

  it('drops the async items of an occurrence not yet reached', async () => {
    const h = harness({ generation: 1 });
    const session = newSession(h.store);
    const run = await enqueue(h.store, session.id);
    const claim = mustClaim(h.store, 'w1');
    expect((await h.store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'x', message: 'y' } })).kind).toBe('ok');
    h.store.close();
    const two = openStoreAt(h.dbPath, h.clock, { generation: 2 });
    two.hookHost.generationStarted([]);
    const [occurrence] = two.hookHost.occurrences(session.id);
    if (occurrence === undefined) throw new Error('expected an occurrence');
    const reached = two.hookHost.reach(occurrence.id, [row({ kind: 'queue', event: 'StopFailure', runId: run.id }), row({ kind: 'event', event: 'StopFailure', runId: run.id })]);
    expect(reached.written.map((candidate) => candidate.kind)).toEqual(['event']);
  });
});

describe('§8 wake rows', () => {
  it('is written only for a record that follows and is not closed', () => {
    const { store } = harness();
    const session = newSession(store);
    const tui = attach(store, session.id);
    const print = attach(store, session.id, { kind: 'print', follows: false });
    const closed = attach(store, session.id);
    store.clients.detach(closed.clientId, 'other');
    const { written } = store.hookHost.write(session.id, [row({ kind: 'wake', clientId: tui.clientId }), row({ kind: 'wake', clientId: print.clientId }), row({ kind: 'wake', clientId: closed.clientId }), row({ kind: 'wake', clientId: null })]);
    expect(written.map((candidate) => candidate.clientId)).toEqual([tui.clientId]);
  });

  it('stops holding when its record closes, while the wake rows of another record go on', () => {
    const { store } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    const b = attach(store, session.id);
    const { written } = store.hookHost.write(session.id, [row({ kind: 'wake', clientId: a.clientId }), row({ kind: 'wake', clientId: b.clientId })]);
    const [ofA, ofB] = written;
    if (ofA === undefined || ofB === undefined) throw new Error('expected two rows');
    store.clients.streamEnded(a.clientId, 'holder');
    expect(store.hookHost.conditionHolds(ofA.id)).toBe(true);
    store.clients.detach(a.clientId, 'other');
    expect(store.hookHost.conditionHolds(ofA.id)).toBe(false);
    expect(store.hookHost.conditionHolds(ofB.id)).toBe(true);
  });

  it('applies no result recorded after its condition ended', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const a = attach(store, session.id);
    const [written] = store.hookHost.write(session.id, [row({ kind: 'wake', clientId: a.clientId })]).written;
    if (written === undefined) throw new Error('expected a row');
    store.hookHost.start(written.id, 1);
    store.clients.detach(a.clientId, 'other');
    expect(store.hookHost.finish(written.id, 1, { kind: 'exited', code: 2 })).toEqual({ kind: 'condition_ended', permissionRowsEnded: false });
  });
});

describe('§6.3 permission rows (plan C1)', () => {
  it('holds while the approval is pending and stops when the run client closes', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    const { run, approval } = await pendingApproval(store, session.id, record.clientId);
    const [written] = store.hookHost.write(session.id, [row({ kind: 'permission', event: 'PermissionRequest', runId: run.id, clientId: record.clientId, approvalId: approval.id })]).written;
    if (written === undefined) throw new Error('expected a row');
    expect(store.hookHost.conditionHolds(written.id)).toBe(true);
    store.clients.detach(record.clientId, 'other');
    expect(store.hookHost.conditionHolds(written.id)).toBe(false);
    expect(store.approvals.get(approval.id)?.status).toBe('pending');
  });

  it('stops holding when the approval is answered', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    const { run, approval } = await pendingApproval(store, session.id, record.clientId);
    const [written] = store.hookHost.write(session.id, [row({ kind: 'permission', event: 'PermissionRequest', runId: run.id, clientId: record.clientId, approvalId: approval.id })]).written;
    if (written === undefined) throw new Error('expected a row');
    await store.resolveApproval(approval.id, 'allow_once', 'tui');
    expect(store.hookHost.conditionHolds(written.id)).toBe(false);
  });
});

describe('§5.2 rows after a release or a generation gone', () => {
  it.each(['event', 'wake'] as const)('a released %s row is startable by another generation while its condition holds', (kind) => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    const [written] = store.hookHost.write(session.id, [row({ kind, clientId: record.clientId })]).written;
    if (written === undefined) throw new Error('expected a row');
    store.hookHost.start(written.id, 1);
    expect(store.hookHost.start(written.id, 2)).toEqual({ kind: 'not_runnable' });
    store.hookHost.release(written.id, 1);
    expect(store.hookHost.startable(2).map((candidate) => candidate.id)).toEqual([written.id]);
    expect(store.hookHost.start(written.id, 2)).toMatchObject({ kind: 'started' });
  });

  it('a permission row whose generation is gone is startable again while its approval is pending', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    const { run, approval } = await pendingApproval(store, session.id, record.clientId);
    const [written] = store.hookHost.write(session.id, [row({ kind: 'permission', event: 'PermissionRequest', runId: run.id, clientId: record.clientId, approvalId: approval.id })]).written;
    if (written === undefined) throw new Error('expected a row');
    store.hookHost.start(written.id, 1);
    store.hookHost.generationGone(1);
    expect(store.hookHost.startable(2).map((candidate) => candidate.id)).toEqual([written.id]);
  });

  it('a wake row whose generation is gone is not startable once its record closed', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    const [written] = store.hookHost.write(session.id, [row({ kind: 'wake', clientId: record.clientId })]).written;
    if (written === undefined) throw new Error('expected a row');
    store.hookHost.start(written.id, 1);
    store.clients.detach(record.clientId, 'other');
    store.hookHost.generationGone(1);
    expect(store.hookHost.startable(2)).toEqual([]);
  });

  it('a waiting queue row stays waiting when a generation is gone, and the running one is dropped', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const { written } = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'a.sh' }), row({ kind: 'queue', command: 'b.sh' })]);
    const [running, waiting] = written;
    if (running === undefined || waiting === undefined) throw new Error('expected two rows');
    store.hookHost.start(running.id, 1);
    store.hookHost.generationGone(1);
    expect(store.hookHost.get(running.id)?.status).toBe('dropped');
    expect(store.hookHost.get(waiting.id)?.status).toBe('waiting');
  });
});

describe('§7 the queue after every client is gone', () => {
  it('keeps running queue rows of a session whose records are all closed', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    const { written } = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'a.sh', clientId: record.clientId }), row({ kind: 'queue', command: 'b.sh', clientId: record.clientId })]);
    const [first, second] = written;
    if (first === undefined || second === undefined) throw new Error('expected two rows');
    store.clients.detach(record.clientId, 'other');
    expect(store.hookHost.startable(1).map((candidate) => candidate.id)).toEqual([first.id]);
    store.hookHost.start(first.id, 1);
    expect(store.hookHost.finish(first.id, 1, { kind: 'exited', code: 0 })).toEqual({ kind: 'recorded', permissionRowsEnded: false });
    expect(store.hookHost.startable(1).map((candidate) => candidate.id)).toEqual([second.id]);
  });
});
