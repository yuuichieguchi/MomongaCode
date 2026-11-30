import { describe, expect, it } from 'vitest';
import type { PublicStreamEvent } from '@momonga/protocol';
import { createMapperState, mapChildEvent, mapRunEvent } from '../src/acp/events.ts';
import type { ClientFeatures } from '../src/acp/events.ts';
import { runView } from './fake-backend.ts';
import { eventFrame } from './headless-fakes.ts';
import { callFrame, completedFrame, printWatch, printed } from './shown-fixtures.ts';

const ALL: ClientFeatures = { notices: true, compaction: true, elicitation: { form: true, url: true } };

const unclassified = { type: 'tool.unclassified', callId: 'c1', id: 9, runId: 'run-1', sessionId: 'sess-1', seq: 4, step: 1, createdAt: 1 } as unknown as PublicStreamEvent;

describe('a client of this build and tool.unclassified', () => {
  it('maps it to no ACP update, live, in history and as a child event', () => {
    expect(mapRunEvent(unclassified, 'live', createMapperState(), ALL)).toEqual([]);
    expect(mapRunEvent(unclassified, 'history', createMapperState(), ALL)).toEqual([]);
    expect(mapChildEvent(unclassified, 'explore', createMapperState(), ALL)).toEqual([]);
  });

  it('prints exactly what -p prints without it', async (context) => {
    const ended = runView({ id: 'run-1', status: 'COMPLETED' });
    const without = printed(context, [callFrame(1), completedFrame(2)], ended, false);
    const withIt = printed(context, [callFrame(1), eventFrame(2, { type: 'tool.unclassified', callId: 'c1' }), completedFrame(3)], ended, false);
    const exits = [await printWatch(without), await printWatch(withIt)];
    expect(exits[1]).toBe(exits[0]);
    expect(withIt.stdout.join('')).toBe(without.stdout.join(''));
    expect(withIt.stderr.join('')).toBe(without.stderr.join(''));
  });
});
