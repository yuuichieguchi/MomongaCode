import { describe, expect, it } from 'vitest';
import { CLIENT_ID_HEADER } from '@momonga/protocol';
import type { McpAuthorizationView, McpServerView } from '@momonga/protocol';
import { startService, unusedMcpAdmin } from './helpers.ts';
import type { ServiceEnv } from './helpers.ts';

const VIEW: McpAuthorizationView = { server: 'remote', status: 'awaiting_user', startedAt: 1, expiresAt: 2, url: 'https://auth.example.test/authorize?x=1' };
const SERVER: McpServerView = { name: 'remote', scope: 'user', transport: 'http', url: 'https://mcp.example.test/mcp', auth: 'required' };

type Port = 'servers' | 'startAuthorization' | 'folderServers' | 'startFolderAuthorization';

const recordingService = async () => {
  const calls: Partial<Record<Port, unknown[][]>> = {};
  const record = (port: Port, args: unknown[]): void => {
    (calls[port] ??= []).push(args);
  };
  const env = await startService({
    mcp: {
      ...unusedMcpAdmin,
      servers: (...args: unknown[]) => {
        record('servers', args);
        return Promise.resolve([SERVER]);
      },
      startAuthorization: (...args: unknown[]) => {
        record('startAuthorization', args);
        return Promise.resolve(VIEW);
      },
      folderServers: (...args: unknown[]) => {
        record('folderServers', args);
        return Promise.resolve([SERVER]);
      },
      startFolderAuthorization: (...args: unknown[]) => {
        record('startFolderAuthorization', args);
        return Promise.resolve(VIEW);
      },
    },
  });
  return { env, calls };
};

const attachedClientId = (env: ServiceEnv, sessionId: string | undefined): string => {
  const attached = env.store.clients.attach({ ...(sessionId === undefined ? {} : { sessionId }), kind: 'tui', source: 'startup', follows: true, values: {}, pid: 4242, startedAt: '2026-11-28T11:34:59.845Z' });
  if (attached.kind !== 'attached') throw new Error(`the client could not be attached: ${attached.code}`);
  return attached.record.clientId;
};

const ROUTES: ReadonlyArray<{ port: Port; argumentsBefore: number; status: number; send(env: ServiceEnv, headersOf: (sessionId: string | undefined) => Record<string, string>): Promise<{ status: number }> }> = [
  {
    port: 'servers',
    argumentsBefore: 2,
    status: 200,
    send: async (env, headersOf) => {
      const { id } = await env.createSession();
      return env.http('GET', `/v1/sessions/${id}/mcp/servers`, { headers: headersOf(id) });
    },
  },
  {
    port: 'startAuthorization',
    argumentsBefore: 3,
    status: 202,
    send: async (env, headersOf) => {
      const { id } = await env.createSession();
      return env.http('POST', `/v1/sessions/${id}/mcp/servers/remote/authorization`, { headers: headersOf(id) });
    },
  },
  {
    port: 'folderServers',
    argumentsBefore: 2,
    status: 200,
    send: (env, headersOf) => env.http('POST', '/v1/mcp/servers', { body: { cwd: env.layout.project, env: { PATH: '/usr/bin' } }, headers: headersOf(undefined) }),
  },
  {
    port: 'startFolderAuthorization',
    argumentsBefore: 3,
    status: 202,
    send: (env, headersOf) => env.http('POST', '/v1/mcp/servers/remote/authorization', { body: { cwd: env.layout.project, env: { PATH: '/usr/bin' } }, headers: headersOf(undefined) }),
  },
];

describe('the MCP admin routes pass the client id of the request to the MCP admin port', () => {
  it.each(ROUTES)('$port gets the momonga-client-id header as its last argument', async (route) => {
    const { env, calls } = await recordingService();
    const sent: string[] = [];
    expect(
      (
        await route.send(env, (sessionId) => {
          const clientId = attachedClientId(env, sessionId);
          sent.push(clientId);
          return { [CLIENT_ID_HEADER]: clientId };
        })
      ).status,
    ).toBe(route.status);
    const [clientId] = sent;
    const recorded = calls[route.port] ?? [];
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toHaveLength(route.argumentsBefore + 1);
    expect(recorded[0]?.at(-1)).toBe(clientId);
  });

  it.each(ROUTES)('$port gets no client id argument when the request has no momonga-client-id header', async (route) => {
    const { env, calls } = await recordingService();
    expect((await route.send(env, () => ({}))).status).toBe(route.status);
    const recorded = calls[route.port] ?? [];
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toHaveLength(route.argumentsBefore);
    expect(recorded[0]?.at(-1)).toBeInstanceOf(AbortSignal);
  });
});
