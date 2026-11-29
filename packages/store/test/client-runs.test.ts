import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { RuntimeStore } from '@momonga/store';
import { createFakeClock } from '@momonga/testkit';
import { START_MS, TIMEOUT_MS, harness, mustClaim, newSession, openStoreAt } from './helpers.ts';
import { UUIDV7, attach, row, timeOf } from './client-fixtures.ts';

const TERMS = { timeoutMs: TIMEOUT_MS, limits: { maxSteps: 10 }, pins: { model: 'fm' } };

const runFor = async (store: RuntimeStore, sessionId: string, clientId?: string) => {
  const result = await store.createRunAndEnqueue(sessionId, { input: 'hello', ...TERMS, ...(clientId === undefined ? {} : { clientId }) });
  if (result.kind !== 'created') throw new Error(`expected a run, got ${result.kind}`);
  return result.run;
};

describe('§3.1 a run and an inbox row record the creating client', () => {
  it('a root run created by a request naming a record records its clientId', async () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    const run = await runFor(store, session.id, record.clientId);
    expect(store.getRun(run.id)?.clientId).toBe(record.clientId);
  });

  it('an inbox row added by a request naming a record records its clientId, and the run it starts takes it', async () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const typed = attach(store, session.id);
    clock.advance(1);
    const other = attach(store, session.id);
    const busy = await runFor(store, session.id, other.clientId);
    const added = await store.inbox.add(session.id, { delivery: 'queue', text: 'next', run: TERMS, clientId: typed.clientId });
    if (added.kind !== 'added') throw new Error(`expected the row to be added, got ${added.kind}`);
    expect(added.row.clientId).toBe(typed.clientId);
    const claim = mustClaim(store, 'w1');
    expect((await store.transition(claim, ['RUNNING'], 'COMPLETED')).kind).toBe('ok');
    const started = store.inbox.successorOf(busy.id);
    expect(started?.clientId).toBe(typed.clientId);
  });

  it('a child run uses the clientId of its root run', async () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    const parent = await runFor(store, session.id, record.clientId);
    mustClaim(store, 'w1');
    const child = await store.createChildRun({ parentRunId: parent.id, parentCallId: 'call_1', input: 'sub', pins: { agent: { name: 'helper' } }, model: 'fm' });
    if (child.kind !== 'created') throw new Error(`expected a child run, got ${child.kind}`);
    expect(child.run.clientId).toBe(record.clientId);
  });
});

describe('§3.3 requests naming a closed or never-issued record', () => {
  it('a run request naming a closed record creates no run', async () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    store.clients.detach(record.clientId, 'other');
    expect(await store.createRunAndEnqueue(session.id, { input: 'x', ...TERMS, clientId: record.clientId })).toEqual({ kind: 'client_closed' });
    expect(store.listRuns(session.id)).toEqual([]);
  });

  it('a run request naming a clientId never issued creates no run', async () => {
    const { store } = harness();
    const session = newSession(store);
    expect(await store.createRunAndEnqueue(session.id, { input: 'x', ...TERMS, clientId: '0190f000-0000-7000-8000-000000000000' })).toEqual({ kind: 'client_unknown' });
    expect(store.listRuns(session.id)).toEqual([]);
  });

  it('an inbox request naming a closed record adds no row', async () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    await runFor(store, session.id, record.clientId);
    store.clients.detach(record.clientId, 'other');
    expect(await store.inbox.add(session.id, { delivery: 'queue', text: 'x', run: TERMS, clientId: record.clientId })).toEqual({ kind: 'client_closed' });
    expect(store.inbox.list(session.id)).toEqual([]);
  });

  it('an inbox request naming a clientId never issued adds no row', async () => {
    const { store } = harness();
    const session = newSession(store);
    await runFor(store, session.id);
    expect(await store.inbox.add(session.id, { delivery: 'queue', text: 'x', run: TERMS, clientId: '0190f000-0000-7000-8000-000000000000' })).toEqual({ kind: 'client_unknown' });
    expect(store.inbox.list(session.id)).toEqual([]);
  });

  it('a request naming an awaiting record is served', async () => {
    const { store } = harness();
    const session = newSession(store);
    const record = attach(store, session.id);
    store.clients.streamEnded(record.clientId, 'holder');
    const run = await runFor(store, session.id, record.clientId);
    expect(run.clientId).toBe(record.clientId);
  });
});

