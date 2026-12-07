import { describe, expect, it } from 'vitest';
import { afterMicrotasks } from '@momonga/testkit';
import { RELAY_MAX_FRAME_BYTES, TERMINAL_PROTOCOL_VERSION, TerminalHostClosedError, TerminalHostProtocolError, TerminalHostRequestError, connectTerminalHost, createMessageReader, encodeFrame, encodeMessage } from '@momonga/terminal';
import type { AttachmentMessage, ClientPorts, CreateRequest, ClientSocket, ClientSocketEvents, TerminalHostClient, TerminalMessage } from '@momonga/terminal';

const SOCKET = '/run/terminal-host-v1.sock';
const CAPABILITY = 'capability-of-the-test';
const HOST_VERSION = '0.0.0-client-test';
const CREATE: CreateRequest = { sessionId: 's-1', file: '/bin/sh', args: ['-l'], cwd: '/work', env: {}, cols: 80, rows: 24 };
const ATTACH = { terminalId: 't-1', cols: 80, rows: 24, take: 'always' } as const;

type FakeHost = {
  ports: ClientPorts;
  sent(): TerminalMessage[];
  sentBytes(): Array<Uint8Array | undefined>;
  answer(message: TerminalMessage, bytes?: Uint8Array): void;
  push(chunk: Uint8Array): void;
  closeSocket(): void;
  socketClosed(): boolean;
  setUnsent(bytes: number): void;
  dialed(): boolean;
};

const fakeHost = (): FakeHost => {
  const reader = createMessageReader(RELAY_MAX_FRAME_BYTES);
  const sent: Array<{ message: TerminalMessage; bytes: Uint8Array | undefined }> = [];
  let events: ClientSocketEvents | undefined;
  let closed = false;
  let unsent = 0;
  const own = (): ClientSocketEvents => {
    if (events === undefined) throw new Error('no client dialed the fake host');
    return events;
  };
  const socket: ClientSocket = {
    write: (bytes) => {
      for (const { message, bytes: carried } of reader.push(bytes)) sent.push({ message, bytes: carried });
    },
    unsentBytes: () => unsent,
    close: () => {
      closed = true;
    },
  };
  return {
    ports: {
      dial: async (socketPath, _signal, given) => {
        expect(socketPath).toBe(SOCKET);
        events = given;
        return socket;
      },
    },
    sent: () => sent.map(({ message }) => message),
    sentBytes: () => sent.map(({ bytes }) => bytes),
    answer: (message, bytes) => own().data(encodeMessage(message, bytes)),
    push: (chunk) => own().data(chunk),
    closeSocket: () => own().closed(undefined),
    socketClosed: () => closed,
    setUnsent: (bytes) => {
      unsent = bytes;
    },
    dialed: () => events !== undefined,
  };
};

const HELLO_ANSWER = { op: 'hello', protocol: TERMINAL_PROTOCOL_VERSION, version: HOST_VERSION } as const satisfies TerminalMessage;

const greeted = async (host: FakeHost): Promise<TerminalHostClient> => {
  const connecting = connectTerminalHost(host.ports, { socketPath: SOCKET, capability: CAPABILITY }, new AbortController().signal);
  await afterMicrotasks();
  host.answer(HELLO_ANSWER);
  return connecting;
};

type Owned = { messages: Array<[AttachmentMessage['op'], string | undefined]>; closes: TerminalHostClosedError[]; order: string[] };

const ownerOf = (): Owned & { onMessage(message: AttachmentMessage, bytes: Uint8Array | undefined): void; onClose(error: TerminalHostClosedError): void } => {
  const owned: Owned = { messages: [], closes: [], order: [] };
  return {
    ...owned,
    onMessage: (message, bytes) => {
      owned.messages.push([message.op, bytes === undefined ? undefined : new TextDecoder().decode(bytes)]);
      owned.order.push(message.op);
    },
    onClose: (error) => {
      owned.closes.push(error);
      owned.order.push('close');
    },
  };
};

type Outcome<T> = { kind: 'resolved'; value: T } | { kind: 'rejected'; error: unknown } | { kind: 'pending' };

const tracked = <T>(promise: Promise<T>): (() => Outcome<T>) => {
  let outcome: Outcome<T> = { kind: 'pending' };
  promise.then(
    (value) => {
      outcome = { kind: 'resolved', value };
    },
    (error: unknown) => {
      outcome = { kind: 'rejected', error };
    },
  );
  return () => outcome;
};

