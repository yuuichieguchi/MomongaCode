import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { SERVER, SESSION_PATH, clientAdmin, clientFixture, clientOf, gatedServer, helperEnvs, helperServer, sessionOf } from './mcp-client-fixtures.ts';
import type { HelperStep } from './mcp-client-fixtures.ts';
import { signalNever } from './helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const adminFixture = async (script: HelperStep[] = [], extra: Record<string, unknown> = {}) => {
  const gate = await gatedServer();
  const f = await clientFixture({ user: helperServer(gate, extra), script });
  const session = sessionOf(f.store, f.temp.project);
  return { gate, f, session, admin: clientAdmin(f) };
};

describe('/mcp and /mcp list probe a helper server with the asking client values (10.2, D10)', () => {
  it('runs the helper with the values of the named record and shows headers_helper', async () => {
    const { gate, f, session, admin } = await adminFixture();
    const clientId = clientOf(f.store, session.id, { SURFACE_ID: 'tui-surface' });

    const views = await admin.servers(session.id, signalNever(), clientId);

    expect(views.map((view) => [view.name, view.auth])).toEqual([[SERVER, 'headers_helper']]);
    expect(helperEnvs(f).map((env) => env['SURFACE_ID'])).toEqual(['tui-surface']);
    expect(gate.rpc('server/discover').map((record) => record.headers['x-surface'])).toEqual(['tui-surface']);
    expect(f.sandbox.spawned[0]?.command.cwd).toBe(f.temp.project);
  });

  it('shows headers_helper when the helper overrides an Authorization of the settings headers', async () => {
    const { f, session, admin } = await adminFixture([], { headers: { Authorization: 'Bearer static-header-value' } });
    const clientId = clientOf(f.store, session.id, { SURFACE_ID: 's1' });

    const views = await admin.servers(session.id, signalNever(), clientId);

    expect(views.map((view) => view.auth)).toEqual(['headers_helper']);
  });

  it('runs the helper without the declared name when no record is named', async () => {
    const { f, session, admin } = await adminFixture();

    await admin.servers(session.id, signalNever());

    expect(helperEnvs(f)).toHaveLength(1);
    expect('SURFACE_ID' in (helperEnvs(f)[0] ?? {})).toBe(false);
  });

  it.each([
    ['an exit code other than 0', { code: 7 }, `headersHelper of MCP server "${SERVER}" exited with code 7.`],
    ['a signal', { signal: 'SIGTERM' }, `headersHelper of MCP server "${SERVER}" was stopped by signal SIGTERM.`],
    ['output that is no JSON object of strings', { stdout: 'Bearer abc' }, `headersHelper of MCP server "${SERVER}" printed no JSON object of string values.`],
  ] as const)('shows unreachable with the helper failure text for %s', async (_label, step, text) => {
    const { gate, f, session, admin } = await adminFixture([step]);
    const clientId = clientOf(f.store, session.id, { SURFACE_ID: 's1' });

    const views = await admin.servers(session.id, signalNever(), clientId);

    expect(views.map((view) => [view.auth, view.detail])).toEqual([['unreachable', text]]);
    expect(gate.records).toEqual([]);
  });

  it('shows unreachable with the reason of the system when the helper could not be started', async () => {
    const { f, session, admin } = await adminFixture([{ throws: 'spawn /bin/sh ENOENT' }]);
    const clientId = clientOf(f.store, session.id, { SURFACE_ID: 's1' });

    const views = await admin.servers(session.id, signalNever(), clientId);

    expect(views.map((view) => view.auth)).toEqual(['unreachable']);
    expect(views[0]?.detail).toBe(`headersHelper of MCP server "${SERVER}" could not be started: spawn /bin/sh ENOENT`);
  });
});

describe('a folder command that reads MCP servers names its own record (10.2, 3.1)', () => {
  it('runs the helper of a folder probe with the values of a command record', async () => {
    const { f, admin } = await adminFixture();
    const clientId = clientOf(f.store, undefined, { SURFACE_ID: 'command-surface' }, { kind: 'command', source: 'command', follows: false });

    const views = await admin.folderServers({ cwd: f.temp.project, env: { PATH: SESSION_PATH } }, signalNever(), clientId);

    expect(views.map((view) => [view.name, view.auth])).toEqual([[SERVER, 'headers_helper']]);
    expect(helperEnvs(f).map((env) => env['SURFACE_ID'])).toEqual(['command-surface']);
    expect(f.sandbox.spawned[0]?.command.cwd).toBe(f.temp.project);
  });
});
