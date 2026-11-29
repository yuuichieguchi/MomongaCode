import { describe, expect, it } from 'vitest';
import { harness, rawDb } from '../../../store/test/helpers.ts';
import { UUIDV7, attachInput, startRow } from '../../../store/test/client-fixtures.ts';
import { enqueue, hostHarness, mustClaim, newSession } from './hook-host-fixtures.ts';
import type { RuntimeStore } from '@momonga/store';

const stdinsOf = (h: ReturnType<typeof hostHarness>, command: string): Record<string, unknown>[] =>
  h.runner.started.filter((entry) => entry.request.command === command).map((entry) => JSON.parse(entry.request.stdin) as Record<string, unknown>);

const attachWithStartRows = (store: RuntimeStore, sessionId: string) => {
  const result = store.clients.attach(attachInput(sessionId), { rows: [startRow('startup'), { ...startRow('startup'), command: 'start-two.sh' }] });
  if (result.kind !== 'attached') throw new Error(`expected the client to attach, got ${result.kind}`);
  return result.rows;
};

describe('§6.5 the host puts the event id of a row into its stdin', () => {
  it('gives every command of one SessionStart the id its rows were written with', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const rows = attachWithStartRows(h.store, session.id);
    await h.tick();
    const [id] = rows.map((written) => written.eventId);
    expect(id).toMatch(UUIDV7);
    expect([...stdinsOf(h, 'start.sh'), ...stdinsOf(h, 'start-two.sh')].map((stdin) => stdin['event_id'])).toEqual([id, id]);
  });

  it('gives a row run again by another generation after a release the id it was written with', async () => {
    const base = harness({ generation: 1 });
    const session = newSession(base.store);
    const [written] = attachWithStartRows(base.store, session.id);
    if (written === undefined) throw new Error('expected a row');
    expect(written.eventId).toMatch(UUIDV7);
    base.store.hookHost.start(written.id, 1);
    base.store.hookHost.release(written.id, 1);
    const [rewritten] = attachWithStartRows(base.store, session.id);
    if (rewritten === undefined) throw new Error('expected a row');
    expect(rewritten.eventId).not.toBe(written.eventId);
    const h = hostHarness({ store: base.store, clock: base.clock, generation: 2 });
    await h.tick();
    const ofRow = h.runner.started.filter((entry) => entry.request.command === 'start.sh').map((entry) => (JSON.parse(entry.request.stdin) as Record<string, unknown>)['event_id']);
    expect(ofRow).toEqual([written.eventId, rewritten.eventId]);
  });

  it('gives the rows of a run-end occurrence the id of the occurrence', async () => {
    const h = hostHarness({ hooks: { SubagentStart: [{ hooks: [{ type: 'command', command: 'sub.sh', async: true }, { type: 'command', command: 'sub-two.sh' }] }] } as never });
    const session = newSession(h.store);
    const parent = await enqueue(h.store, session.id);
    mustClaim(h.store, 'w1');
    const child = await h.store.createChildRun({ parentRunId: parent.id, parentCallId: 'call_1', input: 'sub', pins: { agent: { name: 'helper' } }, model: 'fm' });
    if (child.kind !== 'created') throw new Error(`expected a child run, got ${child.kind}`);
    mustClaim(h.store, 'w2');
    const occurrence = h.store.hookHost.occurrences(session.id).find((candidate) => candidate.event === 'SubagentStart');
    if (occurrence === undefined) throw new Error('expected a SubagentStart occurrence');
    expect(occurrence.eventId).toMatch(UUIDV7);
    attachWithStartRows(h.store, session.id);
    await h.tick();
    expect([...stdinsOf(h, 'sub.sh'), ...stdinsOf(h, 'sub-two.sh')].map((stdin) => stdin['event_id'])).toEqual([occurrence.eventId, occurrence.eventId]);
  });

  it('runs a row whose stored event id is NULL with no event_id in its stdin', async () => {
    const h = hostHarness();
    if (h.dbPath === undefined) throw new Error('expected the harness database');
    const session = newSession(h.store);
    attachWithStartRows(h.store, session.id);
    rawDb(h.dbPath).prepare('UPDATE hook_rows SET event_id = NULL WHERE session_id = :sessionId').run({ sessionId: session.id });
    expect(h.store.hookHost.rowsOf(session.id).map((written) => written.eventId)).toEqual([null, null]);
    await h.tick();
    const stdins = [...stdinsOf(h, 'start.sh'), ...stdinsOf(h, 'start-two.sh')];
    expect(stdins).toHaveLength(2);
    expect(stdins.map((stdin) => Object.hasOwn(stdin, 'event_id'))).toEqual([false, false]);
  });

  it('runs the rows of an occurrence whose stored event id is NULL with no event_id in their stdin', async () => {
    const h = hostHarness({ hooks: { SubagentStart: [{ hooks: [{ type: 'command', command: 'sub.sh', async: true }, { type: 'command', command: 'sub-two.sh' }] }] } as never });
    if (h.dbPath === undefined) throw new Error('expected the harness database');
    const session = newSession(h.store);
    const parent = await enqueue(h.store, session.id);
    mustClaim(h.store, 'w1');
    const child = await h.store.createChildRun({ parentRunId: parent.id, parentCallId: 'call_1', input: 'sub', pins: { agent: { name: 'helper' } }, model: 'fm' });
    if (child.kind !== 'created') throw new Error(`expected a child run, got ${child.kind}`);
    mustClaim(h.store, 'w2');
    rawDb(h.dbPath).prepare("UPDATE hook_occurrences SET event_id = NULL WHERE session_id = :sessionId AND event = 'SubagentStart'").run({ sessionId: session.id });
    const occurrence = h.store.hookHost.occurrences(session.id).find((candidate) => candidate.event === 'SubagentStart');
    if (occurrence === undefined) throw new Error('expected a SubagentStart occurrence');
    expect(occurrence.eventId).toBeNull();
    attachWithStartRows(h.store, session.id);
    await h.tick();
    const stdins = [...stdinsOf(h, 'sub.sh'), ...stdinsOf(h, 'sub-two.sh')];
    expect(stdins).toHaveLength(2);
    expect(stdins.map((stdin) => Object.hasOwn(stdin, 'event_id'))).toEqual([false, false]);
  });
});
