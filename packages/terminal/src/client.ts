import { RELAY_MAX_FRAME_BYTES } from './relay-process.ts';
import { TERMINAL_PROTOCOL_VERSION, TerminalWireError, createMessageReader, encodeMessage } from './wire.ts';
import type { AttachTake, ReceivedMessage, TerminalListing, TerminalMessage } from './wire.ts';

export type ClientSocketEvents = { data(chunk: Uint8Array): void; closed(failure: Error | undefined): void };

export type ClientSocket = { write(bytes: Uint8Array): void; unsentBytes(): number; close(): void };

export type ClientPorts = { dial(socketPath: string, signal: AbortSignal, events: ClientSocketEvents): Promise<ClientSocket> };

export type TerminalHostTarget = { socketPath: string; capability: string };

export type CreateRequest = Omit<Extract<TerminalMessage, { op: 'create' }>, 'op'>;

export type CreateAnswer = { kind: 'created'; terminalId: string; existing: boolean } | { kind: 'error'; cause: string };

export type AttachRequest = { terminalId: string; cols: number; rows: number; take: AttachTake };

const ATTACHMENT_OPS = ['attached', 'snapshot', 'output', 'size', 'control', 'title', 'ended', 'error'] as const;

export type AttachmentMessage = Extract<TerminalMessage, { op: (typeof ATTACHMENT_OPS)[number] }>;

export type AttachmentOwner = {
  onMessage(message: AttachmentMessage, bytes: Uint8Array | undefined): void;
  onClose(error: TerminalHostClosedError | TerminalHostProtocolError): void;
};

export type TerminalAttachment = {
  input(bytes: Uint8Array): void;
  resize(cols: number, rows: number): void;
  take(cols: number, rows: number): void;
  unsentBytes(): number;
};

export type TerminalHostClient = {
  readonly version: string;
  create(request: CreateRequest, signal: AbortSignal): Promise<CreateAnswer>;
  list(signal: AbortSignal): Promise<TerminalListing[]>;
  close(terminalId: string, signal: AbortSignal): Promise<void>;
  stop(signal: AbortSignal): Promise<void>;
  attach(request: AttachRequest, owner: AttachmentOwner): TerminalAttachment;
  dispose(): void;
};

export class TerminalHostClosedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'TerminalHostClosedError';
  }
}

export class TerminalHostProtocolError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'TerminalHostProtocolError';
  }
}

export class TerminalHostRequestError extends Error {
  readonly op: string;
  readonly hostCause: string;

  constructor(op: string, hostCause: string) {
    super(`the terminal host refused ${op}: ${hostCause}`);
    this.name = 'TerminalHostRequestError';
    this.op = op;
    this.hostCause = hostCause;
  }
}

type Reading<T> = { kind: 'value'; value: T } | { kind: 'refused'; error: Error } | { kind: 'wrong' };

type Pending = {
  readonly frame: Uint8Array;
  sent: boolean;
  take(message: TerminalMessage): boolean;
  fail(error: Error): void;
  aborted(reason: unknown): void;
};

type ClientState = 'greeting' | 'ready' | 'attached' | 'closed';

const WRONG: Reading<never> = { kind: 'wrong' };

const isAttachmentMessage = (message: TerminalMessage): message is AttachmentMessage => ATTACHMENT_OPS.some((op) => op === message.op);

const refusedOr = <T>(op: string, answer: TerminalMessage, read: (answer: TerminalMessage) => Reading<T>): Reading<T> =>
  answer.op === 'error' ? { kind: 'refused', error: new TerminalHostRequestError(op, answer.cause) } : read(answer);

const helloOf = (answer: TerminalMessage): Reading<string> => (answer.op === 'hello' && 'version' in answer ? { kind: 'value', value: answer.version } : WRONG);

const createdOf = (answer: TerminalMessage): Reading<CreateAnswer> => {
  if (answer.op === 'created') return { kind: 'value', value: { kind: 'created', terminalId: answer.terminalId, existing: answer.existing } };
  if (answer.op === 'error') return { kind: 'value', value: { kind: 'error', cause: answer.cause } };
  return WRONG;
};

const listedOf = (answer: TerminalMessage): Reading<TerminalListing[]> => refusedOr('list', answer, (given) => (given.op === 'terminals' ? { kind: 'value', value: given.terminals } : WRONG));

const doneOf =
  (op: 'close' | 'stop', expected: 'closed' | 'stopping') =>
  (answer: TerminalMessage): Reading<undefined> =>
    refusedOr(op, answer, (given) => (given.op === expected ? { kind: 'value', value: undefined } : WRONG));

