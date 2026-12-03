import { encodeFrame } from '@momonga/terminal';
import type { RelayChildEvents, RelayEnd, RelayOptions, RelayPorts, RelayProcess, RelayStart } from '@momonga/terminal';

export type FakeRelay = {
  ports: RelayPorts;
  events(): RelayChildEvents;
  writes: Uint8Array[];
  dataWrites: Uint8Array[];
  controlWrites: Uint8Array[];
  dataEnds(): number;
  controlEnds(): number;
  spawned(): number;
  paused(): boolean;
  pauses(): number;
  resumes(): number;
  kills(): number;
  setDataBacklog(bytes: number): void;
  drainData(): void;
  drainListeners(): number;
};

export const dataFrame = (bytes: Uint8Array): Uint8Array => encodeFrame(1, bytes);

export const exitFrame = (code: number, signal: number): Uint8Array => {
  const payload = new Uint8Array(8);
  const view = new DataView(payload.buffer);
  view.setInt32(0, code, false);
  view.setInt32(4, signal, false);
  return encodeFrame(2, payload);
};

export const createFakeRelay = (): FakeRelay => {
  let captured: RelayChildEvents | undefined;
  let spawns = 0;
  let paused = false;
  let pauses = 0;
  let resumes = 0;
  let kills = 0;
  let backlog = 0;
  const drains = new Set<() => void>();
  const writes: Uint8Array[] = [];
  const dataWrites: Uint8Array[] = [];
  const controlWrites: Uint8Array[] = [];
  let dataEnds = 0;
  let controlEnds = 0;
  const data = {
    write: (bytes: Uint8Array): boolean => {
      writes.push(bytes);
      dataWrites.push(bytes);
      return true;
    },
    end: () => {
      dataEnds += 1;
    },
  };
  const control = {
    write: (bytes: Uint8Array): boolean => {
      writes.push(bytes);
      controlWrites.push(bytes);
      return true;
    },
    end: () => {
      controlEnds += 1;
    },
  };
  return {
    ports: {
      spawn: (_file, _args, _options, events) => {
        spawns += 1;
        captured = events;
        return {
          data,
          control,
          pauseOutput: () => {
            paused = true;
            pauses += 1;
          },
          resumeOutput: () => {
            paused = false;
            resumes += 1;
          },
          kill: () => {
            kills += 1;
          },
          dataBacklogBytes: () => backlog,
          onDataDrain: (listener) => {
            const own = (): void => listener();
            drains.add(own);
            return () => {
              drains.delete(own);
            };
          },
        };
      },
      signalName: (signal) => `SIG${signal}`,
    },
    events: () => {
      if (captured === undefined) throw new Error('the fake relay was not spawned');
      return captured;
    },
    writes,
    dataWrites,
    controlWrites,
    dataEnds: () => dataEnds,
    controlEnds: () => controlEnds,
    spawned: () => spawns,
    paused: () => paused,
    pauses: () => pauses,
    resumes: () => resumes,
    kills: () => kills,
    setDataBacklog: (bytes) => {
      backlog = bytes;
    },
    drainData: () => {
      for (const listener of [...drains]) listener();
    },
    drainListeners: () => drains.size,
  };
};

export type FakeRelayProcess = {
  relay: RelayProcess;
  options: Omit<RelayOptions, 'relayPath'>;
  writes: Uint8Array[];
  resizes: Array<{ cols: number; rows: number }>;
  stops(): number;
  kills(): number;
  pauses(): number;
  resumes(): number;
  paused(): boolean;
  emit(bytes: Uint8Array | string): void;
  start(outcome: RelayStart): void;
  end(outcome: RelayEnd): void;
  setInputBacklog(bytes: number): void;
  drainInput(): void;
  written(): string;
  outputListeners(): number;
  drainListeners(): number;
};

export const createFakeRelayProcess = (options: Omit<RelayOptions, 'relayPath'>): FakeRelayProcess => {
  const outputs = new Set<(bytes: Uint8Array) => void>();
  const drains = new Set<() => void>();
  const writes: Uint8Array[] = [];
  const resizes: Array<{ cols: number; rows: number }> = [];
  const started = Promise.withResolvers<RelayStart>();
  const ended = Promise.withResolvers<RelayEnd>();
  let stops = 0;
  let kills = 0;
  let pauses = 0;
  let resumes = 0;
  let paused = false;
  let backlog = 0;
  const relay: RelayProcess = {
    onOutput: (listener) => {
      const own = (bytes: Uint8Array): void => listener(bytes);
      outputs.add(own);
      return () => {
        outputs.delete(own);
      };
    },
    write: (bytes) => {
      writes.push(bytes.slice());
      backlog += bytes.length;
    },
    resize: (cols, rows) => {
      resizes.push({ cols, rows });
    },
    pauseOutput: () => {
      paused = true;
      pauses += 1;
    },
    resumeOutput: () => {
      paused = false;
      resumes += 1;
    },
    stop: () => {
      stops += 1;
      return ended.promise;
    },
    kill: () => {
      kills += 1;
    },
    inputBacklogBytes: () => backlog,
    onInputDrain: (listener) => {
      const own = (): void => listener();
      drains.add(own);
      return () => {
        drains.delete(own);
      };
    },
    started: started.promise,
    ended: ended.promise,
  };
  return {
    relay,
    options,
    writes,
    resizes,
    stops: () => stops,
    kills: () => kills,
    pauses: () => pauses,
    resumes: () => resumes,
    paused: () => paused,
    emit: (bytes) => {
      const payload = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
      for (const listener of [...outputs]) listener(payload);
    },
    start: (outcome) => {
      started.resolve(outcome);
    },
    end: (outcome) => {
      started.resolve({ kind: 'failed', cause: `the relay ended before it was spawned: ${outcome.kind === 'failed' ? outcome.cause : `status ${String(outcome.code)}`}` });
      void started.promise.then(() => {
        ended.resolve(outcome);
      });
    },
    setInputBacklog: (bytes) => {
      backlog = bytes;
    },
    drainInput: () => {
      backlog = 0;
      for (const listener of [...drains]) listener();
    },
    written: () => Buffer.concat(writes).toString('latin1'),
    outputListeners: () => outputs.size,
    drainListeners: () => drains.size,
  };
};
