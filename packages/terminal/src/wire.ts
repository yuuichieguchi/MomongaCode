import { isRecord, parseOutsideJson } from '@momonga/foundation';
import { TERMINAL_DIMENSION_MAX } from '@momonga/protocol';
import { FrameTooLargeError, createFrameReader, encodeFrame } from './frames.ts';

export const TERMINAL_PROTOCOL_VERSION = 1;

const MESSAGE_FRAME = 1;
const BYTES_FRAME = 2;

export { TERMINAL_DIMENSION_MAX };

export const isTerminalDimension = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= TERMINAL_DIMENSION_MAX;

export const MOUSE_ENCODINGS = ['x10', 'utf8', 'sgr', 'urxvt'] as const;
export type MouseEncoding = (typeof MOUSE_ENCODINGS)[number];

export const ATTACH_TAKES = ['always', 'if-free'] as const;
export type AttachTake = (typeof ATTACH_TAKES)[number];

export type TerminalListing = { terminalId: string; sessionId: string; cols: number; rows: number; title: string };

export type TerminalMessage =
  | { op: 'hello'; protocol: number; capability: string }
  | { op: 'hello'; protocol: number; version: string }
  | { op: 'create'; sessionId: string; file: string; args: string[]; cwd: string; env: Record<string, string>; cols: number; rows: number }
  | { op: 'created'; terminalId: string; existing: boolean }
  | { op: 'error'; cause: string }
  | { op: 'list' }
  | { op: 'terminals'; terminals: TerminalListing[] }
  | { op: 'close'; terminalId: string }
  | { op: 'closed' }
  | { op: 'stop' }
  | { op: 'stopping' }
  | { op: 'attach'; terminalId: string; cols: number; rows: number; take: AttachTake }
  | { op: 'attached'; cols: number; rows: number; controller: boolean; title: string; mouseEncoding: MouseEncoding; cursorVisible: boolean }
  | { op: 'input' }
  | { op: 'snapshot' }
  | { op: 'output' }
  | { op: 'resize'; cols: number; rows: number }
  | { op: 'take'; cols: number; rows: number }
  | { op: 'size'; cols: number; rows: number }
  | { op: 'control'; controller: boolean }
  | { op: 'title'; title: string }
  | { op: 'ended'; reason: 'exit'; code: number | null; signal: string | null }
  | { op: 'ended'; reason: 'failed'; cause: string }
  | { op: 'ended'; reason: 'host-stopped' | 'too-slow' };

export type ReceivedMessage = { message: TerminalMessage; bytes?: Uint8Array };

export type MessageReader = { push(chunk: Uint8Array): ReceivedMessage[] };

export class TerminalWireError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'TerminalWireError';
  }
}

const BYTE_CARRYING_OPS: ReadonlySet<TerminalMessage['op']> = new Set(['input', 'snapshot', 'output']);

export const encodeMessage = (message: TerminalMessage, bytes?: Uint8Array): Uint8Array => {
  const head = encodeFrame(MESSAGE_FRAME, new TextEncoder().encode(JSON.stringify(message)));
  if (bytes === undefined) return head;
  const tail = encodeFrame(BYTES_FRAME, bytes);
  const out = new Uint8Array(head.length + tail.length);
  out.set(head, 0);
  out.set(tail, head.length);
  return out;
};

const refuse = (why: string): never => {
  throw new TerminalWireError(`a host message is refused: ${why}`);
};

const text = (record: Record<string, unknown>, field: string): string => {
  const value = record[field];
  return typeof value === 'string' ? value : refuse(`${field} is not a string`);
};

const count = (record: Record<string, unknown>, field: string): number => {
  const value = record[field];
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : refuse(`${field} is not a whole number`);
};

const dimension = (record: Record<string, unknown>, field: string): number => {
  const value = record[field];
  return isTerminalDimension(value) ? value : refuse(`${field} is not a whole number from 1 to ${TERMINAL_DIMENSION_MAX}`);
};

const flag = (record: Record<string, unknown>, field: string): boolean => {
  const value = record[field];
  return typeof value === 'boolean' ? value : refuse(`${field} is not a boolean`);
};

const oneOf = <Choice extends string>(record: Record<string, unknown>, field: string, choices: readonly Choice[]): Choice => {
  const value = record[field];
  const found = choices.find((choice) => choice === value);
  return found ?? refuse(`${field} is not one of ${choices.join(', ')}`);
};

const texts = (record: Record<string, unknown>, field: string): string[] => {
  const value = record[field];
  if (!Array.isArray(value)) return refuse(`${field} is not a list`);
  return value.map((item: unknown) => (typeof item === 'string' ? item : refuse(`${field} holds a value that is not a string`)));
};

const textRecord = (record: Record<string, unknown>, field: string): Record<string, string> => {
  const value = record[field];
  if (!isRecord(value)) return refuse(`${field} is not an object`);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, typeof item === 'string' ? item : refuse(`${field}.${key} is not a string`)]));
};