export const connectTerminalHost = async (ports: ClientPorts, target: TerminalHostTarget, signal: AbortSignal): Promise<TerminalHostClient> => {
  signal.throwIfAborted();
  const reader = createMessageReader(RELAY_MAX_FRAME_BYTES);
  const line: Pending[] = [];
  const outbox: Uint8Array[] = [];
  let state: ClientState = 'greeting';
  let closedBy: TerminalHostClosedError | TerminalHostProtocolError | undefined;
  let owner: AttachmentOwner | undefined;
  let attachmentEnded = false;
  let socket: ClientSocket | undefined;

  const isClosed = (): boolean => state === 'closed';

  const shut = (error: TerminalHostClosedError | TerminalHostProtocolError): void => {
    if (state === 'closed') return;
    state = 'closed';
    closedBy = error;
    outbox.splice(0);
    socket?.close();
    for (const pending of line.splice(0)) pending.fail(error);
    owner?.onClose(error);
  };

  const flush = (): void => {
    if (socket === undefined) return;
    while (state !== 'closed') {
      const head = line[0];
      if (head !== undefined) {
        if (!head.sent) {
          head.sent = true;
          socket.write(head.frame);
        }
        return;
      }
      const next = outbox.shift();
      if (next === undefined) return;
      socket.write(next);
    }
  };

  const unexpected = (message: TerminalMessage): void => {
    shut(new TerminalHostProtocolError(`the terminal host sent ${message.op}, which this connection did not wait for`));
  };

  const deliver = ({ message, bytes }: ReceivedMessage): void => {
    const head = line[0];
    if (head !== undefined) {
      if (!head.take(message)) {
        unexpected(message);
        return;
      }
      line.shift();
      flush();
      return;
    }
    if (owner !== undefined && isAttachmentMessage(message)) {
      if (message.op === 'ended') attachmentEnded = true;
      owner.onMessage(message, bytes);
      return;
    }
    unexpected(message);
  };

  const events: ClientSocketEvents = {
    data: (chunk) => {
      if (isClosed()) return;
      let received: ReceivedMessage[];
      try {
        received = reader.push(chunk);
      } catch (error) {
        if (!(error instanceof TerminalWireError)) throw error;
        shut(new TerminalHostProtocolError(`the terminal host sent a frame the client refuses: ${error.message}`, { cause: error }));
        return;
      }
      for (const each of received) {
        if (isClosed()) return;
        deliver(each);
      }
    },
    closed: (failure) => {
      shut(new TerminalHostClosedError('the connection to the terminal host closed', failure === undefined ? undefined : { cause: failure }));
    },
  };

  const request = <T>(message: TerminalMessage, own: AbortSignal, read: (answer: TerminalMessage) => Reading<T>): Promise<T> => {
    if (closedBy !== undefined) return Promise.reject(closedBy);
    if (state === 'attached') return Promise.reject(new Error(`a connection that carries an attachment takes no ${message.op} request`));
    if (own.aborted) return Promise.reject(own.reason);
    const outcome = Promise.withResolvers<T>();
    let settled = false;
    const settle = (): boolean => {
      if (settled) return false;
      settled = true;
      own.removeEventListener('abort', onAbort);
      return true;
    };
    const pending: Pending = {
      frame: encodeMessage(message),
      sent: false,
      take: (answer) => {
        const reading = read(answer);
        if (reading.kind === 'wrong') return false;
        if (!settle()) return true;
        if (reading.kind === 'value') outcome.resolve(reading.value);
        else outcome.reject(reading.error);
        return true;
      },
      fail: (error) => {
        if (settle()) outcome.reject(error);
      },
      aborted: (reason) => {
        if (!settle()) return;
        outcome.reject(reason);
        if (state === 'greeting') {
          shut(new TerminalHostClosedError('the greeting of the terminal host was abandoned', { cause: reason }));
          return;
        }
        if (!pending.sent) line.splice(line.indexOf(pending), 1);
      },
    };
    const onAbort = (): void => pending.aborted(own.reason);
    own.addEventListener('abort', onAbort, { once: true });
    line.push(pending);
    flush();
    return outcome.promise;
  };

  const enqueue = (frame: Uint8Array): void => {
    if (state === 'closed') return;
    outbox.push(frame);
    flush();
  };

  const carry = (frame: Uint8Array): void => {
    if (attachmentEnded) return;
    enqueue(frame);
  };

  const dialed = await ports.dial(target.socketPath, signal, events);
  socket = dialed;
  const attach = (attachRequest: AttachRequest, given: AttachmentOwner): TerminalAttachment => {
    if (closedBy !== undefined) throw closedBy;
    if (state === 'attached') throw new Error('a connection carries one attachment');
    state = 'attached';
    owner = given;
    enqueue(encodeMessage({ op: 'attach', ...attachRequest }));
    return {
      input: (bytes) => {
        let from = 0;
        do {
          carry(encodeMessage({ op: 'input' }, bytes.subarray(from, from + RELAY_MAX_FRAME_BYTES)));
          from += RELAY_MAX_FRAME_BYTES;
        } while (from < bytes.length);
      },
      resize: (cols, rows) => carry(encodeMessage({ op: 'resize', cols, rows })),
      take: (cols, rows) => carry(encodeMessage({ op: 'take', cols, rows })),
      unsentBytes: () => dialed.unsentBytes() + outbox.reduce((total, frame) => total + frame.length, 0),
    };
  };

  const version = await request({ op: 'hello', protocol: TERMINAL_PROTOCOL_VERSION, capability: target.capability }, signal, helloOf);
  state = 'ready';
  return {
    version,
    create: (given, own) => request({ op: 'create', ...given }, own, createdOf),
    list: (own) => request({ op: 'list' }, own, listedOf),
    close: (terminalId, own) => request({ op: 'close', terminalId }, own, doneOf('close', 'closed')),
    stop: (own) => request({ op: 'stop' }, own, doneOf('stop', 'stopping')),
    attach,
    dispose: () => {
      shut(new TerminalHostClosedError('the terminal host client was disposed'));
    },
  };
};
