import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFakeClock } from '@momonga/testkit';
import type { MemoryRecord, RuntimeStore } from '@momonga/store';
import { START_MS, callEvent, enqueue, harness, mustClaim, newSession, openStoreAt, rawDb, recalled } from './helpers.ts';

const startRun = async (store: RuntimeStore, callIds: readonly string[], cwd = '/work/a') => {
  const session = newSession(store, cwd);
  const run = await enqueue(store, session.id);
  const claim = mustClaim(store, 'w1');
  expect(store.append(claim, callIds.map(callEvent)).kind).toBe('ok');
  return { session, run };
};

const save = async (store: RuntimeStore, runId: string, callId: string, text: string, scope: 'user' | 'project' = 'user', project: string | null = null, origin: 'trusted' | 'untrusted' = 'trusted'): Promise<MemoryRecord> =>
  (await store.memories.save({ origin, scope, project, text, runId, step: 2, callId })).memory;

describe('memory store', () => {
  it('records the scope, the source run, step and tool.call event, the creation time, and starts keptAt at creation', async () => {
    const { store } = harness();
    const { session, run } = await startRun(store, ['c1']);
    const { memory, created } = await store.memories.save({ origin: 'trusted', scope: 'project', project: '/work/a', text: 'tests live in test/', runId: run.id, step: 2, callId: 'c1' });
    const call = store.readRunEvents(run.id, 0, 10).find((event) => event.type === 'tool.call');
    expect(created).toBe(true);
    expect(memory).toEqual({
      id: memory.id,
      scope: 'project',
      origin: 'trusted',
      project: '/work/a',
      text: 'tests live in test/',
      source: { kind: 'tool', sessionId: session.id, runId: run.id, step: 2, callId: 'c1', seq: call?.seq },
      createdAt: START_MS,
      keptAt: START_MS,
      kind: 'fact',
      state: 'active',
      duplicateOf: null,
      supersedes: [],
      supersededBy: [],
      retiredAt: null,
      contributedAt: null,
      observedStatus: 'unbound',
      keptByClassifier: null,
      authority: 'trusted_run',
      seal: 'unsealed',
      sealKeyId: null,
      sealMac: null,
      sealPrevMac: null,
      taintReason: null,
      corroboratedByRunId: null,
      evidence: [],
    });
    expect(store.memories.get(memory.id)).toEqual(memory);
  });

  it('saves a replayed call once and returns the existing memory', async () => {
    const { store } = harness();
    const { run } = await startRun(store, ['c1']);
    const first = await store.memories.save({ origin: 'trusted', scope: 'user', project: null, text: 'prefers tabs', runId: run.id, step: 1, callId: 'c1' });
    const second = await store.memories.save({ origin: 'trusted', scope: 'user', project: null, text: 'prefers tabs', runId: run.id, step: 1, callId: 'c1' });
    expect(second).toEqual({ memory: first.memory, created: false });
    expect(store.memories.list()).toHaveLength(1);
  });

  it('refuses a memory whose tool.call event was never recorded', async () => {
    const { store } = harness();
    const { run } = await startRun(store, ['c1']);
    await expect(store.memories.save({ origin: 'trusted', scope: 'user', project: null, text: 'x', runId: run.id, step: 1, callId: 'missing' })).rejects.toThrow(/no recorded tool.call event/);
  });

  it('requires a project exactly for project memories', async () => {
    const { store } = harness();
    const { run } = await startRun(store, ['c1', 'c2']);
    await expect(store.memories.save({ origin: 'trusted', scope: 'project', project: null, text: 'x', runId: run.id, step: 1, callId: 'c1' })).rejects.toThrow(RangeError);
    await expect(store.memories.save({ origin: 'trusted', scope: 'user', project: '/work/a', text: 'x', runId: run.id, step: 1, callId: 'c2' })).rejects.toThrow(RangeError);
  });

  it('recalls user memories everywhere and project memories only for their own project, most recently kept first', async () => {
    const { store, clock } = harness();
    const { run } = await startRun(store, ['c1', 'c2', 'c3', 'c4']);
    const older = await save(store, run.id, 'c1', 'older user memory');
    clock.advance(10);
    const mine = await save(store, run.id, 'c2', 'project a memory', 'project', '/work/a');
    clock.advance(10);
    await save(store, run.id, 'c3', 'project b memory', 'project', '/work/b');
    clock.advance(10);
    const newest = await save(store, run.id, 'c4', 'newest user memory');
    const page = (visibility: Parameters<RuntimeStore['memories']['recallPage']>[0]) =>
      store.memories.recallPage(visibility, { terms: [], after: null, limit: 10 }).memories.map((memory) => memory.id);
    expect(page({ trusted: true, project: '/work/a' })).toEqual([newest.id, mine.id, older.id]);
    expect(page({ trusted: false })).toEqual([newest.id, older.id]);
  });

  it('markUsed does not exist', async () => {
    const { store } = harness();
    expect('markUsed' in store.memories).toBe(false);
  });

  it('a new note starts at its creation time', async () => {
    const { store, clock } = harness();
    clock.advance(1234);
    const note = store.memories.addByCommand({ scope: 'user', project: null, text: 'prefers tabs', evidence: [] });
    expect(note.keptAt).toBe(START_MS + 1234);
    expect(note.createdAt).toBe(START_MS + 1234);
  });

  it('keeps a user memory saved in an untrusted folder out of trusted projects and shows it only where the folder is untrusted', async () => {
    const { store } = harness();
    const { run } = await startRun(store, ['c1', 'c2', 'c3']);
    const trustedUser = await save(store, run.id, 'c1', 'trusted user note');
    const untrustedUser = await save(store, run.id, 'c2', 'injected user note', 'user', null, 'untrusted');
    const project = await save(store, run.id, 'c3', 'project note', 'project', '/work/a');
    expect(untrustedUser.origin).toBe('untrusted');
    expect(recalled(store, { trusted: true, project: '/work/a' }).map((memory) => memory.id).sort()).toEqual([project.id, trustedUser.id].sort());
    expect(store.memories.search({ trusted: true, project: '/work/a' }, ['injected'])).toEqual([]);
    expect(recalled(store, { trusted: false }).map((memory) => memory.id).sort()).toEqual([trustedUser.id, untrustedUser.id].sort());
    expect(store.memories.search({ trusted: false }, ['injected']).map((memory) => memory.id)).toEqual([untrustedUser.id]);
    expect(store.memories.list().map((memory) => memory.id)).toContain(untrustedUser.id);
  });

  it('searches the visible memories for every term, ignoring case', async () => {
    const { store } = harness();
    const { run } = await startRun(store, ['c1', 'c2', 'c3']);
    const both = await save(store, run.id, 'c1', 'Deploys run through Make and need VPN');
    await save(store, run.id, 'c2', 'deploys use a staging cluster');
    await save(store, run.id, 'c3', 'vpn only in project b', 'project', '/work/b');
    expect(store.memories.search({ trusted: true, project: '/work/a' }, ['deploys', 'VPN']).map((memory) => memory.id)).toEqual([both.id]);
    expect(store.memories.search({ trusted: false }, ['vpn'])).toHaveLength(1);
    expect(store.memories.search({ trusted: true, project: '/work/b' }, ['vpn'])).toHaveLength(2);
  });

  it('lists by scope and by project', async () => {
    const { store } = harness();
    const { run } = await startRun(store, ['c1', 'c2', 'c3']);
    const user = await save(store, run.id, 'c1', 'u');
    const a = await save(store, run.id, 'c2', 'a', 'project', '/work/a');
    const b = await save(store, run.id, 'c3', 'b', 'project', '/work/b');
    expect(store.memories.list().map((memory) => memory.id)).toEqual([user.id, a.id, b.id]);
    expect(store.memories.list({ scope: 'project' }).map((memory) => memory.id)).toEqual([a.id, b.id]);
    expect(store.memories.list({ project: '/work/b' }).map((memory) => memory.id)).toEqual([b.id]);
  });

  it('retires a memory instead of deleting it, and a second retirement changes nothing', async () => {
    const { store } = harness();
    const { run } = await startRun(store, ['c1']);
    const memory = await save(store, run.id, 'c1', 'forget me');
    expect(store.memories.retire(memory.id)?.retired).toBe(true);
    expect(store.memories.get(memory.id)?.text).toBe('forget me');
    expect(recalled(store, { trusted: false })).toEqual([]);
    expect(store.memories.retire(memory.id)?.retired).toBe(false);
    expect(store.memories.retire('absent')).toBeUndefined();
  });

  it('keeps memories across store reopenings', async () => {
    const { store, dbPath } = harness();
    const { run } = await startRun(store, ['c1']);
    const memory = await save(store, run.id, 'c1', 'durable');
    store.close();
    const reopened = openStoreAt(path.join(path.dirname(dbPath), 'runtime.db'), createFakeClock(START_MS + 1));
    expect(reopened.memories.get(memory.id)).toEqual(memory);
  });
});

