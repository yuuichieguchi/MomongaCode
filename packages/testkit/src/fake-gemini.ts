import type http from 'node:http';
import type { FakeSseFrame, FakeUpstreamReply } from './fake-sse-upstream.ts';
import { serveFakeUpstreamReply } from './fake-sse-upstream.ts';
import { readBody, startLoopbackServer } from './loopback-http.ts';

export const FAKE_GEMINI_API_PREFIX = '/v1beta';
export const FAKE_GEMINI_KEY_HEADER = 'x-goog-api-key';
export const GEMINI_MISSING_SIGNATURE_MESSAGE = 'Function call is missing a thought_signature in functionCall parts.';
export const GEMINI_SPLIT_RESPONSES_MESSAGE =
  'Please ensure that the number of function response parts is equal to the number of function call parts of the function call turn.';
export const GEMINI_INVALID_KEY_MESSAGE = 'API key not valid. Please pass a valid API key.';

const STREAM_ROUTE = /^\/v1beta\/models\/([^/:?]+):streamGenerateContent\?alt=sse$/;
const LISTING_PATH = '/v1beta/models';

export type FakeGeminiModel = {
  name: string;
  supportedGenerationMethods: string[];
  inputTokenLimit: number;
  outputTokenLimit: number;
  displayName?: string;
  description?: string;
};

export type RecordedGeminiRequest = {
  method: string;
  path: string;
  model?: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
};

export type FakeGeminiOptions = {
  apiKey: string;
  models?: readonly FakeGeminiModel[];
  maxModelsPerPage?: number;
  script?: FakeUpstreamReply[];
  respond?: (request: RecordedGeminiRequest) => FakeUpstreamReply | undefined;
};

