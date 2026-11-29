import { describe, expect, it } from 'vitest';
import { INBOX_MAX_PENDING } from '@momonga/protocol';
import type { RunEvent } from '@momonga/protocol';
import type { RuntimeStore } from '@momonga/store';
import { foldRunState, initialRunState, queueDropWarningScope } from '@momonga/store';
import { TEST_FENCE } from '@momonga/testkit';
import { MIGRATIONS } from '../src/schema.ts';
import { migrationFormViolations } from '../src/migration-form.ts';
import { TIMEOUT_MS, enqueue, harness, mustClaim, newSession } from './helpers.ts';
import { attach, row } from './client-fixtures.ts';

const MAIN_LAST_MIGRATION = 60;

const TERMS = { timeoutMs: TIMEOUT_MS, limits: { maxSteps: 10 }, pins: { model: 'fm' } };

const WAKE_TEXT = 'Hook "wake.sh" woke the session:\nnew message';

const OPTIONS = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' as const },
];

const EXECUTION = { hookEvent: 'Stop' as const, command: 'notify.sh', outcome: 'error' as const, exitCode: 1, message: 'boom', durationMs: 12, mode: 'async' as const };

const busyRunOf = async (store: RuntimeStore, sessionId: string, clientId: string) => {
  const created = await store.createRunAndEnqueue(sessionId, { input: 'busy', ...TERMS, clientId });
  if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
  return created.run;
};

const startedWake = (store: RuntimeStore, sessionId: string, clientId: string) => {
  const [written] = store.hookHost.write(sessionId, [row({ kind: 'wake', event: 'Stop', command: 'wake.sh', clientId })]).written;
  if (written === undefined) throw new Error('expected a wake row');
  expect(store.hookHost.start(written.id, 1)).toMatchObject({ kind: 'started' });
  return written;
};

const failRun = async (store: RuntimeStore, sessionId: string, workerId: string) => {
  const run = await enqueue(store, sessionId);
  const claim = mustClaim(store, workerId);
  expect((await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'x', message: 'y' } })).kind).toBe('ok');
  return run;
};

