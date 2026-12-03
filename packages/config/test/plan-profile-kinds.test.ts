import { describe, expect, it } from 'vitest';
import { PLAN_PROFILES, SHIPPED_PLAN_PROFILES, assertPlanProfile, planProfileOf } from '@momonga/config';

const KIND_FIELDS = ['oauth', 'externalCli', 'acpAgent'] as const;

const kindFieldsOf = (profile: object): string[] => KIND_FIELDS.filter((field) => field in profile && (profile as Record<string, unknown>)[field] !== undefined);
import { testAgentProfileData } from '@momonga/testkit';

const oauthPart = (): Record<string, unknown> => ({ oauth: structuredClone(planProfileOf(PLAN_PROFILES, 'chatgpt')).oauth });
const externalCliPart = (): Record<string, unknown> => ({ externalCli: structuredClone(planProfileOf(PLAN_PROFILES, 'claude-code')).externalCli });

describe('a plan profile is one of three kinds, and its kind names its adapter', () => {
  it('reads the kind of every shipped profile', () => {
    expect(Object.fromEntries(Object.values(SHIPPED_PLAN_PROFILES).map((profile) => [profile.id, [...kindFieldsOf(profile), profile.adapter]]))).toEqual({
      chatgpt: ['oauth', 'open-responses'],
      grok: ['oauth', 'open-responses'],
      'claude-code': ['externalCli', 'open-responses'],
      antigravity: ['acpAgent', 'acp-agent'],
    });
  });

  it('accepts a profile of the agent kind with its command, arguments and texts, and maps it to the acp-agent adapter', () => {
    const profile = assertPlanProfile(testAgentProfileData(), 'test profile');
    expect(kindFieldsOf(profile)).toEqual(['acpAgent']);
    expect(profile.adapter).toBe('acp-agent');
    expect(profile).toMatchObject({
      acpAgent: { command: 'test-agent-program-never-started', args: ['acp'], installText: 'Install the Test Agent program.', signInText: 'Sign in with the Test Agent program itself.' },
      targetDefaults: { billing: 'plan' },
    });
  });

  it('refuses a profile whose adapter is not the adapter of its kind', () => {
    expect(() => assertPlanProfile({ ...testAgentProfileData(), adapter: 'open-responses' }, 'test profile')).toThrow(/^test profile: invalid plan profile/);
    expect(() => assertPlanProfile({ ...structuredClone(planProfileOf(PLAN_PROFILES, 'chatgpt')), adapter: 'acp-agent' }, 'test profile')).toThrow(/^test profile: invalid plan profile/);
    expect(() => assertPlanProfile({ ...structuredClone(planProfileOf(PLAN_PROFILES, 'claude-code')), adapter: 'acp-agent' }, 'test profile')).toThrow(/^test profile: invalid plan profile/);
  });

  it('refuses a profile that mixes kinds, and one that names no kind', () => {
    const mixed = 'test profile: invalid plan profile: must define exactly one of oauth, externalCli or acpAgent';
    expect(() => assertPlanProfile({ ...testAgentProfileData(), ...oauthPart() }, 'test profile')).toThrow(mixed);
    expect(() => assertPlanProfile({ ...testAgentProfileData(), ...externalCliPart() }, 'test profile')).toThrow(mixed);
    expect(() => assertPlanProfile({ ...structuredClone(planProfileOf(PLAN_PROFILES, 'chatgpt')), ...externalCliPart() }, 'test profile')).toThrow(mixed);
    const { acpAgent: _acpAgent, ...none } = testAgentProfileData();
    expect(() => assertPlanProfile(none, 'test profile')).toThrow(mixed);
  });

  it('refuses the request fields of the other kinds on a profile of the agent kind', () => {
    const chatgpt = structuredClone(planProfileOf(PLAN_PROFILES, 'chatgpt'));
    for (const field of ['errorRules', 'requestWire', 'catalog', 'usageUrl'] as const) {
      expect(() => assertPlanProfile({ ...testAgentProfileData(), [field]: chatgpt[field] }, 'test profile')).toThrow(/^test profile: invalid plan profile/);
    }
    expect(() => assertPlanProfile({ ...testAgentProfileData(), targetDefaults: chatgpt.targetDefaults }, 'test profile')).toThrow(/^test profile: invalid plan profile/);
    const { command: _command, ...withoutCommand } = (testAgentProfileData()['acpAgent'] as Record<string, unknown>);
    expect(() => assertPlanProfile({ ...testAgentProfileData(), acpAgent: withoutCommand }, 'test profile')).toThrow(/^test profile: invalid plan profile/);
  });

  it('keeps refusing a profile of the oauth or external program kind without its request fields', () => {
    const { catalog: _catalog, ...withoutCatalog } = structuredClone(planProfileOf(PLAN_PROFILES, 'chatgpt'));
    expect(() => assertPlanProfile(withoutCatalog, 'test profile')).toThrow(/^test profile: invalid plan profile/);
    const { errorRules: _errorRules, ...withoutRules } = structuredClone(planProfileOf(PLAN_PROFILES, 'claude-code'));
    expect(() => assertPlanProfile(withoutRules, 'test profile')).toThrow(/^test profile: invalid plan profile/);
  });
});
