import type { EntryIo } from '@momonga/foundation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DaemonEntries } from '../src/daemon/entries.ts';
import type { CliPorts } from '../src/ports.ts';
import { buildProgram } from '../src/program.ts';
import { SessionRefused } from '../src/run/resolve-session.ts';
import type { UpdatePorts } from '../src/update/ports.ts';
import { GITHUB_ENDPOINTS } from '../src/update/source.ts';
import { freshHome } from './fresh-home.ts';
import { NO_HELPER } from './no-helper.ts';

const calls = vi.hoisted(() => ({ log: [] as string[], moved: { cwd: '/work/other', resumedIn: '/work/other' as string | undefined }, refusal: undefined as Error | undefined, interactive: [] as { cwd: string; options: Record<string, unknown> }[], headless: [] as { cwd: string; options: Record<string, unknown> }[] }));

vi.mock('../src/run/resumed-folder.ts', () => ({
  inResumedFolder: async (ports: { cwd: string }, _paths: unknown, reopen: unknown) => {
    calls.log.push(`move ${JSON.stringify(reopen)}`);
    if (calls.refusal !== undefined) throw calls.refusal;
    return calls.moved.resumedIn === undefined ? { ports, resumedIn: undefined } : { ports: { ...ports, cwd: calls.moved.cwd }, resumedIn: calls.moved.resumedIn };
  },
}));

vi.mock('../src/run/headless.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/run/headless.ts')>()),
  runHeadless: async (ports: { cwd: string }, _paths: unknown, options: Record<string, unknown>) => {
    calls.log.push('headless');
    calls.headless.push({ cwd: ports.cwd, options });
    return 0;
  },
}));

vi.mock('../src/tui/run-interactive.tsx', () => ({
  runInteractive: async (ports: { cwd: string }, _paths: unknown, _terminal: unknown, options: Record<string, unknown>) => {
    calls.log.push('interactive');
    calls.interactive.push({ cwd: ports.cwd, options });
    return 0;
  },
}));

beforeEach(() => {
  calls.log.length = 0;
  calls.interactive.length = 0;
  calls.headless.length = 0;
  calls.refusal = undefined;
  calls.moved = { cwd: '/work/other', resumedIn: '/work/other' };
});

const IO = { name: 'io' } as unknown as EntryIo;

const run = async (...argv: string[]): Promise<void> => {
  const entry = async (): Promise<number> => 0;
  const entries: DaemonEntries = { supervise: entry, gateway: entry, runtime: entry, terminalHost: entry };
  const ports = { version: '9.9.9', interrupt: new AbortController().signal, home: freshHome(), cwd: '/work/project', env: {}, platform: process.platform, terminal: { isTerminal: true }, stdin: { isTerminal: true, bytes: async function* () {} }, stdout: { write: () => true }, stderr: { write: () => true } } as unknown as CliPorts;
  const program = buildProgram(
    {
      ports,
      entries,
      update: () => ({ ports: { self: { kind: 'script', execPath: '/node', script: '/main.js' } } as unknown as UpdatePorts, build: { repo: undefined, teamId: undefined, publicKey: undefined }, endpoints: GITHUB_ENDPOINTS }),
      interrupt: new AbortController().signal,
      helper: NO_HELPER,
      entryIo: (args) => ({ ...IO, argv: [...args] }) as EntryIo,
      complete: () => undefined,
    },
    { embedded: true },
  );
  program.exitOverride().configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
  await program.parseAsync(argv, { from: 'user' });
};

describe('momonga --resume <id> of a session of another folder, at the root program (11, C4)', () => {
  it('moves into the folder of the session before the interactive session starts, and gives it the notice', async () => {
    await run('--resume', 'cccccccc');

    expect(calls.log).toEqual([`move ${JSON.stringify({ kind: 'id', id: 'cccccccc' })}`, 'interactive']);
    expect(calls.interactive).toHaveLength(1);
    expect(calls.interactive[0]?.cwd).toBe('/work/other');
    expect(calls.interactive[0]?.options).toMatchObject({ reopen: { kind: 'id', id: 'cccccccc' }, resumedIn: '/work/other' });
  });

  it('moves into the folder of the session before the headless run starts, and gives it the notice', async () => {
    await run('-p', 'go on', '--resume', 'cccccccc');

    expect(calls.log).toEqual([`move ${JSON.stringify({ kind: 'id', id: 'cccccccc' })}`, 'headless']);
    expect(calls.headless[0]?.cwd).toBe('/work/other');
    expect(calls.headless[0]?.options).toMatchObject({ reopen: { kind: 'id', id: 'cccccccc' }, resumedIn: '/work/other' });
  });

  it('starts nothing and gives the refusal when the id is refused', async () => {
    calls.refusal = new SessionRefused('No session has the id ffffffff.');

    await expect(run('--resume', 'ffffffff')).rejects.toThrow(new SessionRefused('No session has the id ffffffff.'));

    expect(calls.log).toEqual([`move ${JSON.stringify({ kind: 'id', id: 'ffffffff' })}`]);
  });

  it('gives no notice and keeps the folder for a session of this folder', async () => {
    calls.moved = { cwd: '/work/project', resumedIn: undefined };

    await run('--resume', 'aaaaaaaa');

    expect(calls.interactive[0]?.cwd).toBe('/work/project');
    expect(calls.interactive[0]?.options).not.toHaveProperty('resumedIn');
  });
});
