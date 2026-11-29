import { pollUntil } from '@momonga/testkit';
import type { TestContext } from 'vitest';
import { describe, expect, it } from 'vitest';
import { createClientRecord } from '../../src/client/client-record.ts';
import { virtualClock } from '../fake-supervisor.ts';
import { CLIENT_ID_HEADER, FAKE_PERSON_CAPABILITY, REPORT, clientRequests, fakeDaemon, otherRequests, runtimeClientOf } from './client-fixtures.ts';
import type { FakeDaemon } from './client-fixtures.ts';

const WAIT = { boundMs: 3000 };

const recordOn = async (context: TestContext, kind: 'tui' | 'print' | 'acp' | 'command' = 'tui') => {
  const daemon = await fakeDaemon(context);
  const client = runtimeClientOf(context, daemon);
  const controller = new AbortController();
  context.onTestFinished(() => controller.abort());
  const record = createClientRecord({
    client,
    kind,
    follows: kind === 'tui',
    report: () => REPORT,
    clock: virtualClock(),
    random: () => 0.5,
    reconnectBoundMs: 1000,
    restoreConnection: async () => undefined,
    signal: controller.signal,
  });
  return { daemon, client, record };
};

const headerOf = (daemon: FakeDaemon, method: string, url: string): (string | string[] | undefined)[] =>
  daemon.seen.filter((entry) => entry.method === method && entry.url === url).map((entry) => entry.headers[CLIENT_ID_HEADER]);

describe('POST /v1/clients, DELETE and PATCH on the wire (design §3.3)', () => {
  it('attaches with the person capability and the record body, and holds the stream', async (context) => {
    const { daemon, record } = await recordOn(context);
    expect(await record.open({ sessionId: 'session-1', source: 'startup' })).toBe('client-1');
    const [attach] = clientRequests(daemon);
    expect(attach?.method).toBe('POST');
    expect(attach?.headers['momonga-person-capability']).toBe(FAKE_PERSON_CAPABILITY);
    expect(attach?.body).toEqual({ sessionId: 'session-1', kind: 'tui', source: 'startup', follows: true, ...REPORT });
    expect(daemon.heldStreams()).toBe(1);
  });

  it('detaches with DELETE /v1/clients/:clientId and its reason', async (context) => {
    const { daemon, record } = await recordOn(context, 'print');
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await record.detach('other');
    expect(clientRequests(daemon).slice(1).map(({ method, url, body }) => ({ method, url, body }))).toEqual([{ method: 'DELETE', url: '/v1/clients/client-1', body: { reason: 'other' } }]);
  });

  it('announces a move with PATCH /v1/clients/:clientId { moving: true }', async (context) => {
    const { daemon, record } = await recordOn(context);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await record.announceMove();
    expect(clientRequests(daemon).slice(1).map(({ method, url, body }) => ({ method, url, body }))).toEqual([{ method: 'PATCH', url: '/v1/clients/client-1', body: { moving: true } }]);
  });

  it('replaces the record it leaves in the attach of /clear, with no DELETE', async (context) => {
    const { daemon, record } = await recordOn(context);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await record.open({ sessionId: 'session-2', source: 'clear' });
    expect(clientRequests(daemon).map(({ method, body }) => ({ method, body }))).toEqual([
      { method: 'POST', body: { sessionId: 'session-1', kind: 'tui', source: 'startup', follows: true, ...REPORT } },
      { method: 'POST', body: { sessionId: 'session-2', kind: 'tui', source: 'clear', follows: true, ...REPORT, replaces: 'client-1' } },
    ]);
  });
});

describe('every request of a client carries momonga-client-id with its record\'s id (design §3.1)', () => {
  it('sends the header on a run, an input, an approval and a read', async (context) => {
    const { daemon, client, record } = await recordOn(context);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await client.createRun('session-1', 'go').catch(() => undefined);
    await client.inboxAdd('session-1', 'steer', 'more').catch(() => undefined);
    await client.resolveApproval('approval-1', 'allow').catch(() => undefined);
    await client.getSession('session-1').catch(() => undefined);
    expect(otherRequests(daemon).map((entry) => [entry.method, entry.headers[CLIENT_ID_HEADER]])).toEqual([
      ['POST', 'client-1'],
      ['POST', 'client-1'],
      ['POST', 'client-1'],
      ['GET', 'client-1'],
    ]);
  });

  it('sends the new id after /clear', async (context) => {
    const { daemon, client, record } = await recordOn(context);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await record.open({ sessionId: 'session-2', source: 'clear' });
    await client.createRun('session-2', 'go').catch(() => undefined);
    expect(headerOf(daemon, 'POST', '/v1/sessions/session-2/runs')).toEqual(['client-2']);
  });
});

