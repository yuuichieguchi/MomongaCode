import { describe, expect, it } from 'vitest';
import { pollUntil } from '@momonga/testkit';
import { AGY_INITIALIZE_RESULT, agyCancelTurn, agyCommandCompleted, agyEndTurn, agyInitializeReaction, agyNewSessionReaction, agyRunCommand, agySteerTurn, agyTextChunk, agyUsageUpdate, sessionUpdate } from '@momonga/testkit/fake-acp-agent';
import type { InstalledFakeAcpAgent } from '@momonga/testkit/fake-acp-agent';
import { SIGN_IN_REQUIRED_CODE } from '@momonga/protocol';
import { AGENT_CALL_CLOSED_OUTPUT, AGENT_FAILURE_CODE, AGENT_INTERRUPTED_CODE, AGENT_TURN_INTERRUPTED } from '../../src/acp-agent/texts.ts';
import { imageInputUnsupportedText } from '../../src/model-capabilities.ts';
import { START_MS, createdRun } from './harness.ts';
import { AGENT_SESSION, PROFILE, agentEnv, receivedMethods, scriptOf, turnScript, SIGNED_IN_START } from './agent-run-support.ts';

const USAGE = { inputTokens: 120, outputTokens: 30, cachedReadTokens: 10, cachedWriteTokens: 0, thoughtTokens: 5, totalTokens: 150 };

const promptSeen = (agent: InstalledFakeAcpAgent): boolean => receivedMethods(agent).some((methods) => methods.includes('session/prompt'));

const whenPrompted = (agent: InstalledFakeAcpAgent): Promise<void> => pollUntil(() => promptSeen(agent), { description: 'the fake agent received session/prompt', boundMs: 30_000 });

const runToEnd = async (setup: Awaited<ReturnType<typeof agentEnv>>, input = 'Say hello') => {
  const run = await setup.env.enqueue(input);
  await setup.env.settled(setup.env.runOnce(setup.worker), 'the agent run');
  await setup.sessions.stopped(setup.env.run(run.id).sessionId);
  return { run, ended: setup.env.run(run.id), events: setup.env.events(run.id) };
};

