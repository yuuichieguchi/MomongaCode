import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { HELPER_AUTHORIZATION, SERVER, clientFixture, gatedServer, runOf, sessionOf, toolSetOf } from './mcp-client-fixtures.ts';
import { signalNever } from './helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const staticServer = (url: string) => ({ mcpServers: { [SERVER]: { type: 'http', url, headers: { Authorization: HELPER_AUTHORIZATION, 'X-Surface': '${SURFACE_ID:-none}' } } } });

describe('a server without headersHelper or keepEnv keeps main behaviour (10.2)', () => {
  it('connects with its static headers and resolves an undeclared name from the session env', async () => {
    const gate = await gatedServer();
    const f = await clientFixture({ user: staticServer(gate.url) });
    const session = sessionOf(f.store, f.temp.project);

    const set = await toolSetOf(f, session, await runOf(f.store, session.id));

    expect(set.tools.some((tool) => tool.name.includes('echo'))).toBe(true);
    expect(gate.rpc('server/discover').map((record) => [record.authorization, record.headers['x-surface']])).toEqual([[HELPER_AUTHORIZATION, 'from-session-env']]);
    expect(f.sandbox.spawned).toEqual([]);
  });

  it('shares one pool between two runs of one session', async () => {
    const gate = await gatedServer();
    const f = await clientFixture({ user: staticServer(gate.url) });
    const session = sessionOf(f.store, f.temp.project);

    await toolSetOf(f, session, await runOf(f.store, session.id));
    await toolSetOf(f, session, await runOf(f.store, session.id));

    expect(f.runPools).toHaveLength(1);
  });

  it('reports a static Authorization as static_header in /mcp', async () => {
    const gate = await gatedServer();
    const f = await clientFixture({ user: staticServer(gate.url) });
    const session = sessionOf(f.store, f.temp.project);

    const views = await f.admin.servers(session.id, signalNever());

    expect(views.map((view) => [view.name, view.auth])).toEqual([[SERVER, 'static_header']]);
  });
});
