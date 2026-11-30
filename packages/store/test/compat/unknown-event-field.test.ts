import { describe, expect, it } from 'vitest';
import { enqueue, harness, mustClaim, newSession, rawDb } from '../helpers.ts';
import { appendForeignRunEvent, recordNewerMigration } from './fixtures.ts';

const LATER_FIELD = 'aFactOfALaterBuild';

const runWithLaterField = async (newer: boolean) => {
  const env = harness();
  const session = newSession(env.store);
  const run = await enqueue(env.store, session.id, 'task');
  mustClaim(env.store, 'w1');
  const db = rawDb(env.dbPath);
  if (newer) recordNewerMigration(db);
  const seq = appendForeignRunEvent(db, run.id, 'tool.call', {
    callId: 'm1',
    providerCallId: 'm1',
    name: 'mcp__srv__look',
    kind: 'other',
    sideEffect: 'write',
    title: 'srv: look',
    rawInput: {},
    [LATER_FIELD]: true,
  });
  return { ...env, run, seq };
};

describe('a known event carrying a field this build does not know', () => {
  it.each([true, false])('is read with the field kept on the fold reads and the stream reads (database newer: %s)', async (newer) => {
    const { store, run, seq } = await runWithLaterField(newer);
    const folded = store.readRunEvents(run.id, 0, 100).find((event) => event.seq === seq) as unknown as Record<string, unknown> | undefined;
    expect(folded).toMatchObject({ type: 'tool.call', callId: 'm1', [LATER_FIELD]: true });
    const streamed = store.readRunEventStream(run.id, 0, 100).find((event) => 'seq' in event && event.seq === seq) as unknown as Record<string, unknown> | undefined;
    expect(streamed).toMatchObject({ type: 'tool.call', callId: 'm1', [LATER_FIELD]: true });
  });
});

const LATER_KIND = 'a.kind.of.a.later.build';

const runWithLaterKind = async (newer: boolean) => {
  const env = harness();
  const session = newSession(env.store);
  const run = await enqueue(env.store, session.id, 'task');
  mustClaim(env.store, 'w1');
  const db = rawDb(env.dbPath);
  if (newer) recordNewerMigration(db);
  const callSeq = appendForeignRunEvent(db, run.id, 'tool.call', { callId: 'm1', providerCallId: 'm1', name: 'mcp__srv__look', kind: 'other', sideEffect: 'write', title: 'srv: look', rawInput: {} });
  const seq = appendForeignRunEvent(db, run.id, LATER_KIND, { callId: 'm1' });
  return { ...env, run, callSeq, seq };
};

describe('an event kind this build does not know, as tool.unclassified is to a build before it', () => {
  it('with a newer database: is opaque on the stream reads, left out of the fold reads, and the call before it is read', async () => {
    const { store, run, callSeq, seq } = await runWithLaterKind(true);
    const streamed = store.readRunEventStream(run.id, 0, 100);
    expect(streamed.find((event) => 'seq' in event && event.seq === seq)).toMatchObject({ opaque: true, type: LATER_KIND, seq });
    const folded = store.readRunEvents(run.id, 0, 100);
    expect(folded.map((event) => event.seq)).toContain(callSeq);
    expect(folded.map((event) => event.seq)).not.toContain(seq);
  });

  it('without a newer database: the reads throw corrupt, as codec.ts does today', async () => {
    const { store, run } = await runWithLaterKind(false);
    expect(() => store.readRunEvents(run.id, 0, 100)).toThrow(/unknown event type "a\.kind\.of\.a\.later\.build"/);
    expect(() => store.readRunEventStream(run.id, 0, 100)).toThrow(/unknown event type "a\.kind\.of\.a\.later\.build"/);
  });
});
