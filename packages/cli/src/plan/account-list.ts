import { agentAccountsTargetOf } from '@momonga/protocol';
import type { AgentAccountView, AgentChecking, AgentProfileView, PlanAccountView, PlanAccountsResponse, PlanAgentAccountsResponse } from '@momonga/protocol';
import { GATEWAY_ACCOUNTS, malformedAnswerText } from '../client/gateway-client.ts';
import type { GatewayClient, PlanGatewayClient } from '../client/gateway-client.ts';

export type AccountListChecking = AgentChecking | { readonly kind: 'visit'; readonly checked: PlanAccountsResponse };

export type GatewayAccountsHolder = Pick<GatewayClient, typeof GATEWAY_ACCOUNTS>;

export type AccountListSources = {
  gateway<T>(use: (gateway: GatewayAccountsHolder) => Promise<T>): Promise<T>;
  agents(checking: AgentChecking): Promise<PlanAgentAccountsResponse>;
};

export type AccountListReader = {
  accounts(checking: AccountListChecking): Promise<PlanAccountsResponse>;
  agentRow(profile: AgentProfileView, listed: PlanAccountsResponse): Promise<AgentAccountView>;
};

export type PlanClient = PlanGatewayClient & AccountListReader;

export const isAgentAccountView = (row: PlanAccountView): row is AgentAccountView =>
  (row.state === 'active' && row.models !== undefined && row.reported !== undefined) || (row.state === 'needs_sign_in' && row.cause !== undefined);

const agentPartOf = (listed: PlanAccountsResponse): PlanAgentAccountsResponse => {
  const profiles = listed.profiles.filter((profile): profile is AgentProfileView => profile.kind === 'acpAgent');
  return { profiles, accounts: listed.accounts.filter((account) => profiles.some((profile) => profile.id === account.profile)).filter(isAgentAccountView) };
};

const agentRowIn = (accounts: readonly PlanAccountView[], profile: string): AgentAccountView | undefined => accounts.filter(isAgentAccountView).find((row) => row.profile === profile);

const composed = (gateway: PlanAccountsResponse, agents: PlanAgentAccountsResponse): PlanAccountsResponse => ({
  ...gateway,
  profiles: [...gateway.profiles, ...agents.profiles],
  accounts: [...gateway.accounts, ...agents.accounts],
});

export const createAccountListReader = (sources: AccountListSources): AccountListReader => ({
  accounts: async (checking) => {
    if (checking.kind === 'visit') return composed(await sources.gateway((gateway) => gateway[GATEWAY_ACCOUNTS]()), agentPartOf(checking.checked));
    const [gateway, agents] = await Promise.all([sources.gateway((gateway) => gateway[GATEWAY_ACCOUNTS]()), sources.agents(checking)]);
    return composed(gateway, agents);
  },
  agentRow: async (profile, listed) => {
    const listedRow = agentRowIn(listed.accounts, profile.id);
    if (listedRow !== undefined) return listedRow;
    const checked = await sources.agents({ kind: 'profile', profile: profile.id });
    const checkedRow = agentRowIn(checked.accounts, profile.id);
    if (checkedRow === undefined) throw new Error(malformedAnswerText('GET', agentAccountsTargetOf({ kind: 'profile', profile: profile.id }), `the row of the checked subscription provider ${profile.id}`));
    return checkedRow;
  },
});
