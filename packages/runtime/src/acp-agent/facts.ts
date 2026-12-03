import { isRecord } from '@momonga/foundation';
import { agentStateFactOf, agentStateOfFacts } from '@momonga/protocol';
import type { AgentStateFact, AgentStateView } from '@momonga/protocol';
import { mapAgentUpdate } from './updates.ts';

export const openedFactsOf = (result: unknown): AgentStateFact[] => {
  if (!isRecord(result)) return [];
  const modes = result['modes'];
  const current = isRecord(modes) ? modes['currentModeId'] : undefined;
  return [
    ...(result['configOptions'] === undefined ? [] : [agentStateFactOf({ fact: 'configOptions', configOptions: result['configOptions'] })]),
    ...(current === undefined ? [] : [agentStateFactOf({ fact: 'mode', mode: current })]),
  ].flatMap((fact) => (fact === undefined ? [] : [fact]));
};

const updateFactsOf = (params: unknown): AgentStateFact[] =>
  mapAgentUpdate(params, { phase: 'live', position: { step: 0, attempt: 0 }, stageOf: () => undefined }).flatMap((effect) => {
    if (effect.kind !== 'session') return [];
    const fact = agentStateFactOf(effect.payload);
    return fact === undefined ? [] : [fact];
  });

export const reportedStateOf = (reported: readonly unknown[]): AgentStateView =>
  agentStateOfFacts(reported.flatMap((entry) => (isRecord(entry) && 'update' in entry ? updateFactsOf(entry) : openedFactsOf(entry))));