describe.each([
  [409, 'client_closed', 'POST', '/v1/sessions/session-1/runs'],
  [404, 'client_unknown', 'POST', '/v1/sessions/session-1/inbox'],
])('a request answered %i %s (design §3.3, C2 row l)', (status, code, method, url) => {
  it('attaches again with resume and its report, then repeats the request with the new id', async (context) => {
    const { daemon, client, record } = await recordOn(context);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    daemon.refuseNext(method, url, { status, code });
    const sent = url.endsWith('/runs') ? client.createRun('session-1', 'go') : client.inboxAdd('session-1', 'steer', 'more');
    await sent.catch(() => undefined);
    expect(clientRequests(daemon).map((entry) => entry.body)).toEqual([
      { sessionId: 'session-1', kind: 'tui', source: 'startup', follows: true, ...REPORT },
      { sessionId: 'session-1', kind: 'tui', source: 'resume', follows: true, ...REPORT },
    ]);
    expect(headerOf(daemon, method, url)).toEqual(['client-1', 'client-2']);
    expect(record.clientId).toBe('client-2');
  });
});

describe('a reconnect answered 503 moved by a retiring generation (design §3.3, C2 row j)', () => {
  it('is sent again to the serving generation with the same clientId', async (context) => {
    const { daemon, record } = await recordOn(context);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    daemon.answerAttach({ kind: 'refused', status: 503, code: 'moved', retryAfter: '0' }, { kind: 'attached', clientId: 'client-1' });
    daemon.dropStreams();
    await pollUntil(() => daemon.heldStreams() === 1 && clientRequests(daemon).length === 3, { description: 'the stream on the serving generation', ...WAIT });
    expect(clientRequests(daemon).slice(1).map((entry) => entry.body)).toEqual([
      { sessionId: 'session-1', kind: 'tui', source: 'reconnect', follows: true, ...REPORT, clientId: 'client-1' },
      { sessionId: 'session-1', kind: 'tui', source: 'reconnect', follows: true, ...REPORT, clientId: 'client-1' },
    ]);
    expect(record.clientId).toBe('client-1');
  });
});

describe('a request refused again after the new attach (design §3.3, C2 row l)', () => {
  it('is repeated once only and fails with the second refusal, with no second attach', async (context) => {
    const { daemon, client, record } = await recordOn(context);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    daemon.refuseNext('POST', '/v1/sessions/session-1/runs', { status: 409, code: 'client_closed' });
    daemon.refuseNext('POST', '/v1/sessions/session-1/runs', { status: 409, code: 'client_closed' });
    await expect(client.createRun('session-1', 'go')).rejects.toMatchObject({ status: 409, code: 'client_closed' });
    expect(clientRequests(daemon).map((entry) => (entry.body as Record<string, unknown>)['source'])).toEqual(['startup', 'resume']);
    expect(headerOf(daemon, 'POST', '/v1/sessions/session-1/runs')).toEqual(['client-1', 'client-2']);
  });
});

describe.each([
  [409, 'client_closed'],
  [404, 'client_unknown'],
])('a folder command whose request is answered %i %s (design §3.3: only startup, resume, clear and command open a record)', (status, code) => {
  it('attaches again with command and no session, and repeats the request once with the new id', async (context) => {
    const { daemon, client, record } = await recordOn(context, 'command');
    await record.open({ source: 'command' });
    daemon.refuseNext('GET', '/v1/sessions/session-1', { status, code });
    await client.getSession('session-1').catch(() => undefined);
    expect(clientRequests(daemon).map((entry) => entry.body)).toEqual([
      { kind: 'command', source: 'command', follows: false, ...REPORT },
      { kind: 'command', source: 'command', follows: false, ...REPORT },
    ]);
    expect(headerOf(daemon, 'GET', '/v1/sessions/session-1')).toEqual(['client-1', 'client-2']);
  });
});
