import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_REQUEST_HEADERS_TIMEOUT_MS, SANDBOX_KILL_GRACE_MS, STARTUP_TIMEOUT_MS } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, afterMicrotasks, createFakeClock, createFakeTimers, pollUntil } from '@momonga/testkit';
import {
  EMULATOR_HIGH_WATERMARK_BYTES,
  EMULATOR_LOW_WATERMARK_BYTES,
  RELAY_MAX_FRAME_BYTES,
  TERMINAL_CLOSE_BOUND_MS,
  TERMINAL_HOST_FIRST_CONNECTION_MS,
  TERMINAL_INPUT_BACKLOG_BYTES,
  TERMINAL_SCROLLBACK_LINES,
  TERMINAL_VIEWER_BACKLOG_BYTES,
  createEmulator,
  createMessageReader,
  createTerminalHost,
  encodeMessage,
  encodeFrame,
} from '@momonga/terminal';
import type { Emulator, EmulatorOptions, HostConnection, HostPorts, HostSide, HostTimer, ReceivedMessage, TerminalHost, TerminalMessage, Snapshot } from '@momonga/terminal';
import { createFakeRelayProcess } from './fake-relay.ts';
import type { FakeRelayProcess } from './fake-relay.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const CAPABILITY = 'person-capability-of-the-test-home';
const VERSION = '0.0.0-host-test';
const WAIT_MS = 20_000;
const READER_LIMIT = RELAY_MAX_FRAME_BYTES + 65_536;
const SESSION = 'session-one';
const CREATE = { op: 'create', sessionId: SESSION, file: '/bin/sh', args: ['-l'], cwd: '/work', env: { TERM: 'xterm-256color' }, cols: 80, rows: 24 } as const satisfies TerminalMessage;

type Peer = {
  id: number;
  side: HostSide;
  received: ReceivedMessage[];
  ops(): string[];
  closed(): boolean;
  closes(): number;
  readingPauses(): number;
  readingResumes(): number;
  setUnsent(bytes: number): void;
  send(message: TerminalMessage, bytes?: Uint8Array): void;
  sendRaw(chunk: Uint8Array): void;
  close(): void;
};

type HeldEmulator = Emulator & { parseOne(): Promise<void>; held(): number; pendingSnapshots(): number; releaseSnapshots(): void };

type EmulatorRecord = { disposes: number; replyListeners: number; titleListeners: number };

type Harness = {
  host: TerminalHost;
  events: string[];
  atExit(run: () => void): void;
  relays: FakeRelayProcess[];
  emulators: Emulator[];
  heldEmulators: HeldEmulator[];
  emulatorRecords: EmulatorRecord[];
  throwOnNextStartRelay(error: Error): void;
  throwOnNextCreateEmulator(error: Error): void;
  throwOnNextTerminalId(error: Error): void;
  pendingTimers(): number;
  calls: string[];
  unendedAtStart: number[];
  sent: Array<[number, TerminalMessage['op']]>;
  emulatorOptions: EmulatorOptions[];
  capabilityReads(): number;
  secretComparisons: Array<[string, string]>;
  advance(ms: number): Promise<void>;
  connect(): Peer;
};

const made: Emulator[] = [];
const harnesses: Harness[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    for (const held of harness.heldEmulators) held.releaseSnapshots();
    for (const relay of harness.relays) relay.end({ kind: 'exit', code: 0, signal: null });
    await until('every emulator the host was given to be disposed', () => harness.emulatorRecords.every((record) => record.disposes > 0));
    expect(harness.emulatorRecords).toEqual(harness.emulatorRecords.map(() => ({ disposes: 1, replyListeners: 0, titleListeners: 0 })));
    expect(harness.relays.map((relay) => [relay.outputListeners(), relay.drainListeners()])).toEqual(harness.relays.map(() => [0, 0]));
  }
  for (const viewer of made.splice(0)) viewer.dispose();
});

const recorded = (inner: Emulator, record: EmulatorRecord): Emulator => ({
  ...inner,
  onReply: (listener) => {
    record.replyListeners += 1;
    const remove = inner.onReply(listener);
    return () => {
      record.replyListeners -= 1;
      remove();
    };
  },
  onTitleChange: (listener) => {
    record.titleListeners += 1;
    const remove = inner.onTitleChange(listener);
    return () => {
      record.titleListeners -= 1;
      remove();
    };
  },
  dispose: () => {
    record.disposes += 1;
    inner.dispose();
  },
});

const notDrawn = (): never => {
  throw new Error('the host never reads what a viewer draws');
};

const heldEmulator = (options: EmulatorOptions, holdSnapshots: boolean): HeldEmulator => {
  const waiting: Array<() => void> = [];
  const snapshots: Array<() => void> = [];
  return {
    write: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      waiting.push(resolve);
      return promise;
    },
    settled: () => Promise.resolve(),
    snapshot: () => {
      const taken: Snapshot = { cols: options.cols, rows: options.rows, bytes: 'held-screen', title: '', mouseEncoding: 'x10', cursorVisible: true };
      if (!holdSnapshots) return Promise.resolve(taken);
      const { promise, resolve } = Promise.withResolvers<Snapshot>();
      snapshots.push(() => resolve(taken));
      return promise;
    },
    restore: () => Promise.resolve(),
    resize: () => undefined,
    title: () => '',
    mouseEncoding: () => 'x10',
    setMouseEncoding: () => notDrawn(),
    modes: () => notDrawn(),
    activeBuffer: () => notDrawn(),
    hasScrollback: () => notDrawn(),
    size: () => notDrawn(),
    lineCount: () => notDrawn(),
    screenTop: () => notDrawn(),
    line: () => notDrawn(),
    cursor: () => notDrawn(),
    setCursorVisible: () => notDrawn(),
    onTrim: () => notDrawn(),
    onChange: () => notDrawn(),
    onReply: () => () => undefined,
    onTitleChange: () => () => undefined,
    dispose: () => undefined,
    parseOne: async () => {
      const next = waiting.shift();
      if (next === undefined) throw new Error('no write is waiting to be parsed');
      next();
      await afterMicrotasks();
    },
    held: () => waiting.length,
    pendingSnapshots: () => snapshots.length,
    releaseSnapshots: () => {
      for (const release of snapshots.splice(0)) release();
    },
  };
};

const createHarness = (options: { held?: boolean; holdSnapshots?: boolean; sameSecret?: (a: string, b: string) => boolean; personCapability?: () => Promise<string> } = {}): Harness => {
  const clock = createFakeClock(0);
  const timers = createFakeTimers(clock);
  const timer: HostTimer = {
    after: (ms, run) => {
      const handle = timers.setTimeout(run, ms);
      return () => timers.clearTimeout(handle);
    },
  };
  const relays: FakeRelayProcess[] = [];
  const emulators: Emulator[] = [];
  const heldEmulators: HeldEmulator[] = [];
  const emulatorOptions: EmulatorOptions[] = [];
  const secretComparisons: Array<[string, string]> = [];
  const emulatorRecords: EmulatorRecord[] = [];
  const calls: string[] = [];
  const unendedAtStart: number[] = [];
  const endedRelays = new Set<FakeRelayProcess>();
  let startRelayError: Error | undefined;
  let createEmulatorError: Error | undefined;
  let terminalIdError: Error | undefined;
  const sent: Array<[number, TerminalMessage['op']]> = [];
  let peers = 0;
  let reads = 0;
  let ids = 0;
  const events: string[] = [];
  let atExit: () => void = () => undefined;
  const ports: HostPorts = {
    version: VERSION,
    personCapability: () => {
      reads += 1;
      return options.personCapability === undefined ? Promise.resolve(CAPABILITY) : options.personCapability();
    },
    sameSecret: (a, b) => {
      secretComparisons.push([a, b]);
      return (options.sameSecret ?? ((x: string, y: string) => x === y))(a, b);
    },
    startRelay: (relayOptions) => {
      calls.push('startRelay');
      const failure = startRelayError;
      startRelayError = undefined;
      if (failure !== undefined) throw failure;
      unendedAtStart.push(relays.filter((each) => !endedRelays.has(each)).length);
      const fake = createFakeRelayProcess(relayOptions);
      relays.push(fake);
      void fake.relay.ended.then(() => {
        endedRelays.add(fake);
      });
      return fake.relay;
    },
    createEmulator: (emulatorOptionsGiven) => {
      calls.push('createEmulator');
      const failure = createEmulatorError;
      createEmulatorError = undefined;
      if (failure !== undefined) throw failure;
      emulatorOptions.push(emulatorOptionsGiven);
      const record: EmulatorRecord = { disposes: 0, replyListeners: 0, titleListeners: 0 };
      emulatorRecords.push(record);
      if (options.held === true) {
        const held = heldEmulator(emulatorOptionsGiven, options.holdSnapshots === true);
        heldEmulators.push(held);
        emulators.push(held);
        return recorded(held, record);
      }
      const real = createEmulator(emulatorOptionsGiven);
      emulators.push(real);
      return recorded(real, record);
    },
    newTerminalId: () => {
      const failure = terminalIdError;
      terminalIdError = undefined;
      if (failure !== undefined) throw failure;
      ids += 1;
      return `terminal-${ids}`;
    },
    timer,
    stopping: () => {
      events.push('stopping');
    },
    exited: (reason) => {
      atExit();
      events.push(reason);
    },
  };
  const host = createTerminalHost(ports);
  const connect = (): Peer => {
    peers += 1;
    const id = peers;
    const reader = createMessageReader(READER_LIMIT);
    const received: ReceivedMessage[] = [];
    let closes = 0;
    let pauses = 0;
    let resumes = 0;
    let unsent = 0;
    const connection: HostConnection = {
      send: (bytes) => {
        const messages = reader.push(bytes);
        for (const item of messages) sent.push([id, item.message.op]);
        received.push(...messages);
      },
      unsentBytes: () => unsent,
      pauseReading: () => {
        pauses += 1;
      },
      resumeReading: () => {
        resumes += 1;
      },
      close: () => {
        closes += 1;
      },
    };
    const side = host.connect(connection);
    return {
      id,
      side,
      received,
      ops: () => received.map((item) => item.message.op),
      closed: () => closes > 0,
      closes: () => closes,
      readingPauses: () => pauses,
      readingResumes: () => resumes,
      setUnsent: (bytes) => {
        unsent = bytes;
      },
      send: (message, bytes) => {
        side.received(encodeMessage(message, bytes));
      },
      sendRaw: (chunk) => {
        side.received(chunk);
      },
      close: () => {
        side.closed();
      },
    };
  };
  const harness: Harness = {
    host,
    events,
    atExit: (run) => {
      atExit = run;
    },
    relays,
    emulators,
    heldEmulators,
    emulatorRecords,
    throwOnNextStartRelay: (error) => {
      startRelayError = error;
    },
    throwOnNextCreateEmulator: (error) => {
      createEmulatorError = error;
    },
    throwOnNextTerminalId: (error) => {
      terminalIdError = error;
    },
    pendingTimers: () => timers.pending().length,
    calls,
    unendedAtStart,
    sent,
    emulatorOptions,
    capabilityReads: () => reads,
    secretComparisons,
    advance: (ms) => timers.advanceAsync(ms),
    connect,
  };
  harnesses.push(harness);
  return harness;
};

const until = (description: string, condition: () => boolean | Promise<boolean>): Promise<void> => pollUntil(condition, { description, boundMs: WAIT_MS });

const quiet = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await afterMicrotasks();
};

const messagesOf = (peer: Peer, op: TerminalMessage['op']): TerminalMessage[] => peer.received.filter((item) => item.message.op === op).map((item) => item.message);

const waitFor = async (peer: Peer, op: TerminalMessage['op'], count = 1): Promise<TerminalMessage[]> => {
  await until(`${count} ${op} message(s)`, () => messagesOf(peer, op).length >= count);
  return messagesOf(peer, op);
};

const lastOf = async (peer: Peer, op: TerminalMessage['op']): Promise<TerminalMessage> => {
  const found = await waitFor(peer, op);
  const last = found.at(-1);
  if (last === undefined) throw new Error(`no ${op} message`);
  return last;
};

