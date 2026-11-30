import { describe, expect, it } from 'vitest';
import { COMPACT_PIN_KEY } from '@momonga/protocol';
import type { Claim, HostRow, RuntimeStore } from '@momonga/store';
import { enqueue, harness, mustClaim, newSession, openStoreAt } from './helpers.ts';
import { attach, closeEveryExpired, endRow, row } from './client-fixtures.ts';

const ITEM = { timeout: 30, hosts: ['api.example.com'], keepEnv: ['SURFACE_ID'] } as const;

const itemOf = (written: HostRow | undefined) => ({ timeout: written?.timeout, hosts: written?.hosts, keepEnv: written?.keepEnv });

const OPTIONS = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' as const },
];

const pendingApproval = async (store: RuntimeStore, sessionId: string) => {
  const run = await enqueue(store, sessionId);
  const claim = mustClaim(store, 'w1');
  store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
  const requested = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event: { subjectDigest: 'a'.repeat(64), reason: 'edits', shown: { title: 'approval', input: {} } } });
  if (requested.kind !== 'ok') throw new Error(`expected an approval, got ${requested.kind}`);
  return { run, approval: requested.approval };
};

const hooksEnded = (store: RuntimeStore, runId: string) => store.readRunEvents(runId, 0, 1000).filter((event) => event.type === 'tool.permission.hooks_ended');

const takenTexts = async (store: RuntimeStore, claim: Claim) => {
  const taken = await store.sessionFacts.takePendingContext(claim);
  if (taken.kind !== 'taken') throw new Error(`expected the context to be taken, got ${taken.kind}`);
  return taken.items;
};

describe('§5.2 a row carries its item as selected at its event', () => {
  it('gives back timeout, hosts and keepEnv from write, rowsOf, get and startable', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const [written] = store.hookHost.write(session.id, [row({ kind: 'event', ...ITEM })]).written;
    if (written === undefined) throw new Error('expected a row');
    expect(itemOf(written)).toEqual(ITEM);
    expect(itemOf(store.hookHost.get(written.id))).toEqual(ITEM);
    expect(itemOf(store.hookHost.rowsOf(session.id)[0])).toEqual(ITEM);
    expect(itemOf(store.hookHost.startable(1)[0])).toEqual(ITEM);
  });

  it('leaves absent keys absent', () => {
    const { store } = harness();
    const session = newSession(store);
    const [written] = store.hookHost.write(session.id, [row({ kind: 'event' })]).written;
    if (written === undefined) throw new Error('expected a row');
    const read = store.hookHost.get(written.id);
    expect(read).toBeDefined();
    expect(read).not.toHaveProperty('timeout');
    expect(read).not.toHaveProperty('hosts');
    expect(read).not.toHaveProperty('keepEnv');
  });

  it('carries them on rows written by attach, detach, closeExpiredOne and reach', async () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const attached = store.clients.attach({ sessionId: session.id, kind: 'tui', source: 'startup', follows: true, values: {}, pid: 1, startedAt: '2026-11-28T11:34:59.845Z' }, { rows: [row({ kind: 'event', event: 'SessionStart', ...ITEM })] });
    if (attached.kind !== 'attached') throw new Error('expected the attach');
    expect(itemOf(attached.rows[0])).toEqual(ITEM);
    const detached = store.clients.detach(attached.record.clientId, 'other', [{ ...endRow(attached.record.clientId, 'other'), ...ITEM }]);
    if (detached.kind !== 'closed') throw new Error('expected the close');
    expect(itemOf(detached.rows[0])).toEqual(ITEM);
    const b = attach(store, session.id);
    store.clients.streamEnded(b.clientId, 'holder');
    clock.advance(200_000);
    closeEveryExpired(store, 120_000, (record) => [{ ...endRow(record.clientId, 'other'), ...ITEM, timeout: 7 }]);
    expect(store.hookHost.rowsOf(session.id).filter((candidate) => candidate.clientId === b.clientId).map((candidate) => candidate.timeout)).toEqual([7]);
    await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'x', message: 'y' } });
    const occurrence = store.hookHost.occurrences(session.id).find((candidate) => candidate.event === 'StopFailure');
    if (occurrence === undefined) throw new Error('expected an occurrence');
    expect(itemOf(store.hookHost.reach(occurrence.id, [row({ kind: 'event', event: 'StopFailure', ...ITEM })]).written[0])).toEqual(ITEM);
  });

  it('keeps the item of an earlier row when a later row of the same command has other values', () => {
    const { store } = harness();
    const session = newSession(store);
    const [first] = store.hookHost.write(session.id, [row({ kind: 'event', ...ITEM })]).written;
    store.hookHost.write(session.id, [row({ kind: 'event', timeout: 99, hosts: ['other.example.com'], keepEnv: ['OTHER'] })]);
    if (first === undefined) throw new Error('expected a row');
    expect(itemOf(store.hookHost.get(first.id))).toEqual(ITEM);
  });
});

