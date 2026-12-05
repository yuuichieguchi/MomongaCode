import { ConfigError, SHIPPED_PLAN_PROFILES, createStopValuesReader } from '@momonga/config';
import type { StopValuesReader } from '@momonga/config';
import { CHILD_ENTRY_FLAGS, generationLayout, momongaPaths, runDaemonEntry, runtimeMaxCloseMs, homeLayout } from '@momonga/foundation';
import type { EntryIo, FileSystem, FlagSpec, HelperSelf, JsonLogger } from '@momonga/foundation';
import { installOtelErrorHandler } from '@momonga/observability';
import { startRuntimeProcess } from './start-runtime-process.ts';
import type { BundledRipgrepSource, ComputerUseSource, MxcExecutorSource, PtyRelaySource, SocketGuardSource, StartRuntimeProcessOptions } from './start-runtime-process.ts';
import type { PowerShellGrammarSource } from './powershell-grammar-start.ts';
import type { RuleSolverSource } from './rule-verifier.ts';

export const RUNTIME_ENTRY_FLAGS = {
  ...CHILD_ENTRY_FLAGS,
  'lease-ms': { kind: 'int' },
  'worker-count': { kind: 'int' },
  'sandbox-exec-path': { kind: 'string' },
  'plan-command-path': { kind: 'string' },
} as const satisfies FlagSpec;

export type RuntimeEntryDeps = { retentionCrashPoint?: () => void; version: string; bundledRipgrep?: BundledRipgrepSource; ruleSolver?: RuleSolverSource; helperSelf: HelperSelf; fileSystem: FileSystem; socketGuard?: SocketGuardSource; ptyRelay?: PtyRelaySource; computerUse?: ComputerUseSource; mxcExecutor?: MxcExecutorSource; powerShellGrammar?: PowerShellGrammarSource; clientReadyBoundOfStallMs: (startupTimeoutMs: number) => Promise<number> };

export const runRuntimeEntry = (io: EntryIo, deps: RuntimeEntryDeps): Promise<number> => {
  let stopValues: StopValuesReader | undefined;
  const stopValuesOf = (logger: JsonLogger): StopValuesReader => {
    stopValues ??= createStopValuesReader({ onNotice: (message) => logger.warn(message) });
    return stopValues;
  };
  return runDaemonEntry(io, {
    service: 'runtime',
    version: deps.version,
    flags: RUNTIME_ENTRY_FLAGS,
    maxCloseMs: (_flags, values) => runtimeMaxCloseMs(values),
    readStopValues: ({ logger }) => stopValuesOf(logger).read(),
    ownLockPath: (home, flags) => generationLayout(home, flags.generation).locks.runtime,
    logPath: (home) => homeLayout(home, process.platform).logFiles.runtime,
    isConfigError: (error) => error instanceof ConfigError,
    start: async ({ version, flags, home, signal, logger, stdout, locks, acquireLock, requestShutdown }) => {
      installOtelErrorHandler((error) => logger.warn('otel.error', { err: error }));
      const tuning: Partial<StartRuntimeProcessOptions> = {
        ...(flags['lease-ms'] === undefined ? {} : { leaseMs: flags['lease-ms'] }),
        ...(flags['worker-count'] === undefined ? {} : { workerCount: flags['worker-count'] }),
        ...(flags['sandbox-exec-path'] === undefined ? {} : { sandboxExecPath: flags['sandbox-exec-path'] }),
        ...(flags['plan-command-path'] === undefined ? {} : { planCommandPath: flags['plan-command-path'] }),
      };
      const handle = await startRuntimeProcess({
        planProfiles: SHIPPED_PLAN_PROFILES,
        home,
        generation: flags.generation,
        version,
        logger,
        stdout,
        signal,
        locks,
        acquireLock,
        requestShutdown: () => requestShutdown(),
        stopValues: stopValuesOf(logger),
        ...tuning,
        ...(deps.bundledRipgrep === undefined ? {} : { bundledRipgrep: deps.bundledRipgrep }),
        ...(deps.ruleSolver === undefined ? {} : { ruleSolver: deps.ruleSolver }),
        ...(deps.socketGuard === undefined ? {} : { socketGuard: deps.socketGuard }),
        ...(deps.ptyRelay === undefined ? {} : { ptyRelay: deps.ptyRelay }),
        ...(deps.computerUse === undefined ? {} : { computerUse: deps.computerUse }),
        ...(deps.mxcExecutor === undefined ? {} : { mxcExecutor: deps.mxcExecutor }),
        ...(deps.powerShellGrammar === undefined ? {} : { powerShellGrammar: deps.powerShellGrammar }),
        ...(deps.retentionCrashPoint === undefined ? {} : { retentionCrashPoint: deps.retentionCrashPoint }),
        helperSelf: deps.helperSelf,
        clientReadyBoundOfStallMs: deps.clientReadyBoundOfStallMs,
        fileSystem: deps.fileSystem,
      });
      return { close: handle.close, abort: handle.abort, fatal: handle.fatal };
    },
  });
};

export { POWERSHELL_GRAMMAR_WASM_ASSET, POWERSHELL_RUNTIME_WASM_ASSET, RIPGREP_MANIFEST_ASSET, embeddedPowerShellGrammarBytes, ensureBundledRipgrep } from '@momonga/tools';
