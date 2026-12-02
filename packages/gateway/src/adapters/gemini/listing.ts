import { isRecord } from '@momonga/foundation';
import type { Clock } from '@momonga/foundation';
import type { ClassifiedError } from '@momonga/protocol';
import { readTextLimited } from '../shared/body-reading.ts';
import { createUpstreamClassifier } from '../shared/classify.ts';
import { UpstreamProtocolError } from '../shared/failures.ts';
import { httpErrorOf } from '../shared/http-error.ts';
import { MAX_UNARY_BODY_BYTES } from '../shared/limits.ts';
import { parseUpstreamJson } from '../shared/upstream-json.ts';
import { GEMINI_KEY_HEADER, GEMINI_MODELS_PATH, GEMINI_PROVIDER_LABEL } from './constants.ts';
import { GEMINI_ERROR_VOCABULARY, geminiErrorDetail } from './errors.ts';

export const GEMINI_LISTING_MAX_PAGES = 10;
export const GEMINI_LISTING_PAGE_SIZE = 1000;

const MODEL_NAME_PREFIX = 'models/';
const ANSWERING_METHOD = 'generateContent';

export type GeminiListedModel = { id: string; contextWindow: number; maxOutputTokens: number };

export type GeminiListing = { kind: 'listed'; models: GeminiListedModel[] } | { kind: 'refused'; error: ClassifiedError };

export type GeminiListingOptions = {
  baseUrl: string;
  key: string;
  fetch: typeof globalThis.fetch;
  signal: AbortSignal;
  clock: Clock;
};

const classify = createUpstreamClassifier(GEMINI_PROVIDER_LABEL);

const invalid = (what: string): UpstreamProtocolError => new UpstreamProtocolError(`the Gemini model list is malformed: ${what}`);

async function* chunksOf(body: ReadableStream<Uint8Array> | null): AsyncGenerator<Uint8Array> {
  if (body === null) return;
  yield* body;
}

const headersOf = (headers: Headers): Record<string, string> => Object.fromEntries([...headers.entries()].map(([name, value]) => [name.toLowerCase(), value]));

const pageUrlOf = (baseUrl: string, pageToken: string | undefined): string => {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}${GEMINI_MODELS_PATH}`);
  url.searchParams.set('pageSize', String(GEMINI_LISTING_PAGE_SIZE));
  if (pageToken !== undefined) url.searchParams.set('pageToken', pageToken);
  return url.toString();
};

const limitOf = (entry: Record<string, unknown>, key: string, name: string): number => {
  const value = entry[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw invalid(`${name}.${key} must be a positive integer`);
  return value;
};

const listedOf = (entry: unknown): GeminiListedModel | undefined => {
  if (!isRecord(entry)) throw invalid('a model must be an object');
  const name = entry['name'];
  if (typeof name !== 'string' || !name.startsWith(MODEL_NAME_PREFIX)) throw invalid(`a model name must start with ${MODEL_NAME_PREFIX}`);
  const methods = entry['supportedGenerationMethods'];
  if (!Array.isArray(methods) || !methods.includes(ANSWERING_METHOD)) return undefined;
  return { id: name.slice(MODEL_NAME_PREFIX.length), contextWindow: limitOf(entry, 'inputTokenLimit', name), maxOutputTokens: limitOf(entry, 'outputTokenLimit', name) };
};

type Page = { models: GeminiListedModel[]; nextPageToken: string | undefined };

const pageOf = (text: string): Page => {
  const parsed = parseUpstreamJson(text, invalid);
  if (!isRecord(parsed)) throw invalid('the reply is not a JSON object');
  const models = parsed['models'] ?? [];
  if (!Array.isArray(models)) throw invalid('models must be an array');
  const token = parsed['nextPageToken'];
  if (token !== undefined && typeof token !== 'string') throw invalid('nextPageToken must be a string');
  return { models: models.flatMap((entry) => listedOf(entry) ?? []), nextPageToken: token === undefined || token === '' ? undefined : token };
};

export const listGeminiModels = async (options: GeminiListingOptions): Promise<GeminiListing> => {
  const models: GeminiListedModel[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < GEMINI_LISTING_MAX_PAGES; page += 1) {
    const response = await options.fetch(pageUrlOf(options.baseUrl, pageToken), { method: 'GET', headers: { [GEMINI_KEY_HEADER]: options.key, accept: 'application/json' }, signal: options.signal });
    const completion = { status: response.status, headers: headersOf(response.headers), body: chunksOf(response.body) };
    if (response.status !== 200) return { kind: 'refused', error: classify(await httpErrorOf(completion, options.clock, geminiErrorDetail, GEMINI_ERROR_VOCABULARY)) };
    const { text, truncated } = await readTextLimited(completion.body, MAX_UNARY_BODY_BYTES);
    if (truncated) throw invalid(`a page exceeds ${MAX_UNARY_BODY_BYTES} bytes`);
    const read = pageOf(text);
    models.push(...read.models);
    if (read.nextPageToken === undefined) break;
    pageToken = read.nextPageToken;
  }
  return { kind: 'listed', models };
};
