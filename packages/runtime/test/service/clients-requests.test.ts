import { describe, expect, it } from 'vitest';
import type { RunNotifier } from '../../src/service/notifier.ts';
import { NEVER_ISSUED, attachBody, expectAccepted, startClientsService } from './clients-harness.ts';
import type { ClientsEnv } from './clients-harness.ts';
import type { JsonResponse } from './helpers.ts';

const refusal = (response: JsonResponse) => ({ status: response.status, code: response.json?.error?.code });

const closedRecord = async (env: ClientsEnv, sessionId: string): Promise<string> => {
  const { clientId } = await env.attached(attachBody(sessionId));
  expect((await env.detach(clientId, 'other')).status).toBe(204);
  return clientId;
};

const awaitingRecord = async (env: ClientsEnv, sessionId: string): Promise<string> => {
  const { clientId, stream } = await env.attached(attachBody(sessionId));
  expectAccepted(await env.announceMove(clientId));
  stream.close();
  await env.waitForState(clientId, 'awaiting', 'the moved record awaiting');
  return clientId;
};

const busySession = async (env: ClientsEnv) => {
  const session = await env.createSession();
  const busy = await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'busy' } });
  expect(busy.status).toBe(202);
  return session;
};

describe('§3.3 a request naming a closed record or a clientId never issued', () => {
  it('POST /v1/sessions/:id/runs answers 409 client_closed for a closed record and creates no run', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const clientId = await closedRecord(env, session.id);
    const response = await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'x' }, headers: env.as(clientId) });
    expect(refusal(response)).toEqual({ status: 409, code: 'client_closed' });
    expect(env.store.listRuns(session.id)).toEqual([]);
  });

  it('POST /v1/sessions/:id/runs answers 404 client_unknown for a clientId never issued and creates no run', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const response = await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'x' }, headers: env.as(NEVER_ISSUED) });
    expect(refusal(response)).toEqual({ status: 404, code: 'client_unknown' });
    expect(env.store.listRuns(session.id)).toEqual([]);
  });

  it('POST /v1/sessions/:id/inbox answers 409 client_closed for a closed record and adds no row', async () => {
    const env = await startClientsService();
    const session = await busySession(env);
    const clientId = await closedRecord(env, session.id);
    const response = await env.http('POST', `/v1/sessions/${session.id}/inbox`, { body: { delivery: 'queue', text: 'x' }, headers: env.as(clientId) });
    expect(refusal(response)).toEqual({ status: 409, code: 'client_closed' });
    expect(env.store.inbox.list(session.id)).toEqual([]);
  });

  it('POST /v1/sessions/:id/inbox answers 404 client_unknown for a clientId never issued and adds no row', async () => {
    const env = await startClientsService();
    const session = await busySession(env);
    const response = await env.http('POST', `/v1/sessions/${session.id}/inbox`, { body: { delivery: 'queue', text: 'x' }, headers: env.as(NEVER_ISSUED) });
    expect(refusal(response)).toEqual({ status: 404, code: 'client_unknown' });
    expect(env.store.inbox.list(session.id)).toEqual([]);
  });

  it('GET /v1/sessions/:id answers 409 client_closed for a closed record', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const clientId = await closedRecord(env, session.id);
    expect(refusal(await env.http('GET', `/v1/sessions/${session.id}`, { headers: env.as(clientId) }))).toEqual({ status: 409, code: 'client_closed' });
  });

  it('GET /v1/sessions/:id answers 404 client_unknown for a clientId never issued', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    expect(refusal(await env.http('GET', `/v1/sessions/${session.id}`, { headers: env.as(NEVER_ISSUED) }))).toEqual({ status: 404, code: 'client_unknown' });
  });

  it('serves a run request naming an awaiting record and records its clientId', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const clientId = await awaitingRecord(env, session.id);
    const response = await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'x' }, headers: env.as(clientId) });
    expect(response.status).toBe(202);
    expect(env.store.getRun(response.json.run.id)?.clientId).toBe(clientId);
  });

  it('serves an inbox request naming an awaiting record and records its clientId', async () => {
    const env = await startClientsService();
    const session = await busySession(env);
    const clientId = await awaitingRecord(env, session.id);
    const response = await env.http('POST', `/v1/sessions/${session.id}/inbox`, { body: { delivery: 'queue', text: 'x' }, headers: env.as(clientId) });
    expect(response.status).toBe(201);
    expect(env.store.inbox.list(session.id).map((row) => row.clientId)).toEqual([clientId]);
  });

  it('serves a read naming an awaiting record', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const clientId = await awaitingRecord(env, session.id);
    const response = await env.http('GET', `/v1/sessions/${session.id}`, { headers: env.as(clientId) });
    expect(response.status).toBe(200);
    expect(response.json.session.id).toBe(session.id);
  });
});

