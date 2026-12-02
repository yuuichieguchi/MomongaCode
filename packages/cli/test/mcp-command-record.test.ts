import { describe, expect, it, vi } from 'vitest';
import type { EntryIo } from '@momonga/foundation';
import { momongaLayout } from '@momonga/foundation';
import type { CliPorts } from '../src/ports.ts';
import { createShellPort } from '../src/program.ts';
import type { SlashContext } from '../src/tui/slash.ts';
import type { UpdatePorts } from '../src/update/ports.ts';
import { GITHUB_ENDPOINTS } from '../src/update/source.ts';
import { freshHome } from './fresh-home.ts';
import { NO_HELPER } from './no-helper.ts';
import { contextOf, runSlash } from './tui/slash-context.ts';

const seen = vi.hoisted(() => ({ log: [] as string[], bodies: [] as Record<string, unknown>[] }));

const SERVER = { name: 'docs', scope: 'user', transport: 'http', url: 'https://docs.example/mcp', auth: 'oauth' };

const runtimeClient = {
  folderMcpServers: async () => {
    seen.log.push('folderMcpServers');
    return [SERVER];
  },
  startFolderMcpAuthorization: async () => {
    seen.log.push('startFolderMcpAuthorization');
    return { server: 'docs', status: 'completed', startedAt: 0, expiresAt: 600000 };
  },
  folderMcpAuthorization: async () => ({ server: 'docs', status: 'completed', startedAt: 0, expiresAt: 600000 }),
  cancelFolderMcpAuthorization: async () => undefined,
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
};

vi.mock('../src/daemon/ensure-daemon.ts', async (original) => ({ ...(await original<object>()), ensureCurrentDaemon: async () => undefined }));

vi.mock('../src/run/open-session.ts', async (original) => ({
  ...(await original<object>()),
  connectRuntime: () => ({ ...runtimeClient, close: async () => void seen.log.push('close') }),
  environmentSnapshot: async () => ({}),
}));

const { mcpList, mcpLogin } = await import('../src/commands/mcp.ts');

const portsOf = (home: string): CliPorts =>
  ({
    version: '9.9.9',
    platform: process.platform,
    home,
    cwd: home,
    env: {},
    terminal: undefined,
    interrupt: new AbortController().signal,
    stdout: { write: () => undefined },
    stderr: { write: () => undefined },
    clock: { now: () => 0, sleep: async () => undefined },
    random: () => 0.5, process: { pid: 4242 },
    openUrl: () => Promise.resolve(),
  }) as unknown as CliPorts;

const reset = (): void => {
  seen.log.length = 0;
  seen.bodies.length = 0;
};

const COMMAND_RECORD = { kind: 'command', source: 'command', follows: false };

const expectCommandRecord = (work: string): void => {
  expect(seen.bodies).toHaveLength(1);
  expect(seen.bodies[0]).toMatchObject(COMMAND_RECORD);
  expect(seen.bodies[0]).not.toHaveProperty('sessionId');
  expect(seen.bodies[0]).not.toHaveProperty('clientId');
  expect(seen.log.filter((entry) => entry.startsWith('attach:') || entry.startsWith('detach:'))).toEqual(['attach:command', 'detach:client-1:other']);
  expect(seen.log.indexOf('attach:command')).toBeLessThan(seen.log.indexOf(work));
  expect(seen.log.indexOf(work)).toBeLessThan(seen.log.indexOf('detach:client-1:other'));
};

describe('the folder MCP commands open a record of kind command and detach other when they end (design §3.3)', () => {
  it('momonga mcp list', async () => {
    reset();
    const home = freshHome();
    expect(await mcpList(portsOf(home), momongaLayout(home, process.platform, {}), false)).toBe(0);
    expectCommandRecord('folderMcpServers');
  });

  it('momonga mcp login', async () => {
    reset();
    const home = freshHome();
    expect(await mcpLogin(portsOf(home), momongaLayout(home, process.platform, {}), 'docs', { openBrowser: false, interrupt: new AbortController().signal })).toBe(0);
    expectCommandRecord('startFolderMcpAuthorization');
  });

  it('/mcp login in the TUI', async () => {
    reset();
    const home = freshHome();
    const entry = async (): Promise<number> => 0;
    const shell = createShellPort({
      ports: portsOf(home),
      entries: { supervise: entry, gateway: entry, runtime: entry, terminalHost: entry },
      update: () => ({ ports: { self: { kind: 'script', execPath: '/node', script: '/main.js' } } as unknown as UpdatePorts, build: { repo: undefined, teamId: undefined, publicKey: undefined }, endpoints: GITHUB_ENDPOINTS }),
      interrupt: new AbortController().signal,
      helper: NO_HELPER,
      entryIo: (args) => ({ argv: [...args] }) as unknown as EntryIo,
      complete: () => undefined,
    });
    const running: Promise<unknown>[] = [];
    const background: SlashContext['background'] = (_label, work) => {
      const done = work(new AbortController().signal);
      running.push(done);
      return done;
    };
    const { context } = contextOf({ shell, background });
    await runSlash('mcp', 'login docs --no-browser', context);
    await Promise.all(running);
    expectCommandRecord('startFolderMcpAuthorization');
  });
});
