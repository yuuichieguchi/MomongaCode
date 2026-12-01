import { describe, expect, it } from 'vitest';
import { createTranscriptStore } from '../../src/tui/screen/store.ts';
import { foldChildEvent } from '../../src/tui/transcript.ts';
import type { FoldStep } from '../../src/tui/transcript.ts';
import { eventOf, plainOf } from './screen-fakes.ts';

const CHILD = { runId: 'child-1' } as const;

const counting = (): { around: FoldStep; calls: () => number } => {
  let calls = 0;
  return {
    around: (step) => {
      calls += 1;
      step();
    },
    calls: () => calls,
  };
};

describe('foldChildEvent runs its around step for every subagent event', () => {
  it.each([
    ['agent.message.delta', { type: 'agent.message.delta', attempt: 0, itemId: 'c1', text: 'child row 01\n\n' }],
    ['model.requested', { type: 'model.requested', attempt: 0, digest: 'd' }],
    ['run.status', { type: 'run.status', from: 'QUEUED', to: 'RUNNING' }],
  ] as const)('a dropped %s calls around once and leaves the store unchanged', (_type, fields) => {
    const store = createTranscriptStore();
    const before = plainOf(store);
    const versionBefore = store.version();
    const { around, calls } = counting();
    foldChildEvent(store, eventOf({ ...CHILD, ...fields }), 'reviewer', around);
    expect(calls()).toBe(1);
    expect(store.version()).toBe(versionBefore);
    expect(plainOf(store)).toEqual(before);
  });

  it('a kept tool.started calls around once', () => {
    const store = createTranscriptStore();
    const { around, calls } = counting();
    foldChildEvent(store, eventOf({ ...CHILD, type: 'tool.started', callId: 'c1', idemKey: 'k1' }), 'reviewer', around);
    expect(calls()).toBe(1);
  });
});
