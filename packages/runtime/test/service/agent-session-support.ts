import { CONVERSATION_CAPABILITIES } from '@momonga/protocol';
import type { AgentStateView } from '@momonga/protocol';
import type { AgentProgramPort } from '@momonga/runtime';
import type { ServiceOverrides } from './helpers.ts';
import { unusedAgentSessions } from './helpers.ts';

export const AGENT_TARGET = { profile: 'agy', model: 'gemini-4-neon', program: { command: 'agy', args: [], installText: 'Install agy.', signInText: 'Sign in with agy.' } };

export type AgentSessionSupport = {
  readonly overrides: ServiceOverrides;
  readonly program: AgentProgramPort;
};

export const agentSessionOverrides = (options: { readonly checked?: AgentStateView; readonly sessions?: AgentProgramPort['sessions'] } = {}): AgentSessionSupport => {
  const program: AgentProgramPort = {
    target: async () => AGENT_TARGET,
    sessions: options.sessions ?? unusedAgentSessions,
    checkedState: (profile) => (profile === AGENT_TARGET.profile ? options.checked : undefined),
  };
  return { program, overrides: { capabilitiesOf: async () => CONVERSATION_CAPABILITIES, agentProgram: program } };
};
