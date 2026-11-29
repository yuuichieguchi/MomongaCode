import { describe, expect, it } from 'vitest';
import { APPROVAL_RESOLVERS, COMPACT_PIN_KEY, HOOK_STOPPED_CODE } from '@momonga/protocol';
import type { Claim, RuntimeStore } from '@momonga/store';
import { enqueue, harness, mustClaim, newSession } from './helpers.ts';
import { attach, row, startRow } from './client-fixtures.ts';

const OPTIONS = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' as const },
];

const withCall = async (store: RuntimeStore): Promise<Claim> => {
  const session = newSession(store);
  await enqueue(store, session.id);
  const claim = mustClaim(store, 'w1');
  store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Bash', kind: 'execute', title: 'Bash', rawInput: {} }]);
  return claim;
};

const PREPARED = { eventTypes: ['user.message' as const], measure: () => ({ type: 'context.contribution' as const, items: [{ kind: 'memory' as const, id: 'm1', contributed: true }] }) };

const executionOf = (command: string) => ({ hookEvent: 'SessionStart' as const, command, outcome: 'success' as const, exitCode: 0, durationMs: 3 });

const event = { subjectDigest: 'a'.repeat(64), reason: 'asks', shown: { title: 'approval', input: {} } };

const takenOutcomes = async (store: RuntimeStore, claim: Claim) => {
  const taken = await store.sessionFacts.takeStartOutcomes(claim);
  if (taken.kind !== 'taken') throw new Error(`expected the outcomes to be taken, got ${taken.kind}`);
  return taken.outcomes;
};

describe('§4 the session records that its start was announced', () => {
  it('is not announced for a new session', () => {
    const { store } = harness();
    expect(store.getSession(newSession(store).id)?.startAnnounced).toBe(false);
  });

  it.each(['startup', 'resume', 'clear'] as const)('is announced by an attach with %s', (source) => {
    const { store } = harness();
    const session = newSession(store);
    attach(store, session.id, { source });
    expect(store.getSession(session.id)?.startAnnounced).toBe(true);
  });

  it('is not announced by a command attach', () => {
    const { store } = harness();
    const session = newSession(store);
    attach(store, session.id, { kind: 'command', source: 'command', follows: false });
    expect(store.getSession(session.id)?.startAnnounced).toBe(false);
  });

  it('the fallback announces once', () => {
    const { store } = harness();
    const session = newSession(store);
    expect(store.sessionFacts.announceStart(session.id)).toBe(true);
    expect(store.sessionFacts.announceStart(session.id)).toBe(false);
    expect(store.getSession(session.id)?.startAnnounced).toBe(true);
  });

  it('the fallback does not announce a session an attach announced', () => {
    const { store } = harness();
    const session = newSession(store);
    attach(store, session.id);
    expect(store.sessionFacts.announceStart(session.id)).toBe(false);
  });
});

describe('§10.5 unreachable servers warned once per session', () => {
  it('owes the warning once per session and server', () => {
    const { store } = harness();
    const a = newSession(store);
    const b = newSession(store);
    expect(store.sessionFacts.warnUnreachable(a.id, 'host')).toBe(true);
    expect(store.sessionFacts.warnUnreachable(a.id, 'host')).toBe(false);
    expect(store.sessionFacts.warnUnreachable(a.id, 'other')).toBe(true);
    expect(store.sessionFacts.warnUnreachable(b.id, 'host')).toBe(true);
  });
});

describe('§4 outcomes of an attach-time SessionStart held for the first run', () => {
  it('gives the held outcomes in attach order to the first root run that takes them, once', async () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    clock.advance(1);
    const b = attach(store, session.id);
    store.sessionFacts.holdStartOutcome(session.id, b.clientId, { context: 'from b', execution: executionOf('b.sh') });
    store.sessionFacts.holdStartOutcome(session.id, a.clientId, { context: 'from a', execution: executionOf('a.sh') });
    const first = await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    expect(claim.runId).toBe(first.id);
    expect(await takenOutcomes(store, claim)).toEqual([
      { clientId: a.clientId, context: 'from a', execution: executionOf('a.sh') },
      { clientId: b.clientId, context: 'from b', execution: executionOf('b.sh') },
    ]);
    expect(await takenOutcomes(store, claim)).toEqual([]);
  });
});