describe('§7 pending context of a session', () => {
  it('takes nothing with a lost lease, and keeps the context for the claim that holds the run', async () => {
    const { store } = harness();
    const session = newSession(store);
    await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    store.sessionFacts.addPendingContext(session.id, { event: 'SessionStart', text: 'kept' });
    expect(await store.sessionFacts.takePendingContext({ ...claim, leaseToken: claim.leaseToken + 1 })).toEqual({ kind: 'lease_lost' });
    expect(await store.sessionFacts.takePendingContext(claim)).toEqual({ kind: 'taken', items: [{ event: 'SessionStart', text: 'kept' }] });
  });

  it('is taken once, in the order added, by the claim of a running root run', async () => {
    const { store } = harness();
    const session = newSession(store);
    await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    store.sessionFacts.addPendingContext(session.id, { event: 'SessionStart', text: 'first' });
    store.sessionFacts.addPendingContext(session.id, { event: 'Stop', text: 'second' });
    expect(await takenTexts(store, claim)).toEqual([{ event: 'SessionStart', text: 'first' }, { event: 'Stop', text: 'second' }]);
    expect(await takenTexts(store, claim)).toEqual([]);
  });

  it('waits for the next root run when none is running', async () => {
    const { store } = harness();
    const session = newSession(store);
    store.sessionFacts.addPendingContext(session.id, { event: 'SessionStart', text: 'later' });
    await enqueue(store, session.id);
    expect(await takenTexts(store, mustClaim(store, 'w1'))).toEqual([{ event: 'SessionStart', text: 'later' }]);
  });

  it('is not taken by a compact-only claim or a child run claim', async () => {
    const { store } = harness();
    const session = newSession(store);
    store.sessionFacts.addPendingContext(session.id, { event: 'SessionStart', text: 'kept' });
    const compact = await store.createRunAndEnqueue(session.id, { input: '', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: { [COMPACT_PIN_KEY]: {} } });
    expect(compact.kind).toBe('created');
    const compactClaim = mustClaim(store, 'w1');
    expect(await takenTexts(store, compactClaim)).toEqual([]);
    await store.transition(compactClaim, ['RUNNING'], 'COMPLETED');
    const parent = await enqueue(store, session.id);
    const parentClaim = mustClaim(store, 'w2');
    const child = await store.createChildRun({ parentRunId: parent.id, parentCallId: 'call_1', input: 'sub', pins: {}, model: 'fm' });
    if (child.kind !== 'created') throw new Error(`expected a child run, got ${child.kind}`);
    expect(await takenTexts(store, mustClaim(store, 'w3'))).toEqual([]);
    expect(await takenTexts(store, parentClaim)).toEqual([{ event: 'SessionStart', text: 'kept' }]);
  });

  it('survives a store reopen', async () => {
    const h = harness();
    const session = newSession(h.store);
    h.store.sessionFacts.addPendingContext(session.id, { event: 'SessionStart', text: 'durable' });
    h.store.close();
    const reopened = openStoreAt(h.dbPath, h.clock);
    await enqueue(reopened, session.id);
    expect(await takenTexts(reopened, mustClaim(reopened, 'w1'))).toEqual([{ event: 'SessionStart', text: 'durable' }]);
  });
});

