import { describe, expect, it } from 'vitest';
import type { AdapterInputItem, AdapterRequest, ReasoningCapability } from '@momonga/protocol';
import { NO_USER_DIALECTS, resolveDialect } from '../src/dialect/choice.ts';
import { RenderLedger } from '../src/dialect/ledger.ts';
import { UnsupportedInputError } from '../src/adapters/shared/failures.ts';
import { jsonReplyPlanOf } from '../src/adapters/shared/json-reply.ts';
import { NO_REASONING_IS_OWN } from '../src/adapters/shared/reasoning-origin.ts';
import { buildGeminiBody, FOREIGN_FUNCTION_CALL } from '../src/adapters/gemini/request.ts';
import { EVERY_REASONING_IS_OWN } from './own-reasoning.ts';
import { GEMINI_CAPABILITIES, GEMINI_TARGET, requestOf, startGeminiUpstream } from './gemini-support.ts';

const DIALECT = resolveDialect('json-schema-2020-12', NO_USER_DIALECTS);
const DECLARED: ReasoningCapability = { control: 'reasoning_effort', lowest: 'low', efforts: ['low', 'medium', 'high'] };

const render = (fields: Partial<AdapterRequest>, reasoning?: ReasoningCapability, origin = EVERY_REASONING_IS_OWN) =>
  buildGeminiBody(requestOf(fields), { maxOutputTokens: 8192, reasoning, dialect: DIALECT }, origin);

const user = (text: string): AdapterInputItem => ({ type: 'message', role: 'user', content: text });
const assistant = (text: string): AdapterInputItem => ({ type: 'message', role: 'assistant', content: text });
const call = (id: string, name = 'read_file', args = '{"path":"a.ts"}'): AdapterInputItem => ({ type: 'function_call', call_id: id, name, arguments: args });
const output = (id: string, text = 'contents'): AdapterInputItem => ({ type: 'function_call_output', call_id: id, output: text });
const thought = (signature: string, text = 'thinking it over'): AdapterInputItem => ({ type: 'reasoning', id: `rs_${signature}`, summary: [{ type: 'summary_text', text }], signature });

const emptyThought: AdapterInputItem = { type: 'reasoning', id: 'rs_empty', summary: [] };

const readFile ={ type: 'function' as const, name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } };
const listDir = { type: 'function' as const, name: 'list_dir', parameters: { type: 'object', properties: {}, additionalProperties: false } };

describe('the Gemini request body: roles, merges and responses', () => {
  it('places the instructions and every system message in systemInstruction', () => {
    const body = render({ instructions: 'be brief', input: [{ type: 'message', role: 'developer', content: 'use tabs' }, user('hello')] });
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'be brief\n\nuse tabs' }] });
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'hello' }] }]);
  });

  it('gives user items the role user and assistant items the role model, and merges neighbours of one role', () => {
    const body = render({ input: [user('one'), user('two'), assistant('three'), assistant('four'), user('five')] });
    expect(body.contents).toEqual([
      { role: 'user', parts: [{ text: 'one' }, { text: 'two' }] },
      { role: 'model', parts: [{ text: 'three' }, { text: 'four' }] },
      { role: 'user', parts: [{ text: 'five' }] },
    ]);
  });

  it('sends a call with its stored id and parsed arguments, and every response of one step in one user content', () => {
    const body = render({ input: [user('go'), thought('sig-1'), call('c1'), call('c2', 'list_dir', '{}'), output('c1', 'A'), output('c2', 'B'), user('next')] });
    expect(body.contents).toEqual([
      { role: 'user', parts: [{ text: 'go' }] },
      {
        role: 'model',
        parts: [
          { functionCall: { id: 'c1', name: 'read_file', args: { path: 'a.ts' } }, thoughtSignature: 'sig-1' },
          { functionCall: { id: 'c2', name: 'list_dir', args: {} } },
        ],
      },
      {
        role: 'user',
        parts: [
          { functionResponse: { id: 'c1', name: 'read_file', response: { output: 'A' } } },
          { functionResponse: { id: 'c2', name: 'list_dir', response: { output: 'B' } } },
        ],
      },
      { role: 'user', parts: [{ text: 'next' }] },
    ]);
  });

  it('carries a base64 image in a tool output as inline data after the function response and refuses URLs', () => {
    const body = render({ input: [user('go'), thought('s'), call('c1'), { type: 'function_call_output', call_id: 'c1', output: [{ type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'auto' }] }] });
    expect(body.contents[2]).toEqual({
      role: 'user',
      parts: [
        { functionResponse: { id: 'c1', name: 'read_file', response: { output: '' } } },
        { inlineData: { mimeType: 'image/png', data: 'AAAA' } },
      ],
    });
    expect(() => render({ input: [user('go'), thought('s'), call('c1'), { type: 'function_call_output', call_id: 'c1', output: [{ type: 'input_image', image_url: 'https://example.com/a.png', detail: 'auto' }] }] })).toThrow(/inline data/);
  });

  it('refuses an output whose call is not in the input', () => {
    expect(() => render({ input: [user('go'), output('lost')] })).toThrow(UnsupportedInputError);
  });

  it('sends an image as inline data and refuses an image given by URL', () => {
    const image = (url: string): AdapterInputItem => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'look' }, { type: 'input_image', image_url: url, detail: 'auto' }] });
    expect(render({ input: [image('data:image/png;base64,AAAA')] }).contents).toEqual([{ role: 'user', parts: [{ text: 'look' }, { inlineData: { mimeType: 'image/png', data: 'AAAA' } }] }]);
    expect(() => render({ input: [image('https://example.com/a.png')] })).toThrow(/inline data/);
  });
});

