import { LOCAL_REQUEST_HEADERS_TIMEOUT_MS, SANDBOX_KILL_GRACE_MS, STARTUP_TIMEOUT_MS } from '@momonga/foundation';
import { TERMINAL_SCROLLBACK_LINES } from './emulator.ts';
import type { Emulator, EmulatorOptions, Snapshot } from './emulator.ts';
import { connectRelayToEmulator, createOutputGate } from './flow.ts';
import type { OutputGate } from './flow.ts';
import { RELAY_MAX_FRAME_BYTES } from './relay-process.ts';
import type { RelayEnd, RelayOptions, RelayProcess } from './relay-process.ts';
import { TERMINAL_PROTOCOL_VERSION, TerminalWireError, createMessageReader, encodeMessage } from './wire.ts';
import type { MessageReader, ReceivedMessage, TerminalMessage } from './wire.ts';

export const TERMINAL_VIEWER_BACKLOG_BYTES = 8 * 1024 * 1024;
export const TERMINAL_INPUT_BACKLOG_BYTES = RELAY_MAX_FRAME_BYTES;
export const TERMINAL_CLOSE_BOUND_MS = 2 * SANDBOX_KILL_GRACE_MS;
export const TERMINAL_HOST_FIRST_CONNECTION_MS = STARTUP_TIMEOUT_MS;

export type HostConnection = {
  send(bytes: Uint8Array): void;
  unsentBytes(): number;
  pauseReading(): void;
  resumeReading(): void;
  close(): void;
};

export type HostTimer = { after(ms: number, run: () => void): () => void };

export type HostPorts = {
  version: string;
  personCapability(): Promise<string>;
  sameSecret(given: string, expected: string): boolean;
  startRelay(options: Omit<RelayOptions, 'relayPath'>): RelayProcess;
  createEmulator(options: EmulatorOptions): Emulator;
  newTerminalId(): string;
  timer: HostTimer;
};

export type HostSide = { received(chunk: Uint8Array): void; closed(): void };

export type TerminalHost = {
  connect(connection: HostConnection): HostSide;
  stop(): Promise<void>;
  onEmpty(listener: () => void): () => void;
};

type Outgoing = { message: TerminalMessage; bytes?: Uint8Array };

type Attachment = {
  readonly connection: Connection;
  readonly terminal: Terminal;
  waiting: Outgoing[] | undefined;
  snapshotBytes: number;
  ended: boolean;
};

type Hold = { kind: 'hello' } | { kind: 'input'; release: () => void };

type Connection = {
  readonly port: HostConnection;
  readonly reader: MessageReader;
  readonly queue: ReceivedMessage[];
  open: boolean;
  greeted: boolean;
  cancelHelloBound: () => void;
  hold: Hold | undefined;
  readingPaused: boolean;
  attachment: Attachment | undefined;
};

type Creator = { connection: Connection; existing: boolean };

type CreateMessage = Extract<TerminalMessage, { op: 'create' }>;

type Successor = { readonly message: CreateMessage; readonly creators: Connection[] };

type Terminal = {
  readonly terminalId: string;
  readonly sessionId: string;
  readonly relay: RelayProcess;
  readonly emulator: Emulator;
  readonly gate: OutputGate;
  readonly attachments: Set<Attachment>;
  readonly drainWaiters: Set<() => void>;
  readonly snapshots: Set<Promise<Snapshot>>;
  readonly creators: Creator[];
  readonly closers: Connection[];
  readonly finished: PromiseWithResolvers<void>;
  readonly disconnect: Array<() => void>;
  cols: number;
  rows: number;
  live: boolean;
  closing: boolean;
  startFailure: string | undefined;
  successor: Successor | undefined;
  controller: Attachment | undefined;
  cancelKill: (() => void) | undefined;
};

