import type { EntryIo } from '@momonga/foundation';
import { describe, expect, it, vi } from 'vitest';
import type { DaemonEntries } from '../../src/daemon/entries.ts';
import type { CliPorts } from '../../src/ports.ts';
import { buildProgram } from '../../src/program.ts';
import { parseWebUiSlashArgs, webuiCommand } from '../../src/tui/commands/webui.ts';
import type { SlashContext, WebUiPort } from '../../src/tui/slash.ts';
import { UsageError } from '../../src/usage-error.ts';
import type { UpdatePorts } from '../../src/update/ports.ts';
import { GITHUB_ENDPOINTS } from '../../src/update/source.ts';
import { fakeHandoverHost } from '../fake-handover-host.ts';
import { freshHome } from '../fresh-home.ts';
import { NO_HELPER } from '../no-helper.ts';

const IO = { name: 'io' } as unknown as EntryIo;

const makeProgram = () => {
  const completed: number[] = [];
  const entries: DaemonEntries = {
    supervise: async () => 0,
    gateway: async () => 0,
    runtime: async () => 0,
    terminalHost: async () => 0,
  };
  const ports = {
    handover: fakeHandoverHost(),
    version: '0.10.0',
    interrupt: new AbortController().signal,
    home: freshHome(),
    cwd: '/tmp',
    env: {},
    platform: process.platform,
    terminal: undefined,
    stdin: { isTerminal: true, bytes: async function* () {} },
  } as unknown as CliPorts;
  const program = buildProgram({
    ports,
    entries,
    update: () => ({
      ports: { self: { kind: 'script', execPath: '/node', script: '/main.js' } } as unknown as UpdatePorts,
      build: { repo: undefined, teamId: undefined, publicKey: undefined },
      endpoints: GITHUB_ENDPOINTS,
    }),
    interrupt: new AbortController().signal,
    helper: NO_HELPER,
    entryIo: (args) => ({ ...IO, argv: [...args] }) as EntryIo,
    complete: (code) => completed.push(code),
  });
  program.exitOverride();
  return { program, completed };
};

describe('CLI --webui option validation', () => {
  it('registers --webui, --lan, --webui-port, and --no-browser on root command', () => {
    const { program } = makeProgram();
    const flags = program.options.map((o) => o.long);
    expect(flags).toContain('--webui');
    expect(flags).toContain('--lan');
    expect(flags).toContain('--webui-port');
    expect(flags).toContain('--no-browser');
  });

  it('rejects --lan, --webui-port, and --no-browser without --webui', async () => {
    for (const argv of [['--lan'], ['--webui-port', '4000'], ['--no-browser']]) {
      const { program } = makeProgram();
      await expect(program.parseAsync(argv, { from: 'user' })).rejects.toBeInstanceOf(UsageError);
    }
  });

  it('rejects --webui combined with --print or --screen-reader', async () => {
    for (const argv of [
      ['--webui', '--print', 'hi'],
      ['--webui', '--screen-reader'],
    ]) {
      const { program } = makeProgram();
      await expect(program.parseAsync(argv, { from: 'user' })).rejects.toBeInstanceOf(UsageError);
    }
  });
});

describe('/webui slash command', () => {
  it('parses flags and subcommands cleanly', () => {
    expect(parseWebUiSlashArgs('')).toEqual({ kind: 'start', options: { lan: false, openBrowser: true } });
    expect(parseWebUiSlashArgs('--lan --port 8080 --no-browser')).toEqual({
      kind: 'start',
      options: { lan: true, port: 8080, openBrowser: false },
    });
    expect(parseWebUiSlashArgs('status')).toEqual({ kind: 'status' });
    expect(parseWebUiSlashArgs('stop')).toEqual({ kind: 'stop' });
    expect(parseWebUiSlashArgs('--port 99999').kind).toBe('error');
    expect(parseWebUiSlashArgs('--bogus').kind).toBe('error');
  });

  it('starts, reports status, and stops the Web UI through context.webui', async () => {
    const infoLines: string[] = [];
    const openedUrls: string[] = [];
    let running = false;
    const webui: WebUiPort = {
      start: vi.fn(async (opts) => {
        running = true;
        return {
          running: true as const,
          url: 'http://127.0.0.1:3742/',
          tokenizedUrl: 'http://127.0.0.1:3742/#token=abc',
          lan: opts.lan === true,
          port: opts.port ?? 3742,
          lanUrls: opts.lan ? ['http://192.168.1.20:3742/'] : [],
          tokenizedLanUrls: opts.lan ? ['http://192.168.1.20:3742/#token=abc'] : [],
          clients: 0,
        };
      }),
      status: () =>
        running
          ? {
              running: true,
              url: 'http://127.0.0.1:3742/',
              tokenizedUrl: 'http://127.0.0.1:3742/#token=abc',
              lan: true,
              port: 3742,
              lanUrls: ['http://192.168.1.20:3742/'],
              tokenizedLanUrls: ['http://192.168.1.20:3742/#token=abc'],
              clients: 2,
            }
          : { running: false },
      stop: async () => {
        const was = running;
        running = false;
        return was;
      },
    };
    const context = {
      webui,
      info: (text: string) => infoLines.push(text),
      backend: { openUrl: (url: URL) => openedUrls.push(url.toString()) },
    } as unknown as SlashContext;

    await webuiCommand.run('--lan --no-browser', context);
    expect(openedUrls).toEqual([]);
    expect(infoLines[0]).toContain('192.168.1.20:3742/#token=abc');

    await webuiCommand.run('status', context);
    expect(infoLines[1]).toContain('Clients connected: 2');

    await webuiCommand.run('stop', context);
    expect(infoLines[2]).toBe('Web UI stopped.');

    await webuiCommand.run('status', context);
    expect(infoLines[3]).toContain('not running');

    await webuiCommand.run('', context);
    expect(openedUrls).toEqual(['http://127.0.0.1:3742/#token=abc']);
  });
});
