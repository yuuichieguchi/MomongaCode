import { describe, expect, expectTypeOf, it } from 'vitest';
import type { OutboundFetch } from '@momonga/foundation';
import { GEMINI_LISTING_MAX_PAGES, GEMINI_LISTING_PAGE_MAX_BYTES, listGeminiModels } from '@momonga/gateway';
import type { GeminiListingFetch } from '@momonga/gateway';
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

const listing = async (models: readonly FakeGeminiModel[], options: { maxModelsPerPage?: number; key?: string } = {}) => {
  const fake = await startFakeGemini({ apiKey: GEMINI_KEY, models, ...(options.maxModelsPerPage === undefined ? {} : { maxModelsPerPage: options.maxModelsPerPage }) });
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

  it('follows nextPageToken across pages when the server serves fewer than it was asked for', async () => {
    const { listed, fake } = await listing([model('m1'), model('m2'), model('m3')], { maxModelsPerPage: 1 });
    expect(listed.kind === 'listed' ? listed.models.map((entry) => entry.id) : listed).toEqual(['m1', 'm2', 'm3']);
    expect(fake.requests.map((request) => request.path)).toEqual(['/v1beta/models?pageSize=1000', '/v1beta/models?pageSize=1000&pageToken=1', '/v1beta/models?pageSize=1000&pageToken=2']);
  });

  it('has the fake serve its documented default of 50 when no pageSize is asked for', async () => {
    const fake = await startFakeGemini({ apiKey: GEMINI_KEY, models: Array.from({ length: 60 }, (_, index) => model(`m${index}`)) });
    registerCleanup(() => fake.close());
    const page = (await (await fetch(`${fake.baseUrl}/models`, { headers: { 'x-goog-api-key': GEMINI_KEY } })).json()) as { models: unknown[]; nextPageToken?: string };
    expect([page.models.length, page.nextPageToken]).toEqual([50, '50']);
  });

  it('reads pages that together exceed 64 KiB', async () => {
    const description = 'A model description of about one kilobyte. '.repeat(24);
    const many = Array.from({ length: 150 }, (_, index) => ({ ...model(`gemini-${index}`), description, displayName: `Gemini ${index}` }));
    const { listed, fake } = await listing(many, { maxModelsPerPage: 50 });
    expect(fake.requests).toHaveLength(3);
    expect(listed.kind === 'listed' ? listed.models.map((entry) => entry.id) : listed).toEqual(many.map((entry) => entry.name.slice('models/'.length)));
    expect(JSON.stringify(many).length).toBeGreaterThan(64 * 1024);
  });

  it(`reads at most ${GEMINI_LISTING_MAX_PAGES} pages`, async () => {
    const many = Array.from({ length: GEMINI_LISTING_MAX_PAGES + 3 }, (_, index) => model(`m${index}`));
    const { listed, fake } = await listing(many, { maxModelsPerPage: 1 });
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

describe('a model list that cannot be read (design 3.8)', () => {
  const ADDRESS = 'http://127.0.0.1:9/v1beta';

  const answering = (body: string): GeminiListingFetch => async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });

  const listWith = (fetch: GeminiListingFetch, baseUrl = ADDRESS, signal = new AbortController().signal) =>
    listGeminiModels({ baseUrl, key: GEMINI_KEY, fetch, signal, clock: createFakeClock(START_MS) });

  it('accepts the global fetch and the proxy-aware outbound fetch without a cast', () => {
    expectTypeOf<typeof globalThis.fetch>().toExtend<GeminiListingFetch>();
    expectTypeOf<OutboundFetch>().toExtend<GeminiListingFetch>();
  });

  it('returns a printable unreadable value for a malformed page', async () => {
    expect(await listWith(answering('{"models": 3}'))).toEqual({ kind: 'unreadable', message: `Could not read the models at ${ADDRESS}: the Gemini model list is malformed: models must be an array` });
    expect(await listWith(answering('not json'))).toMatchObject({ kind: 'unreadable', message: expect.stringMatching(/^Could not read the models at http:\/\/127\.0\.0\.1:9\/v1beta: the Gemini model list is malformed/) });
  });

  it('returns a printable unreadable value for a page over the page bound', async () => {
    const oversized = JSON.stringify({ models: [model('big')], padding: 'x'.repeat(GEMINI_LISTING_PAGE_MAX_BYTES) });
    expect(await listWith(answering(oversized))).toEqual({
      kind: 'unreadable',
      message: `Could not read the models at ${ADDRESS}: the Gemini model list is malformed: a page exceeds ${GEMINI_LISTING_PAGE_MAX_BYTES} bytes`,
    });
  });

  it('returns a printable unreadable value when the server cannot be reached', async () => {
    const fake = await startFakeGemini({ apiKey: GEMINI_KEY });
    const { baseUrl } = fake;
    await fake.close();
    const listed = await listWith(globalThis.fetch, baseUrl);
    expect(listed).toMatchObject({ kind: 'unreadable', message: expect.stringMatching(new RegExp(`^Could not read the models at ${baseUrl.replaceAll('.', '\\.')}: fetch failed: `)) });
  });

  it('returns a printable unreadable value when the read times out', async () => {
    const controller = new AbortController();
    const hanging: GeminiListingFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      });
    const pending = listWith(hanging, ADDRESS, controller.signal);
    controller.abort(new DOMException('the bound passed', 'TimeoutError'));
    expect(await pending).toEqual({ kind: 'unreadable', message: `Could not read the models at ${ADDRESS}: the server did not answer in time` });
  });

  it('lets a cancellation that is not a timeout through', async () => {
    const controller = new AbortController();
    const hanging: GeminiListingFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      });
    const pending = listWith(hanging, ADDRESS, controller.signal);
    controller.abort(new DOMException('stopped', 'AbortError'));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
