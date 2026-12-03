import { describe, expect, it } from 'vitest';
import { harness, newSession } from './helpers.ts';

const modeFact = (mode: string) => ({ type: 'agent.state' as const, fact: 'mode' as const, mode });

describe('what the person chose for an agent program of a session', () => {
  it('the effort is data: any level id the agent reported is kept on the session as it was written', () => {
    const { store } = harness();
    const session = newSession(store);
    const result = store.setEffort(session.id, 'ultra-deep');
    expect(result.kind === 'ok' ? result.session.effort : undefined).toBe('ultra-deep');
    expect(store.getSession(session.id)?.effort).toBe('ultra-deep');
  });

  it('the mode chosen while the program does not run is kept on the session, and is cleared once the agent reports that mode and not before', () => {
    const { store } = harness();
    const session = newSession(store);
    expect(store.getSession(session.id)?.agentMode).toBeNull();
    const chosen = store.setAgentMode(session.id, 'plan');
    expect(chosen.kind === 'ok' ? chosen.session.agentMode : undefined).toBe('plan');
    store.recordAgentSessionEvent(session.id, modeFact('default'));
    expect(store.getSession(session.id)?.agentMode).toBe('plan');
    store.recordAgentSessionEvent(session.id, modeFact('plan'));
    expect(store.getSession(session.id)?.agentMode).toBeNull();
  });

  it('a mode reported for another session clears nothing here, and an unknown session is not found', () => {
    const { store } = harness();
    const first = newSession(store);
    const second = newSession(store, '/work/b');
    store.setAgentMode(first.id, 'plan');
    store.recordAgentSessionEvent(second.id, modeFact('plan'));
    expect(store.getSession(first.id)?.agentMode).toBe('plan');
    expect(store.setAgentMode('nope', 'plan').kind).toBe('not_found');
  });
});