const greeted = async (harness: Harness): Promise<Peer> => {
  const peer = harness.connect();
  peer.send({ op: 'hello', protocol: 1, capability: CAPABILITY });
  await waitFor(peer, 'hello');
  return peer;
};

const created = async (harness: Harness, peer: Peer, message: TerminalMessage = CREATE): Promise<FakeRelayProcess> => {
  const before = messagesOf(peer, 'created').length;
  peer.send(message);
  await until('the relay to be started', () => harness.relays.length > 0 && harness.relays.at(-1) !== undefined);
  const relay = harness.relays.at(-1);
  if (relay === undefined) throw new Error('no relay');
  relay.start({ kind: 'started' });
  await waitFor(peer, 'created', before + 1);
  return relay;
};

const bytesOf = (peer: Peer, op: 'snapshot' | 'output'): Uint8Array[] => peer.received.filter((item) => item.message.op === op).map((item) => item.bytes ?? new Uint8Array(0));

const screenBytes = (peer: Peer): Uint8Array => Buffer.concat(peer.received.filter((item) => item.message.op === 'snapshot' || item.message.op === 'output').map((item) => item.bytes ?? new Uint8Array(0)));

const viewerScreen = async (peer: Peer, cols: number, rows: number): Promise<string> => {
  const viewer = createEmulator({ cols, rows, scrollback: TERMINAL_SCROLLBACK_LINES });
  made.push(viewer);
  await viewer.write(screenBytes(peer));
  return (await viewer.snapshot()).bytes;
};

const attachedTo = async (peer: Peer, terminalId: string, cols: number, rows: number, take: 'always' | 'if-free'): Promise<TerminalMessage> => {
  peer.send({ op: 'attach', terminalId, cols, rows, take });
  return lastOf(peer, 'attached');
};

const latin = (text: string): Uint8Array => new TextEncoder().encode(text);

const lifecycle = (harness: Harness, atExit: () => void = () => undefined): string[] => {
  harness.atExit(atExit);
  return harness.events;
};

describe('the terminal host bounds', () => {
  it('takes its bounds from the relay, the sandbox grace and the start bound', () => {
    expect(TERMINAL_VIEWER_BACKLOG_BYTES).toBe(8 * 1024 * 1024);
    expect(TERMINAL_INPUT_BACKLOG_BYTES).toBe(RELAY_MAX_FRAME_BYTES);
    expect(TERMINAL_CLOSE_BOUND_MS).toBe(2 * SANDBOX_KILL_GRACE_MS);
    expect(TERMINAL_HOST_FIRST_CONNECTION_MS).toBe(STARTUP_TIMEOUT_MS);
  });
});

describe('hello', () => {
  it('answers a hello with the right capability with protocol 1 and the version', async () => {
    const harness = createHarness();
    const peer = harness.connect();
    peer.send({ op: 'hello', protocol: 1, capability: CAPABILITY });
    expect(await waitFor(peer, 'hello')).toEqual([{ op: 'hello', protocol: 1, version: VERSION }]);
    expect(peer.closed()).toBe(false);
    expect(harness.secretComparisons).toContainEqual([CAPABILITY, CAPABILITY]);
  });

  it('answers protocol 1 to a client that speaks a later protocol', async () => {
    const harness = createHarness();
    const peer = harness.connect();
    peer.send({ op: 'hello', protocol: 7, capability: CAPABILITY });
    expect(await waitFor(peer, 'hello')).toEqual([{ op: 'hello', protocol: 1, version: VERSION }]);
  });

  it('decides the capability through sameSecret, not by its own comparison', async () => {
    const harness = createHarness({ sameSecret: () => true });
    const peer = harness.connect();
    peer.send({ op: 'hello', protocol: 1, capability: 'another-capability' });
    expect(await waitFor(peer, 'hello')).toEqual([{ op: 'hello', protocol: 1, version: VERSION }]);
  });

  it('closes the connection with no answer on a wrong capability', async () => {
    const harness = createHarness();
    const peer = harness.connect();
    peer.send({ op: 'hello', protocol: 1, capability: 'wrong-capability' });
    await until('the connection to close', () => peer.closed());
    await quiet();
    expect(peer.received).toEqual([]);
  });

  it('closes the connection with no answer when the first message is not a hello', async () => {
    const harness = createHarness();
    const peer = harness.connect();
    peer.send({ op: 'list' });
    await until('the connection to close', () => peer.closed());
    await quiet();
    expect(peer.received).toEqual([]);
    expect(harness.relays).toHaveLength(0);
  });

  it('closes the connection with no answer on a protocol below 1', async () => {
    const harness = createHarness();
    const peer = harness.connect();
    peer.send({ op: 'hello', protocol: 0, capability: CAPABILITY });
    await until('the connection to close', () => peer.closed());
    await quiet();
    expect(peer.received).toEqual([]);
  });

  it('closes the connection with no answer on a frame the reader refuses before the hello', async () => {
    const harness = createHarness();
    const peer = harness.connect();
    peer.sendRaw(encodeFrame(9, latin('x')));
    await until('the connection to close', () => peer.closed());
    await quiet();
    expect(peer.received).toEqual([]);
  });

  it('closes the connection on a frame the reader refuses after the hello', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    peer.sendRaw(encodeFrame(1, latin('not json')));
    await until('the connection to close', () => peer.closed());
    await quiet();
    expect(peer.ops()).toEqual(['hello']);
  });

  it('closes the connection on a frame longer than the reader limit', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    const header = new Uint8Array(5);
    header[0] = 2;
    new DataView(header.buffer).setUint32(1, READER_LIMIT + 1, false);
    peer.sendRaw(header);
    await until('the connection to close', () => peer.closed());
  });

  it('reads the person capability again at each hello', async () => {
    const harness = createHarness();
    await greeted(harness);
    expect(harness.capabilityReads()).toBe(1);
    await greeted(harness);
    expect(harness.capabilityReads()).toBe(2);
  });
});

describe('create', () => {
  it('answers created only after the relay has started', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    peer.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    await quiet();
    expect(messagesOf(peer, 'created')).toEqual([]);
    harness.relays[0]?.start({ kind: 'started' });
    expect(await waitFor(peer, 'created')).toEqual([{ op: 'created', terminalId: 'terminal-1', existing: false }]);
  });

  it('answers error with the cause and keeps no terminal when the relay fails to start', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    peer.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    harness.relays[0]?.start({ kind: 'failed', cause: 'spawn EACCES' });
    harness.relays[0]?.end({ kind: 'failed', cause: 'the relay ended with status 1 before the program\'s exit' });
    expect(await waitFor(peer, 'error')).toEqual([{ op: 'error', cause: 'spawn EACCES' }]);
    expect(messagesOf(peer, 'created')).toEqual([]);
    peer.send({ op: 'list' });
    expect(await waitFor(peer, 'terminals')).toEqual([{ op: 'terminals', terminals: [] }]);
    peer.send(CREATE);
    await until('a second relay to be started', () => harness.relays.length === 2);
  });

  it('gives the relay the file, args, cwd, env and size of the create, and the emulator the size and the scrollback', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    await created(harness, peer);
    expect(harness.relays[0]?.options).toEqual({ file: '/bin/sh', args: ['-l'], cwd: '/work', env: { TERM: 'xterm-256color' }, cols: 80, rows: 24 });
    expect(harness.emulatorOptions).toEqual([{ cols: 80, rows: 24, scrollback: TERMINAL_SCROLLBACK_LINES }]);
  });

  it('answers a second create for the same session with the same terminal and starts no second relay', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    await created(harness, peer);
    peer.send({ ...CREATE, file: '/bin/zsh' });
    const answers = await waitFor(peer, 'created', 2);
    expect(answers).toEqual([
      { op: 'created', terminalId: 'terminal-1', existing: false },
      { op: 'created', terminalId: 'terminal-1', existing: true },
    ]);
    expect(harness.relays).toHaveLength(1);
  });

  it('answers concurrent creates for one session with one terminal and one relay', async () => {
    const harness = createHarness();
    const first = await greeted(harness);
    const second = await greeted(harness);
    first.send(CREATE);
    second.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    await quiet();
    expect(harness.relays).toHaveLength(1);
    harness.relays[0]?.start({ kind: 'started' });
    expect(await waitFor(first, 'created')).toEqual([{ op: 'created', terminalId: 'terminal-1', existing: false }]);
    expect(await waitFor(second, 'created')).toEqual([{ op: 'created', terminalId: 'terminal-1', existing: true }]);
    expect(harness.relays).toHaveLength(1);
  });
});

describe('list', () => {
  it('lists every live terminal with its id, session, size and title', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    await created(harness, peer);
    await created(harness, peer, { ...CREATE, sessionId: 'session-two', cols: 100, rows: 30 });
    peer.send({ op: 'list' });
    const [answer] = await waitFor(peer, 'terminals');
    if (answer?.op !== 'terminals') throw new Error('no terminals answer');
    expect([...answer.terminals].sort((a, b) => a.terminalId.localeCompare(b.terminalId))).toEqual([
      { terminalId: 'terminal-1', sessionId: SESSION, cols: 80, rows: 24, title: '' },
      { terminalId: 'terminal-2', sessionId: 'session-two', cols: 100, rows: 30, title: '' },
    ]);
  });
});

describe('attach, the snapshot barrier and output', () => {
  it.each([
    ['?25l', '\x1b[?25l', false],
    ['?25l then ?25h', '\x1b[?25l\x1b[?25h', true],
    ['?25l then DECSTR', '\x1b[?25l\x1b[!p', true],
    ['?25l then RIS', '\x1b[?25l\x1bc', false],
  ] as const)('tells a viewer that attaches after %s whether the cursor is shown, taken behind the snapshot barrier', async (_name, sequence, cursorVisible) => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    relay.emit(sequence);
    const viewer = await greeted(harness);
    expect(await attachedTo(viewer, 'terminal-1', 80, 24, 'always')).toMatchObject({ op: 'attached', cursorVisible });
  });

  it('answers an attach to an unknown terminal with an error', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    peer.send({ op: 'attach', terminalId: 'terminal-none', cols: 80, rows: 24, take: 'always' });
    const [answer] = await waitFor(peer, 'error');
    expect(answer).toEqual({ op: 'error', cause: expect.any(String) });
    expect(messagesOf(peer, 'attached')).toEqual([]);
  });

  it('sends attached, then the snapshot that reproduces the host screen, then output', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    relay.emit('\x1b[1;31mred\x1b[0m line\r\n\x1b[?1006h');
    await harness.emulators[0]?.settled();
    const viewer = await greeted(harness);
    expect(await attachedTo(viewer, 'terminal-1', 80, 24, 'always')).toEqual({ op: 'attached', cols: 80, rows: 24, controller: true, title: '', mouseEncoding: 'sgr', cursorVisible: true });
    await waitFor(viewer, 'snapshot');
    relay.emit('after');
    await waitFor(viewer, 'output');
    const ops = viewer.ops().filter((op) => op !== 'size' && op !== 'control');
    const firstOutput = ops.indexOf('output');
    expect(ops.slice(0, 2)).toEqual(['hello', 'attached']);
    expect(ops.slice(2, firstOutput).every((op) => op === 'snapshot')).toBe(true);
    expect(firstOutput).toBeGreaterThan(2);
    await harness.emulators[0]?.settled();
    const hostScreen = (await harness.emulators[0]?.snapshot())?.bytes ?? '';
    expect(hostScreen).toContain('after');
    expect(await viewerScreen(viewer, 80, 24)).toBe(hostScreen);
  });

  it('delivers relay output that arrives during the snapshot exactly once, after the snapshot', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    relay.emit('A');
    const viewer = await greeted(harness);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    relay.emit('B');
    await until('the viewer to see A and B', async () => (await viewerScreen(viewer, 80, 24)).includes('AB'));
    await quiet();
    const screen = await viewerScreen(viewer, 80, 24);
    expect(screen).toBe('AB');
    const lastSnapshot = viewer.ops().lastIndexOf('snapshot');
    const outputs = viewer.ops().map((op, index) => [op, index] as const).filter(([op]) => op === 'output');
    expect(outputs.every(([, index]) => index > lastSnapshot)).toBe(true);
  });

  it('splits a snapshot larger than one frame into several snapshot messages of at most one frame each', async () => {
    const cols = 300;
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime, { ...CREATE, cols, rows: 40 });
    const line = Array.from({ length: cols }, (_, index) => `\x1b[38;5;${index % 2 === 0 ? 196 : 21}m\x1b[48;5;${index % 2 === 0 ? 22 : 226}m#`).join('');
    for (let row = 0; row < 1000; row += 1) relay.emit(`${line}\x1b[0m\r\n`);
    await harness.emulators[0]?.settled();
    const hostScreen = (await harness.emulators[0]?.snapshot())?.bytes ?? '';
    expect(hostScreen.length).toBeGreaterThan(RELAY_MAX_FRAME_BYTES);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', cols, 40, 'if-free');
    await until('the whole snapshot', () => bytesOf(viewer, 'snapshot').reduce((sum, chunk) => sum + chunk.length, 0) >= Buffer.byteLength(hostScreen));
    const chunks = bytesOf(viewer, 'snapshot');
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= RELAY_MAX_FRAME_BYTES)).toBe(true);
    expect(Buffer.concat(chunks).toString('utf8')).toBe(hostScreen);
  });

  it('closes a connection that attaches a second time', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await until('the connection to close', () => viewer.closed());
    expect(messagesOf(viewer, 'attached')).toHaveLength(1);
  });
});