describe('§8 a wake is applied in one transaction with its condition and the inbox limit', () => {
  it('accepts: adds a queue row recording the row client, and ends the row done', async () => {
    const { store, clock } = harness({ generation: 1 });
    const session = newSession(store);
    const a = attach(store, session.id);
    clock.advance(1);
    const b = attach(store, session.id);
    const busy = await busyRunOf(store, session.id, b.clientId);
    const wake = startedWake(store, session.id, a.clientId);
    const woke = await store.hookHost.wake(wake.id, 1, { text: WAKE_TEXT, run: TERMS });
    expect(woke).toMatchObject({ kind: 'accepted', row: { sessionId: session.id, delivery: 'queue', text: WAKE_TEXT, state: 'pending', clientId: a.clientId } });
    expect(store.inbox.list(session.id).map((entry) => ({ text: entry.text, clientId: entry.clientId }))).toEqual([{ text: WAKE_TEXT, clientId: a.clientId }]);
    expect(store.hookHost.get(wake.id)?.status).toBe('done');
    const claim = mustClaim(store, 'w1');
    expect(claim.runId).toBe(busy.id);
    expect((await store.transition(claim, ['RUNNING'], 'COMPLETED')).kind).toBe('ok');
    expect(store.inbox.successorOf(busy.id)?.clientId).toBe(a.clientId);
  });

  it('accepts while the record is awaiting, which is not closed', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const a = attach(store, session.id);
    await busyRunOf(store, session.id, a.clientId);
    const wake = startedWake(store, session.id, a.clientId);
    store.clients.streamEnded(a.clientId, 'holder');
    expect((await store.hookHost.wake(wake.id, 1, { text: WAKE_TEXT, run: TERMS })).kind).toBe('accepted');
    expect(store.inbox.list(session.id)).toHaveLength(1);
  });

  it('is not an act: a later clientless run takes the record that acted last', async () => {
    const { store, clock } = harness({ generation: 1 });
    const session = newSession(store);
    const a = attach(store, session.id);
    clock.advance(1);
    const b = attach(store, session.id);
    clock.advance(1);
    const busy = await busyRunOf(store, session.id, b.clientId);
    clock.advance(1);
    const wake = startedWake(store, session.id, a.clientId);
    expect((await store.hookHost.wake(wake.id, 1, { text: WAKE_TEXT, run: TERMS })).kind).toBe('accepted');
    clock.advance(1);
    const added = await store.inbox.add(session.id, { delivery: 'queue', text: 'peer', run: TERMS });
    if (added.kind !== 'added') throw new Error(`expected the row to be added, got ${added.kind}`);
    const claim = mustClaim(store, 'w1');
    expect(claim.runId).toBe(busy.id);
    expect((await store.transition(claim, ['RUNNING'], 'COMPLETED')).kind).toBe('ok');
    const woken = store.inbox.successorOf(busy.id);
    expect(woken?.clientId).toBe(a.clientId);
    if (woken === undefined) throw new Error('expected the woken run');
    const next = mustClaim(store, 'w2');
    expect(next.runId).toBe(woken.id);
    expect((await store.transition(next, ['RUNNING'], 'COMPLETED')).kind).toBe('ok');
    expect(store.inbox.successorOf(woken.id)?.clientId).toBe(b.clientId);
  });

  it(`refuses when ${INBOX_MAX_PENDING} rows are pending, adds nothing, and ends the row done`, async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const a = attach(store, session.id);
    await busyRunOf(store, session.id, a.clientId);
    for (let index = 0; index < INBOX_MAX_PENDING; index += 1) {
      expect((await store.inbox.add(session.id, { delivery: 'queue', text: `typed ${index}`, run: TERMS })).kind).toBe('added');
    }
    expect(INBOX_MAX_PENDING).toBe(20);
    const wake = startedWake(store, session.id, a.clientId);
    expect(await store.hookHost.wake(wake.id, 1, { text: WAKE_TEXT, run: TERMS })).toEqual({ kind: 'refused' });
    expect(store.inbox.list(session.id)).toHaveLength(20);
    expect(store.inbox.list(session.id).some((entry) => entry.text === WAKE_TEXT)).toBe(false);
    expect(store.hookHost.get(wake.id)?.status).toBe('done');
  });

  it('adds nothing when the record closed before the result was recorded, and ends the row done', async () => {
    const { store, clock } = harness({ generation: 1 });
    const session = newSession(store);
    const a = attach(store, session.id);
    clock.advance(1);
    const b = attach(store, session.id);
    const busy = await busyRunOf(store, session.id, b.clientId);
    const wake = startedWake(store, session.id, a.clientId);
    store.clients.detach(a.clientId, 'other');
    expect(await store.hookHost.wake(wake.id, 1, { text: WAKE_TEXT, run: TERMS })).toEqual({ kind: 'condition_ended' });
    expect(store.inbox.list(session.id)).toEqual([]);
    expect(store.listRuns(session.id).map((run) => run.id)).toEqual([busy.id]);
    expect(store.hookHost.get(wake.id)?.status).toBe('done');
  });

  it('starts the woken run at once in an idle session, with the row client', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const a = attach(store, session.id);
    const wake = startedWake(store, session.id, a.clientId);
    expect((await store.hookHost.wake(wake.id, 1, { text: WAKE_TEXT, run: TERMS })).kind).toBe('accepted');
    expect(store.listRuns(session.id).map((run) => run.clientId)).toEqual([a.clientId]);
  });
});

