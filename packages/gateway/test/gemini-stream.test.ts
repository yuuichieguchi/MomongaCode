import { describe, expect, it } from 'vitest';
import { geminiCallPart, geminiChunk, geminiStream, geminiTextReply } from '@momonga/testkit';
import { GEMINI_KEY, GEMINI_MODEL, eventsOf, requestOf, startGeminiUpstream, terminalEventOf } from './gemini-support.ts';

const outputOf = async (frames: Parameters<typeof geminiStream>[0]) => {
  const { adapter, fake } = await startGeminiUpstream({ script: [geminiStream(frames)] });
  const events = await eventsOf(adapter, requestOf());
  return { events, terminal: terminalEventOf(events), fake };
};

const STOP = { finishReason: 'STOP' } as const;

describe('the Gemini stream: what reaches the upstream', () => {
  it('posts to the model streaming path with the key in x-goog-api-key', async () => {
    const { fake } = await outputOf([geminiChunk([{ text: 'ok' }], STOP)]);
    const [request] = fake.requests;
    expect(request?.method).toBe('POST');
    expect(request?.path).toBe(`/v1beta/models/${GEMINI_MODEL}:streamGenerateContent?alt=sse`);
    expect(request?.headers['x-goog-api-key']).toBe(GEMINI_KEY);
    expect(request?.headers['authorization']).toBeUndefined();
  });
});

describe('the Gemini stream: parts', () => {
  it('appends text to the message across chunks', async () => {
    const { adapter } = await startGeminiUpstream({ script: [geminiTextReply(['Hel', 'lo'])] });
    const terminal = terminalEventOf(await eventsOf(adapter, requestOf()));
    expect(terminal.type).toBe('response.completed');
    expect(terminal.response.output).toMatchObject([{ type: 'message', content: [{ type: 'output_text', text: 'Hello' }] }]);
  });

  it('puts thought text into one reasoning item and the answer into the message', async () => {
    const { terminal } = await outputOf([geminiChunk([{ text: 'pondering ', thought: true }]), geminiChunk([{ text: 'more', thought: true }]), geminiChunk([{ text: 'answer' }], STOP)]);
    expect(terminal.response.output).toMatchObject([
      { type: 'reasoning', content: [{ type: 'reasoning_text', text: 'pondering more' }] },
      { type: 'message', content: [{ type: 'output_text', text: 'answer' }] },
    ]);
  });

  it('opens and closes one call per functionCall part, keeping its id', async () => {
    const { terminal } = await outputOf([geminiChunk([geminiCallPart({ id: 'call-up-1', name: 'read_file', args: { path: 'a.ts' } }), geminiCallPart({ id: 'call-up-2', name: 'list_dir', args: {} })], STOP)]);
    expect(terminal.response.output).toMatchObject([
      { type: 'reasoning', summary: [] },
      { type: 'function_call', call_id: 'call-up-1', name: 'read_file', arguments: '{"path":"a.ts"}', status: 'completed' },
      { type: 'function_call', call_id: 'call-up-2', name: 'list_dir', arguments: '{}', status: 'completed' },
    ]);
  });

  it('generates a call id when the call carries none', async () => {
    const { terminal } = await outputOf([geminiChunk([geminiCallPart({ name: 'read_file', args: { path: 'b.ts' } })], STOP)]);
    const [reasoning, item] = terminal.response.output;
    expect(reasoning).toEqual({ type: 'reasoning', id: reasoning.id, summary: [] });
    expect(item).toMatchObject({ type: 'function_call', name: 'read_file', arguments: '{"path":"b.ts"}' });
    expect(typeof item.call_id).toBe('string');
    expect(item.call_id.length).toBeGreaterThan(0);
  });
});