const settledOf = async <T>(promise: Promise<T>): Promise<{ kind: 'resolved'; value: T } | { kind: 'rejected'; error: unknown } | { kind: 'pending' }> => {
  let outcome: { kind: 'resolved'; value: T } | { kind: 'rejected'; error: unknown } | { kind: 'pending' } = { kind: 'pending' };
  promise.then(
    (value) => {
      outcome = { kind: 'resolved', value };
    },
    (error: unknown) => {
      outcome = { kind: 'rejected', error };
    },
  );
  await afterMicrotasks();
  return outcome;
};

describe('connectTerminalHost: greeting', () => {
  it('hello answer while greeting: ready, with the host version known', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    expect(host.sent()).toEqual([{ op: 'hello', protocol: TERMINAL_PROTOCOL_VERSION, capability: CAPABILITY }]);
    expect(client.version).toBe(HOST_VERSION);
  });

  it('caller signal aborts while greeting: closes and rejects', async () => {
    const host = fakeHost();
    const controller = new AbortController();
    const connecting = tracked(connectTerminalHost(host.ports, { socketPath: SOCKET, capability: CAPABILITY }, controller.signal));
    await afterMicrotasks();
    const reason = new Error('the caller gave up');
    controller.abort(reason);
    await afterMicrotasks();
    expect(connecting()).toEqual({ kind: 'rejected', error: reason });
    expect(host.socketClosed()).toBe(true);
  });

  it('an answer of the wrong kind while greeting: closes and rejects', async () => {
    const host = fakeHost();
    const connecting = tracked(connectTerminalHost(host.ports, { socketPath: SOCKET, capability: CAPABILITY }, new AbortController().signal));
    await afterMicrotasks();
    host.answer({ op: 'stopping' });
    await afterMicrotasks();
    expect(connecting()).toEqual({ kind: 'rejected', error: expect.any(TerminalHostProtocolError) });
    expect(host.socketClosed()).toBe(true);
  });

  it('a frame the reader refuses while greeting: closes and rejects', async () => {
    const host = fakeHost();
    const connecting = tracked(connectTerminalHost(host.ports, { socketPath: SOCKET, capability: CAPABILITY }, new AbortController().signal));
    await afterMicrotasks();
    host.push(encodeFrame(9, new Uint8Array(1)));
    await afterMicrotasks();
    expect(connecting()).toEqual({ kind: 'rejected', error: expect.any(TerminalHostProtocolError) });
    expect(host.socketClosed()).toBe(true);
  });

  it('socket closes while greeting: rejects', async () => {
    const host = fakeHost();
    const connecting = tracked(connectTerminalHost(host.ports, { socketPath: SOCKET, capability: CAPABILITY }, new AbortController().signal));
    await afterMicrotasks();
    host.closeSocket();
    await afterMicrotasks();
    expect(connecting()).toEqual({ kind: 'rejected', error: expect.any(TerminalHostClosedError) });
    expect((connecting() as { error: unknown }).error).not.toBeInstanceOf(TerminalHostProtocolError);
  });
});

