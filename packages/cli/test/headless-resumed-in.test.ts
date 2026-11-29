import { EXIT_OK, ensureMomongaDirs, momongaPaths } from '@momonga/foundation';
import { withTempDir } from '@momonga/testkit';
import { describe, expect, it, vi } from 'vitest';
import type { RuntimeClient } from '../src/client/runtime-client.ts';
import type { CliPorts } from '../src/ports.ts';
import { runHeadless } from '../src/run/headless.ts';
import type { HeadlessOptions } from '../src/run/headless.ts';
import { frameOf } from './acp-harness.ts';
import { SESSION, capabilitiesOf, runView } from './fake-backend.ts';
import { virtualClock } from './fake-supervisor.ts';
import { fakeHandoverHost } from './fake-handover-host.ts';

const OTHER = '/work/other';

const fakeClient = {
  skills: async () => ({ skills: [], warnings: [] }),
  createRun: async () => ({ run: runView({ id: 'run-1', status: 'QUEUED' }) }),
  streamEvents: async function* () {
    yield frameOf('run-1', 1, { type: 'agent.message.delta', step: 1, attempt: 0, itemId: 'm1', text: 'A plain answer.' });
  },
  getRun: async () => runView({ id: 'run-1', status: 'COMPLETED' }),
  childRuns: async () => [],
  cancel: async () => ({ status: 202, run: runView({ status: 'CANCELLED' }) }),
  close: async () => undefined,
  attachClient: async function* (_body: Record<string, unknown>, options: { signal?: AbortSignal } = {}) {
    yield { type: 'client.attached', clientId: 'client-1' };
    await new Promise<void>((resolve) => {
      if (options.signal?.aborted === true) resolve();
      options.signal?.addEventListener('abort', () => resolve(), { once: true });
    });
  },
  detachClient: async () => undefined,
  announceClientMove: async () => undefined,
} as unknown as RuntimeClient;

vi.mock('../src/run/open-session.ts', () => ({
  openSession: async () => ({ client: fakeClient, created: { session: { ...SESSION, cwd: '/work/other' }, strippedEnvKeys: [] }, close: async () => undefined }),
}));

const printed = async (context: Parameters<typeof withTempDir>[0], format: string, resumedIn: string | undefined) => {
  const home = withTempDir(context, { asHome: true });
  const paths = momongaPaths(home, process.platform, process.env);
  await ensureMomongaDirs(paths);
  const stderr: string[] = [];
  const stdout: string[] = [];
  const ports = { version: '1.0.0', env: { PATH: '/usr/bin' }, home, cwd: OTHER, clock: virtualClock(), random: () => 0.5, process: { pid: 4242 }, handover: fakeHandoverHost(), stdout: { write: (text: string) => stdout.push(text) }, stderr: { write: (text: string) => stderr.push(text) } } as unknown as CliPorts;
  const options = { prompt: async () => 'go on', format, verbose: false, interrupt: new AbortController().signal, capabilitiesOf: async () => capabilitiesOf(), modelList: async () => ({ data: [], start: null }), reopen: { kind: 'id', id: SESSION.id }, ...(resumedIn === undefined ? {} : { resumedIn }) } as unknown as HeadlessOptions;
  const code = await runHeadless(ports, paths, options);
  return { code, stderr: stderr.join(''), stdout: stdout.join('') };
};

describe('momonga -p --resume <id> of a session of another folder (11, C4)', () => {
  it.for(['text', 'json', 'stream-json'])('writes momonga: Resumed in <folder>. as one line on stderr and nothing of it on stdout (%s)', async (format, context) => {
    const result = await printed(context, format, OTHER);

    expect(result.code).toBe(EXIT_OK);
    expect(result.stderr.split('\n').filter((line) => line.includes('Resumed in'))).toEqual([`momonga: Resumed in ${OTHER}.`]);
    expect(result.stdout).not.toContain('Resumed in');
  });
});
