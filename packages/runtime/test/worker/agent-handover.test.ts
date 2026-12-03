import { describe, expect, it } from 'vitest';
import { agyEndTurn, agyLoadUnknownReaction, agyNewSessionResult, agyTextChunk } from '@momonga/testkit/fake-acp-agent';
import type { FakeAcpAgentScript } from '@momonga/testkit/fake-acp-agent';
import { AGENT_FAILURE_CODE } from '../../src/acp-agent/texts.ts';
import { AGENT_PROGRAM, AGENT_SESSION, PROFILE, agentEnv, scriptOf, turnScript } from './agent-run-support.ts';
import type { AgentEnv } from './agent-run-support.ts';
import { MODEL_ID, textStep } from './scripts.ts';
const OTHER_MODEL_ID = 'fm-large';

const USAGE = { inputTokens: 1, outputTokens: 1, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 2 };

const answering = (text: string): FakeAcpAgentScript => turnScript([{ steps: [agyTextChunk(AGENT_SESSION, 'agent_message_chunk', text)], answer: agyEndTurn(USAGE) }]);

const profileOf = (setup: AgentEnv, profile: string): void => {
  setup.env.settings.agentTargets.set(MODEL_ID, { profile, model: 'gemini-4-neon', program: AGENT_PROGRAM });
};

const runOnce = async (setup: AgentEnv, input: string) => {
  const run = await setup.env.enqueue(input);
  await setup.env.settled(setup.env.runOnce(setup.worker), `the run ${input}`);
  const ended = setup.env.run(run.id);
  return ended;
};

const promptBlocksOf = (setup: AgentEnv, launch: number): unknown[][] =>
  (setup.agent.launches()[launch]?.wire ?? []).flatMap((entry) => {
    const params = entry.direction === 'received' && entry.message['method'] === 'session/prompt' ? entry.message['params'] : undefined;
    return typeof params === 'object' && params !== null && Array.isArray((params as { prompt?: unknown }).prompt) ? [(params as { prompt: unknown[] }).prompt] : [];
  });

const textsOf = (blocks: unknown[]): string[] => blocks.flatMap((block) => (typeof block === 'object' && block !== null && 'text' in block ? [String((block as { text: unknown }).text)] : []));

describe('what is sent into agy before the prompt, from the record MomongaCode keeps', () => {
  it('nothing in the first run of a session', async (context) => {
    const setup = await agentEnv(context, [answering('first answer')]);
    expect((await runOnce(setup, 'first task')).status).toBe('COMPLETED');
    expect(promptBlocksOf(setup, 0).map(textsOf)).toEqual([['first task']]);
  });

  it('nothing when the same agent session is reused and its last turn was the previous run', async (context) => {
    const setup = await agentEnv(context, [turnScript([{ answer: agyEndTurn(USAGE) }, { answer: agyEndTurn(USAGE) }])]);
    setup.held.value = true;
    await runOnce(setup, 'first task');
    await runOnce(setup, 'second task');
    expect(promptBlocksOf(setup, 0).map(textsOf)).toEqual([['first task'], ['second task']]);
  });

  it('the whole record, as one text block of the plain history, when a profile other than the one of the session is chosen: a new session of that profile', async (context) => {
    const setup = await agentEnv(context, [answering('first answer'), answering('second answer')]);
    await runOnce(setup, 'first task');
    profileOf(setup, 'other-profile');
    await runOnce(setup, 'second task');
    expect(promptBlocksOf(setup, 1).map(textsOf)).toEqual([['User:\nfirst task\n\nAssistant:\nfirst answer', 'second task']]);
  });

  it('the whole record when agy no longer has its session (session/load answered not found): a new session and the record before the prompt', async (context) => {
    const second = scriptOf({ initialize: turnScript([]).reactions['initialize'] ?? [], 'session/load': [agyLoadUnknownReaction(AGENT_SESSION)], 'session/new': [{ answer: { result: agyNewSessionResult('agy-session-2') } }], 'session/prompt': [{ answer: agyEndTurn(USAGE) }], 'session/close': turnScript([]).reactions['session/close'] ?? [] });
    const setup = await agentEnv(context, [answering('first answer'), second]);
    await runOnce(setup, 'first task');
    const ended = await runOnce(setup, 'second task');
    expect(ended.status).toBe('COMPLETED');
    expect(promptBlocksOf(setup, 1).map(textsOf)).toEqual([['User:\nfirst task\n\nAssistant:\nfirst answer', 'second task']]);
    expect(setup.env.store.readAgentSession(ended.sessionId)?.agentSessionId).toBe('agy-session-2');
  });

  it('only what came after the last turn of agy when runs of other models lie between: the record after throughRunId', async (context) => {
    const setup = await agentEnv(context, [turnScript([{ steps: [agyTextChunk(AGENT_SESSION, 'agent_message_chunk', 'first answer')], answer: agyEndTurn(USAGE) }, { answer: agyEndTurn(USAGE) }])]);
    setup.held.value = true;
    await runOnce(setup, 'first task');
    setup.env.setModel(OTHER_MODEL_ID);
    setup.env.gateway.script.push(textStep('own answer'));
    expect((await runOnce(setup, 'own task')).status).toBe('COMPLETED');
    setup.env.setModel(MODEL_ID);
    await runOnce(setup, 'third task');
    expect(promptBlocksOf(setup, 0).map(textsOf)).toEqual([['first task'], ['User:\nown task\n\nAssistant:\nown answer', 'third task']]);
  });
});

