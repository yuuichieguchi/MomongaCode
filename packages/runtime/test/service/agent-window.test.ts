import { describe, expect, it } from 'vitest';
import { startService } from './helpers.ts';

const usage = (used: number, size: number) => ({ type: 'agent.state' as const, fact: 'usage' as const, used, size });
const through = (profile: string) => ({ type: 'agent.session' as const, profile, agentSessionId: `s-${profile}`, throughRunId: 'r' });

describe('the window an agent last reported is read by profile, by one reader', () => {
  it('is the latest usage size of the sessions whose latest agent session is of that profile, whatever session reported it', async () => {
    const env = await startService();
    const a = await env.createSession();
    const b = await env.createSession();
    const c = await env.createSession();
    env.store.recordAgentSessionEvent(a.id, through('p'));
    env.store.recordAgentSessionEvent(a.id, usage(10, 1000));
    env.store.recordAgentSessionEvent(c.id, through('q'));
    env.store.recordAgentSessionEvent(c.id, usage(10, 5));
    expect(env.store.readAgentWindow('p')).toBe(1000);
    env.store.recordAgentSessionEvent(b.id, through('p'));
    env.store.recordAgentSessionEvent(b.id, usage(20, 2000));
    expect(env.store.readAgentWindow('p')).toBe(2000);
    expect(env.store.readAgentWindow('q')).toBe(5);
    expect(env.store.readAgentWindow('none')).toBeUndefined();
  });

  it('each usage fact belongs to the profile of the agent session before it: a session that moved to another profile keeps its window for the first and has none yet for the second', async () => {
    const env = await startService();
    const a = await env.createSession();
    env.store.recordAgentSessionEvent(a.id, through('p'));
    env.store.recordAgentSessionEvent(a.id, usage(1, 999));
    env.store.recordAgentSessionEvent(a.id, through('q'));
    expect(env.store.readAgentWindow('p')).toBe(999);
    expect(env.store.readAgentWindow('q')).toBeUndefined();
    env.store.recordAgentSessionEvent(a.id, usage(2, 777));
    expect(env.store.readAgentWindow('q')).toBe(777);
    expect(env.store.readAgentWindow('p')).toBe(999);
  });
});
