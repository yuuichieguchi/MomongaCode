import { FrameTooLargeError, createFrameReader, encodeFrame } from './frames.ts';
import { TERMINAL_DIMENSION_MAX, isTerminalDimension } from './wire.ts';

export const RELAY_MAX_FRAME_BYTES = 1_048_576;
export const RELAY_DATA_CHUNK_BYTES = 65_536;
export const RELAY_STDERR_KEPT_BYTES = 4096;

const DATA_FRAME = 1;
const RESIZE_FRAME = 2;
const HANGUP_FRAME = 3;
const EXIT_FRAME = 2;
const EXIT_PAYLOAD_BYTES = 8;
const NO_STATUS = -1;

export type RelayEnd = { kind: 'exit'; code: number | null; signal: string | null } | { kind: 'failed'; cause: string };

export type RelayOptions = {
  relayPath: string;
  cols: number;
  rows: number;
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
};

export type RelayStream = { write(bytes: Uint8Array): boolean; end(): void };

export type RelayStart = { kind: 'started' } | { kind: 'failed'; cause: string };

export type RelayChildEvents = {
  spawned(): void;
  output(bytes: Uint8Array): void;
  diagnostics(bytes: Uint8Array): void;
  failed(error: Error): void;
  inputFailed(error: Error): void;
  closed(code: number | null, signal: string | null): void;
};

export type RelayChild = {
  data: RelayStream;
  control: RelayStream;
  pauseOutput(): void;
  resumeOutput(): void;
  kill(): void;
  dataBacklogBytes(): number;
  onDataDrain(listener: () => void): () => void;
};

export type RelayPorts = {
  spawn(file: string, args: readonly string[], options: { cwd: string; env: Record<string, string> }, events: RelayChildEvents): RelayChild;
  signalName(signal: number): string;
};

export type RelayProcess = {
  onOutput(listener: (bytes: Uint8Array) => void): () => void;
  write(bytes: Uint8Array): void;
  resize(cols: number, rows: number): void;
  hangup(): void;
  pauseOutput(): void;
  resumeOutput(): void;
  stop(): Promise<RelayEnd>;
  kill(): void;
  inputBacklogBytes(): number;
  onInputDrain(listener: () => void): () => void;
  readonly started: Promise<RelayStart>;
  readonly ended: Promise<RelayEnd>;
};

const checkedSize = (cols: number, rows: number): void => {
  if (!isTerminalDimension(cols) || !isTerminalDimension(rows)) throw new RangeError(`a terminal of ${cols} columns and ${rows} rows is outside 1 to ${TERMINAL_DIMENSION_MAX}`);
};

const resizePayload = (cols: number, rows: number): Uint8Array => {
  checkedSize(cols, rows);
  const payload = new Uint8Array(4);
  const view = new DataView(payload.buffer);
  view.setUint16(0, cols, false);
  view.setUint16(2, rows, false);
  return payload;
};

export const signalNameIn = (table: ReadonlyMap<number, string>, signal: number): string => table.get(signal) ?? String(signal);

const statusOf = (value: number): number | null => (value === NO_STATUS ? null : value);

