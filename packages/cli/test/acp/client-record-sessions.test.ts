import type { TestContext } from 'vitest';
import { describe, expect, it } from 'vitest';
import { createClientRecord } from '../../src/client/client-record.ts';
import type { RuntimeClient } from '../../src/client/runtime-client.ts';
import { virtualClock } from '../fake-supervisor.ts';
import { CLIENT_ID_HEADER, REPORT, clientRequests, fakeDaemon, runtimeClientOf } from '../client/client-fixtures.ts';
import type { FakeDaemon } from '../client/client-fixtures.ts';

const sessionOn = async (context: TestContext, connection: RuntimeClient, sessionId: string) => {
  const controller = new AbortController();
  context.onTestFinished(() => controller.abort());
  const client = connection.view();
  const record = createClientRecord({ client, kind: 'acp', follows: false, report: () => REPORT, clock: virtualClock(), random: () => 0.5, reconnectBoundMs: 1000, restoreConnection: async () => undefined, signal: controller.signal });
  await record.open({ sessionId, source: 'startup' });
  return { client, record };
};

const twoSessions = async (context: TestContext) => {
  const daemon = await fakeDaemon(context);
  const connection = runtimeClientOf(context, daemon);
  const first = await sessionOn(context, connection, 'session-1');
  const second = await sessionOn(context, connection, 'session-2');
  return { daemon, first, second };
};

const headersOn = (daemon: FakeDaemon, prefix: string): (string | string[] | undefined)[] =>
  daemon.seen.filter((entry) => entry.url.startsWith(prefix)).map((entry) => entry.headers[CLIENT_ID_HEADER]);

type Route = readonly [string, string, (client: RuntimeClient, sessionId: string) => Promise<unknown>];

const ROUTES: readonly Route[] = [
  ['a run', '/runs', (client, sessionId) => client.createRun(sessionId, 'go')],
  ['an inbox row', '/inbox', (client, sessionId) => client.inboxAdd(sessionId, 'steer', 'more')],
  ['a session patch', '', (client, sessionId) => client.updateSession(sessionId, { name: 'n' })],
  ['the MCP servers of the session', '', (client, sessionId) => client.setMcpServers(sessionId, {})],
  ['the MCP authorization of the session', '/mcp', (client, sessionId) => client.mcpAuthorization(sessionId, 'docs')],
];

describe('two ACP sessions on one connection each carry their own record id (design §3.1, §3.3, plan D3)', () => {
  it('opens one record per session, client-1 for the first and client-2 for the second', async (context) => {
    const { daemon, first, second } = await twoSessions(context);
    expect(clientRequests(daemon).map((entry) => entry.body)).toEqual([
      { sessionId: 'session-1', kind: 'acp', source: 'startup', follows: false, ...REPORT },
      { sessionId: 'session-2', kind: 'acp', source: 'startup', follows: false, ...REPORT },
    ]);
    expect([first.record.clientId, second.record.clientId]).toEqual(['client-1', 'client-2']);
  });

  for (const [name, suffix, send] of ROUTES) {
    it(`sends ${name} of each session with that session's id, never the other's and never none`, async (context) => {
      const { daemon, first, second } = await twoSessions(context);
      await send(first.client, 'session-1').catch(() => undefined);
      await send(second.client, 'session-2').catch(() => undefined);
      expect(headersOn(daemon, `/v1/sessions/session-1${suffix}`)).toEqual(['client-1']);
      expect(headersOn(daemon, `/v1/sessions/session-2${suffix}`)).toEqual(['client-2']);
    });
  }

  it('sends an approval answer through a session\'s client with that session\'s id', async (context) => {
    const { daemon, first, second } = await twoSessions(context);
    await second.client.resolveApproval('ap-2', 'o1').catch(() => undefined);
    await first.client.resolveApproval('ap-1', 'o1').catch(() => undefined);
    expect(headersOn(daemon, '/v1/approvals/ap-1')).toEqual(['client-1']);
    expect(headersOn(daemon, '/v1/approvals/ap-2')).toEqual(['client-2']);
  });

  it('on client_closed attaches that session again with resume and repeats once with the new id, leaving the other session as it was', async (context) => {
    const { daemon, first, second } = await twoSessions(context);
    daemon.refuseNext('POST', '/v1/sessions/session-2/runs', { status: 409, code: 'client_closed' });
    await second.client.createRun('session-2', 'go').catch(() => undefined);
    await first.client.createRun('session-1', 'go').catch(() => undefined);
    expect(clientRequests(daemon).map((entry) => entry.body)).toEqual([
      { sessionId: 'session-1', kind: 'acp', source: 'startup', follows: false, ...REPORT },
      { sessionId: 'session-2', kind: 'acp', source: 'startup', follows: false, ...REPORT },
      { sessionId: 'session-2', kind: 'acp', source: 'resume', follows: false, ...REPORT },
    ]);
    expect(headersOn(daemon, '/v1/sessions/session-2/runs')).toEqual(['client-2', 'client-3']);
    expect(headersOn(daemon, '/v1/sessions/session-1/runs')).toEqual(['client-1']);
    expect([first.record.clientId, second.record.clientId]).toEqual(['client-1', 'client-3']);
  });
});
