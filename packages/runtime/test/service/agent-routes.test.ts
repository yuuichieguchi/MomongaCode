import { describe, expect, it } from 'vitest';
import { pollUntil } from '@momonga/testkit';
import type { CleanupContext } from '@momonga/testkit';
import { CONVERSATION_CAPABILITIES, modelRequestRefusal } from '@momonga/protocol';
import type { RuntimeStore } from '@momonga/store';
import { agyCloseReaction, agyInitializeReaction, agyNewSessionReaction, agySetConfigOptionReaction, agySetModeReaction, sessionUpdate } from '@momonga/testkit/fake-acp-agent';
import type { FakeAcpAgentScript, FakeAcpReaction } from '@momonga/testkit/fake-acp-agent';
import { AGENT_PROGRAM, PROFILE, receivedMethods, scriptOf } from '../worker/agent-run-support.ts';
import { agentPrograms } from '../worker/agent-run-support.ts';
import { OTHER_MODEL_ID, expectError, startService, unusedAgentSessions } from './helpers.ts';
import { agentSessionOverrides } from './agent-session-support.ts';

const SESSION = 'agy-session-1';

const scriptWith = (extra: Readonly<Record<string, readonly FakeAcpReaction[]>>, current = {}): FakeAcpAgentScript =>
  scriptOf({ initialize: [agyInitializeReaction()], 'session/new': [agyNewSessionReaction(SESSION, current)], 'session/close': [agyCloseReaction()], ...extra });

const serviceWith = async (context: CleanupContext, script: FakeAcpAgentScript | undefined) => {
  let held: RuntimeStore | undefined;
  const programs = agentPrograms(context, script === undefined ? [] : [script], () => {
    if (held === undefined) throw new Error('the service has not started');
    return held;
  });
  const target = { profile: PROFILE, model: 'gemini-4-neon', program: AGENT_PROGRAM };
  const env = await startService({ capabilitiesOf: async () => CONVERSATION_CAPABILITIES, agentProgram: { target: async () => target, sessions: programs.sessions, checkedState: () => undefined } });
  held = env.store;
  programs.held.value = true;
  const session = await env.createSession();
  const open = async () => {
    const opened = await programs.sessions.open({ sessionId: session.id, profile: PROFILE, program: AGENT_PROGRAM, cwd: '/tmp', agentSessionId: undefined }, new AbortController().signal);
    if (opened.kind !== 'live') throw new Error(`the agent did not open: ${opened.kind}`);
    return opened.live;
  };
  const patch = (body: Record<string, unknown>) => env.http('PATCH', `/v1/sessions/${session.id}`, { body });
  return { env, programs, session, open, patch };
};

