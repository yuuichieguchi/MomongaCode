import { EXIT_OK, ensureMomongaDirs, momongaPaths } from '@momonga/foundation';
import { withTempDir } from '@momonga/testkit';
import type { TestContext } from 'vitest';
import { describe, expect, it, vi } from 'vitest';
import type { RuntimeClient } from '../../src/client/runtime-client.ts';
import type { CliPorts } from '../../src/ports.ts';
import { runHeadless } from '../../src/run/headless.ts';
import type { HeadlessOptions } from '../../src/run/headless.ts';
import { frameOf } from '../acp-harness.ts';
import { SESSION, capabilitiesOf, runView } from '../fake-backend.ts';
import { virtualClock } from '../fake-supervisor.ts';
import { fakeHandoverHost } from '../fake-handover-host.ts';

const seen = vi.hoisted(() => ({ log: [] as string[], bodies: [] as Record<string, unknown>[] }));

const fakeClient = {
  skills: async () => ({ skills: [], warnings: [] }),
  createRun: async () => {
    seen.log.push('createRun');
    return { run: runView({ id: 'run-1', status: 'QUEUED' }) };
  },
  streamEvents: async function* () {
    yield frameOf('run-1', 1, { type: 'agent.message.delta', step: 1, attempt: 0, itemId: 'm1', text: 'A plain answer.' });
  },
  getRun: async () => runView({ id: 'run-1', status: 'COMPLETED' }),
  childRuns: async () => [],
  cancel: async () => ({ status: 202, run: runView({ status: 'CANCELLED' }) }),
  attachClient: async function* (body: Record<string, unknown>, options: { signal?: AbortSignal } = {}) {
    seen.bodies.push(body);
    seen.log.push(`attach:${String(body['source'])}`);
    yield { type: 'client.attached', clientId: 'client-1' };
    await new Promise<void>((resolve) => {
      if (options.signal?.aborted === true) resolve();
      options.signal?.addEventListener('abort', () => resolve(), { once: true });
    });
  },
  detachClient: async (clientId: string, reason: string) => void seen.log.push(`detach:${clientId}:${reason}`),
  announceClientMove: async () => undefined,
  close: async () => undefined,
} as unknown as RuntimeClient;

vi.mock('../../src/run/open-session.ts', () => ({
  openSession: async () => ({ client: fakeClient, created: { session: SESSION, strippedEnvKeys: [] }, close: async () => void seen.log.push('close') }),
}));

const printed = async (context: TestContext, extra: Record<string, unknown> = {}) => {
  seen.log.length = 0;
  seen.bodies.length = 0;
  const home = withTempDir(context, { asHome: true });
  const paths = momongaPaths(home, process.platform, process.env);
  await ensureMomongaDirs(paths);
  const stderr: string[] = [];
  const stdout: string[] = [];
  const ports = {
    version: '1.0.0',
    env: { PATH: '/usr/bin' },
    home,
    cwd: home,
    clock: virtualClock(),
    random: () => 0.5, process: { pid: 4242 }, handover: fakeHandoverHost(),
    stdout: { write: (text: string) => stdout.push(text) },
    stderr: { write: (text: string) => stderr.push(text) },
  } as unknown as CliPorts;
  const options = {
    prompt: async () => 'explain the module',
    format: 'text',
    verbose: false,
    interrupt: new AbortController().signal,
    capabilitiesOf: async () => capabilitiesOf(),
    modelList: async () => ({ data: [], start: null }),
    ...extra,
  } as unknown as HeadlessOptions;
  const code = await runHeadless(ports, paths, options);
  return { code, stdout: stdout.join(''), stderr: stderr.join('') };
};

describe('momonga -p attaches at open and detaches at exit with other (design §3.3, §4)', () => {
  it('attaches as a print client that does not follow, before its run, on the session it opened', async (context) => {
    await printed(context);
    expect(seen.bodies).toHaveLength(1);
    expect(seen.bodies[0]).toMatchObject({ sessionId: SESSION.id, kind: 'print', source: 'startup', follows: false, values: {} });
    expect(seen.bodies[0]?.['pid']).toEqual(expect.any(Number));
    expect(seen.bodies[0]?.['startedAt']).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(seen.bodies[0]).not.toHaveProperty('clientId');
    expect(seen.bodies[0]).not.toHaveProperty('replaces');
    expect(seen.log.indexOf('attach:startup')).toBeLessThan(seen.log.indexOf('createRun'));
  });

  it('detaches with other when it exits, and shows the same output', async (context) => {
    const result = await printed(context);
    expect(result.code).toBe(EXIT_OK);
    expect(result.stdout).toBe('A plain answer.\n');
    expect(result.stderr).toBe('');
    expect(seen.log.filter((entry) => entry.startsWith('detach:'))).toEqual(['detach:client-1:other']);
  });

  it('attaches with resume for -p --resume <id>, on the session it resumed', async (context) => {
    await printed(context, { reopen: { kind: 'id', id: SESSION.id } });
    expect(seen.bodies).toHaveLength(1);
    expect(seen.bodies[0]).toMatchObject({ sessionId: SESSION.id, kind: 'print', source: 'resume', follows: false });
    expect(seen.log.filter((entry) => entry.startsWith('detach:'))).toEqual(['detach:client-1:other']);
  });
});
