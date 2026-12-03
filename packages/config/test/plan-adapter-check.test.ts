import { describe, expect, it } from 'vitest';
import { PLAN_PROFILES, assertPlanProfile, loadSettings, loadUserSettings, planModelsEdit } from '@momonga/config';
import type { PlanProfiles } from '@momonga/config';
import { SERVER_KINDS } from '@momonga/protocol';
import { TEST_AGENT_PROFILE_ID, testAgentProfileData } from '@momonga/testkit';
import { makeTree, projectSettingsPath, trusting, userSettingsPath, writeJson } from './helpers.ts';

const PROFILES: PlanProfiles = { ...PLAN_PROFILES, [TEST_AGENT_PROFILE_ID]: assertPlanProfile(testAgentProfileData(), 'test profile') };

const MISMATCHES = [
  { connection: { adapter: 'acp-agent', plan: { profile: 'chatgpt' }, models: [{ id: 'm' }] }, sentence: 'the plan chatgpt requires adapter open-responses' },
  { connection: { adapter: 'open-responses', plan: { profile: TEST_AGENT_PROFILE_ID }, models: [{ id: 'm' }] }, sentence: `the plan ${TEST_AGENT_PROFILE_ID} requires adapter acp-agent` },
];

const userRefusal = async (connection: unknown): Promise<string> => {
  const tree = makeTree();
  const file = writeJson(userSettingsPath(tree), { models: { connections: [connection] } });
  const caught = await loadUserSettings({ env: process.env, home: tree.home, signal: new AbortController().signal, planProfiles: PROFILES }).then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(caught instanceof Error)) throw new Error('the settings file was accepted');
  return caught.message.slice(file.length + 2);
};

describe('a plan connection must use the adapter of its plan profile, checked when the settings are validated', () => {
  for (const { connection, sentence } of MISMATCHES) {
    it(`refuses it in the user settings at the adapter: ${sentence}`, async () => {
      expect(await userRefusal(connection)).toBe(`invalid settings at /models/connections/0/adapter: ${sentence}`);
    });

    it(`refuses it in a settings write: ${sentence}`, () => {
      const plan = planModelsEdit({ models: { connections: [connection] } }, [{ kind: 'setStart', model: null }], { kinds: SERVER_KINDS, planProfiles: PROFILES });
      expect(plan).toMatchObject({ refused: { message: expect.stringContaining(`invalid settings at /models/connections/0/adapter: ${sentence}`) } });
    });
  }

  it('refuses an unknown profile when the settings are resolved, as before', async () => {
    expect(await userRefusal({ adapter: 'acp-agent', plan: { profile: 'nobody' }, models: [{ id: 'm' }] })).toContain('unknown plan profile "nobody"');
  });

  it('refuses a mismatch on the command line with the same sentence', async () => {
    const tree = makeTree();
    const caught = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: { models: { connections: [{ adapter: 'acp-agent', plan: { profile: 'chatgpt' }, models: [{ id: 'm' }] }] } }, trust: trusting(tree) }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe('cli: invalid settings at /models/connections/0/adapter: the plan chatgpt requires adapter open-responses');
  });

  it('discards the models of a project settings file with its warning, mismatch or not', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), {});
    const projectFile = writeJson(projectSettingsPath(tree), { models: { connections: [MISMATCHES[0]?.connection] } });
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    expect(result.warnings).toContain(`${projectFile}: models.connections is only honored in user settings; discarded`);
  });
});
