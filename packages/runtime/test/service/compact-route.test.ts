import { describe, expect, it } from 'vitest';
import { modelJobRefusal } from '@momonga/protocol';
import { GatewayRequestError } from '@momonga/runtime';
import { attachWorkerKit, expectError, startService, unusedAgentSessions } from './helpers.ts';

const PROFILE = 'antigravity-test';
const PROGRAM = { command: 'agy', args: ['acp'], installText: 'i', signInText: 's' };

describe('POST /v1/sessions/:id/compact', () => {
  it('starts one run of the session that carries the focus text and ends COMPLETED without a model step', async () => {
    const env = await startService();
    const kit = attachWorkerKit(env);
    const session = await env.createSession();

    const response = await env.http('POST', `/v1/sessions/${session.id}/compact`, { body: { instructions: 'keep the test names' } });

    expect(response.status).toBe(202);
    const run = response.json.run;
    expect(run.sessionId).toBe(session.id);
    expect(env.ofType(run.id, 'user.message').map((event) => event.text)).toEqual(['/compact keep the test names']);
    expect(await kit.runOnce(kit.worker())).toBe('yielded');
    expect((await env.getRun(run.id)).status).toBe('COMPLETED');
    expect(kit.gateway.streams).toEqual([]);
    expect(env.ofType(run.id, 'notice').map((event) => event.message)).toContain('Nothing to compact.');
  });

  it('accepts an empty body', async () => {
    const env = await startService();
    const session = await env.createSession();
    const response = await env.http('POST', `/v1/sessions/${session.id}/compact`, { body: {} });
    expect(response.status).toBe(202);
    expect(env.ofType(response.json.run.id, 'user.message').map((event) => event.text)).toEqual(['/compact']);
  });

  it('is refused with 409 run_active while a run of the session is open', async () => {
    const env = await startService();
    const session = await env.createSession();
    await env.createRun(session.id);
    expectError(await env.http('POST', `/v1/sessions/${session.id}/compact`, { body: {} }), 409, 'run_active');
    const second = await startService();
    const other = await second.createSession();
    expect((await second.http('POST', `/v1/sessions/${other.id}/compact`, { body: {} })).status).toBe(202);
    expectError(await second.http('POST', `/v1/sessions/${other.id}/compact`, { body: {} }), 409, 'run_active');
  });

  it('answers 404 for an unknown session and 400 for a body outside the schema', async () => {
    const env = await startService();
    const session = await env.createSession();
    expectError(await env.http('POST', '/v1/sessions/nope/compact', { body: {} }), 404, 'not_found');
    expectError(await env.http('POST', `/v1/sessions/${session.id}/compact`, { body: { instructions: '' } }), 400, 'invalid_request');
    expectError(await env.http('POST', `/v1/sessions/${session.id}/compact`, { body: { input: 'x' } }), 400, 'invalid_request');
  });

  it('in a session whose model runs a whole session by itself, it is refused with the sentence of a model that cannot do the job when the agent reports no compact command', async () => {
    const env = await startService();
    const session = await env.createSession();
    env.ports.shown.views = [{ canon: session.model, provider: 'fake', ownName: session.model, naming: 'account', outputKind: 'conversation' }];
    const response = await env.http('POST', `/v1/sessions/${session.id}/compact`, { body: {} });
    expectError(response, 400, 'invalid_request');
    expect(response.json.error.message).toBe(modelJobRefusal(session.model, 'compaction', { outputKind: 'conversation' }));
    expect(env.store.listRuns(session.id)).toEqual([]);
  });

  it('in that session, a compact command the agent reported makes an ordinary run whose prompt is the command, with no compaction pin', async () => {
    const env = await startService({ agentProgram: { target: async () => ({ profile: PROFILE, model: 'gemini-4-neon', program: PROGRAM }), sessions: unusedAgentSessions, checkedState: () => undefined } });
    const session = await env.createSession();
    env.ports.shown.views = [{ canon: session.model, provider: 'fake', ownName: session.model, naming: 'account', outputKind: 'conversation' }];
    env.store.recordAgentSessionEvent(session.id, { type: 'agent.state', fact: 'commands', commands: [{ name: 'compact', description: 'Compact the conversation' }] });
    const response = await env.http('POST', `/v1/sessions/${session.id}/compact`, { body: { instructions: 'keep names' } });
    expect(response.status).toBe(202);
    expect(env.ofType(response.json.run.id, 'user.message').map((event) => event.text)).toEqual(['/compact keep names']);
    expect(env.store.getRun(response.json.run.id)?.pins).toEqual({});
  });

  it('ignores stale commands from a different profile or when the active model has no agent target (R5)', async () => {
    const env = await startService({
      agentProgram: { target: async (model) => (model === 'other-profile-model' ? { profile: 'profile-b', model: 'g-b', program: PROGRAM } : undefined), sessions: unusedAgentSessions, checkedState: () => undefined },
    });
    const session = await env.createSession();
    env.ports.shown.views = [
      { canon: session.model, provider: 'fake', ownName: session.model, naming: 'account', outputKind: 'conversation' },
      { canon: 'other-profile-model', provider: 'fake', ownName: 'other-profile-model', naming: 'account', outputKind: 'conversation' },
    ];
    env.store.recordAgentSessionEvent(session.id, { type: 'agent.session', profile: 'profile-a', agentSessionId: 'agy-a', throughRunId: 'r1' });
    env.store.recordAgentSessionEvent(session.id, { type: 'agent.state', fact: 'commands', commands: [{ name: 'compact', description: 'Compact' }] });
    expectError(await env.http('POST', `/v1/sessions/${session.id}/compact`, { body: {} }), 400, 'invalid_request');
    await env.http('PATCH', `/v1/sessions/${session.id}`, { body: { model: 'other-profile-model' } });
    expectError(await env.http('POST', `/v1/sessions/${session.id}/compact`, { body: {} }), 400, 'invalid_request');
  });

  it('refuses or forwards conversation compact even when the gateway model list is unavailable, and does not leak pre-session profile A commands into profile B', async () => {
    const env = await startService({
      gatewayStanding: async () => ({ kind: 'restarting', state: 'backoff' }),
      agentProgram: {
        target: async (model) => (model === 'agent-b' ? { profile: 'profile-b', model: 'g-b', program: PROGRAM } : { profile: 'profile-a', model: 'g-a', program: PROGRAM }),
        sessions: unusedAgentSessions,
        checkedState: () => undefined,
      },
    });
    const session = await env.createSession();
    env.ports.shown.views = [
      { canon: session.model, provider: 'fake', ownName: session.model, naming: 'account', outputKind: 'conversation' },
      { canon: 'agent-b', provider: 'fake', ownName: 'agent-b', naming: 'account', outputKind: 'conversation' },
    ];
    env.store.recordAgentSessionEvent(session.id, { type: 'agent.state', fact: 'commands', commands: [{ name: 'compact', description: 'Compact' }] });
    await env.http('PATCH', `/v1/sessions/${session.id}`, { body: { model: 'agent-b' } });

    env.ports.listingFailure.error = new GatewayRequestError({ status: 503, type: 'transport', code: 'gateway_unavailable', message: 'gateway restarting' });
    const refusedWhenRestarting = await env.http('POST', `/v1/sessions/${session.id}/compact`, { body: {} });
    expectError(refusedWhenRestarting, 400, 'invalid_request');

    env.store.recordAgentSessionEvent(session.id, { type: 'agent.state', fact: 'commands', commands: [{ name: 'compact', description: 'Compact B' }] });
    const forwardedWhenRestarting = await env.http('POST', `/v1/sessions/${session.id}/compact`, { body: { instructions: 'recent' } });
    expect(forwardedWhenRestarting.status).toBe(202);
    expect(env.ofType(forwardedWhenRestarting.json.run.id, 'user.message').map((event) => event.text)).toEqual(['/compact recent']);
  });
});
