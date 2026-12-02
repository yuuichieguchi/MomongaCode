import { describe, expect, it } from 'vitest';
import { geminiCallReply, geminiTextReply } from '@momonga/testkit';
import { postJson, readSse, userInput } from './gateway-helpers.ts';
import { startGeminiGateway } from './gemini-support.ts';
import { readFileTool } from './upstream-gateway-support.ts';

const MODEL = 'gemini-work/gemini-fake-pro';

const turn = async (gateway: Awaited<ReturnType<typeof startGeminiGateway>>, input: unknown[]): Promise<any> => {
  const frames = await readSse(await postJson(gateway.client, '/v1/responses', { model: MODEL, stream: true, input, tools: [readFileTool] }));
  const last = frames.at(-1)?.data;
  expect(last?.type).toBe('response.completed');
  return last.response;
};

const outputsFor = (output: readonly any[]) =>
  output.filter((item) => item.type === 'function_call').map((item) => ({ type: 'function_call_output', call_id: item.call_id, output: `result of ${item.call_id}` }));

describe('a two-step tool loop through the gateway against the strict Gemini fake', () => {
  it('returns the signature of a call that came with no thought text on the second request', async () => {
    const gateway = await startGeminiGateway({
      script: [geminiCallReply([{ id: 'up-call-1', name: 'read_file', args: { path: 'a.ts' }, thoughtSignature: 'sig-step-1' }]), geminiTextReply(['done'])],
    });
    const first = await turn(gateway, userInput('read a.ts'));
    expect(first.output.map((item: any) => item.type)).toEqual(['reasoning', 'function_call']);
    expect(JSON.stringify(first.output)).not.toContain('sig-step-1');

    const second = await turn(gateway, [...userInput('read a.ts'), ...first.output, ...outputsFor(first.output)]);
    expect(second.output).toMatchObject([{ type: 'message', content: [{ type: 'output_text', text: 'done' }] }]);

    const callId = first.output[1].call_id;
    const sent = gateway.fake.streamRequests()[1]?.body as { contents: unknown[] };
    expect(sent.contents).toEqual([
      { role: 'user', parts: [{ text: 'read a.ts' }] },
      { role: 'model', parts: [{ functionCall: { id: callId, name: 'read_file', args: { path: 'a.ts' } }, thoughtSignature: 'sig-step-1' }] },
      { role: 'user', parts: [{ functionResponse: { id: callId, name: 'read_file', response: { output: `result of ${callId}` } } }] },
    ]);
  });

  it('sends the responses of parallel calls in one content, with the signature on the first call only', async () => {
    const gateway = await startGeminiGateway({
      script: [
        geminiCallReply([
          { id: 'p1', name: 'read_file', args: { path: 'a.ts' }, thoughtSignature: 'sig-parallel' },
          { id: 'p2', name: 'read_file', args: { path: 'b.ts' } },
        ]),
        geminiTextReply(['both read']),
      ],
    });
    const first = await turn(gateway, userInput('read both'));
    await turn(gateway, [...userInput('read both'), ...first.output, ...outputsFor(first.output)]);
    const sent = gateway.fake.streamRequests()[1]?.body as { contents: Array<{ role: string; parts: Record<string, unknown>[] }> };
    expect(sent.contents[1]?.parts.map((part) => part['thoughtSignature'])).toEqual(['sig-parallel', undefined]);
    expect(sent.contents[2]?.parts).toHaveLength(2);
    expect(sent.contents).toHaveLength(3);
  });

  it('continues an own call that came without a signature, marked by an empty reasoning item, and sends it as it came', async () => {
    const gateway = await startGeminiGateway({ script: [geminiCallReply([{ id: 'u1', name: 'read_file', args: { path: 'a.ts' } }]), geminiTextReply(['read'])] });
    const first = await turn(gateway, userInput('read a.ts'));
    expect(first.output.map((item: any) => item.type)).toEqual(['reasoning', 'function_call']);
    expect(first.output[0]).toMatchObject({ summary: [] });
    expect(first.output[0].content).toBeUndefined();
    expect(typeof first.output[0].encrypted_content).toBe('string');
    const second = await turn(gateway, [...userInput('read a.ts'), ...first.output, ...outputsFor(first.output)]);
    expect(second.output).toMatchObject([{ type: 'message', content: [{ type: 'output_text', text: 'read' }] }]);
    const sent = gateway.fake.streamRequests()[1]?.body as { contents: Array<{ role: string; parts: Record<string, unknown>[] }> };
    expect(sent.contents[1]).toEqual({ role: 'model', parts: [{ functionCall: { id: first.output[1].call_id, name: 'read_file', args: { path: 'a.ts' } } }] });
  });

  it('refuses before sending when the call of the current turn was made by another model', async () => {
    const gateway = await startGeminiGateway({ script: [] });
    const foreignCall = { type: 'function_call', call_id: 'call_other', name: 'read_file', arguments: '{"path":"a.ts"}' };
    const response = await postJson(gateway.client, '/v1/responses', {
      model: MODEL,
      input: [...userInput('read a.ts'), foreignCall, { type: 'function_call_output', call_id: 'call_other', output: 'x' }],
      tools: [readFileTool],
    });
    const body = await response.json();
    expect(response.status).toBe(400);
    expect(body).toMatchObject({ error: { code: 'foreign_function_call' } });
    expect(gateway.fake.streamRequests()).toHaveLength(0);
  });
});
