import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFakeClock } from '@momonga/testkit';
import { parkWaitingHuman } from './approval-fixture.ts';
import { START_MS, enqueue, harness, makeStoreDir, mustClaim, mustRun, openStoreAt, rawDb, registerCleanup } from './helpers.ts';

describe('listSessionSummaries', () => {
  it('excludes child sessions, filters by cwd, skips slash-command prompts unless all are commands, and reports active run state', async () => {
    const h = harness();

    // Session 1 (folder A): run 1 starts with /compact, run 2 is real prompt, plus a child run
    const s1 = h.store.createSession({ cwd: '/work/a', env: {}, permissionMode: 'manual', model: 'fm' });
    h.clock.advance(100);
    const s1r1 = await enqueue(h.store, s1.id, '/compact');
    const c1 = mustClaim(h.store, 'w1');
    await h.store.transition(c1, ['RUNNING'], 'COMPLETED');
    const s1r2 = await enqueue(h.store, s1.id, 'fix the bug');
    const c2 = mustClaim(h.store, 'w1');
    await h.store.createChildRun({ parentRunId: s1r2.id, parentCallId: 'sub-1', input: 'child work', pins: { agent: { name: 'helper' } }, model: 'fm' });
    await h.store.transition(c2, ['RUNNING'], 'COMPLETED');

    // Session 2 (folder A): all runs start with /, active WAITING_HUMAN run
    const s2 = h.store.createSession({ cwd: '/work/a', env: {}, permissionMode: 'manual', model: 'fm' });
    h.clock.advance(100);
    await enqueue(h.store, s2.id, '/compact');
    const c3 = mustClaim(h.store, 'w2');
    await h.store.transition(c3, ['RUNNING'], 'COMPLETED');
    const s2r2 = await enqueue(h.store, s2.id, '/review');
    const c4 = mustClaim(h.store, 'w2');
    await parkWaitingHuman(h.store, c4);

    // Session 3 (folder A): no runs
    const s3 = h.store.createSession({ cwd: '/work/a', env: {}, permissionMode: 'manual', model: 'fm' });
    h.clock.advance(100);

    // Session 4 (folder B): active RUNNING run
    const s4 = h.store.createSession({ cwd: '/work/b', env: {}, permissionMode: 'manual', model: 'fm' });
    const s4r1 = await enqueue(h.store, s4.id, 'other project');

    const summariesA = h.store.listSessionSummaries({ cwd: '/work/a' });
    expect(summariesA).toEqual([
      { id: s3.id, createdAt: s3.createdAt, runs: 0, firstPrompt: '' },
      {
        id: s2.id,
        createdAt: s2.createdAt,
        runs: 2,
        firstPrompt: '/compact',
        activeRunId: s2r2.id,
        activity: 'waiting',
        activeRunLastSeq: mustRun(h.store, s2r2.id).lastSeq,
      },
      { id: s1.id, createdAt: s1.createdAt, runs: 2, firstPrompt: 'fix the bug' },
    ]);
    // Child session created for s1r2 must not appear in summaries for either cwd or all
    expect(summariesA.some((entry) => entry.firstPrompt === 'child work')).toBe(false);

    const summariesAll = h.store.listSessionSummaries();
    expect(summariesAll.map((entry) => entry.id)).toEqual([s4.id, s3.id, s2.id, s1.id]);
    expect(summariesAll[0]).toEqual({
      id: s4.id,
      createdAt: s4.createdAt,
      runs: 1,
      firstPrompt: 'other project',
      activeRunId: s4r1.id,
      activity: 'running',
      activeRunLastSeq: mustRun(h.store, s4r1.id).lastSeq,
    });
    expect(s1r1.id).not.toBe(s1r2.id);
  });

  it('handles single-run slash prompts and multi-run sessions whose first event is not user.message', async () => {
    const h = harness();

    const slashOnly = h.store.createSession({ cwd: '/work/c', env: {}, permissionMode: 'manual', model: 'fm' });
    const slashRun = await enqueue(h.store, slashOnly.id, '/review');
    h.clock.advance(100);

    const nonUserFirst = h.store.createSession({ cwd: '/work/c', env: {}, permissionMode: 'manual', model: 'fm' });
    const r1 = await enqueue(h.store, nonUserFirst.id, 'first run');
    const c1 = mustClaim(h.store, 'w1');
    await h.store.transition(c1, ['RUNNING'], 'COMPLETED');
    const r2 = await enqueue(h.store, nonUserFirst.id, 'second run');
    const c2 = mustClaim(h.store, 'w1');
    await h.store.transition(c2, ['RUNNING'], 'COMPLETED');
    const c3 = mustClaim(h.store, 'w1');
    await h.store.transition(c3, ['RUNNING'], 'COMPLETED');

    const db = rawDb(h.dbPath);
    db.exec('DROP TRIGGER events_reject_update');
    db.prepare("UPDATE events SET type = 'session.notice' WHERE run_id = ? AND seq = 1").run(r1.id);

    const summaries = h.store.listSessionSummaries({ cwd: '/work/c' });
    expect(summaries).toEqual([
      { id: nonUserFirst.id, createdAt: nonUserFirst.createdAt, runs: 2, firstPrompt: '' },
      { id: slashOnly.id, createdAt: slashOnly.createdAt, runs: 1, firstPrompt: '/review' },
    ]);
    expect(slashRun.id).not.toBe(r2.id);
  });

  it('queries session summaries with and without cwd without scanning runs or events', async () => {
    const captured: string[] = [];
    const originalPrepare = DatabaseSync.prototype.prepare;
    DatabaseSync.prototype.prepare = function (this: DatabaseSync, text: string, ...rest: unknown[]) {
      captured.push(text);
      return (originalPrepare as (...args: unknown[]) => ReturnType<DatabaseSync['prepare']>).call(this, text, ...rest);
    } as DatabaseSync['prepare'];
    registerCleanup(() => {
      DatabaseSync.prototype.prepare = originalPrepare;
    });

    const dbPath = path.join(makeStoreDir(), 'runtime.db');
    const store = openStoreAt(dbPath, createFakeClock(START_MS));
    const s1 = store.createSession({ cwd: '/work/a', env: {}, permissionMode: 'manual', model: 'fm' });
    await enqueue(store, s1.id, 'task one');
    DatabaseSync.prototype.prepare = originalPrepare;

    const summaryQueries = captured.filter((text) => text.includes('WITH root_sessions AS'));
    expect(summaryQueries).toHaveLength(2);

    const db = rawDb(dbPath);
    for (const text of summaryQueries) {
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${text}`)
        .all()
        .map((row) => String(row['detail']));
      expect(plan.some((detail) => /\bSCAN (runs|events)\b/.test(detail))).toBe(false);
    }
  });
});