describe('the controller', () => {
  const twoViewers = async (): Promise<{ harness: ReturnType<typeof createHarness>; relay: FakeRelayProcess; first: Peer; second: Peer }> => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const first = await greeted(harness);
    expect(await attachedTo(first, 'terminal-1', 80, 24, 'always')).toMatchObject({ controller: true });
    const second = await greeted(harness);
    return { harness, relay, first, second };
  };

  it('makes an always attach the controller at its size and tells the previous controller', async () => {
    const { harness, relay, first, second } = await twoViewers();
    expect(await attachedTo(second, 'terminal-1', 120, 40, 'always')).toMatchObject({ cols: 120, rows: 40, controller: true });
    expect(await lastOf(first, 'control')).toEqual({ op: 'control', controller: false });
    expect(await lastOf(first, 'size')).toEqual({ op: 'size', cols: 120, rows: 40 });
    expect(relay.resizes.at(-1)).toEqual({ cols: 120, rows: 40 });
    await until('the host emulator to take the size', async () => (await harness.emulators[0]?.snapshot())?.cols === 120);
    expect((await harness.emulators[0]?.snapshot())?.rows).toBe(40);
  });

  it('makes an if-free attach the controller when there is none', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    expect(await attachedTo(viewer, 'terminal-1', 100, 30, 'if-free')).toMatchObject({ cols: 100, rows: 30, controller: true });
    expect(relay.resizes.at(-1)).toEqual({ cols: 100, rows: 30 });
  });

  it('does not make an if-free attach the controller while there is one, and keeps the size', async () => {
    const { relay, first, second } = await twoViewers();
    const resizesBefore = relay.resizes.length;
    expect(await attachedTo(second, 'terminal-1', 120, 40, 'if-free')).toMatchObject({ cols: 80, rows: 24, controller: false });
    await quiet();
    expect(relay.resizes).toHaveLength(resizesBefore);
    expect(messagesOf(first, 'control')).toEqual([]);
    expect(messagesOf(first, 'size')).toEqual([]);
  });

  it('gives control and the size to every attachment on take', async () => {
    const { relay, first, second } = await twoViewers();
    await attachedTo(second, 'terminal-1', 80, 24, 'if-free');
    second.send({ op: 'take', cols: 90, rows: 33 });
    expect(await lastOf(second, 'control')).toEqual({ op: 'control', controller: true });
    expect(await lastOf(first, 'control')).toEqual({ op: 'control', controller: false });
    expect(await lastOf(second, 'size')).toEqual({ op: 'size', cols: 90, rows: 33 });
    expect(await lastOf(first, 'size')).toEqual({ op: 'size', cols: 90, rows: 33 });
    expect(relay.resizes.at(-1)).toEqual({ cols: 90, rows: 33 });
  });

  it('writes input from the controller to the relay and ignores input from another attachment', async () => {
    const { relay, first, second } = await twoViewers();
    await attachedTo(second, 'terminal-1', 80, 24, 'if-free');
    second.send({ op: 'input' }, latin('ignored'));
    first.send({ op: 'input' }, latin('ls\r'));
    await until('the input to reach the relay', () => relay.written().includes('ls\r'));
    await quiet();
    expect(relay.written()).toBe('ls\r');
  });

  it('applies resize from the controller to the relay and every attachment and ignores it from another', async () => {
    const { relay, first, second } = await twoViewers();
    await attachedTo(second, 'terminal-1', 80, 24, 'if-free');
    const resizesBefore = relay.resizes.length;
    second.send({ op: 'resize', cols: 50, rows: 10 });
    await quiet();
    expect(relay.resizes).toHaveLength(resizesBefore);
    expect(messagesOf(first, 'size')).toEqual([]);
    first.send({ op: 'resize', cols: 132, rows: 43 });
    expect(await lastOf(first, 'size')).toEqual({ op: 'size', cols: 132, rows: 43 });
    expect(await lastOf(second, 'size')).toEqual({ op: 'size', cols: 132, rows: 43 });
    expect(relay.resizes.slice(resizesBefore)).toEqual([{ cols: 132, rows: 43 }]);
  });

  it('has no controller after the controller connection closes, so the next if-free attach takes it', async () => {
    const { first, second, harness } = await twoViewers();
    await attachedTo(second, 'terminal-1', 80, 24, 'if-free');
    first.close();
    await quiet();
    const third = await greeted(harness);
    expect(await attachedTo(third, 'terminal-1', 70, 20, 'if-free')).toMatchObject({ cols: 70, rows: 20, controller: true });
  });
});

describe('title', () => {
  it('sends a title the child sets to every attachment and shows it in the list', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const first = await greeted(harness);
    await attachedTo(first, 'terminal-1', 80, 24, 'always');
    const second = await greeted(harness);
    await attachedTo(second, 'terminal-1', 80, 24, 'if-free');
    relay.emit('\x1b]0;build watch\x07');
    expect(await lastOf(first, 'title')).toEqual({ op: 'title', title: 'build watch' });
    expect(await lastOf(second, 'title')).toEqual({ op: 'title', title: 'build watch' });
    relay.emit('\x1b]2;tests\x07');
    await until('the second title', () => messagesOf(first, 'title').length === 2);
    runtime.send({ op: 'list' });
    const [answer] = await waitFor(runtime, 'terminals');
    expect(answer).toEqual({ op: 'terminals', terminals: [{ terminalId: 'terminal-1', sessionId: SESSION, cols: 80, rows: 24, title: 'tests' }] });
  });
});

describe('emulator replies', () => {
  it('writes the reply to a device attributes query to the relay exactly once', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const first = await greeted(harness);
    await attachedTo(first, 'terminal-1', 80, 24, 'always');
    const second = await greeted(harness);
    await attachedTo(second, 'terminal-1', 80, 24, 'if-free');
    relay.emit('\x1b[c');
    await until('the reply to reach the relay', () => relay.written().length > 0);
    await harness.emulators[0]?.settled();
    await quiet();
    expect(relay.written()).toBe('\x1b[?1;2c');
  });
});

describe('ended', () => {
  it('sends the exit with its code and signal to every attachment and drops the terminal from the list', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const first = await greeted(harness);
    await attachedTo(first, 'terminal-1', 80, 24, 'always');
    const second = await greeted(harness);
    await attachedTo(second, 'terminal-1', 80, 24, 'if-free');
    relay.end({ kind: 'exit', code: 3, signal: null });
    expect(await lastOf(first, 'ended')).toEqual({ op: 'ended', reason: 'exit', code: 3, signal: null });
    expect(await lastOf(second, 'ended')).toEqual({ op: 'ended', reason: 'exit', code: 3, signal: null });
    runtime.send({ op: 'list' });
    expect(await waitFor(runtime, 'terminals')).toEqual([{ op: 'terminals', terminals: [] }]);
  });

  it('sends a relay failure with its cause to every attachment and drops the terminal from the list', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    relay.end({ kind: 'failed', cause: 'the relay broke its frame protocol' });
    expect(await lastOf(viewer, 'ended')).toEqual({ op: 'ended', reason: 'failed', cause: 'the relay broke its frame protocol' });
    runtime.send({ op: 'list' });
    expect(await waitFor(runtime, 'terminals')).toEqual([{ op: 'terminals', terminals: [] }]);
  });
});

describe('close', () => {
  it('stops the relay and answers closed once it ended, giving the attachments the real end', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    await quiet();
    expect(messagesOf(runtime, 'closed')).toEqual([]);
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    expect(await waitFor(runtime, 'closed')).toEqual([{ op: 'closed' }]);
    expect(await lastOf(viewer, 'ended')).toEqual({ op: 'ended', reason: 'exit', code: null, signal: 'SIGHUP' });
    await harness.advance(TERMINAL_CLOSE_BOUND_MS + 1);
    expect(relay.kills()).toBe(0);
  });

  it('kills a relay that has not ended after the close bound and answers closed once it ended', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    await harness.advance(TERMINAL_CLOSE_BOUND_MS - 1);
    expect(relay.kills()).toBe(0);
    await harness.advance(1);
    expect(relay.kills()).toBe(1);
    await quiet();
    expect(messagesOf(runtime, 'closed')).toEqual([]);
    relay.end({ kind: 'failed', cause: 'the relay was killed' });
    expect(await waitFor(runtime, 'closed')).toEqual([{ op: 'closed' }]);
  });

  it('answers closed for a terminal it does not hold', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    runtime.send({ op: 'close', terminalId: 'terminal-none' });
    expect(await waitFor(runtime, 'closed')).toEqual([{ op: 'closed' }]);
  });
});

describe('a too slow viewer', () => {
  it('ends an attachment whose unsent bytes pass the backlog plus its snapshot, and sends it no more output', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    relay.emit('hello');
    const viewer = await greeted(harness);
    const other = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    await attachedTo(other, 'terminal-1', 80, 24, 'if-free');
    await waitFor(viewer, 'snapshot');
    await waitFor(other, 'snapshot');
    const snapshotLength = bytesOf(viewer, 'snapshot').reduce((sum, chunk) => sum + chunk.length, 0);
    viewer.setUnsent(TERMINAL_VIEWER_BACKLOG_BYTES + snapshotLength + 4096);
    relay.emit('one');
    expect(await lastOf(viewer, 'ended')).toEqual({ op: 'ended', reason: 'too-slow' });
    const outputsAtEnd = messagesOf(viewer, 'output').length;
    relay.emit('two');
    await until('the other viewer to get the output', () => Buffer.concat(bytesOf(other, 'output')).toString('latin1').includes('two'));
    await quiet();
    expect(messagesOf(viewer, 'output')).toHaveLength(outputsAtEnd);
    expect(messagesOf(other, 'ended')).toEqual([]);
  });

  it('allows a large snapshot on top of the backlog', async () => {
    const cols = 300;
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime, { ...CREATE, cols, rows: 40 });
    const line = Array.from({ length: cols }, (_, index) => `\x1b[38;5;${index % 2 === 0 ? 196 : 21}m#`).join('');
    for (let row = 0; row < 1000; row += 1) relay.emit(`${line}\x1b[0m\r\n`);
    await harness.emulators[0]?.settled();
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', cols, 40, 'always');
    const expected = Buffer.byteLength((await harness.emulators[0]?.snapshot())?.bytes ?? '');
    await until('the whole snapshot', () => bytesOf(viewer, 'snapshot').reduce((sum, chunk) => sum + chunk.length, 0) >= expected);
    const snapshotLength = bytesOf(viewer, 'snapshot').reduce((sum, chunk) => sum + chunk.length, 0);
    expect(snapshotLength).toBeGreaterThan(RELAY_MAX_FRAME_BYTES);
    viewer.setUnsent(TERMINAL_VIEWER_BACKLOG_BYTES + snapshotLength - 65_536);
    relay.emit('still here');
    await until('the output to arrive', () => Buffer.concat(bytesOf(viewer, 'output')).toString('latin1').includes('still here'));
    await quiet();
    expect(messagesOf(viewer, 'ended')).toEqual([]);
  });
});

