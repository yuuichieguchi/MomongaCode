import { parseFlags } from '@momonga/foundation';
import type { EntryIo, FileSystem, FlagSpec } from '@momonga/foundation';
import type { SelfExecutable, SpawnDetached } from '../ports.ts';
import { powerShellGrammarSource } from '../powershell-grammar/host.ts';
import { embeddedRipgrepSource } from '../ripgrep/host.ts';
import { embeddedMxcExecutorSource } from '../sandbox-executables/host.ts';
import { hostPtyRelaySource } from '../pty-relay/host.ts';
import { hostComputerUseSource } from '../computer-use/host.ts';
import { hostSocketGuardSource } from '../socket-guard/host.ts';
import { embeddedRuleSolver } from '../verify/host.ts';
import { readyBoundOfStallMs } from './ensure-daemon.ts';
import { selfLauncher } from './launcher.ts';
import { runSupervise } from './supervise.ts';

export type DaemonEntries = {
  supervise(io: EntryIo): Promise<number>;
  gateway(io: EntryIo): Promise<number>;
  runtime(io: EntryIo): Promise<number>;
  terminalHost(io: EntryIo): Promise<number>;
};

const TERMINAL_HOST_FLAGS = { relay: { kind: 'string', required: true } } as const satisfies FlagSpec;

export const daemonEntries = (self: SelfExecutable, version: string, spawnDetached: SpawnDetached, fileSystem: FileSystem): DaemonEntries => ({
  supervise: (io) => runSupervise(io, { launcher: selfLauncher(self), deps: { version }, successor: { self, spawnDetached } }),
  gateway: async (io) => {
    const { runGatewayEntry } = await import('@momonga/gateway');
    const helperSelf = self.kind === 'single-binary' ? { execPath: self.execPath } : { execPath: self.execPath, script: self.script };
    return runGatewayEntry(io, { version, helperSelf });
  },
  runtime: async (io) => {
    const entry = await import('@momonga/runtime/entry');
    const { runRuntimeEntry } = entry;
    const bundledRipgrep = embeddedRipgrepSource(entry);
    const ruleSolver = embeddedRuleSolver();
    const socketGuard = hostSocketGuardSource();
    const ptyRelay = hostPtyRelaySource();
    const computerUse = hostComputerUseSource();
    const mxcExecutor = embeddedMxcExecutorSource();
    return runRuntimeEntry(io, {
      version,
      helperSelf: self.kind === 'single-binary' ? { execPath: self.execPath } : { execPath: self.execPath, script: self.script },
      fileSystem,
      ...(bundledRipgrep === undefined ? {} : { bundledRipgrep }),
      ...(ruleSolver === undefined ? {} : { ruleSolver }),
      ...(socketGuard === undefined ? {} : { socketGuard }),
      ...(ptyRelay === undefined ? {} : { ptyRelay }),
      ...(computerUse === undefined ? {} : { computerUse }),
      ...(mxcExecutor === undefined ? {} : { mxcExecutor }),
      powerShellGrammar: powerShellGrammarSource(entry, fileSystem),
      clientReadyBoundOfStallMs: readyBoundOfStallMs,
    });
  },
  terminalHost: async (io) => {
    const { relay } = parseFlags(io.argv, TERMINAL_HOST_FLAGS);
    const { runTerminalHostEntry } = await import('@momonga/terminal');
    return runTerminalHostEntry(io, { version, relayPath: relay });
  },
});