export const startRelay = (ports: RelayPorts, options: RelayOptions): RelayProcess => {
  checkedSize(options.cols, options.rows);
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const frames = createFrameReader(RELAY_MAX_FRAME_BYTES);
  const decoder = new TextDecoder();
  let diagnostics = '';
  let exit: RelayEnd | undefined;
  let fault: string | undefined;
  let inputOpen = true;
  let settle: (end: RelayEnd) => void = () => undefined;
  const ended = new Promise<RelayEnd>((resolve) => {
    settle = resolve;
  });
  const start = Promise.withResolvers<RelayStart>();
  const endInput = (): void => {
    if (!inputOpen) return;
    inputOpen = false;
    child.data.end();
    child.control.end();
  };

  const failWith = (cause: string): void => {
    fault ??= cause;
    endInput();
  };

  const read = (frame: { type: number; payload: Uint8Array }): void => {
    if (frame.type === DATA_FRAME) {
      for (const listener of [...listeners]) listener(frame.payload);
      return;
    }
    if (frame.type === EXIT_FRAME && frame.payload.length === EXIT_PAYLOAD_BYTES) {
      const view = new DataView(frame.payload.buffer, frame.payload.byteOffset, EXIT_PAYLOAD_BYTES);
      const codeField = view.getInt32(0, false);
      const signalField = view.getInt32(4, false);
      const code = statusOf(codeField);
      const signal = statusOf(signalField);
      if ((code === null) === (signal === null)) {
        failWith(`the relay wrote an exit frame with code ${codeField} and signal ${signalField}`);
        return;
      }
      exit = { kind: 'exit', code, signal: signal === null ? null : ports.signalName(signal) };
      return;
    }
    failWith(`the relay wrote a frame of unknown type ${frame.type} and length ${frame.payload.length}`);
  };

  const withDiagnostics = (cause: string): string => (diagnostics.length === 0 ? cause : `${cause}: ${diagnostics.trim()}`);

  const child = ports.spawn(options.relayPath, [String(options.cols), String(options.rows), options.file, ...options.args], { cwd: options.cwd, env: options.env }, {
    output: (bytes) => {
      if (fault !== undefined) return;
      try {
        for (const frame of frames.push(bytes)) read(frame);
      } catch (error) {
        if (!(error instanceof FrameTooLargeError)) throw error;
        failWith(`the relay broke its frame protocol: ${error.message}`);
      }
    },
    diagnostics: (bytes) => {
      diagnostics = (diagnostics + decoder.decode(bytes, { stream: true })).slice(-RELAY_STDERR_KEPT_BYTES);
    },
    spawned: () => {
      start.resolve({ kind: 'started' });
    },
    failed: (error) => {
      start.resolve({ kind: 'failed', cause: error.message });
      failWith(error.message);
    },
    inputFailed: () => {
      endInput();
    },
    closed: (code, signal) => {
      inputOpen = false;
      const ending = signal === null ? `status ${String(code)}` : signal;
      const end: RelayEnd = exit ?? { kind: 'failed', cause: withDiagnostics(fault ?? `the relay ended with ${ending} before the program's exit`) };
      start.resolve({ kind: 'failed', cause: withDiagnostics(`the relay ended with ${ending} before it was spawned`) });
      void start.promise.then(() => {
        settle(end);
      });
    },
  });

  const sendControl = (type: number, payload: Uint8Array): void => {
    if (inputOpen) child.control.write(encodeFrame(type, payload));
  };

  return {
    onOutput: (listener) => {
      const own = (bytes: Uint8Array): void => listener(bytes);
      listeners.add(own);
      return () => {
        listeners.delete(own);
      };
    },
    write: (bytes) => {
      if (!inputOpen) return;
      for (let offset = 0; offset < bytes.length; offset += RELAY_DATA_CHUNK_BYTES) child.data.write(encodeFrame(DATA_FRAME, bytes.subarray(offset, offset + RELAY_DATA_CHUNK_BYTES)));
    },
    resize: (cols, rows) => {
      sendControl(RESIZE_FRAME, resizePayload(cols, rows));
    },
    hangup: () => {
      sendControl(HANGUP_FRAME, new Uint8Array(0));
    },
    pauseOutput: () => {
      child.pauseOutput();
    },
    resumeOutput: () => {
      child.resumeOutput();
    },
    stop: () => {
      sendControl(HANGUP_FRAME, new Uint8Array(0));
      endInput();
      return ended;
    },
    kill: () => {
      child.kill();
    },
    inputBacklogBytes: () => child.dataBacklogBytes(),
    onInputDrain: (listener) => child.onDataDrain(listener),
    started: start.promise,
    ended,
  };
};
