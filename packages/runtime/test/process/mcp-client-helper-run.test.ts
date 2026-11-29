import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS, createTempDir, removeTempDir } from '@momonga/testkit';
import {
  HELPER_AUTHORIZATION,
  HELPER_COMMAND,
  HELPER_TOKEN,
  SUCCESSFUL_HELPER_STDOUT,
  clientAdmin,
  clientFixture,
  clientOf,
  gatedServer,
  helperEnvs,
  helperServer,
  runOf,
  sessionOf,
  toolSetOf,
} from './mcp-client-fixtures.ts';
import { onCleanup, signalNever } from './helpers.ts';
import { callNetworkOf } from '../../../tools/src/network-scope.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const helperRun = async (extra: Record<string, unknown> = {}, values: Record<string, string> | 'no record' | 'closed' = { SURFACE_ID: 's1' }, sessionExtra: { additionalDirectories?: readonly string[] } = {}) => {
  const gate = await gatedServer();
  const f = await clientFixture({ user: helperServer(gate, extra) });
  const session = sessionOf(f.store, f.temp.project, sessionExtra);
  const clientId = values === 'no record' ? undefined : clientOf(f.store, session.id, values === 'closed' ? { SURFACE_ID: 's1' } : values);
  const runId = await runOf(f.store, session.id, clientId);
  if (values === 'closed' && clientId !== undefined) f.store.clients.detach(clientId, 'other');
  const set = await toolSetOf(f, session, runId);
  return { gate, f, session, set };
};

describe('the headersHelper of a run runs in the folder policy (10.1)', () => {
  it('runs once per connection through the shell, in the project folder, with empty stdin, and its Authorization reaches the server', async () => {
    const { gate, f, set } = await helperRun();

    expect(f.sandbox.spawned).toHaveLength(1);
    const [spawned] = f.sandbox.spawned;
    expect(spawned?.command.cwd).toBe(f.temp.project);
    expect(spawned?.command.argv.join(' ')).toContain(HELPER_COMMAND);
    expect(spawned?.command.stdin ?? '').toBe('');
    expect(gate.rpc('server/discover').map((record) => record.authorization)).toEqual([HELPER_AUTHORIZATION]);
    expect(set.tools.some((tool) => tool.name.includes('echo'))).toBe(true);
  });

  it('gives the helper a temporary folder of its own, removed when it ends', async () => {
    const { f, session } = await helperRun();

    const tmpDir = f.sandbox.spawned[0]?.command.tmpDir;
    expect(tmpDir).toBeDefined();
    expect(f.sandbox.spawned[0]?.tmpDirExisted).toBe(true);
    expect(fs.existsSync(tmpDir ?? '')).toBe(false);
    expect((tmpDir ?? '').startsWith(path.join(f.temp.paths.tmp.sessions, session.id))).toBe(false);
    expect(f.sandbox.spawned[0]?.policy.writableRoots).toEqual(expect.arrayContaining([f.temp.project, tmpDir]));
  });

  it('keeps the additional directories of the session out of the roots of the helper', async () => {
    const extra = createTempDir();
    onCleanup(() => removeTempDir(extra));

    const { f } = await helperRun({}, { SURFACE_ID: 's1' }, { additionalDirectories: [extra] });

    expect(f.sandbox.spawned).toHaveLength(1);
    expect(f.sandbox.spawned[0]?.policy.writableRoots).not.toContain(extra);
  });
});

describe('the environment of the headersHelper of a run (10.1, 3.2)', () => {
  it('carries the keepEnv value of the run client record, never the session env value', async () => {
    const { f } = await helperRun();

    expect(helperEnvs(f)[0]?.['SURFACE_ID']).toBe('s1');
  });

  it('carries the tool environment beside it, MOMONGACODE=1 included', async () => {
    const { f } = await helperRun();

    expect(helperEnvs(f)[0]?.['MOMONGACODE']).toBe('1');
    expect(helperEnvs(f)[0]?.['PATH']).toBeDefined();
  });

  it('has the declared name absent for a run with no client record, even when the session env has it', async () => {
    const { f } = await helperRun({}, 'no record');

    expect(helperEnvs(f)).toHaveLength(1);
    expect('SURFACE_ID' in (helperEnvs(f)[0] ?? {})).toBe(false);
  });

  it('has the declared name absent for a run whose client record closed before the connection opened', async () => {
    const { f } = await helperRun({}, 'closed');

    expect(helperEnvs(f)).toHaveLength(1);
    expect('SURFACE_ID' in (helperEnvs(f)[0] ?? {})).toBe(false);
  });

  it('keeps MOMONGACODE=1 when the server declares MOMONGACODE and the record has another value', async () => {
    const { f } = await helperRun({ keepEnv: ['SURFACE_ID', 'MOMONGACODE'] }, { SURFACE_ID: 's1', MOMONGACODE: 'outer' });

    expect(helperEnvs(f)[0]?.['MOMONGACODE']).toBe('1');
  });
});