export type FakeGeminiServer = {
  origin: string;
  baseUrl: string;
  requests: RecordedGeminiRequest[];
  streamRequests(): RecordedGeminiRequest[];
  close(): Promise<void>;
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export const geminiErrorBody = (code: number, status: string, message: string, details: readonly unknown[] = []): { error: Record<string, unknown> } => ({
  error: { code, message, status, ...(details.length === 0 ? {} : { details: [...details] }) },
});

export const geminiErrorReply = (code: number, status: string, message: string, details: readonly unknown[] = [], headers?: Record<string, string>): FakeUpstreamReply => ({
  kind: 'error',
  status: code,
  body: geminiErrorBody(code, status, message, details),
  ...(headers === undefined ? {} : { headers }),
});

export const geminiErrorInfo = (reason: string): Record<string, unknown> => ({
  '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
  reason,
  domain: 'googleapis.com',
  metadata: { service: 'generativelanguage.googleapis.com' },
});

export const geminiRetryInfo = (retryDelay: string): Record<string, unknown> => ({ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay });

export const geminiInvalidKeyReply = (): FakeUpstreamReply => geminiErrorReply(400, 'INVALID_ARGUMENT', GEMINI_INVALID_KEY_MESSAGE, [geminiErrorInfo('API_KEY_INVALID')]);

const invalidArgument = (message: string): FakeUpstreamReply => geminiErrorReply(400, 'INVALID_ARGUMENT', message);

type Content = { role: unknown; parts: Record<string, unknown>[] };

const contentsOf = (body: unknown): Content[] | undefined => {
  if (!isObject(body) || !Array.isArray(body['contents'])) return undefined;
  const contents: Content[] = [];
  for (const content of body['contents']) {
    if (!isObject(content) || !Array.isArray(content['parts'])) return undefined;
    contents.push({ role: content['role'], parts: content['parts'].filter(isObject) });
  }
  return contents;
};

const isResponsesOnly = (content: Content): boolean => content.parts.length > 0 && content.parts.every((part) => part['functionResponse'] !== undefined);

const callsOf = (content: Content): Record<string, unknown>[] => content.parts.filter((part) => part['functionCall'] !== undefined);

const responsesOf = (content: Content): Record<string, unknown>[] => content.parts.filter((part) => part['functionResponse'] !== undefined);

const callKeyOf = (part: Record<string, unknown>): string | undefined => {
  const call = part['functionCall'];
  return isObject(call) ? JSON.stringify([call['name'], call['args'] ?? {}]) : undefined;
};

type IssuedStep = { calls: string[]; signatures: Map<number, string> };

const recordIssuedStep = (reply: FakeUpstreamReply, issued: IssuedStep[]): void => {
  if (reply.kind !== 'stream') return;
  const step: IssuedStep = { calls: [], signatures: new Map() };
  for (const frame of reply.frames) {
    const candidates = isObject(frame.data) ? frame.data['candidates'] : undefined;
    const content = Array.isArray(candidates) && isObject(candidates[0]) ? candidates[0]['content'] : undefined;
    const parts = isObject(content) && Array.isArray(content['parts']) ? content['parts'].filter(isObject) : [];
    for (const part of parts) {
      const key = callKeyOf(part);
      if (key === undefined) continue;
      const signature = part['thoughtSignature'];
      if (typeof signature === 'string') step.signatures.set(step.calls.length, signature);
      step.calls.push(key);
    }
  }
  if (step.calls.length > 0) issued.push(step);
};

const sameCalls = (left: readonly string[], right: readonly string[]): boolean => left.length === right.length && left.every((key, index) => key === right[index]);

const validateContents = (contents: readonly Content[], issued: readonly IssuedStep[]): FakeUpstreamReply | undefined => {
  const turnStart = contents.findLastIndex((content) => content.role === 'user' && !isResponsesOnly(content)) + 1;
  let nextStep = 0;
  for (let index = turnStart; index < contents.length; index += 1) {
    const content = contents[index] as Content;
    const calls = callsOf(content);
    if (content.role !== 'model' || calls.length === 0) continue;
    const keys = calls.map((call) => callKeyOf(call) as string);
    const matched = issued.findIndex((step, at) => at >= nextStep && sameCalls(step.calls, keys));
    if (matched === -1) {
      if (typeof (calls[0] as Record<string, unknown>)['thoughtSignature'] !== 'string') return invalidArgument(GEMINI_MISSING_SIGNATURE_MESSAGE);
      continue;
    }
    nextStep = matched + 1;
    for (const [position, signature] of (issued[matched] as IssuedStep).signatures) {
      if ((calls[position] as Record<string, unknown>)['thoughtSignature'] !== signature) return invalidArgument(GEMINI_MISSING_SIGNATURE_MESSAGE);
    }
  }
  for (const [index, content] of contents.entries()) {
    const calls = callsOf(content).length;
    const next = contents[index + 1];
    if (content.role !== 'model' || calls === 0 || next === undefined) continue;
    if (next.role !== 'user' || responsesOf(next).length !== calls) return invalidArgument(GEMINI_SPLIT_RESPONSES_MESSAGE);
  }
  return undefined;
};

const validateStreamRequest = (body: unknown, issued: readonly IssuedStep[]): FakeUpstreamReply | undefined => {
  const contents = contentsOf(body);
  if (contents === undefined) return invalidArgument('Invalid JSON payload received. contents must be a list of contents with parts.');
  if (contents.length === 0) return invalidArgument('* GenerateContentRequest.contents: contents is not specified');
  return validateContents(contents, issued);
};

const DEFAULT_PAGE_SIZE = 50;

const listingPage = (options: FakeGeminiOptions, url: URL): Record<string, unknown> => {
  const models = options.models ?? [];
  const asked = url.searchParams.get('pageSize');
  const requested = asked === null ? DEFAULT_PAGE_SIZE : Number(asked);
  const perPage = options.maxModelsPerPage === undefined ? requested : Math.min(requested, options.maxModelsPerPage);
  const start = Number(url.searchParams.get('pageToken') ?? '0');
  const end = start + perPage;
  return { models: models.slice(start, end), ...(end < models.length ? { nextPageToken: String(end) } : {}) };
};

const parsedBody = (raw: string): unknown => {
  if (raw === '') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

export const startFakeGemini = async (options: FakeGeminiOptions): Promise<FakeGeminiServer> => {
  const requests: RecordedGeminiRequest[] = [];
  const script = [...(options.script ?? [])];
  const issued: IssuedStep[] = [];
  const server = await startLoopbackServer(async (request, response) => {
    const body = parsedBody(await readBody(request));
    const path = request.url ?? '/';
    const url = new URL(path, 'http://fake-gemini.invalid');
    const route = STREAM_ROUTE.exec(path);
    const recorded: RecordedGeminiRequest = { method: request.method ?? 'GET', path, headers: request.headers, body, ...(route === null ? {} : { model: decodeURIComponent(route[1] as string) }) };
    requests.push(recorded);
    if (request.headers[FAKE_GEMINI_KEY_HEADER] !== options.apiKey) {
      await serveFakeUpstreamReply(geminiInvalidKeyReply(), response);
      return;
    }
    if (recorded.method === 'GET' && url.pathname === LISTING_PATH) {
      await serveFakeUpstreamReply({ kind: 'json', body: listingPage(options, url) }, response);
      return;
    }
    if (recorded.method !== 'POST' || route === null) {
      await serveFakeUpstreamReply(geminiErrorReply(404, 'NOT_FOUND', `no route for ${recorded.method} ${path}`), response);
      return;
    }
    const refused = validateStreamRequest(body, issued);
    if (refused !== undefined) {
      await serveFakeUpstreamReply(refused, response);
      return;
    }
    const reply = options.respond === undefined ? script.shift() : options.respond(recorded);
    if (reply === undefined) {
      await serveFakeUpstreamReply(geminiErrorReply(500, 'INTERNAL', 'the fake Gemini server has no scripted reply left'), response);
      return;
    }
    recordIssuedStep(reply, issued);
    await serveFakeUpstreamReply(reply, response);
  });
  return {
    origin: server.origin,
    baseUrl: `${server.origin}${FAKE_GEMINI_API_PREFIX}`,
    requests,
    streamRequests: () => requests.filter((request) => request.model !== undefined),
    close: () => server.close(),
  };
};

export type GeminiUsageMetadata = {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  cachedContentTokenCount?: number;
  totalTokenCount?: number;
};

export type GeminiChunkExtras = { finishReason?: string; usageMetadata?: GeminiUsageMetadata; promptFeedback?: Record<string, unknown> };

export const geminiChunk = (parts: readonly Record<string, unknown>[], extras: GeminiChunkExtras = {}): FakeSseFrame => {
  const { usageMetadata, promptFeedback, finishReason } = extras;
  return {
    data: {
      candidates: [{ content: { role: 'model', parts: [...parts] }, index: 0, ...(finishReason === undefined ? {} : { finishReason }) }],
      ...(usageMetadata === undefined ? {} : { usageMetadata }),
      ...(promptFeedback === undefined ? {} : { promptFeedback }),
      modelVersion: 'gemini-fake',
      responseId: 'fake-response',
    },
  };
};

export const geminiStream = (frames: readonly FakeSseFrame[], trailer?: 'end' | 'reset'): FakeUpstreamReply => ({
  kind: 'stream',
  frames: [...frames],
  ...(trailer === undefined ? {} : { trailer }),
});

export const GEMINI_FAKE_USAGE: GeminiUsageMetadata = { promptTokenCount: 12, candidatesTokenCount: 5, totalTokenCount: 17 };

export const geminiTextReply = (chunks: readonly string[], usageMetadata: GeminiUsageMetadata = GEMINI_FAKE_USAGE): FakeUpstreamReply =>
  geminiStream([
    ...chunks.slice(0, -1).map((text) => geminiChunk([{ text }])),
    geminiChunk([{ text: chunks.at(-1) ?? '' }], { finishReason: 'STOP', usageMetadata }),
  ]);

export type GeminiScriptedCall = { name: string; args: Record<string, unknown>; id?: string; thoughtSignature?: string };

export const geminiCallPart = (call: GeminiScriptedCall): Record<string, unknown> => ({
  functionCall: { name: call.name, args: call.args, ...(call.id === undefined ? {} : { id: call.id }) },
  ...(call.thoughtSignature === undefined ? {} : { thoughtSignature: call.thoughtSignature }),
});

export const geminiCallReply = (calls: readonly GeminiScriptedCall[], usageMetadata: GeminiUsageMetadata = GEMINI_FAKE_USAGE): FakeUpstreamReply =>
  geminiStream([geminiChunk(calls.map(geminiCallPart), { finishReason: 'STOP', usageMetadata })]);
