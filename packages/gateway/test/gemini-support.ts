import { createGeminiAdapter, keyAuthSource } from '@momonga/gateway';
import type { GeminiAdapter } from '@momonga/gateway';
import type { AdapterContext, AdapterRequest, Capabilities, ReasoningOrigin, StreamEvent } from '@momonga/protocol';
import { UNCONFIGURED_NETWORK, UNDICI_DEFAULT_LIVENESS, createFakeClock, startFakeGemini } from '@momonga/testkit';
import type { FakeGeminiOptions, FakeGeminiServer } from '@momonga/testkit';
import { START_MS, registerCleanup, startGateway } from './gateway-helpers.ts';
import type { ConfigOverrides, Harness } from './gateway-helpers.ts';
import { EVERY_REASONING_IS_OWN } from './own-reasoning.ts';

export const GEMINI_KEY = 'AIza-fake-gemini-key-000000000000';
export const GEMINI_MODEL = 'gemini-fake-pro';

export const GEMINI_CAPABILITIES: Capabilities = {
  contextWindow: 1_048_576,
  maxOutputTokens: 65_536,
  toolCalling: 'native',
  structuredOutput: 'json_schema',
  streaming: true,
  stopSequences: false,
  imageInput: false,
  parallelToolCalls: true,
  schemaDialect: 'json-schema-2020-12',
  tokenCounting: 'estimated',
  usageReported: true,
  maxConcurrency: 4,
  source: 'config',
};

export const GEMINI_TARGET = { name: 'gemini-work', display: `gemini-work/${GEMINI_MODEL}`, model: GEMINI_MODEL };

export type GeminiUpstream = { fake: FakeGeminiServer; adapter: GeminiAdapter };

export const startGeminiUpstream = async (
  options: Omit<FakeGeminiOptions, 'apiKey'> & { apiKey?: string; sentKey?: string; capabilities?: Capabilities },
): Promise<GeminiUpstream> => {
  const fake = await startFakeGemini({ apiKey: options.apiKey ?? GEMINI_KEY, ...options });
  registerCleanup(() => fake.close());
  const adapter = createGeminiAdapter({
    liveness: UNDICI_DEFAULT_LIVENESS,
    resolveEndpoint: async () => ({ kind: 'tcp', baseUrl: fake.baseUrl, network: UNCONFIGURED_NETWORK }),
    authSource: keyAuthSource(async () => options.sentKey ?? GEMINI_KEY),
    capabilities: async () => options.capabilities ?? GEMINI_CAPABILITIES,
    clock: createFakeClock(START_MS),
  });
  registerCleanup(() => adapter.close());
  return { fake, adapter };
};

export const contextFor = (capabilities: Capabilities = GEMINI_CAPABILITIES, reasoningOrigin: ReasoningOrigin = EVERY_REASONING_IS_OWN): AdapterContext => ({
  signal: new AbortController().signal,
  target: GEMINI_TARGET,
  attempt: 1,
  reasoningOrigin,
  capabilities,
});

export const requestOf = (fields: Partial<AdapterRequest> = {}): AdapterRequest => ({
  model: GEMINI_MODEL,
  input: [{ type: 'message', role: 'user', content: 'hello' }],
  ...fields,
});

export const eventsOf = async (adapter: GeminiAdapter, request: AdapterRequest, ctx: AdapterContext = contextFor()): Promise<StreamEvent[]> => {
  const events: StreamEvent[] = [];
  for await (const event of adapter.create(request, ctx)) events.push(event);
  return events;
};

export const failureOf = async (adapter: GeminiAdapter, request: AdapterRequest = requestOf(), ctx: AdapterContext = contextFor()): Promise<unknown> => {
  try {
    await eventsOf(adapter, request, ctx);
  } catch (error) {
    return error;
  }
  throw new Error('the request did not fail');
};

export const terminalEventOf = (events: readonly StreamEvent[]): any => {
  const last = events.at(-1) as any;
  if (!['response.completed', 'response.incomplete', 'response.failed'].includes(last?.type)) throw new Error(`no terminal event: ${JSON.stringify(last)}`);
  return last;
};

export const startGeminiGateway = async (
  options: Omit<FakeGeminiOptions, 'apiKey'> & { capabilities?: Capabilities; config?: ConfigOverrides },
): Promise<Harness & GeminiUpstream> => {
  const upstream = await startGeminiUpstream(options);
  const harness = await startGateway({
    adapters: { 'gemini-work/gemini-fake-pro': upstream.adapter },
    config: { chains: { 'gemini-work/gemini-fake-pro': ['gemini-work/gemini-fake-pro'] }, targets: { 'gemini-work/gemini-fake-pro': { kind: 'remote' } }, ...options.config },
  });
  return { ...harness, ...upstream };
};
