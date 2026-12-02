import { describe, expect, it } from 'vitest';
import type { Claim, Run, RuntimeStore } from '@momonga/store';
import { LEASE_MS, START_MS, cancelToEnd, enqueue, harness, mustClaim, mustRun, newSession, rawDb } from './helpers.ts';

type Target = { kind: 'run'; claim: Claim } | { kind: 'ended-run'; runId: string } | { kind: 'session'; sessionId: string };
type ShowInput = { stateSession: string; target: Target; code: 'file_warning' | 'model_reasoning_undeclared'; candidates: readonly string[]; prune?: readonly string[] };
type ShowResult = { kind: 'ok'; shown: string[]; lastSeq?: number } | { kind: 'lease_lost' };
type Warnings = {
  stateOf(sessionId: string): string[];
  enterScreen(sessionId: string, screen: 'new' | { carry: string }): unknown;
  show(input: ShowInput): ShowResult | Promise<ShowResult>;
};

const warningsOf = (store: RuntimeStore): Warnings => store.warnings;

const insertSessionRow = (dbPath: string, sessionId: string, payload: Record<string, unknown>) =>
  rawDb(dbPath)
    .prepare(`INSERT INTO events (run_id, session_id, seq, step, lease_token, created_at, type, payload_json) VALUES (NULL, ?, NULL, NULL, NULL, ?, ?, ?)`)
    .run(sessionId, START_MS, String(payload['type']), JSON.stringify(payload));

const noticesOfRun = (store: RuntimeStore, runId: string) =>
  store.readRunEvents(runId, 0, 1000).flatMap((event) => (event.type === 'notice' ? [{ level: event.level, code: event.code, message: event.message }] : []));

const sessionLevelEvents = (store: RuntimeStore, sessionId: string) =>
  store.readSessionEvents(sessionId, 0, 1000).filter((event) => !('runId' in event) || event.runId === null);

const sessionNotices = (store: RuntimeStore, sessionId: string) =>
  sessionLevelEvents(store, sessionId).flatMap((event) => (event.type === 'notice' ? [{ level: event.level, code: event.code, message: event.message }] : []));

const stateEventsOf = (store: RuntimeStore, sessionId: string) =>
  sessionLevelEvents(store, sessionId).flatMap((event) => (event.type === 'warnings.state' ? [event.messages] : []));

const runningRoot = async (store: RuntimeStore) => {
  const session = newSession(store);
  const run = await enqueue(store, session.id);
  const claim = mustClaim(store, 'w-root');
  return { session, run, claim };
};

const childOf = async (store: RuntimeStore, parent: Run, callId: string, workerId: string) => {
  const result = await store.createChildRun({ parentRunId: parent.id, parentCallId: callId, input: 'child task', pins: { agent: { name: 'helper' } }, model: 'fm' });
  if (result.kind !== 'created' && result.kind !== 'existing') throw new Error(`expected a child run, got ${result.kind}`);
  const claim = mustClaim(store, workerId);
  if (claim.runId !== result.run.id) throw new Error(`expected ${workerId} to claim the child run`);
  return { run: result.run, session: result.session, claim };
};

describe('warnings.state session event', () => {
  it('decodes a stored warnings.state row back to its payload', () => {
    const { dbPath, store } = harness();
    const session = newSession(store);
    insertSessionRow(dbPath, session.id, { type: 'warnings.state', messages: ['a', 'b'] });
    expect(store.readSessionEvents(session.id, 0, 100)).toEqual([
      { id: expect.any(Number), sessionId: session.id, createdAt: START_MS, type: 'warnings.state', messages: ['a', 'b'] },
    ]);
  });
});

describe('store.warnings.stateOf', () => {
  it('is empty for a session with no events', () => {
    const { store } = harness();
    expect(warningsOf(store).stateOf(newSession(store).id)).toEqual([]);
  });

  it('is the last state plus later notices of the two codes, without duplicates, in order of first appearance', async () => {
    const { dbPath, store } = harness();
    const session = newSession(store);
    insertSessionRow(dbPath, session.id, { type: 'warnings.state', messages: ['old'] });
    insertSessionRow(dbPath, session.id, { type: 'warnings.state', messages: ['s1', 's2'] });
    await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    store.append(claim, [
      { type: 'notice', level: 'warning', code: 'file_warning', message: 'f1' },
      { type: 'notice', level: 'warning', code: 'other_code', message: 'x' },
      { type: 'notice', level: 'warning', message: 'no code' },
      { type: 'notice', level: 'warning', code: 'model_reasoning_undeclared', message: 'm1' },
      { type: 'notice', level: 'warning', code: 'file_warning', message: 's1' },
    ]);
    insertSessionRow(dbPath, session.id, { type: 'notice', level: 'warning', code: 'file_warning', message: 'f2' });
    insertSessionRow(dbPath, session.id, { type: 'notice', level: 'warning', code: 'file_warning', message: 'f1' });
    expect(warningsOf(store).stateOf(session.id)).toEqual(['s1', 's2', 'f1', 'm1', 'f2']);
  });

  it('drops notices that came before the last state', async () => {
    const { dbPath, store } = harness();
    const session = newSession(store);
    insertSessionRow(dbPath, session.id, { type: 'notice', level: 'warning', code: 'file_warning', message: 'before' });
    insertSessionRow(dbPath, session.id, { type: 'warnings.state', messages: [] });
    insertSessionRow(dbPath, session.id, { type: 'notice', level: 'warning', code: 'file_warning', message: 'after' });
    expect(warningsOf(store).stateOf(session.id)).toEqual(['after']);
  });
});

