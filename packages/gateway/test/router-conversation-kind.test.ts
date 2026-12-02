import { describe, expect, it } from 'vitest';
import { createFakeClock, createFakeTimers, createScriptedAdapter, textResponseEvents } from '@momonga/testkit';
import { GatewayError } from '../src/core/errors.ts';
import { createReasoningOriginCodec } from '../src/core/reasoning-origin.ts';
import { createRedactor } from '../src/core/redaction.ts';
import { createRouter } from '../src/core/router.ts';
import { HMAC_KEY, START_MS, buildConfig } from './gateway-helpers.ts';
import type { Capabilities, ProviderAdapter } from '@momonga/protocol';

const AGENT = 'openai/agent-model';
const REFUSAL = 'agent-model runs a whole session by itself; MomongaCode sends it no model request.';

const unkindedCapabilities: Capabilities = {
  contextWindow: 1_048_576,
  maxOutputTokens: 65_536,
  toolCalling: 'none',
  structuredOutput: 'none',
  streaming: true,
  stopSequences: false,
  outputBoundField: 'none',
  schemaDialect: 'openai-strict',
  tokenCounting: 'estimated',
  usageReported: true,
  imageInput: false,
  maxConcurrency: 1,
  source: 'config',
};

const conversationCapabilities: Capabilities = { ...unkindedCapabilities, outputKind: 'conversation' };

const makeRouter = (capabilities: Capabilities = conversationCapabilities) => {
  const clock = createFakeClock(START_MS);
  const base = buildConfig({ targets: { [AGENT]: {} } });
  const targets = { ...base.models.targets, [AGENT]: { ...base.models.targets[AGENT]!, outputKind: 'conversation' as const } };
  const adapter: ProviderAdapter = {
    ...createScriptedAdapter({ calls: [{ events: textResponseEvents({ model: 'agent-model', chunks: ['never'] }) }] }),
    capabilities: async () => capabilities,
  };
  const router = createRouter({
    config: { ...base, models: { ...base.models, targets } },
    adapters: { [AGENT]: adapter },
    clock,
    timers: createFakeTimers(clock),
    redactor: createRedactor({ credentials: [] }),
    reasoningOrigin: createReasoningOriginCodec(HMAC_KEY),
  });
  return router;
};

describe('the router and a model that runs a whole conversation by itself', () => {
  it('refuses a plain model request with the conversation refusal', async () => {
    const router = makeRouter();
    const failure = await router.narrow(AGENT, router.chainOf(AGENT), {}).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GatewayError);
    expect(failure).toMatchObject({ body: { code: 'unsupported_request', message: REFUSAL, param: 'model' } });
  });

  it('refuses a choice request too', async () => {
    const router = makeRouter();
    const failure = await router.narrow(AGENT, router.chainOf(AGENT), { choices: true }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GatewayError);
    expect(failure).toMatchObject({ body: { code: 'unsupported_request', message: REFUSAL, param: 'model' } });
  });

  it('refuses a tool request with the conversation refusal', async () => {
    const router = makeRouter();
    const failure = await router.narrow(AGENT, router.chainOf(AGENT), { tools: true }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ body: { code: 'unsupported_request', message: REFUSAL } });
  });

  it('refuses it by its configured kind when its capabilities name no kind', async () => {
    const router = makeRouter(unkindedCapabilities);
    const failure = await router.narrow(AGENT, router.chainOf(AGENT), {}).catch((error: unknown) => error);
    expect(failure).toMatchObject({ body: { code: 'unsupported_request', message: REFUSAL } });
  });

  it('offers it as the start model, a job it does', () => {
    expect(makeRouter().start()).toBe(AGENT);
  });
});
