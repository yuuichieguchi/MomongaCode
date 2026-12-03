import { describe, expect, it } from 'vitest';
import { tokensForText } from '@momonga/protocol';
import type { InputItem } from '@momonga/protocol';
import { handOverEstimateOf, handOverFitOf, handOverItemsOf, handOverTextOf } from '../../src/acp-agent/hand-over.ts';
import { createdRun, makeEnv } from '../worker/harness.ts';

const response = (text: string) => ({
  status: 'completed' as const,
  output: [{ type: 'message' as const, role: 'assistant' as const, status: 'completed' as const, content: [{ type: 'output_text' as const, text, annotations: [] }] }],
  usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
});

describe('handOver helpers', () => {
  it('handOverFitOf distinguishes fits, unreported window, and over-window estimates', () => {
    expect(handOverFitOf(100, undefined)).toEqual({ kind: 'unreported' });
    expect(handOverFitOf(100, 100)).toEqual({ kind: 'fits' });
    expect(handOverFitOf(101, 100)).toEqual({ kind: 'over', estimate: 101, window: 100 });
  });

  it('handOverItemsOf keeps only entries from cut through before taskSeq, replaces omitted tool handles, and preserves summary when cut is zero', () => {
    const first: InputItem = { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'old question' }] };
    const callItem: InputItem = { type: 'function_call', call_id: 'c1', name: 'Read', arguments: '{}' };
    const toolOut: InputItem = { type: 'function_call_output', call_id: 'c1', output: '' };
    const current: InputItem = { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'now' }] };
    const state = {
      taskSeq: 5,
      summary: { item: { type: 'message' as const, role: 'assistant' as const, status: 'completed' as const, content: [{ type: 'output_text' as const, text: 'summary body', annotations: [] }] }, summary: 'summary body', replacedThroughSeq: 0 },
      history: [
        { seq: 1, item: first },
        { seq: 2, item: callItem },
        { seq: 3, item: toolOut, handle: 'blob://1', omittedTokens: 420 },
        { seq: 5, item: current },
      ],
    };
    const all = handOverItemsOf(state, 0, 'FENCE');
    expect(all).toHaveLength(4);
    expect(all[3]).toEqual({ type: 'function_call_output', call_id: 'c1', output: '[tool output omitted: 420 tokens; stored as blob://1]' });
    expect(handOverItemsOf(state, 3, 'FENCE')).toEqual([{ type: 'function_call_output', call_id: 'c1', output: '[tool output omitted: 420 tokens; stored as blob://1]' }]);
    expect(handOverTextOf(all, 'FENCE')).toContain('summary body');
  });

  it('handOverEstimateOf resets on fresh runs, preserves post-cut entries on partial compaction, counts agent/own outputs and deltas, and ignores retracted cancelled runs', async () => {
    const env = await makeEnv();
    const r1 = await env.enqueue('first turn', { history: 'fresh' });
    const c1 = await env.seed(
      r1.id,
      [
        { type: 'run.started', attempt: 1, now: env.clock.now(), pins: { model: 'fm' }, mode: 'manual' },
        { type: 'model.responded', step: 1, attempt: 1, response: response('answer one'), target: 'fm' },
        { type: 'agent.tool.completed', callId: 'a1', status: 'completed', output: 'agent-out' },
      ],
      'hold',
    );
    await env.store.transition(c1, ['RUNNING'], 'COMPLETED');

    const r2 = await env.enqueue('second turn');
    const c2 = await env.seed(
      r2.id,
      [
        { type: 'run.started', attempt: 1, now: env.clock.now(), pins: { model: 'fm' }, mode: 'manual' },
        {
          type: 'context.compacted',
          item: { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'compact summary', annotations: [] }] },
          summary: 'compact summary',
          replacedThroughSeq: 3,
          source: 'deterministic',
          guidelineVersion: 1,
        },
        { type: 'tool.call', callId: 't-kept', providerCallId: 't-kept', name: 'Read', kind: 'read', title: 'Read', rawInput: {} },
        { type: 'tool.completed', callId: 't-kept', status: 'completed', output: 'kept tail output' },
      ],
      'hold',
    );
    await env.store.transition(c2, ['RUNNING'], 'COMPLETED');

    const rCancelled = await createdRun(await env.store.createRunAndEnqueue(env.session.id, { input: 'cancelled queued prompt '.repeat(50), timeoutMs: 60_000, limits: {}, pins: {}, history: 'inherit' }));
    await env.cancelToEnd(rCancelled.id);

    expect(handOverEstimateOf(env.store, env.session.id)).toBe(tokensForText('compact summary') + tokensForText('kept tail output'));

    // Partial compaction keeping same-run items after replacedThroughSeq preserves post-cut prompt/tool tokens.
    const rPartial = await env.enqueue('partial base', { history: 'fresh' });
    const cPartial = await env.seed(
      rPartial.id,
      [
        { type: 'run.started', attempt: 1, now: env.clock.now(), pins: { model: 'fm' }, mode: 'manual' },
        { type: 'model.responded', step: 1, attempt: 1, response: response('drop me'), target: 'fm' },
      ],
      'hold',
    );
    await env.store.transition(cPartial, ['RUNNING'], 'COMPLETED');
    const rPartialNext = await env.enqueue('kept prompt');
    const cPartialNext = await env.seed(
      rPartialNext.id,
      [
        { type: 'run.started', attempt: 1, now: env.clock.now(), pins: { model: 'fm' }, mode: 'manual' },
        {
          type: 'context.compacted',
          item: { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'kept summary', annotations: [] }] },
          summary: 'kept summary',
          replacedThroughSeq: 2,
          source: 'deterministic',
          guidelineVersion: 1,
        },
      ],
      'hold',
    );
    await env.store.transition(cPartialNext, ['RUNNING'], 'COMPLETED');
    expect(handOverEstimateOf(env.store, env.session.id)).toBe(tokensForText('kept summary') + tokensForText('kept prompt'));

    const rFresh = await env.enqueue('fresh start', { history: 'fresh' });
    const cFresh = await env.seed(
      rFresh.id,
      [
        { type: 'run.started', attempt: 1, now: env.clock.now(), pins: { model: 'fm' }, mode: 'manual' },
        { type: 'agent.message.delta', step: 1, attempt: 1, itemId: 'i1', text: 'partial reply' },
      ],
      'hold',
    );
    await env.store.transition(cFresh, ['RUNNING'], 'FAILED');
    expect(handOverEstimateOf(env.store, env.session.id)).toBe(tokensForText('fresh start') + tokensForText('partial reply'));
  });
});