describe('memories added by a person', () => {
  it('stores a memory with the origin of a person, a command source stamped with its creation time, and its evidence', async () => {
    const { store } = harness();
    const evidence = [{ kind: 'file' as const, project: '/work/a', path: 'config.ts', sha256: 'a'.repeat(64) }];
    const memory = store.memories.addByCommand({ scope: 'project', project: '/work/a', text: 'LIMIT is 10', evidence });
    expect(memory).toMatchObject({ scope: 'project', origin: 'trusted', project: '/work/a', kind: 'fact', state: 'active', source: { kind: 'command', at: START_MS }, evidence });
    expect(store.memories.get(memory.id)).toEqual(memory);
  });

  it('adds two memories with the same text, because no run or call identifies them', async () => {
    const { store } = harness();
    const first = store.memories.addByCommand({ scope: 'user', project: null, text: 'prefers tabs', evidence: [] });
    const second = store.memories.addByCommand({ scope: 'user', project: null, text: 'prefers tabs', evidence: [] });
    expect(second.id).not.toBe(first.id);
    expect(store.memories.list()).toHaveLength(2);
  });

  it('requires a project exactly for project memories', async () => {
    const { store } = harness();
    expect(() => store.memories.addByCommand({ scope: 'project', project: null, text: 'x', evidence: [] })).toThrow(RangeError);
    expect(() => store.memories.addByCommand({ scope: 'user', project: '/work/a', text: 'x', evidence: [] })).toThrow(RangeError);
  });

  it('recalls a trusted project memory in its project and finds it by text', async () => {
    const { store } = harness();
    const memory = store.memories.addByCommand({ scope: 'project', project: '/work/a', text: 'migrations live in db/migrate', evidence: [] });
    expect(recalled(store, { trusted: true, project: '/work/a' }).map((entry) => entry.id)).toEqual([memory.id]);
    expect(store.memories.search({ trusted: true, project: '/work/a' }, ['migrations']).map((entry) => entry.id)).toEqual([memory.id]);
  });

  it('keeps the memory across store reopenings', async () => {
    const { store, dbPath } = harness();
    const memory = store.memories.addByCommand({ scope: 'user', project: null, text: 'prefers tabs', evidence: [] });
    store.close();
    const reopened = openStoreAt(path.join(path.dirname(dbPath), 'runtime.db'), createFakeClock(START_MS + 1));
    expect(reopened.memories.get(memory.id)).toEqual(memory);
  });
});