describe('screen boundaries', () => {
  it('carries the state of the left session into a session created with carryWarningsFrom', () => {
    const { dbPath, store } = harness();
    const left = newSession(store);
    insertSessionRow(dbPath, left.id, { type: 'warnings.state', messages: ['a'] });
    insertSessionRow(dbPath, left.id, { type: 'notice', level: 'warning', code: 'file_warning', message: 'b' });
    const created = store.createSession({ cwd: '/work/a', env: { PATH: '/usr/bin' }, permissionMode: 'manual', model: 'fm', carryWarningsFrom: left.id });
    expect(stateEventsOf(store, created.id)).toEqual([['a', 'b']]);
    expect(warningsOf(store).stateOf(created.id)).toEqual(['a', 'b']);
  });

  it('writes no state for a session created without carryWarningsFrom', () => {
    const { store } = harness();
    const created = newSession(store);
    expect(stateEventsOf(store, created.id)).toEqual([]);
    expect(warningsOf(store).stateOf(created.id)).toEqual([]);
  });

  it('enterScreen new empties the state of a reopened session', () => {
    const { dbPath, store } = harness();
    const session = newSession(store);
    insertSessionRow(dbPath, session.id, { type: 'notice', level: 'warning', code: 'file_warning', message: 'shown before' });
    warningsOf(store).enterScreen(session.id, 'new');
    expect(stateEventsOf(store, session.id)).toEqual([[]]);
    expect(warningsOf(store).stateOf(session.id)).toEqual([]);
  });

  it('enterScreen carry replaces the state with the state of the left session', () => {
    const { dbPath, store } = harness();
    const left = newSession(store);
    const reopened = newSession(store);
    insertSessionRow(dbPath, left.id, { type: 'notice', level: 'warning', code: 'model_reasoning_undeclared', message: 'm' });
    insertSessionRow(dbPath, reopened.id, { type: 'notice', level: 'warning', code: 'file_warning', message: 'stale' });
    warningsOf(store).enterScreen(reopened.id, { carry: left.id });
    expect(stateEventsOf(store, reopened.id)).toEqual([['m']]);
    expect(warningsOf(store).stateOf(reopened.id)).toEqual(['m']);
  });
});