const snapshotChunks = (bytes: Uint8Array): Uint8Array[] => {
  const chunks = [bytes.subarray(0, RELAY_MAX_FRAME_BYTES)];
  for (let offset = RELAY_MAX_FRAME_BYTES; offset < bytes.length; offset += RELAY_MAX_FRAME_BYTES) chunks.push(bytes.subarray(offset, offset + RELAY_MAX_FRAME_BYTES));
  return chunks;
};

const bytesOf = (received: ReceivedMessage): Uint8Array => {
  if (received.bytes === undefined) throw new TerminalWireError(`the message ${received.message.op} came without its bytes`);
  return received.bytes;
};

const causeOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const endCauseOf = (end: RelayEnd): string =>
  end.kind === 'failed' ? end.cause : `the program ended with ${end.signal === null ? `status ${String(end.code)}` : end.signal} before the terminal started`;

const STOPPING_CAUSE = 'the terminal host is stopping';

const endedOf = (end: RelayEnd): TerminalMessage => (end.kind === 'exit' ? { op: 'ended', reason: 'exit', code: end.code, signal: end.signal } : { op: 'ended', reason: 'failed', cause: end.cause });

export const createTerminalHost = (ports: HostPorts): TerminalHost => {
  const connections = new Set<Connection>();
  const bySession = new Map<string, Terminal>();
  const byId = new Map<string, Terminal>();
  const retiring = new Set<RelayProcess>();
  const emptyListeners = new Set<() => void>();
  const encoder = new TextEncoder();
  let emptied = false;
  let stopping: Promise<void> | undefined;
  const released = new Set<Connection>();
  let depth = 0;

  const checkEmpty = (): void => {
    if (emptied || connections.size > 0 || bySession.size > 0 || retiring.size > 0) return;
    emptied = true;
    for (const listener of [...emptyListeners]) listener();
  };

  const pumpReleased = (): void => {
    depth += 1;
    try {
      for (let next = released.values().next(); !next.done; next = released.values().next()) {
        released.delete(next.value);
        pump(next.value);
      }
    } finally {
      depth -= 1;
    }
  };

  const atomic = <T>(run: () => T): T => {
    depth += 1;
    try {
      return run();
    } finally {
      depth -= 1;
      if (depth === 0 && released.size > 0) pumpReleased();
    }
  };

  const after = (ms: number, run: () => void): (() => void) => ports.timer.after(ms, () => atomic(run));

  const cancelFirstConnection = after(TERMINAL_HOST_FIRST_CONNECTION_MS, checkEmpty);

  const sendNow = (connection: Connection, outgoing: Outgoing): void => {
    if (!connection.open) return;
    connection.port.send(encodeMessage(outgoing.message, outgoing.bytes));
  };

  const answer = (connection: Connection, message: TerminalMessage): void => {
    sendNow(connection, { message });
  };

  const releaseHold = (connection: Connection): void => {
    const hold = connection.hold;
    connection.hold = undefined;
    if (hold?.kind === 'input') hold.release();
  };

  const syncReading = (connection: Connection): void => {
    if (!connection.open) return;
    const hold = connection.hold;
    const pause = hold !== undefined && (hold.kind === 'input' || connection.queue.length > 0);
    if (pause === connection.readingPaused) return;
    connection.readingPaused = pause;
    if (pause) connection.port.pauseReading();
    else connection.port.resumeReading();
  };

  const forget = (attachment: Attachment): void => {
    attachment.ended = true;
    attachment.terminal.attachments.delete(attachment);
    if (attachment.terminal.controller === attachment) attachment.terminal.controller = undefined;
  };

  const leave = (attachment: Attachment): void => {
    const { connection } = attachment;
    if (connection.attachment !== attachment) return;
    connection.attachment = undefined;
    if (connection.hold?.kind !== 'input') return;
    releaseHold(connection);
    released.add(connection);
  };

  const tooSlow = (attachment: Attachment): boolean => attachment.connection.port.unsentBytes() > TERMINAL_VIEWER_BACKLOG_BYTES + attachment.snapshotBytes;

  const sendLive = (attachment: Attachment, outgoing: Outgoing): boolean => {
    if (outgoing.message.op === 'ended') {
      sendNow(attachment.connection, outgoing);
      leave(attachment);
      return false;
    }
    if (attachment.connection.attachment !== attachment) return false;
    if (!attachment.ended && tooSlow(attachment)) {
      forget(attachment);
      sendNow(attachment.connection, { message: { op: 'ended', reason: 'too-slow' } });
      leave(attachment);
      return false;
    }
    sendNow(attachment.connection, outgoing);
    return true;
  };

  const deliver = (attachment: Attachment, outgoing: Outgoing): void => {
    if (attachment.waiting !== undefined) attachment.waiting.push(outgoing);
    else sendLive(attachment, outgoing);
  };

  const endAttachment = (attachment: Attachment, message: TerminalMessage): void => {
    forget(attachment);
    deliver(attachment, { message });
  };

  const writeToRelay = (terminal: Terminal, bytes: Uint8Array): boolean => {
    terminal.relay.write(bytes);
    const over = terminal.relay.inputBacklogBytes() > TERMINAL_INPUT_BACKLOG_BYTES;
    if (over) terminal.gate.hold('input');
    return over;
  };

  const resizeTerminal = (terminal: Terminal, cols: number, rows: number): void => {
    terminal.cols = cols;
    terminal.rows = rows;
    terminal.relay.resize(cols, rows);
    terminal.emulator.resize(cols, rows);
  };

  const answerAll = (connections: readonly Connection[], message: TerminalMessage): void => {
    for (const connection of connections) answer(connection, message);
  };

  const stopWithinBound = (relay: RelayProcess): (() => void) => {
    const cancelKill = after(TERMINAL_CLOSE_BOUND_MS, () => {
      relay.kill();
    });
    void relay.stop();
    return cancelKill;
  };

  const retire = (relay: RelayProcess): void => {
    retiring.add(relay);
    const cancelKill = stopWithinBound(relay);
    void relay.ended.then(() => {
      atomic(() => {
        cancelKill();
        retiring.delete(relay);
        checkEmpty();
      });
    });
  };

  const finish = (terminal: Terminal, end: RelayEnd): void => {
    bySession.delete(terminal.sessionId);
    byId.delete(terminal.terminalId);
    terminal.cancelKill?.();
    for (const disconnect of terminal.disconnect) disconnect();
    answerAll(
      terminal.creators.splice(0).map((creator) => creator.connection),
      { op: 'error', cause: terminal.startFailure ?? endCauseOf(end) },
    );
    const message = endedOf(end);
    for (const attachment of [...terminal.attachments]) endAttachment(attachment, message);
    for (const waiter of [...terminal.drainWaiters]) waiter();
    for (const closer of terminal.closers.splice(0)) answer(closer, { op: 'closed' });
    const { emulator } = terminal;
    void Promise.all([...terminal.snapshots]).then(() => {
      emulator.dispose();
    });
    terminal.finished.resolve();
    const { successor } = terminal;
    terminal.successor = undefined;
    if (successor !== undefined) startTerminal(successor.creators, successor.message);
    checkEmpty();
  };

  const stopRelay = (terminal: Terminal): void => {
    if (terminal.closing) return;
    terminal.closing = true;
    terminal.cancelKill = stopWithinBound(terminal.relay);
  };

  const startTerminal = (creators: readonly Connection[], message: CreateMessage): void => {
    if (stopping !== undefined) {
      answerAll(creators, { op: 'error', cause: STOPPING_CAUSE });
      return;
    }
    const { file, args, cwd, env, cols, rows, sessionId } = message;
    let terminalId: string;
    let relay: RelayProcess;
    try {
      terminalId = ports.newTerminalId();
      relay = ports.startRelay({ file, args, cwd, env, cols, rows });
    } catch (error) {
      answerAll(creators, { op: 'error', cause: causeOf(error) });
      return;
    }
    let emulator: Emulator;
    try {
      emulator = ports.createEmulator({ cols, rows, scrollback: TERMINAL_SCROLLBACK_LINES });
    } catch (error) {
      retire(relay);
      answerAll(creators, { op: 'error', cause: causeOf(error) });
      return;
    }
    const gate = createOutputGate(relay);
    const terminal: Terminal = {
      terminalId,
      sessionId,
      relay,
      emulator,
      gate,
      attachments: new Set(),
      drainWaiters: new Set(),
      snapshots: new Set(),
      creators: creators.map((connection, index) => ({ connection, existing: index > 0 })),
      closers: [],
      finished: Promise.withResolvers<void>(),
      disconnect: [],
      cols,
      rows,
      live: false,
      closing: false,
      startFailure: undefined,
      successor: undefined,
      controller: undefined,
      cancelKill: undefined,
    };
    bySession.set(sessionId, terminal);
    terminal.disconnect.push(
      connectRelayToEmulator({ onOutput: relay.onOutput, pauseOutput: () => gate.hold('emulator'), resumeOutput: () => gate.release('emulator') }, emulator),
      relay.onOutput((bytes) => {
        atomic(() => {
          for (const attachment of [...terminal.attachments]) deliver(attachment, { message: { op: 'output' }, bytes });
        });
      }),
      emulator.onReply((reply) => {
        atomic(() => writeToRelay(terminal, encoder.encode(reply)));
      }),
      relay.onInputDrain(() => {
        atomic(() => {
          if (relay.inputBacklogBytes() > TERMINAL_INPUT_BACKLOG_BYTES) return;
          gate.release('input');
          for (const waiter of [...terminal.drainWaiters]) waiter();
        });
      }),
      emulator.onTitleChange((title) => {
        atomic(() => {
          for (const attachment of [...terminal.attachments]) deliver(attachment, { message: { op: 'title', title } });
        });
      }),
    );
    void relay.started.then((outcome) => atomic(() => {
      if (outcome.kind === 'failed') {
        terminal.startFailure = outcome.cause;
        return;
      }
      const waiting = terminal.creators.splice(0);
      terminal.live = true;
      byId.set(terminal.terminalId, terminal);
      for (const creator of waiting) answer(creator.connection, { op: 'created', terminalId: terminal.terminalId, existing: creator.existing });
    }));
    void relay.ended.then((end) => {
      atomic(() => {
        finish(terminal, end);
      });
    });
  };

  const create = (connection: Connection, message: CreateMessage): void => {
    if (stopping !== undefined) {
      answer(connection, { op: 'error', cause: STOPPING_CAUSE });
      return;
    }
    const existing = bySession.get(message.sessionId);
    if (existing === undefined) {
      startTerminal([connection], message);
      return;
    }
    if (existing.closing) {
      existing.successor ??= { message, creators: [] };
      existing.successor.creators.push(connection);
      return;
    }
    if (existing.live) answer(connection, { op: 'created', terminalId: existing.terminalId, existing: true });
    else existing.creators.push({ connection, existing: true });
  };

  const close = (connection: Connection, terminalId: string): void => {
    const terminal = byId.get(terminalId);
    if (terminal === undefined) {
      answer(connection, { op: 'closed' });
      return;
    }
    terminal.closers.push(connection);
    stopRelay(terminal);
  };

  const becomeController = (attachment: Attachment, cols: number, rows: number): Attachment | undefined => {
    const { terminal } = attachment;
    const previous = terminal.controller;
    terminal.controller = attachment;
    resizeTerminal(terminal, cols, rows);
    return previous;
  };

  const attach = (connection: Connection, message: Extract<TerminalMessage, { op: 'attach' }>): void => {
    if (stopping !== undefined) {
      answer(connection, { op: 'error', cause: STOPPING_CAUSE });
      return;
    }
    if (connection.attachment !== undefined) {
      closeConnection(connection);
      return;
    }
    const terminal = byId.get(message.terminalId);
    if (terminal === undefined) {
      answer(connection, { op: 'error', cause: `the terminal ${message.terminalId} is not held by this host` });
      return;
    }
    const waiting: Outgoing[] = [];
    const attachment: Attachment = { connection, terminal, waiting, snapshotBytes: 0, ended: false };
    connection.attachment = attachment;
    const controller = message.take === 'always' || terminal.controller === undefined;
    if (controller) {
      const previous = becomeController(attachment, message.cols, message.rows);
      for (const other of [...terminal.attachments]) deliver(other, { message: { op: 'size', cols: message.cols, rows: message.rows } });
      if (previous !== undefined) deliver(previous, { message: { op: 'control', controller: false } });
    }
    terminal.attachments.add(attachment);
    const snapshot = terminal.emulator.snapshot();
    terminal.snapshots.add(snapshot);
    void snapshot.then((taken) => atomic(() => {
      terminal.snapshots.delete(snapshot);
      const bytes = encoder.encode(taken.bytes);
      attachment.snapshotBytes = bytes.length;
      sendNow(connection, { message: { op: 'attached', cols: taken.cols, rows: taken.rows, controller, title: taken.title, mouseEncoding: taken.mouseEncoding } });
      for (const chunk of snapshotChunks(bytes)) sendNow(connection, { message: { op: 'snapshot' }, bytes: chunk });
      attachment.waiting = undefined;
      for (const outgoing of waiting) if (!sendLive(attachment, outgoing)) break;
    }));
  };

  const take = (connection: Connection, cols: number, rows: number): void => {
    const attachment = connection.attachment;
    if (attachment === undefined || attachment.ended) return;
    becomeController(attachment, cols, rows);
    for (const each of [...attachment.terminal.attachments]) {
      deliver(each, { message: { op: 'control', controller: each === attachment } });
      deliver(each, { message: { op: 'size', cols, rows } });
    }
  };

  const controlledTerminal = (connection: Connection): Terminal | undefined => {
    const attachment = connection.attachment;
    return attachment !== undefined && attachment.terminal.controller === attachment ? attachment.terminal : undefined;
  };

  const input = (connection: Connection, bytes: Uint8Array): void => {
    const terminal = controlledTerminal(connection);
    if (terminal === undefined || !writeToRelay(terminal, bytes)) return;
    const waiter = (): void => {
      releaseHold(connection);
      released.add(connection);
    };
    terminal.drainWaiters.add(waiter);
    connection.hold = {
      kind: 'input',
      release: () => {
        terminal.drainWaiters.delete(waiter);
      },
    };
  };

  const resize = (connection: Connection, cols: number, rows: number): void => {
    const terminal = controlledTerminal(connection);
    if (terminal === undefined) return;
    resizeTerminal(terminal, cols, rows);
    for (const each of [...terminal.attachments]) deliver(each, { message: { op: 'size', cols, rows } });
  };

  const stopAll = (): Promise<void> => {
    if (stopping !== undefined) return stopping;
    const whole = Promise.withResolvers<void>();
    stopping = whole.promise;
    cancelFirstConnection();
    const terminals = [...bySession.values()];
    atomic(() => {
      for (const terminal of terminals) {
        answerAll(
          terminal.creators.splice(0).map((creator) => creator.connection),
          { op: 'error', cause: STOPPING_CAUSE },
        );
        const { successor } = terminal;
        terminal.successor = undefined;
        if (successor !== undefined) answerAll(successor.creators, { op: 'error', cause: STOPPING_CAUSE });
        for (const attachment of [...terminal.attachments]) endAttachment(attachment, { op: 'ended', reason: 'host-stopped' });
        stopRelay(terminal);
      }
    });
    void Promise.all([...terminals.map((terminal) => terminal.finished.promise), ...[...retiring].map((relay) => relay.ended)]).then(() => {
      whole.resolve();
    });
    return stopping;
  };

  const greet = (connection: Connection, message: TerminalMessage): void => {
    if (message.op !== 'hello' || !('capability' in message) || message.protocol < TERMINAL_PROTOCOL_VERSION) {
      closeConnection(connection);
      return;
    }
    connection.hold = { kind: 'hello' };
    void ports
      .personCapability()
      .then((expected) => atomic(() => {
        if (!connection.open) return;
        if (!ports.sameSecret(message.capability, expected)) {
          closeConnection(connection);
          return;
        }
        connection.greeted = true;
        connection.cancelHelloBound();
        answer(connection, { op: 'hello', protocol: TERMINAL_PROTOCOL_VERSION, version: ports.version });
        releaseHold(connection);
        released.add(connection);
      }))
      .catch(() => {
        atomic(() => {
          closeConnection(connection);
        });
      });
  };

  const handle = (connection: Connection, received: ReceivedMessage): void => {
    const { message } = received;
    if (!connection.greeted) {
      greet(connection, message);
      return;
    }
    switch (message.op) {
      case 'create':
        create(connection, message);
        return;
      case 'list':
        answer(connection, {
          op: 'terminals',
          terminals: [...byId.values()].map((terminal) => ({ terminalId: terminal.terminalId, sessionId: terminal.sessionId, cols: terminal.cols, rows: terminal.rows, title: terminal.emulator.title() })),
        });
        return;
      case 'close':
        close(connection, message.terminalId);
        return;
      case 'stop':
        answer(connection, { op: 'stopping' });
        void stopAll().then(() => {
          atomic(() => {
            closeConnection(connection);
          });
        });
        return;
      case 'attach':
        attach(connection, message);
        return;
      case 'input':
        input(connection, bytesOf(received));
        return;
      case 'resize':
        resize(connection, message.cols, message.rows);
        return;
      case 'take':
        take(connection, message.cols, message.rows);
        return;
      default:
        closeConnection(connection);
    }
  };

  const pump = (connection: Connection): void => {
    while (connection.open && connection.hold === undefined) {
      const next = connection.queue.shift();
      if (next === undefined) break;
      try {
        handle(connection, next);
      } catch (error) {
        if (error instanceof TerminalWireError || !connection.greeted) closeConnection(connection);
        else answer(connection, { op: 'error', cause: causeOf(error) });
      }
    }
    syncReading(connection);
  };

  const teardown = (connection: Connection): boolean => {
    if (!connection.open) return false;
    connection.open = false;
    connections.delete(connection);
    connection.cancelHelloBound();
    connection.queue.splice(0);
    releaseHold(connection);
    const attachment = connection.attachment;
    connection.attachment = undefined;
    if (attachment !== undefined) {
      forget(attachment);
      attachment.waiting?.splice(0);
    }
    checkEmpty();
    return true;
  };

  const closeConnection = (connection: Connection): void => {
    if (teardown(connection)) connection.port.close();
  };

  return {
    connect: (port) => {
      const connection: Connection = {
        port,
        reader: createMessageReader(RELAY_MAX_FRAME_BYTES),
        queue: [],
        open: true,
        greeted: false,
        cancelHelloBound: () => undefined,
        hold: undefined,
        readingPaused: false,
        attachment: undefined,
      };
      connections.add(connection);
      cancelFirstConnection();
      connection.cancelHelloBound = after(LOCAL_REQUEST_HEADERS_TIMEOUT_MS, () => {
        closeConnection(connection);
      });
      return {
        received: (chunk) => {
          atomic(() => {
            if (!connection.open) return;
            let messages: ReceivedMessage[];
            try {
              messages = connection.reader.push(chunk);
            } catch {
              closeConnection(connection);
              return;
            }
            connection.queue.push(...messages);
            released.add(connection);
          });
        },
        closed: () => {
          atomic(() => {
            teardown(connection);
          });
        },
      };
    },
    stop: stopAll,
    onEmpty: (listener) => {
      const own = (): void => listener();
      emptyListeners.add(own);
      return () => {
        emptyListeners.delete(own);
      };
    },
  };
};
