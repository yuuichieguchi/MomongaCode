import { describe, expect, it } from 'vitest';
import type { RuntimeStore } from '@momonga/store';
import { cancelToEnd, deadLetterAll, enqueue, harness, mustClaim, newSession } from './helpers.ts';
import { attach, row } from './client-fixtures.ts';
import { parkWaitingHuman } from './approval-fixture.ts';

const runEnds = (store: RuntimeStore, sessionId: string) =>
  store.hookHost.occurrences(sessionId).filter((occurrence) => occurrence.event !== 'SessionStart' && occurrence.event !== 'SessionEnd').map((occurrence) => ({ event: occurrence.event, runId: occurrence.runId, reason: occurrence.payload['reason'] }));

describe('§6.2 run-end occurrences', () => {
  it('a root run reaching FAILED through the worker writes StopFailure with its error code', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    expect((await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'server_error', message: 'x' } })).kind).toBe('ok');
    expect(runEnds(store, session.id)).toEqual([{ event: 'StopFailure', runId: run.id, reason: 'server_error' }]);
  });

  it('a root run reaching STOPPED writes StopCancelled with its stop reason', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    expect((await store.transition(claim, ['RUNNING'], 'STOPPED', { stopReason: 'budget' })).kind).toBe('ok');
    expect(runEnds(store, session.id)).toEqual([{ event: 'StopCancelled', runId: run.id, reason: 'budget' }]);
  });

  it('a root run cancelled through the sweeper writes StopCancelled with its cancel origin', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    const ended = await cancelToEnd(store, run.id);
    expect(ended.status).toBe('CANCELLED');
    expect(runEnds(store, session.id)).toEqual([{ event: 'StopCancelled', runId: run.id, reason: 'QUEUED' }]);
  });

  it('a dead-lettered root run writes StopFailure', async () => {
    const { store, clock } = harness({ maxAttempts: 1, leaseMs: 1000 });
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    mustClaim(store, 'w1');
    clock.advance(1001);
    const ended = await deadLetterAll(store);
    expect(ended).toEqual([run.id]);
    expect(runEnds(store, session.id).map((occurrence) => ({ event: occurrence.event, runId: occurrence.runId }))).toEqual([{ event: 'StopFailure', runId: run.id }]);
  });

  it('a waiting root run the service stops writes StopCancelled with its stop reason', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    await parkWaitingHuman(store, mustClaim(store, 'w1'));
    const parked = store.getRun(run.id);
    if (parked === undefined) throw new Error('expected the run');
    expect((await store.appendAsService(run.id, parked.version, 'STOPPED', [], { stopReason: 'budget' })).kind).toBe('ok');
    expect(runEnds(store, session.id)).toEqual([{ event: 'StopCancelled', runId: run.id, reason: 'budget' }]);
  });

  it('a completed root run writes no occurrence', async () => {
    const { store } = harness();
    const session = newSession(store);
    await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    expect((await store.transition(claim, ['RUNNING'], 'COMPLETED')).kind).toBe('ok');
    expect(runEnds(store, session.id)).toEqual([]);
  });

  it('records the run client on the occurrence', async () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    const created = await store.createRunAndEnqueue(session.id, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {}, clientId: record.clientId });
    if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
    const claim = mustClaim(store, 'w1');
    await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'x', message: 'y' } });
    expect(store.hookHost.occurrences(session.id).find((occurrence) => occurrence.event === 'StopFailure')?.clientId).toBe(record.clientId);
  });

  it('orders the occurrence before every later row of the session', async () => {
    const { store } = harness();
    const session = newSession(store);
    await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'x', message: 'y' } });
    const [later] = store.hookHost.write(session.id, [row({ kind: 'queue', event: 'UserPromptSubmit' })]).written;
    const occurrence = store.hookHost.occurrences(session.id).find((candidate) => candidate.event === 'StopFailure');
    if (later === undefined || occurrence === undefined) throw new Error('expected a row and an occurrence');
    expect(occurrence.seq).toBeLessThan(later.seq);
  });

  it('a child run reaching a terminal status writes SubagentStop on the root session with the root run and client', async () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    const created = await store.createRunAndEnqueue(session.id, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 10 }, pins: {}, clientId: record.clientId });
    if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
    mustClaim(store, 'w1');
    const child = await store.createChildRun({ parentRunId: created.run.id, parentCallId: 'call_1', input: 'sub', pins: { agent: { name: 'helper' } }, model: 'fm' });
    if (child.kind !== 'created') throw new Error(`expected a child run, got ${child.kind}`);
    const childClaim = mustClaim(store, 'w2');
    expect(childClaim.runId).toBe(child.run.id);
    await store.transition(childClaim, ['RUNNING'], 'COMPLETED');
    const facts = (event: string) => store.hookHost.occurrences(session.id).filter((occurrence) => occurrence.event === event).map((occurrence) => ({ runId: occurrence.runId, clientId: occurrence.clientId, agentId: occurrence.payload['agent_id'], agentType: occurrence.payload['agent_type'] }));
    const expected = [{ runId: created.run.id, clientId: record.clientId, agentId: child.session.id, agentType: 'helper' }];
    expect(facts('SubagentStart')).toEqual(expected);
    expect(facts('SubagentStop')).toEqual(expected);
    expect(store.hookHost.occurrences(child.session.id)).toEqual([]);
  });

  it('writes SubagentStart when the child run starts, not when it is created', async () => {
    const { store } = harness();
    const session = newSession(store);
    const parent = await enqueue(store, session.id);
    mustClaim(store, 'w1');
    const child = await store.createChildRun({ parentRunId: parent.id, parentCallId: 'call_1', input: 'sub', pins: { agent: { name: 'helper' } }, model: 'fm' });
    if (child.kind !== 'created') throw new Error(`expected a child run, got ${child.kind}`);
    expect(store.hookHost.occurrences(session.id).filter((occurrence) => occurrence.event === 'SubagentStart')).toEqual([]);
    mustClaim(store, 'w2');
    expect(store.hookHost.occurrences(session.id).filter((occurrence) => occurrence.event === 'SubagentStart')).toHaveLength(1);
  });

  it('a child cancelled by the end of its root gets its SubagentStop after the root run-end occurrence', async () => {
    const { store } = harness();
    const session = newSession(store);
    const parent = await enqueue(store, session.id);
    const parentClaim = mustClaim(store, 'w1');
    const child = await store.createChildRun({ parentRunId: parent.id, parentCallId: 'call_1', input: 'sub', pins: { agent: { name: 'helper' } }, model: 'fm' });
    if (child.kind !== 'created') throw new Error(`expected a child run, got ${child.kind}`);
    expect((await store.transition(parentClaim, ['RUNNING'], 'FAILED', { error: { code: 'x', message: 'y' } })).kind).toBe('ok');
    await store.finishCancelled(() => undefined);
    expect(store.getRun(child.run.id)?.status).toBe('CANCELLED');
    const ordered = store.hookHost.occurrences(session.id).filter((occurrence) => occurrence.event === 'StopFailure' || occurrence.event === 'SubagentStop').sort((x, y) => x.seq - y.seq).map((occurrence) => occurrence.event);
    expect(ordered).toEqual(['StopFailure', 'SubagentStop']);
  });

  it('issues child run ids outside the root run series', async () => {
    const { store } = harness();
    const session = newSession(store);
    const parent = await enqueue(store, session.id);
    mustClaim(store, 'w1');
    const child = await store.createChildRun({ parentRunId: parent.id, parentCallId: 'call_1', input: 'sub', pins: {}, model: 'fm' });
    if (child.kind !== 'created') throw new Error(`expected a child run, got ${child.kind}`);
    const next = await enqueue(store, session.id);
    expect(Number.parseInt(next.id.replaceAll('-', '').slice(0, 12), 16)).toBe(Number.parseInt(parent.id.replaceAll('-', '').slice(0, 12), 16) + 1);
  });
});
