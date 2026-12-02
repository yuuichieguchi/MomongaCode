import { describe, expect, it, vi } from 'vitest';
import type { EntryIo } from '@momonga/foundation';
import type { CliPorts } from '../../src/ports.ts';
import { createShellPort } from '../../src/program.ts';
import type { SlashContext } from '../../src/tui/slash.ts';
import type { UpdatePorts } from '../../src/update/ports.ts';
import { GITHUB_ENDPOINTS } from '../../src/update/source.ts';
import { freshHome } from '../fresh-home.ts';
import { NO_HELPER } from '../no-helper.ts';
import { helperLoginText, integrationMcpFile } from '../shown-fixtures.ts';
import { contextOf, runSlash } from './slash-context.ts';

const HELPER_SERVER = { name: 'host', scope: 'user', transport: 'http', url: 'https://host.example/mcp', auth: 'headers_helper', source: integrationMcpFile('/home/u', 'host') };

const runtimeClient = {
  folderMcpServers: vi.fn(async () => [HELPER_SERVER]),
  startFolderMcpAuthorization: vi.fn(async () => ({ server: 'host', status: 'completed', startedAt: 0, expiresAt: 600000 })),
  folderMcpAuthorization: vi.fn(async () => ({ server: 'host', status: 'completed', startedAt: 0, expiresAt: 600000 })),
  cancelFolderMcpAuthorization: vi.fn(async () => undefined),
  attachClient: async function* (_body: Record<string, unknown>, options: { signal?: AbortSignal } = {}) {
    yield { type: 'client.attached', clientId: 'client-1' };
    await new Promise<void>((resolve) => {
      if (options.signal?.aborted === true) resolve();
      options.signal?.addEventListener('abort', () => resolve(), { once: true });
    });
  },
  detachClient: async () => undefined,
  announceClientMove: async () => undefined,
};

vi.mock('../../src/daemon/ensure-daemon.ts', async (original) => ({ ...(await original<object>()), ensureCurrentDaemon: async () => undefined }));

vi.mock('../../src/run/open-session.ts', async (original) => ({
  ...(await original<object>()),
  connectRuntime: () => ({ ...runtimeClient, close: async () => undefined }),
  environmentSnapshot: async () => ({}),
}));

const shellWith = (home: string, launches: URL[]) => {
  const ports = {
    version: '9.9.9',
    platform: process.platform,
    home,
    cwd: home,
    interrupt: new AbortController().signal,
    terminal: undefined,
    env: {},
    stdout: { write: () => undefined },
    stderr: { write: () => undefined },
    process: { pid: 4242 },
    clock: { now: () => 0, sleep: async () => undefined },
    openUrl: (url: URL) => {
      launches.push(url);
      return Promise.resolve();
    },
  } as unknown as CliPorts;
  const entry = async (): Promise<number> => 0;
  return createShellPort({
    ports,
    entries: { supervise: entry, gateway: entry, runtime: entry, terminalHost: entry },
    update: () => ({ ports: { self: { kind: 'script', execPath: '/node', script: '/main.js' } } as unknown as UpdatePorts, build: { repo: undefined, teamId: undefined, publicKey: undefined }, endpoints: GITHUB_ENDPOINTS }),
    interrupt: new AbortController().signal,
    helper: NO_HELPER,
    entryIo: (args) => ({ argv: [...args] }) as unknown as EntryIo,
    complete: () => undefined,
  });
};

describe('/mcp login in the TUI for a server whose headersHelper supplies Authorization (design 10.2)', () => {
  it('shows that there is nothing to sign in to and opens no browser', async () => {
    const launches: URL[] = [];
    const running: Promise<unknown>[] = [];
    const background: SlashContext['background'] = (_label, work) => {
      const done = work(new AbortController().signal);
      running.push(done);
      return done;
    };
    const { context, recorded } = contextOf({ shell: shellWith(freshHome(), launches), background });
    await runSlash('mcp', 'login host', context);
    await Promise.all(running);
    expect(recorded.infos).toEqual([helperLoginText('host')]);
    expect(launches).toEqual([]);
  });
});
