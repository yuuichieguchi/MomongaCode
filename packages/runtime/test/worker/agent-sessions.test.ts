import { spawn } from '@momonga/testkit/child-process';
import { describe, expect, it } from 'vitest';
import { ABORT_SETTLE_LIMIT_MS } from '@momonga/foundation';
import { pollUntil } from '@momonga/testkit';
import { UNTRUSTED_MESSAGE_MAX_BYTES } from '@momonga/foundation';
import { agyCloseReaction, agyInitializeReaction, agyLoadReaction, agyLoadUnknownReaction, agyNewSessionReaction, agyNewSessionResult, agyPermissionTurn, agyRunCommand, agyTextChunk, agyUsageUpdate, sessionUpdate } from '@momonga/testkit/fake-acp-agent';
import type { TurnEvent } from '../../src/acp-agent/sessions.ts';
import { AGENT_PROGRAM, AGENT_SESSION, PROFILE, agentEnv, receivedMethods, scriptOf, turnScript } from './agent-run-support.ts';

const USAGE = { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 2 };

const request = (sessionId: string, agentSessionId?: string) => ({ sessionId, profile: PROFILE, program: AGENT_PROGRAM, cwd: '/tmp', agentSessionId });

const opened = async (setup: Awaited<ReturnType<typeof agentEnv>>, sessionId: string, agentSessionId?: string) => {
  const result = await setup.sessions.open(request(sessionId, agentSessionId), new AbortController().signal);
  if (result.kind !== 'live') throw new Error(`the agent did not open: ${result.kind}`);
  return result.live;
};

