import { describe, expect, it } from 'vitest';
import { pollUntil } from '@momonga/testkit';
import { AGY_PERMISSION_OPTIONS, agyAskQuestion, agyCommandCompleted, agyDenied, agyElicitationTurn, agyEndTurn, agyPermissionTurn, agyRunCommand, agyTextChunk } from '@momonga/testkit/fake-acp-agent';
import { AGENT_CALL_CLOSED_OUTPUT, AGENT_INTERRUPTED_CODE, AGENT_TURN_INTERRUPTED_WITH_APPROVAL } from '../../src/acp-agent/texts.ts';
import { AGENT_SESSION, agentEnv, receivedMethods, turnScript } from './agent-run-support.ts';
import type { AgentEnv } from './agent-run-support.ts';

const USAGE = { inputTokens: 5, outputTokens: 5, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 10 };

const command = () => agyRunCommand({ toolCallId: 'call-p', commandLine: 'echo ok', toolSummary: 'echo' });

const permissionScript = () =>
  turnScript([agyPermissionTurn({ sessionId: AGENT_SESSION, tool: command(), allowed: { completed: agyCommandCompleted('ok', 0), text: 'ran it' }, denied: agyDenied('user denied permission'), usage: USAGE })]);

const answersOfAgent = (setup: AgentEnv): string[] =>
  setup.agent.launches().flatMap((launch) =>
    launch.wire.flatMap((entry) => {
      const result = entry.direction === 'received' ? entry.message['result'] : undefined;
      const outcome = typeof result === 'object' && result !== null ? (result as Record<string, unknown>)['outcome'] : undefined;
      return typeof outcome === 'object' && outcome !== null ? [JSON.stringify(outcome)] : [];
    }),
  );

const untilWaiting = async (setup: AgentEnv, runId: string): Promise<void> => {
  await pollUntil(() => setup.env.run(runId).status === 'WAITING_HUMAN', { description: 'the run waits for a person', boundMs: 30_000 });
};

