import { describe, expect, it } from 'vitest';
import { createInspectorAccumulator } from '../src/index.ts';
import type { PublicRunEvent } from '../src/index.ts';

const accumulatorAfter = (payloads: readonly Record<string, unknown>[]) => {
  const accumulator = createInspectorAccumulator({ now: () => 1000, redact: (text) => text });
  accumulator.resetForSession({ id: 'sess-1', cwd: '/repo', model: 'openai/mock-model' });
  payloads.forEach((payload, index) => accumulator.ingestEvent({ id: index + 1, runId: 'run-1', sessionId: 'sess-1', seq: index + 1, step: 1, createdAt: 1000 + index * 100, ...payload } as unknown as PublicRunEvent));
  return accumulator;
};

const CALL = { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Write', kind: 'edit', sideEffect: 'write', title: 'Write a.txt', rawInput: { path: 'a.txt' } };
const STARTED = { type: 'tool.started', callId: 'c1', idemKey: 'k1', basis: 'rule' };
const UPDATED = { type: 'tool.updated', callId: 'c1', content: [{ type: 'text', text: 'half' }] };

describe("the inspector reads MomongaCode's own tool rows as it did before agent rows were read", () => {
  it('records the call, its start with its basis, ignores an update, and records its end with its facts', () => {
    const afterCall = accumulatorAfter([CALL]).snapshot().execution.toolCalls;
    expect(afterCall).toEqual([
      expect.objectContaining({ callId: 'c1', runId: 'run-1', step: 1, name: 'Write', title: 'Write a.txt', kind: 'edit', sideEffect: 'write', status: 'requested', startedAt: 1000, endedAt: null, durationMs: null, outputSummary: '', outputBytes: null, truncated: false, permission: {} }),
    ]);
    const afterStart = accumulatorAfter([CALL, STARTED]);
    expect(afterStart.snapshot().execution.toolCalls[0]).toEqual(expect.objectContaining({ status: 'running', startedAt: 1100, permission: { basis: 'rule' } }));
    const version = afterStart.version();
    const afterUpdate = accumulatorAfter([CALL, STARTED, UPDATED]);
    expect(afterUpdate.snapshot().execution.toolCalls).toEqual(afterStart.snapshot().execution.toolCalls);
    expect(afterUpdate.version()).toBe(version);
    const denied = accumulatorAfter([CALL, STARTED, UPDATED, { type: 'tool.completed', callId: 'c1', status: 'failed', output: 'refused', truncated: true, handle: 'h1', denial: { source: 'mandate', reason: 'outside' } }]);
    expect(denied.snapshot().execution.toolCalls[0]).toEqual(
      expect.objectContaining({ status: 'denied', endedAt: 1300, durationMs: 200, outputSummary: 'refused', outputBytes: 7, truncated: true, handle: 'h1', error: 'refused', permission: { basis: 'rule', denialSource: 'mandate', denialReason: 'outside' } }),
    );
  });

  it('shows an agent call with a terminal and an image as the call without them, and a diff with no oldText as a diff with oldText null', () => {
    const text = { type: 'content', content: { type: 'text', text: 'done' } };
    const callsWith = (content: readonly unknown[]) =>
      accumulatorAfter([
        { type: 'agent.tool.call', callId: 'a1', kind: 'edit', title: 'Write a.txt', content },
        { type: 'agent.tool.started', callId: 'a1', content },
        { type: 'agent.tool.updated', callId: 'a1', content },
        { type: 'agent.tool.completed', callId: 'a1', status: 'completed', output: 'done', content },
      ]).snapshot().execution.toolCalls;
    expect(callsWith([{ type: 'terminal', terminalId: 't1' }, text, { type: 'content', content: { type: 'image', data: 'aGk=', mimeType: 'image/png' } }, { type: 'diff', path: '/w/new.ts', newText: 'x' }])).toEqual(callsWith([text, { type: 'diff', path: '/w/new.ts', oldText: null, newText: 'x' }]));
  });
});