describe('PATCH agentMode on a session whose model is run by an agent program', () => {
  it('is refused in a session of an own model', async (context) => {
    const env = await startService();
    const session = await env.createSession();
    expectError(await env.http('PATCH', `/v1/sessions/${session.id}`, { body: { agentMode: 'plan' } }), 400, 'invalid_request');
    void context;
  });

  it('is refused while the modes of the agent are not known, and for a mode the agent did not report, saying what it reported', async (context) => {
    const setup = await serviceWith(context, undefined);
    const unknown = await setup.patch({ agentMode: 'plan' });
    expectError(unknown, 400, 'invalid_request');
    expect(unknown.json.error.message).toContain('not known yet');
    setup.env.store.recordAgentSessionEvent(setup.session.id, { type: 'agent.state', fact: 'configOptions', configOptions: [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] }] });
    const wrong = await setup.patch({ agentMode: 'yolo' });
    expectError(wrong, 400, 'invalid_request');
    expect(wrong.json.error.message).toBe('unknown mode yolo for fm; available: default, plan');
  });

  it('is kept as the pending mode of the session while the program does not run, and no program is started for it', async (context) => {
    const setup = await serviceWith(context, scriptWith({}));
    await setup.open();
    await setup.programs.sessions.stop(setup.session.id);
    await setup.programs.sessions.stopped(setup.session.id);
    const response = await setup.patch({ agentMode: 'plan' });
    expect(response.status).toBe(200);
    expect(response.json.session.agent.pendingMode).toBe('plan');
    expect(receivedMethods(setup.programs.agent)).toEqual([['initialize', 'session/new']]);
  });

  it('is sent at once while the program runs: session/set_mode, the pending mode cleared, the pill following the agent report', async (context) => {
    const setup = await serviceWith(context, scriptWith({ 'session/set_mode': [{ ...agySetModeReaction(), afterAnswer: [sessionUpdate(SESSION, { sessionUpdate: 'current_mode_update', currentModeId: 'plan' })] }] }));
    await setup.open();
    const response = await setup.patch({ agentMode: 'plan' });
    expect(response.status).toBe(200);
    expect(receivedMethods(setup.programs.agent)[0]).toEqual(['initialize', 'session/new', 'session/set_mode']);
    await pollUntil(() => setup.env.store.readAgentState(setup.session.id).mode === 'plan', { description: 'the agent reported the mode', boundMs: 30_000 });
    const view = (await setup.env.http('GET', `/v1/sessions/${setup.session.id}`)).json.session.agent;
    expect(view.mode).toBe('plan');
    expect(view.pendingMode).toBeUndefined();
  });

  it('shows the message of the agent when it refuses the mode, and keeps the previous mode and no pending choice', async (context) => {
    const setup = await serviceWith(context, scriptWith({ 'session/set_mode': [{ answer: { error: { code: -32_603, message: 'plan mode is not available here' } } }] }));
    await setup.open();
    const response = await setup.patch({ agentMode: 'plan' });
    expect(response.status).toBe(502);
    expect(response.json.error.message).toBe('plan mode is not available here');
    expect(setup.env.store.getSession(setup.session.id)?.agentMode).toBeNull();
  });

  it('says the sign-in text of the profile when the agent answers signed out', async (context) => {
    const setup = await serviceWith(context, scriptWith({ 'session/set_mode': [{ answer: { error: { code: -32_000, message: 'Authentication required' } } }] }));
    await setup.open();
    const response = await setup.patch({ agentMode: 'plan' });
    expect(response.status).toBe(409);
    expect(response.json.error).toMatchObject({ code: 'sign_in_required', message: AGENT_PROGRAM.signInText });
  });
});

describe('the effort of a session is validated by the kind of its model', () => {
  it('an own model keeps the closed list of efforts', async () => {
    const env = await startService();
    const session = await env.createSession();
    expect((await env.http('PATCH', `/v1/sessions/${session.id}`, { body: { effort: 'huge' } })).status).toBe(400);
    expect((await env.http('PATCH', `/v1/sessions/${session.id}`, { body: { effort: 'low' } })).status).toBe(200);
  });

  it('an agent model takes the level ids the agent reported and no other, and is refused while none is reported', async (context) => {
    const setup = await serviceWith(context, undefined);
    expect((await setup.patch({ effort: 'low' })).json.error.message).toContain('not known yet');
    setup.env.store.recordAgentSessionEvent(setup.session.id, { type: 'agent.state', fact: 'configOptions', configOptions: [{ id: 'thought_level', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: 'ultra', options: [{ value: 'ultra', name: 'Ultra' }, { value: 'tiny', name: 'Tiny' }] }] });
    const wrong = await setup.patch({ effort: 'high' });
    expectError(wrong, 400, 'invalid_request');
    expect(wrong.json.error.message).toBe('unknown effort high for fm; available: ultra, tiny');
    const chosen = await setup.patch({ effort: 'tiny' });
    expect(chosen.status).toBe(200);
    expect(chosen.json.session.effort).toBe('tiny');
    expect((await setup.patch({ effort: null })).json.session.effort).toBeUndefined();
  });

  it('a model switch clears the pending mode as it clears the effort, and one sent with the change is kept', async (context) => {
    const setup = await serviceWith(context, undefined);
    setup.env.store.setAgentMode(setup.session.id, 'plan');
    const switched = await setup.patch({ model: OTHER_MODEL_ID });
    expect(switched.status).toBe(200);
    expect(setup.env.store.getSession(setup.session.id)?.agentMode).toBeNull();
    const same = await setup.patch({ model: OTHER_MODEL_ID });
    expect(same.status).toBe(200);
  });
});

describe('what the route sends of a set option', () => {
  it('is nothing: the effort and the model are applied at the next prompt, so a PATCH of the effort sends no set_config_option', async (context) => {
    const setup = await serviceWith(context, scriptWith({ 'session/set_config_option': [agySetConfigOptionReaction({})] }));
    await setup.open();
    setup.env.store.recordAgentSessionEvent(setup.session.id, { type: 'agent.state', fact: 'configOptions', configOptions: [{ id: 'thought_level', name: 'T', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }] });
    expect((await setup.patch({ effort: 'low' })).status).toBe(200);
    expect(receivedMethods(setup.programs.agent)[0]).toEqual(['initialize', 'session/new']);
  });
});