describe('the network of the headersHelper, as for a hook command (2.3, 10.1, 9.2)', () => {
  it('is denied without hosts', async () => {
    const { f } = await helperRun();

    expect(f.sandbox.spawned[0]?.policy.network).toBe('deny');
  });

  it('opens the egress proxy for the hosts of the server where the sandbox names hosts', async () => {
    const { f } = await helperRun({ hosts: ['auth.example.test'] });

    const network = f.sandbox.spawned[0]?.policy.network;
    expect(typeof network === 'object' && Number.isInteger(network.loopbackPort) && network.loopbackPort > 0).toBe(true);
    expect(Object.values(f.sandbox.spawned[0]?.command.env ?? {}).some((value) => typeof network === 'object' && value.includes(`127.0.0.1:${network.loopbackPort}`))).toBe(true);
  });

  it.each(['ask', 'allow'] as const)('opens the network where the sandbox cannot name hosts and sandboxNetwork is %s', async (sandboxNetwork) => {
    const gate = await gatedServer();
    const f = await clientFixture({ user: { ...helperServer(gate, { hosts: ['auth.example.test'] }), sandboxNetwork }, sandboxKind: 'mxc' });
    const session = sessionOf(f.store, f.temp.project);

    await toolSetOf(f, session, await runOf(f.store, session.id, clientOf(f.store, session.id, { SURFACE_ID: 's1' })));

    expect(f.sandbox.spawned.map((entry) => entry.policy.network)).toEqual(['allow']);
  });

  it('makes the helper not started with the tool rule reason where the sandbox cannot name hosts and sandboxNetwork is deny', async () => {
    const gate = await gatedServer();
    const f = await clientFixture({ user: { ...helperServer(gate, { hosts: ['auth.example.test'] }), sandboxNetwork: 'deny' }, sandboxKind: 'mxc' });
    const session = sessionOf(f.store, f.temp.project);
    const reason = callNetworkOf({ requested: { kind: 'hosts', hosts: ['auth.example.test'] }, granted: { kind: 'hosts', hosts: ['auth.example.test'] }, sandbox: 'mxc', unkeptHosts: 'deny' });
    if (reason.kind !== 'refused') throw new Error('main admits hosts on mxc with sandboxNetwork deny');

    const views = await clientAdmin(f).servers(session.id, signalNever(), clientOf(f.store, session.id, { SURFACE_ID: 's1' }));

    expect(f.sandbox.spawned).toEqual([]);
    expect(views.map((view) => [view.auth, view.detail])).toEqual([['unreachable', `headersHelper of MCP server "host" could not be started: ${reason.reason}`]]);
  });
});

describe('the refused connections of the helper are appended to its failure text (10.1, C4)', () => {
  it('appends one [network] line per refused host after the failure text', async () => {
    const gate = await gatedServer();
    const f = await clientFixture({ user: helperServer(gate, { hosts: ['auth.example.test'] }), script: [{ code: 1, reach: ['other.example.test', 'third.example.test'] }] });
    const session = sessionOf(f.store, f.temp.project);

    const views = await clientAdmin(f).servers(session.id, signalNever(), clientOf(f.store, session.id, { SURFACE_ID: 's1' }));

    const lines = (views[0]?.detail ?? '').split('\n');
    expect(views[0]?.auth).toBe('unreachable');
    expect(lines[0]).toBe('headersHelper of MCP server "host" exited with code 1.');
    expect(lines.slice(1)).toHaveLength(2);
    expect(lines[1]?.startsWith('[network] ') && lines[1].includes('other.example.test')).toBe(true);
    expect(lines[2]?.startsWith('[network] ') && lines[2].includes('third.example.test')).toBe(true);
  });

  it('appends nothing when the helper succeeds after a refused connection', async () => {
    const gate = await gatedServer();
    const f = await clientFixture({ user: helperServer(gate, { hosts: ['auth.example.test'] }), script: [{ stdout: SUCCESSFUL_HELPER_STDOUT, reach: ['other.example.test'] }] });
    const session = sessionOf(f.store, f.temp.project);

    const views = await clientAdmin(f).servers(session.id, signalNever(), clientOf(f.store, session.id, { SURFACE_ID: 's1' }));

    expect(views.map((view) => [view.auth, view.detail])).toEqual([['headers_helper', undefined]]);
  });
});

describe('the helper output stays out of the logs of the daemon (10.1)', () => {
  it('writes nothing of the helper output into a log entry', async () => {
    const { f } = await helperRun();

    expect(f.sandbox.spawned).toHaveLength(1);
    expect(JSON.stringify(f.logger.entries)).not.toContain(HELPER_TOKEN);
  });
});