describe('memory lifecycle in the store', () => {
  const setup = async () => {
    const { store, dbPath } = harness();
    const { session, run } = await startRun(store, ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']);
    const db = rawDb(dbPath);
    return { store, db, session, run };
  };

  it('decodes the lifecycle fields of a saved memory', async () => {
    const { store, run } = await setup();
    const memory = await save(store, run.id, 'c1', 'tests live in test/');
    expect(memory).toMatchObject({ kind: 'fact', state: 'active', duplicateOf: null, supersedes: [], retiredAt: null, contributedAt: null, evidence: [] });
    expect(memory.source.kind).toBe('tool');
  });

  it('decodes the evidence of a memory in order, of each kind, a check written before condition_id naming a model call', async () => {
    const { store, db, run } = await setup();
    const memory = await save(store, run.id, 'c1', 'tests live in test/');
    const add = db.prepare(
      'INSERT INTO memory_evidence (memory_id, ordinal, kind, project, path, sha256, sha, run_id, call_id, seq, command, exit_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    add.run(memory.id, 2, 'check', null, null, null, null, 'r1', 'c1', 3, 'npm test', 0);
    add.run(memory.id, 0, 'file', '/work/a', 'src/a.ts', 'abc', null, null, null, null, null, null);
    add.run(memory.id, 1, 'commit', null, null, null, 'd818eb5', null, null, null, null, null);
    expect(store.memories.get(memory.id)?.evidence).toEqual([
      { kind: 'file', project: '/work/a', path: 'src/a.ts', sha256: 'abc' },
      { kind: 'commit', sha: 'd818eb5' },
      { kind: 'check', runId: 'r1', modelCallId: 'c1', seq: 3, command: 'npm test', exitCode: 0 },
    ]);
  });

  it('decodes a reflection memory with its ordinal and no tool call', async () => {
    const { store, db, session, run } = await setup();
    const memory = await save(store, run.id, 'c1', 'learned');
    db.prepare("UPDATE memories SET source_kind = 'reflection', source_call_id = 'reflection:2', state = 'candidate' WHERE id = ?").run(memory.id);
    expect(store.memories.get(memory.id)?.source).toEqual({ kind: 'reflection', sessionId: session.id, runId: run.id, ordinal: 2 });
    expect(store.memories.get(memory.id)?.state).toBe('candidate');
  });

  it('decodes a retired, superseding and duplicate memory', async () => {
    const { store, db, run } = await setup();
    const old = await save(store, run.id, 'c1', 'old');
    const next = await save(store, run.id, 'c2', 'next');
    db.prepare("UPDATE memories SET supersedes_json = ?, contributed_at = 9 WHERE id = ?").run(JSON.stringify([old.id]), next.id);
    db.prepare("UPDATE memories SET retired_at = 7 WHERE id = ?").run(old.id);
    db.prepare("UPDATE memories SET state = 'duplicate', duplicate_of = ? WHERE id = ?").run(next.id, old.id);
    expect(store.memories.get(next.id)).toMatchObject({ supersedes: [old.id], contributedAt: 9 });
    expect(store.memories.get(old.id)).toMatchObject({ retiredAt: 7, state: 'duplicate', duplicateOf: next.id });
  });

  it('recalls and searches only active, live, unsuperseded memories', async () => {
    const { store, db, run } = await setup();
    const kept = await save(store, run.id, 'c1', 'topic kept');
    const candidate = await save(store, run.id, 'c2', 'topic candidate');
    const archived = await save(store, run.id, 'c3', 'topic archived');
    const retired = await save(store, run.id, 'c4', 'topic retired');
    const superseded = await save(store, run.id, 'c5', 'topic superseded');
    const successor = await save(store, run.id, 'c6', 'topic successor');
    db.prepare("UPDATE memories SET state = 'candidate' WHERE id = ?").run(candidate.id);
    db.prepare("UPDATE memories SET state = 'archived' WHERE id = ?").run(archived.id);
    db.prepare('UPDATE memories SET retired_at = 5 WHERE id = ?').run(retired.id);
    db.prepare('UPDATE memories SET supersedes_json = ? WHERE id = ?').run(JSON.stringify([superseded.id]), successor.id);
    const ids = (memories: MemoryRecord[]) => memories.map((memory) => memory.id).sort();
    const expected = [kept.id, successor.id].sort();
    expect(ids(recalled(store, { trusted: false }))).toEqual(expected);
    expect(ids(store.memories.search({ trusted: false }, ['topic']))).toEqual(expected);
    expect(store.memories.list()).toHaveLength(6);
  });

  it('does not let a candidate supersede a live memory', async () => {
    const { store, db, run } = await setup();
    const live = await save(store, run.id, 'c1', 'live');
    const candidate = await save(store, run.id, 'c2', 'proposal');
    db.prepare("UPDATE memories SET state = 'candidate', supersedes_json = ? WHERE id = ?").run(JSON.stringify([live.id]), candidate.id);
    expect(recalled(store, { trusted: false }).map((memory) => memory.id)).toEqual([live.id]);
  });
});
