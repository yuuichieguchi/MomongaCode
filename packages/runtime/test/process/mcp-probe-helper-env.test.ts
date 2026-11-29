import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { SERVER, clientAdmin, clientFixture, clientOf, gatedServer, helperEnvs, helperServer } from './mcp-client-fixtures.ts';
import { signalNever } from './helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

describe('§10.2 a probe pool of a server with a headersHelper is keyed by the environment its helper runs with', () => {
  it('runs the helper of each folder probe with the environment of that probe', async () => {
    const gate = await gatedServer();
    const f = await clientFixture({ user: helperServer(gate) });
    const admin = clientAdmin(f);
    const clientId = clientOf(f.store, undefined, { SURFACE_ID: 'command-surface' }, { kind: 'command', source: 'command', follows: false });

    await admin.folderServers({ cwd: f.temp.project, env: { PATH: '/usr/bin:/bin', PROBE: 'first' } }, signalNever(), clientId);
    const second = await admin.folderServers({ cwd: f.temp.project, env: { PATH: '/usr/bin:/bin', PROBE: 'second' } }, signalNever(), clientId);

    expect(second.map((view) => view.name)).toEqual([SERVER]);
    expect(helperEnvs(f).map((env) => env['PROBE'])).toEqual(['first', 'second']);
  });
});