describe('a request of the agent is an approval of the person, answered only to its own request', () => {
  it('a permission request becomes an approval with exactly the options of the agent; the run waits; the option the person chose is the one the agent gets; the turn goes on in a second claim', async (context) => {
    const setup = await agentEnv(context, [permissionScript()]);
    const run = await setup.env.enqueue('Run it');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the first claim of the run that asks');
    expect(setup.env.run(run.id).status).toBe('WAITING_HUMAN');
    const [approval] = await setup.env.store.pendingApprovalViews(run.id);
    expect(approval).toMatchObject({ status: 'pending', callId: 'call-p', options: AGY_PERMISSION_OPTIONS, toolCall: { kind: 'execute', callId: 'call-p' }, kind: 'permission' });
    expect(setup.sessions.live(run.sessionId)).toBeDefined();
    const resolved = await setup.env.store.resolveApproval(approval!.id, 'allow');
    expect(resolved.kind).toBe('ok');
    expect(setup.env.run(run.id).status).toBe('QUEUED');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the second claim of the run');
    await setup.sessions.stopped(run.sessionId);
    expect(setup.env.run(run.id).status).toBe('COMPLETED');
    expect(answersOfAgent(setup)).toEqual(['{"outcome":"selected","optionId":"allow"}']);
    expect(receivedMethods(setup.agent)).toEqual([['initialize', 'session/new', 'session/prompt', 'session/close']]);
    expect(setup.env.events(run.id).filter((event) => event.type === 'model.requested')).toHaveLength(1);
  });

  it('a Deny of the person is a Deny to the agent, not the first option', async (context) => {
    const setup = await agentEnv(context, [permissionScript()]);
    const run = await setup.env.enqueue('Run it');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the first claim');
    const [approval] = await setup.env.store.pendingApprovalViews(run.id);
    await setup.env.store.resolveApproval(approval!.id, 'deny');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the second claim');
    expect(answersOfAgent(setup)).toEqual(['{"outcome":"selected","optionId":"deny"}']);
    expect(setup.env.run(run.id).status).toBe('COMPLETED');
  });

  it('the fold of a conversation run takes the approval events without a call of this build, and the approval view of the agent call carries the title, kind and input the agent reported', async (context) => {
    const setup = await agentEnv(context, [permissionScript()]);
    const run = await setup.env.enqueue('Run it');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the first claim');
    expect(setup.env.fold(run.id).pendingCalls).toEqual({});
    const [approval] = await setup.env.store.pendingApprovalViews(run.id);
    expect(approval?.toolCall).toMatchObject({ title: expect.any(String), kind: 'execute', rawInput: { CommandLine: 'echo ok' } });
  });

  it('a second delivery of the same answer sends nothing more: the answer is sent once', async (context) => {
    const setup = await agentEnv(context, [permissionScript()]);
    const run = await setup.env.enqueue('Run it');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the first claim');
    const [approval] = await setup.env.store.pendingApprovalViews(run.id);
    await setup.env.store.resolveApproval(approval!.id, 'allow');
    expect((await setup.env.store.resolveApproval(approval!.id, 'deny')).kind).toBe('approval_not_pending');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the second claim');
    expect(answersOfAgent(setup)).toEqual(['{"outcome":"selected","optionId":"allow"}']);
  });

  it('a process that exits while the run waits withdraws the approval and requeues the run; the next claim ends it FAILED agent_interrupted with the sentence of an action that was not run, and sends no prompt', async (context) => {
    const setup = await agentEnv(context, [permissionScript()]);
    const run = await setup.env.enqueue('Run it');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the first claim');
    expect(setup.env.run(run.id).status).toBe('WAITING_HUMAN');
    await setup.sessions.stop(run.sessionId);
    await setup.sessions.stopped(run.sessionId);
    setup.notifier.onCommit([{ sessionId: run.sessionId }]);
    await setup.env.store.withdrawApprovals(run.id);
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the claim after the exit');
    const ended = setup.env.run(run.id);
    expect(ended.status).toBe('FAILED');
    expect(ended.error?.code).toBe(AGENT_INTERRUPTED_CODE);
    expect(ended.error?.message).toBe(AGENT_TURN_INTERRUPTED_WITH_APPROVAL);
    expect(receivedMethods(setup.agent)).toEqual([['initialize', 'session/new', 'session/prompt']]);
    expect(setup.env.events(run.id).find((event) => event.type === 'agent.tool.completed')).toMatchObject({ callId: 'call-p', output: AGENT_CALL_CLOSED_OUTPUT });
  });

  it('a run that the store ends while it waits has its turn cancelled and its open call closed: the program is told to cancel and answers its request cancelled', async (context) => {
    const setup = await agentEnv(context, [permissionScript()]);
    const run = await setup.env.enqueue('Run it');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the first claim');
    await setup.env.cancelToEnd(run.id);
    setup.notifier.onCommit([{ sessionId: run.sessionId }]);
    await setup.sessions.stopped(run.sessionId);
    await pollUntil(() => answersOfAgent(setup).length > 0 && receivedMethods(setup.agent)[0]?.includes('session/cancel') === true, { description: 'the agent got the cancelled answer and then session/cancel', boundMs: 30_000 });
    expect(answersOfAgent(setup)).toEqual(['{"outcome":"cancelled"}']);
    expect(receivedMethods(setup.agent)[0]).toContain('session/cancel');
    const events = setup.env.events(run.id);
    const closed = events.find((event) => event.type === 'agent.tool.completed');
    const terminal = events.find((event) => event.type === 'run.status' && event.to === 'CANCELLED');
    expect(closed).toMatchObject({ callId: 'call-p', status: 'failed', output: AGENT_CALL_CLOSED_OUTPUT });
    expect(terminal).toBeDefined();
    expect(closed!.seq).toBeLessThan(terminal!.seq);
  });

  it('a request that names a call the agent never reported is refused as malformed and the run goes on', async (context) => {
    const odd = agyPermissionTurn({ sessionId: AGENT_SESSION, tool: command(), allowed: { completed: agyCommandCompleted('ok', 0), text: 'x' }, denied: agyDenied('no'), usage: USAGE });
    const steps = (odd.steps ?? []).slice(2).map((step) => (step.kind === 'request' ? { ...step, then: { ...step.then, error: [] } } : step));
    const setup = await agentEnv(context, [turnScript([{ ...odd, steps }])]);
    const run = await setup.env.enqueue('Run it');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the run with an unknown call');
    expect(setup.env.run(run.id).status).toBe('COMPLETED');
    expect(setup.env.events(run.id).filter((event) => event.type === 'notice')).toMatchObject([{ level: 'warning', message: expect.stringContaining('refused as malformed') }]);
  });

  it('an elicitation of the agent is a form of the person: a declined form is a decline to the agent', async (context) => {
    const tool = agyAskQuestion({ toolCallId: 'call-q', question: 'Which one?', options: ['one', 'two'] });
    const setup = await agentEnv(context, [turnScript([agyElicitationTurn({ sessionId: AGENT_SESSION, tool, then: { decline: [], accept: [], cancel: [] }, usage: USAGE })])]);
    const run = await setup.env.enqueue('Ask me');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the first claim of the run that asks a question');
    expect(setup.env.run(run.id).status).toBe('WAITING_HUMAN');
    const [asked] = await setup.env.store.pendingElicitationViews(run.id);
    expect(asked).toMatchObject({ callId: 'call-q', requests: [{ mode: 'form', message: 'The agent has a question.' }] });
    await untilWaiting(setup, run.id);
    await setup.env.store.resolveElicitation(asked!.id, { form: { action: 'decline' } });
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the second claim');
    expect(setup.env.run(run.id).status).toBe('COMPLETED');
    const replies = setup.agent.launches().flatMap((launch) => launch.wire.flatMap((entry) => (entry.direction === 'received' && typeof entry.message['result'] === 'object' && entry.message['result'] !== null && 'action' in entry.message['result'] ? [JSON.stringify(entry.message['result'])] : [])));
    expect(replies).toEqual(['{"action":"decline"}']);
  });

  it('a restart of the runtime: the startup pass withdraws the approval of a waiting conversation run and requeues it; its next claim ends it FAILED agent_interrupted, nothing is sent to a new program, and a second pass finds nothing', async (context) => {
    const setup = await agentEnv(context, [permissionScript()]);
    const run = await setup.env.enqueue('Run it');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the first claim');
    expect(setup.env.run(run.id).status).toBe('WAITING_HUMAN');
    await setup.sessions.ended();
    expect(await setup.env.store.requeueWaitingAgentRuns()).toEqual([run.id]);
    expect(setup.env.run(run.id).status).toBe('QUEUED');
    expect(await setup.env.store.pendingApprovalViews(run.id)).toEqual([]);
    expect(await setup.env.store.requeueWaitingAgentRuns()).toEqual([]);
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the claim after the restart');
    expect(setup.env.run(run.id).status).toBe('FAILED');
    expect(setup.env.run(run.id).error).toEqual({ code: AGENT_INTERRUPTED_CODE, message: AGENT_TURN_INTERRUPTED_WITH_APPROVAL });
    expect(setup.agent.launches()).toHaveLength(1);
  });

  it('a url elicitation request is declined directly without suspending the run (Q15)', async (context) => {
    const setup = await agentEnv(context, [
      turnScript([
        {
          steps: [
            {
              kind: 'request',
              method: 'elicitation/create',
              params: { mode: 'url', url: 'https://example.test/auth', message: 'Sign in', toolCallId: 'call-url' },
              then: { decline: [agyTextChunk(AGENT_SESSION, 'agent_message_chunk', 'declined')], accept: [], cancel: [] },
            },
          ],
          answer: agyEndTurn(USAGE),
        },
      ]),
    ]);
    const run = await setup.env.enqueue('Do something');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the run declining url elicitation');
    expect(setup.env.run(run.id).status).toBe('COMPLETED');
    const replies = setup.agent.launches().flatMap((launch) =>
      launch.wire.flatMap((entry) => (entry.direction === 'received' && typeof entry.message['result'] === 'object' && entry.message['result'] !== null && 'action' in entry.message['result'] ? [JSON.stringify(entry.message['result'])] : [])),
    );
    expect(replies).toEqual(['{"action":"decline"}']);
  });
});