describe('the choices a session is created with', () => {
  it('an effort or a mode of the agent is checked against what the check of the profile reported, and refused while nothing is known', async () => {
    const checked = { configOptions: [{ id: 'thought_level', name: 'T', category: 'thought_level', type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'A' }] }, { id: 'mode', name: 'M', category: 'mode', type: 'select', currentValue: 'd', options: [{ value: 'd', name: 'D' }, { value: 'plan', name: 'P' }] }] };
    const support = agentSessionOverrides({ checked });
    const env = await startService(support.overrides);
    const cwd = (await env.createSession()).cwd;
    const refused = await env.http('POST', '/v1/sessions', { body: { cwd, env: {}, effort: 'zzz' } });
    expectError(refused, 400, 'invalid_request');
    expect(refused.json.error.message).toBe('unknown effort zzz for fm; available: a');
    const made = await env.http('POST', '/v1/sessions', { body: { cwd, env: {}, effort: 'a', agentMode: 'plan' } });
    expect(made.status).toBe(201);
    expect(made.json.session.effort).toBe('a');
    expect(made.json.session.agent.pendingMode).toBe('plan');
    const none = await startService(agentSessionOverrides().overrides);
    expectError(await none.http('POST', '/v1/sessions', { body: { cwd: (await none.createSession()).cwd, env: {}, agentMode: 'plan' } }), 400, 'invalid_request');
  });
});

describe('a skill of MomongaCode in a session whose model runs a whole session by itself', () => {
  it('is refused at the route with the sentence of a command that needs a model MomongaCode runs, before the skill is looked up', async () => {
    const env = await startService();
    const session = await env.createSession();
    env.ports.shown.views = [{ canon: session.model, provider: 'fake', ownName: session.model, naming: 'account', outputKind: 'conversation' }];
    const response = await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'go', skill: 'anything' } });
    expectError(response, 400, 'invalid_request');
    expect(response.json.error.message).toBe(modelRequestRefusal(session.model, { outputKind: 'conversation' }));
    expect(env.store.listRuns(session.id)).toEqual([]);
  });

  it('is looked up as before in a session of an own model', async () => {
    const env = await startService();
    const session = await env.createSession();
    expectError(await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'go', skill: 'anything' } }), 422, 'unknown_skill');
  });
});

describe('a session created on an agent model whose settings save a thinking level and a mode', () => {
  it('starts with them: the level as its effort, the mode as its pending mode; a request body that names them wins', async () => {
    const program = { command: 'agy', args: [], installText: 'i', signInText: 's' };
    const target = { profile: PROFILE, model: 'gemini-4-neon', program, effort: 'deep', mode: 'plan' };
    const env = await startService({ agentProgram: { target: async () => target, sessions: unusedAgentSessions, checkedState: () => undefined } });
    const saved = await env.createSession();
    expect(env.store.getSession(saved.id)).toMatchObject({ effort: 'deep', agentMode: 'plan' });
  });
});

