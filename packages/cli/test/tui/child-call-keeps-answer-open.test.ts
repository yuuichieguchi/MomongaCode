import { describe, expect, it } from 'vitest';
import { createTranscriptStore } from '../../src/tui/screen/store.ts';
import type { TranscriptStore } from '../../src/tui/screen/store.ts';
import { foldChildEvent, foldEvent } from '../../src/tui/transcript.ts';
import { eventOf } from './screen-fakes.ts';

const CHILD_RUN = 'child-1';
const AGENT = 'reviewer';
const CHILD_CALL_KEY = `call:${CHILD_RUN}/tc1`;

const mainDelta = (itemId: string, text: string) => eventOf({ type: 'agent.message.delta', attempt: 0, itemId, text });
const mainThought = (itemId: string, text: string) => eventOf({ type: 'agent.thought.delta', attempt: 0, itemId, text, createdAt: 100 });
const childCall = eventOf({ runId: CHILD_RUN, type: 'tool.call', callId: 'tc1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash: npm test', rawInput: {}, createdAt: 200 });
const mainCall = eventOf({ type: 'tool.call', callId: 'mc1', providerCallId: 'mp1', name: 'Read', kind: 'read', title: 'Read /a', rawInput: {}, createdAt: 200 });

const entries = (store: TranscriptStore) => Array.from({ length: store.count() }, (_, index) => store.at(index).entry).filter((entry) => entry.kind !== 'retired');

const thoughtEnd = (store: TranscriptStore): number | undefined => {
  const entry = store.byKey('thought:t')?.entry;
  if (entry?.kind !== 'thought') throw new Error(`thought:t is not a thought: ${JSON.stringify(entry)}`);
  return entry.endedAt;
};

describe("a subagent's tool.call does not end the main run's open answer or thought (S9)", () => {
  it('with nothing of the main run open, the call entry is appended as today', () => {
    const store = createTranscriptStore();
    foldEvent(store, eventOf({ type: 'user.message', text: 'go' }));
    foldChildEvent(store, childCall, AGENT);
    expect(store.open()).toBeUndefined();
    expect(store.state().openThought).toBeUndefined();
    expect(entries(store).at(-1)).toMatchObject({ kind: 'tool', callId: `${CHILD_RUN}/tc1`, title: `${AGENT}: Bash: npm test`, status: 'requested' });
    expect(store.byKey(CHILD_CALL_KEY)?.entry).toMatchObject({ kind: 'tool', callId: `${CHILD_RUN}/tc1` });
  });

  it('with the main answer open, the answer stays open, later text extends it, and the call entry stands after it', () => {
    const store = createTranscriptStore();
    foldEvent(store, mainDelta('x', 'answer row 01\n\nanswer row 02\n\n'));
    foldChildEvent(store, childCall, AGENT);
    expect(store.byKey('item:x')?.entry).toMatchObject({ kind: 'assistant', open: true });
    expect(store.open()).toBe('item:x');
    foldEvent(store, mainDelta('x', 'answer row 03\n\n'));
    expect(store.byKey('item:x')?.entry).toEqual({ kind: 'assistant', itemId: 'x', text: 'answer row 01\n\nanswer row 02\n\nanswer row 03\n\n', open: true });
    expect(store.open()).toBe('item:x');
    const shown = entries(store);
    expect(shown.map((entry) => entry.kind)).toEqual(['assistant', 'tool']);
    expect(shown[1]).toMatchObject({ kind: 'tool', callId: `${CHILD_RUN}/tc1`, title: `${AGENT}: Bash: npm test`, status: 'requested' });
    expect(store.byKey(CHILD_CALL_KEY)?.entry).toEqual(shown[1]);
  });

  it('with a main thought open, the thought stays the open thought and the next delta is in its text', () => {
    const store = createTranscriptStore();
    foldEvent(store, mainThought('t', 'first idea'));
    foldChildEvent(store, childCall, AGENT);
    expect(store.state().openThought).toBe('thought:t');
    expect(thoughtEnd(store)).toBeUndefined();
    foldEvent(store, mainThought('t', ' and a second'));
    expect(store.state().openThought).toBe('thought:t');
    expect(store.byKey('thought:t')?.entry).toMatchObject({ kind: 'thought', text: 'first idea and a second' });
    expect(thoughtEnd(store)).toBeUndefined();
  });

  it("control: the main run's own tool.call ends the open answer", () => {
    const store = createTranscriptStore();
    foldEvent(store, mainDelta('x', 'answer row 01\n\n'));
    foldEvent(store, mainCall);
    expect(store.byKey('item:x')?.entry).toMatchObject({ kind: 'assistant', open: false });
    expect(store.open()).not.toBe('item:x');
  });
});