describe('the Gemini request body: thought signatures', () => {
  it('signs the last part of a model content that has no call, and never sends the reasoning text', () => {
    const body = render({ input: [user('hi'), assistant('answer one'), assistant('answer two'), thought('sig-text', 'secret thoughts'), user('again')] });
    expect(body.contents[1]).toEqual({ role: 'model', parts: [{ text: 'answer one' }, { text: 'answer two', thoughtSignature: 'sig-text' }] });
    expect(JSON.stringify(body)).not.toContain('secret thoughts');
  });

  it('sends no signature for reasoning another adapter or model produced', () => {
    const body = render({ input: [user('go'), thought('sig-1'), call('c1'), output('c1'), user('later')] }, undefined, NO_REASONING_IS_OWN);
    expect(JSON.stringify(body)).not.toContain('sig-1');
  });

  it('sends an own call that came without a signature as it came, with no signature and no refusal', () => {
    const body = render({ input: [user('go'), emptyThought, call('c1'), output('c1')] });
    expect(body.contents[1]).toEqual({ role: 'model', parts: [{ functionCall: { id: 'c1', name: 'read_file', args: { path: 'a.ts' } } }] });
  });

  it('refuses a call of the current turn that another model made with foreign_function_call', () => {
    let refusal: unknown;
    try {
      render({ input: [user('go'), thought('sig-1'), call('c1'), output('c1')] }, undefined, NO_REASONING_IS_OWN);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(UnsupportedInputError);
    expect((refusal as UnsupportedInputError).code).toBe(FOREIGN_FUNCTION_CALL);
  });

  it('refuses a call with no reasoning item before it in its model content', () => {
    expect(() => render({ input: [user('go'), call('c1'), output('c1')] })).toThrow(UnsupportedInputError);
    expect(() => render({ input: [user('go'), thought('s1'), call('c1'), output('c1'), call('c2'), output('c2')] })).toThrow(/another model/);
  });

  it('sends a foreign call of a past turn, which Google does not check', () => {
    const body = render({ input: [user('go'), call('c1'), output('c1'), assistant('done'), user('next question')] }, undefined, NO_REASONING_IS_OWN);
    expect(body.contents[1]).toEqual({ role: 'model', parts: [{ functionCall: { id: 'c1', name: 'read_file', args: { path: 'a.ts' } } }] });
    expect(body.contents.at(-1)).toEqual({ role: 'user', parts: [{ text: 'next question' }] });
  });

  it('reports the refusal through carryRefusalOf, so a chain passes over this member', async () => {
    const { adapter } = await startGeminiUpstream({});
    const refusal = adapter.carryRefusalOf?.(requestOf({ input: [user('go'), call('c1'), output('c1')] }), GEMINI_TARGET, GEMINI_CAPABILITIES, EVERY_REASONING_IS_OWN);
    expect(refusal).toMatchObject({ code: FOREIGN_FUNCTION_CALL, param: 'input' });
    expect(adapter.carryRefusalOf?.(requestOf({ input: [user('go'), thought('s'), call('c1'), output('c1')] }), GEMINI_TARGET, GEMINI_CAPABILITIES, EVERY_REASONING_IS_OWN)).toBeUndefined();
  });
});

describe('the Gemini request body: tools and tool choice', () => {
  it('renders each tool through the dialect into parametersJsonSchema and records it in the ledger', () => {
    const ledger = new RenderLedger();
    const body = buildGeminiBody(requestOf({ tools: [readFile] }), { maxOutputTokens: 8192, reasoning: undefined, dialect: DIALECT, ledger }, EVERY_REASONING_IS_OWN);
    expect(body.tools).toEqual([{ functionDeclarations: [{ name: 'read_file', description: 'Read a file', parametersJsonSchema: readFile.parameters }] }]);
    expect(body.toolConfig).toBeUndefined();
  });

  it.for([
    ['auto', { mode: 'AUTO' }],
    ['none', { mode: 'NONE' }],
    ['required', { mode: 'ANY' }],
    [{ type: 'function', name: 'list_dir' }, { mode: 'ANY', allowedFunctionNames: ['list_dir'] }],
  ] as const)('sends tool_choice %j as %j', ([choice, config]) => {
    expect(render({ tools: [readFile, listDir], tool_choice: choice as NonNullable<AdapterRequest['tool_choice']> }).toolConfig).toEqual({ functionCallingConfig: config });
  });

  it('sends no tool configuration without tools', () => {
    expect(render({ tool_choice: 'required' }).toolConfig).toBeUndefined();
  });
});

describe('the Gemini request body: generation settings', () => {
  it('carries the output bound and every sampling field the request carries', () => {
    const body = render({ max_output_tokens: 500, temperature: 0.3, top_p: 0.8, presence_penalty: 0.1, frequency_penalty: 0.2 });
    expect(body.generationConfig).toEqual({ maxOutputTokens: 500, temperature: 0.3, topP: 0.8, presencePenalty: 0.1, frequencyPenalty: 0.2 });
  });

  it('sends the declared maximum when the request names no bound', () => {
    expect(render({}).generationConfig).toEqual({ maxOutputTokens: 8192 });
  });

  it('asks for a JSON reply with its schema', () => {
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
    const request = requestOf({ text: { format: { type: 'json_schema', name: 'verdict', schema } } });
    const body = buildGeminiBody(request, { maxOutputTokens: 8192, reasoning: undefined, dialect: DIALECT, jsonReply: jsonReplyPlanOf(request, GEMINI_CAPABILITIES) }, EVERY_REASONING_IS_OWN);
    expect(body.generationConfig).toMatchObject({ responseMimeType: 'application/json', responseJsonSchema: schema });
  });

  it('asks for JSON alone for a json_object reply', () => {
    const request = requestOf({ text: { format: { type: 'json_object' } } });
    const body = buildGeminiBody(request, { maxOutputTokens: 8192, reasoning: undefined, dialect: DIALECT, jsonReply: jsonReplyPlanOf(request, { ...GEMINI_CAPABILITIES, jsonMode: 'json_object' }) }, EVERY_REASONING_IS_OWN);
    expect(body.generationConfig).toEqual({ maxOutputTokens: 8192, responseMimeType: 'application/json' });
  });

  it('sends no thinking level when reasoning is not declared, whatever the effort', () => {
    expect(render({ reasoning_effort: 'high' }).generationConfig.thinkingConfig).toBeUndefined();
    expect(render({ reasoning_effort: 'high' }, { control: 'none' }).generationConfig.thinkingConfig).toBeUndefined();
  });

  it('sends the declared level as the same word, clamped to the declared levels', () => {
    expect(render({ reasoning_effort: 'medium' }, DECLARED).generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'medium', includeThoughts: true });
    expect(render({ reasoning_effort: 'xhigh' }, DECLARED).generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'high', includeThoughts: true });
    expect(render({ reasoning_effort: 'none' }, DECLARED).generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'low', includeThoughts: true });
  });

  it('sends no thinking level when the request carries no effort', () => {
    expect(render({}, DECLARED).generationConfig.thinkingConfig).toBeUndefined();
  });
});
