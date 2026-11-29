import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { SERVER, clientFixture, clientOf, gatedServer, helperServer, runOf, sessionOf, toolSetOf } from './mcp-client-fixtures.ts';
import type { ClientFixture } from './mcp-client-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const declaringServer = (url: string) => ({ mcpServers: { [SERVER]: { type: 'http', url, keepEnv: ['SURFACE_ID'], headers: { Authorization: 'Bearer ${SURFACE_ID}', 'X-Surface': '${SURFACE_ID}' } } } });

const surfacesSeen = (gate: Awaited<ReturnType<typeof gatedServer>>): Array<string | string[] | undefined> => gate.rpc('server/discover').map((record) => record.headers['x-surface']);

const runFor = async (f: ClientFixture, values: Record<string, string>) => {
  const session = sessionOf(f.store, f.temp.project);
  const clientId = clientOf(f.store, session.id, values);
  return toolSetOf(f, session, await runOf(f.store, session.id, clientId));
};

describe('${VAR} of a declared name resolves from the client record of the run (10.2, 3.2)', () => {
  it('sends the record value in the headers, not the session env value', async () => {
    const gate = await gatedServer();
    gate.answer = () => 'forward';
    const f = await clientFixture({ user: declaringServer(gate.url) });

    await runFor(f, { SURFACE_ID: 's1' });

    expect(surfacesSeen(gate)).toEqual(['s1']);
  });

  it('skips the server when the run has no record, even when the session env has the name', async () => {
    const gate = await gatedServer();
    gate.answer = () => 'forward';
    const f = await clientFixture({ user: declaringServer(gate.url) });
    const session = sessionOf(f.store, f.temp.project);

    const set = await toolSetOf(f, session, await runOf(f.store, session.id));

    expect(gate.records).toEqual([]);
    expect(set.notices.filter((notice) => notice.startsWith(`MCP server ${SERVER} was skipped: `) && notice.includes('SURFACE_ID'))).toHaveLength(1);
  });

  it('skips the server for a run whose record closed before the run start', async () => {
    const gate = await gatedServer();
    gate.answer = () => 'forward';
    const f = await clientFixture({ user: declaringServer(gate.url) });
    const session = sessionOf(f.store, f.temp.project);
    const clientId = clientOf(f.store, session.id, { SURFACE_ID: 's1' });
    const runId = await runOf(f.store, session.id, clientId);
    f.store.clients.detach(clientId, 'other');

    const set = await toolSetOf(f, session, runId);

    expect(gate.records).toEqual([]);
    expect(set.notices.filter((notice) => notice.startsWith(`MCP server ${SERVER} was skipped: `) && notice.includes('SURFACE_ID'))).toHaveLength(1);
  });
});

describe('the pool key includes the resolved declared values (10.2, K15)', () => {
  it('gives two clients with different values two connections', async () => {
    const gate = await gatedServer();
    gate.answer = () => 'forward';
    const f = await clientFixture({ user: declaringServer(gate.url) });

    await runFor(f, { SURFACE_ID: 's1' });
    await runFor(f, { SURFACE_ID: 's2' });

    expect(f.runPools).toHaveLength(2);
    expect(surfacesSeen(gate)).toEqual(['s1', 's2']);
  });

  it('lets two clients with the same values share one connection', async () => {
    const gate = await gatedServer();
    gate.answer = () => 'forward';
    const f = await clientFixture({ user: declaringServer(gate.url) });

    await runFor(f, { SURFACE_ID: 's1' });
    await runFor(f, { SURFACE_ID: 's1' });

    expect(f.runPools).toHaveLength(1);
    expect(surfacesSeen(gate)).toEqual(['s1']);
  });

  it('gives the helpers of two clients with different values their own values', async () => {
    const gate = await gatedServer();
    const f = await clientFixture({ user: helperServer(gate) });

    await runFor(f, { SURFACE_ID: 's1' });
    await runFor(f, { SURFACE_ID: 's2' });

    expect(f.sandbox.spawned.map((entry) => entry.command.env['SURFACE_ID'])).toEqual(['s1', 's2']);
  });
});
