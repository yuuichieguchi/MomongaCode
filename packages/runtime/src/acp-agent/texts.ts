export const AGENT_FAILURE_CODE = 'upstream_error';

export const AGENT_INTERRUPTED_CODE = 'agent_interrupted';

export const AGENT_TURN_INTERRUPTED_WITH_APPROVAL = 'The turn was interrupted; the action waiting for approval was not run.';

export const AGENT_TURN_INTERRUPTED = 'The turn was interrupted before it finished. Its effect is unknown; inspect the current state before continuing.';

export { AGENT_CALL_CLOSED_OUTPUT } from '@momonga/protocol';

export const AGENT_PROGRAMS_UNAVAILABLE = 'this runtime runs no agent programs';

export const agentChoicesUnknownText = (what: 'modes' | 'thinking levels', display: string): string => `the ${what} of ${display} are not known yet, so none can be chosen; try again when the agent has reported them`;

export const unknownAgentChoiceText = (what: 'mode' | 'effort', word: string, display: string, available: readonly string[]): string => `unknown ${what} ${word} for ${display}; available: ${available.join(', ')}`;

export const agentModeForOwnModelText = (display: string): string => `${display} is not run by an agent program, so it has no agent mode`;