describe('store.warnings.show', () => {
  it('shows every candidate once, then none on an identical call', async () => {
    const { store } = harness();
    const { session, run, claim } = await runningRoot(store);
    const input: ShowInput = { stateSession: session.id, target: { kind: 'run', claim }, code: 'file_warning', candidates: ['a', 'b', 'a'] };
    const first = await warningsOf(store).show(input);
    expect(first).toEqual({ kind: 'ok', shown: ['a', 'b'], lastSeq: mustRun(store, run.id).lastSeq });
    expect(await warningsOf(store).show(input)).toMatchObject({ kind: 'ok', shown: [] });
    expect(noticesOfRun(store, run.id)).toEqual([
      { level: 'warning', code: 'file_warning', message: 'a' },
      { level: 'warning', code: 'file_warning', message: 'b' },
    ]);
    expect(warningsOf(store).stateOf(session.id)).toEqual(['a', 'b']);
  });

  it('shows a candidate again after it was pruned away and came back', async () => {
    const { store } = harness();
    const { session, claim } = await runningRoot(store);
    const target: Target = { kind: 'run', claim };
    await warningsOf(store).show({ stateSession: session.id, target, code: 'file_warning', candidates: ['a', 'b'], prune: ['a', 'b'] });
    expect(await warningsOf(store).show({ stateSession: session.id, target, code: 'file_warning', candidates: ['b'], prune: ['b'] })).toMatchObject({ shown: [] });
    expect(stateEventsOf(store, session.id)).toEqual([['b']]);
    expect(warningsOf(store).stateOf(session.id)).toEqual(['b']);
    expect(await warningsOf(store).show({ stateSession: session.id, target, code: 'file_warning', candidates: ['a', 'b'], prune: ['a', 'b'] })).toMatchObject({ shown: ['a'] });
  });

  it('writes no state when the prune changes nothing', async () => {
    const { store } = harness();
    const { session, claim } = await runningRoot(store);
    await warningsOf(store).show({ stateSession: session.id, target: { kind: 'run', claim }, code: 'file_warning', candidates: ['a'], prune: ['a', 'z'] });
    await warningsOf(store).show({ stateSession: session.id, target: { kind: 'run', claim }, code: 'file_warning', candidates: ['a'], prune: ['a'] });
    expect(stateEventsOf(store, session.id)).toEqual([]);
  });

  it('appends model notices to an ended run', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    await cancelToEnd(store, run.id);
    const result = await warningsOf(store).show({ stateSession: session.id, target: { kind: 'ended-run', runId: run.id }, code: 'model_reasoning_undeclared', candidates: ['m'] });
    expect(result).toMatchObject({ kind: 'ok', shown: ['m'] });
    expect(noticesOfRun(store, run.id)).toContainEqual({ level: 'warning', code: 'model_reasoning_undeclared', message: 'm' });
    expect(warningsOf(store).stateOf(session.id)).toEqual(['m']);
  });

  it('appends session-level notices to a session target', async () => {
    const { store } = harness();
    const session = newSession(store);
    const result = await warningsOf(store).show({ stateSession: session.id, target: { kind: 'session', sessionId: session.id }, code: 'model_reasoning_undeclared', candidates: ['m'] });
    expect(result).toEqual({ kind: 'ok', shown: ['m'] });
    expect(sessionNotices(store, session.id)).toEqual([{ level: 'warning', code: 'model_reasoning_undeclared', message: 'm' }]);
    expect(warningsOf(store).stateOf(session.id)).toEqual(['m']);
  });

  it('shows a child run notice in the child run and marks the root state, so a sibling shows nothing', async () => {
    const { store } = harness();
    const { session: root, run: parent } = await runningRoot(store);
    const first = await childOf(store, mustRun(store, parent.id), 'call-1', 'w-child-1');
    const second = await childOf(store, mustRun(store, parent.id), 'call-2', 'w-child-2');
    const input = (claim: Claim): ShowInput => ({ stateSession: root.id, target: { kind: 'run', claim }, code: 'model_reasoning_undeclared', candidates: ['m'] });
    expect(await warningsOf(store).show(input(first.claim))).toMatchObject({ kind: 'ok', shown: ['m'] });
    expect(noticesOfRun(store, first.run.id)).toEqual([{ level: 'warning', code: 'model_reasoning_undeclared', message: 'm' }]);
    expect(noticesOfRun(store, parent.id)).toEqual([]);
    expect(stateEventsOf(store, root.id)).toEqual([['m']]);
    expect(warningsOf(store).stateOf(root.id)).toEqual(['m']);
    expect(await warningsOf(store).show(input(second.claim))).toMatchObject({ kind: 'ok', shown: [] });
    expect(noticesOfRun(store, second.run.id)).toEqual([]);
  });

  it('shows a candidate once in total for two child sessions of one root called together', async () => {
    const { store } = harness();
    const { session: root, run: parent } = await runningRoot(store);
    const first = await childOf(store, mustRun(store, parent.id), 'call-1', 'w-child-1');
    const second = await childOf(store, mustRun(store, parent.id), 'call-2', 'w-child-2');
    const results = await Promise.all(
      [first, second].map((child) => warningsOf(store).show({ stateSession: root.id, target: { kind: 'run', claim: child.claim }, code: 'model_reasoning_undeclared', candidates: ['m'] })),
    );
    expect(results.flatMap((result) => (result.kind === 'ok' ? result.shown : []))).toEqual(['m']);
    expect([...noticesOfRun(store, first.run.id), ...noticesOfRun(store, second.run.id)]).toEqual([{ level: 'warning', code: 'model_reasoning_undeclared', message: 'm' }]);
  });

  it('keeps an addition made after the root state was replaced by enterScreen', async () => {
    const { dbPath, store } = harness();
    const { session: root, run: parent } = await runningRoot(store);
    const left = newSession(store);
    insertSessionRow(dbPath, left.id, { type: 'warnings.state', messages: ['carried'] });
    const child = await childOf(store, mustRun(store, parent.id), 'call-1', 'w-child-1');
    await warningsOf(store).show({ stateSession: root.id, target: { kind: 'run', claim: child.claim }, code: 'file_warning', candidates: ['before'] });
    warningsOf(store).enterScreen(root.id, { carry: left.id });
    await warningsOf(store).show({ stateSession: root.id, target: { kind: 'run', claim: child.claim }, code: 'model_reasoning_undeclared', candidates: ['m', 'carried'] });
    expect(warningsOf(store).stateOf(root.id)).toEqual(['carried', 'm']);
    expect(await warningsOf(store).show({ stateSession: root.id, target: { kind: 'run', claim: child.claim }, code: 'model_reasoning_undeclared', candidates: ['m'] })).toMatchObject({ shown: [] });
  });

  it('writes nothing when the run target lost its lease', async () => {
    const { clock, store } = harness();
    const { session, run, claim } = await runningRoot(store);
    clock.advance(LEASE_MS);
    mustClaim(store, 'w2');
    const lastSeq = mustRun(store, run.id).lastSeq;
    const result = await warningsOf(store).show({ stateSession: session.id, target: { kind: 'run', claim }, code: 'file_warning', candidates: ['a'], prune: [] });
    expect(result).toEqual({ kind: 'lease_lost' });
    expect(mustRun(store, run.id).lastSeq).toBe(lastSeq);
    expect(noticesOfRun(store, run.id)).toEqual([]);
    expect(stateEventsOf(store, session.id)).toEqual([]);
    expect(warningsOf(store).stateOf(session.id)).toEqual([]);
  });
});