describe('switching to an agent model when the record is larger than the window its profile reported (D8)', () => {
  const setup = async (options: { readonly window?: number; readonly compaction?: boolean }) => {
    const program = { command: 'agy', args: [], installText: 'i', signInText: 's' };
    const target = { profile: PROFILE, model: 'gemini-4-neon', program };
    const env = await startService({ agentProgram: { target: async (model) => (model === OTHER_MODEL_ID ? target : undefined), sessions: unusedAgentSessions, checkedState: () => undefined } });
    const session = await env.createSession();
    const run = await env.createRun(session.id);
    env.append(env.claimRun(run.id), [
      { type: 'model.requested', step: 1, attempt: 1, digest: 'd', body: {} },
      { type: 'model.responded', step: 1, attempt: 1, response: { status: 'completed', output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'word '.repeat(400), annotations: [] }] }], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
    ] as never);
    if (options.window !== undefined) {
      const reporter = await env.createSession();
      env.store.recordAgentSessionEvent(reporter.id, { type: 'agent.session', profile: PROFILE, agentSessionId: 'x', throughRunId: 'r' });
      env.store.recordAgentSessionEvent(reporter.id, { type: 'agent.state', fact: 'usage', used: 1, size: options.window });
    }
    if (options.compaction === true) env.ports.roles.compaction = session.model;
    return { env, session };
  };

  it('is refused with the sentence of a conversation that cannot be handed over when no model can summarise it, and the previous model stays', async () => {
    const { env, session } = await setup({ window: 100 });
    const response = await env.http('PATCH', `/v1/sessions/${session.id}`, { body: { model: OTHER_MODEL_ID } });
    expectError(response, 400, 'invalid_request');
    expect(response.json.error.message).toMatch(/^The session is too large to hand over to fm-large \(\d+ of 100 tokens\) and no model can summarise it; set models\.roles\.compaction to a model that can, or start a new session with \/clear\.$/);
    expect(env.store.getSession(session.id)?.model).toBe(session.model);
  });

  it.each([
    ['a model can do the compaction job', { window: 100, compaction: true }],
    ['the window is not reported yet', {}],
    ['the record fits the window', { window: 1_000_000 }],
  ])('is allowed when %s', async (_name, options) => {
    const { env, session } = await setup(options);
    const response = await env.http('PATCH', `/v1/sessions/${session.id}`, { body: { model: OTHER_MODEL_ID } });
    expect(response.status).toBe(200);
    expect(env.store.getSession(session.id)?.model).toBe(OTHER_MODEL_ID);
  });

  it('respects history: fresh, context.compacted, and counts agent.tool.completed outputs when estimating hand-over size (R6)', async () => {
    const program = { command: 'agy', args: [], installText: 'i', signInText: 's' };
    const target = { profile: PROFILE, model: 'gemini-4-neon', program };
    const reporterFor = async (env: Awaited<ReturnType<typeof startService>>) => {
      const reporter = await env.createSession();
      env.store.recordAgentSessionEvent(reporter.id, { type: 'agent.session', profile: PROFILE, agentSessionId: 'x', throughRunId: 'r' });
      env.store.recordAgentSessionEvent(reporter.id, { type: 'agent.state', fact: 'usage', used: 1, size: 100 });
    };

    const withAgentTool = await startService({ agentProgram: { target: async (model) => (model === OTHER_MODEL_ID ? target : undefined), sessions: unusedAgentSessions, checkedState: () => undefined } });
    await reporterFor(withAgentTool);
    const s1 = await withAgentTool.createSession();
    const r1 = await withAgentTool.createRun(s1.id);
    withAgentTool.append(withAgentTool.claimRun(r1.id), [{ type: 'agent.tool.completed', callId: 'c1', status: 'completed', output: 'word '.repeat(400) }]);
    expectError(await withAgentTool.http('PATCH', `/v1/sessions/${s1.id}`, { body: { model: OTHER_MODEL_ID } }), 400, 'invalid_request');

    const withCompacted = await startService({ agentProgram: { target: async (model) => (model === OTHER_MODEL_ID ? target : undefined), sessions: unusedAgentSessions, checkedState: () => undefined } });
    await reporterFor(withCompacted);
    const s2 = await withCompacted.createSession();
    const r2 = await withCompacted.createRun(s2.id);
    withCompacted.append(withCompacted.claimRun(r2.id), [
      { type: 'tool.completed', callId: 't1', status: 'completed', output: 'word '.repeat(400) },
      { type: 'context.compacted', item: { type: 'compaction', encrypted_content: 'c' }, summary: 'short summary', replacedThroughSeq: 2, source: 'model', fidelity: 'full' } as never,
    ]);
    expect((await withCompacted.http('PATCH', `/v1/sessions/${s2.id}`, { body: { model: OTHER_MODEL_ID } })).status).toBe(200);

    const withFresh = await startService({ agentProgram: { target: async (model) => (model === OTHER_MODEL_ID ? target : undefined), sessions: unusedAgentSessions, checkedState: () => undefined } });
    await reporterFor(withFresh);
    const s3 = await withFresh.createSession();
    const oldRun = await withFresh.createRun(s3.id);
    withFresh.append(withFresh.claimRun(oldRun.id), [{ type: 'tool.completed', callId: 't1', status: 'completed', output: 'word '.repeat(400) }]);
    const freshCreated = await withFresh.store.createRunAndEnqueue(s3.id, { input: 'start fresh', timeoutMs: 60_000, limits: {}, pins: {}, history: 'fresh' });
    if (freshCreated.kind !== 'created') throw new Error('expected fresh run');
    expect((await withFresh.http('PATCH', `/v1/sessions/${s3.id}`, { body: { model: OTHER_MODEL_ID } })).status).toBe(200);
  });
});
