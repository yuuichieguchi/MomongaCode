import { describe, expect, it } from 'vitest';
import type { RuntimeStore } from '@momonga/store';
import { enqueue, harness, mustClaim, newSession, openStoreAt } from './helpers.ts';
import { attach, row } from './client-fixtures.ts';
import { EXPIRES_MS, INPUT_REQUESTS } from './approval-fixture.ts';

const OPTIONS = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' as const },
];

const event = { subjectDigest: 'a'.repeat(64), reason: 'edits', shown: { title: 'approval', input: {} } };

const START_EXECUTION = { hookEvent: 'SessionStart' as const, command: 'start.sh', outcome: 'success' as const, exitCode: 0, durationMs: 3 };

const asyncRow = (runId: string, command = 'a.sh', event: 'Stop' | 'UserPromptSubmit' | 'SessionStart' = 'Stop') => row({ kind: 'queue', event, command, runId });

describe('§5.2 the rows of one event of a run are written once', () => {
  it('writes nothing for an identity already written, whatever rows it is given', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    const identity = { runId: run.id, event: 'Stop' as const, key: 'resp_1' };
    const first = store.hookHost.write(session.id, [asyncRow(run.id, 'a.sh'), row({ kind: 'event', event: 'Stop', command: 'b.sh', runId: run.id })], { identity });
    expect(first.written.map((written) => written.command)).toEqual(['a.sh', 'b.sh']);
    expect(store.hookHost.write(session.id, [asyncRow(run.id, 'other.sh')], { identity })).toEqual({ written: [], dropped: [] });
    expect(store.hookHost.rowsOf(session.id)).toHaveLength(2);
  });

  it('remembers the identity after the rows finished, and from another generation', async () => {
    const h = harness({ generation: 1 });
    const session = newSession(h.store);
    const run = await enqueue(h.store, session.id);
    const identity = { runId: run.id, event: 'UserPromptSubmit' as const, key: run.id };
    const [written] = h.store.hookHost.write(session.id, [asyncRow(run.id, 'a.sh', 'UserPromptSubmit')], { identity }).written;
    if (written === undefined) throw new Error('expected a row');
    h.store.hookHost.start(written.id, 1);
    h.store.hookHost.finish(written.id, 1, { kind: 'exited', code: 0 });
    expect(h.store.hookHost.write(session.id, [asyncRow(run.id, 'a.sh', 'UserPromptSubmit')], { identity })).toEqual({ written: [], dropped: [] });
    h.store.close();
    const two = openStoreAt(h.dbPath, h.clock, { generation: 2 });
    expect(two.hookHost.write(session.id, [asyncRow(run.id, 'a.sh', 'UserPromptSubmit')], { identity })).toEqual({ written: [], dropped: [] });
    expect(two.hookHost.rowsOf(session.id)).toHaveLength(1);
  });

  it('remembers the identity after its rows were dropped by a cold start', async () => {
    const h = harness({ generation: 1 });
    const session = newSession(h.store);
    const run = await enqueue(h.store, session.id);
    const identity = { runId: run.id, event: 'Stop' as const, key: 'resp_1' };
    h.store.hookHost.write(session.id, [asyncRow(run.id)], { identity });
    h.store.close();
    const two = openStoreAt(h.dbPath, h.clock, { generation: 2 });
    two.hookHost.generationStarted([]);
    expect(two.hookHost.rowsOf(session.id).map((written) => written.status)).toEqual(['dropped']);
    expect(two.hookHost.write(session.id, [asyncRow(run.id)], { identity })).toEqual({ written: [], dropped: [] });
  });

  it('keeps writes of another key, event or run independent', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    const other = await enqueue(store, session.id);
    const base = { runId: run.id, event: 'Stop' as const, key: 'k1' };
    const counts = [
      base,
      { ...base, key: 'k2' },
      { ...base, event: 'UserPromptSubmit' as const },
      { ...base, runId: other.id },
    ].map((identity) => store.hookHost.write(session.id, [asyncRow(identity.runId)], { identity }).written.length);
    expect(counts).toEqual([1, 1, 1, 1]);
  });

  it('writes every time without an identity, as today', () => {
    const { store } = harness();
    const session = newSession(store);
    expect(store.hookHost.write(session.id, [row({ kind: 'event' })]).written).toHaveLength(1);
    expect(store.hookHost.write(session.id, [row({ kind: 'event' })]).written).toHaveLength(1);
    expect(store.hookHost.rowsOf(session.id)).toHaveLength(2);
  });
});

