import { describe, expect, it } from 'vitest';
import { GEMINI_INVALID_KEY_MESSAGE, geminiChunk, geminiErrorInfo, geminiErrorReply, geminiInvalidKeyReply, geminiCallReply, geminiRetryInfo, geminiStream, geminiTextReply } from '@momonga/testkit';
import { GEMINI_KEY_REFUSED_MESSAGE } from '../src/adapters/gemini/errors.ts';
import { GEMINI_KEY, eventsOf, failureOf, requestOf, startGeminiUpstream } from './gemini-support.ts';

const classifiedOf = async (reply: Parameters<typeof startGeminiUpstream>[0]['script']) => {
  const { adapter } = await startGeminiUpstream({ script: reply ?? [] });
  return adapter.classify(await failureOf(adapter));
};

describe('the Gemini errors (design 3.7)', () => {
  it('turns the measured refusal of a key into authentication_failed with the AI Studio text', async () => {
    const { adapter, fake } = await startGeminiUpstream({ sentKey: 'invalid-dummy-key' });
    const classified = adapter.classify(await failureOf(adapter));
    expect(fake.requests).toHaveLength(1);
    expect(classified.retryable).toBe(false);
    expect(classified.error).toMatchObject({ type: 'invalid_request', code: 'authentication_failed' });
    expect(classified.error.message).toBe(`the upstream responded with HTTP 400: ${GEMINI_KEY_REFUSED_MESSAGE}`);
    expect(classified.error.message).not.toContain(GEMINI_INVALID_KEY_MESSAGE);
  });

  it('answers a wrong key the way Google measured it', async () => {
    expect(geminiInvalidKeyReply()).toEqual({
      kind: 'error',
      status: 400,
      body: {
        error: {
          code: 400,
          message: 'API key not valid. Please pass a valid API key.',
          status: 'INVALID_ARGUMENT',
          details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com', metadata: { service: 'generativelanguage.googleapis.com' } }],
        },
      },
    });
  });

  it.for([401, 403])('turns %i into authentication_failed with the server message', async (status) => {
    const classified = await classifiedOf([geminiErrorReply(status, status === 401 ? 'UNAUTHENTICATED' : 'PERMISSION_DENIED', 'the server says no')]);
    expect(classified.error).toMatchObject({ type: 'invalid_request', code: 'authentication_failed' });
    expect(classified.error.message).toContain('the server says no');
  });

  it('turns 404 into model_not_found with the server message', async () => {
    const classified = await classifiedOf([geminiErrorReply(404, 'NOT_FOUND', 'models/gemini-nope is not found for API version v1beta')]);
    expect(classified.retryable).toBe(false);
    expect(classified.error).toMatchObject({ type: 'invalid_request', code: 'model_not_found' });
    expect(classified.error.message).toContain('models/gemini-nope is not found');
  });

  it('turns 429 into too_many_requests with the wait of the retry-after header', async () => {
    const classified = await classifiedOf([geminiErrorReply(429, 'RESOURCE_EXHAUSTED', 'quota', [geminiRetryInfo('99s')], { 'retry-after': '7' })]);
    expect(classified.error).toMatchObject({ type: 'too_many_requests' });
    expect(classified.retryAfterMs).toBe(7000);
  });

  it('turns 429 into too_many_requests with the wait of RetryInfo when no header is sent', async () => {
    const classified = await classifiedOf([geminiErrorReply(429, 'RESOURCE_EXHAUSTED', 'You exceeded your current quota', [geminiRetryInfo('37s')])]);
    expect(classified.error).toMatchObject({ type: 'too_many_requests', code: 'RESOURCE_EXHAUSTED' });
    expect(classified.error.message).toContain('You exceeded your current quota');
    expect(classified.retryAfterMs).toBe(37_000);
  });

  it('drops a RetryInfo wait out of range, as a bad retry-after header is dropped', async () => {
    const classified = await classifiedOf([geminiErrorReply(429, 'RESOURCE_EXHAUSTED', 'quota', [geminiRetryInfo(`${'9'.repeat(400)}s`)])]);
    expect(classified.error).toMatchObject({ type: 'too_many_requests' });
    expect(classified.retryAfterMs).toBeUndefined();
  });

  it('turns 500 into a retryable server error', async () => {
    const classified = await classifiedOf([geminiErrorReply(500, 'INTERNAL', 'An internal error has occurred')]);
    expect(classified.retryable).toBe(true);
    expect(classified.error).toMatchObject({ type: 'server_error' });
  });

  it('shows another 4xx as the server wrote it, as invalid_request', async () => {
    const classified = await classifiedOf([geminiErrorReply(400, 'FAILED_PRECONDITION', 'User location is not supported for the API use.')]);
    expect(classified.retryable).toBe(false);
    expect(classified.error).toMatchObject({ type: 'invalid_request', code: 'FAILED_PRECONDITION' });
    expect(classified.error.message).toContain('User location is not supported for the API use.');
  });

  it('classifies an error sent inside the stream by the same rules', async () => {
    const { adapter } = await startGeminiUpstream({ script: [geminiStream([geminiChunk([{ text: 'a' }]), { data: { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'mid-stream quota' } } }])] });
    let failure: unknown;
    try {
      await eventsOf(adapter, requestOf());
    } catch (error) {
      failure = error;
    }
    const classified = adapter.classify(failure);
    expect(classified.error).toMatchObject({ type: 'too_many_requests', code: 'RESOURCE_EXHAUSTED' });
  });
});

