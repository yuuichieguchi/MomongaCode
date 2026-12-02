import { describe, expect, it } from 'vitest';
import { createScriptedAdapter } from '@momonga/testkit';
import { PRIMARY, expectErrorBody, outputText, postJson, readJson, startGateway } from './gateway-helpers.ts';
import type { Harness, TargetSpec } from './gateway-helpers.ts';
import { BREAKER_OUT_OF_THE_WAY, BUDGET, DEFERRED_HEADER, driveTimers, ok, rateLimited, request } from './retry-support.ts';

const KEYED: TargetSpec = { keyGroup: 'https://api.example.test' };
const PLAN = { profile: 'chatgpt', account: 'chatgpt' };

const startWith = (spec: TargetSpec, primary: ReturnType<typeof createScriptedAdapter>): Promise<Harness> =>
  startGateway({ adapters: { [PRIMARY]: primary }, config: { targets: { [PRIMARY]: spec }, retry: { ...BUDGET, maxAttempts: 100 }, breaker: BREAKER_OUT_OF_THE_WAY } });

const errorMessageOf = (body: unknown): unknown => (body as { error: { message: unknown } }).error.message;

describe('a deferred 429 of an API-key target carries provider_rate_limited (gemini-api.md 3.9)', () => {
  it('an API-key target and a 429 beyond the wait total: the code, the message, retry-after and the deferred mark', async () => {
    const primary = createScriptedAdapter({ calls: rateLimited(1, 100_000) });
    const harness = await startWith(KEYED, primary);

    const response = await readJson(await postJson(harness.client, '/v1/responses', request));

    expect(response.status).toBe(429);
    expectErrorBody(response.body, { type: 'too_many_requests', code: 'provider_rate_limited' });
    expect(errorMessageOf(response.body)).toBe('slow down 1');
    expect(response.headers['retry-after']).toBe('100');
    expect(response.headers[DEFERRED_HEADER]).toBe('true');
    expect(primary.calls).toHaveLength(1);
  });

  it('a target without a key keeps its own code and the deferral', async () => {
    const primary = createScriptedAdapter({ calls: rateLimited(1, 100_000) });
    const harness = await startWith({}, primary);

    const response = await readJson(await postJson(harness.client, '/v1/responses', request));

    expect(response.status).toBe(429);
    expectErrorBody(response.body, { type: 'too_many_requests', code: 'rate_limited' });
    expect(response.headers[DEFERRED_HEADER]).toBe('true');
  });

  it('a plan target keeps the code its rules gave', async () => {
    const primary = createScriptedAdapter({ calls: rateLimited(1, 100_000) });
    const harness = await startWith({ ...KEYED, plan: PLAN }, primary);

    const response = await readJson(await postJson(harness.client, '/v1/responses', request));

    expect(response.status).toBe(429);
    expectErrorBody(response.body, { type: 'too_many_requests', code: 'rate_limited' });
    expect(response.headers[DEFERRED_HEADER]).toBe('true');
  });

  it('an API-key target and a 429 inside the wait total: retried, and answered without the code', async () => {
    const primary = createScriptedAdapter({ calls: [...rateLimited(1, 20_000), ok('after the wait')] });
    const harness = await startWith(KEYED, primary);
    const pending = postJson(harness.client, '/v1/responses', request);

    const waits = await driveTimers(harness, [pending]);
    const response = await readJson(await pending);

    expect(waits).toEqual([20_000]);
    expect(response.status).toBe(200);
    expect(outputText(response.body)).toBe('after the wait');
    expect(JSON.stringify(response.body)).not.toContain('provider_rate_limited');
  });
});

const SECONDARY = 'scripted/scripted-secondary';

const startChain = (first: TargetSpec, second: TargetSpec, primary: ReturnType<typeof createScriptedAdapter>, secondary: ReturnType<typeof createScriptedAdapter>): Promise<Harness> =>
  startGateway({
    adapters: { [PRIMARY]: primary, [SECONDARY]: secondary },
    config: { chains: { [PRIMARY]: [PRIMARY, SECONDARY] }, targets: { [PRIMARY]: first, [SECONDARY]: second }, retry: { ...BUDGET, maxAttempts: 100 }, breaker: BREAKER_OUT_OF_THE_WAY },
  });

describe('in a fallback chain, the last member that answered decides the code (gemini-api.md 3.9)', () => {
  it('an API-key member deferred, then a member without a key deferred: rate_limited and the deferred mark', async () => {
    const primary = createScriptedAdapter({ calls: rateLimited(1, 100_000) });
    const secondary = createScriptedAdapter({ calls: rateLimited(1, 100_000) });
    const harness = await startChain(KEYED, {}, primary, secondary);

    const response = await readJson(await postJson(harness.client, '/v1/responses', request));

    expect(response.status).toBe(429);
    expectErrorBody(response.body, { type: 'too_many_requests', code: 'rate_limited' });
    expect(response.headers[DEFERRED_HEADER]).toBe('true');
    expect(primary.calls).toHaveLength(1);
    expect(secondary.calls).toHaveLength(1);
  });

  it('a member without a key deferred, then an API-key member deferred: provider_rate_limited and the deferred mark', async () => {
    const primary = createScriptedAdapter({ calls: rateLimited(1, 100_000) });
    const secondary = createScriptedAdapter({ calls: rateLimited(1, 100_000) });
    const harness = await startChain({}, KEYED, primary, secondary);

    const response = await readJson(await postJson(harness.client, '/v1/responses', request));

    expect(response.status).toBe(429);
    expectErrorBody(response.body, { type: 'too_many_requests', code: 'provider_rate_limited' });
    expect(response.headers[DEFERRED_HEADER]).toBe('true');
    expect(primary.calls).toHaveLength(1);
    expect(secondary.calls).toHaveLength(1);
  });
});