describe('§4 outcomes, more cases', () => {
  it('a compact-only claim never takes them, and the next root run does', async () => {
    const { store } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    store.sessionFacts.holdStartOutcome(session.id, a.clientId, { context: 'ctx', execution: executionOf('ctx.sh') });
    const created = await store.createRunAndEnqueue(session.id, { input: '', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: { [COMPACT_PIN_KEY]: {} } });
    expect(created.kind).toBe('created');
    const compact = mustClaim(store, 'w1');
    expect(await takenOutcomes(store, compact)).toEqual([]);
    expect((await store.transition(compact, ['RUNNING'], 'COMPLETED')).kind).toBe('ok');
    await enqueue(store, session.id);
    const next = mustClaim(store, 'w2');
    expect(await takenOutcomes(store, next)).toEqual([{ clientId: a.clientId, context: 'ctx', execution: executionOf('ctx.sh') }]);
  });

  it.each([{ prepared: false }, { prepared: true }])('a halt among the outcomes fails the taking run with HOOK_STOPPED_CODE in the taking transaction, as main halts on a SessionStart hook (%o)', async ({ prepared }) => {
    const { store } = prepared ? harness({ contribution: PREPARED }) : harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    const halted = { ...executionOf('halt.sh'), halted: true as const, stopReason: 'stop here' };
    store.sessionFacts.holdStartOutcome(session.id, a.clientId, { halt: { reason: 'stop here' }, execution: halted });
    const run = await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    expect(await store.sessionFacts.takeStartOutcomes(claim)).toEqual({ kind: 'taken', outcomes: [{ clientId: a.clientId, halt: { reason: 'stop here' }, execution: halted }] });
    expect(store.getRun(run.id)).toMatchObject({ status: 'FAILED', error: { code: HOOK_STOPPED_CODE, message: 'stop here' } });
    const tail = store.readRunEvents(run.id, 0, 1000).filter((candidate) => candidate.type === 'hook.completed' || candidate.type === 'notice');
    expect(tail).toEqual([
      expect.objectContaining({ type: 'hook.completed', ...halted }),
      expect.objectContaining({ type: 'notice', level: 'warning', message: 'Stopped by a SessionStart hook: stop here', code: 'hook_stopped' }),
    ]);
  });

  it('a halt without a reason fails the run with main\'s default message', async () => {
    const { store } = harness({ contribution: PREPARED });
    const session = newSession(store);
    const a = attach(store, session.id);
    store.sessionFacts.holdStartOutcome(session.id, a.clientId, { halt: { reason: '' }, execution: { ...executionOf('halt.sh'), halted: true } });
    const run = await enqueue(store, session.id);
    expect((await store.sessionFacts.takeStartOutcomes(mustClaim(store, 'w1'))).kind).toBe('taken');
    expect(store.getRun(run.id)).toMatchObject({ status: 'FAILED', error: { code: HOOK_STOPPED_CODE, message: 'a SessionStart hook stopped the run' } });
  });

  it('takes nothing with a lost lease: everything stays held for the claim that holds the run', async () => {
    const { store } = harness({ contribution: PREPARED });
    const session = newSession(store);
    const a = attach(store, session.id);
    store.sessionFacts.holdStartOutcome(session.id, a.clientId, { halt: { reason: 'stop here' }, execution: { ...executionOf('halt.sh'), halted: true } });
    const run = await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    expect(await store.sessionFacts.takeStartOutcomes({ ...claim, leaseToken: claim.leaseToken + 1 })).toEqual({ kind: 'lease_lost' });
    expect(store.getRun(run.id)?.status).toBe('RUNNING');
    expect(store.readRunEvents(run.id, 0, 1000).filter((candidate) => candidate.type === 'hook.completed')).toEqual([]);
    expect(await takenOutcomes(store, claim)).toHaveLength(1);
  });

  it('tells that a SessionStart row of an earlier attach is not completed', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const result = store.clients.attach({ sessionId: session.id, kind: 'tui', source: 'startup', follows: true, values: {}, pid: 1, startedAt: '2026-11-28T11:34:59.845Z' }, { rows: [startRow('startup')] });
    if (result.kind !== 'attached') throw new Error('expected the attach');
    const [start] = result.rows;
    if (start === undefined) throw new Error('expected a SessionStart row');
    expect(store.sessionFacts.startPending(session.id)).toBe(true);
    store.hookHost.start(start.id, 1);
    expect(store.sessionFacts.startPending(session.id)).toBe(true);
    store.hookHost.finish(start.id, 1, { kind: 'exited', code: 0 });
    expect(store.sessionFacts.startPending(session.id)).toBe(false);
  });

  it('is not pending for a session whose only rows are of other events', () => {
    const { store } = harness();
    const session = newSession(store);
    store.hookHost.write(session.id, [row({ kind: 'event' })]);
    expect(store.sessionFacts.startPending(session.id)).toBe(false);
  });
});