describe('the agent program of a session: one process, held while something holds the session', () => {
  it('a second open of the same session reuses the live program: one launch, one generation', async (context) => {
    const setup = await agentEnv(context, [turnScript([])]);
    const first = await opened(setup, setup.env.session.id);
    const second = await opened(setup, setup.env.session.id);
    expect(second).toBe(first);
    expect(first.generation).toBe(1);
    expect(first.opening).toBe('new');
    expect(setup.agent.launches()).toHaveLength(1);
  });

  it('a program held by a client stays after the turn; when the last holder goes and the session is woken, the program is stopped with session/close and no other event', async (context) => {
    const setup = await agentEnv(context, [turnScript([])]);
    setup.held.value = true;
    await opened(setup, setup.env.session.id);
    setup.sessions.recheck(setup.env.session.id);
    expect(setup.sessions.live(setup.env.session.id)).toBeDefined();
    setup.held.value = false;
    setup.notifier.onCommit([{ sessionId: setup.env.session.id }]);
    await setup.sessions.stopped(setup.env.session.id);
    expect(setup.sessions.live(setup.env.session.id)).toBeUndefined();
    expect(receivedMethods(setup.agent)).toEqual([['initialize', 'session/new', 'session/close']]);
    expect(setup.warnings).toEqual([]);
  });

  it('a program with an open turn is not stopped by a wake even when nothing else holds the session', async (context) => {
    const setup = await agentEnv(context, [turnScript([])]);
    const live = await opened(setup, setup.env.session.id);
    live.openTurn('run-3');
    setup.notifier.onCommit([{ sessionId: setup.env.session.id }]);
    setup.sessions.recheck(setup.env.session.id);
    expect(setup.sessions.live(setup.env.session.id)).toBe(live);
    live.closeTurn();
    setup.sessions.recheck(setup.env.session.id);
    await setup.sessions.stopped(setup.env.session.id);
    expect(setup.sessions.live(setup.env.session.id)).toBeUndefined();
  });

  it('an open while the program is stopping waits for the stop and starts a second program of the next generation: the first prompt never meets the stopping process', async (context) => {
    const setup = await agentEnv(context, [turnScript([]), turnScript([])]);
    const first = await opened(setup, setup.env.session.id);
    setup.sessions.recheck(setup.env.session.id);
    const second = await opened(setup, setup.env.session.id);
    expect(second).not.toBe(first);
    expect(second.generation).toBe(2);
    expect(receivedMethods(setup.agent)).toEqual([['initialize', 'session/new', 'session/close'], ['initialize', 'session/new']]);
  });

  it('a program that exits while idle is gone: the next open starts a new one of the next generation and no second stop is attempted', async (context) => {
    const setup = await agentEnv(context, [scriptOf({ initialize: [agyInitializeReaction()], 'session/new': [{ ...agyNewSessionReaction(AGENT_SESSION), afterAnswer: [{ kind: 'exit', code: 1 }] }] }), turnScript([])]);
    setup.held.value = true;
    const first = await opened(setup, setup.env.session.id);
    await pollUntil(() => first.ended() !== undefined, { description: 'the first program ended', boundMs: 30_000 });
    await setup.sessions.stopped(setup.env.session.id);
    expect(setup.sessions.live(setup.env.session.id)).toBeUndefined();
    const again = await opened(setup, setup.env.session.id);
    expect(again.generation).toBe(2);
    expect(setup.warnings).toEqual([]);
  });

  it('a session with a known agent session is loaded, not created; the replay is dropped and only the state facts after it are recorded', async (context) => {
    const replay = [agyTextChunk(AGENT_SESSION, 'user_message_chunk', 'earlier'), agyTextChunk(AGENT_SESSION, 'agent_message_chunk', 'earlier answer')];
    const setup = await agentEnv(context, [
      scriptOf({ initialize: [agyInitializeReaction()], 'session/load': [agyLoadReaction({ sessionId: AGENT_SESSION, replay, used: 777, title: 'ignored' })], 'session/close': [agyCloseReaction()] }),
    ]);
    const session = setup.env.session.id;
    const live = await opened(setup, session, AGENT_SESSION);
    expect(live.opening).toBe('loaded');
    expect(live.agentSessionId).toBe(AGENT_SESSION);
    await pollUntil(() => setup.env.store.readAgentState(session).usage !== undefined, { description: 'the state after the load answer', boundMs: 30_000 });
    expect(setup.env.store.readAgentState(session).usage).toEqual({ used: 777, size: 1_048_576 });
    expect(setup.env.store.readSessionEvents(session, 0, 1000).filter((event) => event.type === 'notice')).toEqual([]);
    expect(receivedMethods(setup.agent)[0]).toEqual(['initialize', 'session/load']);
  });

  it("session/load answered 'Session not found' (-32002, as agy answered it when captured 2026-12-03) means agy no longer has the session: a new session of the same program, opened as reopened", async (context) => {
    const setup = await agentEnv(context, [
      scriptOf({ initialize: [agyInitializeReaction()], 'session/load': [agyLoadUnknownReaction('agy-gone')], 'session/new': [{ answer: { result: agyNewSessionResult('agy-session-fresh') } }] }),
    ]);
    const live = await opened(setup, setup.env.session.id, 'agy-gone');
    expect(live.opening).toBe('reopened');
    expect(live.agentSessionId).toBe('agy-session-fresh');
  });

  it('every other refusal of session/load is a failure with the message of the agent, and no session is created', async (context) => {
    const setup = await agentEnv(context, [
      scriptOf({ initialize: [agyInitializeReaction()], 'session/load': [{ answer: { error: { code: -32_602, message: 'the stored session is corrupt' } } }], 'session/new': [{ answer: { result: agyNewSessionResult('agy-session-fresh') } }] }),
    ]);
    const result = await setup.sessions.open(request(setup.env.session.id, 'agy-corrupt'), new AbortController().signal);
    expect(result).toEqual({ kind: 'failed', message: 'the stored session is corrupt' });
    expect(receivedMethods(setup.agent)[0]).toEqual(['initialize', 'session/load']);
  });

  it('teardown stops every program without session/close', async (context) => {
    const setup = await agentEnv(context, [turnScript([])]);
    setup.held.value = true;
    await opened(setup, setup.env.session.id);
    await setup.sessions.ended();
    expect(setup.sessions.live(setup.env.session.id)).toBeUndefined();
    expect(receivedMethods(setup.agent)).toEqual([['initialize', 'session/new']]);
    expect(setup.warnings).toEqual([]);
  });

  it('updates arriving while no turn is open: a state fact is recorded in the session, a valid history update has no run and is ignored, and an update of an unknown call is a notice of the session', async (context) => {
    const idle = [
      agyUsageUpdate(AGENT_SESSION, 5),
      agyTextChunk(AGENT_SESSION, 'agent_message_chunk', 'no run owns this'),
      sessionUpdate(AGENT_SESSION, { sessionUpdate: 'tool_call_update', toolCallId: 'ghost', status: 'completed' }),
    ];
    const setup = await agentEnv(context, [scriptOf({ initialize: [agyInitializeReaction()], 'session/new': [{ ...agyNewSessionReaction(AGENT_SESSION), afterAnswer: idle }], 'session/close': [agyCloseReaction()] })]);
    const session = setup.env.session.id;
    await opened(setup, session);
    await pollUntil(() => setup.env.store.readSessionEvents(session, 0, 1000).some((event) => event.type === 'notice'), { description: 'the notice of the session', boundMs: 30_000 });
    expect(setup.env.store.readAgentState(session).usage).toEqual({ used: 5, size: 1_048_576 });
    expect(setup.env.store.readSessionEvents(session, 0, 1000).filter((event) => event.type === 'notice')).toMatchObject([{ level: 'warning', message: expect.stringContaining('dropped as malformed') }]);
  });

  it('the updates a turn keeps while no worker holds it are bounded in bytes by the bound of untrusted agent output: over it the connection ends as for a line over that bound and the turn ends by the exit path', async (context) => {
    const chunk = 'x'.repeat(4 * 1024 * 1024);
    const steps = Array.from({ length: 5 }, () => agyTextChunk(AGENT_SESSION, 'agent_message_chunk', chunk));
    const setup = await agentEnv(context, [turnScript([{ steps, answer: { result: { stopReason: 'end_turn' } } }])]);
    const live = await opened(setup, setup.env.session.id);
    const turn = live.openTurn('run-unheld');
    turn.attached = false;
    live.registerPending({ kind: 'permission', params: {}, signal: new AbortController().signal, reply: () => undefined, refuse: () => undefined, approvalId: 'a-unheld', generation: live.generation });
    live.prompt([{ type: 'text', text: 'go' }]);
    await pollUntil(() => live.ended() !== undefined, { description: 'the connection ended over the bound', boundMs: 60_000 });
    expect(live.ended()).toMatchObject({ kind: 'failed' });
    const kept: TurnEvent[] = [];
    for (let event = turn.inbox.take(); event !== undefined; event = turn.inbox.take()) kept.push(event);
    expect(kept.at(-1)?.kind).toBe('ended');
    const keptBytes = kept.reduce((sum, event) => sum + (event.kind === 'update' ? Buffer.byteLength(JSON.stringify(event.params)) : 0), 0);
    expect(keptBytes).toBeLessThanOrEqual(UNTRUSTED_MESSAGE_MAX_BYTES + chunk.length + 1024);
    expect(keptBytes).toBeGreaterThan(UNTRUSTED_MESSAGE_MAX_BYTES - chunk.length - 1024);
    expect(setup.unclaimed).toEqual([{ sessionId: setup.env.session.id, runId: 'run-unheld', cause: expect.stringContaining('bytes of updates') }]);
  });

  it('the same updates are not bounded while a worker holds the turn: it takes them as they come', async (context) => {
    const chunk = 'x'.repeat(4 * 1024 * 1024);
    const steps = Array.from({ length: 5 }, () => agyTextChunk(AGENT_SESSION, 'agent_message_chunk', chunk));
    const setup = await agentEnv(context, [turnScript([{ steps, answer: { result: { stopReason: 'end_turn' } } }])]);
    const live = await opened(setup, setup.env.session.id);
    const turn = live.openTurn('run-held');
    live.prompt([{ type: 'text', text: 'go' }]);
    let answered = false;
    while (!answered) {
      await turn.inbox.changed();
      for (let event = turn.inbox.take(); event !== undefined; event = turn.inbox.take()) if (event.kind === 'answer') answered = true;
    }
    expect(live.ended()).toBeUndefined();
  });

  it('concurrent open during abandonTurn waits for the cancelled prompt to settle before reusing the live agent', async (context) => {
    const setup = await agentEnv(context, [
      turnScript([
        { steps: [{ kind: 'wait', for: 'cancel', boundMs: 20_000 }], answer: { result: { stopReason: 'cancelled', usage: USAGE } } },
        { steps: [agyTextChunk(AGENT_SESSION, 'agent_message_chunk', 'second')], answer: { result: { stopReason: 'end_turn', usage: USAGE } } },
      ]),
    ]);
    setup.held.value = true;
    const live = await opened(setup, setup.env.session.id);
    const turn = live.openTurn('run-abandoned');
    const start = live.prompt([{ type: 'text', text: 'first' }]);
    if (start.kind !== 'sent') throw new Error('expected prompt to send');
    turn.prompts.push(start.call);
    turn.attached = false;
    await pollUntil(() => receivedMethods(setup.agent).some((methods) => methods.includes('session/prompt')), { description: 'prompt received', boundMs: 10_000 });

    setup.sessions.recheck(setup.env.session.id);
    const reopened = await opened(setup, setup.env.session.id);
    expect(reopened).toBe(live);
    expect(live.turn()).toBeUndefined();
    const secondTurn = reopened.openTurn('run-next');
    expect(reopened.prompt([{ type: 'text', text: 'second' }]).kind).toBe('sent');
    reopened.closeTurn();
    void secondTurn;
  });

  it('stops a hung live agent after ABORT_SETTLE_LIMIT_MS during abandonTurn so the next open starts fresh', async (context) => {
    const setup = await agentEnv(context, [
      turnScript([{ steps: [{ kind: 'wait', for: 'cancel', boundMs: 20_000 }, { kind: 'delay', ms: ABORT_SETTLE_LIMIT_MS + 5_000 }], answer: { result: { stopReason: 'cancelled', usage: USAGE } } }]),
      turnScript([]),
    ]);
    setup.held.value = true;
    const live = await opened(setup, setup.env.session.id);
    const turn = live.openTurn('run-hung');
    const start = live.prompt([{ type: 'text', text: 'hang' }]);
    if (start.kind !== 'sent') throw new Error('expected prompt to send');
    turn.prompts.push(start.call);
    turn.attached = false;
    await pollUntil(() => receivedMethods(setup.agent).some((methods) => methods.includes('session/prompt')), { description: 'prompt received', boundMs: 10_000 });

    setup.sessions.recheck(setup.env.session.id);
    const opening = opened(setup, setup.env.session.id);
    await pollUntil(() => receivedMethods(setup.agent)[0]?.includes('session/cancel') === true, { description: 'cancel sent', boundMs: 10_000 });
    await setup.env.timers.advanceAsync(ABORT_SETTLE_LIMIT_MS);
    const replacement = await opening;
    expect(replacement.generation).toBe(2);
    expect(setup.agent.launches()).toHaveLength(2);
  });

  it('aborting caller signal during open unblocks promptly and stops an unheld starting agent, and ended stops starting entries', async (context) => {
    const setup = await agentEnv(context, [
      scriptOf({ initialize: [{ steps: [{ kind: 'delay', ms: 250 }], answer: agyInitializeReaction().answer }], 'session/new': [agyNewSessionReaction(AGENT_SESSION)] }),
      scriptOf({ initialize: [{ steps: [{ kind: 'delay', ms: 5_000 }], answer: agyInitializeReaction().answer }], 'session/new': [agyNewSessionReaction(AGENT_SESSION)] }),
    ]);
    const ac = new AbortController();
    const opening = setup.sessions.open(request(setup.env.session.id), ac.signal);
    await pollUntil(() => setup.agent.launches().length === 1, { description: 'first launch started', boundMs: 10_000 });
    ac.abort(new Error('caller cancelled'));
    await expect(opening).rejects.toThrow(/caller cancelled/);
    await pollUntil(() => receivedMethods(setup.agent)[0]?.includes('session/close') === true, { description: 'unheld aborted open stops', boundMs: 10_000 });
    await setup.sessions.stopped(setup.env.session.id);
    expect(setup.sessions.live(setup.env.session.id)).toBeUndefined();

    const startingOpening = setup.sessions.open(request(setup.env.session.id), new AbortController().signal);
    await pollUntil(() => setup.agent.launches().length === 2, { description: 'second launch started', boundMs: 10_000 });
    await Promise.all([setup.sessions.ended(), startingOpening]);
    expect(setup.sessions.live(setup.env.session.id)).toBeUndefined();
  });

  it('invokes unclaimedEnded only once on process exit when a detached pending request is active and clears abort listeners on clearPending/closeTurn', async (context) => {
    const cmd = agyRunCommand({ toolCallId: 'call-perm', commandLine: 'echo ok', toolSummary: 'echo' });
    const pids: number[] = [];
    const setup = await agentEnv(
      context,
      [turnScript([agyPermissionTurn({ sessionId: AGENT_SESSION, tool: cmd, allowed: { completed: { output: 'ok', exitCode: 0 }, text: 'ok' }, denied: { output: 'no', exitCode: 1 }, usage: USAGE })])],
      {
        spawnProcess: ((...args: [string, readonly string[], Parameters<typeof spawn>[2]]) => {
          const child = spawn(...args);
          if (child.pid !== undefined) pids.push(child.pid);
          return child;
        }) as typeof spawn,
      },
    );
    const run = await setup.env.enqueue('Ask and exit');
    await setup.env.settled(setup.env.runOnce(setup.worker), 'run waits at WAITING_HUMAN');
    expect(setup.env.run(run.id).status).toBe('WAITING_HUMAN');
    expect(pids).toHaveLength(1);
    process.kill(pids[0]!, 'SIGKILL');
    await setup.sessions.stopped(run.sessionId);
    await pollUntil(() => setup.unclaimed.length > 0, { description: 'unclaimedEnded called on process kill', boundMs: 10_000 });
    expect(setup.unclaimed).toHaveLength(1);

    const setup2 = await agentEnv(context, [turnScript([])]);
    const live2 = await opened(setup2, setup2.env.session.id);
    const turn2 = live2.openTurn('run-clean');
    const ac = new AbortController();
    let listeners = 0;
    const trackedSignal = {
      get aborted() {
        return ac.signal.aborted;
      },
      get reason() {
        return ac.signal.reason;
      },
      addEventListener: (...args: Parameters<AbortSignal['addEventListener']>) => {
        listeners += 1;
        ac.signal.addEventListener(...args);
      },
      removeEventListener: (...args: Parameters<AbortSignal['removeEventListener']>) => {
        listeners -= 1;
        ac.signal.removeEventListener(...args);
      },
    } as unknown as AbortSignal;
    live2.registerPending({ kind: 'permission', params: {}, signal: trackedSignal, reply: () => undefined, refuse: () => undefined, approvalId: 'p1', generation: live2.generation });
    expect(listeners).toBe(1);
    live2.clearPending('p1');
    expect(listeners).toBe(0);
    live2.registerPending({ kind: 'permission', params: {}, signal: trackedSignal, reply: () => undefined, refuse: () => undefined, approvalId: 'p2', generation: live2.generation });
    expect(listeners).toBe(1);
    live2.closeTurn();
    expect(listeners).toBe(0);
    void turn2;
  });
});
