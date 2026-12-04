import type { EntryIo } from '@momonga/foundation';
import type { Command } from 'commander';
import { fakeHandoverHost } from './fake-handover-host.ts';
import { freshHome } from './fresh-home.ts';
import type { DaemonEntries } from '../src/daemon/entries.ts';
import type { CliPorts } from '../src/ports.ts';
import { buildProgram } from '../src/program.ts';
import type { UpdatePorts } from '../src/update/ports.ts';
import { GITHUB_ENDPOINTS } from '../src/update/source.ts';
import { NO_HELPER } from './no-helper.ts';

const IO = { name: 'io' } as unknown as EntryIo;

export const rootProgram = (): { program: Command; received: Record<string, readonly string[]> } => {
  const received: Record<string, readonly string[]> = {};
  const entryFor = (name: string) => async (io: EntryIo): Promise<number> => {
    received[name] = io.argv;
    return 0;
  };
  const entries: DaemonEntries = { supervise: entryFor('supervise'), gateway: entryFor('gateway'), runtime: entryFor('runtime'), terminalHost: entryFor('terminalHost') };
  const ports = { version: '9.9.9', interrupt: new AbortController().signal, home: freshHome(), cwd: '/c', env: {}, platform: process.platform, terminal: undefined, stdin: { isTerminal: true, bytes: async function* () {} }, stderr: { write: () => true }, handover: fakeHandoverHost() } as unknown as CliPorts;
  const program = buildProgram({
    ports,
    entries,
    update: () => ({ ports: { self: { kind: 'script', execPath: '/node', script: '/main.js' } } as unknown as UpdatePorts, build: { repo: undefined, teamId: undefined, publicKey: undefined }, endpoints: GITHUB_ENDPOINTS }),
    interrupt: new AbortController().signal,
    helper: NO_HELPER,
    entryIo: (args) => ({ ...IO, argv: [...args] }) as EntryIo,
    complete: () => undefined,
  });
  program.exitOverride().configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
  for (const command of program.commands) {
    command.exitOverride();
    command.configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
  }
  return { program, received };
};

export const isRootOption = (program: Command, flag: string): boolean => program.options.some((option) => option.short === flag || option.long === flag.split('=')[0]);
