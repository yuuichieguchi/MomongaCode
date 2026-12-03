import { describe, expect, it } from 'vitest';
import { ADAPTERS, PLAN_PROFILES, assertPlanProfile, loadUserSettings } from '@momonga/config';
import type { PlanProfiles } from '@momonga/config';
import { TEST_AGENT_PROFILE_ID, testAgentProfileData } from '@momonga/testkit';
import { makeTree, userSettingsPath, writeJson } from './helpers.ts';

const PROFILES: PlanProfiles = { ...PLAN_PROFILES, [TEST_AGENT_PROFILE_ID]: assertPlanProfile(testAgentProfileData(), 'test profile') };

const AGENT_CONNECTION = { adapter: 'acp-agent', plan: { profile: TEST_AGENT_PROFILE_ID }, models: [{ id: 'agent-model' }] };

const load = async (models: unknown) => {
  const tree = makeTree();
  const file = writeJson(userSettingsPath(tree), { models });
  const result = await loadUserSettings({ env: process.env, home: tree.home, signal: new AbortController().signal, planProfiles: PROFILES });
  return { file, models: result.settings.models };
};

const refusal = async (models: unknown): Promise<string> => {
  const tree = makeTree();
  const file = writeJson(userSettingsPath(tree), { models });
  const caught = await loadUserSettings({ env: process.env, home: tree.home, signal: new AbortController().signal, planProfiles: PROFILES }).then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(caught instanceof Error)) throw new Error('the settings file was accepted');
  return caught.message.startsWith(`${file}: `) ? caught.message.slice(file.length + 2) : caught.message;
};

describe('a model run by an agent program is a connection of the acp-agent adapter naming a plan profile of the agent kind', () => {
  it('declares the acp-agent adapter as one of the conversation kind that is never probed and takes no key', () => {
    expect(ADAPTERS['acp-agent']).toMatchObject({ outputKind: 'conversation', credentials: 'none', probe: 'none', probeRecord: 'none', measured: 'never', toolCallingSetting: false, serverListable: false });
  });

  it('resolves the connection to a model of the conversation kind billed to the plan, named after the profile', async () => {
    const { models } = await load({ connections: [AGENT_CONNECTION] });
    const model = models.models.get('test-agent/agent-model');
    expect(model).toMatchObject({ adapter: 'acp-agent', model: 'agent-model', provider: 'test-agent', plan: { profile: TEST_AGENT_PROFILE_ID }, billing: 'plan', outputKind: 'conversation' });
    expect(models.views).toEqual([{ canon: 'test-agent/agent-model', provider: 'test-agent', ownName: 'agent-model', naming: expect.any(String), outputKind: 'conversation' }]);
    expect(models.connections).toEqual([{ provider: 'test-agent', adapter: 'acp-agent', plan: { profile: TEST_AGENT_PROFILE_ID } }]);
    expect(models.start).toBe('test-agent/agent-model');
    expect(models.chains.get('test-agent/agent-model')).toEqual(['test-agent/agent-model']);
  });

  it('refuses an acp-agent connection naming a profile of another kind, and a request connection naming the agent profile', async () => {
    expect(await refusal({ connections: [{ ...AGENT_CONNECTION, plan: { profile: 'chatgpt' } }] })).toContain('the plan chatgpt requires adapter open-responses');
    expect(await refusal({ connections: [{ ...AGENT_CONNECTION, plan: { profile: 'claude-code' } }] })).toContain('the plan claude-code requires adapter open-responses');
    expect(await refusal({ connections: [{ adapter: 'open-responses', plan: { profile: TEST_AGENT_PROFILE_ID }, models: [{ id: 'agent-model' }] }] })).toContain(`the plan ${TEST_AGENT_PROFILE_ID} requires adapter acp-agent`);
  });

  it('refuses an acp-agent connection naming an unknown profile', async () => {
    expect(await refusal({ connections: [{ ...AGENT_CONNECTION, plan: { profile: 'nobody' } }] })).toContain('unknown plan profile "nobody"');
  });

  it('refuses the request settings of other connections on an acp-agent connection and its models', async () => {
    const extras: Array<Record<string, unknown>> = [
      { plan: { profile: TEST_AGENT_PROFILE_ID, account: 'work' } },
      { baseUrl: 'https://agent.invalid/v1' },
      { socketPath: '/tmp/agent.sock' },
      { apiKeyEnv: 'AGENT_KEY' },
      { models: [{ id: 'agent-model', capabilities: { contextWindow: 1000 } }] },
      { models: [{ id: 'agent-model', toolCalling: 'native' }] },
      { models: [{ id: 'agent-model', effort: '' }] },
      { models: [{ id: 'agent-model', mode: '' }] },
    ];
    for (const extra of extras) {
      await expect(refusal({ connections: [{ ...AGENT_CONNECTION, ...extra }] })).resolves.toMatch(/models\/connections\/0/);
    }
    await expect(refusal({ connections: [{ adapter: 'acp-agent', models: [{ id: 'agent-model' }] }] })).resolves.toMatch(/models\/connections\/0/);
  });

  it("keeps the thinking level and the mode saved for the model as the ids the agent reports, as data: any non-empty id, not MomongaCode's effort names", async () => {
    const { models } = await load({ connections: [{ ...AGENT_CONNECTION, models: [{ id: 'agent-model', effort: 'ultra-deep', mode: 'accept-edits' }] }] });
    expect(models.efforts.get('test-agent/agent-model')).toBe('ultra-deep');
    expect(models.modes.get('test-agent/agent-model')).toBe('accept-edits');
  });

  it('refuses the model as a fallback and as the model of a job it cannot do', async () => {
    const helper = { adapter: 'ollama', baseUrl: 'http://127.0.0.1:9', models: [{ id: 'helper' }] };
    expect(await refusal({ connections: [AGENT_CONNECTION, helper], fallback: ['test-agent/agent-model'] })).toContain('runs a whole session by itself; it cannot be the model for fallback.');
    expect(await refusal({ connections: [AGENT_CONNECTION, helper], roles: { compaction: 'test-agent/agent-model' } })).toContain('runs a whole session by itself; it cannot be the model for summaries.');
  });
});
