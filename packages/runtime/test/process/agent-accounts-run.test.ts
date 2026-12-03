import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PLAN_PROFILES, assertPlanProfile } from '@momonga/config';
import type { PlanProfiles } from '@momonga/config';
import { AGENT_ACCOUNTS_PATH, agentAccountsTargetOf } from '@momonga/protocol';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_AGENT_PROFILE_ID, testAgentProfileData } from '@momonga/testkit';
import { agyCloseReaction, agyInitializeReaction, agyNewSessionReaction, agyNewSessionResult, agySignedOutReaction, installFakeAcpAgent } from '@momonga/testkit/fake-acp-agent';
import type { FakeAcpAgentScript } from '@momonga/testkit/fake-acp-agent';
import { onCleanup, writeUserSettings } from './helpers.ts';
import { launchRuntime, modelSettings, prepareGeneration, prepareStack, scopedPaths } from './run-helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const SID = 'agy-login-check';
const CHECK_ALL = agentAccountsTargetOf({ kind: 'all' });
const AGENT_DATA = testAgentProfileData() as { acpAgent: Record<string, unknown> };
const PROFILES: PlanProfiles = { ...PLAN_PROFILES, [TEST_AGENT_PROFILE_ID]: assertPlanProfile({ ...AGENT_DATA, acpAgent: { ...AGENT_DATA.acpAgent, command: 'agy', args: ['acp', '--sandbox'] } }, 'test profile') };
const SIGNED_IN: FakeAcpAgentScript = { requestIds: 'text-from-one', reactions: { initialize: [agyInitializeReaction()], 'session/new': [agyNewSessionReaction(SID)], 'session/close': [agyCloseReaction()] } };
const SIGNED_OUT: FakeAcpAgentScript = { requestIds: 'text-from-one', reactions: { initialize: [agySignedOutReaction()] } };

const agentSettings = (fakeSocket: string): Record<string, unknown> => {
  const base = modelSettings(fakeSocket) as { models: { connections: unknown[] } };
  return { sandbox: 'none', ...base, models: { ...base.models, connections: [...base.models.connections, { adapter: 'acp-agent', plan: { profile: TEST_AGENT_PROFILE_ID }, models: [{ id: 'gemini-4-neon' }] }] } };
};

const PROFILE_VIEW = {
  id: TEST_AGENT_PROFILE_ID,
  kind: 'acpAgent',
  loginLabel: 'Use Test Agent',
  messages: { pickerLabel: 'Test Agent (subscription)', description: 'Runs each session in the local Test Agent program.', planInUseLabel: 'Using Test Agent plan', signInRequiredMessage: 'Not signed in to Test Agent', inviteTitle: 'Use your Test Agent plan in this app.' },
};

