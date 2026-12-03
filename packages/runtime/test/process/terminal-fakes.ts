import { acquireProcessLock, terminalHostPathsOf } from '@momonga/foundation';
import type { ProcessLock } from '@momonga/foundation';
import { TerminalHostClosedError, TerminalHostProtocolError, TerminalHostRequestError, TerminalWireError } from '@momonga/terminal';
import type { CreateAnswer, CreateRequest, TerminalHostClient, TerminalHostTarget, TerminalListing } from '@momonga/terminal';
import { testKernelLock } from '@momonga/testkit';
import type { TerminalHostExit, TerminalHostProcess } from '../../src/process/terminal-host-launch.ts';

export type FakeHost = {
  version: string;
  terminals: TerminalListing[];
  hello?: 'closed' | 'refused-frame' | 'wrong';
  list?: 'error' | 'closed' | 'refused-frame' | 'wrong';
  close?: 'error' | 'closed' | 'wrong';
  create?: (request: CreateRequest, signal: AbortSignal) => Promise<CreateAnswer>;
  afterList?: () => void;
  closing?: (signal: AbortSignal) => Promise<void>;
};

export type Socket = FakeHost | { errno: string } | { pending: Promise<FakeHost> };

export const errnoError = (code: string): Error => Object.assign(new Error(`connect ${code}`), { code });

export const listing = (sessionId: string, terminalId: string): TerminalListing => ({ terminalId, sessionId, cols: 80, rows: 24, title: '' });

const closedError = (): TerminalHostClosedError => new TerminalHostClosedError('the connection to the terminal host closed');

const refusedFrame = (): TerminalHostProtocolError => new TerminalHostProtocolError('the terminal host sent a frame the client refuses: bad', { cause: new TerminalWireError('bad') });

const wrongAnswer = (): TerminalHostProtocolError => new TerminalHostProtocolError('the terminal host sent stopping, which this connection did not wait for');

export const createHostWorld = () => {
  const sockets = new Map<string, Socket>();
  const dials: string[] = [];
  const opened: Array<{ socketPath: string; disposed: boolean }> = [];
  const closes: Array<{ socketPath: string; terminalId: string }> = [];
  const creates: Array<{ socketPath: string; request: CreateRequest }> = [];
  const capabilities: string[] = [];

  const clientOf = (socketPath: string, host: FakeHost): TerminalHostClient => {
    const record = { socketPath, disposed: false };
    opened.push(record);
    return {
      version: host.version,
      create: async (request, signal) => {
        signal.throwIfAborted();
        creates.push({ socketPath, request });
        if (host.create === undefined) throw new Error(`the host at ${socketPath} was not scripted for create`);
        return host.create(request, signal);
      },
      list: async (signal) => {
        signal.throwIfAborted();
        if (host.list === 'error') throw new TerminalHostRequestError('list', 'no list today');
        if (host.list === 'closed') throw closedError();
        if (host.list === 'refused-frame') throw refusedFrame();
        if (host.list === 'wrong') throw wrongAnswer();
        const listed = host.terminals;
        host.afterList?.();
        return listed;
      },
      close: async (terminalId, signal) => {
        signal.throwIfAborted();
        closes.push({ socketPath, terminalId });
        if (host.close === 'error') throw new TerminalHostRequestError('close', 'not held');
        if (host.close === 'closed') throw closedError();
        if (host.close === 'wrong') throw wrongAnswer();
        await host.closing?.(signal);
        host.terminals = host.terminals.filter((terminal) => terminal.terminalId !== terminalId);
      },
      stop: () => Promise.reject(new Error('the runtime never stops a host')),
      attach: () => {
        throw new Error('the runtime never attaches');
      },
      dispose: () => {
        record.disposed = true;
      },
    };
  };

  const answer = async (socketPath: string, socket: Socket, signal: AbortSignal): Promise<TerminalHostClient> => {
    if ('errno' in socket) throw errnoError(socket.errno);
    if ('pending' in socket) {
      const aborted = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      return answer(socketPath, await Promise.race([socket.pending, aborted]), signal);
    }
    if (socket.hello === 'closed') throw closedError();
    if (socket.hello === 'refused-frame') throw refusedFrame();
    if (socket.hello === 'wrong') throw wrongAnswer();
    return clientOf(socketPath, socket);
  };

  const connect = async (target: TerminalHostTarget, signal: AbortSignal): Promise<TerminalHostClient> => {
    signal.throwIfAborted();
    dials.push(target.socketPath);
    capabilities.push(target.capability);
    return answer(target.socketPath, sockets.get(target.socketPath) ?? { errno: 'ENOENT' }, signal);
  };

  return { sockets, dials, opened, closes, creates, capabilities, connect, allDisposed: () => opened.every((client) => client.disposed) };
};

export type StartedHost = { relayPath: string; exit(outcome: TerminalHostExit): void };

export const createStarter = (onStart: (started: StartedHost, index: number) => void = () => undefined) => {
  const started: StartedHost[] = [];
  const start = (relayPath: string): TerminalHostProcess => {
    const exited = Promise.withResolvers<TerminalHostExit>();
    const host: StartedHost = { relayPath, exit: (outcome) => exited.resolve(outcome) };
    started.push(host);
    onStart(host, started.length - 1);
    return { exited: exited.promise };
  };
  return { started, start };
};

export const holdHostLocks = async (run: string, versions: readonly string[]): Promise<ProcessLock[]> =>
  Promise.all(versions.map((version) => acquireProcessLock(terminalHostPathsOf({ run }, version).lockPath, undefined, { mechanism: testKernelLock() })));
