import { ConfigError, SHIPPED_PLAN_PROFILES, createStopValuesReader } from '@momonga/config';
import type { StopValuesReader } from '@momonga/config';
import { CHILD_ENTRY_FLAGS, EntryUsageError, gatewayMaxCloseMs, generationLayout, momongaPaths, runDaemonEntry, homeLayout } from '@momonga/foundation';
import type { EntryIo, FlagSpec, HelperSelf, JsonLogger, SecretStore } from '@momonga/foundation';
import { installOtelErrorHandler } from '@momonga/observability';
import { startGatewayProcess } from './process.ts';
import { systemProcessPorts } from './process-ports.ts';

export const GATEWAY_ENTRY_FLAGS = {
  ...CHILD_ENTRY_FLAGS,
  'debug-tcp-port': { kind: 'int' },
  'debug-tcp-token-file': { kind: 'string' },
} as const satisfies FlagSpec;

export type GatewayEntryDeps = { version: string; secretStore?: SecretStore; helperSelf?: HelperSelf };

export const runGatewayEntry = (io: EntryIo, deps: GatewayEntryDeps): Promise<number> => {
  let stopValues: StopValuesReader | undefined;
  const stopValuesOf = (logger: JsonLogger): StopValuesReader => {
    stopValues ??= createStopValuesReader({ onNotice: (message) => logger.warn(message) });
    return stopValues;
  };
  return runDaemonEntry(io, {
    service: 'gateway',
    version: deps.version,
    flags: GATEWAY_ENTRY_FLAGS,
    maxCloseMs: (_flags, values) => gatewayMaxCloseMs(values),
    readStopValues: ({ logger }) => stopValuesOf(logger).read(),
    ownLockPath: (home, flags) => generationLayout(home, flags.generation).locks.gateway,
    logPath: (home) => homeLayout(home, io.platform).logFiles.gateway,
    isConfigError: (error) => error instanceof ConfigError,
    start: async ({ version, flags, home, env, signal, logger, stdout, locks, acquireLock, requestShutdown }) => {
      installOtelErrorHandler((error) => logger.warn('otel.error', { err: error }));
      const debugPort = flags['debug-tcp-port'];
      const debugTokenFile = flags['debug-tcp-token-file'];
      if ((debugPort === undefined) !== (debugTokenFile === undefined)) {
        throw new EntryUsageError('--debug-tcp-port and --debug-tcp-token-file must be given together');
      }
      const handle = await startGatewayProcess({
        planProfiles: SHIPPED_PLAN_PROFILES,
        ...systemProcessPorts,
        home: home,
        generation: flags.generation,
        env,
        platform: io.platform,
        version,
        logger,
        stdout,
        signal,
        locks,
        acquireLock,
        requestShutdown: () => requestShutdown(),
        stopValues: stopValuesOf(logger),
        ...(debugPort === undefined || debugTokenFile === undefined ? {} : { debugTcp: { port: debugPort, tokenFile: debugTokenFile } }),
        ...(deps.secretStore === undefined ? {} : { secretStore: deps.secretStore }),
        ...(deps.helperSelf === undefined ? {} : { helperSelf: deps.helperSelf }),
      });
      return { close: handle.close, abort: handle.abort, fatal: handle.fatal };
    },
  });
};