describe('connectTerminalHost: ready', () => {
  it('request while ready: sent when every earlier one is answered', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const signal = new AbortController().signal;
    const listed = client.list(signal);
    const created = client.create(CREATE, signal);
    await afterMicrotasks();
    expect(host.sent().map(({ op }) => op)).toEqual(['hello', 'list']);
    host.answer({ op: 'terminals', terminals: [] });
    expect(await listed).toEqual([]);
    expect(host.sent().map(({ op }) => op)).toEqual(['hello', 'list', 'create']);
    host.answer({ op: 'created', terminalId: 't-1', existing: false });
    expect(await created).toEqual({ kind: 'created', terminalId: 't-1', existing: false });
  });

  it('caller signal aborts a request not yet sent: removed from the line', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const listed = client.list(new AbortController().signal);
    const controller = new AbortController();
    const closing = settledOf(client.close('t-1', controller.signal));
    const stopping = client.stop(new AbortController().signal);
    controller.abort(new Error('aborted close'));
    expect(await closing).toEqual({ kind: 'rejected', error: new Error('aborted close') });
    host.answer({ op: 'terminals', terminals: [] });
    await listed;
    expect(host.sent().map(({ op }) => op)).toEqual(['hello', 'list', 'stop']);
    host.answer({ op: 'stopping' });
    await expect(stopping).resolves.toBeUndefined();
  });

  it('caller signal aborts a sent request: its answer is read and discarded, the next request waits for it', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const controller = new AbortController();
    const listed = settledOf(client.list(controller.signal));
    const created = client.create(CREATE, new AbortController().signal);
    controller.abort(new Error('aborted list'));
    expect(await listed).toEqual({ kind: 'rejected', error: new Error('aborted list') });
    expect(host.sent().map(({ op }) => op)).toEqual(['hello', 'list']);
    host.answer({ op: 'terminals', terminals: [] });
    expect(host.sent().map(({ op }) => op)).toEqual(['hello', 'list', 'create']);
    host.answer({ op: 'created', terminalId: 't-2', existing: true });
    expect(await created).toEqual({ kind: 'created', terminalId: 't-2', existing: true });
  });

  it('hello answer while ready: a second hello is a protocol error that closes', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const listed = settledOf(client.list(new AbortController().signal));
    host.answer(HELLO_ANSWER);
    expect(await listed).toEqual({ kind: 'rejected', error: expect.any(TerminalHostProtocolError) });
    expect(host.socketClosed()).toBe(true);
  });

  it('an answer of the wrong kind while ready: closes, every pending request rejected', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const signal = new AbortController().signal;
    const listed = settledOf(client.list(signal));
    const created = settledOf(client.create(CREATE, signal));
    host.answer({ op: 'closed' });
    expect([await listed, await created]).toEqual([
      { kind: 'rejected', error: expect.any(TerminalHostProtocolError) },
      { kind: 'rejected', error: expect.any(TerminalHostProtocolError) },
    ]);
    expect(host.socketClosed()).toBe(true);
  });

  it('a frame the reader refuses while ready: closes, every pending request rejected', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const listed = settledOf(client.list(new AbortController().signal));
    host.push(encodeFrame(1, new TextEncoder().encode('not json')));
    expect(await listed).toEqual({ kind: 'rejected', error: expect.any(TerminalHostProtocolError) });
    expect(host.socketClosed()).toBe(true);
  });

  it('an error answer while ready: that request rejected with TerminalHostRequestError; create answered kind error', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const signal = new AbortController().signal;
    const listed = settledOf(client.list(signal));
    host.answer({ op: 'error', cause: 'no list today' });
    const outcome = await listed;
    expect(outcome).toEqual({ kind: 'rejected', error: expect.any(TerminalHostRequestError) });
    expect(outcome.kind === 'rejected' && outcome.error instanceof TerminalHostRequestError ? outcome.error.hostCause : undefined).toBe('no list today');
    const created = client.create(CREATE, signal);
    host.answer({ op: 'error', cause: 'the relay could not be spawned' });
    expect(await created).toEqual({ kind: 'error', cause: 'the relay could not be spawned' });
    const closing = client.close('t-1', signal);
    host.answer({ op: 'closed' });
    await expect(closing).resolves.toBeUndefined();
  });

  it('socket closes while ready: every pending and later request rejected', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const signal = new AbortController().signal;
    const listed = settledOf(client.list(signal));
    const stopping = settledOf(client.stop(signal));
    host.closeSocket();
    expect([await listed, await stopping]).toEqual([
      { kind: 'rejected', error: expect.any(TerminalHostClosedError) },
      { kind: 'rejected', error: expect.any(TerminalHostClosedError) },
    ]);
    expect(await settledOf(client.list(signal))).toEqual({ kind: 'rejected', error: expect.any(TerminalHostClosedError) });
  });

  it('dispose while ready: closes, pending rejected', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const listed = settledOf(client.list(new AbortController().signal));
    client.dispose();
    expect(await listed).toEqual({ kind: 'rejected', error: expect.any(TerminalHostClosedError) });
    expect(host.socketClosed()).toBe(true);
  });

  it('a reader frame of RELAY_MAX_FRAME_BYTES is read and one byte more is refused', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const owner = ownerOf();
    client.attach(ATTACH, owner);
    host.answer({ op: 'output' }, new Uint8Array(RELAY_MAX_FRAME_BYTES).fill(65));
    expect(owner.messages.map(([op, text]) => [op, text?.length])).toEqual([['output', RELAY_MAX_FRAME_BYTES]]);
    host.answer({ op: 'output' }, new Uint8Array(RELAY_MAX_FRAME_BYTES + 1));
    expect(owner.closes).toEqual([expect.any(TerminalHostProtocolError)]);
  });
});

