import { describe, expect, it } from 'vitest';
import { TEST_FENCE, geminiTextReply } from '@momonga/testkit';
import type { Capabilities, ReasoningCapability } from '@momonga/protocol';
import { GEMINI_CAPABILITIES, GEMINI_MODEL, contextFor, startGeminiUpstream } from './gemini-support.ts';

const DECLARED: ReasoningCapability = { control: 'reasoning_effort', lowest: 'minimal', efforts: ['minimal', 'high'] };

const compactWith = async (capabilities: Capabilities) => {
  const { adapter, fake } = await startGeminiUpstream({ capabilities, script: [geminiTextReply(['GOAL: fix the bug.'], { promptTokenCount: 300, candidatesTokenCount: 6 })] });
  const result = await adapter.compact?.(
    { model: GEMINI_MODEL, input: [{ type: 'message', role: 'user', content: 'fix the bug' }, { type: 'message', role: 'assistant', content: 'looking' }], momonga: { fence: TEST_FENCE, max_summary_tokens: 400 } },
    contextFor(capabilities),
  );
  return { result, body: fake.streamRequests()[0]?.body as { generationConfig: Record<string, unknown>; contents: unknown[] } };
};

describe('compaction on a gemini target (design 3.4)', () => {
  it('summarises through the streaming path with reported usage and no thinking level when none is declared', async () => {
    const { result, body } = await compactWith(GEMINI_CAPABILITIES);
    expect(result).toMatchObject({ summary: 'GOAL: fix the bug.', usageSource: 'reported', usage: { input_tokens: 300, output_tokens: 6 } });
    expect(body.generationConfig).toEqual({ maxOutputTokens: 400 });
    expect(body.contents).toHaveLength(1);
  });

  it('sends the lowest declared level when reasoning is declared', async () => {
    const { body } = await compactWith({ ...GEMINI_CAPABILITIES, reasoning: DECLARED });
    expect(body.generationConfig['thinkingConfig']).toEqual({ thinkingLevel: 'minimal', includeThoughts: true });
  });
});
