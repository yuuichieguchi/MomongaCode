import { describe, expect, it } from 'vitest';
import { isAgentAccountsResponse } from '../src/client/gateway-client.ts';
import { signOutAccounts } from '../src/plan/accounts.ts';
import { createAccountListReader } from '../src/plan/account-list.ts';
import { GATEWAY_ACCOUNTS } from '../src/client/gateway-client.ts';
import type { AgentChecking } from '@momonga/protocol';
import { CHATGPT, account } from './fake-plan-gateway.tsx';

const AGENT_VIEW = { id: 'test-agent', kind: 'acpAgent', connected: false, loginLabel: 'Use Test Agent', messages: { pickerLabel: 'Test Agent (subscription)', description: 'd', planInUseLabel: 'Using Test Agent plan', signInRequiredMessage: 'Not signed in to Test Agent', inviteTitle: 'Use your Test Agent plan in this app.' } } as const;
const AGENT_ROW = { profile: 'test-agent', label: 'test-agent', state: 'active', active: true, pinnedBy: [], models: [{ id: 'm', name: 'M' }], reported: [{ sessionId: 's' }] } as const;

describe('the account list the runtime answers for agent-kind profiles', () => {
  it('is accepted with only the data an agent profile has, and refused when a model lacks its name or the kind is unknown', () => {
    expect(isAgentAccountsResponse({ profiles: [AGENT_VIEW], accounts: [AGENT_ROW] })).toBe(true);
    expect(isAgentAccountsResponse({ profiles: [AGENT_VIEW], accounts: [{ ...AGENT_ROW, models: [{ id: 'm' }] }] })).toBe(false);
    expect(isAgentAccountsResponse({ profiles: [{ ...AGENT_VIEW, kind: 'other' }], accounts: [] })).toBe(false);
    expect(isAgentAccountsResponse({ profiles: [{ ...AGENT_VIEW, messages: { pickerLabel: 'p' } }], accounts: [] })).toBe(false);
  });

  it('is composed after the gateway list by the one reader, and sign-out offers every row but those of the agent kind', async () => {
    const asked: AgentChecking[] = [];
    const reader = createAccountListReader({
      gateway: (use) => use({ [GATEWAY_ACCOUNTS]: async () => ({ profiles: [CHATGPT], accounts: [account({ label: 'work' })] }) }),
      agents: async (checking) => {
        asked.push(checking);
        return { profiles: [AGENT_VIEW], accounts: checking.kind === 'none' ? [] : [AGENT_ROW] };
      },
    });
    const listed = await reader.accounts({ kind: 'all' });
    expect(listed.profiles.map((profile) => profile.id)).toEqual(['chatgpt', 'test-agent']);
    expect(listed.accounts.map((row) => row.label)).toEqual(['work', 'test-agent']);
    expect(signOutAccounts(listed).map((choice) => choice.account.label)).toEqual(['work']);
    expect((await reader.accounts({ kind: 'visit', checked: listed })).accounts.map((row) => row.label)).toEqual(['work', 'test-agent']);
    expect((await reader.accounts({ kind: 'none' })).accounts.map((row) => row.label)).toEqual(['work']);
    expect(asked).toEqual([{ kind: 'all' }, { kind: 'none' }]);
  });
});