describe('a too slow viewer met by more than one message at once', () => {
  it('ends a too slow attachment once when a take sends it control and size', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    await created(harness, runtime);
    const slow = await greeted(harness);
    await attachedTo(slow, 'terminal-1', 80, 24, 'always');
    await waitFor(slow, 'snapshot');
    const taker = await greeted(harness);
    await attachedTo(taker, 'terminal-1', 80, 24, 'if-free');
    await waitFor(taker, 'snapshot');
    slow.setUnsent(TERMINAL_VIEWER_BACKLOG_BYTES + 1_048_576);
    taker.send({ op: 'take', cols: 90, rows: 30 });
    await waitFor(slow, 'ended');
    await quiet();
    expect(messagesOf(slow, 'ended')).toEqual([{ op: 'ended', reason: 'too-slow' }]);
  });

  it('ends a too slow controller once when an always attach sends it size and control', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    await created(harness, runtime);
    const slow = await greeted(harness);
    await attachedTo(slow, 'terminal-1', 80, 24, 'always');
    await waitFor(slow, 'snapshot');
    slow.setUnsent(TERMINAL_VIEWER_BACKLOG_BYTES + 1_048_576);
    const next = await greeted(harness);
    await attachedTo(next, 'terminal-1', 100, 30, 'always');
    await waitFor(slow, 'ended');
    await quiet();
    expect(messagesOf(slow, 'ended')).toEqual([{ op: 'ended', reason: 'too-slow' }]);
  });
});

describe('output flow', () => {
  const heldTerminal = async (): Promise<{ harness: ReturnType<typeof createHarness>; relay: FakeRelayProcess; emulator: HeldEmulator; controller: Peer }> => {
    const harness = createHarness({ held: true });
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const emulator = harness.heldEmulators[0];
    if (emulator === undefined) throw new Error('no emulator');
    const controller = await greeted(harness);
    controller.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await waitFor(controller, 'attached');
    return { harness, relay, emulator, controller };
  };

  const parseAll = async (emulator: HeldEmulator): Promise<void> => {
    while (emulator.held() > 0) await emulator.parseOne();
  };

  it('pauses the relay output past the high watermark of unparsed bytes and resumes it at the low one', async () => {
    const { relay, emulator } = await heldTerminal();
    const step = 10_000;
    for (let sent = 0; sent < EMULATOR_HIGH_WATERMARK_BYTES; sent += step) relay.emit(new Uint8Array(step));
    expect(relay.pauses()).toBe(0);
    relay.emit(new Uint8Array(step));
    expect(relay.pauses()).toBe(1);
    expect(relay.paused()).toBe(true);
    const toLow = (EMULATOR_HIGH_WATERMARK_BYTES + step - EMULATOR_LOW_WATERMARK_BYTES) / step;
    for (let parsed = 0; parsed < toLow - 1; parsed += 1) await emulator.parseOne();
    expect(relay.resumes()).toBe(0);
    await emulator.parseOne();
    expect(relay.resumes()).toBe(1);
    expect(relay.paused()).toBe(false);
  });

  it('pauses the relay output while its input backlog is over the bound and resumes it on the input drain', async () => {
    const { relay, controller } = await heldTerminal();
    relay.setInputBacklog(TERMINAL_INPUT_BACKLOG_BYTES);
    controller.send({ op: 'input' }, latin('x'));
    await until('the output to pause', () => relay.paused());
    expect(relay.pauses()).toBe(1);
    relay.drainInput();
    await until('the output to resume', () => !relay.paused());
    expect(relay.resumes()).toBe(1);
  });

  it('keeps one gate for both reasons: no second pause, and no resume on the drain while the emulator is above the low watermark', async () => {
    const { relay, emulator, controller } = await heldTerminal();
    for (let sent = 0; sent <= EMULATOR_HIGH_WATERMARK_BYTES; sent += 10_000) relay.emit(new Uint8Array(10_000));
    expect(relay.pauses()).toBe(1);
    relay.setInputBacklog(TERMINAL_INPUT_BACKLOG_BYTES);
    controller.send({ op: 'input' }, latin('x'));
    await until('the input to reach the relay', () => relay.written().endsWith('x'));
    await quiet();
    expect(relay.pauses()).toBe(1);
    relay.drainInput();
    await quiet();
    expect(relay.resumes()).toBe(0);
    expect(relay.paused()).toBe(true);
    await parseAll(emulator);
    await until('the output to resume', () => !relay.paused());
    expect(relay.resumes()).toBe(1);
    expect(relay.pauses()).toBe(1);
  });

  it('keeps one gate for both reasons: no resume at the low watermark while the input backlog is over the bound', async () => {
    const { relay, emulator, controller } = await heldTerminal();
    relay.setInputBacklog(TERMINAL_INPUT_BACKLOG_BYTES);
    controller.send({ op: 'input' }, latin('x'));
    await until('the output to pause', () => relay.paused());
    for (let sent = 0; sent <= EMULATOR_HIGH_WATERMARK_BYTES; sent += 10_000) relay.emit(new Uint8Array(10_000));
    expect(relay.pauses()).toBe(1);
    await parseAll(emulator);
    await quiet();
    expect(relay.resumes()).toBe(0);
    expect(relay.paused()).toBe(true);
    relay.drainInput();
    await until('the output to resume', () => !relay.paused());
    expect(relay.resumes()).toBe(1);
    expect(relay.pauses()).toBe(1);
  });
});

describe('input flow', () => {
  it('stops reading the controller past the input backlog, reads it again on the drain, and drops no byte', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const controller = await greeted(harness);
    await attachedTo(controller, 'terminal-1', 80, 24, 'always');
    const paste = new Uint8Array(TERMINAL_INPUT_BACKLOG_BYTES).fill(0x61);
    controller.sendRaw(Buffer.concat([encodeMessage({ op: 'input' }, paste), encodeMessage({ op: 'input' }, latin('b')), encodeMessage({ op: 'input' }, latin('c'))]));
    await until('the reading to pause', () => controller.readingPauses() === 1);
    expect(controller.readingResumes()).toBe(0);
    relay.drainInput();
    await until('the reading to resume', () => controller.readingResumes() === 1);
    controller.send({ op: 'input' }, latin('d'));
    await until('every input to reach the relay', () => relay.written().endsWith('d'));
    expect(relay.written()).toBe(`${'a'.repeat(TERMINAL_INPUT_BACKLOG_BYTES)}bcd`);
  });
});

describe('stop', () => {
  const twoTerminals = async (): Promise<{ harness: ReturnType<typeof createHarness>; runtime: Peer; relays: FakeRelayProcess[]; viewers: Peer[] }> => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const first = await created(harness, runtime);
    const second = await created(harness, runtime, { ...CREATE, sessionId: 'session-two' });
    const one = await greeted(harness);
    await attachedTo(one, 'terminal-1', 80, 24, 'always');
    const two = await greeted(harness);
    await attachedTo(two, 'terminal-2', 80, 24, 'always');
    return { harness, runtime, relays: [first, second], viewers: [one, two] };
  };

  it('answers the stop op with stopping, stops every relay, ends every attachment as host-stopped, kills the late relay and never closes a connection', async () => {
    const { harness, runtime, relays, viewers } = await twoTerminals();
    const [first, second] = relays;
    if (first === undefined || second === undefined) throw new Error('no relays');
    runtime.send({ op: 'stop' });
    expect(await waitFor(runtime, 'stopping')).toEqual([{ op: 'stopping' }]);
    await until('every relay to be stopped', () => first.stops() === 1 && second.stops() === 1);
    for (const viewer of viewers) expect(await lastOf(viewer, 'ended')).toEqual({ op: 'ended', reason: 'host-stopped' });
    first.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await quiet();
    await harness.advance(TERMINAL_CLOSE_BOUND_MS - 1);
    expect(second.kills()).toBe(0);
    await harness.advance(1);
    expect(second.kills()).toBe(1);
    expect(first.kills()).toBe(0);
    second.end({ kind: 'failed', cause: 'killed' });
    await quiet();
    expect(runtime.closes()).toBe(0);
    for (const viewer of viewers) expect(viewer.closes()).toBe(0);
  });

  it('stops every relay on host.stop(), ends every attachment as host-stopped, kills the late relay and fires exited(stopped) once every relay ended', async () => {
    const { harness, relays, viewers } = await twoTerminals();
    const [first, second] = relays;
    if (first === undefined || second === undefined) throw new Error('no relays');
    const events = lifecycle(harness);
    harness.host.stop();
    await until('every relay to be stopped', () => first.stops() === 1 && second.stops() === 1);
    for (const viewer of viewers) expect(await lastOf(viewer, 'ended')).toEqual({ op: 'ended', reason: 'host-stopped' });
    first.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await quiet();
    expect(events).toEqual(['stopping']);
    await harness.advance(TERMINAL_CLOSE_BOUND_MS);
    expect(second.kills()).toBe(1);
    expect(first.kills()).toBe(0);
    await quiet();
    expect(events).toEqual(['stopping']);
    second.end({ kind: 'failed', cause: 'killed' });
    await quiet();
    expect(events).toEqual(['stopping', 'stopped']);
  });
});

describe('exited(empty), the exit rule', () => {
  it('fires when the last connection closes after the last terminal ended', async () => {
    const harness = createHarness();
    const events = lifecycle(harness);
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    relay.end({ kind: 'exit', code: 0, signal: null });
    await quiet();
    expect(events).toEqual([]);
    runtime.close();
    await quiet();
    expect(events).toEqual(['empty']);
  });

  it('fires when the last terminal ends after the last connection closed', async () => {
    const harness = createHarness();
    const events = lifecycle(harness);
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    runtime.close();
    await quiet();
    expect(events).toEqual([]);
    relay.end({ kind: 'exit', code: 0, signal: null });
    await quiet();
    expect(events).toEqual(['empty']);
  });

  it('counts a terminal that is still starting', async () => {
    const harness = createHarness();
    const events = lifecycle(harness);
    const runtime = await greeted(harness);
    runtime.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    runtime.close();
    await quiet();
    await harness.advance(TERMINAL_HOST_FIRST_CONNECTION_MS);
    await quiet();
    expect(events).toEqual([]);
    harness.relays[0]?.start({ kind: 'started' });
    await quiet();
    expect(events).toEqual([]);
    harness.relays[0]?.end({ kind: 'exit', code: 0, signal: null });
    await quiet();
    expect(events).toEqual(['empty']);
  });

  it('fires at the first-connection bound when nothing ever connected, and not before', async () => {
    const harness = createHarness();
    const events = lifecycle(harness);
    await harness.advance(TERMINAL_HOST_FIRST_CONNECTION_MS - 1);
    await quiet();
    expect(events).toEqual([]);
    await harness.advance(1);
    await quiet();
    expect(events).toEqual(['empty']);
  });

  it('does not fire at the first-connection bound while a connection is open', async () => {
    const harness = createHarness();
    const events = lifecycle(harness);
    await greeted(harness);
    await harness.advance(TERMINAL_HOST_FIRST_CONNECTION_MS);
    await quiet();
    expect(events).toEqual([]);
  });
});

