import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { signalNameIn } from './relay-process.ts';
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
