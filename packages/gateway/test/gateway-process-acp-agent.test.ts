import { describe, expect, it, vi } from 'vitest';
import { PLAN_PROFILES, assertPlanProfile } from '@momonga/config';
import { FIRST_GENERATION } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_AGENT_PROFILE_ID, createFakeSecretStore, testAgentProfileData } from '@momonga/testkit';
import { getJson, postJson, userInput } from './gateway-helpers.ts';
import { PROCESS_VERSION, baseEnv, clientFor, launchGateway, makeHome, writeSettings } from './gateway-process-helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const MODEL = 'test-agent/agent-model';
const REFUSAL = /^agent-model runs a whole session by itself; MomongaCode sends it no model request\.$/;

const PROFILE_ID = TEST_AGENT_PROFILE_ID;

const agentProfile = assertPlanProfile(testAgentProfileData(), 'test profile');

const launchWithAgent = async () => {
  const home = makeHome();
  writeSettings(home, { models: { connections: [{ adapter: 'acp-agent', plan: { profile: PROFILE_ID }, models: [{ id: 'agent-model' }] }] } });
  const handle = await launchGateway({
    generation: FIRST_GENERATION,
    home,
    env: baseEnv(home),
    version: PROCESS_VERSION,
    secretStore: createFakeSecretStore({}),
    planProfiles: { ...PLAN_PROFILES, [PROFILE_ID]: agentProfile },
  } as never);
  return { handle, client: clientFor(handle.socketPath) };
};

describe('the gateway serves a model run by an agent program only as a listed model', () => {
  it('lists it as a model of the conversation kind whose listing holds no request facts, so it reads as ready', async () => {
    const { handle, client } = await launchWithAgent();
    const listed = await getJson(client, '/v1/momonga/models');
    expect(listed.status).toBe(200);
    const entry = (listed.body.data as Array<Record<string, unknown>>).find((model) => model['id'] === MODEL);
    expect(entry).toMatchObject({ id: MODEL, outputKind: 'conversation', billing: 'plan', state: 'available', capabilities: { outputKind: 'conversation' } });
    expect(entry?.['chain']).toEqual([expect.objectContaining({ model: MODEL, adapter: 'acp-agent', plan: { profile: PROFILE_ID }, capabilities: { outputKind: 'conversation' } })]);
    await handle.close();
  });

  it('refuses every model request to it, a compaction included, with the refusal of its kind, and keeps it listed as available with a closed breaker', async () => {
    const { handle, client } = await launchWithAgent();
    const requests: Array<[string, Record<string, unknown>]> = [
      ['/v1/responses', { model: MODEL, input: userInput('hello') }],
      ['/v1/responses', { model: MODEL, input: userInput('hello'), stream: true }],
      ['/v1/momonga/count_tokens', { model: MODEL, input: userInput('hello') }],
      ['/v1/responses/compact', { model: MODEL, input: userInput('hello') }],
    ];
    for (const [route, body] of requests) {
      const response = await postJson(client, route, body);
      const answer = (await response.json()) as { error: { code: string; message: string; param: string } };
      expect({ route, status: response.status, code: answer.error.code, param: answer.error.param }).toEqual({ route, status: 400, code: 'unsupported_request', param: 'model' });
      expect(answer.error.message).toMatch(REFUSAL);
    }
    const listed = await getJson(client, '/v1/momonga/models');
    expect((listed.body.data as Array<Record<string, unknown>>).find((model) => model['id'] === MODEL)).toMatchObject({ state: 'available', capabilities: { outputKind: 'conversation' } });
    const health = await getJson(client, '/v1/momonga/health');
    expect(health.body.models[MODEL].breaker).toBe('closed');
    await handle.close();
  });
});
