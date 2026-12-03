import { describe, expect, it } from 'vitest';
import { agyCommandCompleted, agyDenied, agyPermissionTurn, agyRunCommand } from '@momonga/testkit/fake-acp-agent';
import { AGENT_SESSION, agentEnv, turnScript } from './agent-run-support.ts';

const USAGE = { inputTokens: 5, outputTokens: 5, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 10 };

describe('the teardown of the agent programs', () => {
  it('stops a program with a waiting request without the unclaimed watch withdrawing the approval: the startup pass of the next runtime is the one that requeues the run', async (context) => {
    const tool = agyRunCommand({ toolCallId: 'call-p', commandLine: 'echo ok', toolSummary: 'echo' });
    const setup = await agentEnv(context, [turnScript([agyPermissionTurn({ sessionId: AGENT_SESSION, tool, allowed: { completed: agyCommandCompleted('ok', 0), text: 'ran it' }, denied: agyDenied('no'), usage: USAGE })])]);
    const run = await setup.env.enqueue('Run it');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the first claim');
    expect(setup.env.run(run.id).status).toBe('WAITING_HUMAN');
    await setup.sessions.ended();
    expect(setup.env.run(run.id).status).toBe('WAITING_HUMAN');
    expect(setup.unclaimed).toEqual([]);
    expect(setup.warnings).toEqual([]);
    expect(await setup.env.store.pendingApprovalViews(run.id)).toHaveLength(1);
  });
});
