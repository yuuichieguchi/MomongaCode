import { describe, expect, it } from 'vitest';
import { AGY_COMMANDS, agyConfigOptions } from '@momonga/testkit/fake-acp-agent';
import { agentSessionOverrides } from './agent-session-support.ts';
import { startService } from './helpers.ts';

describe('the session view of a session whose model is run by an agent program', () => {
  it('has no agent field in a session of an own model', async () => {
    const env = await startService();
    const session = await env.createSession();
    const response = await env.http('GET', `/v1/sessions/${session.id}`);
    expect(response.json.session.agent).toBeUndefined();
  });

  it('carries the facts of the check of its profile until the session reports its own, fact by fact, with the pending mode beside them', async () => {
    const support = agentSessionOverrides({ checked: { mode: 'default', configOptions: agyConfigOptions({}) } });
    const env = await startService(support.overrides);
    const session = await env.createSession();
    expect((await env.http('GET', `/v1/sessions/${session.id}`)).json.session.agent).toEqual({ mode: 'default', configOptions: agyConfigOptions({}) });
    env.store.recordAgentSessionEvent(session.id, { type: 'agent.state', fact: 'mode', mode: 'plan' });
    env.store.recordAgentSessionEvent(session.id, { type: 'agent.state', fact: 'commands', commands: AGY_COMMANDS.map((command) => ({ name: String(command['name']), description: String(command['description']) })) });
    env.store.setAgentMode(session.id, 'accept-edits');
    const agent = (await env.http('GET', `/v1/sessions/${session.id}`)).json.session.agent;
    expect(agent.mode).toBe('plan');
    expect(agent.pendingMode).toBe('accept-edits');
    expect(agent.configOptions).toEqual(agyConfigOptions({}));
    expect(agent.commands.map((command: { name: string }) => command.name)).toContain('compact');
  });
});
