import { POLL_INTERVAL_MS, listHeldTerminalHosts, settledOrAborted, terminalHostPathsOf, waitUntil } from '@momonga/foundation';
import type { Clock, HeldTerminalHost, KernelLockMechanism, MomongaPaths } from '@momonga/foundation';
import { TERMINAL_HOST_FIRST_CONNECTION_MS, TerminalHostClosedError } from '@momonga/terminal';
import type { TerminalHostClient, TerminalHostTarget } from '@momonga/terminal';
import type { TerminalPlace } from '../ports.ts';
import type { ServiceTimers } from '../service/timers.ts';
import { TerminalStartError } from '../terminal-start-error.ts';
import type { TerminalHostExit, TerminalHostProcess } from './terminal-host-launch.ts';

export type TerminalHostsPorts = {
  paths: Pick<MomongaPaths, 'run'>;
  version: string;
  platform: NodeJS.Platform;
  readdir(directory: string): Promise<string[]>;
  lock: KernelLockMechanism;
  capability(): Promise<string>;
  connect(target: TerminalHostTarget, signal: AbortSignal): Promise<TerminalHostClient>;
  relay: (() => Promise<string>) | undefined;
  start(relayPath: string): TerminalHostProcess;
  timers: ServiceTimers;
  clock: Clock;
  warn(text: string): void;
};

export type TerminalHostStarts = { made: number };

export type OwnTerminalHost = TerminalHostClient & { socketPath: string };

export type TerminalHosts = {
  find(sessionId: string, signal: AbortSignal): Promise<TerminalPlace | undefined>;
  findAll(sessionId: string, signal: AbortSignal): Promise<TerminalPlace[]>;
  all(signal: AbortSignal): Promise<TerminalPlace[]>;
  own(signal: AbortSignal, starts: TerminalHostStarts): Promise<OwnTerminalHost>;
  closeAt(place: TerminalPlace, signal: AbortSignal): Promise<boolean>;
};

const TERMINAL_HOST_STARTS_PER_REQUEST = 2;

const GONE_DIAL_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ECONNREFUSED']);

const MS_PER_SECOND = 1000;

const causes = {
  noRelay: 'the terminal relay is not part of this build',
  notStarted: 'the terminal host could not be started',
  heldByOther: "the terminal host's socket is held by another program",
  noAnswer: `the terminal host did not answer within ${TERMINAL_HOST_FIRST_CONNECTION_MS / MS_PER_SECOND} s`,
  exitCode: (code: number) => `the terminal host ended with exit code ${code}`,
  exitSignal: (signal: string) => `the terminal host ended by signal ${signal}`,
};

const errnoOf = (error: unknown): string | undefined => (error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined);

const isGoneDial = (error: unknown): boolean => {
  const code = errnoOf(error);
  return code !== undefined && GONE_DIAL_CODES.has(code);
};

const isClosedConnection = (error: unknown): boolean => error instanceof TerminalHostClosedError;

const isGone = (error: unknown): boolean => isGoneDial(error) || isClosedConnection(error);

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const exitFailureOf = (exit: Exclude<TerminalHostExit, { kind: 'exited'; code: 0 }>): TerminalStartError => {
  if (exit.kind === 'failed') return new TerminalStartError(exit.error.message, { cause: exit.error });
  if (exit.signal !== null) return new TerminalStartError(causes.exitSignal(exit.signal));
  return new TerminalStartError(causes.exitCode(exit.code ?? -1));
};

const isCleanExit = (exit: TerminalHostExit): exit is { kind: 'exited'; code: 0; signal: null } => exit.kind === 'exited' && exit.code === 0;

type Probe = { kind: 'reached'; client: TerminalHostClient } | { kind: 'exited'; exit: TerminalHostExit } | { kind: 'unanswered' };

const placesOf = (host: HeldTerminalHost, client: TerminalHostClient, listed: Awaited<ReturnType<TerminalHostClient['list']>>): TerminalPlace[] =>
  listed.map((entry) => ({ terminalId: entry.terminalId, sessionId: entry.sessionId, socket: host.socketPath, version: client.version }));

