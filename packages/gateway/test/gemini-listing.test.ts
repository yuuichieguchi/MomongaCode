import { describe, expect, it } from 'vitest';
import { GEMINI_LISTING_MAX_PAGES, listGeminiModels } from '@momonga/gateway';
import { createFakeClock, startFakeGemini } from '@momonga/testkit';
import type { FakeGeminiModel } from '@momonga/testkit';
import { START_MS, registerCleanup } from './gateway-helpers.ts';
import { GEMINI_KEY } from './gemini-support.ts';

const model = (id: string, methods: string[] = ['generateContent', 'countTokens'], limits: [number, number] = [1_048_576, 65_536]): FakeGeminiModel => ({
  name: `models/${id}`,
  supportedGenerationMethods: methods,
  inputTokenLimit: limits[0],
  outputTokenLimit: limits[1],
});

const listing = async (models: readonly FakeGeminiModel[], options: { modelsPerPage?: number; key?: string } = {}) => {
  const fake = await startFakeGemini({ apiKey: GEMINI_KEY, models, ...(options.modelsPerPage === undefined ? {} : { modelsPerPage: options.modelsPerPage }) });
  registerCleanup(() => fake.close());
  const listed = await listGeminiModels({ baseUrl: fake.baseUrl, key: options.key ?? GEMINI_KEY, fetch: globalThis.fetch, signal: new AbortController().signal, clock: createFakeClock(START_MS) });
  return { listed, fake };
};

describe('the model list of a gemini service (design 3.8)', () => {
  it('lists the models that can answer, by id without the models/ prefix, with their window and output ceiling', async () => {
    const { listed, fake } = await listing([model('gemini-a', ['generateContent'], [1000, 100]), model('embedding-b', ['embedContent']), model('gemini-c', ['generateContent', 'countTokens'], [2000, 200])]);
    expect(listed).toEqual({
      kind: 'listed',
      models: [
        { id: 'gemini-a', contextWindow: 1000, maxOutputTokens: 100 },
        { id: 'gemini-c', contextWindow: 2000, maxOutputTokens: 200 },
      ],
    });
    expect(fake.requests.map((request) => request.path)).toEqual(['/v1beta/models?pageSize=1000']);
    expect(fake.requests[0]?.headers['x-goog-api-key']).toBe(GEMINI_KEY);
  });

  it('follows nextPageToken across pages', async () => {
    const { listed, fake } = await listing([model('m1'), model('m2'), model('m3')], { modelsPerPage: 1 });
    expect(listed.kind === 'listed' ? listed.models.map((entry) => entry.id) : listed).toEqual(['m1', 'm2', 'm3']);
    expect(fake.requests.map((request) => request.path)).toEqual(['/v1beta/models?pageSize=1000', '/v1beta/models?pageSize=1000&pageToken=1', '/v1beta/models?pageSize=1000&pageToken=2']);
  });

  it(`reads at most ${GEMINI_LISTING_MAX_PAGES} pages`, async () => {
    const many = Array.from({ length: GEMINI_LISTING_MAX_PAGES + 3 }, (_, index) => model(`m${index}`));
    const { listed, fake } = await listing(many, { modelsPerPage: 1 });
    expect(fake.requests).toHaveLength(GEMINI_LISTING_MAX_PAGES);
    expect(listed.kind === 'listed' ? listed.models : []).toHaveLength(GEMINI_LISTING_MAX_PAGES);
  });

  it('returns an empty list when no model can answer', async () => {
    const { listed } = await listing([model('embedding-only', ['embedContent'])]);
    expect(listed).toEqual({ kind: 'listed', models: [] });
  });

  it('returns the classified refusal of a wrong key', async () => {
    const { listed } = await listing([model('m1')], { key: 'invalid-dummy-key' });
    expect(listed).toMatchObject({ kind: 'refused', error: { retryable: false, error: { type: 'invalid_request', code: 'authentication_failed' } } });
    expect(listed.kind === 'refused' ? listed.error.error.message : '').toContain('The Gemini API refused the key. Create a key in Google AI Studio (https://aistudio.google.com/apikey) and add it again.');
  });
});