const nullable = <Value>(record: Record<string, unknown>, field: string, read: (record: Record<string, unknown>, field: string) => Value): Value | null => (record[field] === null ? null : read(record, field));

const integer = (record: Record<string, unknown>, field: string): number => {
  const value = record[field];
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : refuse(`${field} is not an integer`);
};

const listing = (value: unknown): TerminalListing => {
  if (!isRecord(value)) return refuse('a listed terminal is not an object');
  return { terminalId: text(value, 'terminalId'), sessionId: text(value, 'sessionId'), cols: dimension(value, 'cols'), rows: dimension(value, 'rows'), title: text(value, 'title') };
};

const size = (record: Record<string, unknown>): { cols: number; rows: number } => ({ cols: dimension(record, 'cols'), rows: dimension(record, 'rows') });

const ENDED_WITHOUT_EXIT = ['host-stopped', 'too-slow'] as const;

const messageOf = (record: Record<string, unknown>): TerminalMessage => {
  const op = record['op'];
  switch (op) {
    case 'hello':
      return 'capability' in record ? { op, protocol: count(record, 'protocol'), capability: text(record, 'capability') } : { op, protocol: count(record, 'protocol'), version: text(record, 'version') };
    case 'create':
      return { op, sessionId: text(record, 'sessionId'), file: text(record, 'file'), args: texts(record, 'args'), cwd: text(record, 'cwd'), env: textRecord(record, 'env'), ...size(record) };
    case 'created':
      return { op, terminalId: text(record, 'terminalId'), existing: flag(record, 'existing') };
    case 'error':
      return { op, cause: text(record, 'cause') };
    case 'terminals': {
      const listed = record['terminals'];
      return Array.isArray(listed) ? { op, terminals: listed.map(listing) } : refuse('terminals is not a list');
    }
    case 'close':
      return { op, terminalId: text(record, 'terminalId') };
    case 'list':
    case 'closed':
    case 'stop':
    case 'stopping':
    case 'input':
    case 'snapshot':
    case 'output':
      return { op };
    case 'attach':
      return { op, terminalId: text(record, 'terminalId'), ...size(record), take: oneOf(record, 'take', ATTACH_TAKES) };
    case 'attached':
      return { op, ...size(record), controller: flag(record, 'controller'), title: text(record, 'title'), mouseEncoding: oneOf(record, 'mouseEncoding', MOUSE_ENCODINGS), cursorVisible: flag(record, 'cursorVisible') };
    case 'resize':
    case 'take':
    case 'size':
      return { op, ...size(record) };
    case 'control':
      return { op, controller: flag(record, 'controller') };
    case 'title':
      return { op, title: text(record, 'title') };
    case 'ended':
      if (record['reason'] === 'exit') {
        const code = nullable(record, 'code', integer);
        const signal = nullable(record, 'signal', text);
        if ((code === null) === (signal === null)) return refuse('an exit carries exactly one of code and signal');
        return { op, reason: 'exit', code, signal };
      }
      if (record['reason'] === 'failed') return { op, reason: 'failed', cause: text(record, 'cause') };
      return { op, reason: oneOf(record, 'reason', ENDED_WITHOUT_EXIT) };
    default:
      return refuse(typeof op === 'string' ? `the op ${op} is unknown` : 'it has no op');
  }
};

const decodeMessage = (payload: Uint8Array): TerminalMessage => {
  let value: unknown;
  try {
    value = parseOutsideJson(new TextDecoder('utf-8', { fatal: true }).decode(payload));
  } catch (error) {
    throw new TerminalWireError('a host message is not JSON', { cause: error });
  }
  return isRecord(value) ? messageOf(value) : refuse('it is not a JSON object');
};

export const createMessageReader = (maxFrameBytes: number): MessageReader => {
  const frames = createFrameReader(maxFrameBytes);
  let waiting: TerminalMessage | undefined;
  const framesOf = (chunk: Uint8Array): ReturnType<typeof frames.push> => {
    try {
      return frames.push(chunk);
    } catch (error) {
      if (error instanceof FrameTooLargeError) throw new TerminalWireError(error.message, { cause: error });
      throw error;
    }
  };
  return {
    push: (chunk) => {
      const received: ReceivedMessage[] = [];
      for (const frame of framesOf(chunk)) {
        if (frame.type === BYTES_FRAME) {
          if (waiting === undefined) refuse('a bytes frame follows no message that carries bytes');
          else received.push({ message: waiting, bytes: frame.payload });
          waiting = undefined;
          continue;
        }
        if (frame.type !== MESSAGE_FRAME) refuse(`the frame type ${frame.type} is unknown`);
        if (waiting !== undefined) refuse(`the message ${waiting.op} is not followed by its bytes`);
        const message = decodeMessage(frame.payload);
        if (BYTE_CARRYING_OPS.has(message.op)) waiting = message;
        else received.push({ message });
      }
      return received;
    },
  };
};