describe('§3.1 the record a clientless root run takes', () => {
  it('takes the following, not closed record that acted most recently', async () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    clock.advance(1);
    const b = attach(store, session.id);
    clock.advance(1);
    expect((await runFor(store, session.id)).clientId).toBe(b.clientId);
    expect(a.clientId).not.toBe(b.clientId);
  });

  it('counts creating a run as an act', async () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    clock.advance(1);
    attach(store, session.id);
    clock.advance(1);
    const own = await runFor(store, session.id, a.clientId);
    const claim = mustClaim(store, 'w1');
    expect(claim.runId).toBe(own.id);
    expect((await store.transition(claim, ['RUNNING'], 'COMPLETED')).kind).toBe('ok');
    clock.advance(1);
    expect((await runFor(store, session.id)).clientId).toBe(a.clientId);
  });

  it('counts adding an inbox row as an act', async () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    clock.advance(1);
    const b = attach(store, session.id);
    clock.advance(1);
    await runFor(store, session.id, b.clientId);
    clock.advance(1);
    const added = await store.inbox.add(session.id, { delivery: 'queue', text: 'typed', run: TERMS, clientId: a.clientId });
    expect(added.kind).toBe('added');
    clock.advance(1);
    expect((await runFor(store, session.id)).clientId).toBe(a.clientId);
  });

  it('does not count a wake as an act (plan C2 b and c)', async () => {
    const { store, clock } = harness({ generation: 1 });
    const session = newSession(store);
    const a = attach(store, session.id);
    clock.advance(1);
    const b = attach(store, session.id);
    clock.advance(1);
    const [wakeRow] = store.hookHost.write(session.id, [row({ kind: 'wake', event: 'Stop', command: 'wake.sh', clientId: a.clientId })]).written;
    if (wakeRow === undefined) throw new Error('expected a wake row');
    store.hookHost.start(wakeRow.id, 1);
    const woke = await store.hookHost.wake(wakeRow.id, 1, { text: 'Hook "wake.sh" woke the session:\nnew message', run: TERMS });
    expect(woke.kind).toBe('accepted');
    const [woken] = store.listRuns(session.id);
    expect(woken?.clientId).toBe(a.clientId);
    clock.advance(1);
    expect((await runFor(store, session.id)).clientId).toBe(b.clientId);
  });

  it('does not count a reconnect as an act', async () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    clock.advance(1);
    const b = attach(store, session.id);
    clock.advance(1);
    store.clients.streamEnded(a.clientId, 'holder');
    store.clients.attach({ sessionId: session.id, kind: 'tui', source: 'reconnect', clientId: a.clientId, follows: true, values: {}, pid: 1, startedAt: '2026-11-28T11:34:59.845Z' });
    clock.advance(1);
    expect((await runFor(store, session.id)).clientId).toBe(b.clientId);
  });

  it('passes over a closed record and one that does not follow', async () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    clock.advance(1);
    const b = attach(store, session.id);
    clock.advance(1);
    attach(store, session.id, { kind: 'print', follows: false });
    store.clients.detach(b.clientId, 'other');
    clock.advance(1);
    expect((await runFor(store, session.id)).clientId).toBe(a.clientId);
  });

  it('takes none when no record follows and is not closed', async () => {
    const { store } = harness();
    const session = newSession(store);
    attach(store, session.id, { kind: 'print', follows: false });
    expect((await runFor(store, session.id)).clientId).toBeNull();
  });

  it('makes the choice once: the run keeps it after that record closes', async () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    clock.advance(1);
    const run = await runFor(store, session.id);
    store.clients.detach(a.clientId, 'other');
    attach(store, session.id);
    expect(store.getRun(run.id)?.clientId).toBe(a.clientId);
  });

  it('a clientless inbox row records none, and its run takes the record when it starts', async () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const a = attach(store, session.id);
    clock.advance(1);
    const busy = await runFor(store, session.id, a.clientId);
    const added = await store.inbox.add(session.id, { delivery: 'queue', text: 'peer', run: TERMS });
    if (added.kind !== 'added') throw new Error(`expected the row to be added, got ${added.kind}`);
    expect(added.row.clientId).toBeNull();
    clock.advance(1);
    const b = attach(store, session.id);
    clock.advance(1);
    const claim = mustClaim(store, 'w1');
    expect((await store.transition(claim, ['RUNNING'], 'COMPLETED')).kind).toBe('ok');
    expect(store.inbox.successorOf(busy.id)?.clientId).toBe(b.clientId);
  });
});