describe('connectTerminalHost: attached', () => {
  it('attach delivers attached, snapshot, output, size, control, title and ended to its owner in order and sends input, resize and take', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const owner = ownerOf();
    const attachment = client.attach(ATTACH, owner);
    attachment.input(new TextEncoder().encode('ls\r'));
    attachment.resize(100, 30);
    attachment.take(90, 20);
    expect(host.sent().slice(1)).toEqual([{ op: 'attach', ...ATTACH }, { op: 'input' }, { op: 'resize', cols: 100, rows: 30 }, { op: 'take', cols: 90, rows: 20 }]);
    expect(new TextDecoder().decode(host.sentBytes()[2])).toBe('ls\r');
    const text = new TextEncoder();
    host.answer({ op: 'attached', cols: 80, rows: 24, controller: true, title: '', mouseEncoding: 'x10', cursorVisible: true });
    host.answer({ op: 'snapshot' }, text.encode('screen'));
    host.answer({ op: 'output' }, text.encode('more'));
    host.answer({ op: 'size', cols: 100, rows: 30 });
    host.answer({ op: 'control', controller: false });
    host.answer({ op: 'title', title: 'sh' });
    host.answer({ op: 'ended', reason: 'exit', code: 0, signal: null });
    expect(owner.messages).toEqual([
      ['attached', undefined],
      ['snapshot', 'screen'],
      ['output', 'more'],
      ['size', undefined],
      ['control', undefined],
      ['title', undefined],
      ['ended', undefined],
    ]);
    expect(owner.closes).toEqual([]);
  });

  it('request while attached: rejected, an attachment carries no requests', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    client.attach(ATTACH, ownerOf());
    const listed = await settledOf(client.list(new AbortController().signal));
    expect(listed.kind).toBe('rejected');
    expect(host.sent().map(({ op }) => op)).toEqual(['hello', 'attach']);
  });

  it('hello answer while attached: a second hello closes, the owner told through onClose', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const owner = ownerOf();
    client.attach(ATTACH, owner);
    host.answer(HELLO_ANSWER);
    expect(owner.closes).toEqual([expect.any(TerminalHostProtocolError)]);
    expect(host.socketClosed()).toBe(true);
  });

  it('an answer of the wrong kind while attached: closes, the owner told through onClose', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const owner = ownerOf();
    client.attach(ATTACH, owner);
    host.answer({ op: 'terminals', terminals: [] });
    expect(owner.closes).toEqual([expect.any(TerminalHostProtocolError)]);
    expect(host.socketClosed()).toBe(true);
  });

  it('a frame the reader refuses while attached: closes, the owner told through onClose', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const owner = ownerOf();
    client.attach(ATTACH, owner);
    host.push(encodeFrame(2, new Uint8Array(3)));
    expect(owner.closes).toEqual([expect.any(TerminalHostProtocolError)]);
    expect(host.socketClosed()).toBe(true);
  });

  it('an error answer while attached: delivered to the owner as a message', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const owner = ownerOf();
    client.attach(ATTACH, owner);
    host.answer({ op: 'error', cause: 'the terminal t-1 is not held by this host' });
    expect(owner.messages).toEqual([['error', undefined]]);
    expect(owner.closes).toEqual([]);
  });

  it('socket closes while attached: the owner onClose, after the messages already received', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const owner = ownerOf();
    client.attach(ATTACH, owner);
    host.push(new Uint8Array([...encodeMessage({ op: 'attached', cols: 80, rows: 24, controller: true, title: '', mouseEncoding: 'sgr', cursorVisible: true }), ...encodeMessage({ op: 'ended', reason: 'host-stopped' })]));
    host.closeSocket();
    expect(owner.order).toEqual(['attached', 'ended', 'close']);
  });

  it('dispose while attached: closes, the owner onClose', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const owner = ownerOf();
    client.attach(ATTACH, owner);
    client.dispose();
    expect(owner.closes).toEqual([expect.any(TerminalHostClosedError)]);
    expect(host.socketClosed()).toBe(true);
  });

  it('owner sends input while attached: written, unsentBytes lets the owner bound what it queues', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const attachment = client.attach(ATTACH, ownerOf());
    attachment.input(new Uint8Array([1, 2, 3]));
    expect(host.sentBytes()[2]).toEqual(new Uint8Array([1, 2, 3]));
    host.setUnsent(4096);
    expect(attachment.unsentBytes()).toBe(4096);
  });
});