describe('a create the port refuses', () => {
  it('answers error with the cause of a startRelay that throws and keeps no terminal', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    harness.throwOnNextStartRelay(new TypeError('The argument file must be a string without null bytes'));
    peer.send({ ...CREATE, file: '/bin/sh\u0000' });
    expect(await waitFor(peer, 'error')).toEqual([{ op: 'error', cause: 'The argument file must be a string without null bytes' }]);
    expect(peer.closed()).toBe(false);
    peer.send({ op: 'list' });
    expect(await waitFor(peer, 'terminals')).toEqual([{ op: 'terminals', terminals: [] }]);
    await created(harness, peer);
    expect(messagesOf(peer, 'created')).toEqual([{ op: 'created', terminalId: expect.any(String), existing: false }]);
  });

  it('keeps serving another connection after a startRelay that throws', async () => {
    const harness = createHarness();
    const failing = await greeted(harness);
    const other = await greeted(harness);
    harness.throwOnNextStartRelay(new Error('the relay was started without its four pipes'));
    failing.send(CREATE);
    await waitFor(failing, 'error');
    const relay = await created(harness, other, { ...CREATE, sessionId: 'session-two' });
    const viewer = await greeted(harness);
    await attachedTo(viewer, messagesOf(other, 'created').map((message) => (message.op === 'created' ? message.terminalId : '')).at(-1) ?? '', 80, 24, 'always');
    relay.emit('still served');
    await until('the output to arrive', () => Buffer.concat(bytesOf(viewer, 'output')).toString('latin1').includes('still served'));
  });

  it('answers error when createEmulator throws, starts no relay, and leaves nothing that keeps the host', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    harness.throwOnNextCreateEmulator(new RangeError('the emulator could not be made'));
    peer.send(CREATE);
    expect(await waitFor(peer, 'error')).toEqual([{ op: 'error', cause: 'the emulator could not be made' }]);
    expect(harness.relays).toHaveLength(0);
    expect(harness.calls).toEqual(['createEmulator']);
    const events = lifecycle(harness);
    peer.close();
    await quiet();
    expect(events).toEqual(['empty']);
  });
});

describe('stop while a create is starting or a viewer attaches', () => {
  it('answers a create still starting with error, stops its relay, kills it at the bound and counts it in the stop', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    peer.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    const relay = harness.relays[0];
    if (relay === undefined) throw new Error('no relay');
    const events = lifecycle(harness);
    harness.host.stop();
    expect(await waitFor(peer, 'error')).toEqual([{ op: 'error', cause: expect.any(String) }]);
    expect(relay.stops()).toBe(1);
    relay.start({ kind: 'started' });
    await quiet();
    expect(messagesOf(peer, 'created')).toEqual([]);
    await harness.advance(TERMINAL_CLOSE_BOUND_MS);
    expect(relay.kills()).toBe(1);
    await quiet();
    expect(events).toEqual(['stopping']);
    relay.end({ kind: 'failed', cause: 'killed' });
    await quiet();
    expect(events).toEqual(['stopping', 'stopped']);
  });

  it('answers attach and create during the close bound of a stop with error', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    harness.host.stop();
    await until('the relay to be stopped', () => relay.stops() === 1);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    expect(await waitFor(viewer, 'error')).toEqual([{ op: 'error', cause: expect.any(String) }]);
    viewer.send({ ...CREATE, sessionId: 'session-two' });
    expect(await waitFor(viewer, 'error', 2)).toHaveLength(2);
    await quiet();
    expect(messagesOf(viewer, 'attached')).toEqual([]);
    expect(messagesOf(viewer, 'ended')).toEqual([]);
    expect(harness.relays).toHaveLength(1);
  });

  it('gives host-stopped to an attachment whose snapshot is pending when the stop begins', async () => {
    const harness = createHarness({ held: true, holdSnapshots: true });
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await until('the snapshot to be asked', () => harness.heldEmulators[0]?.pendingSnapshots() === 1);
    harness.host.stop();
    await until('the relay to be stopped', () => relay.stops() === 1);
    harness.heldEmulators[0]?.releaseSnapshots();
    await waitFor(viewer, 'ended');
    await quiet();
    expect(viewer.ops()).toEqual(['hello', 'attached', 'snapshot', 'ended']);
    expect(messagesOf(viewer, 'ended')).toEqual([{ op: 'ended', reason: 'host-stopped' }]);
  });
});

describe('races and teardown', () => {
  it('sends attached, the snapshot and then ended exactly once when the terminal ends while the snapshot is pending', async () => {
    const harness = createHarness({ held: true, holdSnapshots: true });
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await until('the snapshot to be asked', () => harness.heldEmulators[0]?.pendingSnapshots() === 1);
    relay.end({ kind: 'exit', code: 0, signal: null });
    await quiet();
    expect(viewer.ops()).toEqual(['hello']);
    expect(harness.emulatorRecords[0]?.disposes).toBe(0);
    harness.heldEmulators[0]?.releaseSnapshots();
    await waitFor(viewer, 'ended');
    await quiet();
    expect(viewer.ops()).toEqual(['hello', 'attached', 'snapshot', 'ended']);
    expect(messagesOf(viewer, 'ended')).toEqual([{ op: 'ended', reason: 'exit', code: 0, signal: null }]);
    await until('the emulator to be disposed', () => harness.emulatorRecords[0]?.disposes === 1);
  });

  it('sends nothing to a connection that closed while its snapshot was pending, and keeps nothing of it', async () => {
    const harness = createHarness({ held: true, holdSnapshots: true });
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await until('the snapshot to be asked', () => harness.heldEmulators[0]?.pendingSnapshots() === 1);
    relay.emit('queued while pending');
    viewer.close();
    relay.emit('after the close');
    harness.heldEmulators[0]?.releaseSnapshots();
    await quiet();
    expect(viewer.ops()).toEqual(['hello']);
    const next = await greeted(harness);
    next.send({ op: 'attach', terminalId: 'terminal-1', cols: 70, rows: 20, take: 'if-free' });
    await until('the next snapshot to be asked', () => harness.heldEmulators[0]?.pendingSnapshots() === 1);
    harness.heldEmulators[0]?.releaseSnapshots();
    expect(await lastOf(next, 'attached')).toMatchObject({ controller: true });
    relay.end({ kind: 'exit', code: 0, signal: null });
    await quiet();
    expect(viewer.ops()).toEqual(['hello']);
    expect(relay.outputListeners()).toBe(0);
  });

  it('answers the creator error when the relay ends before it started', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    peer.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    harness.relays[0]?.end({ kind: 'failed', cause: 'the relay ended with status 1 before the program\'s exit' });
    expect(await waitFor(peer, 'error')).toEqual([{ op: 'error', cause: expect.stringContaining('status 1') }]);
    harness.relays[0]?.start({ kind: 'started' });
    await quiet();
    expect(messagesOf(peer, 'created')).toEqual([]);
    peer.send({ op: 'list' });
    expect(await waitFor(peer, 'terminals')).toEqual([{ op: 'terminals', terminals: [] }]);
  });

  it('answers every creator error when the relay fails to start, and disconnects the terminal', async () => {
    const harness = createHarness();
    const first = await greeted(harness);
    const second = await greeted(harness);
    first.send(CREATE);
    second.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    harness.relays[0]?.start({ kind: 'failed', cause: 'spawn ENOENT' });
    harness.relays[0]?.end({ kind: 'failed', cause: 'the relay ended with status 1 before the program\'s exit' });
    expect(await waitFor(first, 'error')).toEqual([{ op: 'error', cause: 'spawn ENOENT' }]);
    expect(await waitFor(second, 'error')).toEqual([{ op: 'error', cause: 'spawn ENOENT' }]);
    expect(harness.relays[0]?.outputListeners()).toBe(0);
    await until('the emulator to be disposed', () => harness.emulatorRecords[0]?.disposes === 1);
  });

  it('finishes a terminal whose start failed exactly once, through its end, and answers the creators with the start failure', async () => {
    const harness = createHarness();
    const first = await greeted(harness);
    const second = await greeted(harness);
    first.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    harness.relays[0]?.start({ kind: 'failed', cause: 'spawn EACCES' });
    await afterMicrotasks();
    second.send(CREATE);
    second.send({ op: 'list' });
    expect(await waitFor(second, 'terminals')).toEqual([{ op: 'terminals', terminals: [] }]);
    expect(messagesOf(first, 'error')).toEqual([]);
    expect(harness.emulatorRecords[0]?.disposes).toBe(0);
    harness.relays[0]?.end({ kind: 'failed', cause: 'the relay ended with status 1 before the program\'s exit: spawn EACCES' });
    expect(await waitFor(first, 'error')).toEqual([{ op: 'error', cause: 'spawn EACCES' }]);
    expect(await waitFor(second, 'error')).toEqual([{ op: 'error', cause: 'spawn EACCES' }]);
    expect(messagesOf(first, 'created')).toEqual([]);
    expect(messagesOf(second, 'created')).toEqual([]);
    expect(harness.relays).toHaveLength(1);
    expect(harness.relays[0]?.outputListeners()).toBe(0);
    await until('the emulator to be disposed', () => harness.emulatorRecords[0]?.disposes === 1);
    await afterMicrotasks();
    expect(harness.emulatorRecords[0]?.disposes).toBe(1);
  });

  it('answers a close for the id of a terminal that is still starting with closed, and the create still gets created', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const other = await greeted(harness);
    runtime.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    other.send({ op: 'close', terminalId: 'terminal-1' });
    expect(await waitFor(other, 'closed')).toEqual([{ op: 'closed' }]);
    expect(harness.relays[0]?.stops()).toBe(0);
    harness.relays[0]?.start({ kind: 'started' });
    expect(await waitFor(runtime, 'created')).toEqual([{ op: 'created', terminalId: 'terminal-1', existing: false }]);
  });

  it('detaches every listener and disposes the emulator when a terminal is removed', async () => {
    const harness = createHarness({ held: true });
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    expect(relay.outputListeners()).toBe(2);
    expect(relay.drainListeners()).toBe(1);
    expect(harness.emulatorRecords[0]).toEqual({ disposes: 0, replyListeners: 1, titleListeners: 1 });
    relay.end({ kind: 'exit', code: 0, signal: null });
    await until('the emulator to be disposed', () => harness.emulatorRecords[0]?.disposes === 1);
    expect(harness.emulatorRecords[0]).toEqual({ disposes: 1, replyListeners: 0, titleListeners: 0 });
    expect(relay.outputListeners()).toBe(0);
    expect(relay.drainListeners()).toBe(0);
  });

  it('answers each of two closes from two connections exactly once', async () => {
    const harness = createHarness();
    const first = await greeted(harness);
    const second = await greeted(harness);
    const relay = await created(harness, first);
    first.send({ op: 'close', terminalId: 'terminal-1' });
    second.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    await quiet();
    expect(relay.stops()).toBe(1);
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await waitFor(first, 'closed');
    await waitFor(second, 'closed');
    await quiet();
    expect(messagesOf(first, 'closed')).toHaveLength(1);
    expect(messagesOf(second, 'closed')).toHaveLength(1);
  });

  it('answers each of two closes from one connection exactly once', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    const relay = await created(harness, peer);
    peer.send({ op: 'close', terminalId: 'terminal-1' });
    peer.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await waitFor(peer, 'closed', 2);
    await quiet();
    expect(messagesOf(peer, 'closed')).toHaveLength(2);
  });
});

describe('the input hold', () => {
  const heldInput = async (): Promise<{ harness: Harness; relay: FakeRelayProcess; controller: Peer }> => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const controller = await greeted(harness);
    await attachedTo(controller, 'terminal-1', 80, 24, 'always');
    await waitFor(controller, 'snapshot');
    relay.setInputBacklog(TERMINAL_INPUT_BACKLOG_BYTES);
    controller.sendRaw(Buffer.concat([encodeMessage({ op: 'input' }, latin('x')), encodeMessage({ op: 'list' })]));
    await until('the reading to pause', () => controller.readingPauses() === 1);
    return { harness, relay, controller };
  };

  it('is released when the terminal ends', async () => {
    const { relay, controller } = await heldInput();
    relay.end({ kind: 'exit', code: 0, signal: null });
    await until('the reading to resume', () => controller.readingResumes() === 1);
    await waitFor(controller, 'terminals');
  });

  it('is released when the controller connection closes, with no further pause or resume', async () => {
    const { harness, relay, controller } = await heldInput();
    controller.close();
    relay.drainInput();
    await quiet();
    expect(controller.readingPauses()).toBe(1);
    expect(controller.readingResumes()).toBe(0);
    expect(relay.drainListeners()).toBe(1);
    relay.setInputBacklog(TERMINAL_INPUT_BACKLOG_BYTES);
    relay.end({ kind: 'exit', code: 0, signal: null });
    await quiet();
    expect(controller.readingPauses()).toBe(1);
    expect(controller.readingResumes()).toBe(0);
    expect(harness.relays).toHaveLength(1);
  });

  it('is released after the attachment is ended too-slow', async () => {
    const { relay, controller } = await heldInput();
    controller.setUnsent(TERMINAL_VIEWER_BACKLOG_BYTES + 1_048_576);
    relay.emit('more');
    expect(await lastOf(controller, 'ended')).toEqual({ op: 'ended', reason: 'too-slow' });
    await until('the reading to resume', () => controller.readingResumes() === 1);
    await waitFor(controller, 'terminals');
  });
});

