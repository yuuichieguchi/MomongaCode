import { describe, expect, it } from 'vitest';
import { mcpServersOf } from '../../src/acp/mcp-servers.ts';
import { INITIALIZE, resultOf, startAgent } from '../acp-harness.ts';
import { SESSION } from '../fake-backend.ts';

const NEW_SESSION = { cwd: SESSION.cwd, mcpServers: [] };

describe('what ACP shows at session/new, session/load and the connection end is unchanged (design §3.3)', () => {
  it('answers session/new and session/load with the session and closes cleanly', async () => {
    const created = startAgent();
    await created.peer.request('initialize', INITIALIZE);
    expect(resultOf(await created.peer.request('session/new', NEW_SESSION))).toMatchObject({ sessionId: SESSION.id });
    await created.peer.close();
    const loaded = startAgent();
    await loaded.peer.request('initialize', INITIALIZE);
    expect(resultOf(await loaded.peer.request('session/load', { sessionId: SESSION.id, ...NEW_SESSION }))).toMatchObject({ modes: expect.any(Object) });
    await loaded.peer.close();
  });

  it('translates servers without user-only keys as today', () => {
    expect(mcpServersOf([{ type: 'http', name: 'docs', url: 'https://example.com/mcp', headers: [{ name: 'Authorization', value: 'Bearer x' }] }])).toEqual({ docs: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer x' } } });
  });
});