export const createTerminalHosts = (ports: TerminalHostsPorts): TerminalHosts => {
  const own = terminalHostPathsOf(ports.paths, ports.version);
  const timing = { now: () => ports.clock.now(), monotonicMs: () => ports.timers.monotonicMs(), setTimeout: ports.timers.setTimeout.bind(ports.timers), clearTimeout: ports.timers.clearTimeout.bind(ports.timers) };

  const dialed = async (socketPath: string, capability: string, signal: AbortSignal): Promise<TerminalHostClient | undefined> => {
    try {
      return await ports.connect({ socketPath, capability }, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (isGone(error)) return undefined;
      throw error;
    }
  };

  const capabilityOf = (signal: AbortSignal): Promise<string> => settledOrAborted(ports.capability(), signal);

  const connected = async (socketPath: string, signal: AbortSignal): Promise<TerminalHostClient | undefined> => dialed(socketPath, await capabilityOf(signal), signal);

  const listedAt = async (host: HeldTerminalHost, signal: AbortSignal): Promise<TerminalPlace[]> => {
    const client = await connected(host.socketPath, signal);
    if (client === undefined) return [];
    try {
      return placesOf(host, client, await client.list(signal));
    } catch (error) {
      signal.throwIfAborted();
      if (isClosedConnection(error)) return [];
      throw error;
    } finally {
      client.dispose();
    }
  };

  const all = async (signal: AbortSignal): Promise<TerminalPlace[]> => {
    if (ports.platform === 'win32') return [];
    const held = await settledOrAborted(listHeldTerminalHosts(ports.paths, { lock: ports.lock, readdir: ports.readdir }), signal);
    return (await Promise.all(held.map((host) => listedAt(host, signal)))).flat();
  };

  const findAll = async (sessionId: string, signal: AbortSignal): Promise<TerminalPlace[]> => (await all(signal)).filter((place) => place.sessionId === sessionId);

  const find = async (sessionId: string, signal: AbortSignal): Promise<TerminalPlace | undefined> => {
    const places = await findAll(sessionId, signal);
    return places.find((place) => place.socket === own.socketPath) ?? places[0];
  };

  const dialOwn = async (signal: AbortSignal): Promise<TerminalHostClient | undefined> => {
    const capability = await capabilityOf(signal);
    try {
      return await dialed(own.socketPath, capability, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (errnoOf(error) !== undefined) throw new TerminalStartError(causes.heldByOther, { cause: error });
      throw error;
    }
  };

  const relayPathOf = async (signal: AbortSignal): Promise<string> => {
    if (ports.relay === undefined) throw new TerminalStartError(causes.noRelay);
    try {
      return await settledOrAborted(ports.relay(), signal);
    } catch (error) {
      signal.throwIfAborted();
      throw new TerminalStartError(messageOf(error), { cause: error });
    }
  };

  const startAndDial = async (signal: AbortSignal, starts: TerminalHostStarts): Promise<TerminalHostClient | undefined> => {
    const relayPath = await relayPathOf(signal);
    starts.made += 1;
    const child = ports.start(relayPath);
    let exit: TerminalHostExit | undefined;
    void child.exited.then((given) => {
      exit = given;
    });
    const bound = new AbortController();
    const handle = ports.timers.setTimeout(() => bound.abort(), TERMINAL_HOST_FIRST_CONNECTION_MS);
    const dialSignal = AbortSignal.any([signal, bound.signal]);
    try {
      const probe = async (): Promise<Probe | undefined> => {
        if (exit !== undefined) return { kind: 'exited', exit };
        try {
          const client = await dialOwn(dialSignal);
          return client === undefined ? undefined : { kind: 'reached', client };
        } catch (error) {
          if (bound.signal.aborted && !signal.aborted) return { kind: 'unanswered' };
          throw error;
        }
      };
      const waited = await waitUntil(timing, probe, { intervalMs: POLL_INTERVAL_MS, deadline: ports.timers.monotonicMs() + TERMINAL_HOST_FIRST_CONNECTION_MS, signal });
      if (waited.kind === 'aborted') signal.throwIfAborted();
      if (waited.kind !== 'found' || waited.value.kind === 'unanswered') throw new TerminalStartError(causes.noAnswer);
      if (waited.value.kind === 'reached') return waited.value.client;
      const ended = waited.value.exit;
      if (!isCleanExit(ended)) throw exitFailureOf(ended);
      return await dialOwn(signal);
    } finally {
      ports.timers.clearTimeout(handle);
    }
  };

  return {
    find,
    findAll,
    all,
    own: async (signal, starts) => {
      let client = await dialOwn(signal);
      while (client === undefined) {
        if (starts.made >= TERMINAL_HOST_STARTS_PER_REQUEST) throw new TerminalStartError(causes.notStarted);
        client = await startAndDial(signal, starts);
      }
      return { ...client, socketPath: own.socketPath };
    },
    closeAt: async (place, signal) => {
      const client = await connected(place.socket, signal);
      if (client === undefined) return false;
      try {
        await client.close(place.terminalId, signal);
        return true;
      } catch (error) {
        signal.throwIfAborted();
        if (isClosedConnection(error)) return true;
        throw error;
      } finally {
        client.dispose();
      }
    },
  };
};