describe('§9.3 a command ended by a signal it was not sent, or one that could not start', () => {
  it.each([{ kind: 'signaled', signal: 'SIGKILL' }, { kind: 'spawn_error' }] as const)('ends the row done for %o and no generation runs it again', (ending) => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const [written] = store.hookHost.write(session.id, [row({ kind: 'event' })]).written;
    if (written === undefined) throw new Error('expected a row');
    store.hookHost.start(written.id, 1);
    expect(store.hookHost.finish(written.id, 1, ending)).toEqual({ kind: 'recorded', permissionRowsEnded: false });
    expect(store.hookHost.get(written.id)?.status).toBe('done');
    store.hookHost.generationGone(1);
    expect(store.hookHost.startable(2)).toEqual([]);
    expect(store.hookHost.start(written.id, 2)).toEqual({ kind: 'not_runnable' });
  });

  it('counts both endings as ended permission rows, and a released row as not ended', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
    const requested = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event: { subjectDigest: 'a'.repeat(64), reason: 'edits', shown: { title: 'approval', input: {} } } });
    if (requested.kind !== 'ok') throw new Error(`expected an approval, got ${requested.kind}`);
    const rows = store.hookHost.write(session.id, ['a.sh', 'b.sh', 'c.sh'].map((command) => row({ kind: 'permission', event: 'PermissionRequest', command, runId: run.id, approvalId: requested.approval.id }))).written;
    const [a, b, c] = rows;
    if (a === undefined || b === undefined || c === undefined) throw new Error('expected three rows');
    for (const candidate of rows) store.hookHost.start(candidate.id, 1);
    store.hookHost.release(c.id, 1);
    expect(store.hookHost.finish(a.id, 1, { kind: 'signaled', signal: 'SIGSEGV' })).toEqual({ kind: 'recorded', permissionRowsEnded: false });
    expect(store.hookHost.finish(b.id, 1, { kind: 'spawn_error' })).toEqual({ kind: 'recorded', permissionRowsEnded: false });
    expect(store.readRunEvents(run.id, 0, 1000).filter((event) => event.type === 'tool.permission.hooks_ended')).toEqual([]);
    store.hookHost.start(c.id, 2);
    expect(store.hookHost.finish(c.id, 2, { kind: 'spawn_error' })).toEqual({ kind: 'recorded', permissionRowsEnded: true });
    expect(store.readRunEvents(run.id, 0, 1000).filter((event) => event.type === 'tool.permission.hooks_ended')).toHaveLength(1);
  });
});

describe('§5.2 occurrences not yet reached', () => {
  it('lists them across sessions, in seq order per session, with their sessionId', async () => {
    const { store } = harness();
    const one = newSession(store);
    const two = newSession(store, '/work/b');
    const first = await failRun(store, one.id, 'w1');
    const other = await failRun(store, two.id, 'w2');
    const second = await failRun(store, one.id, 'w3');
    const listed = store.hookHost.unreached();
    const of = (sessionId: string) => listed.filter((occurrence) => occurrence.sessionId === sessionId && occurrence.event === 'StopFailure');
    expect(of(one.id).map((occurrence) => occurrence.runId)).toEqual([first.id, second.id]);
    expect(of(two.id).map((occurrence) => occurrence.runId)).toEqual([other.id]);
    const seqs = listed.filter((occurrence) => occurrence.sessionId === one.id).map((occurrence) => occurrence.seq);
    expect(seqs).toEqual([...seqs].sort((left, right) => left - right));
  });

  it('turns an occurrence into rows once: it leaves the listing, and a second reach writes nothing', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await failRun(store, session.id, 'w1');
    const occurrence = store.hookHost.unreached().find((candidate) => candidate.sessionId === session.id && candidate.event === 'StopFailure');
    if (occurrence === undefined) throw new Error('expected an occurrence');
    const reached = store.hookHost.reach(occurrence.id, [row({ kind: 'event', event: 'StopFailure', command: 'fail.sh', runId: run.id })]);
    expect(reached.dropped).toEqual([]);
    expect(reached.written.map((written) => written.command)).toEqual(['fail.sh']);
    expect(store.hookHost.unreached().some((candidate) => candidate.id === occurrence.id)).toBe(false);
    const before = store.hookHost.rowsOf(session.id).length;
    expect(store.hookHost.reach(occurrence.id, [row({ kind: 'event', event: 'StopFailure', command: 'again.sh', runId: run.id })])).toEqual({ written: [], dropped: [] });
    expect(store.hookHost.rowsOf(session.id)).toHaveLength(before);
  });

  it('reports the rows it dropped as write does', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const run = await failRun(store, session.id, 'w1');
    const [running] = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'running.sh', runId: run.id })]).written;
    if (running === undefined) throw new Error('expected a row');
    store.hookHost.start(running.id, 1);
    const waiting = store.hookHost.write(session.id, Array.from({ length: 256 }, (_, index) => row({ kind: 'queue', command: `w${index}.sh`, runId: run.id }))).written;
    expect(waiting).toHaveLength(256);
    const occurrence = store.hookHost.unreached().find((candidate) => candidate.sessionId === session.id && candidate.event === 'StopFailure');
    if (occurrence === undefined) throw new Error('expected an occurrence');
    const reached = store.hookHost.reach(occurrence.id, [row({ kind: 'queue', event: 'StopFailure', command: 'late.sh', runId: run.id })]);
    expect(reached.written.map((written) => written.command)).toEqual(['late.sh']);
    expect(reached.dropped.map((dropped) => ({ id: dropped.row.id, warning: dropped.warning }))).toEqual([
      { id: waiting[0]?.id, warning: 'Dropped a queued async hook "w0.sh" (Notification): the queue of 256 is full.' },
    ]);
  });
});

