import { RequestError } from '@agentclientprotocol/sdk';
import type { SessionConfigOption } from '@agentclientprotocol/sdk';
import { agentChoicesOf, agentModeOf } from '@momonga/protocol';
import type { AgentSessionView } from '@momonga/protocol';

export const AGENT_MODE_CONFIG_ID = 'mode';

export const agentModeOptionsOf = (agent: AgentSessionView | undefined): SessionConfigOption[] => {
  const choices = agent === undefined ? undefined : agentChoicesOf(agent, 'mode');
  if (agent === undefined || choices === undefined) return [];
  const current = agentModeOf(agent) ?? choices.options[0]?.value ?? '';
  return [
    {
      id: AGENT_MODE_CONFIG_ID,
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: current,
      options: choices.options.map((choice) => ({ value: choice.value, name: choice.name, ...(choice.description === undefined ? {} : { description: choice.description }) })),
    },
  ];
};

export const selectableAgentModeOf = (agent: AgentSessionView, value: unknown): string => {
  const choices = agentChoicesOf(agent, 'mode');
  const chosen = typeof value === 'string' ? choices?.options.find((choice) => choice.value === value) : undefined;
  if (chosen === undefined) {
    throw RequestError.invalidParams({ configId: AGENT_MODE_CONFIG_ID, value }, `the mode ${String(value)} is not one of the modes of the agent: ${(choices?.options ?? []).map((choice) => choice.value).join(', ')}`);
  }
  return chosen.value;
};