describe('an agent run, the driver of one turn', () => {
  it('a turn that ends with end_turn completes the run: its pins name the kind and the profile, the request is recorded as sent, the answer and agy usage are recorded, and the process is stopped when nothing holds the session', async (context) => {
    const setup = await agentEnv(context, [
      turnScript([{ steps: [agyTextChunk(AGENT_SESSION, 'agent_message_chunk', 'Hello '), agyTextChunk(AGENT_SESSION, 'agent_message_chunk', 'there'), agyUsageUpdate(AGENT_SESSION, 4000)], answer: agyEndTurn(USAGE) }]),
    ]);
    const { ended, events } = await runToEnd(setup);
    expect(ended.status).toBe('COMPLETED');
    const started = events.find((event) => event.type === 'run.started');
    expect(started?.type === 'run.started' ? started.pins : undefined).toMatchObject({ model: 'fm', outputKind: 'conversation', profile: PROFILE });
    const requested = events.find((event) => event.type === 'model.requested');
    expect(requested?.type === 'model.requested' ? requested.body : undefined).toEqual({ model: 'fm', prompt: [{ type: 'text', text: 'Say hello' }] });
    const responded = events.find((event) => event.type === 'model.responded');
    expect(responded?.type === 'model.responded' ? responded.response : undefined).toMatchObject({
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello there' }] }],
      usage: { input_tokens: 120, output_tokens: 30, total_tokens: 150, input_tokens_details: { cached_tokens: 10 }, output_tokens_details: { reasoning_tokens: 5 } },
      momonga: { unpriced: { code: 'plan' } },
    });
    expect(events.filter((event) => event.type === 'usage.updated')).toMatchObject([{ totalTokens: 150 }]);
    expect(events.map((event) => event.type).filter((type) => type === 'run.started' || type === 'model.requested' || type === 'model.responded')).toEqual(['run.started', 'model.requested', 'model.responded']);
    expect(setup.env.store.readAgentState(ended.sessionId).usage).toEqual({ used: 4000, size: 1_048_576 });
    expect(setup.env.store.readAgentSession(ended.sessionId)).toEqual({ profile: PROFILE, agentSessionId: AGENT_SESSION, throughRunId: ended.id });
    expect(receivedMethods(setup.agent)).toEqual([['initialize', 'session/new', 'session/prompt', 'session/close']]);
    expect(setup.warnings).toEqual([]);
  });

  it('a program that is not on the plan-command path ends the run FAILED sign_in_required with the plan, saying the install text of the profile', async (context) => {
    const setup = await agentEnv(context, [turnScript([])], { searchPath: '' });
    const { ended } = await runToEnd(setup);
    expect(ended.status).toBe('FAILED');
    expect(ended.error).toEqual({ code: SIGN_IN_REQUIRED_CODE, message: 'Install agy.', plan: { profile: PROFILE } });
    expect(setup.agent.launches()).toEqual([]);
  });

  it('a signed-out agent ends the run FAILED sign_in_required with the sign-in text of the profile, and the process is stopped', async (context) => {
    const setup = await agentEnv(context, [scriptOf({ initialize: SIGNED_IN_START.initialize, 'session/new': [{ answer: { error: { code: -32_000, message: 'Authentication required' } } }] })]);
    const { ended } = await runToEnd(setup);
    expect(ended.error).toEqual({ code: SIGN_IN_REQUIRED_CODE, message: 'Sign in with agy.', plan: { profile: PROFILE } });
    expect(receivedMethods(setup.agent)).toEqual([['initialize', 'session/new']]);
  });

  it('a refusal of the prompt ends the run FAILED with the code of a failure of the Claude Code plan program and the message of the agent as it is', async (context) => {
    const setup = await agentEnv(context, [turnScript([{ answer: { error: { code: -32_603, message: 'quota exhausted for today' } } }])]);
    const { ended } = await runToEnd(setup);
    expect(ended.status).toBe('FAILED');
    expect(ended.error).toEqual({ code: AGENT_FAILURE_CODE, message: 'quota exhausted for today' });
  });

  for (const [stopReason, expected] of [
    ['max_tokens', 'max_tokens'],
    ['max_turn_requests', 'max_steps'],
    ['refusal', 'refusal'],
  ] as const) {
    it(`the stop reason ${stopReason} stops the run with ${expected}, after the response is recorded with the usage`, async (context) => {
      const setup = await agentEnv(context, [turnScript([{ answer: { result: { stopReason, usage: USAGE } } }])]);
      const { ended, events } = await runToEnd(setup);
      expect(ended.status).toBe('STOPPED');
      expect(ended.stopReason).toBe(expected);
      expect(events.some((event) => event.type === 'model.responded')).toBe(true);
    });
  }

  it('agy answering cancelled without being asked ends the run CANCELLED as every cancelled run, with the response recorded and no new text', async (context) => {
    const setup = await agentEnv(context, [turnScript([{ answer: { result: { stopReason: 'cancelled', usage: USAGE } } }])]);
    const { ended, events } = await runToEnd(setup);
    expect(ended.error).toBeUndefined();
    expect(ended.status).toBe('CANCELLED');
    expect(events.some((event) => event.type === 'model.responded')).toBe(true);
  });

  it('a call of the agent still open when the turn ends is closed by the driver before the response, failed, with the text of an open call; the call row stays one of the agent', async (context) => {
    const call = agyRunCommand({ toolCallId: 'call-1', commandLine: 'sleep 100', toolSummary: 'sleep' });
    const setup = await agentEnv(context, [turnScript([{ steps: [call.call(AGENT_SESSION, 'in_progress')], answer: agyEndTurn(USAGE) }])]);
    const { ended, events } = await runToEnd(setup);
    expect(ended.status).toBe('COMPLETED');
    const types = events.map((event) => event.type);
    const closed = events.find((event) => event.type === 'agent.tool.completed');
    expect(closed).toMatchObject({ type: 'agent.tool.completed', callId: 'call-1', status: 'failed', output: AGENT_CALL_CLOSED_OUTPUT });
    expect(types.indexOf('agent.tool.completed')).toBeLessThan(types.indexOf('model.responded'));
    expect(setup.env.fold(ended.id).agentCalls).toEqual({ 'call-1': 'ended' });
  });

  it('a call that agy ended itself is not closed a second time', async (context) => {
    const call = agyRunCommand({ toolCallId: 'call-2', commandLine: 'echo ok', toolSummary: 'echo' });
    const setup = await agentEnv(context, [turnScript([{ steps: [call.call(AGENT_SESSION, 'in_progress'), call.update(AGENT_SESSION, 'completed', agyCommandCompleted('ok', 0))], answer: agyEndTurn(USAGE) }])]);
    const { events } = await runToEnd(setup);
    expect(events.filter((event) => event.type === 'agent.tool.completed')).toHaveLength(1);
  });

  it('an update of an unknown call is dropped with a notice in the run during a turn', async (context) => {
    const setup = await agentEnv(context, [turnScript([{ steps: [sessionUpdate(AGENT_SESSION, { sessionUpdate: 'tool_call_update', toolCallId: 'ghost', status: 'completed' })], answer: agyEndTurn(USAGE) }])]);
    const { events } = await runToEnd(setup);
    expect(events.filter((event) => event.type === 'notice')).toMatchObject([{ level: 'warning', message: expect.stringContaining('dropped as malformed') }]);
  });

  it('Esc during a turn sends session/cancel and ends the run CANCELLED once the agent answers cancelled, with the response recorded and the call rows closed', async (context) => {
    const call = agyRunCommand({ toolCallId: 'call-c', commandLine: 'sleep 100', toolSummary: 'sleep' });
    const setup = await agentEnv(context, [turnScript([agyCancelTurn({ sessionId: AGENT_SESSION, before: [call.call(AGENT_SESSION, 'in_progress')], used: 10, usage: USAGE, boundMs: 20_000 })])]);
    const run = await setup.env.enqueue('Count slowly');
    const running = setup.env.runOnce(setup.worker);
    await whenPrompted(setup.agent);
    await setup.env.cancel(run.id);
    await setup.env.timers.advanceAsync(250);
    await running;
    await setup.sessions.stopped(setup.env.run(run.id).sessionId);
    expect(setup.env.run(run.id).status).toBe('CANCELLED');
    expect(receivedMethods(setup.agent)[0]).toEqual(['initialize', 'session/new', 'session/prompt', 'session/cancel', 'session/close']);
    const types = setup.env.events(run.id).map((event) => event.type);
    expect(types.indexOf('agent.tool.completed')).toBeLessThan(types.indexOf('model.responded'));
  });

  it('an agent that never answers cancel is stopped at the settle limit and the run ends CANCELLED', async (context) => {
    const setup = await agentEnv(context, [turnScript([{ steps: [{ kind: 'delay', ms: 60_000 }], answer: agyEndTurn(USAGE) }])]);
    const run = await setup.env.enqueue('Hang');
    const running = setup.env.runOnce(setup.worker);
    await whenPrompted(setup.agent);
    await setup.env.cancel(run.id);
    await setup.env.settled(running, 'the cancelled agent run whose agent never answers');
    expect(setup.env.run(run.id).status).toBe('CANCELLED');
    expect(receivedMethods(setup.agent)[0]).toEqual(['initialize', 'session/new', 'session/prompt', 'session/cancel']);
    expect(setup.sessions.live(setup.env.run(run.id).sessionId)).toBeUndefined();
    expect(setup.warnings).toEqual([]);
  });

  it('the run deadline in the middle of a turn cancels the turn and stops the run with timeout', async (context) => {
    const setup = await agentEnv(context, [turnScript([agyCancelTurn({ sessionId: AGENT_SESSION, before: [], used: 1, usage: USAGE, boundMs: 20_000 })])]);
    const run = await setup.env.enqueue('Take long', { deadlineAt: START_MS + 5000 });
    const running = setup.env.runOnce(setup.worker);
    await whenPrompted(setup.agent);
    await setup.env.settled(running, 'the agent run that reaches its deadline', 10_000);
    expect(setup.env.run(run.id).status).toBe('STOPPED');
    expect(setup.env.run(run.id).stopReason).toBe('timeout');
    expect(receivedMethods(setup.agent)[0]).toContain('session/cancel');
  });

  it('a steer message sent while the turn streams is a second prompt on the same session; the first request ending without usage is not the end of the turn, and the run completes once with the usage of the second', async (context) => {
    const setup = await agentEnv(context, [turnScript([agySteerTurn({ sessionId: AGENT_SESSION, before: [agyTextChunk(AGENT_SESSION, 'agent_message_chunk', 'one ')], after: [agyTextChunk(AGENT_SESSION, 'agent_message_chunk', 'steered')], usage: USAGE, boundMs: 20_000 })])]);
    const run = await setup.env.enqueue('Count');
    const running = setup.env.runOnce(setup.worker);
    await whenPrompted(setup.agent);
    await setup.env.store.inbox.add(run.sessionId, { delivery: 'steer', text: 'and steer', run: { timeoutMs: 60_000, limits: {}, pins: {} } });
    setup.notifier.wakeAll();
    await setup.env.settled(running, 'the steered agent run');
    expect(setup.env.run(run.id).status).toBe('COMPLETED');
    expect(setup.env.events(run.id).filter((event) => event.type === 'model.responded')).toHaveLength(1);
    expect(setup.env.events(run.id).filter((event) => event.type === 'usage.updated')).toMatchObject([{ totalTokens: 150 }]);
    expect(receivedMethods(setup.agent)[0]).toEqual(['initialize', 'session/new', 'session/prompt', 'session/prompt', 'session/close']);
  });

  it('a process that exits in the middle of a turn ends the run FAILED with its exit code, closes the open call, and sends no second prompt', async (context) => {
    const call = agyRunCommand({ toolCallId: 'call-x', commandLine: 'true', toolSummary: 'true' });
    const setup = await agentEnv(context, [turnScript([{ steps: [call.call(AGENT_SESSION, 'in_progress'), { kind: 'exit', code: 3 }], answer: agyEndTurn(USAGE) }])]);
    const { ended, events } = await runToEnd(setup);
    expect(ended.status).toBe('FAILED');
    expect(ended.error).toEqual({ code: AGENT_FAILURE_CODE, message: 'agy exited with code 3' });
    expect(events.find((event) => event.type === 'agent.tool.completed')).toMatchObject({ callId: 'call-x', status: 'failed', output: AGENT_CALL_CLOSED_OUTPUT });
    expect(receivedMethods(setup.agent)).toEqual([['initialize', 'session/new', 'session/prompt']]);
  });

  it('a run found in flight with no turn in the registry is not sent again: its calls are closed, it ends FAILED agent_interrupted, and no agent program starts', async (context) => {
    const setup = await agentEnv(context, [turnScript([{ answer: agyEndTurn(USAGE) }])]);
    const run = await setup.env.enqueue('Was in flight');
    await setup.env.seed(
      run.id,
      [
        { type: 'run.started', attempt: 1, now: START_MS, pins: { model: 'fm', outputKind: 'conversation', profile: PROFILE }, mode: 'manual' },
        { type: 'model.requested', step: 1, attempt: 1, digest: 'd', body: { model: 'fm', prompt: [] } },
        { type: 'agent.tool.call', callId: 'call-lost', title: 'sleep', kind: 'execute' },
        { type: 'agent.tool.started', callId: 'call-lost' },
      ],
      'crash',
    );
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the reclaimed agent run');
    const ended = setup.env.run(run.id);
    expect(ended.status).toBe('FAILED');
    expect(ended.error).toEqual({ code: AGENT_INTERRUPTED_CODE, message: AGENT_TURN_INTERRUPTED });
    expect(setup.env.events(run.id).find((event) => event.type === 'agent.tool.completed')).toMatchObject({ callId: 'call-lost', status: 'failed', output: AGENT_CALL_CLOSED_OUTPUT });
    expect(setup.agent.launches()).toEqual([]);
  });

  it('an agent run has no spend before its prompt, whatever its limit: the smallest token limit runs the turn and the driver reads no tree spend (OQ12: spend is known only from the answer, recorded at turn end)', async (context) => {
    const setup = await agentEnv(context, [turnScript([{ answer: agyEndTurn(USAGE) }])]);
    const run = await setup.env.enqueue('Smallest budget', { limits: { maxTotalTokens: 1 } });
    expect(setup.env.store.treeSpend(run.id).totalTokens).toBe(0);
    const reads: string[] = [];
    const watched = setup.env.worker('w-spent', { agentSessions: setup.sessions, store: { ...setup.env.store, treeSpend: (runId: string) => (reads.push(runId), setup.env.store.treeSpend(runId)) } });
    await setup.env.settled(setup.env.runOnce(watched), 'the agent run with the smallest budget');
    expect(setup.env.run(run.id).status).toBe('COMPLETED');
    expect(reads).toEqual([]);
  });

  it('takes held SessionStart outcomes and pending context without halting or injecting context into an agent run (OQ13)', async (context) => {
    const setup = await agentEnv(context, [turnScript([{ steps: [agyTextChunk(AGENT_SESSION, 'agent_message_chunk', 'ok')], answer: agyEndTurn(USAGE) }])]);
    setup.env.store.sessionFacts.holdStartOutcome(setup.env.session.id, 'c-start', {
      context: 'should not inject',
      halt: { reason: 'should not halt' },
      execution: { hookEvent: 'SessionStart', command: 'check.sh', durationMs: 5, exitCode: 0, outcome: 'success' },
    });
    setup.env.store.sessionFacts.addPendingContext(setup.env.session.id, { event: 'Notification', text: 'pending notice' });
    const { ended, events } = await runToEnd(setup, 'Proceed anyway');
    expect(ended.status).toBe('COMPLETED');
    expect(events.some((event) => event.type === 'hook.completed')).toBe(true);
    expect(events.some((event) => JSON.stringify(event).includes('should not inject') || JSON.stringify(event).includes('pending notice'))).toBe(false);
  });

  it('honours user cancel or run deadline even when the agent exits or refuses after session/cancel', async (context) => {
    const exitOnCancel = turnScript([{ steps: [{ kind: 'wait', for: 'cancel', boundMs: 20_000 }, { kind: 'exit', code: 1 }], answer: agyEndTurn(USAGE) }]);
    const refuseOnTimeout = turnScript([{ steps: [{ kind: 'wait', for: 'cancel', boundMs: 20_000 }], answer: { error: { code: -32_800, message: 'cancelled with error' } } }]);
    const cancelSetup = await agentEnv(context, [exitOnCancel]);
    const cancelRun = await cancelSetup.env.enqueue('Cancel exit');
    const canceling = cancelSetup.env.runOnce(cancelSetup.worker);
    await whenPrompted(cancelSetup.agent);
    await cancelSetup.env.cancel(cancelRun.id);
    await cancelSetup.env.settled(canceling, 'the cancelled run whose agent exits');
    expect(cancelSetup.env.run(cancelRun.id).status).toBe('CANCELLED');

    const timeoutSetup = await agentEnv(context, [refuseOnTimeout]);
    const timeoutRun = await timeoutSetup.env.enqueue('Timeout refuse', { deadlineAt: START_MS + 5000 });
    const timingOut = timeoutSetup.env.runOnce(timeoutSetup.worker);
    await whenPrompted(timeoutSetup.agent);
    await timeoutSetup.env.timers.advanceAsync(5000);
    await timingOut;
    await timeoutSetup.sessions.stopped(timeoutRun.sessionId);
    expect(timeoutSetup.env.run(timeoutRun.id).status).toBe('STOPPED');
    expect(timeoutSetup.env.run(timeoutRun.id).stopReason).toBe('timeout');
  });

  it('drops images from a steering message when the agent does not declare image support, and records the unsupported notice', async (context) => {
    const noImageInit = {
      answer: {
        result: {
          ...AGY_INITIALIZE_RESULT,
          agentCapabilities: { ...(AGY_INITIALIZE_RESULT['agentCapabilities'] as Record<string, unknown>), promptCapabilities: { image: false, audio: false, embeddedContext: true } },
        },
      },
    };
    const script = scriptOf({
      initialize: [noImageInit],
      'session/new': [agyNewSessionReaction(AGENT_SESSION)],
      'session/prompt': [agySteerTurn({ sessionId: AGENT_SESSION, before: [], after: [agyTextChunk(AGENT_SESSION, 'agent_message_chunk', 'steered')], usage: USAGE, boundMs: 20_000 })],
      'session/close': [{ answer: { result: {} } }],
    });
    const setup = await agentEnv(context, [script]);
    const run = await setup.env.enqueue('Start');
    const running = setup.env.runOnce(setup.worker);
    await whenPrompted(setup.agent);
    await setup.env.store.inbox.add(run.sessionId, {
      delivery: 'steer',
      text: 'look at this',
      images: [{ data: 'AA==', mediaType: 'image/png' }],
      run: { timeoutMs: 60_000, limits: {}, pins: {} },
    });
    setup.notifier.wakeAll();
    await setup.env.settled(running, 'the steered run without image capability');
    expect(setup.env.run(run.id).status).toBe('COMPLETED');
    const sentPrompts = (setup.agent.launches()[0]?.wire ?? [])
      .filter((entry) => entry.direction === 'received' && entry.message['method'] === 'session/prompt')
      .map((entry) => ((entry.message['params'] as { prompt?: unknown[] }).prompt ?? []));
    expect(sentPrompts.flat().some((block) => typeof block === 'object' && block !== null && (block as { type?: unknown }).type === 'image')).toBe(false);
    expect(setup.env.events(run.id).filter((event) => event.type === 'notice')).toMatchObject([{ level: 'warning', message: imageInputUnsupportedText('fm') }]);
  });

  it('skips sending an empty prompt when an image-only steering message has its images dropped', async (context) => {
    const noImageInit = {
      answer: {
        result: {
          ...AGY_INITIALIZE_RESULT,
          agentCapabilities: { ...(AGY_INITIALIZE_RESULT['agentCapabilities'] as Record<string, unknown>), promptCapabilities: { image: false, audio: false, embeddedContext: true } },
        },
      },
    };
    const script = scriptOf({
      initialize: [noImageInit],
      'session/new': [agyNewSessionReaction(AGENT_SESSION)],
      'session/prompt': [agySteerTurn({ sessionId: AGENT_SESSION, before: [], after: [agyTextChunk(AGENT_SESSION, 'agent_message_chunk', 'done')], usage: USAGE, boundMs: 20_000 })],
      'session/close': [{ answer: { result: {} } }],
    });
    const setup = await agentEnv(context, [script]);
    const run = await setup.env.enqueue('Start');
    const running = setup.env.runOnce(setup.worker);
    await whenPrompted(setup.agent);
    await setup.env.store.inbox.add(run.sessionId, { delivery: 'steer', text: '', images: [{ data: 'AA==', mediaType: 'image/png' }], run: { timeoutMs: 60_000, limits: {}, pins: {} } });
    setup.notifier.wakeAll();
    await pollUntil(() => setup.env.events(run.id).some((event) => event.type === 'notice'), { description: 'the unsupported image notice of the image-only steer', boundMs: 30_000 });
    expect(receivedMethods(setup.agent)).toEqual([['initialize', 'session/new', 'session/prompt']]);
    await setup.env.store.inbox.add(run.sessionId, { delivery: 'steer', text: 'finish', run: { timeoutMs: 60_000, limits: {}, pins: {} } });
    setup.notifier.wakeAll();
    await setup.env.settled(running, 'image-only steer dropped cleanly');
    expect(setup.env.run(run.id).status).toBe('COMPLETED');
    expect(receivedMethods(setup.agent)[0]).toEqual(['initialize', 'session/new', 'session/prompt', 'session/prompt', 'session/close']);
    expect(setup.env.events(run.id).filter((event) => event.type === 'notice')).toMatchObject([{ level: 'warning', message: imageInputUnsupportedText('fm') }]);
  });

  it('records agent.session on the next reused run when the first run failed pre-prompt on a held live agent', async (context) => {
    const noImageInit = {
      answer: {
        result: {
          ...AGY_INITIALIZE_RESULT,
          agentCapabilities: { ...(AGY_INITIALIZE_RESULT['agentCapabilities'] as Record<string, unknown>), promptCapabilities: { image: false, audio: false, embeddedContext: true } },
        },
      },
    };
    const setup = await agentEnv(context, [scriptOf({ initialize: [noImageInit], 'session/new': [agyNewSessionReaction(AGENT_SESSION)], 'session/prompt': [{ steps: [{ kind: 'exit', code: 2 }], answer: agyEndTurn(USAGE) }] })]);
    setup.held.value = true;
    const failedRun = createdRun(
      await setup.env.store.createRunAndEnqueue(setup.env.session.id, {
        input: 'First with image',
        images: [{ data: 'AA==', mediaType: 'image/png' }],
        timeoutMs: 60_000,
        limits: {},
        pins: {},
        history: 'inherit',
      }),
    );
    await setup.env.settled(setup.env.runOnce(setup.worker), 'first run failing pre-prompt');
    expect(setup.env.run(failedRun.id).status).toBe('FAILED');
    expect(setup.env.store.readAgentSession(failedRun.sessionId)).toBeUndefined();

    const reusedRun = await setup.env.enqueue('Second prompt');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'reused run crashing mid-turn');
    expect(setup.env.run(reusedRun.id).status).toBe('FAILED');
    expect(setup.env.store.readAgentSession(reusedRun.sessionId)).toEqual({ profile: 'antigravity-test', agentSessionId: AGENT_SESSION, throughRunId: reusedRun.id });
  });

  it('keeps the initial turn open and records a warning if a steering prompt is refused while the first prompt is active', async (context) => {
    const setup = await agentEnv(context, [
      turnScript([
        {
          steps: [agyTextChunk(AGENT_SESSION, 'agent_message_chunk', 'first '), { kind: 'wait', for: 'steer', boundMs: 20_000 }, agyTextChunk(AGENT_SESSION, 'agent_message_chunk', 'finished')],
          answer: agyEndTurn(USAGE),
          onSteer: { error: { code: -32_000, message: 'steer rejected' } },
        },
      ]),
    ]);
    const run = await setup.env.enqueue('Initial');
    const running = setup.env.runOnce(setup.worker);
    await whenPrompted(setup.agent);
    await setup.env.store.inbox.add(run.sessionId, { delivery: 'steer', text: 'extra steer', run: { timeoutMs: 60_000, limits: {}, pins: {} } });
    setup.notifier.wakeAll();
    await setup.env.settled(running, 'run where steer refuses out of order');
    expect(setup.env.run(run.id).status).toBe('COMPLETED');
    expect(setup.env.events(run.id).filter((event) => event.type === 'notice')).toMatchObject([{ level: 'warning', message: 'steer rejected' }]);
  });

  it('honours timeout over a racing stopReason when the deadline fires before the agent answers', async (context) => {
    const setup = await agentEnv(context, [
      turnScript([{ steps: [{ kind: 'wait', for: 'cancel', boundMs: 20_000 }], answer: { result: { stopReason: 'max_tokens', usage: USAGE } } }]),
    ]);
    const run = await setup.env.enqueue('Race timeout', { deadlineAt: START_MS + 5000 });
    const running = setup.env.runOnce(setup.worker);
    await whenPrompted(setup.agent);
    await setup.env.timers.advanceAsync(5000);
    await setup.env.settled(running, 'timeout racing max_tokens');
    expect(setup.env.run(run.id).status).toBe('STOPPED');
    expect(setup.env.run(run.id).stopReason).toBe('timeout');
  });
});