describe('a create while the session terminal is closing', () => {
  it('waits for the end, then starts exactly one new terminal shared by the creates that waited', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const other = await greeted(harness);
    const relay = await created(harness, runtime);
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    runtime.send(CREATE);
    other.send(CREATE);
    await quiet();
    expect(messagesOf(runtime, 'created')).toHaveLength(1);
    expect(messagesOf(other, 'created')).toEqual([]);
    expect(harness.relays).toHaveLength(1);
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await until('the new relay to be started', () => harness.relays.length === 2);
    await quiet();
    expect(harness.relays).toHaveLength(2);
    harness.relays[1]?.start({ kind: 'started' });
    expect(await waitFor(runtime, 'created', 2)).toEqual([
      { op: 'created', terminalId: 'terminal-1', existing: false },
      { op: 'created', terminalId: 'terminal-2', existing: false },
    ]);
    expect(await waitFor(other, 'created')).toEqual([{ op: 'created', terminalId: 'terminal-2', existing: true }]);
    expect(messagesOf(runtime, 'closed')).toEqual([{ op: 'closed' }]);
  });

  it('answers every waiting create error when the new relay cannot be asked to spawn', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const other = await greeted(harness);
    const relay = await created(harness, runtime);
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    runtime.send(CREATE);
    other.send(CREATE);
    await quiet();
    harness.throwOnNextStartRelay(new TypeError('null bytes'));
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    expect(await waitFor(runtime, 'error')).toEqual([{ op: 'error', cause: 'null bytes' }]);
    expect(await waitFor(other, 'error')).toEqual([{ op: 'error', cause: 'null bytes' }]);
    expect(harness.relays).toHaveLength(1);
  });

  it('answers the waiting creates error when the host stops during the wait', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    runtime.send(CREATE);
    await quiet();
    const events = lifecycle(harness);
    harness.host.stop();
    expect(await waitFor(runtime, 'error')).toEqual([{ op: 'error', cause: expect.any(String) }]);
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await quiet();
    expect(events).toEqual(['stopping', 'stopped']);
    expect(harness.relays).toHaveLength(1);
  });
});

describe('the hello bound', () => {
  it('closes a peer that never speaks at the bound and not one millisecond before', async () => {
    const harness = createHarness();
    const peer = harness.connect();
    await harness.advance(LOCAL_REQUEST_HEADERS_TIMEOUT_MS - 1);
    expect(peer.closed()).toBe(false);
    await harness.advance(1);
    expect(peer.closes()).toBe(1);
    expect(peer.received).toEqual([]);
  });

  it('closes a peer whose capability read never settles at the bound', async () => {
    const harness = createHarness({ personCapability: () => Promise.withResolvers<string>().promise });
    const peer = harness.connect();
    peer.send({ op: 'hello', protocol: 1, capability: CAPABILITY });
    await harness.advance(LOCAL_REQUEST_HEADERS_TIMEOUT_MS - 1);
    expect(peer.closed()).toBe(false);
    await harness.advance(1);
    expect(peer.closes()).toBe(1);
    expect(peer.received).toEqual([]);
  });

  it('does not close a peer whose hello was accepted', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    await harness.advance(LOCAL_REQUEST_HEADERS_TIMEOUT_MS * 2);
    expect(peer.closed()).toBe(false);
  });
});

describe('a request that throws', () => {
  it('answers error with the cause and keeps serving the connection and the others', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    const other = await greeted(harness);
    harness.throwOnNextTerminalId(new Error('no id could be made'));
    peer.send(CREATE);
    expect(await waitFor(peer, 'error')).toEqual([{ op: 'error', cause: 'no id could be made' }]);
    expect(peer.closed()).toBe(false);
    await created(harness, peer);
    other.send({ op: 'list' });
    expect(await waitFor(other, 'terminals')).toEqual([{ op: 'terminals', terminals: [{ terminalId: 'terminal-1', sessionId: SESSION, cols: 80, rows: 24, title: '' }] }]);
  });
});

describe('requests queued behind the input hold', () => {
  const heldWith = async (queued: Uint8Array): Promise<{ harness: Harness; runtime: Peer; relay: FakeRelayProcess; controller: Peer }> => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const controller = await greeted(harness);
    await attachedTo(controller, 'terminal-1', 80, 24, 'always');
    await waitFor(controller, 'snapshot');
    relay.setInputBacklog(TERMINAL_INPUT_BACKLOG_BYTES);
    controller.sendRaw(Buffer.concat([encodeMessage({ op: 'input' }, latin('x')), queued]));
    await until('the reading to pause', () => controller.readingPauses() === 1);
    return { harness, runtime, relay, controller };
  };

  it('answers an attach and a create released by the stop with error and starts no relay', async () => {
    const { harness, relay, controller } = await heldWith(
      Buffer.concat([encodeMessage({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' }), encodeMessage({ ...CREATE, sessionId: 'session-two' })]),
    );
    harness.host.stop();
    expect(await lastOf(controller, 'ended')).toEqual({ op: 'ended', reason: 'host-stopped' });
    expect(await waitFor(controller, 'error', 2)).toHaveLength(2);
    await quiet();
    expect(messagesOf(controller, 'attached')).toHaveLength(1);
    expect(harness.relays).toHaveLength(1);
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await quiet();
    expect(controller.closes()).toBe(0);
  });

  it('gives a create released by the end of a closing terminal the one new terminal', async () => {
    const { harness, runtime, relay, controller } = await heldWith(encodeMessage(CREATE));
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    const other = await greeted(harness);
    other.send(CREATE);
    await quiet();
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await until('the new relay to be started', () => harness.relays.length === 2);
    await quiet();
    expect(harness.relays).toHaveLength(2);
    harness.relays[1]?.start({ kind: 'started' });
    expect(await waitFor(other, 'created')).toEqual([{ op: 'created', terminalId: 'terminal-2', existing: false }]);
    expect(await waitFor(controller, 'created')).toEqual([{ op: 'created', terminalId: 'terminal-2', existing: true }]);
  });
});

describe('re-entrancy and teardown order', () => {
  const heldController = async (queued: Uint8Array): Promise<{ harness: Harness; runtime: Peer; relay: FakeRelayProcess; controller: Peer }> => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const controller = await greeted(harness);
    await attachedTo(controller, 'terminal-1', 80, 24, 'always');
    await waitFor(controller, 'snapshot');
    relay.setInputBacklog(TERMINAL_INPUT_BACKLOG_BYTES);
    controller.sendRaw(Buffer.concat([encodeMessage({ op: 'input' }, latin('x')), queued]));
    await until('the reading to pause', () => controller.readingPauses() === 1);
    return { harness, runtime, relay, controller };
  };

  it('finishes the old terminal and answers every creator error when the id of the successor cannot be made', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const other = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    runtime.send(CREATE);
    other.send(CREATE);
    await quiet();
    harness.throwOnNextTerminalId(new Error('no id could be made'));
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    expect(await waitFor(runtime, 'closed')).toEqual([{ op: 'closed' }]);
    expect(await lastOf(viewer, 'ended')).toEqual({ op: 'ended', reason: 'exit', code: null, signal: 'SIGHUP' });
    expect(await waitFor(runtime, 'error')).toEqual([{ op: 'error', cause: 'no id could be made' }]);
    expect(await waitFor(other, 'error')).toEqual([{ op: 'error', cause: 'no id could be made' }]);
    harness.host.stop();
    await quiet();
    expect(harness.relays).toHaveLength(1);
  });

  it('runs one stop body when a stop queued behind the input hold is released by host.stop()', async () => {
    const { harness, relay, controller } = await heldController(encodeMessage({ op: 'stop' }));
    const events = lifecycle(harness);
    harness.host.stop();
    harness.host.stop();
    await waitFor(controller, 'stopping');
    harness.host.stop();
    expect(relay.stops()).toBe(1);
    expect(events).toEqual(['stopping']);
    await harness.advance(TERMINAL_CLOSE_BOUND_MS);
    expect(relay.kills()).toBe(1);
    relay.end({ kind: 'failed', cause: 'killed' });
    await quiet();
    expect(events).toEqual(['stopping', 'stopped']);
    expect(controller.closes()).toBe(0);
  });

  it('answers the earlier closers before a close queued behind the input hold that finish released', async () => {
    const { runtime, relay, controller } = await heldController(encodeMessage({ op: 'close', terminalId: 'terminal-1' }));
    const harness = harnesses.at(-1);
    if (harness === undefined) throw new Error('no harness');
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await waitFor(controller, 'closed');
    await waitFor(runtime, 'closed');
    const closes = harness.sent.filter(([, op]) => op === 'closed').map(([id]) => id);
    expect(closes).toEqual([runtime.id, controller.id]);
  });
});

describe('the first-connection timer', () => {
  it('is cancelled by the first connection', async () => {
    const harness = createHarness();
    await greeted(harness);
    expect(harness.pendingTimers()).toBe(0);
  });

  it('is cancelled by a stop', async () => {
    const harness = createHarness();
    harness.host.stop();
    await quiet();
    expect(harness.pendingTimers()).toBe(0);
  });
});

describe('design 2.2.1, host process: stop and the core events', () => {
  it('SIGTERM while serving: host.stop() fires stopping() in the same step, hangs up every relay and sends host-stopped', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    await waitFor(viewer, 'snapshot');
    const events = lifecycle(harness);
    harness.host.stop();
    expect(events).toEqual(['stopping']);
    expect(relay.stops()).toBe(1);
    expect(messagesOf(viewer, 'ended')).toEqual([{ op: 'ended', reason: 'host-stopped' }]);
  });

  it('SIGTERM while stopping: a second host.stop() does nothing', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    await waitFor(viewer, 'snapshot');
    const events = lifecycle(harness);
    harness.host.stop();
    harness.host.stop();
    await quiet();
    expect(events).toEqual(['stopping']);
    expect(relay.stops()).toBe(1);
    expect(messagesOf(viewer, 'ended')).toHaveLength(1);
  });

  it('stop op while serving: stopping() fires in the same step as the stopping answer, relays are hung up and attachments get host-stopped', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    await waitFor(viewer, 'snapshot');
    const events = lifecycle(harness);
    runtime.send({ op: 'stop' });
    expect(events).toEqual(['stopping']);
    expect(messagesOf(runtime, 'stopping')).toEqual([{ op: 'stopping' }]);
    expect(relay.stops()).toBe(1);
    expect(messagesOf(viewer, 'ended')).toEqual([{ op: 'ended', reason: 'host-stopped' }]);
    runtime.send({ op: 'stop' });
    await quiet();
    expect(events).toEqual(['stopping']);
  });

  it('stop op while stopping: answered stopping again and nothing else happens', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    await waitFor(viewer, 'snapshot');
    runtime.send({ op: 'stop' });
    await waitFor(runtime, 'stopping');
    const other = await greeted(harness);
    other.send({ op: 'stop' });
    await waitFor(other, 'stopping');
    await quiet();
    expect(other.ops()).toEqual(['hello', 'stopping']);
    expect(relay.stops()).toBe(1);
    expect(messagesOf(viewer, 'ended')).toHaveLength(1);
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await quiet();
    expect(other.closes()).toBe(0);
    expect(runtime.closes()).toBe(0);
    expect(other.ops()).toEqual(['hello', 'stopping']);
  });

  it('exited(stopped) fires once every terminal is gone after the stop began, after stopping(), once, and exited(empty) never follows', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const first = await created(harness, runtime);
    const second = await created(harness, runtime, { ...CREATE, sessionId: 'session-two' });
    const events = lifecycle(harness);
    harness.host.stop();
    first.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await quiet();
    expect(events).toEqual(['stopping']);
    second.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await quiet();
    expect(events).toEqual(['stopping', 'stopped']);
    runtime.close();
    await harness.advance(TERMINAL_HOST_FIRST_CONNECTION_MS);
    await quiet();
    expect(events).toEqual(['stopping', 'stopped']);
  });

  it('exited(stopped) fires after a stop that found no terminal, and exited(empty) never fires once the stop began', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    const events = lifecycle(harness);
    harness.host.stop();
    await quiet();
    expect(events).toEqual(['stopping', 'stopped']);
    peer.close();
    await harness.advance(TERMINAL_HOST_FIRST_CONNECTION_MS);
    await quiet();
    expect(events).toEqual(['stopping', 'stopped']);
  });

  it('exited(empty) is not fired while a stop runs and the last connection closes before the last terminal ends', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const events = lifecycle(harness);
    harness.host.stop();
    runtime.close();
    await quiet();
    expect(events).toEqual(['stopping']);
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await quiet();
    expect(events).toEqual(['stopping', 'stopped']);
  });
});