describe('§4 the hook.completed records of held SessionStart items', () => {
  const hookRecords = (store: RuntimeStore, runId: string) => store.readRunEvents(runId, 0, 1000).filter((candidate) => candidate.type === 'hook.completed');

  it('writes one hook.completed per held execution into the taking run, in attach order, a hook with neither context nor halt included', async () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    clock.advance(1);
    const b = attach(store, session.id);
    store.sessionFacts.holdStartOutcome(session.id, b.clientId, { execution: executionOf('silent.sh') });
    store.sessionFacts.holdStartOutcome(session.id, a.clientId, { context: 'from a', execution: executionOf('a.sh') });
    const run = await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    expect(await takenOutcomes(store, claim)).toEqual([
      { clientId: a.clientId, context: 'from a', execution: executionOf('a.sh') },
      { clientId: b.clientId, execution: executionOf('silent.sh') },
    ]);
    expect(hookRecords(store, run.id)).toEqual([
      expect.objectContaining({ type: 'hook.completed', ...executionOf('a.sh') }),
      expect.objectContaining({ type: 'hook.completed', ...executionOf('silent.sh') }),
    ]);
    expect(hookRecords(store, run.id).map((record) => (record.type === 'hook.completed' ? (record as { mode?: string }).mode ?? 'awaited' : null))).toEqual(['awaited', 'awaited']);
    expect(await takenOutcomes(store, claim)).toEqual([]);
    expect(hookRecords(store, run.id)).toHaveLength(2);
  });

  it('a compact-only run writes no record, and the next root run writes them', async () => {
    const { store } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    store.sessionFacts.holdStartOutcome(session.id, a.clientId, { execution: executionOf('silent.sh') });
    const created = await store.createRunAndEnqueue(session.id, { input: '', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: { [COMPACT_PIN_KEY]: {} } });
    if (created.kind !== 'created') throw new Error('expected a compact run');
    const compact = mustClaim(store, 'w1');
    expect(await takenOutcomes(store, compact)).toEqual([]);
    expect(hookRecords(store, created.run.id)).toEqual([]);
    expect((await store.transition(compact, ['RUNNING'], 'COMPLETED')).kind).toBe('ok');
    const next = await enqueue(store, session.id);
    expect(await takenOutcomes(store, mustClaim(store, 'w2'))).toHaveLength(1);
    expect(hookRecords(store, next.id)).toHaveLength(1);
  });

  it('nothing is held after taking: a later root run takes and writes none', async () => {
    const { store } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    store.sessionFacts.holdStartOutcome(session.id, a.clientId, { execution: executionOf('silent.sh') });
    await enqueue(store, session.id);
    const first = mustClaim(store, 'w1');
    expect(await takenOutcomes(store, first)).toHaveLength(1);
    expect((await store.transition(first, ['RUNNING'], 'COMPLETED')).kind).toBe('ok');
    const second = await enqueue(store, session.id);
    expect(await takenOutcomes(store, mustClaim(store, 'w2'))).toEqual([]);
    expect(hookRecords(store, second.id)).toEqual([]);
  });

  it('holding and taking leave startPending unchanged', async () => {
    const { store } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    expect(store.sessionFacts.startPending(session.id)).toBe(false);
    store.sessionFacts.holdStartOutcome(session.id, a.clientId, { execution: executionOf('silent.sh') });
    expect(store.sessionFacts.startPending(session.id)).toBe(false);
    await enqueue(store, session.id);
    await takenOutcomes(store, mustClaim(store, 'w1'));
    expect(store.sessionFacts.startPending(session.id)).toBe(false);
  });
});

describe('§6.3 an approval records whether only a person may answer', () => {
  it('records humanOnly when the decision says so', async () => {
    const { store } = harness();
    const claim = await withCall(store);
    const result = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event, humanOnly: true });
    if (result.kind !== 'ok') throw new Error(`expected an approval, got ${result.kind}`);
    expect(store.approvals.get(result.approval.id)?.humanOnly).toBe(true);
  });

  it('records false otherwise', async () => {
    const { store } = harness();
    const claim = await withCall(store);
    const result = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event });
    if (result.kind !== 'ok') throw new Error(`expected an approval, got ${result.kind}`);
    expect(store.approvals.get(result.approval.id)?.humanOnly).toBe(false);
  });

  it('holds the resolver hook', async () => {
    const { store } = harness();
    const claim = await withCall(store);
    const result = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event });
    if (result.kind !== 'ok') throw new Error(`expected an approval, got ${result.kind}`);
    expect(APPROVAL_RESOLVERS).toContain('hook');
    await store.resolveApproval(result.approval.id, 'allow_once', 'hook');
    expect(store.approvals.get(result.approval.id)?.resolvedBy).toBe('hook');
  });
});