describe('the runtime answers the accounts of agent-kind plan profiles by checking each agent program', () => {
  it('a signed-in agent gives an active row with its models and what it reported, pinned by the targets of the profile in settings; one program start, stopped and swept', async (context) => {
    const agent = installFakeAcpAgent(context, 'agy', [SIGNED_IN]);
    const stack = await prepareStack();
    writeUserSettings(stack.temp.home, agentSettings(stack.fake.socketPath));
    await prepareGeneration(stack.temp);
    const launched = await launchRuntime(stack.temp, { planProfiles: PROFILES, planCommandPath: agent.bin });
    const answer = await launched.http('GET', CHECK_ALL);
    expect(answer.status).toBe(200);
    expect(answer.json.profiles).toEqual([{ ...PROFILE_VIEW, connected: true }]);
    expect(answer.json.accounts).toEqual([
      expect.objectContaining({ profile: TEST_AGENT_PROFILE_ID, label: TEST_AGENT_PROFILE_ID, state: 'active', active: true, pinnedBy: [`${TEST_AGENT_PROFILE_ID}/gemini-4-neon`], reported: [agyNewSessionResult(SID)] }),
    ]);
    expect(answer.json.accounts[0].models).toContainEqual({ id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' });
    expect(agent.launches()).toHaveLength(1);
    expect(agent.launches()[0]!.args).toEqual(['acp', '--sandbox']);
    expect(fs.readdirSync(scopedPaths(stack.temp).markers.agents)).toEqual([]);
  });

  it('a signed-out agent gives a sign-in required row whose cause is the profile sign-in text', async (context) => {
    const agent = installFakeAcpAgent(context, 'agy', [SIGNED_OUT]);
    const stack = await prepareStack();
    await prepareGeneration(stack.temp);
    const launched = await launchRuntime(stack.temp, { planProfiles: PROFILES, planCommandPath: agent.bin });
    const answer = await launched.http('GET', CHECK_ALL);
    expect(answer.json.accounts).toEqual([{ profile: TEST_AGENT_PROFILE_ID, label: TEST_AGENT_PROFILE_ID, state: 'needs_sign_in', active: true, pinnedBy: [], cause: 'Sign in with the Test Agent program itself.' }]);
  });

  it('without a plan-command path the program is not installed, even when one of that name is on the inherited PATH', async (context) => {
    const agent = installFakeAcpAgent(context, 'agy', [SIGNED_IN]);
    vi.stubEnv('PATH', `${agent.bin}${path.delimiter}${process.env['PATH'] ?? ''}`);
    onCleanup(() => void vi.unstubAllEnvs());
    const stack = await prepareStack();
    await prepareGeneration(stack.temp);
    const launched = await launchRuntime(stack.temp, { planProfiles: PROFILES });
    const answer = await launched.http('GET', CHECK_ALL);
    expect(answer.json.accounts).toEqual([{ profile: TEST_AGENT_PROFILE_ID, label: TEST_AGENT_PROFILE_ID, state: 'needs_sign_in', active: true, pinnedBy: [], cause: 'Install the Test Agent program.' }]);
    expect(agent.launches()).toEqual([]);
  });

  it('an agent that exits before answering gives its row with the exit as the cause, the route answers 200, and nothing is left', async (context) => {
    const agent = installFakeAcpAgent(context, 'agy', [{ requestIds: 'text-from-one', reactions: { initialize: [{ steps: [{ kind: 'exit', code: 3 }], answer: { result: {} } }] } }]);
    const stack = await prepareStack();
    await prepareGeneration(stack.temp);
    const launched = await launchRuntime(stack.temp, { planProfiles: PROFILES, planCommandPath: agent.bin });
    const answer = await launched.http('GET', CHECK_ALL);
    expect(answer.status).toBe(200);
    expect(answer.json.accounts).toEqual([{ profile: TEST_AGENT_PROFILE_ID, label: TEST_AGENT_PROFILE_ID, state: 'needs_sign_in', active: true, pinnedBy: [], cause: 'agy exited with code 3' }]);
    expect(agent.launches()).toHaveLength(1);
    expect(fs.readdirSync(scopedPaths(stack.temp).markers.agents)).toEqual([]);
  });

  it('with only the shipped profiles there is no agent row and nothing is started', async () => {
    const stack = await prepareStack();
    await prepareGeneration(stack.temp);
    const launched = await launchRuntime(stack.temp);
    const answer = await launched.http('GET', CHECK_ALL);
    expect(answer.json).toEqual({ profiles: [], accounts: [] });
  });
});

describe('the runtime lists the agent-kind profiles with whether a model of each is in settings, without checking any program', () => {
  it('a profile with a model in settings is connected, and nothing is started', async (context) => {
    const agent = installFakeAcpAgent(context, 'agy', [SIGNED_IN]);
    const stack = await prepareStack();
    writeUserSettings(stack.temp.home, agentSettings(stack.fake.socketPath));
    await prepareGeneration(stack.temp);
    const launched = await launchRuntime(stack.temp, { planProfiles: PROFILES, planCommandPath: agent.bin });
    const answer = await launched.http('GET', AGENT_ACCOUNTS_PATH);
    expect(answer.json).toEqual({ profiles: [{ ...PROFILE_VIEW, connected: true }], accounts: [] });
    expect(agent.launches()).toEqual([]);
  });

  it('a profile with no model in settings is not connected, and nothing is started', async (context) => {
    const agent = installFakeAcpAgent(context, 'agy', [SIGNED_IN]);
    const stack = await prepareStack();
    await prepareGeneration(stack.temp);
    const launched = await launchRuntime(stack.temp, { planProfiles: PROFILES, planCommandPath: agent.bin });
    const answer = await launched.http('GET', AGENT_ACCOUNTS_PATH);
    expect(answer.json).toEqual({ profiles: [{ ...PROFILE_VIEW, connected: false }], accounts: [] });
    expect(agent.launches()).toEqual([]);
  });
});

describe('the runtime checks only the agent profiles a read names', () => {
  it('a read naming the profile checks it once; a read naming another profile checks nothing; a read naming two is refused', async (context) => {
    const agent = installFakeAcpAgent(context, 'agy', [SIGNED_IN]);
    const stack = await prepareStack();
    await prepareGeneration(stack.temp);
    const launched = await launchRuntime(stack.temp, { planProfiles: PROFILES, planCommandPath: agent.bin });
    const other = await launched.http('GET', agentAccountsTargetOf({ kind: 'profile', profile: 'chatgpt' }));
    expect(other.json.accounts).toEqual([]);
    expect(agent.launches()).toEqual([]);
    const named = await launched.http('GET', agentAccountsTargetOf({ kind: 'profile', profile: TEST_AGENT_PROFILE_ID }));
    expect(named.json.accounts).toEqual([expect.objectContaining({ profile: TEST_AGENT_PROFILE_ID, state: 'active' })]);
    expect(agent.launches()).toHaveLength(1);
    const two = await launched.http('GET', `${AGENT_ACCOUNTS_PATH}?check=${TEST_AGENT_PROFILE_ID}&check=chatgpt`);
    expect(two.status).toBe(400);
    expect(agent.launches()).toHaveLength(1);
  });
});