describe('a record larger than the window agy reported (D8)', () => {
  const longRecord = async (context: Parameters<typeof agentEnv>[0], extra: Parameters<typeof agentEnv>[1]) => {
    const setup = await agentEnv(context, [answering('word '.repeat(400)), ...extra]);
    await runOnce(setup, 'first task');
    profileOf(setup, 'other-profile');
    const reporter = setup.env.store.createSession({ cwd: setup.env.session.cwd, env: {}, permissionMode: 'manual', model: MODEL_ID });
    setup.env.store.recordAgentSessionEvent(reporter.id, { type: 'agent.session', profile: 'other-profile', agentSessionId: 'x', throughRunId: 'r' });
    setup.env.store.recordAgentSessionEvent(reporter.id, { type: 'agent.state', fact: 'usage', used: 1, size: 100 });
    return setup;
  };

  it('is refused when no model can do the compaction job: nothing is sent, the run fails with the sentence and the agent is not asked', async (context) => {
    const setup = await longRecord(context, [answering('never')]);
    const ended = await runOnce(setup, 'second task');
    expect(ended.status).toBe('FAILED');
    expect(ended.error?.code).toBe(AGENT_FAILURE_CODE);
    expect(ended.error?.message).toMatch(/^The session is too large to hand over to fm \(\d+ of 100 tokens\) and no model can summarise it; set models\.roles\.compaction to a model that can, or start a new session with \/clear\.$/);
    expect(promptBlocksOf(setup, 1)).toEqual([]);
  });

  it('is shortened by the compaction job model of the settings, never by the agent model, and the summary is what is sent', async (context) => {
    const setup = await longRecord(context, [answering('after compaction')]);
    setup.env.gateway.roles = { compaction: OTHER_MODEL_ID };
    setup.env.gateway.compactSummaries.push('SUMMARY OF THE EARLIER CONVERSATION');
    const ended = await runOnce(setup, 'second task');
    expect(ended.status).toBe('COMPLETED');
    expect(setup.env.gateway.compacts.map((compact) => compact.request.model)).toEqual([OTHER_MODEL_ID]);
    const sent = promptBlocksOf(setup, 1).map(textsOf);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.[0]).toContain('SUMMARY OF THE EARLIER CONVERSATION');
    expect(sent[0]?.at(-1)).toBe('second task');
  });

  it('does not advance throughRunId when a run fails before sending a prompt, so the next run still hands over prior history (R7)', async (context) => {
    const setup = await agentEnv(context, [
      answering('first answer'),
      scriptOf({
        initialize: turnScript([]).reactions['initialize'] ?? [],
        'session/load': turnScript([]).reactions['session/load'] ?? [],
        'session/new': [{ answer: { result: agyNewSessionResult('agy-held-session') } }],
        'session/set_config_option': [{ answer: { error: { code: -32_602, message: 'thought level bad is not offered' } } }],
        'session/prompt': [{ answer: agyEndTurn(USAGE) }],
        'session/close': turnScript([]).reactions['session/close'] ?? [],
      }),
      answering('recovered answer'),
    ]);
    await runOnce(setup, 'first task');
    profileOf(setup, 'other-profile');
    setup.held.value = true;
    setup.env.store.setEffort(setup.env.session.id, 'bad');
    const failed = await runOnce(setup, 'aborted pre-prompt task');
    expect(failed.status).toBe('FAILED');
    setup.env.store.setEffort(setup.env.session.id, null);
    const recovered = await runOnce(setup, 'recovered task');
    expect(recovered.status).toBe('COMPLETED');
    expect(promptBlocksOf(setup, 1).map(textsOf)).toEqual([
      ['User:\nfirst task\n\nAssistant:\nfirst answer\n\nUser:\naborted pre-prompt task\n\n[The previous request ended before it was finished.]', 'recovered task'],
    ]);
  });
});