describe('§4 the fallback SessionStart announces the session with its event', () => {
  it('announceStart on the write sets startAnnounced with the rows, and a repeat changes nothing', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    const identity = { runId: run.id, event: 'SessionStart' as const, key: run.id };
    expect(store.getSession(session.id)?.startAnnounced).toBe(false);
    expect(store.hookHost.write(session.id, [asyncRow(run.id, 's.sh', 'SessionStart')], { identity, announceStart: true }).written).toHaveLength(1);
    expect(store.getSession(session.id)?.startAnnounced).toBe(true);
    expect(store.hookHost.write(session.id, [asyncRow(run.id, 's.sh', 'SessionStart')], { identity, announceStart: true })).toEqual({ written: [], dropped: [] });
    expect(store.getSession(session.id)?.startAnnounced).toBe(true);
    expect(store.sessionFacts.announceStart(session.id)).toBe(false);
  });

  it('a write without announceStart leaves the session not announced', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    store.hookHost.write(session.id, [asyncRow(run.id, 's.sh', 'SessionStart')], { identity: { runId: run.id, event: 'SessionStart', key: run.id } });
    expect(store.getSession(session.id)?.startAnnounced).toBe(false);
  });

  it('announceStart on the claim append sets startAnnounced with the hook records', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    expect(store.append(claim, [{ type: 'hook.completed', ...START_EXECUTION }], { announceStart: true }).kind).toBe('ok');
    expect(store.getSession(session.id)?.startAnnounced).toBe(true);
    expect(store.readRunEvents(run.id, 0, 1000).filter((candidate) => candidate.type === 'hook.completed')).toHaveLength(1);
  });

  it('a claim append whose lease is lost announces nothing', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    expect(store.append({ ...claim, leaseToken: claim.leaseToken + 1 }, [{ type: 'hook.completed', ...START_EXECUTION }], { announceStart: true }).kind).toBe('lease_lost');
    expect(store.getSession(session.id)?.startAnnounced).toBe(false);
    expect(store.readRunEvents(run.id, 0, 1000).filter((candidate) => candidate.type === 'hook.completed')).toEqual([]);
  });
});

describe('§5.2 the announcing requests report the queue rows they dropped', () => {
  const fullQueue = async (store: RuntimeStore) => {
    const session = newSession(store);
    const record = attach(store, session.id);
    const created = await store.createRunAndEnqueue(session.id, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {}, clientId: record.clientId });
    if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
    const claim = mustClaim(store, 'w1');
    store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
    const [running] = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'running.sh', runId: created.run.id })]).written;
    if (running === undefined) throw new Error('expected a row');
    store.hookHost.start(running.id, 1);
    const waiting = store.hookHost.write(session.id, Array.from({ length: 256 }, (_, index) => row({ kind: 'queue', command: `w${index}.sh`, runId: created.run.id }))).written;
    const late = row({ kind: 'queue', event: 'Notification', command: 'late.sh', clientId: record.clientId });
    return { claim, waiting, late };
  };
  const expected = (waiting: readonly { id: string }[]) => [{ id: waiting[0]?.id, warning: 'Dropped a queued async hook "w0.sh" (Notification): the queue of 256 is full.' }];
  const droppedOf = (result: { kind: string; dropped?: readonly { row: { id: string }; warning: string | null }[] }) => {
    if (result.kind !== 'ok' || result.dropped === undefined) throw new Error(`expected dropped rows, got ${result.kind}`);
    return result.dropped.map((dropped) => ({ id: dropped.row.id, warning: dropped.warning }));
  };

  it('requestApproval', async () => {
    const { store } = harness({ generation: 1 });
    const { claim, waiting, late } = await fullQueue(store);
    expect(droppedOf(await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event }, [late]))).toEqual(expected(waiting));
  });

  it('requestUnknownAck', async () => {
    const { store } = harness({ generation: 1 });
    const { claim, waiting, late } = await fullQueue(store);
    store.append(claim, [
      { type: 'tool.started', callId: 'call_1', idemKey: 'idem-call_1' },
      { type: 'tool.reconciled', callId: 'call_1', outcome: 'unknown', output: 'interrupted' },
    ]);
    expect(droppedOf(await store.requestUnknownAck(claim, { callIds: ['call_1'] }, [late]))).toEqual(expected(waiting));
  });

  it('requestElicitation', async () => {
    const { store } = harness({ generation: 1 });
    const { claim, waiting, late } = await fullQueue(store);
    expect(droppedOf(await store.requestElicitation(claim, { callId: 'call_1', expiresAt: EXPIRES_MS, server: 'remote', requests: INPUT_REQUESTS }, [late]))).toEqual(expected(waiting));
  });

  it('returns an empty list when nothing was dropped', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
    expect(await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event })).toMatchObject({ kind: 'ok', rows: [], dropped: [] });
  });
});
