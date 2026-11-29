import { describe, expect, it } from 'vitest';
import { DEFAULT_TIMEOUT_MS } from './helpers.ts';
import type { JsonResponse } from './helpers.ts';
import { KEEP_ALIVE_MS, NEVER_ISSUED, attachBody, startClientsService } from './clients-harness.ts';
import type { ClientStream, ClientsEnv } from './clients-harness.ts';

const MOVED_TEXT = 'This daemon has been replaced by a newer version and accepts no new work. The request was not run; send it again.';
const STARTING_TEXT = 'The daemon is still starting and accepts no new work yet. The request was not run; send it again.';

const REFUSALS = {
  starting: { code: 'starting', message: STARTING_TEXT },
  retiring: { code: 'moved', message: MOVED_TEXT },
  draining: { code: 'draining', message: expect.any(String) },
} as const;

type Refusing = keyof typeof REFUSALS;

const expectRefused = (stream: ClientStream, state: Refusing): void => {
  expect({ status: stream.status, body: stream.json }).toEqual({ status: 503, body: { error: { type: 'server_error', ...REFUSALS[state] } } });
};

const enter = (env: ClientsEnv, state: Refusing): void => {
  if (state === 'draining') {
    env.service.beginDraining();
    return;
  }
  env.role.set(state);
  env.service.applyRole();
};

const awaiting = async (env: ClientsEnv, sessionId: string): Promise<string> => {
  const { clientId, stream } = await env.attached(attachBody(sessionId));
  expect((await env.announceMove(clientId)).status).toBe(204);
  stream.close();
  await env.waitForState(clientId, 'awaiting', 'the moved record awaiting');
  return clientId;
};

const expectPersonOnly = (status: number, json: any): void => {
  expect({ status, type: json?.error?.type, code: json?.error?.code }).toEqual({ status: 403, type: 'forbidden', code: 'person_only' });
};

describe('§3.3 an attach and a reconnect are new work', () => {
  it.each(['starting', 'retiring', 'draining'] as const)('a %s service refuses an attach as it refuses a run and opens no record', async (state) => {
    const env = await startClientsService({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'start.sh' }] }] } });
    const session = await env.createSession();
    const control = await env.openClient(attachBody(session.id));
    expect(control.status).toBe(201);
    control.close();
    const before = env.store.hookHost.rowsOf(session.id).length;
    enter(env, state);
    expectRefused(await env.openClient(attachBody(session.id, { source: 'resume' })), state);
    expect(env.store.hookHost.rowsOf(session.id)).toHaveLength(before);
  });

  it.each(['starting', 'retiring', 'draining'] as const)('a %s service refuses a reconnect and leaves the record awaiting', async (state) => {
    const env = await startClientsService();
    const session = await env.createSession();
    const clientId = await awaiting(env, session.id);
    enter(env, state);
    expectRefused(await env.openClient(attachBody(session.id, { source: 'reconnect', clientId })), state);
    expect(env.stateOf(clientId)).toBe('awaiting');
  });
});

describe('§3.3 DELETE and PATCH of a client are served in every role and while draining', () => {
  it.each(['starting', 'retiring', 'draining'] as const)('a %s service closes a record on DELETE', async (state) => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id));
    enter(env, state);
    expect((await env.detach(clientId, 'prompt_input_exit')).status).toBe(204);
    expect(env.stateOf(clientId)).toBe('closed');
  });

  it.each(['starting', 'retiring', 'draining'] as const)('a %s service takes a move announcement', async (state) => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id));
    enter(env, state);
    const response = await env.announceMove(clientId);
    expect({ status: response.status, text: response.text }).toEqual({ status: 204, text: '' });
  });
});

describe('§3.3 PATCH { moving: true }', () => {
  it('answers 204 with no body for an open record', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id));
    const response = await env.announceMove(clientId);
    expect({ status: response.status, text: response.text }).toEqual({ status: 204, text: '' });
  });

  it('is served for an awaiting record', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const clientId = await awaiting(env, session.id);
    expect((await env.announceMove(clientId)).status).toBe(204);
  });

  it('answers 409 client_closed for a closed record', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id));
    expect((await env.detach(clientId, 'other')).status).toBe(204);
    const response: JsonResponse = await env.announceMove(clientId);
    expect({ status: response.status, code: response.json?.error?.code }).toEqual({ status: 409, code: 'client_closed' });
  });

  it('answers 404 client_unknown for a clientId never issued', async () => {
    const env = await startClientsService();
    const response = await env.announceMove(NEVER_ISSUED);
    expect({ status: response.status, code: response.json?.error?.code }).toEqual({ status: 404, code: 'client_unknown' });
  });
});

describe('the client routes act for the person', () => {
  it('POST /v1/clients answers 403 person_only without the capability and opens no record', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const refused = await env.openClient(attachBody(session.id), { person: false });
    expectPersonOnly(refused.status, refused.json);
    expect(env.store.hookHost.rowsOf(session.id)).toEqual([]);
  });

  it('DELETE /v1/clients/:id answers 403 person_only without the capability and leaves the record open', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id));
    const response = await env.http('DELETE', `/v1/clients/${clientId}`, { body: { reason: 'other' }, person: false });
    expectPersonOnly(response.status, response.json);
    expect(env.stateOf(clientId)).toBe('open');
  });

  it('PATCH /v1/clients/:id answers 403 person_only without the capability', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    const response = await env.http('PATCH', `/v1/clients/${clientId}`, { body: { moving: true }, person: false });
    expectPersonOnly(response.status, response.json);
    stream.close();
    await env.waitForState(clientId, 'closed', 'the unannounced stream end closing the record');
  });
});

describe('the held stream of POST /v1/clients is an open stream', () => {
  it('is not ended by the request deadline and keeps sending keep-alive comments', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    await env.sweep(DEFAULT_TIMEOUT_MS + KEEP_ALIVE_MS);
    expect(stream.isEnded()).toBe(false);
    const comments = stream.frames.filter((frame) => frame.comment === 'keep-alive');
    expect(comments.length).toBeGreaterThan(1);
    expect(env.stateOf(clientId)).toBe('open');
  }, 60_000);

  it('is ended by retire, which marks the record awaiting first and writes the daemon.current frame', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    env.role.set('retiring');
    env.service.applyRole();
    await env.service.retire({ generation: 2, version: '1.2.4' });
    await stream.ended;
    expect(env.stateOf(clientId)).toBe('awaiting');
    expect(stream.frames.filter((frame) => frame.event === 'daemon.current')).toEqual([{ event: 'daemon.current', data: JSON.stringify({ generation: 2, version: '1.2.4' }) }]);
  });

  it('carries the daemon.stopping frame once when a stop begins', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { stream } = await env.attached(attachBody(session.id));
    env.service.beginDraining();
    const next = await stream.nextFrame();
    expect(next).toEqual({ event: 'daemon.stopping', data: '{}' });
  });
});
