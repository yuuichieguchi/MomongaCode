import { EXIT_OK, ensureMomongaDirs, momongaLayout, momongaPaths } from '@momonga/foundation';
import { withTempDir } from '@momonga/testkit';
import { describe, expect, it, vi } from 'vitest';
import type { RuntimeClient } from '../../src/client/runtime-client.ts';
import type { CliPorts } from '../../src/ports.ts';
import { runHeadless } from '../../src/run/headless.ts';
import type { HeadlessOptions } from '../../src/run/headless.ts';
import { frameOf } from '../acp-harness.ts';
import { SESSION, capabilitiesOf, runView } from '../fake-backend.ts';
import { virtualClock } from '../fake-supervisor.ts';
import { fakeHandoverHost } from '../fake-handover-host.ts';

const seen = vi.hoisted(() => ({ log: [] as string[] }));

const fakeClient = {
  skills: async () => ({ skills: [], warnings: [] }),
  createRun: async () => ({ run: runView({ id: 'run-1', status: 'QUEUED' }) }),
  streamEvents: async function* () {
    yield frameOf('run-1', 1, { type: 'agent.message.delta', step: 1, attempt: 0, itemId: 'm1', text: 'A plain answer.' });
  },
  getRun: async () => runView({ id: 'run-1', status: 'COMPLETED' }),
  childRuns: async () => [],
  cancel: async () => ({ status: 202, run: runView({ status: 'CANCELLED' }) }),
  folderMcpServers: async () => [],
  attachClient: async function* (_body: Record<string, unknown>, options: { signal?: AbortSignal } = {}) {
    yield { type: 'client.attached', clientId: 'client-1' };
    await new Promise<void>((resolve) => {
      if (options.signal?.aborted === true) resolve();
      options.signal?.addEventListener('abort', () => resolve(), { once: true });
    });
  },
  detachClient: async () => {
    seen.log.push('detach');
    throw new Error('connect ECONNREFUSED runtime.sock');
  },
  announceClientMove: async () => undefined,
  close: async () => void seen.log.push('close'),
} as unknown as RuntimeClient;

vi.mock('../../src/run/open-session.ts', async (original) => ({
  ...(await original<object>()),
  openSession: async () => ({ client: fakeClient, created: { session: SESSION, strippedEnvKeys: [] }, close: async () => void seen.log.push('close') }),
  connectRuntime: () => fakeClient,
  environmentSnapshot: async () => ({}),
}));

vi.mock('../../src/daemon/ensure-daemon.ts', async (original) => ({ ...(await original<object>()), ensureCurrentDaemon: async () => undefined }));

const { mcpList } = await import('../../src/commands/mcp.ts');

const portsIn = (home: string) => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const ports = {
    version: '1.0.0',
    platform: process.platform,
    env: { PATH: '/usr/bin' },
    home,
    cwd: home,
    interrupt: new AbortController().signal,
    clock: virtualClock(),
    random: () => 0.5, process: { pid: 4242 }, handover: fakeHandoverHost(),
    stdout: { write: (text: string) => stdout.push(text) },
    stderr: { write: (text: string) => stderr.push(text) },
  } as unknown as CliPorts;
  return { ports, stdout, stderr };
};

describe('a detach that cannot be delivered changes nothing of the result and adds no output (D-b)', () => {
  it('momonga -p keeps its output and exit code', async (context) => {
    seen.log.length = 0;
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, process.env);
    await ensureMomongaDirs(paths);
    const { ports, stdout, stderr } = portsIn(home);
    const options = {
      prompt: async () => 'explain the module',
      format: 'text',
      verbose: false,
      interrupt: new AbortController().signal,
      capabilitiesOf: async () => capabilitiesOf(),
      modelList: async () => ({ data: [], start: null }),
    } as unknown as HeadlessOptions;
    expect(await runHeadless(ports, paths, options)).toBe(EXIT_OK);
    expect(stdout.join('')).toBe('A plain answer.\n');
    expect(stderr.join('')).toBe('');
    expect(seen.log).toEqual(['detach', 'close']);
  });

  it('momonga mcp list keeps its exit code and closes its connection', async (context) => {
    seen.log.length = 0;
    const home = withTempDir(context, { asHome: true });
    const { ports, stderr } = portsIn(home);
    expect(await mcpList(ports, momongaLayout(home, process.platform, {}), false)).toBe(0);
    expect(stderr.join('')).toBe('');
    expect(seen.log).toEqual(['detach', 'close']);
  });
});
