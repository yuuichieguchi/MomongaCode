import os from 'node:os';
import { systemTiming } from './system-timing.ts';
import type { Timing } from './timing.ts';
import type { Clock } from './clock.ts';
import { EntryUsageError, parseFlags } from './entry-flags.ts';
import type { FlagSpec, ParsedFlags } from './entry-flags.ts';
import { watchLifeline } from './lifeline.ts';
import type { LifelineHandlers, LifelineWatch } from './lifeline.ts';
import { ENTRY_HARD_EXIT_MARGIN_MS, EXIT_ALREADY_RUNNING, EXIT_CONFIG, EXIT_FAILURE, EXIT_OK, STDIO_FLUSH_MS, STOP_MESSAGE_OVERLONG_REASON, createJsonLogger, parseStopMessage } from './process-contract.ts';
import type { JsonLogger, StopValues, TextStream } from './process-contract.ts';
import { guardStandardStreams } from './standard-streams.ts';
import type { GuardedStandardStreams, StandardStream } from './standard-streams.ts';
import { ProcessLockHeldError, UnadoptedEnv, acquireProcessLock } from './process-lock.ts';
import type { DescribeHolder, ProcessLock } from './process-lock.ts';
import { resolveLayoutLocks } from './platform/lock-capability.ts';
import type { LayoutLocks } from './platform/lock-capability.ts';
import { momongaLayout } from './momonga-paths.ts';
import { LOG_KEEP, LOG_MAX_BYTES, LogDirectoryMissingError, createRotatingLogFile } from './rotating-log.ts';
import type { RotatingLogFile } from './rotating-log.ts';
import { answeredLater, askedPaths } from './path-asking.ts';
import { hostPaths } from './path-compare.ts';
import type { PathResolver } from './path-compare.ts';
import { unresolvableReasonOf } from './path-resolution.ts';

export const hostUsername = (): string | undefined => {
  try {
    const name = os.userInfo().username;
    return name === '' ? undefined : name;
  } catch {
    return undefined;
  }
};

export type EntrySignal = 'SIGTERM' | 'SIGINT';

export type LogTarget = 'file' | 'stderr' | 'both';