describe('§3.1 runs and inbox rows record the clientId of the request', () => {
  it('a run created by a request naming an open record records that clientId', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id));
    const response = await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'x' }, headers: env.as(clientId) });
    expect(response.status).toBe(202);
    expect(env.store.getRun(response.json.run.id)?.clientId).toBe(clientId);
  });

  it('an inbox row added by a request naming an open record records that clientId', async () => {
    const env = await startClientsService();
    const session = await busySession(env);
    const { clientId } = await env.attached(attachBody(session.id));
    const response = await env.http('POST', `/v1/sessions/${session.id}/inbox`, { body: { delivery: 'queue', text: 'x' }, headers: env.as(clientId) });
    expect(response.status).toBe(201);
    expect(env.store.inbox.list(session.id).map((row) => row.clientId)).toEqual([clientId]);
  });
});

describe('§3.1 a root run no client created takes the record chosen in its creating transaction (plan C1 D2, C2 b)', () => {
  const twoFollowing = async (env: ClientsEnv, sessionId: string) => {
    const a = await env.attached(attachBody(sessionId, { values: { SURFACE_ID: 'a' } }));
    await env.sweep(1);
    const b = await env.attached(attachBody(sessionId, { values: { SURFACE_ID: 'b' } }));
    await env.sweep(1);
    await env.attached(attachBody(sessionId, { kind: 'print', follows: false }));
    await env.sweep(1);
    return { a: a.clientId, b: b.clientId };
  };

  it('a Run API request without a clientId takes the following record that acted last', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { b } = await twoFollowing(env, session.id);
    const response = await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'x' } });
    expect(response.status).toBe(202);
    expect(env.store.getRun(response.json.run.id)?.clientId).toBe(b);
  });

  it('an issue-watch run (asked in process, with no clientId) takes the following record that acted last', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const { b } = await twoFollowing(env, session.id);
    const answered = await env.service.askAsPerson('POST', `/v1/sessions/${session.id}/runs`, { input: 'watch' }, new AbortController().signal);
    expect(answered.status).toBe(202);
    const runId = (answered.body as { run: { id: string } }).run.id;
    expect(env.store.getRun(runId)?.clientId).toBe(b);
  });

  it('a peer-message run takes the following record of the receiving session that acted last', async () => {
    const env = await startClientsService();
    const notifier = env.notifier as unknown as RunNotifier;
    const alice = await env.createSession();
    const bob = await env.createSession();
    await env.http('PATCH', `/v1/sessions/${alice.id}`, { body: { name: 'alice' }, contentType: 'application/merge-patch+json' });
    await env.http('PATCH', `/v1/sessions/${bob.id}`, { body: { name: 'bob', inbound: 'hold' }, contentType: 'application/merge-patch+json' });
    const { b } = await twoFollowing(env, bob.id);
    const unwatchAlice = notifier.watchSession(alice.id, () => undefined);
    const unwatchBob = notifier.watchSession(bob.id, () => undefined);
    try {
      const held = await env.http('POST', '/v1/sessions/messages', { body: { to: 'bob', text: 'please review', fromSessionId: alice.id } });
      expect(held.json).toMatchObject({ outcome: 'held' });
      const listed = await env.http('GET', `/v1/sessions/${bob.id}/messages?state=held`);
      const messageId: string = listed.json.messages[0].id;
      expect((await env.http('POST', `/v1/sessions/${bob.id}/messages/${messageId}/resolve`, { body: { decision: 'accept' } })).status).toBe(200);
      expect(env.store.listRuns(bob.id).map((run) => run.clientId)).toEqual([b]);
    } finally {
      unwatchAlice();
      unwatchBob();
    }
  });
});