describe('design 2.2.1, connection on the host', () => {
  it('greeted: a second valid hello is a refused frame and closes the connection', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    peer.send({ op: 'hello', protocol: 1, capability: CAPABILITY });
    await quiet();
    expect(peer.closes()).toBe(1);
    expect(peer.ops()).toEqual(['hello']);
  });

  it('attached: a second valid hello closes the connection and its attachment ends without ended', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    await waitFor(viewer, 'snapshot');
    viewer.send({ op: 'hello', protocol: 1, capability: CAPABILITY });
    await quiet();
    expect(viewer.closes()).toBe(1);
    const seen = viewer.ops();
    relay.emit('after the close');
    await quiet();
    expect(viewer.ops()).toEqual(seen);
    expect(messagesOf(viewer, 'ended')).toEqual([]);
  });

  it('hello pending: a capability read that fails closes the connection with no answer', async () => {
    const harness = createHarness({ personCapability: () => Promise.reject(new Error('EACCES: the capability file could not be read')) });
    const peer = harness.connect();
    peer.send({ op: 'hello', protocol: 1, capability: CAPABILITY });
    await quiet();
    expect(peer.closes()).toBe(1);
    expect(peer.received).toEqual([]);
  });

  it('hello pending: a request sent behind the hello is queued until the hello is accepted', async () => {
    const capability = Promise.withResolvers<string>();
    const harness = createHarness({ personCapability: () => capability.promise });
    const peer = harness.connect();
    peer.sendRaw(Buffer.concat([encodeMessage({ op: 'hello', protocol: 1, capability: CAPABILITY }), encodeMessage({ op: 'list' })]));
    await quiet();
    expect(peer.received).toEqual([]);
    capability.resolve(CAPABILITY);
    await quiet();
    expect(peer.received.map((item) => item.message)).toEqual([
      { op: 'hello', protocol: 1, version: VERSION },
      { op: 'terminals', terminals: [] },
    ]);
  });

  it('attached: a frame the reader refuses closes the connection and its attachment ends without ended', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    await waitFor(viewer, 'snapshot');
    viewer.sendRaw(encodeFrame(1, latin('not json')));
    await quiet();
    expect(viewer.closes()).toBe(1);
    const seen = viewer.ops();
    relay.emit('after the close');
    await quiet();
    expect(viewer.ops()).toEqual(seen);
    expect(messagesOf(viewer, 'ended')).toEqual([]);
  });

  it('attached: after its ended the connection is greeted again and may attach once more, and stays open', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    await waitFor(viewer, 'snapshot');
    viewer.setUnsent(TERMINAL_VIEWER_BACKLOG_BYTES + 1_048_576);
    relay.emit('more');
    expect(await lastOf(viewer, 'ended')).toEqual({ op: 'ended', reason: 'too-slow' });
    expect(viewer.closes()).toBe(0);
    viewer.setUnsent(0);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'if-free' });
    await waitFor(viewer, 'attached', 2);
    await quiet();
    expect(viewer.closes()).toBe(0);
    expect(messagesOf(viewer, 'attached')).toHaveLength(2);
  });

  it('greeted with no attachment: input, resize and take are ignored', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const controller = await greeted(harness);
    await attachedTo(controller, 'terminal-1', 80, 24, 'always');
    await waitFor(controller, 'snapshot');
    const resizesBefore = relay.resizes.length;
    const controllerSeen = controller.ops();
    const stranger = await greeted(harness);
    stranger.send({ op: 'input' }, latin('ignored'));
    stranger.send({ op: 'resize', cols: 50, rows: 10 });
    stranger.send({ op: 'take', cols: 60, rows: 12 });
    await quiet();
    expect(relay.written()).toBe('');
    expect(relay.resizes).toHaveLength(resizesBefore);
    expect(controller.ops()).toEqual(controllerSeen);
    expect(stranger.ops()).toEqual(['hello']);
    expect(stranger.closes()).toBe(0);
  });

  it('after its attachment ended: input, resize and take are ignored', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    await waitFor(viewer, 'snapshot');
    const other = await greeted(harness);
    await attachedTo(other, 'terminal-1', 80, 24, 'if-free');
    await waitFor(other, 'snapshot');
    viewer.setUnsent(TERMINAL_VIEWER_BACKLOG_BYTES + 1_048_576);
    relay.emit('more');
    await lastOf(viewer, 'ended');
    const resizesBefore = relay.resizes.length;
    const otherSeen = other.ops();
    viewer.send({ op: 'input' }, latin('ignored'));
    viewer.send({ op: 'resize', cols: 50, rows: 10 });
    viewer.send({ op: 'take', cols: 60, rows: 12 });
    await quiet();
    expect(relay.written()).toBe('');
    expect(relay.resizes).toHaveLength(resizesBefore);
    expect(other.ops()).toEqual(otherSeen);
  });

  it('hello pending at host stop: the stop does not close it and its hello is still answered', async () => {
    const harness = createHarness();
    const peer = harness.connect();
    harness.host.stop();
    await quiet();
    expect(peer.closes()).toBe(0);
    peer.send({ op: 'hello', protocol: 1, capability: CAPABILITY });
    await quiet();
    expect(peer.ops()).toEqual(['hello']);
    expect(peer.closes()).toBe(0);
  });

  it('greeted while stopping: list shows no terminal', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    await created(harness, runtime);
    harness.host.stop();
    runtime.send({ op: 'list' });
    await quiet();
    expect(messagesOf(runtime, 'terminals')).toEqual([{ op: 'terminals', terminals: [] }]);
  });

  it('greeted while stopping: close of a held terminal is answered closed once its relay has ended', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    harness.host.stop();
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await quiet();
    expect(messagesOf(runtime, 'closed')).toEqual([]);
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await quiet();
    expect(messagesOf(runtime, 'closed')).toEqual([{ op: 'closed' }]);
  });

  it('greeted while stopping: close of an id that is not held is answered closed at once', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    harness.host.stop();
    runtime.send({ op: 'close', terminalId: 'terminal-none' });
    await quiet();
    expect(messagesOf(runtime, 'closed')).toEqual([{ op: 'closed' }]);
    expect(relay.stops()).toBe(1);
  });

  it('attached at host stop: host-stopped is not sent when its ended was already sent', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    await waitFor(viewer, 'snapshot');
    viewer.setUnsent(TERMINAL_VIEWER_BACKLOG_BYTES + 1_048_576);
    relay.emit('more');
    await lastOf(viewer, 'ended');
    harness.host.stop();
    await quiet();
    expect(messagesOf(viewer, 'ended')).toEqual([{ op: 'ended', reason: 'too-slow' }]);
  });

  it('attached at host stop: host-stopped is not sent when its ended is already queued behind the snapshot', async () => {
    const harness = createHarness({ held: true, holdSnapshots: true });
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await until('the snapshot to be asked', () => harness.heldEmulators[0]?.pendingSnapshots() === 1);
    relay.end({ kind: 'exit', code: 0, signal: null });
    await quiet();
    harness.host.stop();
    harness.heldEmulators[0]?.releaseSnapshots();
    await quiet();
    expect(viewer.ops()).toEqual(['hello', 'attached', 'snapshot', 'ended']);
    expect(messagesOf(viewer, 'ended')).toEqual([{ op: 'ended', reason: 'exit', code: 0, signal: null }]);
  });
});

describe('design 2.2.1, terminal in the host core', () => {
  it('create: the emulator is created before the relay is asked to spawn', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    await created(harness, peer);
    expect(harness.calls).toEqual(['createEmulator', 'startRelay']);
  });

  it('create: a relay that cannot be asked to spawn is answered error and the emulator made for it is disposed', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    harness.throwOnNextStartRelay(new TypeError('The argument file must be a string without null bytes'));
    peer.send({ ...CREATE, file: '/bin/sh\u0000' });
    expect(await waitFor(peer, 'error')).toEqual([{ op: 'error', cause: 'The argument file must be a string without null bytes' }]);
    expect(harness.calls).toEqual(['createEmulator', 'startRelay']);
    expect(harness.emulatorRecords).toEqual([{ disposes: 1, replyListeners: 0, titleListeners: 0 }]);
  });

  it('starting at host stop: unheld, a later started makes it neither live nor listed and a close of its id is answered at once', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    runtime.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    const relay = harness.relays[0];
    if (relay === undefined) throw new Error('no relay');
    harness.host.stop();
    await waitFor(runtime, 'error');
    relay.start({ kind: 'started' });
    await quiet();
    const other = await greeted(harness);
    other.send({ op: 'close', terminalId: 'terminal-1' });
    other.send({ op: 'list' });
    await quiet();
    expect(messagesOf(other, 'closed')).toEqual([{ op: 'closed' }]);
    expect(messagesOf(other, 'terminals')).toEqual([{ op: 'terminals', terminals: [] }]);
    expect(messagesOf(runtime, 'created')).toEqual([]);
  });

  it('starting at host stop: an attach to the unheld terminal is answered error', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    runtime.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    harness.host.stop();
    harness.relays[0]?.start({ kind: 'started' });
    await quiet();
    const viewer = await greeted(harness);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await quiet();
    expect(messagesOf(viewer, 'error')).toEqual([{ op: 'error', cause: expect.any(String) }]);
    expect(messagesOf(viewer, 'attached')).toEqual([]);
  });

  it('starting at host stop: the unheld relay is hung up and counts toward gone', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    runtime.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    const relay = harness.relays[0];
    if (relay === undefined) throw new Error('no relay');
    const events = lifecycle(harness);
    harness.host.stop();
    expect(relay.stops()).toBe(1);
    relay.start({ kind: 'started' });
    await quiet();
    expect(events).toEqual(['stopping']);
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await quiet();
    expect(events).toEqual(['stopping', 'stopped']);
  });

  it('closing at host stop: the kill timer of the close is kept, not restarted', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    await harness.advance(TERMINAL_CLOSE_BOUND_MS / 2);
    harness.host.stop();
    expect(relay.stops()).toBe(1);
    await harness.advance(TERMINAL_CLOSE_BOUND_MS / 2 - 1);
    expect(relay.kills()).toBe(0);
    await harness.advance(1);
    expect(relay.kills()).toBe(1);
  });

  it('starting: an attach is answered error', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    runtime.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    const viewer = await greeted(harness);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await quiet();
    expect(messagesOf(viewer, 'error')).toEqual([{ op: 'error', cause: expect.any(String) }]);
    expect(messagesOf(viewer, 'attached')).toEqual([]);
  });

  it('closing: an attach is answered error', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    const viewer = await greeted(harness);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await quiet();
    expect(messagesOf(viewer, 'error')).toEqual([{ op: 'error', cause: expect.any(String) }]);
    expect(messagesOf(viewer, 'attached')).toEqual([]);
  });

  it('starting: list does not show it', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    runtime.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    runtime.send({ op: 'list' });
    await quiet();
    expect(messagesOf(runtime, 'terminals')).toEqual([{ op: 'terminals', terminals: [] }]);
  });

  it('closing: list does not show it', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    runtime.send({ op: 'list' });
    await quiet();
    expect(messagesOf(runtime, 'terminals')).toEqual([{ op: 'terminals', terminals: [] }]);
  });

  it('closing: relay output still reaches every live attachment', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    await waitFor(viewer, 'snapshot');
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    relay.emit('late output');
    await quiet();
    expect(Buffer.concat(bytesOf(viewer, 'output')).toString('latin1')).toBe('late output');
  });

  it('closing: an emulator reply is still written to the relay', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    relay.emit('\x1b[c');
    await harness.emulators[0]?.settled();
    await quiet();
    expect(relay.written()).toBe('\x1b[?1;2c');
  });

  it('closing: the input backlog still holds the controller connection and the drain releases it', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const controller = await greeted(harness);
    await attachedTo(controller, 'terminal-1', 80, 24, 'always');
    await waitFor(controller, 'snapshot');
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await until('the relay to be stopped', () => relay.stops() === 1);
    relay.setInputBacklog(TERMINAL_INPUT_BACKLOG_BYTES);
    controller.sendRaw(Buffer.concat([encodeMessage({ op: 'input' }, latin('x')), encodeMessage({ op: 'list' })]));
    await quiet();
    expect(controller.readingPauses()).toBe(1);
    expect(relay.paused()).toBe(true);
    expect(messagesOf(controller, 'terminals')).toEqual([]);
    relay.drainInput();
    await quiet();
    expect(controller.readingResumes()).toBe(1);
    expect(relay.paused()).toBe(false);
    expect(messagesOf(controller, 'terminals')).toHaveLength(1);
  });

  it('ended while a snapshot is pending: closers are answered at the relay end, before the snapshot is delivered', async () => {
    const harness = createHarness({ held: true, holdSnapshots: true });
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await until('the snapshot to be asked', () => harness.heldEmulators[0]?.pendingSnapshots() === 1);
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await quiet();
    expect(messagesOf(runtime, 'closed')).toEqual([{ op: 'closed' }]);
    expect(viewer.ops()).toEqual(['hello']);
  });

  it('ended while a snapshot is pending: the emulator is disposed and the listeners detached only when the terminal is gone', async () => {
    const harness = createHarness({ held: true, holdSnapshots: true });
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await until('the snapshot to be asked', () => harness.heldEmulators[0]?.pendingSnapshots() === 1);
    relay.end({ kind: 'exit', code: 0, signal: null });
    await quiet();
    expect(harness.emulatorRecords[0]).toEqual({ disposes: 0, replyListeners: 1, titleListeners: 1 });
    expect([relay.outputListeners(), relay.drainListeners()]).toEqual([2, 1]);
    harness.heldEmulators[0]?.releaseSnapshots();
    await quiet();
    expect(harness.emulatorRecords[0]).toEqual({ disposes: 1, replyListeners: 0, titleListeners: 0 });
    expect([relay.outputListeners(), relay.drainListeners()]).toEqual([0, 0]);
  });
});

