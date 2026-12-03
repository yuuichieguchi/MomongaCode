import { describe, expect, it } from 'vitest';
import { agyEndTurn, agySetConfigOptionReaction, agySetModeReaction, sessionUpdate } from '@momonga/testkit/fake-acp-agent';
import type { FakeAcpReaction } from '@momonga/testkit/fake-acp-agent';
import { AGENT_FAILURE_CODE, AGENT_INTERRUPTED_CODE } from '../../src/acp-agent/texts.ts';
import { readPins } from '../../src/worker/pins.ts';
import { START_MS } from './harness.ts';
import { AGENT_PROGRAM, AGENT_SESSION, PROFILE, agentEnv, turnScript } from './agent-run-support.ts';
import type { AgentEnv } from './agent-run-support.ts';
import { MODEL_ID } from './scripts.ts';

const USAGE = { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 2 };

const prompt = (): FakeAcpReaction => ({ answer: agyEndTurn(USAGE) });

const targetOf = (setup: AgentEnv, model: string): void => {
  setup.env.settings.agentTargets.set(MODEL_ID, { profile: PROFILE, model, program: AGENT_PROGRAM });
};

const runOnce = async (setup: AgentEnv, input = 'go', expectsFailure = false) => {
  const run = await setup.env.enqueue(input);
  await setup.env.settled(setup.env.runOnce(setup.worker), 'the agent run');
  const ended = setup.env.run(run.id);
  if (!expectsFailure) expect(ended.error).toBeUndefined();
  return ended;
};

type Sent = { readonly method: string; readonly params: Record<string, unknown> };

const sentOf = (setup: AgentEnv): Sent[] =>
  setup.agent.launches().flatMap((launch) =>
    launch.wire.flatMap((entry) => {
      const method = entry.direction === 'received' ? entry.message['method'] : undefined;
      const params = entry.direction === 'received' ? entry.message['params'] : undefined;
      return typeof method === 'string' && ['session/set_config_option', 'session/set_mode', 'session/prompt'].includes(method) ? [{ method, params: (params ?? {}) as Record<string, unknown> }] : [];
    }),
  );

const shortOf = (sent: readonly Sent[]): string[] => sent.map(({ method, params }) => (method === 'session/prompt' ? 'prompt' : method === 'session/set_mode' ? `mode=${String(params['modeId'])}` : `${String(params['configId'])}=${String(params['value'])}`));

