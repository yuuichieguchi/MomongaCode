import { HELPER_COMMAND, guardStandardStreams, nodeEntryIo } from '@momonga/foundation';
import type { ExecutableHelpers } from '@momonga/foundation';
import { daemonEntries } from './daemon/entries.ts';
import { helperCallOf } from './helper-mode.ts';
import { provideEmbeddedWindowsKeeper } from './keeper/host.ts';
import { daemonFileSystem, nodeHelperHost, nodePorts, processHome } from './node-ports.ts';
import type { CliPorts } from './ports.ts';
import { pathsOf } from './paths.ts';
import { buildProgram, exitOfFailure, parseRootProgram } from './program.ts';
import { terminalSink } from './terminal-writer.ts';
import type { UpdateWiring } from './update/background.ts';
import { nodeUpdateWiring } from './update/wiring.ts';

const registeredHelpers = async (): Promise<ExecutableHelpers> => {
  const [{ executableHelpers }, { LOCAL_GUARD_HELPER_NAME, localGuardWorkerHelper }] = await Promise.all([
    import('@momonga/tools/executable-helpers'),
    import('@momonga/gateway/local-guard-worker'),
  ]);
  return { ...executableHelpers, [LOCAL_GUARD_HELPER_NAME]: localGuardWorkerHelper };
};

export const runMain = async (version: string, overrides: Partial<CliPorts> = {}, helpers: () => Promise<ExecutableHelpers> = registeredHelpers): Promise<void> => {
  const interrupt = new AbortController();
  process.on('SIGINT', () => interrupt.abort());
  const streams = guardStandardStreams(process);
  const entryIo = (args: readonly string[]): ReturnType<typeof nodeEntryIo> => ({ ...nodeEntryIo(process, streams), argv: [...args] });

  try {
    const ports: CliPorts = { ...nodePorts(version, interrupt.signal, overrides.home ?? processHome(), streams), ...overrides };
    provideEmbeddedWindowsKeeper(ports);
    const given = ports.handover === undefined ? process.argv.slice(2) : [...ports.handover.args];
    const helperCall = helperCallOf(given);
    let update: UpdateWiring | undefined;
    const program = buildProgram({
      ports,
      entries: daemonEntries(ports.self, ports.version, ports.spawnDetached, daemonFileSystem),
      helper: { helpers, call: helperCall, host: nodeHelperHost() },
      update: async () => (update ??= nodeUpdateWiring(ports, await pathsOf(ports))),
      interrupt: interrupt.signal,
      entryIo,
      complete: (code) => {
        process.exitCode = code;
      },
    });
    await parseRootProgram(program, helperCall === undefined ? given : [HELPER_COMMAND]);
  } catch (error) {
    process.exitCode = exitOfFailure(error, terminalSink(() => streams.stderr), interrupt.signal);
  }
};
