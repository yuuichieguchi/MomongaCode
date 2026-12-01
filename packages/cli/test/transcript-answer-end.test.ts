import { describe, expect, it } from 'vitest';
import { createTranscriptStore } from '../src/tui/screen/store.ts';
import type { TranscriptStore } from '../src/tui/screen/store.ts';
import { appendEntry, foldEvent, foldSessionRecord, runLeft } from '../src/tui/transcript.ts';
import { eventOf } from './tui/screen-fakes.ts';

const delta = (itemId: string, text: string) => eventOf({ type: 'agent.message.delta', attempt: 0, itemId, text });

const answerOf = (store: TranscriptStore) => store.byKey('item:a')?.entry;

const streaming = (): TranscriptStore => {
  const store = createTranscriptStore();
  foldEvent(store, delta('a', 'part one\n'));
  return store;
};

type Added = readonly [string, (store: TranscriptStore) => void];

const ADDED_MEANWHILE: readonly Added[] = [
  ['a notice record', (store) => foldSessionRecord(store, { type: 'notice', level: 'warning', message: 'careful' })],
  ['a hook record', (store) => foldSessionRecord(store, { type: 'hook.completed', hookEvent: 'PreToolUse', command: 'check.sh', outcome: 'blocked', exitCode: 2, message: 'frozen', durationMs: 1 } as Parameters<typeof foldSessionRecord>[1])],
  ['an info line', (store) => appendEntry(store, { kind: 'info', text: 'a slash command said this' })],
  ['a note of the product', (store) => appendEntry(store, { kind: 'notice', level: 'info', text: 'a note' })],
  ['a message the person sends', (store) => foldEvent(store, eventOf({ type: 'user.message', text: 'also the docs', source: 'steer' }))],
  ['tool.loaded', (store) => foldEvent(store, eventOf({ type: 'tool.loaded', names: ['mcp__host__send'] }))],
];

const ENDING: readonly Added[] = [
  ['a new thought', (store) => foldEvent(store, eventOf({ type: 'agent.thought.delta', attempt: 0, itemId: 't2', text: 'next thought' }))],
  ['a new answer item', (store) => foldEvent(store, delta('b', 'another answer'))],
  ['a tool call', (store) => foldEvent(store, eventOf({ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Read', kind: 'read', title: 'Read /a', rawInput: {} }))],
  ['the end of the run', (store) => foldEvent(store, eventOf({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }))],
];

describe('what ends an open answer (S9)', () => {
  it.each(ADDED_MEANWHILE)('does not end it when %s is added: the entry is placed after it and later text extends it, still open', (_, add) => {
    const store = streaming();
    const key = store.open();
    expect(key).toBe('item:a');
    const count = store.count();
    add(store);
    expect(store.count()).toBeGreaterThan(count);
    expect(answerOf(store)).toMatchObject({ kind: 'assistant', open: true });
    expect(store.open()).toBe(key);
    foldEvent(store, delta('a', 'part two'));
    expect(answerOf(store)).toEqual({ kind: 'assistant', itemId: 'a', text: 'part one\npart two', open: true });
    expect(store.open()).toBe(key);
    expect(store.at(0).entry).toEqual(answerOf(store));
  });

  it.each(ENDING)('ends it when %s starts, as today', (_, add) => {
    const store = streaming();
    add(store);
    expect(answerOf(store)).toMatchObject({ kind: 'assistant', open: false });
    expect(store.open()).not.toBe('item:a');
  });

  it('ends it when it is withdrawn (model.stream.restarted), as today', () => {
    const store = streaming();
    foldEvent(store, eventOf({ type: 'model.stream.restarted', step: 1, attempt: 0, itemIds: ['a'] }));
    expect(answerOf(store)).toBeUndefined();
    expect(store.open()).toBeUndefined();
  });

  it('ends it when the run is left because following it failed: the error the app appends comes after it, then runLeft closes it', () => {
    const store = streaming();
    appendEntry(store, { kind: 'error', text: 'the connection to the daemon was lost' });
    runLeft(store);
    expect(answerOf(store)).toEqual({ kind: 'assistant', itemId: 'a', text: 'part one\n', open: false });
    expect(store.open()).toBeUndefined();
    expect(store.count()).toBe(2);
    expect(store.at(0).entry).toEqual(answerOf(store));
    expect(store.at(1).entry).toMatchObject({ kind: 'error', text: 'the connection to the daemon was lost' });
  });
});
