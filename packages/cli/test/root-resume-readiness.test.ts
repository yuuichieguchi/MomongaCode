import type { EntryIo } from '@momonga/foundation';
import { EXIT_CONFIG } from '@momonga/foundation';
import { messageOf } from '@momonga/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DaemonEntries } from '../src/daemon/entries.ts';
import { buildProgram } from '../src/program.ts';
import type { UpdatePorts } from '../src/update/ports.ts';
import { GITHUB_ENDPOINTS } from '../src/update/source.ts';
import { NO_HELPER } from './no-helper.ts';
import { startRealRuntime } from './real-runtime.ts';
import type { RealRuntime } from './real-runtime.ts';

vi.mock('../src/daemon/ensure-daemon.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/daemon/ensure-daemon.ts')>()),
  ensureSessionDaemon: async () => undefined,
}));

vi.mock('../src/client/gateway-client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/client/gateway-client.ts')>()),
  createGatewayClient: () => ({
    modelList: async () => ({ data: [], start: null }),
    capabilitiesOf: async () => {
      throw new Error('the capabilities of no model are read');
    },
    close: async () => undefined,
  }),
}));

const opened: RealRuntime[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((runtime) => runtime.client.close()));
});

const IO = { name: 'io' } as unknown as EntryIo;

const runRoot = async (runtime: RealRuntime, ...argv: string[]): Promise<{ completed: number[]; failure: unknown }> => {
  const entry = async (): Promise<number> => 0;
  const entries: DaemonEntries = { supervise: entry, gateway: entry, runtime: entry, terminalHost: entry };
  const completed: number[] = [];
  const program = buildProgram(
    {
      ports: { ...runtime.ports, stdin: { isTerminal: true, bytes: async function* () {} } },
      entries,
      update: () => ({ ports: { self: { kind: 'script', execPath: '/node', script: '/main.js' } } as unknown as UpdatePorts, build: { repo: undefined, teamId: undefined, publicKey: undefined }, endpoints: GITHUB_ENDPOINTS }),
      interrupt: new AbortController().signal,
      helper: NO_HELPER,
      entryIo: (args) => ({ ...IO, argv: [...args] }) as EntryIo,
      complete: (code: number) => void completed.push(code),
    },
    { embedded: true },
  );
  program.exitOverride().configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
  const failure = await program.parseAsync(argv, { from: 'user' }).then(
    () => undefined,
    (error: unknown) => error,
  );
  return { completed, failure };
};

describe('momonga -p --resume <unknown id> with no model connected, at the root program (11; resume-options.test.ts:120)', () => {
  it('ends with main\'s no-model outcome, not the refusal of the id', async () => {
    const runtime = await startRealRuntime();
    opened.push(runtime);

    const { completed, failure } = await runRoot(runtime, '-p', 'go on', '--output-format', 'json', '--resume', 'ffffffff-no-such-session');

    expect(failure).toBeUndefined();
    expect(completed).toEqual([EXIT_CONFIG]);
    expect(runtime.stderr.join('')).toContain(messageOf('noModelConnected', 'cli'));
    expect(runtime.stderr.join('')).not.toContain('No session has the id');
    expect(runtime.stderr.join('')).not.toContain('Resumed in');
  });
});