describe('the strict fake Gemini server (design 6)', () => {
  const post = (baseUrl: string, contents: unknown[]) =>
    fetch(`${baseUrl}/models/m:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'x-goog-api-key': GEMINI_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ contents }),
    });

  const sentBack = (callPart: Record<string, unknown>) => [
    { role: 'user', parts: [{ text: 'go' }] },
    { role: 'model', parts: [callPart] },
    { role: 'user', parts: [{ functionResponse: { name: 'f', response: {} } }] },
  ];

  it('refuses a current-turn call sent back without the signature it issued, with Google text', async () => {
    const { fake } = await startGeminiUpstream({ script: [geminiCallReply([{ name: 'f', args: {}, thoughtSignature: 'issued-sig' }]), geminiTextReply(['ok'])] });
    expect((await post(fake.baseUrl, [{ role: 'user', parts: [{ text: 'go' }] }])).status).toBe(200);
    const response = await post(fake.baseUrl, sentBack({ functionCall: { name: 'f', args: {} } }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { status: 'INVALID_ARGUMENT', message: 'Function call is missing a thought_signature in functionCall parts.' } });
    expect((await post(fake.baseUrl, sentBack({ functionCall: { name: 'f', args: {} }, thoughtSignature: 'issued-sig' }))).status).toBe(200);
  });

  it('tells apart the same call issued twice in one turn with different signatures', async () => {
    const { fake } = await startGeminiUpstream({
      script: [geminiCallReply([{ name: 'f', args: {}, thoughtSignature: 'sig-first' }]), geminiCallReply([{ name: 'f', args: {}, thoughtSignature: 'sig-second' }]), geminiTextReply(['ok'])],
    });
    expect((await post(fake.baseUrl, [{ role: 'user', parts: [{ text: 'go' }] }])).status).toBe(200);
    const twoSteps = (first: string, second: string) => [
      ...sentBack({ functionCall: { name: 'f', args: {} }, thoughtSignature: first }),
      { role: 'model', parts: [{ functionCall: { name: 'f', args: {} }, thoughtSignature: second }] },
      { role: 'user', parts: [{ functionResponse: { name: 'f', response: {} } }] },
    ];
    expect((await post(fake.baseUrl, sentBack({ functionCall: { name: 'f', args: {} }, thoughtSignature: 'sig-first' }))).status).toBe(200);
    expect((await post(fake.baseUrl, twoSteps('sig-second', 'sig-first'))).status).toBe(400);
    expect((await post(fake.baseUrl, twoSteps('sig-first', 'sig-second'))).status).toBe(200);
  });

  it('accepts a current-turn call it issued without a signature, sent back without one', async () => {
    const { fake } = await startGeminiUpstream({ script: [geminiCallReply([{ name: 'f', args: {} }]), geminiTextReply(['ok'])] });
    expect((await post(fake.baseUrl, [{ role: 'user', parts: [{ text: 'go' }] }])).status).toBe(200);
    expect((await post(fake.baseUrl, sentBack({ functionCall: { name: 'f', args: {} } }))).status).toBe(200);
  });

  it('requires a signature on the first current-turn call it did not issue', async () => {
    const { fake } = await startGeminiUpstream({ script: [geminiTextReply(['ok'])] });
    const unsigned = await post(fake.baseUrl, sentBack({ functionCall: { name: 'g', args: { x: 1 } } }));
    expect(unsigned.status).toBe(400);
    expect(await unsigned.json()).toMatchObject({ error: { message: 'Function call is missing a thought_signature in functionCall parts.' } });
    expect((await post(fake.baseUrl, sentBack({ functionCall: { name: 'g', args: { x: 1 } }, thoughtSignature: 'any' }))).status).toBe(200);
  });

  it('refuses the responses of one step split across contents', async () => {
    const { fake } = await startGeminiUpstream({});
    const response = await fetch(`${fake.baseUrl}/models/m:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'x-goog-api-key': GEMINI_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [
          { role: 'user', parts: [{ text: 'go' }] },
          { role: 'model', parts: [{ functionCall: { name: 'f', args: {} }, thoughtSignature: 's' }, { functionCall: { name: 'g', args: {} } }] },
          { role: 'user', parts: [{ functionResponse: { name: 'f', response: {} } }] },
          { role: 'user', parts: [{ functionResponse: { name: 'g', response: {} } }] },
        ],
      }),
    });
    expect(response.status).toBe(400);
  });
});