describe('design 2.2.1, attachment', () => {
  it('snapshot pending: size and control wait behind the snapshot and follow it in order', async () => {
    const harness = createHarness({ held: true, holdSnapshots: true });
    const runtime = await greeted(harness);
    await created(harness, runtime);
    const controller = await greeted(harness);
    controller.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await until('the first snapshot to be asked', () => harness.heldEmulators[0]?.pendingSnapshots() === 1);
    harness.heldEmulators[0]?.releaseSnapshots();
    await waitFor(controller, 'snapshot');
    const viewer = await greeted(harness);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'if-free' });
    await until('the second snapshot to be asked', () => harness.heldEmulators[0]?.pendingSnapshots() === 1);
    controller.send({ op: 'resize', cols: 100, rows: 30 });
    controller.send({ op: 'take', cols: 90, rows: 20 });
    await quiet();
    expect(viewer.ops()).toEqual(['hello']);
    harness.heldEmulators[0]?.releaseSnapshots();
    await quiet();
    expect(viewer.received.map((item) => item.message).filter((message) => message.op !== 'snapshot')).toEqual([
      { op: 'hello', protocol: 1, version: VERSION },
      { op: 'attached', cols: 80, rows: 24, controller: false, title: '', mouseEncoding: 'x10', cursorVisible: true },
      { op: 'size', cols: 100, rows: 30 },
      { op: 'control', controller: false },
      { op: 'size', cols: 90, rows: 20 },
    ]);
    expect(viewer.ops().slice(0, 3)).toEqual(['hello', 'attached', 'snapshot']);
  });

  it('snapshot pending: the backlog is checked when sending, so a too slow viewer gets the snapshot and then too-slow', async () => {
    const harness = createHarness({ held: true, holdSnapshots: true });
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await until('the snapshot to be asked', () => harness.heldEmulators[0]?.pendingSnapshots() === 1);
    relay.emit('queued');
    viewer.setUnsent(TERMINAL_VIEWER_BACKLOG_BYTES + 1_048_576);
    harness.heldEmulators[0]?.releaseSnapshots();
    await quiet();
    expect(viewer.ops()).toEqual(['hello', 'attached', 'snapshot', 'ended']);
    expect(messagesOf(viewer, 'ended')).toEqual([{ op: 'ended', reason: 'too-slow' }]);
    expect(viewer.closes()).toBe(0);
  });
});

describe('conformance with the wrong-design variants of TerminalHost.tla', () => {
  it('helloOnly', async () => {
    const harness = createHarness();
    const events = lifecycle(harness);
    const runtime = await greeted(harness);
    const pending = harness.connect();
    runtime.close();
    await quiet();
    expect(events).toEqual([]);
    expect(pending.closes()).toBe(0);
    pending.close();
    await quiet();
    expect(events).toEqual(['empty']);
  });

  it('noStopRefusal', async () => {
    const harness = createHarness();
    const events = lifecycle(harness);
    const peer = await greeted(harness);
    harness.host.stop();
    await quiet();
    expect(events).toEqual(['stopping', 'stopped']);
    peer.send(CREATE);
    peer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await quiet();
    expect(peer.received.map((item) => item.message)).toEqual([
      { op: 'hello', protocol: 1, version: VERSION },
      { op: 'error', cause: expect.any(String) },
      { op: 'error', cause: expect.any(String) },
    ]);
    expect(harness.relays).toHaveLength(0);
    expect(harness.calls).toEqual([]);
  });

  it('endedFirst', async () => {
    const harness = createHarness();
    const events = lifecycle(harness);
    const runtime = await greeted(harness);
    runtime.send(CREATE);
    await until('the relay to be started', () => harness.relays.length === 1);
    const relay = harness.relays[0];
    if (relay === undefined) throw new Error('no relay');
    relay.end({ kind: 'failed', cause: 'the relay ended with status 1 before the program\'s exit' });
    relay.start({ kind: 'started' });
    await quiet();
    expect(messagesOf(runtime, 'created')).toEqual([]);
    runtime.send({ op: 'list' });
    runtime.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    await quiet();
    expect(runtime.received.map((item) => item.message)).toEqual([
      { op: 'hello', protocol: 1, version: VERSION },
      { op: 'error', cause: expect.stringContaining('status 1') },
      { op: 'terminals', terminals: [] },
      { op: 'error', cause: expect.any(String) },
      { op: 'closed' },
    ]);
    harness.host.stop();
    await quiet();
    expect(events).toEqual(['stopping', 'stopped']);
  });

  it('exitDrops', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    await waitFor(viewer, 'snapshot');
    runtime.send({ op: 'stop' });
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await quiet();
    expect(messagesOf(viewer, 'ended')).toEqual([{ op: 'ended', reason: 'host-stopped' }]);
    expect(runtime.closes()).toBe(0);
    expect(viewer.closes()).toBe(0);
  });

  it('noSnapshotWait', async () => {
    const harness = createHarness({ held: true, holdSnapshots: true });
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    const viewer = await greeted(harness);
    viewer.send({ op: 'attach', terminalId: 'terminal-1', cols: 80, rows: 24, take: 'always' });
    await until('the snapshot to be asked', () => harness.heldEmulators[0]?.pendingSnapshots() === 1);
    let atExit: string[] = [];
    const events = lifecycle(harness, () => {
      atExit = viewer.ops();
    });
    harness.host.stop();
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await quiet();
    expect(events).toEqual(['stopping']);
    expect(viewer.ops()).toEqual(['hello']);
    harness.heldEmulators[0]?.releaseSnapshots();
    await quiet();
    expect(events).toEqual(['stopping', 'stopped']);
    expect(atExit).toEqual(['hello', 'attached', 'snapshot', 'ended']);
    expect(messagesOf(viewer, 'ended')).toEqual([{ op: 'ended', reason: 'host-stopped' }]);
  });

  it('relayFirst', async () => {
    const harness = createHarness();
    const peer = await greeted(harness);
    harness.throwOnNextCreateEmulator(new RangeError('the emulator could not be made'));
    peer.send(CREATE);
    expect(await waitFor(peer, 'error')).toEqual([{ op: 'error', cause: 'the emulator could not be made' }]);
    expect(harness.relays).toHaveLength(0);
    peer.send(CREATE);
    await until('a relay to be started', () => harness.relays.length > 0);
    await quiet();
    expect(harness.relays).toHaveLength(1);
    expect(harness.unendedAtStart).toEqual([0]);
    expect(harness.calls).toEqual(['createEmulator', 'createEmulator', 'startRelay']);
    harness.relays[0]?.start({ kind: 'started' });
    expect(await waitFor(peer, 'created')).toEqual([{ op: 'created', terminalId: expect.any(String), existing: false }]);
  });

  it('successorFirst', async () => {
    const harness = createHarness();
    const runtime = await greeted(harness);
    const relay = await created(harness, runtime);
    runtime.send({ op: 'close', terminalId: 'terminal-1' });
    runtime.send(CREATE);
    await quiet();
    expect(harness.relays).toHaveLength(1);
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await until('the successor relay to be started', () => harness.relays.length === 2);
    runtime.send(CREATE);
    await quiet();
    expect(harness.relays).toHaveLength(2);
    expect(harness.unendedAtStart).toEqual([0, 0]);
    harness.relays[1]?.start({ kind: 'started' });
    await quiet();
    expect(messagesOf(runtime, 'created')).toEqual([
      { op: 'created', terminalId: 'terminal-1', existing: false },
      { op: 'created', terminalId: 'terminal-2', existing: false },
      { op: 'created', terminalId: 'terminal-2', existing: true },
    ]);
    expect(messagesOf(runtime, 'closed')).toEqual([{ op: 'closed' }]);
  });

  it('inlinePumpScripted', async () => {
    const harness = createHarness();
    const opener = await greeted(harness);
    const relay = await created(harness, opener);
    const viewer = await greeted(harness);
    await attachedTo(viewer, 'terminal-1', 80, 24, 'always');
    await waitFor(viewer, 'snapshot');
    relay.setInputBacklog(TERMINAL_INPUT_BACKLOG_BYTES);
    viewer.sendRaw(Buffer.concat([encodeMessage({ op: 'input' }, latin('x')), encodeMessage(CREATE)]));
    await until('the reading to pause', () => viewer.readingPauses() === 1);
    opener.send({ op: 'close', terminalId: 'terminal-1' });
    opener.send(CREATE);
    await quiet();
    expect(harness.relays).toHaveLength(1);
    expect(messagesOf(viewer, 'created')).toEqual([]);
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await until('the successor relay to be started', () => harness.relays.length === 2);
    await quiet();
    expect(harness.relays).toHaveLength(2);
    expect(harness.unendedAtStart).toEqual([0, 0]);
    harness.relays[1]?.start({ kind: 'started' });
    await quiet();
    expect(messagesOf(opener, 'created')).toEqual([
      { op: 'created', terminalId: 'terminal-1', existing: false },
      { op: 'created', terminalId: 'terminal-2', existing: false },
    ]);
    expect(messagesOf(viewer, 'created')).toEqual([{ op: 'created', terminalId: 'terminal-2', existing: true }]);
  });
});