describe('§9.3 where a host result is written', () => {
  it('appends a hook record to the journal of a run that is not terminal', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    mustClaim(store, 'w1');
    expect(store.hookHost.record({ runId: run.id }, { type: 'hook', execution: EXECUTION })).toEqual({ kind: 'run' });
    expect(store.readRunEvents(run.id, 0, 1000).filter((event) => event.type === 'hook.completed')).toEqual([expect.objectContaining({ type: 'hook.completed', ...EXECUTION })]);
  });

  it('appends a warning as a notice of level warning to a run that is not terminal', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    expect(store.hookHost.record({ runId: run.id }, { type: 'warning', message: 'Dropped a queued async hook.' })).toEqual({ kind: 'run' });
    expect(store.readRunEvents(run.id, 0, 1000).filter((event) => event.type === 'notice')).toEqual([expect.objectContaining({ type: 'notice', level: 'warning', message: 'Dropped a queued async hook.' })]);
  });

  it('writes a session event of the run session when the run is terminal', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await failRun(store, session.id, 'w1');
    const journal = store.readRunEvents(run.id, 0, 1000).length;
    expect(store.hookHost.record({ runId: run.id }, { type: 'hook', execution: EXECUTION })).toEqual({ kind: 'session' });
    expect(store.hookHost.record({ runId: run.id }, { type: 'warning', message: 'late' })).toEqual({ kind: 'session' });
    expect(store.readRunEvents(run.id, 0, 1000)).toHaveLength(journal);
    const events = store.readSessionEventStream(session.id, 0, 1000).filter((event) => event.type === 'hook.completed' || event.type === 'notice');
    expect(events).toEqual([
      expect.objectContaining({ type: 'hook.completed', sessionId: session.id, ...EXECUTION }),
      expect.objectContaining({ type: 'notice', sessionId: session.id, level: 'warning', message: 'late' }),
    ]);
  });

  it('writes a session event for a session target', () => {
    const { store } = harness();
    const session = newSession(store);
    const execution = { ...EXECUTION, hookEvent: 'SessionStart' as const, mode: 'rewake' as const };
    expect(store.hookHost.record({ sessionId: session.id }, { type: 'hook', execution })).toEqual({ kind: 'session' });
    expect(store.readSessionEventStream(session.id, 0, 1000).filter((event) => event.type === 'hook.completed')).toEqual([expect.objectContaining({ type: 'hook.completed', sessionId: session.id, ...execution })]);
  });

  it('records in an additive migration that this build writes the session event types hook.completed and notice', () => {
    const added = MIGRATIONS.filter((migration) => migration.version > MAIN_LAST_MIGRATION);
    const recording = added.filter((migration) => migration.name.includes('session event type') && migration.name.includes('hook.completed') && migration.name.includes('notice'));
    expect(recording).toHaveLength(1);
    for (const migration of recording) expect(migrationFormViolations(migration.sql)).toEqual([]);
  });
});

describe('§9.3 the fold counts hook records whose mode is absent or awaited and no other', () => {
  const foldedHooks = (store: RuntimeStore, runId: string, sessionId: string) => {
    const hooks = store.readRunEvents(runId, 0, 1000).filter((event): event is Extract<RunEvent, { type: 'hook.completed' }> => event.type === 'hook.completed');
    const state = hooks.reduce(foldRunState, initialRunState({ runId, sessionId, fence: TEST_FENCE }));
    return { count: hooks.length, stopHookRanSinceResponse: state.stopHookRanSinceResponse, stops: state.hookCompletions['Stop'] ?? 0 };
  };

  const stopExecution = { hookEvent: 'Stop' as const, command: 'stop.sh', outcome: 'success' as const, exitCode: 0, durationMs: 4 };

  it.each(['async', 'rewake'] as const)('a Stop record of mode %s written by the host neither counts nor sets stopHookRanSinceResponse', async (mode) => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    mustClaim(store, 'w1');
    expect(store.hookHost.record({ runId: run.id }, { type: 'hook', execution: { ...stopExecution, mode } })).toEqual({ kind: 'run' });
    expect(foldedHooks(store, run.id, session.id)).toEqual({ count: 1, stopHookRanSinceResponse: false, stops: 0 });
  });

  it('a Stop record of mode awaited counts as on main', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    mustClaim(store, 'w1');
    store.hookHost.record({ runId: run.id }, { type: 'hook', execution: { ...stopExecution, mode: 'awaited' } });
    expect(foldedHooks(store, run.id, session.id)).toEqual({ count: 1, stopHookRanSinceResponse: true, stops: 1 });
  });

  it('a Stop record without mode counts as on main', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    store.append(claim, [{ type: 'hook.completed', ...stopExecution }]);
    expect(foldedHooks(store, run.id, session.id)).toEqual({ count: 1, stopHookRanSinceResponse: true, stops: 1 });
  });
});