describe('§6.3 the end of the PermissionRequest rows of an approval', () => {
  const permissionRows = (store: RuntimeStore, sessionId: string, runId: string, approvalId: string, count: number) =>
    store.hookHost.write(sessionId, Array.from({ length: count }, (_, index) => row({ kind: 'permission', event: 'PermissionRequest', command: `p${index}.sh`, runId, approvalId }))).written;

  it('records hooks_ended once, with the finish of the last permission row of a pending approval', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const { run, approval } = await pendingApproval(store, session.id);
    const [a, b] = permissionRows(store, session.id, run.id, approval.id, 2);
    if (a === undefined || b === undefined) throw new Error('expected two rows');
    store.hookHost.start(a.id, 1);
    store.hookHost.start(b.id, 1);
    expect(store.hookHost.finish(a.id, 1, { kind: 'exited', code: 0 })).toEqual({ kind: 'recorded', permissionRowsEnded: false });
    expect(hooksEnded(store, run.id)).toEqual([]);
    expect(store.hookHost.finish(b.id, 1, { kind: 'timed_out' })).toEqual({ kind: 'recorded', permissionRowsEnded: true });
    expect(hooksEnded(store, run.id).map((event) => (event.type === 'tool.permission.hooks_ended' ? event.approvalId : null))).toEqual([approval.id]);
  });

  it('counts only permission rows of that approval', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    const { run, approval } = await pendingApproval(store, session.id);
    const [permission] = permissionRows(store, session.id, run.id, approval.id, 1);
    const [queued] = store.hookHost.write(session.id, [row({ kind: 'queue', event: 'PermissionRequest', runId: run.id, approvalId: approval.id })]).written;
    store.hookHost.write(session.id, [row({ kind: 'wake', event: 'PermissionRequest', runId: run.id, clientId: record.clientId, approvalId: approval.id })]);
    if (permission === undefined || queued === undefined) throw new Error('expected rows');
    store.hookHost.start(permission.id, 1);
    expect(store.hookHost.finish(permission.id, 1, { kind: 'exited', code: 1 })).toEqual({ kind: 'recorded', permissionRowsEnded: true });
    store.hookHost.start(queued.id, 1);
    expect(store.hookHost.finish(queued.id, 1, { kind: 'exited', code: 0 })).toEqual({ kind: 'recorded', permissionRowsEnded: false });
    expect(hooksEnded(store, run.id)).toHaveLength(1);
  });

  it('counts a row whose condition ended as ended', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    const created = await store.createRunAndEnqueue(session.id, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {}, clientId: record.clientId });
    if (created.kind !== 'created') throw new Error('expected a run');
    const claim = mustClaim(store, 'w1');
    store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
    const requested = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event: { subjectDigest: 'a'.repeat(64), reason: 'edits', shown: { title: 'approval', input: {} } } });
    if (requested.kind !== 'ok') throw new Error('expected an approval');
    const [only] = store.hookHost.write(session.id, [row({ kind: 'permission', event: 'PermissionRequest', runId: created.run.id, clientId: record.clientId, approvalId: requested.approval.id })]).written;
    if (only === undefined) throw new Error('expected a row');
    store.hookHost.start(only.id, 1);
    store.clients.detach(record.clientId, 'other');
    expect(store.hookHost.finish(only.id, 1, { kind: 'exited', code: 0 })).toEqual({ kind: 'condition_ended', permissionRowsEnded: true });
    expect(hooksEnded(store, created.run.id)).toHaveLength(1);
  });

  it('does not count a released row as ended', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const { run, approval } = await pendingApproval(store, session.id);
    const [only] = permissionRows(store, session.id, run.id, approval.id, 1);
    if (only === undefined) throw new Error('expected a row');
    store.hookHost.start(only.id, 1);
    store.hookHost.release(only.id, 1);
    expect(hooksEnded(store, run.id)).toEqual([]);
  });

  it('writes one record when two generations finished the rows', async () => {
    const h = harness({ generation: 1 });
    const session = newSession(h.store);
    const { run, approval } = await pendingApproval(h.store, session.id);
    const [a, b] = permissionRows(h.store, session.id, run.id, approval.id, 2);
    if (a === undefined || b === undefined) throw new Error('expected two rows');
    h.store.hookHost.start(a.id, 1);
    h.store.hookHost.start(b.id, 1);
    h.store.hookHost.finish(a.id, 1, { kind: 'exited', code: 0 });
    h.store.hookHost.release(b.id, 1);
    h.store.close();
    const two = openStoreAt(h.dbPath, h.clock, { generation: 2 });
    two.hookHost.start(b.id, 2);
    expect(two.hookHost.finish(b.id, 2, { kind: 'exited', code: 0 })).toEqual({ kind: 'recorded', permissionRowsEnded: true });
    expect(hooksEnded(two, run.id)).toHaveLength(1);
  });

  it('writes nothing when the approval was already resolved', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const { run, approval } = await pendingApproval(store, session.id);
    const [only] = permissionRows(store, session.id, run.id, approval.id, 1);
    if (only === undefined) throw new Error('expected a row');
    store.hookHost.start(only.id, 1);
    await store.resolveApproval(approval.id, 'allow_once', 'tui');
    const finished = store.hookHost.finish(only.id, 1, { kind: 'exited', code: 0 });
    expect(finished).toMatchObject({ permissionRowsEnded: false });
    expect(hooksEnded(store, run.id)).toEqual([]);
  });

  it('writes nothing at generationGone while the approval is pending, because the row runs again', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const { run, approval } = await pendingApproval(store, session.id);
    const [only] = permissionRows(store, session.id, run.id, approval.id, 1);
    if (only === undefined) throw new Error('expected a row');
    store.hookHost.start(only.id, 1);
    store.hookHost.generationGone(1);
    expect(hooksEnded(store, run.id)).toEqual([]);
    expect(store.hookHost.startable(2).map((candidate) => candidate.id)).toEqual([only.id]);
  });
});
