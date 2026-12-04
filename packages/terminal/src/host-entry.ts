import { EXIT_FAILURE, EXIT_OK, ProcessLockHeldError, acquireProcessLock, createJsonLogger, momongaPaths, terminalHostPathsOf, uuidv7 } from '@momonga/foundation';
import type { EntryIo, KernelLockMechanism, ProcessLock } from '@momonga/foundation';
import { TERMINAL_CLOSE_BOUND_MS, createTerminalHost } from './host.ts';
import type { HostConnection, HostExitReason, HostPorts, HostSide, HostTimer, TerminalHost } from './host.ts';
import { nodeTerminalHostShellPorts } from './node-ports.ts';

export type TerminalHostEntryOptions = { version: string; relayPath: string };

export type HostListenerEvents = { accepted(connection: HostConnection): HostSide; failed(error: Error): void };

export type HostListener = { close(): void; endConnections(allClosed: () => void): () => void };

export type HostListening = { listener: HostListener; bound: Promise<void>; listening: Promise<void> };

export type HostCorePorts = Pick<HostPorts, 'personCapability' | 'sameSecret' | 'startRelay' | 'createEmulator'>;

export type TerminalHostShellPorts = {
  listen(socketPath: string, mechanism: KernelLockMechanism, signal: AbortSignal, events: HostListenerEvents): HostListening;
  core(options: { home: string; relayPath: string; mechanism: KernelLockMechanism }): HostCorePorts;
};

export const TERMINAL_HOST_SERVICE = 'terminal-host';

type Held = { readonly lock: ProcessLock; readonly host: TerminalHost; readonly listener: HostListener };

type Phase = { kind: 'starting' } | { kind: 'locked' | 'serving' | 'stopping' | 'exiting'; held: Held } | { kind: 'done' };

const toError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

const timerOf = (io: EntryIo): HostTimer => ({
  after: (ms, run) => {
    const handle = io.timers.setTimeout(run, ms);
    return () => io.timers.clearTimeout(handle);
  },
});

export const runTerminalHostShell = (io: EntryIo, options: TerminalHostEntryOptions, ports: TerminalHostShellPorts): Promise<number> => {
  const logger = createJsonLogger({ service: TERMINAL_HOST_SERVICE, clock: io.clock, stream: io.stderr });
  const outcome = Promise.withResolvers<number>();
  const disposers: Array<() => void> = [];
  const listening = new AbortController();
  let phase: Phase = { kind: 'starting' };
  let listenerClosed = false;

  const current = (): Phase => phase;

  const finish = (code: number): void => {
    if (phase.kind === 'done') return;
    phase = { kind: 'done' };
    for (const dispose of disposers.splice(0)) dispose();
    io.exit(code);
    outcome.resolve(code);
  };

  const heldNow = (): Held => {
    const now = current();
    if (now.kind === 'starting' || now.kind === 'done') throw new Error(`the terminal host core reported while the shell was ${now.kind}`);
    return now.held;
  };

  const closeListener = (held: Held): void => {
    if (listenerClosed) return;
    listenerClosed = true;
    held.listener.close();
  };

  const exitPath = (held: Held): void => {
    phase = { kind: 'exiting', held };
    closeListener(held);
    let settled = false;
    let bound: unknown;
    const settle = (): void => {
      if (settled) return;
      settled = true;
      if (bound !== undefined) io.timers.clearTimeout(bound);
      held.lock.release();
      finish(EXIT_OK);
    };
    const destroyRest = held.listener.endConnections(settle);
    if (settled) return;
    bound = io.timers.setTimeout(() => {
      destroyRest();
      settle();
    }, TERMINAL_CLOSE_BOUND_MS);
  };

  const failed = (error: unknown): void => {
    if (phase.kind === 'done') return;
    logger.error('entry.uncaught', { err: toError(error) });
    finish(EXIT_FAILURE);
  };

  const onSignal = (): void => {
    const now = current();
    if (now.kind === 'starting') finish(EXIT_OK);
    else if (now.kind === 'locked') {
      listening.abort(new Error('the terminal host was asked to stop while it started'));
      closeListener(now.held);
      now.held.lock.release();
      finish(EXIT_OK);
    } else if (now.kind === 'serving') now.held.host.stop();
  };

  disposers.push(io.onSignal('SIGTERM', onSignal), io.onSignal('SIGINT', onSignal), io.onUncaught(failed));

  const start = async (): Promise<void> => {
    const { mechanism } = io.locks(io.home);
    const { socketPath, lockPath } = terminalHostPathsOf(momongaPaths(io.home, io.platform, io.env), options.version);

    let lock: ProcessLock;
    try {
      lock = await acquireProcessLock(lockPath, undefined, { mechanism });
    } catch (error) {
      if (current().kind !== 'starting') return;
      if (error instanceof ProcessLockHeldError && error.lockPath === lockPath) finish(EXIT_OK);
      else {
        logger.error('terminal_host.lock_failed', { err: toError(error) });
        finish(EXIT_FAILURE);
      }
      return;
    }
    if (current().kind !== 'starting') {
      lock.release();
      return;
    }
    const host = createTerminalHost({
      version: options.version,
      ...ports.core({ home: io.home, relayPath: options.relayPath, mechanism }),
      newTerminalId: () => uuidv7(io.clock),
      timer: timerOf(io),
      stopping: () => {
        const held = heldNow();
        phase = { kind: 'stopping', held };
        closeListener(held);
      },
      exited: (reason: HostExitReason) => {
        const held = heldNow();
        if (reason === 'empty') closeListener(held);
        exitPath(held);
      },
    });
    const opening = ports.listen(socketPath, mechanism, listening.signal, {
      accepted: (connection) => host.connect(connection),
      failed: (error) => logger.error('terminal_host.listener_error', { err: error }),
    });
    const held: Held = { lock, host, listener: opening.listener };
    phase = { kind: 'locked', held };
    try {
      await opening.bound;
    } catch (error) {
      if (current().kind !== 'locked') return;
      logger.error('terminal_host.listen_failed', { err: toError(error) });
      lock.release();
      finish(EXIT_FAILURE);
      return;
    }
    if (current().kind === 'locked') phase = { kind: 'serving', held };
    await opening.listening;
  };

  void start().then(undefined, failed);
  return outcome.promise;
};

export const runTerminalHostEntry = (io: EntryIo, options: TerminalHostEntryOptions): Promise<number> => runTerminalHostShell(io, options, nodeTerminalHostShellPorts);