describe('connectTerminalHost: input longer than one frame', () => {
  it('owner sends input of RELAY_MAX_FRAME_BYTES + 12 bytes: two ordered input messages whose bytes concatenate to it, no frame refused', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const owner = ownerOf();
    const attachment = client.attach(ATTACH, owner);
    const bytes = new Uint8Array(RELAY_MAX_FRAME_BYTES + 12);
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = index % 251;
    attachment.input(bytes);
    const inputs = host.sent().flatMap((message, index) => (message.op === 'input' ? [host.sentBytes()[index]] : []));
    expect(inputs.map((carried) => carried?.length)).toEqual([RELAY_MAX_FRAME_BYTES, 12]);
    const joined = new Uint8Array(bytes.length);
    let at = 0;
    for (const carried of inputs) {
      if (carried === undefined) throw new Error('an input message carried no bytes');
      joined.set(carried, at);
      at += carried.length;
    }
    expect(Buffer.compare(joined, bytes)).toBe(0);
    expect(host.socketClosed()).toBe(false);
    expect(owner.closes).toEqual([]);
  });

  it('owner sends input of three frames and one byte: four ordered input messages, each at most one frame', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const attachment = client.attach(ATTACH, ownerOf());
    attachment.input(new Uint8Array(RELAY_MAX_FRAME_BYTES * 3 + 1).fill(7));
    const sizes = host.sent().flatMap((message, index) => (message.op === 'input' ? [host.sentBytes()[index]?.length] : []));
    expect(sizes).toEqual([RELAY_MAX_FRAME_BYTES, RELAY_MAX_FRAME_BYTES, RELAY_MAX_FRAME_BYTES, 1]);
  });

  it('owner sends input of exactly RELAY_MAX_FRAME_BYTES, or none: one input message', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const attachment = client.attach(ATTACH, ownerOf());
    attachment.input(new Uint8Array(RELAY_MAX_FRAME_BYTES));
    attachment.input(new Uint8Array(0));
    const sizes = host.sent().flatMap((message, index) => (message.op === 'input' ? [host.sentBytes()[index]?.length] : []));
    expect(sizes).toEqual([RELAY_MAX_FRAME_BYTES, 0]);
  });
});

describe('connectTerminalHost: attach and ended', () => {
  it('attach while ready: sent in its turn behind every earlier request, its input, resize and take follow it', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const listed = client.list(new AbortController().signal);
    const attachment = client.attach(ATTACH, ownerOf());
    attachment.input(new Uint8Array([5]));
    attachment.resize(90, 30);
    expect(host.sent().map(({ op }) => op)).toEqual(['hello', 'list']);
    host.answer({ op: 'terminals', terminals: [] });
    expect(await listed).toEqual([]);
    expect(host.sent().map(({ op }) => op)).toEqual(['hello', 'list', 'attach', 'input', 'resize']);
  });

  it('attach while attached: rejected', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    client.attach(ATTACH, ownerOf());
    expect(() => client.attach(ATTACH, ownerOf())).toThrow(Error);
    expect(host.sent().map(({ op }) => op)).toEqual(['hello', 'attach']);
  });

  it('attach while closed: rejected, TerminalHostClosedError', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    client.dispose();
    expect(() => client.attach(ATTACH, ownerOf())).toThrow(TerminalHostClosedError);
  });

  it('ended received while attached: delivered; the attachment carries nothing more', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const owner = ownerOf();
    const attachment = client.attach(ATTACH, owner);
    host.answer({ op: 'ended', reason: 'too-slow' });
    expect(owner.messages).toEqual([['ended', undefined]]);
    const before = host.sent().length;
    attachment.input(new Uint8Array([1]));
    attachment.resize(10, 10);
    attachment.take(10, 10);
    expect(host.sent()).toHaveLength(before);
    expect(owner.closes).toEqual([]);
  });
});

describe('connectTerminalHost: closed', () => {
  it('request while closed: rejected with TerminalHostClosedError', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    client.dispose();
    expect(await settledOf(client.create(CREATE, new AbortController().signal))).toEqual({ kind: 'rejected', error: expect.any(TerminalHostClosedError) });
  });

  it('dispose while closed: nothing', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const owner = ownerOf();
    client.attach(ATTACH, owner);
    client.dispose();
    client.dispose();
    host.closeSocket();
    expect(owner.closes).toHaveLength(1);
  });

  it('owner sends input while closed: ignored', async () => {
    const host = fakeHost();
    const client = await greeted(host);
    const attachment = client.attach(ATTACH, ownerOf());
    client.dispose();
    const before = host.sent().length;
    attachment.input(new Uint8Array([1]));
    attachment.resize(10, 10);
    attachment.take(10, 10);
    expect(host.sent()).toHaveLength(before);
  });
});
