import { describe, expect, it, vi } from 'vitest';
import { momongaLayout } from '@momonga/foundation';
import type { CliPorts } from '../src/ports.ts';
import { freshHome } from './fresh-home.ts';
import { helperLoginText } from './shown-fixtures.ts';

const HELPER_SERVER = { name: 'host', scope: 'user', transport: 'http', url: 'https://host.example/mcp', auth: 'headers_helper', source: '/home/u/.momonga/mcp/host.json' };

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

vi.mock('../src/daemon/ensure-daemon.ts', async (original) => ({ ...(await original<object>()), ensureCurrentDaemon: async () => undefined }));

vi.mock('../src/run/open-session.ts', () => ({
  connectRuntime: () => ({ ...runtimeClient, close: async () => undefined }),
  environmentSnapshot: async () => ({}),
}));

const { mcpLogin } = await import('../src/commands/mcp.ts');

describe('/mcp login of a server whose headersHelper supplies Authorization (design 10.2, plan D11)', () => {
  it('prints that there is nothing to sign in to and opens no browser', async () => {
    const written: string[] = [];
    const launches: URL[] = [];
    const ports = {
      stdout: { write: (text: string) => void written.push(text) },
      stderr: { write: (text: string) => void written.push(text) },
      process: { pid: 4242 },
      clock: { now: () => 0, sleep: async () => undefined },
      openUrl: (url: URL) => {
        launches.push(url);
        return Promise.resolve();
      },
    } as unknown as CliPorts;
    expect(await mcpLogin(ports, momongaLayout(freshHome(), process.platform, process.env), 'host', { openBrowser: true, interrupt: new AbortController().signal })).toBe(0);
    expect(written.join('')).toBe(`${helperLoginText('host')}\n`);
    expect(launches).toEqual([]);
  });
});
