import { TEST_FENCE } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import type { AdapterInputItem, AdapterRequest, ContentPart } from '@momonga/protocol';
import { messagesOf } from '../src/adapters/anthropic/request.ts';
import { nativeHistoryOf, plainHistoryOf } from '../src/adapters/chat-completions/plain-history.ts';
import { contentsOf } from '../src/adapters/gemini/request.ts';
import { ollamaHistoryOf } from '../src/adapters/ollama/history.ts';
import { buildResponsesBody } from '../src/adapters/open-responses/request.ts';
import { estimateInputTokens } from '../src/core/estimate.ts';
import { EVERY_REASONING_IS_OWN } from './own-reasoning.ts';

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const DATA_URL = `data:image/png;base64,${PNG_BASE64}`;

const sampleHistory: AdapterInputItem[] = [
  { type: 'message', role: 'user', content: 'Look at diagram.png' },
  { type: 'function_call', call_id: 'call_1', name: 'Read', arguments: '{"file_path":"diagram.png"}' },
  {
    type: 'function_call_output',
    call_id: 'call_1',
    output: [
      { type: 'input_text', text: 'Image read: diagram.png (image/png, 67 bytes)' },
      { type: 'input_image', image_url: DATA_URL },
    ],
  },
  { type: 'function_call', call_id: 'call_2', name: 'Read', arguments: '{"file_path":"notes.txt"}' },
  { type: 'function_call_output', call_id: 'call_2', output: '     1\thello' },
];

const parallelHistory: AdapterInputItem[] = [
  { type: 'message', role: 'user', content: 'Compare both' },
  { type: 'reasoning', id: 'rs_1', summary: [], signature: 'sig_1' },
  { type: 'function_call', call_id: 'c1', name: 'Read', arguments: '{"file_path":"a.png"}' },
  { type: 'function_call', call_id: 'c2', name: 'Read', arguments: '{"file_path":"b.png"}' },
  {
    type: 'function_call_output',
    call_id: 'c1',
    output: [
      { type: 'input_text', text: 'Image A' },
      { type: 'input_image', image_url: DATA_URL },
    ],
  },
  {
    type: 'function_call_output',
    call_id: 'c2',
    output: [
      { type: 'input_text', text: 'Image B' },
      { type: 'input_image', image_url: DATA_URL },
    ],
  },
];

describe('tool output images across all 5 gateway adapters', () => {
  it('relays input_image in Open Responses function_call_output', () => {
    const request: AdapterRequest = {
      model: 'gpt-5',
      input: sampleHistory,
      stream: true,
      store: false,
      momonga: { fence: TEST_FENCE },
    } as unknown as AdapterRequest;
    const body = buildResponsesBody(request, EVERY_REASONING_IS_OWN);
    const outputItem = body.input.find((item) => 'type' in item && item.type === 'function_call_output') as
      | { output: ContentPart[] }
      | undefined;
    expect(Array.isArray(outputItem?.output)).toBe(true);
    expect(outputItem?.output.some((part) => part.type === 'input_image' && part.image_url === DATA_URL)).toBe(true);
  });

  it('relays image blocks inside Anthropic tool_result', () => {
    const messages = messagesOf(sampleHistory, EVERY_REASONING_IS_OWN, TEST_FENCE);
    const toolResultMsg = messages.find(
      (msg) => msg.role === 'user' && Array.isArray(msg.content) && msg.content.some((b) => b.type === 'tool_result'),
    );
    const toolResult = toolResultMsg?.content.find((b) => b.type === 'tool_result') as { content?: Array<{ type: string }> } | undefined;
    expect(Array.isArray(toolResult?.content)).toBe(true);
    expect(toolResult?.content?.some((b) => b.type === 'image')).toBe(true);
  });

  it('emits image_url messages after tool calls in Chat Completions nativeHistoryOf and inside user messages in plainHistoryOf', () => {
    const native = nativeHistoryOf(parallelHistory, EVERY_REASONING_IS_OWN, TEST_FENCE);
    expect(native.map((m) => m['role'])).toEqual(['user', 'assistant', 'tool', 'tool', 'user']);
    const imgUser = native[4]!;
    expect(Array.isArray(imgUser['content'])).toBe(true);
    const imgParts = (imgUser['content'] as Array<{ type: string; image_url?: { url: string } }>).filter((p) => p.type === 'image_url');
    expect(imgParts).toHaveLength(2);
    expect(imgParts[0]?.image_url?.url).toBe(DATA_URL);

    const plain = plainHistoryOf(sampleHistory, { envelopeReplies: false, origin: EVERY_REASONING_IS_OWN, boundary: TEST_FENCE });
    const imageHolder = plain.find((m) => Array.isArray(m['content']) && (m['content'] as Array<{ type: string }>).some((p) => p.type === 'image_url'));
    expect(imageHolder).toBeDefined();
  });

  it('emits trailing user message with base64 images after tool replies in Ollama history', () => {
    const messages = ollamaHistoryOf(parallelHistory, EVERY_REASONING_IS_OWN, TEST_FENCE);
    expect(messages.map((m) => m['role'])).toEqual(['user', 'assistant', 'tool', 'tool', 'user']);
    expect(messages[4]!['images']).toEqual([PNG_BASE64, PNG_BASE64]);
  });

  it('keeps functionResponse parts before inlineData parts in Gemini contentsOf', () => {
    const contents = contentsOf(parallelHistory, EVERY_REASONING_IS_OWN, TEST_FENCE);
    const toolTurn = contents.find((c) => c.role === 'user' && c.parts.some((p) => 'functionResponse' in p));
    expect(toolTurn).toBeDefined();
    expect(toolTurn!.parts.map((p) => ('functionResponse' in p ? 'functionResponse' : 'inlineData' in p ? 'inlineData' : 'other'))).toEqual([
      'functionResponse',
      'functionResponse',
      'inlineData',
      'inlineData',
    ]);
  });

  it('accounts for tool-output image tokens in estimateInputTokens', () => {
    const textOnlyTokens = estimateInputTokens(
      { input: [{ type: 'message', role: 'user', content: 'Look at diagram.png' }] },
      { pixelsPerToken: 750, minTokens: 85, maxTokens: 1600 },
    );
    const withImageTokens = estimateInputTokens(
      { input: sampleHistory },
      { pixelsPerToken: 750, minTokens: 85, maxTokens: 1600 },
    );
    expect(withImageTokens).toBeGreaterThanOrEqual(textOnlyTokens + 85);
  });
});