describe('§5.2 waiting rows end with their condition', () => {
  const pending = async (store: RuntimeStore, sessionId: string, clientId: string) => {
    const run = await busyRunOf(store, sessionId, clientId);
    const claim = mustClaim(store, 'w1');
    store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
    const requested = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event: { subjectDigest: 'a'.repeat(64), reason: 'edits', shown: { title: 'approval', input: {} } } });
    if (requested.kind !== 'ok') throw new Error(`expected an approval, got ${requested.kind}`);
    return { run, claim, approval: requested.approval };
  };
  const hooksEnded = (store: RuntimeStore, runId: string) => store.readRunEvents(runId, 0, 1000).filter((event) => event.type === 'tool.permission.hooks_ended');

  it('ends waiting wake and permission rows when their record closes, deletes their values, and records hooks_ended once', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const a = attach(store, session.id);
    const { run, approval } = await pending(store, session.id, a.clientId);
    const { written } = store.hookHost.write(session.id, [
      row({ kind: 'wake', clientId: a.clientId }),
      row({ kind: 'permission', event: 'PermissionRequest', command: 'p1.sh', runId: run.id, clientId: a.clientId, approvalId: approval.id }),
      row({ kind: 'permission', event: 'PermissionRequest', command: 'p2.sh', runId: run.id, clientId: a.clientId, approvalId: approval.id }),
    ]);
    expect(written).toHaveLength(3);
    expect(written.map((candidate) => store.hookHost.valuesOf(candidate.id))).not.toContain(null);
    store.clients.detach(a.clientId, 'other');
    expect(written.map((candidate) => store.hookHost.get(candidate.id)?.status)).toEqual(['done', 'done', 'done']);
    expect(written.map((candidate) => store.hookHost.valuesOf(candidate.id))).toEqual([null, null, null]);
    expect(hooksEnded(store, run.id)).toHaveLength(1);
    expect(store.hookHost.startable(1)).toEqual([]);
  });

  it('ends waiting permission rows when their approval is resolved, and deletes their values', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const a = attach(store, session.id);
    const { run, approval } = await pending(store, session.id, a.clientId);
    const [written] = store.hookHost.write(session.id, [row({ kind: 'permission', event: 'PermissionRequest', runId: run.id, clientId: a.clientId, approvalId: approval.id })]).written;
    if (written === undefined) throw new Error('expected a row');
    await store.resolveApproval(approval.id, 'allow_once', 'tui');
    expect(store.hookHost.get(written.id)?.status).toBe('done');
    expect(store.hookHost.valuesOf(written.id)).toBeNull();
  });

  it('ends waiting permission rows when their approval is superseded', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const a = attach(store, session.id);
    const { run, claim, approval } = await pending(store, session.id, a.clientId);
    const [written] = store.hookHost.write(session.id, [row({ kind: 'permission', event: 'PermissionRequest', runId: run.id, clientId: a.clientId, approvalId: approval.id })]).written;
    if (written === undefined) throw new Error('expected a row');
    const again = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event: { subjectDigest: 'b'.repeat(64), reason: 'edits', shown: { title: 'approval', input: {} } } });
    expect(again.kind).toBe('ok');
    expect(store.approvals.get(approval.id)?.status).not.toBe('pending');
    expect(store.hookHost.get(written.id)?.status).toBe('done');
    expect(store.hookHost.valuesOf(written.id)).toBeNull();
  });

  it('gives no drop-warning scope to a row of neither a run nor a client', () => {
    expect(queueDropWarningScope({ runId: null, clientId: null })).toBeNull();
    expect(queueDropWarningScope({ runId: 'r', clientId: 'c' })).toEqual({ runId: 'r', clientId: null });
    expect(queueDropWarningScope({ runId: null, clientId: 'c' })).toEqual({ runId: null, clientId: 'c' });
  });
});
