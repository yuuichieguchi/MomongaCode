import { describe, expect, it } from 'vitest';
import type { RuntimeStore } from '@momonga/store';
import { enqueue, harness, mustClaim, newSession, openStoreAt, rawDb } from './helpers.ts';
import { row } from './client-fixtures.ts';

type StartOfGeneration = (othersLive: readonly boolean[]) => boolean;

const generationStarted = (store: RuntimeStore, othersLive: readonly boolean[]): boolean => {
  const start = (store.hookHost as unknown as Record<string, unknown>)['generationStarted'];
  if (typeof start !== 'function') throw new Error('store.hookHost has no generationStarted');
  return (start as StartOfGeneration).call(store.hookHost, othersLive);
};

const leftByAnEarlierProcess = async (store: RuntimeStore, generation: number) => {
  const session = newSession(store);
  const [waitingOne, waitingTwo, running, event] = store.hookHost.write(session.id, [
    row({ kind: 'queue', command: 'one.sh' }),
    row({ kind: 'queue', command: 'two.sh' }),
    row({ kind: 'queue', command: 'running.sh' }),
    row({ kind: 'event', command: 'event.sh' }),
  ]).written;
  if (waitingOne === undefined || waitingTwo === undefined || running === undefined || event === undefined) throw new Error('expected four rows');
  const run = await enqueue(store, session.id);
  const claim = mustClaim(store, 'w1');
  expect((await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'x', message: 'y' } })).kind).toBe('ok');
  return { session, run, waitingOne, waitingTwo, running, event, startRunning: () => store.hookHost.start(running.id, generation) };
};

const occurrenceKinds = (store: RuntimeStore, sessionId: string, runId: string): string[] => {
  const [occurrence] = store.hookHost.occurrences(sessionId);
  if (occurrence === undefined) throw new Error('expected an occurrence');
  return store.hookHost.reach(occurrence.id, [row({ kind: 'queue', event: 'StopFailure', runId }), row({ kind: 'event', event: 'StopFailure', runId })]).written.map((written) => written.kind);
};

const statuses = (store: RuntimeStore, ids: readonly string[]) => ids.map((id) => store.hookHost.get(id)?.status);

describe('§5.2 daemon stop: a start is a daemon start only once per generation, as the store records it', () => {
  it('the first start of a generation with no other generation live drops the waiting queue rows, the queue row left running and the async items of unreached occurrences, and answers true', async () => {
    const h = harness({ generation: 1 });
    const left = await leftByAnEarlierProcess(h.store, 1);
    left.startRunning();
    h.store.close();
    const store = openStoreAt(h.dbPath, h.clock, { generation: 2 });
    expect(generationStarted(store, [false])).toBe(true);
    expect(statuses(store, [left.waitingOne.id, left.waitingTwo.id, left.running.id])).toEqual(['dropped', 'dropped', 'dropped']);
    expect(store.hookHost.get(left.event.id)?.status).not.toBe('dropped');
    expect(occurrenceKinds(store, left.session.id, left.run.id)).toEqual(['event']);
  });

  it('the first start beside a live generation drops nothing, answers false, and is recorded: the same generation alone later drops nothing either', async () => {
    const h = harness({ generation: 1 });
    const left = await leftByAnEarlierProcess(h.store, 1);
    expect(generationStarted(h.store, [true])).toBe(false);
    expect(statuses(h.store, [left.waitingOne.id, left.waitingTwo.id])).toEqual(['waiting', 'waiting']);
    h.store.close();
    const again = openStoreAt(h.dbPath, h.clock, { generation: 1 });
    expect(generationStarted(again, [])).toBe(false);
    expect(statuses(again, [left.waitingOne.id, left.waitingTwo.id])).toEqual(['waiting', 'waiting']);
    expect(occurrenceKinds(again, left.session.id, left.run.id).sort()).toEqual(['event', 'queue']);
  });

  it('a later process of a generation already recorded, alone, drops nothing and answers false', async () => {
    const h = harness({ generation: 1 });
    expect(generationStarted(h.store, [])).toBe(true);
    const left = await leftByAnEarlierProcess(h.store, 1);
    h.store.close();
    const restarted = openStoreAt(h.dbPath, h.clock, { generation: 1 });
    expect(generationStarted(restarted, [])).toBe(false);
    expect(statuses(restarted, [left.waitingOne.id, left.waitingTwo.id])).toEqual(['waiting', 'waiting']);
    expect(occurrenceKinds(restarted, left.session.id, left.run.id).sort()).toEqual(['event', 'queue']);
  });

  it('a new generation alone after a recorded one is a daemon start and drops', async () => {
    const h = harness({ generation: 1 });
    expect(generationStarted(h.store, [])).toBe(true);
    const left = await leftByAnEarlierProcess(h.store, 1);
    h.store.close();
    const next = openStoreAt(h.dbPath, h.clock, { generation: 2 });
    expect(generationStarted(next, [false])).toBe(true);
    expect(statuses(next, [left.waitingOne.id, left.waitingTwo.id])).toEqual(['dropped', 'dropped']);
  });

  it('records the generation in the transaction that drops: a drop that fails records nothing, and the next start of the generation drops', async () => {
    const h = harness({ generation: 1 });
    const left = await leftByAnEarlierProcess(h.store, 1);
    const db = rawDb(h.dbPath);
    db.exec("CREATE TRIGGER refuse_drop BEFORE UPDATE OF status ON hook_rows WHEN NEW.status = 'dropped' BEGIN SELECT RAISE(ABORT, 'the drop failed'); END");
    expect(() => generationStarted(h.store, [])).toThrow(/the drop failed/);
    db.exec('DROP TRIGGER refuse_drop');
    db.close();
    expect(statuses(h.store, [left.waitingOne.id, left.waitingTwo.id])).toEqual(['waiting', 'waiting']);
    expect(generationStarted(h.store, [])).toBe(true);
    expect(statuses(h.store, [left.waitingOne.id, left.waitingTwo.id])).toEqual(['dropped', 'dropped']);
  });
});