describe('the choices of the person are applied before each prompt, compared with the newest report of the agent', () => {
  it('a model switched from A to B and back to A in one process ends on A: the second switch is compared with what the agent last reported, not with the answer to session/new', async (context) => {
    const setup = await agentEnv(context, [
      turnScript([prompt(), prompt(), prompt()], { 'session/set_config_option': [agySetConfigOptionReaction({ model: 'gemini-4-carbon' }), agySetConfigOptionReaction({ model: 'gemini-4-neon' })] }),
    ]);
    setup.held.value = true;
    expect((await runOnce(setup)).status).toBe('COMPLETED');
    targetOf(setup, 'gemini-4-carbon');
    expect((await runOnce(setup)).status).toBe('COMPLETED');
    targetOf(setup, 'gemini-4-neon');
    expect((await runOnce(setup)).status).toBe('COMPLETED');
    expect(shortOf(sentOf(setup))).toEqual(['prompt', 'model=gemini-4-carbon', 'prompt', 'model=gemini-4-neon', 'prompt']);
  });

  it('the effort of the session is set as thought_level when it differs from the report, once, and not again while the report agrees', async (context) => {
    const setup = await agentEnv(context, [turnScript([prompt(), prompt()], { 'session/set_config_option': [agySetConfigOptionReaction({ thoughtLevel: 'low' })] })]);
    setup.held.value = true;
    setup.env.store.setEffort(setup.env.session.id, 'low');
    await runOnce(setup);
    await runOnce(setup);
    expect(shortOf(sentOf(setup))).toEqual(['thought_level=low', 'prompt', 'prompt']);
  });

  it('the pending mode is sent with session/set_mode before the prompt, and cleared when the agent reports it', async (context) => {
    const reaction = { ...agySetModeReaction(), afterAnswer: [sessionUpdate(AGENT_SESSION, { sessionUpdate: 'current_mode_update', currentModeId: 'plan' })] };
    const setup = await agentEnv(context, [turnScript([prompt(), prompt()], { 'session/set_mode': [reaction] })]);
    setup.held.value = true;
    setup.env.store.setAgentMode(setup.env.session.id, 'plan');
    await runOnce(setup);
    expect(setup.env.store.getSession(setup.env.session.id)?.agentMode).toBeNull();
    await runOnce(setup);
    expect(shortOf(sentOf(setup))).toEqual(['mode=plan', 'prompt', 'prompt']);
  });

  it('applies the model, then the effort, then the mode, and an effort the new model reports at another level is compared with the answer to the set just sent', async (context) => {
    const setup = await agentEnv(context, [
      turnScript([prompt()], {
        'session/set_config_option': [agySetConfigOptionReaction({ model: 'gemini-4-carbon', thoughtLevel: 'low' }), agySetConfigOptionReaction({ model: 'gemini-4-carbon', thoughtLevel: 'xhigh' })],
        'session/set_mode': [agySetModeReaction()],
      }),
    ]);
    targetOf(setup, 'gemini-4-carbon');
    setup.env.store.setEffort(setup.env.session.id, 'xhigh');
    setup.env.store.setAgentMode(setup.env.session.id, 'accept-edits');
    expect((await runOnce(setup)).status).toBe('COMPLETED');
    expect(shortOf(sentOf(setup))).toEqual(['model=gemini-4-carbon', 'thought_level=xhigh', 'mode=accept-edits', 'prompt']);
  });

  it('an agent that refuses a choice fails the run with its message, and the prompt is never sent', async (context) => {
    const setup = await agentEnv(context, [turnScript([prompt()], { 'session/set_config_option': [{ answer: { error: { code: -32_602, message: 'thought level ultra is not offered' } } }] })]);
    setup.env.store.setEffort(setup.env.session.id, 'ultra');
    const ended = await runOnce(setup, 'go', true);
    expect(ended.status).toBe('FAILED');
    expect(ended.error).toEqual({ code: AGENT_FAILURE_CODE, message: 'thought level ultra is not offered' });
    expect(shortOf(sentOf(setup))).toEqual(['thought_level=ultra']);
  });

  it('pins and reclaims an agent effort outside MomongaCode own effort names', async (context) => {
    expect(readPins({ model: 'fm', outputKind: 'conversation', profile: PROFILE, effort: 'ultra' })).toEqual({ model: 'fm', outputKind: 'conversation', profile: PROFILE, effort: 'ultra' });
    expect(() => readPins({ model: 'fm', outputKind: 'conversation', profile: PROFILE, effort: '' })).toThrow(/malformed/);
    expect(() => readPins({ model: 'fm', outputKind: 'conversation', profile: PROFILE, effort: 123 })).toThrow(/malformed/);

    const setup = await agentEnv(context, [turnScript([prompt()])]);
    const run = await setup.env.enqueue('Was crashed');
    await setup.env.seed(
      run.id,
      [
        { type: 'run.started', attempt: 1, now: START_MS, pins: { model: 'fm', outputKind: 'conversation', profile: PROFILE, effort: 'ultra' }, mode: 'manual' },
        { type: 'model.requested', step: 1, attempt: 1, digest: 'd', body: { model: 'fm', prompt: [] } },
      ],
      'crash',
    );
    await setup.env.settled(setup.env.runOnce(setup.worker), 'the reclaimed agent run with custom effort');
    const ended = setup.env.run(run.id);
    expect(ended.status).toBe('FAILED');
    expect(ended.error?.code).toBe(AGENT_INTERRUPTED_CODE);
  });
});
