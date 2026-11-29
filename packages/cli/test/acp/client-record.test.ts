import { pollUntil } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import { mcpServersOf } from '../../src/acp/mcp-servers.ts';
import { INITIALIZE, errorOf, startAgent } from '../acp-harness.ts';
import { SESSION } from '../fake-backend.ts';

const NEW_SESSION = { cwd: SESSION.cwd, mcpServers: [] };
const LOAD = { sessionId: SESSION.id, ...NEW_SESSION };

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const stdioSchemaError = (name: string): RegExp => new RegExp(`^the MCP servers passed with the session: invalid settings at /mcpServers/${escaped(name)}(:|/)`);

const refusedSessionNew = async (server: Record<string, unknown>) => {
  const harness = startAgent();
  await harness.peer.request('initialize', INITIALIZE);
  const failure = errorOf(await harness.peer.request('session/new', { cwd: SESSION.cwd, mcpServers: [server] }));
  expect(harness.runtime.calls.filter((call) => call.startsWith('createSession'))).toEqual([]);
  await harness.peer.close();
  return failure;
};

const recordedAgent = () => {
  const harness = startAgent();
  return { harness, log: harness.clientRecordLog };
};

describe('ACP attaches a record per session and detaches it when the connection ends (design §3.3, §4)', () => {
  it('attaches with startup at session/new', async () => {
    const { harness, log } = recordedAgent();
    await harness.peer.request('initialize', INITIALIZE);
    await harness.peer.request('session/new', NEW_SESSION);
    expect(log).toEqual([`attach:startup:${SESSION.id}`]);
    await harness.peer.close();
  });

  it('attaches with resume at session/load', async () => {
    const { harness, log } = recordedAgent();
    await harness.peer.request('initialize', INITIALIZE);
    await harness.peer.request('session/load', LOAD);
    expect(log).toEqual([`attach:resume:${SESSION.id}`]);
    await harness.peer.close();
  });

  it('detaches with other when the connection ends', async () => {
    const { harness, log } = recordedAgent();
    await harness.peer.request('initialize', INITIALIZE);
    await harness.peer.request('session/new', NEW_SESSION);
    await harness.peer.close();
    await pollUntil(() => log.length === 2, { description: 'the detach at the connection end', boundMs: 3000 });
    expect(log).toEqual([`attach:startup:${SESSION.id}`, `detach:other:${SESSION.id}`]);
  });
});

describe('MCP servers passed with an ACP session carrying a user-only key (design C2 row e)', () => {
  it.each(['headersHelper', 'keepEnv', 'hosts'])('refuses an http server carrying %s with the user-settings sentence', (key) => {
    const server = { type: 'http', name: 'docs', url: 'https://example.com/mcp', headers: [], [key]: key === 'headersHelper' ? '/bin/helper' : key === 'hosts' ? ['example.com'] : ['HOST_SURFACE_ID'] };
    expect(() => mcpServersOf([server] as never)).toThrow(`the MCP servers passed with the session: MCP server "docs": ${key} is only honored in user settings`);
  });

  it.each(['headersHelper', 'keepEnv', 'hosts'])('refuses a stdio server carrying %s with the schema error of the stdio server, not the user-settings sentence', (key) => {
    const server = { name: 'fx', command: 'node', args: [], env: [], [key]: key === 'headersHelper' ? '/bin/helper' : ['HOST_SURFACE_ID'] };
    let thrown: unknown;
    try {
      mcpServersOf([server] as never);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toMatch(stdioSchemaError('fx'));
    expect((thrown as Error).message).not.toContain('is only honored in user settings');
  });

  it.each([
    ['headersHelper', { type: 'http', name: 'docs', url: 'https://example.com/mcp', headers: [], headersHelper: '/bin/helper' }],
    ['keepEnv', { type: 'http', name: 'docs', url: 'https://example.com/mcp', headers: [], keepEnv: ['HOST_SURFACE_ID'] }],
    ['hosts', { type: 'http', name: 'docs', url: 'https://example.com/mcp', headers: [], hosts: ['example.com'] }],
  ])('answers session/new with an http server carrying %s with the user-settings sentence and creates no session', async (key, server) => {
    const failure = await refusedSessionNew(server);
    expect(failure.message).toContain(`the MCP servers passed with the session: MCP server "docs": ${key} is only honored in user settings`);
  });

  it.each([
    ['headersHelper', { name: 'docs', command: 'node', args: [], env: [], headersHelper: '/bin/helper' }],
    ['keepEnv', { name: 'docs', command: 'node', args: [], env: [], keepEnv: ['HOST_SURFACE_ID'] }],
    ['hosts', { name: 'docs', command: 'node', args: [], env: [], hosts: ['example.com'] }],
  ])('answers session/new with a stdio server carrying %s with the schema error of the stdio server and creates no session', async (_key, server) => {
    const failure = await refusedSessionNew(server);
    expect(failure.message).toMatch(stdioSchemaError('docs'));
    expect(failure.message).not.toContain('is only honored in user settings');
  });
});