describe('§6.5 client_id and run_id are issued in strictly increasing order', () => {
  it('gives two client ids of one millisecond the time parts T and T+1', () => {
    const { store } = harness();
    const session = newSession(store);
    const first = attach(store, session.id);
    const second = attach(store, session.id);
    expect(first.clientId).toMatch(UUIDV7);
    expect(timeOf(first.clientId)).toBe(START_MS);
    expect(timeOf(second.clientId)).toBe(START_MS + 1);
  });

  it('gives two root run ids of one millisecond the time parts T and T+1', async () => {
    const { store } = harness();
    const session = newSession(store);
    const first = await runFor(store, session.id);
    const second = await runFor(store, session.id);
    expect(first.id).toMatch(UUIDV7);
    expect(timeOf(first.id)).toBe(START_MS);
    expect(timeOf(second.id)).toBe(START_MS + 1);
  });

  it('keeps each series increasing across a restart with the clock set back', async () => {
    const { store, dbPath } = harness();
    const session = newSession(store);
    const client = attach(store, session.id);
    const run = await runFor(store, session.id);
    store.close();
    const reopened = openStoreAt(dbPath, createFakeClock(START_MS - 60_000));
    const nextClient = attach(reopened, session.id);
    const nextRun = await runFor(reopened, session.id);
    expect(timeOf(nextClient.clientId)).toBe(START_MS + 1);
    expect(timeOf(nextRun.id)).toBe(START_MS + 1);
    expect(nextClient.clientId > client.clientId).toBe(true);
    expect(nextRun.id > run.id).toBe(true);
  });

  it('keeps the two series apart', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await runFor(store, session.id);
    const client = attach(store, session.id);
    expect(timeOf(run.id)).toBe(START_MS);
    expect(timeOf(client.clientId)).toBe(START_MS);
  });
});

const lastIdsOf = (dbPath: string): unknown[] => {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare('SELECT series, last_id FROM id_series ORDER BY series').all().map((entry) => ({ ...entry }));
  } finally {
    db.close();
  }
};

describe('§6.5 a client id issued at a clock reading that is not a number', () => {
  it('throws a RangeError, leaves the last id of the series unchanged, and the next good reading issues a larger valid id', () => {
    const { dbPath, clock, store } = harness();
    store.close();
    let nanOnce = false;
    const flaky = { ...clock, now: () => (nanOnce ? ((nanOnce = false), Number.NaN) : clock.now()) };
    const reopened = openStoreAt(dbPath, flaky as never);
    try {
      const session = newSession(reopened);
      const first = attach(reopened, session.id);
      const before = lastIdsOf(dbPath);
      nanOnce = true;
      expect(() => reopened.clients.attach({ sessionId: session.id, kind: 'tui', source: 'startup', follows: true, values: {}, pid: 1, startedAt: '2026-11-28T11:34:59.845Z' }, {})).toThrow(RangeError);
      expect(lastIdsOf(dbPath)).toEqual(before);
      const next = attach(reopened, session.id);
      expect(next.clientId).toMatch(UUIDV7);
      expect(next.clientId > first.clientId).toBe(true);
    } finally {
      reopened.close();
    }
  });
});

describe('§3.1 a clientless run on a tie between records that never acted', () => {
  it('takes the earliest-issued record', async () => {
    const { dbPath, store } = harness();
    const session = newSession(store);
    const early = attach(store, session.id, { kind: 'command', source: 'command', follows: true });
    const late = attach(store, session.id, { kind: 'command', source: 'command', follows: true });
    expect(early.clientId < late.clientId).toBe(true);
    store.close();
    const reopened = openStoreAt(dbPath, createFakeClock(START_MS + 1000));
    try {
      const run = await runFor(reopened, session.id);
      expect(reopened.getRun(run.id)?.clientId).toBe(early.clientId);
    } finally {
      reopened.close();
    }
  });

  it('still takes a record that acted later over one that never acted', async () => {
    const { store } = harness();
    const session = newSession(store);
    const early = attach(store, session.id, { kind: 'command', source: 'command', follows: true });
    const late = attach(store, session.id, { kind: 'command', source: 'command', follows: true });
    await runFor(store, session.id, late.clientId);
    const run = await runFor(store, session.id);
    expect(store.getRun(run.id)?.clientId).toBe(late.clientId);
    expect(early.clientId < late.clientId).toBe(true);
  });
});
