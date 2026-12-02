import type { ProviderAdapter, ToolChoiceWire } from '@momonga/protocol';
import { createUpstreamClassifier } from '../shared/classify.ts';

const ACP_AGENT_LABEL = 'acp-agent';
const NO_TOOL_CHOICE: ToolChoiceWire = { forms: [], expressesRequired: false };

const unreachable = (): Error => new Error('a model that runs a whole session by itself is sent no model request');

export const createAcpAgentAdapter = (): ProviderAdapter => ({
  kind: ACP_AGENT_LABEL,
  sampling: { renders: [] },
  relaysClientBody: [],
  capabilities: async () => {
    throw unreachable();
  },
  create: async function* () {
    yield* [];
    throw unreachable();
  },
  classify: createUpstreamClassifier(ACP_AGENT_LABEL),
  toolChoiceWire: () => NO_TOOL_CHOICE,
});