describe('the Gemini stream: thought signatures', () => {
  it('keeps the first signature on a call in a reasoning item opened before the call, though no thought text came', async () => {
    const { terminal } = await outputOf([
      geminiChunk([geminiCallPart({ id: 'c1', name: 'read_file', args: {}, thoughtSignature: 'sig-call-1' }), geminiCallPart({ id: 'c2', name: 'list_dir', args: {}, thoughtSignature: 'sig-call-2' })], STOP),
    ]);
    expect(terminal.response.output.map((item: any) => item.type)).toEqual(['reasoning', 'function_call', 'function_call']);
    expect(terminal.response.output[0]).toMatchObject({ type: 'reasoning', summary: [], signature: 'sig-call-1' });
    expect(terminal.response.output[0].content).toBeUndefined();
  });

  it('keeps the call signature over a later text signature', async () => {
    const { terminal } = await outputOf([geminiChunk([geminiCallPart({ id: 'c1', name: 'read_file', args: {}, thoughtSignature: 'sig-call' })]), geminiChunk([{ text: 'and', thoughtSignature: 'sig-text' }], STOP)]);
    expect(terminal.response.output.find((item: any) => item.type === 'reasoning').signature).toBe('sig-call');
  });

  it('keeps the last signature seen on text when no call is signed', async () => {
    const { terminal } = await outputOf([geminiChunk([{ text: 'thinking', thought: true, thoughtSignature: 'sig-a' }]), geminiChunk([{ text: 'answer', thoughtSignature: 'sig-b' }], STOP)]);
    expect(terminal.response.output).toMatchObject([
      { type: 'reasoning', content: [{ type: 'reasoning_text', text: 'thinking' }], signature: 'sig-b' },
      { type: 'message', content: [{ type: 'output_text', text: 'answer' }] },
    ]);
  });

  it('makes no reasoning item when nothing is signed and no thought came', async () => {
    const { terminal } = await outputOf([geminiChunk([{ text: 'plain' }], STOP)]);
    expect(terminal.response.output.map((item: any) => item.type)).toEqual(['message']);
  });
});

describe('the Gemini stream: how it ends', () => {
  it('reports usage: input, cached, output with thoughts, and reasoning', async () => {
    const { terminal } = await outputOf([geminiChunk([{ text: 'ok' }], { finishReason: 'STOP', usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 40, candidatesTokenCount: 7, thoughtsTokenCount: 30 } })]);
    expect(terminal.response.usage).toEqual({ input_tokens: 100, output_tokens: 37, total_tokens: 137, input_tokens_details: { cached_tokens: 40 }, output_tokens_details: { reasoning_tokens: 30 } });
  });

  it('takes the last usage of the stream', async () => {
    const { terminal } = await outputOf([
      geminiChunk([{ text: 'a' }], { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 } }),
      geminiChunk([{ text: 'b' }], { finishReason: 'STOP', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } }),
    ]);
    expect(terminal.response.usage).toMatchObject({ input_tokens: 10, output_tokens: 2 });
  });

  it('ends MAX_TOKENS as incomplete for the output bound', async () => {
    const { terminal } = await outputOf([geminiChunk([{ text: 'cut' }], { finishReason: 'MAX_TOKENS' })]);
    expect(terminal).toMatchObject({ type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } });
  });

  it.for(['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'])('ends %s as filtered content', async (reason) => {
    const { terminal } = await outputOf([geminiChunk([], { finishReason: reason })]);
    expect(terminal).toMatchObject({ type: 'response.incomplete', response: { incomplete_details: { reason: 'content_filter' } } });
  });

  it('ends a blocked prompt as filtered content', async () => {
    const { terminal } = await outputOf([{ data: { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: 5 } } }]);
    expect(terminal).toMatchObject({ type: 'response.incomplete', response: { incomplete_details: { reason: 'content_filter' } } });
  });

  it.for(['MALFORMED_FUNCTION_CALL', 'UNEXPECTED_TOOL_CALL', 'TOO_MANY_TOOL_CALLS', 'MISSING_THOUGHT_SIGNATURE', 'MALFORMED_RESPONSE'])('fails on %s, naming it', async (reason) => {
    const { terminal } = await outputOf([geminiChunk([], { finishReason: reason })]);
    expect(terminal).toMatchObject({ type: 'response.failed', response: { error: { type: 'model_error', message: `Gemini stopped with ${reason}` } } });
  });

  it('completes on any other finish reason', async () => {
    const { terminal } = await outputOf([geminiChunk([{ text: 'odd' }], { finishReason: 'OTHER' })]);
    expect(terminal.type).toBe('response.completed');
  });

  it('fails a started stream that ends without a finish reason', async () => {
    const { terminal } = await outputOf([geminiChunk([{ text: 'partial' }])]);
    expect(terminal).toMatchObject({ type: 'response.failed', response: { error: { code: 'upstream_protocol_error' } } });
  });
});