export type EntryIo = {
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  home: string;
  stdout: TextStream;
  stderr: TextStream;
  clock: Clock;
  timers: { setTimeout(callback: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };
  onSignal(signal: EntrySignal, handler: () => void): () => void;
  onUncaught(handler: (error: Error) => void): () => void;
  watchLifeline(fd: number, handlers: LifelineHandlers): LifelineWatch;
  paths(signal: AbortSignal): PathResolver;
  logFile(path: string): RotatingLogFile;
  holdOpen(): () => void;
  locks(home: string): LayoutLocks;
  exit(code: number): void;
};

export type DaemonCloseResult = { clean: boolean; exitCode?: number };

export type DaemonHandle = {
  close(values: StopValues): Promise<DaemonCloseResult>;
  abort(values: StopValues): Promise<DaemonCloseResult>;
  fatal: Promise<Error>;
};

export type DaemonStartContext<F extends FlagSpec> = {
  version: string;
  flags: ParsedFlags<F>;
  home: string;
  env: EntryIo['env'];
  signal: AbortSignal;
  logger: JsonLogger;
  stdout: TextStream;
  droppedLogLines(): number;
  requestShutdown(values?: StopValues): void;
  locks: LayoutLocks;
  acquireLock(lockPath: string, describeHolder?: DescribeHolder): Promise<ProcessLock>;
};

export type DaemonDefinition<F extends FlagSpec> = {
  service: 'runtime' | 'gateway' | 'supervisor';
  version: string;
  flags: F;
  maxCloseMs(flags: ParsedFlags<F>, values: StopValues): number;
  readStopValues(context: { home: string; logger: JsonLogger }): StopValues;
  ownLockPath(home: string, flags: ParsedFlags<F>): string;
  logPath(home: string): string;
  isConfigError(error: unknown): boolean;
  start(context: DaemonStartContext<F>): Promise<DaemonHandle>;
};

const toError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

const errnoCodeOf = (error: unknown): string | undefined => (error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined);

export class HomeUnresolvedError extends Error {
  readonly home: string;
  readonly code: string | undefined;

  constructor(home: string, cause: unknown) {
    const code = errnoCodeOf(cause);
    super(`the home ${home} cannot be resolved${code === undefined ? '' : ` (${code})`}: ${toError(cause).message}`, { cause });
    this.name = 'HomeUnresolvedError';
    this.home = home;
    this.code = code;
  }

  get hostFailure(): string | undefined {
    return unresolvableReasonOf(this.cause) === undefined ? this.code : undefined;
  }
}

export class StartupCancelled extends Error {
  constructor(message = 'startup cancelled') {
    super(message);
    this.name = 'StartupCancelled';
  }
}

type ShutdownTrigger = 'sigterm' | 'sigint' | 'lifeline' | 'request' | 'fatal' | 'uncaught';

type ExitPath = 'close' | 'abort' | 'deadline' | 'startup-cancelled' | 'start-failed';

type Phase = 'starting' | 'running' | 'closing' | 'aborting' | 'closed';

const LOG_TARGETS: readonly LogTarget[] = ['file', 'stderr', 'both'];
const WRITE_FAILURE_INTERVAL_MS = 60_000;
const HOLD_OPEN_INTERVAL_MS = 3_600_000;

const MALFORMED_STOP_MESSAGE = 'the stop message was malformed and was ignored';
const STOP_MESSAGE_ALREADY_RECEIVED = 'a stop message was already received';
const STOP_VALUES_ALREADY_TAKEN = 'the stop had already taken its values';

export const exitCodeForStartError = (input: { error: unknown; ownLockPath: string; isConfigError(error: unknown): boolean }): number => {
  const { error, ownLockPath, isConfigError } = input;
  if (error instanceof EntryUsageError || isConfigError(error)) return EXIT_CONFIG;
  if (error instanceof ProcessLockHeldError && error.lockPath === ownLockPath) return EXIT_ALREADY_RUNNING;
  return EXIT_FAILURE;
};

const commonFlagsOf = (flags: Readonly<Record<string, unknown>>): { home: string | undefined; lifelineFd: number | undefined; logTarget: string | undefined } => {
  const { home, 'lifeline-fd': lifelineFd, 'log-target': logTarget } = flags;
  return {
    home: typeof home === 'string' ? home : undefined,
    lifelineFd: typeof lifelineFd === 'number' ? lifelineFd : undefined,
    logTarget: typeof logTarget === 'string' ? logTarget : undefined,
  };
};

const parseLogTarget = (value: string | undefined): LogTarget => {
  if (value === undefined) return 'both';
  const target = LOG_TARGETS.find((candidate) => candidate === value);
  if (target === undefined) throw new EntryUsageError(`--log-target must be one of ${LOG_TARGETS.join(', ')}, got ${value}`);
  return target;
};

const triggerForSignal = (signal: EntrySignal): ShutdownTrigger => (signal === 'SIGTERM' ? 'sigterm' : 'sigint');

type ResolvedEntry<F extends FlagSpec> = {
  flags: ParsedFlags<F>;
  home: string;
  logPath: string;
  ownLockPath: string;
  logTarget: LogTarget;
  lifelineFd: number | undefined;
};

const resolvedHome = async (io: EntryIo, given: string, signal: AbortSignal): Promise<string> => {
  try {
    return await answeredLater(askedPaths.canonicalPath(given), io.paths(signal), signal);
  } catch (error) {
    throw new HomeUnresolvedError(given, error);
  }
};

const resolveEntry = async <F extends FlagSpec>(io: EntryIo, definition: DaemonDefinition<F>, signal: AbortSignal): Promise<ResolvedEntry<F>> => {
  const flags = parseFlags(io.argv, definition.flags);
  const common = commonFlagsOf(flags);
  const home = await resolvedHome(io, common.home ?? io.home, signal);
  const logTarget = parseLogTarget(common.logTarget);
  return { flags, home, logPath: definition.logPath(home), ownLockPath: definition.ownLockPath(home, flags), logTarget, lifelineFd: common.lifelineFd };
};

const reportUsageError = (io: EntryIo, service: string, error: unknown): number => {
  createJsonLogger({ service, clock: io.clock, stream: io.stderr }).error('entry.usage_error', { err: toError(error) });
  io.exit(EXIT_CONFIG);
  return EXIT_CONFIG;
};

const reportHomeUnresolved = (io: EntryIo, service: string, error: HomeUnresolvedError, code: string): number => {
  createJsonLogger({ service, clock: io.clock, stream: io.stderr }).error('entry.home_unresolved', { err: error, data: { home: error.home, code } });
  io.exit(EXIT_FAILURE);
  return EXIT_FAILURE;
};

type LogSink = { logger: JsonLogger; effectiveTarget: LogTarget; droppedLogLines(): number; close(): void };

const openLogSink = (io: EntryIo, service: string, logPath: string, requested: LogTarget): LogSink => {
  let file: RotatingLogFile | undefined;
  let effectiveTarget = requested;
  const diagnostics = createJsonLogger({ service, clock: io.clock, stream: io.stderr });
  if (requested !== 'stderr') {
    try {
      file = io.logFile(logPath);
    } catch (error) {
      if (error instanceof LogDirectoryMissingError) throw error;
      diagnostics.error('entry.log_sink_failed', { err: toError(error) });
      effectiveTarget = 'stderr';
    }
  }
  const toStderr = effectiveTarget !== 'file';
  const stream: TextStream = {
    write: (chunk) => {
      file?.write(chunk);
      if (toStderr) io.stderr.write(chunk);
      return true;
    },
  };
  return {
    logger: createJsonLogger({ service, clock: io.clock, stream }),
    effectiveTarget,
    droppedLogLines: () => file?.droppedLines ?? 0,
    close: () => file?.close(),
  };
};

export const runDaemonEntry = async <F extends FlagSpec>(io: EntryIo, definition: DaemonDefinition<F>): Promise<number> => {
  const releaseHold = io.holdOpen();
  const controller = new AbortController();
  let resolved: ResolvedEntry<F>;
  try {
    resolved = await resolveEntry(io, definition, controller.signal);
  } catch (error) {
    releaseHold();
    if (error instanceof HomeUnresolvedError && error.hostFailure !== undefined) return reportHomeUnresolved(io, definition.service, error, error.hostFailure);
    return reportUsageError(io, definition.service, error);
  }
  const { flags, home, ownLockPath, logTarget, lifelineFd } = resolved;
  let sink: LogSink;
  try {
    sink = openLogSink(io, definition.service, resolved.logPath, logTarget);
  } catch (error) {
    if (!(error instanceof LogDirectoryMissingError)) throw error;
    releaseHold();
    createJsonLogger({ service: definition.service, clock: io.clock, stream: io.stderr }).error('entry.log_directory_missing', { err: error, data: { directory: error.directory } });
    io.exit(EXIT_FAILURE);
    return EXIT_FAILURE;
  }
  const { logger } = sink;
  const outcome = Promise.withResolvers<number>();

  let phase: Phase = 'starting';
  let handle: DaemonHandle | undefined;
  let shutdownTrigger: ShutdownTrigger | undefined;
  let failureForced = false;
  let deadlineTimer: unknown;
  let suppressedUncaught = 0;
  let uncaughtLogged = false;
  let lifeline: LifelineWatch | undefined;
  let receivedValues: StopValues | undefined;
  let valuesTaken = false;
  let stopValues: Promise<StopValues> | undefined;
  const disposers: Array<() => void> = [releaseHold];

  const isClosed = (): boolean => phase === 'closed';

  const finish = (code: number, exitPath: ExitPath): void => {
    if (phase === 'closed') return;
    phase = 'closed';
    if (deadlineTimer !== undefined) io.timers.clearTimeout(deadlineTimer);
    logger.info('entry.exit', {
      data: { code, path: exitPath, clean: code === EXIT_OK, ...(shutdownTrigger === undefined ? {} : { trigger: shutdownTrigger }), suppressedUncaught },
    });
    sink.close();
    for (const dispose of disposers) dispose();
    io.exit(code);
    outcome.resolve(code);
  };

  const ignoreStopLine = (reason: string): void => {
    logger.warn(`${MALFORMED_STOP_MESSAGE}: ${reason}`);
  };

  const onLifelineLine = (line: string): void => {
    if (phase === 'closed') return;
    if (valuesTaken) {
      ignoreStopLine(STOP_VALUES_ALREADY_TAKEN);
      return;
    }
    const message = parseStopMessage(line);
    if (message.kind === 'malformed') {
      ignoreStopLine(message.reason);
      return;
    }
    if (receivedValues !== undefined) {
      ignoreStopLine(STOP_MESSAGE_ALREADY_RECEIVED);
      return;
    }
    receivedValues = message.values;
  };

  const onOverlongLifelineLine = (): void => {
    if (phase === 'closed') return;
    ignoreStopLine(valuesTaken ? STOP_VALUES_ALREADY_TAKEN : STOP_MESSAGE_OVERLONG_REASON);
  };

  const takeStopValues = async (): Promise<StopValues> => {
    if (lifeline !== undefined) await lifeline.drain();
    valuesTaken = true;
    return receivedValues ?? definition.readStopValues({ home, logger });
  };

  const settleShutdown = (result: DaemonCloseResult | Error, method: 'close' | 'abort'): void => {
    if (result instanceof Error) logger.error('entry.shutdown_failed', { err: result });
    if (result instanceof Error || !result.clean || failureForced) {
      finish(EXIT_FAILURE, method);
      return;
    }
    finish(result.exitCode ?? EXIT_OK, method);
  };

  const beginShutdown = (trigger: ShutdownTrigger, given?: StopValues): void => {
    if (shutdownTrigger !== undefined) return;
    shutdownTrigger = trigger;
    if (given !== undefined) valuesTaken = true;
    const taking = given === undefined ? takeStopValues() : Promise.resolve(given);
    stopValues = taking.then((values) => {
      if (!isClosed()) deadlineTimer = io.timers.setTimeout(() => finish(EXIT_FAILURE, 'deadline'), definition.maxCloseMs(flags, values) + ENTRY_HARD_EXIT_MARGIN_MS);
      return values;
    });
    stopValues.catch((error: unknown) => settleShutdown(toError(error), 'close'));
  };

  const invocations: Array<{ method: 'close' | 'abort'; pending: Promise<DaemonCloseResult> }> = [];

  const methodProducing = (pending: Promise<DaemonCloseResult>): 'close' | 'abort' => {
    const invocation = invocations.findLast((candidate) => candidate.pending === pending);
    if (invocation === undefined) throw new Error('shutdown settled for a promise no invocation produced');
    return invocation.method;
  };

  const invoke = (target: DaemonHandle, method: 'close' | 'abort', values: StopValues): void => {
    if (isClosed()) return;
    let pending: Promise<DaemonCloseResult>;
    try {
      pending = target[method](values);
    } catch (error) {
      pending = Promise.reject(error);
    }
    invocations.push({ method, pending });
    void pending.then(
      (result) => settleShutdown(result, methodProducing(pending)),
      (error: unknown) => settleShutdown(toError(error), methodProducing(pending)),
    );
  };

  const invokeWithStopValues = (target: DaemonHandle, method: 'close' | 'abort'): void => {
    if (stopValues === undefined) throw new Error(`the daemon ${method} began before its stop values were taken`);
    void stopValues.then(
      (values) => invoke(target, method, values),
      () => undefined,
    );
  };

  const close = (target: DaemonHandle): void => {
    phase = 'closing';
    invokeWithStopValues(target, 'close');
  };

  const abort = (target: DaemonHandle): void => {
    phase = 'aborting';
    invokeWithStopValues(target, 'abort');
  };

  const latchCancel = (trigger: ShutdownTrigger, given?: StopValues): void => {
    const first = shutdownTrigger === undefined;
    beginShutdown(trigger, given);
    if (first) controller.abort(new StartupCancelled());
  };

  const onSignal = (signal: EntrySignal): void => {
    if (phase === 'closed') return;
    logger.info('entry.signal', { data: { signal, state: phase } });
    const trigger = triggerForSignal(signal);
    if (phase === 'starting') latchCancel(trigger);
    else if (handle === undefined) return;
    else if (phase === 'running') {
      beginShutdown(trigger);
      if (signal === 'SIGTERM') close(handle);
      else abort(handle);
    } else if (phase === 'closing') abort(handle);
  };

  const onLifelineEnd = (): void => {
    if (phase === 'closed') return;
    logger.info('entry.lifeline_eof');
    if (phase === 'starting') latchCancel('lifeline');
    else if (phase === 'running' && handle !== undefined) {
      beginShutdown('lifeline');
      close(handle);
    }
  };

  const onFatal = (error: Error): void => {
    if (phase === 'closed') return;
    logger.error('entry.fatal', { err: error });
    failureForced = true;
    if (handle === undefined || phase === 'aborting') return;
    beginShutdown('fatal');
    abort(handle);
  };

  const onUncaught = (error: Error): void => {
    if (phase === 'closed') return;
    if (!uncaughtLogged) {
      uncaughtLogged = true;
      logger.error('entry.uncaught', { err: error });
    } else {
      suppressedUncaught += 1;
      if (suppressedUncaught === 1) logger.error('entry.uncaught_suppressed');
    }
    failureForced = true;
    if (phase === 'starting') latchCancel('uncaught');
    else if (handle !== undefined && phase !== 'aborting') {
      beginShutdown('uncaught');
      abort(handle);
    }
  };

  const requestShutdown = (values?: StopValues): void => {
    if (phase === 'closed') return;
    logger.info('entry.shutdown_requested', { data: { state: phase } });
    if (phase === 'starting') latchCancel('request', values);
    else if (phase === 'running' && handle !== undefined) {
      beginShutdown('request', values);
      close(handle);
    }
  };

  disposers.push(io.onSignal('SIGTERM', () => onSignal('SIGTERM')));
  disposers.push(io.onSignal('SIGINT', () => onSignal('SIGINT')));
  disposers.push(io.onUncaught(onUncaught));
  logger.info('entry.start', { data: { logTarget: sink.effectiveTarget, lifeline: lifelineFd !== undefined } });

  try {
    if (lifelineFd !== undefined) {
      const watch = io.watchLifeline(lifelineFd, { onEnd: onLifelineEnd, onLine: onLifelineLine, onOverlongLine: onOverlongLifelineLine });
      lifeline = watch;
      disposers.push(watch.dispose);
    }
  } catch (error) {
    logger.error('entry.start_failed', { err: toError(error) });
    finish(exitCodeForStartError({ error, ownLockPath, isConfigError: definition.isConfigError }), 'start-failed');
    return outcome.promise;
  }

  let started: DaemonHandle;
  try {
    const unadopted = new UnadoptedEnv(io.env);
    const locks = io.locks(home);
    const lockOptions = { mechanism: locks.mechanism };
    const acquireLock = async (lockPath: string, describeHolder?: DescribeHolder): Promise<ProcessLock> =>
      unadopted.handedOff ? unadopted.adopt(lockPath, lockOptions) : acquireProcessLock(lockPath, describeHolder, lockOptions);
    started = await definition.start({
      version: definition.version,
      flags,
      home,
      env: unadopted.withoutLockVariables(),
      signal: controller.signal,
      logger,
      stdout: io.stdout,
      droppedLogLines: sink.droppedLogLines,
      requestShutdown,
      locks,
      acquireLock,
    });
  } catch (error) {
    if (shutdownTrigger !== undefined) {
      logger.warn('entry.startup_cancelled', { err: toError(error) });
      finish(EXIT_FAILURE, 'startup-cancelled');
    } else {
      logger.error('entry.start_failed', { err: toError(error) });
      finish(exitCodeForStartError({ error, ownLockPath, isConfigError: definition.isConfigError }), 'start-failed');
    }
    return outcome.promise;
  }
  if (isClosed()) return outcome.promise;
  handle = started;
  void started.fatal.then(onFatal, (error: unknown) => onUncaught(toError(error)));
  if (shutdownTrigger === undefined) phase = 'running';
  else close(started);
  return outcome.promise;
};

const noop = (): void => undefined;

const flushed = (stream: NodeJS.WriteStream): Promise<void> =>
  new Promise<void>((resolve) => {
    stream.write('', () => resolve());
  });

export const nodeEntryIo = (host: NodeJS.Process = process, streams: GuardedStandardStreams = guardStandardStreams(host), timing: Pick<Timing, 'now' | 'monotonicMs'> = systemTiming): EntryIo => {
  const openLogFiles = new Set<RotatingLogFile>();
  const lastReportAt = new Map<string, number>();
  const withinInterval = (key: string, monotonicMs: number): boolean => {
    const last = lastReportAt.get(key);
    if (last !== undefined && monotonicMs - last < WRITE_FAILURE_INTERVAL_MS) return true;
    lastReportAt.set(key, monotonicMs);
    return false;
  };
  const recordLine = (now: number, level: 'warn' | 'error', msg: string, fields: Readonly<Record<string, unknown>>): string =>
    `${JSON.stringify({ ts: new Date(now).toISOString(), level, pid: host.pid, msg, ...fields })}\n`;
  const writeToStderr = (line: string): void => {
    streams.stderr.write(line);
  };
  const reportWriteFailure = (error: Error): void => {
    const now = timing.now();
    if (withinInterval('log', timing.monotonicMs())) return;
    writeToStderr(recordLine(now, 'error', 'logs.write_failed', { err: { name: error.name, message: error.message } }));
  };
  const recordStreamFailure = (stream: StandardStream, line: string): void => {
    for (const file of openLogFiles) file.write(line);
    if (stream !== 'stderr') writeToStderr(line);
  };
  const onStreamError = (stream: StandardStream, error: NodeJS.ErrnoException, kind: 'closed' | 'failed'): void => {
    const now = timing.now();
    if (kind === 'closed') {
      recordStreamFailure(stream, recordLine(now, 'warn', 'stdio.closed', { stream, code: error.code }));
      return;
    }
    if (withinInterval(`${stream}:${String(error.code)}`, timing.monotonicMs())) return;
    recordStreamFailure(stream, recordLine(now, 'error', 'logs.write_failed', { stream, code: error.code, message: error.message }));
  };
  streams.observe({ closed: (stream, error) => onStreamError(stream, error, 'closed'), failed: (stream, error) => onStreamError(stream, error, 'failed') });
  return {
    argv: host.argv.slice(2),
    env: host.env,
    platform: host.platform,
    home: host.env['HOME'] ?? os.homedir(),
    stdout: streams.stdout,
    stderr: streams.stderr,
    clock: { now: timing.now },
    timers: { setTimeout: (callback, ms) => setTimeout(callback, ms), clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout) },
    onSignal: (signal, handler) => {
      host.on(signal, handler);
      return () => {
        host.off(signal, handler);
      };
    },
    onUncaught: (handler) => {
      const onException = (error: Error): void => handler(error);
      const onRejection = (reason: unknown): void => handler(toError(reason));
      host.on('uncaughtException', onException);
      host.on('unhandledRejection', onRejection);
      return () => {
        host.off('uncaughtException', onException);
        host.off('unhandledRejection', onRejection);
      };
    },
    watchLifeline,
    paths: hostPaths,
    locks: (home) => resolveLayoutLocks(momongaLayout(home, host.platform, host.env)),
    holdOpen: () => {
      const hold = setInterval(noop, HOLD_OPEN_INTERVAL_MS);
      return () => clearInterval(hold);
    },
    logFile: (path) => {
      const file = createRotatingLogFile({ path, maxBytes: LOG_MAX_BYTES, keep: LOG_KEEP, mode: 0o600, onWriteFailure: reportWriteFailure });
      openLogFiles.add(file);
      return {
        write: (line) => file.write(line),
        close: () => {
          openLogFiles.delete(file);
          file.close();
        },
        get droppedLines() {
          return file.droppedLines;
        },
      };
    },
    exit: (code) => {
      host.exitCode = code;
      const timeout = Promise.withResolvers<void>();
      const timer = setTimeout(timeout.resolve, STDIO_FLUSH_MS);
      void Promise.race([Promise.all([flushed(host.stdout), flushed(host.stderr)]), timeout.promise]).then(() => {
        clearTimeout(timer);
        host.exit(code);
      });
    },
  };
};
