import { describe, expect, it } from 'vitest';
import { CLIENT_ID_HEADER } from '@momonga/protocol';
import type { McpAuthorizationView, McpServerView } from '@momonga/protocol';
import { NEVER_ISSUED, attachBody, startClientsService } from './clients-harness.ts';
import type { ClientsEnv } from './clients-harness.ts';
import { startService, unusedMcpAdmin } from './helpers.ts';
import type { JsonResponse, ServiceEnv } from './helpers.ts';

const VIEW: McpAuthorizationView = { server: 'remote', status: 'awaiting_user', startedAt: 1, expiresAt: 2, url: 'https://auth.example.test/authorize?x=1' };
const SERVER: McpServerView = { name: 'remote', scope: 'user', transport: 'http', url: 'https://mcp.example.test/mcp', auth: 'required' };

const answerOf = (response: JsonResponse, clientId: string) => ({ status: response.status, body: JSON.stringify(response.json).replaceAll(clientId, '<client>') });

const RUN_ROUTES: ReadonlyArray<{ name: string; send(env: ClientsEnv, sessionId: string, clientId: string): Promise<JsonResponse> }> = [
  { name: 'POST /v1/sessions/:id/runs', send: (env, sessionId, clientId) => env.http('POST', `/v1/sessions/${sessionId}/runs`, { body: { input: 'x' }, headers: env.as(clientId) }) },
  { name: 'POST /v1/sessions/:id/compact', send: (env, sessionId, clientId) => env.http('POST', `/v1/sessions/${sessionId}/compact`, { body: {}, headers: env.as(clientId) }) },
  { name: 'POST /v1/sessions/:id/inbox', send: (env, sessionId, clientId) => env.http('POST', `/v1/sessions/${sessionId}/inbox`, { body: { delivery: 'queue', text: 'x' }, headers: env.as(clientId) }) },
];

const recordOf = async (env: ClientsEnv, sessionId: string | undefined, kind: 'tui' | 'command' = 'tui'): Promise<string> => (await env.attached(attachBody(sessionId, kind === 'command' ? { kind, source: 'command', follows: false } : {}))).clientId;

describe('a client record is used only on the routes of its own session', () => {
  it.each(RUN_ROUTES)('$name refuses the record of another session exactly as a clientId never issued, and creates nothing', async (route) => {
    const env = await startClientsService();
    const own = await env.createSession();
    const other = await env.createSession();
    const clientId = await recordOf(env, own.id);
    const refused = await route.send(env, other.id, clientId);
    const neverIssued = await route.send(env, other.id, NEVER_ISSUED);
    expect(answerOf(refused, clientId)).toEqual(answerOf(neverIssued, NEVER_ISSUED));
    expect(refused.status).toBe(404);
    expect(env.store.listRuns(other.id)).toEqual([]);
    expect(env.store.inbox.list(other.id)).toEqual([]);
  });

  it.each(RUN_ROUTES)('$name refuses a record that names no session exactly as a clientId never issued', async (route) => {
    const env = await startClientsService();
    const session = await env.createSession();
    const clientId = await recordOf(env, undefined, 'command');
    expect(answerOf(await route.send(env, session.id, clientId), clientId)).toEqual(answerOf(await route.send(env, session.id, NEVER_ISSUED), NEVER_ISSUED));
  });

  it('POST /v1/sessions/:id/runs accepts the record of that session and the run carries it', async () => {
    const env = await startClientsService();
    const session = await env.createSession();
    const clientId = await recordOf(env, session.id);
    expect((await RUN_ROUTES[0]!.send(env, session.id, clientId)).status).toBe(202);
    expect(env.store.listRuns(session.id).map((run) => run.clientId)).toEqual([clientId]);
  });

  it('a request of another session that does not use the record is still answered', async () => {
    const env = await startClientsService();
    const own = await env.createSession();
    const other = await env.createSession();
    const clientId = await recordOf(env, own.id);
    expect((await env.http('GET', `/v1/sessions/${other.id}`, { headers: env.as(clientId) })).status).toBe(200);
  });
});

const mcpService = async () => {
  const calls: unknown[][] = [];
  const env = await startService({
    mcp: {
      ...unusedMcpAdmin,
      servers: (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve([SERVER]);
      },
      startAuthorization: (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve(VIEW);
      },
      folderServers: (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve([SERVER]);
      },
    },
  });
  return { env, calls };
};

const storedRecord = (env: ServiceEnv, sessionId: string | undefined): string => {
  const attached = env.store.clients.attach({ ...(sessionId === undefined ? {} : { sessionId }), kind: sessionId === undefined ? 'command' : 'tui', source: sessionId === undefined ? 'command' : 'startup', follows: sessionId !== undefined, values: { SECRET: 'of-the-record' }, pid: 4242, startedAt: '2026-11-28T11:34:59.845Z' });
  if (attached.kind !== 'attached') throw new Error(`the client could not be attached: ${attached.code}`);
  return attached.record.clientId;
};

const MCP_ROUTES: ReadonlyArray<{ name: string; send(env: ServiceEnv, sessionId: string, clientId: string): Promise<JsonResponse> }> = [
  { name: 'GET /v1/sessions/:id/mcp/servers', send: (env, sessionId, clientId) => env.http('GET', `/v1/sessions/${sessionId}/mcp/servers`, { headers: { [CLIENT_ID_HEADER]: clientId } }) },
  { name: 'POST /v1/sessions/:id/mcp/servers/:name/authorization', send: (env, sessionId, clientId) => env.http('POST', `/v1/sessions/${sessionId}/mcp/servers/remote/authorization`, { headers: { [CLIENT_ID_HEADER]: clientId } }) },
];

describe('the MCP routes of a session use only the record of that session', () => {
  it.each(MCP_ROUTES)('$name refuses the record of another session exactly as a clientId never issued, and reads no values', async (route) => {
    const { env, calls } = await mcpService();
    const own = await env.createSession();
    const other = await env.createSession();
    const clientId = storedRecord(env, own.id);
    const refused = await route.send(env, other.id, clientId);
    const neverIssued = await route.send(env, other.id, NEVER_ISSUED);
    expect(answerOf(refused, clientId)).toEqual(answerOf(neverIssued, NEVER_ISSUED));
    expect(calls).toEqual([]);
  });

  it.each(MCP_ROUTES)('$name passes the record of its own session', async (route) => {
    const { env, calls } = await mcpService();
    const session = await env.createSession();
    const clientId = storedRecord(env, session.id);
    expect((await route.send(env, session.id, clientId)).status).toBeLessThan(300);
    expect(calls.map((call) => call.at(-1))).toEqual([clientId]);
  });

  it('the folder route passes a command record, which names no session', async () => {
    const { env, calls } = await mcpService();
    const clientId = storedRecord(env, undefined);
    expect((await env.http('POST', '/v1/mcp/servers', { body: { cwd: env.layout.project, env: { PATH: '/usr/bin' } }, headers: { [CLIENT_ID_HEADER]: clientId } })).status).toBe(200);
    expect(calls.map((call) => call.at(-1))).toEqual([clientId]);
  });
});
