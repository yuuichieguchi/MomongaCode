import { encodeFrame } from '@momonga/terminal';
import type { RelayChildEvents, RelayPorts } from '@momonga/terminal';

export type FakeRelay = {
  ports: RelayPorts;
  events(): RelayChildEvents;
  writes: Uint8Array[];
  spawned(): number;
  paused(): boolean;
  pauses(): number;
  resumes(): number;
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
  const writes: Uint8Array[] = [];
  const stream = { write: (bytes: Uint8Array) => writes.push(bytes), end: () => undefined };
  return {
    ports: {
      spawn: (_file, _args, _options, events) => {
        spawns += 1;
        captured = events;
        return {
          data: stream,
          control: stream,
          pauseOutput: () => {
            paused = true;
            pauses += 1;
          },
          resumeOutput: () => {
            paused = false;
            resumes += 1;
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
    spawned: () => spawns,
    paused: () => paused,
    pauses: () => pauses,
    resumes: () => resumes,
  };
};
