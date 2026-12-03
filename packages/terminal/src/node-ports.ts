import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import net from 'node:net';
import { constants } from 'node:os';
import { listenUnix, nodeFileSystem, personCapabilityOf, systemRandom } from '@momonga/foundation';
import type { ClientPorts, ClientSocket } from './client.ts';
import { createEmulator } from './emulator.ts';
import type { HostListener, TerminalHostShellPorts } from './host-entry.ts';
import type { HostConnection } from './host.ts';
import { signalNameIn, startRelay } from './relay-process.ts';
import type { RelayPorts, RelayStream } from './relay-process.ts';
import type { Writable } from 'node:stream';

const streamOf = (writable: Writable, failed: (error: Error) => void): RelayStream => {
  writable.on('error', failed);
  return {
    write: (bytes) => writable.write(bytes),
    end: () => {
      writable.end();
    },
  };
};

const SIGNAL_NAMES: ReadonlyMap<number, string> = new Map(Object.entries(constants.signals).map(([name, number]) => [number, name]));

export const nodeRelayPorts: RelayPorts = {
  spawn: (file, args, { cwd, env }, events) => {
    const child = spawn(file, [...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    const [data, output, diagnostics, control] = child.stdio;
    if (data === null || output === null || diagnostics === null || control === undefined || control === null || !('write' in control)) throw new Error('the relay was started without its four pipes');
    output.on('data', (chunk: Buffer) => events.output(new Uint8Array(chunk)));
    diagnostics.on('data', (chunk: Buffer) => events.diagnostics(new Uint8Array(chunk)));
    child.on('spawn', events.spawned);
    child.on('error', events.failed);
    child.on('close', (code, signal) => events.closed(code, signal));
    return {
      data: streamOf(data, events.inputFailed),
      control: streamOf(control, events.inputFailed),
      pauseOutput: () => {
        output.pause();
      },
      resumeOutput: () => {
        output.resume();
      },
      kill: () => {
        child.kill('SIGKILL');
      },
      dataBacklogBytes: () => data.writableLength,
      onDataDrain: (listener) => {
        const own = (): void => listener();
        data.on('drain', own);
        return () => {
          data.off('drain', own);
        };
      },
    };
  },
  signalName: (signal) => signalNameIn(SIGNAL_NAMES, signal),
};

const bytesOf = (chunk: Buffer): Uint8Array => new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);

const clientSocketOf = (socket: net.Socket): ClientSocket => ({
  write: (bytes) => {
    socket.write(bytes);
  },
  unsentBytes: () => socket.writableLength,
  close: () => {
    socket.destroy();
  },
});

export const nodeClientPorts: ClientPorts = {
  dial: (socketPath, signal, events) =>
    new Promise<ClientSocket>((resolve, reject) => {
      const socket = net.connect(socketPath);
      const onAbort = (): void => {
        socket.destroy();
        reject(signal.reason);
      };
      const failedToDial = (error: Error): void => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      };
      socket.once('error', failedToDial);
      socket.once('connect', () => {
        signal.removeEventListener('abort', onAbort);
        socket.off('error', failedToDial);
        let failure: Error | undefined;
        socket.on('error', (error) => {
          failure = error;
        });
        socket.on('data', (chunk: Buffer) => events.data(bytesOf(chunk)));
        socket.on('close', () => events.closed(failure));
        resolve(clientSocketOf(socket));
      });
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }),
};

const hostConnectionOf = (socket: net.Socket, ending: ReadonlySet<net.Socket>): HostConnection => ({
  send: (bytes) => {
    if (!ending.has(socket)) socket.write(bytes);
  },
  unsentBytes: () => socket.writableLength,
  pauseReading: () => {
    if (!ending.has(socket)) socket.pause();
  },
  resumeReading: () => {
    if (!ending.has(socket)) socket.resume();
  },
  close: () => {
    socket.destroy();
  },
});

const sameSecret = (given: string, expected: string): boolean => {
  const presented = Buffer.from(given, 'utf8');
  const wanted = Buffer.from(expected, 'utf8');
  return presented.length === wanted.length && timingSafeEqual(presented, wanted);
};

export const nodeTerminalHostShellPorts: TerminalHostShellPorts = {
  listen: (socketPath, mechanism, signal, events) => {
    const open = new Set<net.Socket>();
    const ending = new Set<net.Socket>();
    let closed = false;
    const server = net.createServer((socket) => {
      open.add(socket);
      socket.on('error', () => {
        socket.destroy();
      });
      const side = events.accepted(hostConnectionOf(socket, ending));
      socket.on('data', (chunk: Buffer) => {
        if (!ending.has(socket)) side.received(bytesOf(chunk));
      });
      socket.on('close', () => {
        open.delete(socket);
        if (!ending.has(socket)) side.closed();
      });
    });
    const bound = Promise.withResolvers<void>();
    server.once('listening', () => bound.resolve());
    const listening = listenUnix(server, socketPath, { mechanism }, signal).then(() => {
      server.on('error', events.failed);
      if (closed) server.close();
    });
    void listening.then(undefined, bound.reject);
    const listener: HostListener = {
      close: () => {
        closed = true;
        if (server.listening) server.close();
      },
      endConnections: (allClosed) => {
        const remainingOpen = [...open];
        let remaining = remainingOpen.length;
        if (remaining === 0) allClosed();
        for (const socket of remainingOpen) {
          socket.once('close', () => {
            remaining -= 1;
            if (remaining === 0) allClosed();
          });
          ending.add(socket);
          socket.resume();
          socket.end();
        }
        return () => {
          for (const socket of remainingOpen) socket.destroy();
        };
      },
    };
    return { listener, bound: bound.promise, listening };
  },
  core: ({ home, relayPath, mechanism }) => ({
    personCapability: () => personCapabilityOf({ files: nodeFileSystem, random: systemRandom, lock: mechanism }, home),
    sameSecret,
    startRelay: (relay) => startRelay(nodeRelayPorts, { ...relay, relayPath }),
    createEmulator,
  }),
};
