import { describe, expect, it } from 'vitest';
import { TERMINAL_PROTOCOL_VERSION, TerminalWireError, createMessageReader, encodeMessage } from '@momonga/terminal';
import type { TerminalMessage } from '@momonga/terminal';

const MAX = 1_048_576;

const frame = (type: number, payload: Uint8Array): Uint8Array => {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, payload.length, false);
  out.set(payload, 5);
  return out;
};

const jsonFrame = (value: unknown): Uint8Array => frame(1, new TextEncoder().encode(JSON.stringify(value)));

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

const TERMINAL_ID = '01890a5d-ac96-774b-bcce-b302099a8057';
const SESSION_ID = 'session-1';

const WITHOUT_BYTES: ReadonlyArray<TerminalMessage> = [
  { op: 'hello', protocol: 1, capability: 'person-capability' },
  { op: 'hello', protocol: 1, version: '1.2.3' },
  { op: 'create', sessionId: SESSION_ID, file: '/bin/sh', args: ['-l'], cwd: '/work', env: { TERM: 'xterm-256color' }, cols: 80, rows: 24 },
  { op: 'created', terminalId: TERMINAL_ID, existing: false },
  { op: 'created', terminalId: TERMINAL_ID, existing: true },
  { op: 'error', cause: 'the relay could not start' },
  { op: 'list' },
  { op: 'terminals', terminals: [{ terminalId: TERMINAL_ID, sessionId: SESSION_ID, cols: 80, rows: 24, title: 'vim' }] },
  { op: 'terminals', terminals: [] },
  { op: 'close', terminalId: TERMINAL_ID },
  { op: 'closed' },
  { op: 'stop' },
  { op: 'stopping' },
  { op: 'attach', terminalId: TERMINAL_ID, cols: 100, rows: 30, take: 'always' },
  { op: 'attach', terminalId: TERMINAL_ID, cols: 100, rows: 30, take: 'if-free' },
  { op: 'attached', cols: 100, rows: 30, controller: true, title: 'sh', mouseEncoding: 'sgr', cursorVisible: true },
  { op: 'attached', cols: 100, rows: 30, controller: false, title: '', mouseEncoding: 'x10', cursorVisible: false },
  { op: 'resize', cols: 120, rows: 40 },
  { op: 'take', cols: 120, rows: 40 },
  { op: 'size', cols: 120, rows: 40 },
  { op: 'control', controller: false },
  { op: 'title', title: 'htop' },
  { op: 'ended', reason: 'exit', code: 3, signal: null },
  { op: 'ended', reason: 'exit', code: null, signal: 'SIGHUP' },
  { op: 'ended', reason: 'host-stopped' },
  { op: 'ended', reason: 'too-slow' },
  { op: 'ended', reason: 'failed', cause: 'the relay ended with SIGKILL before the program\'s exit' },
];

const WITH_BYTES: ReadonlyArray<TerminalMessage> = [{ op: 'input' }, { op: 'snapshot' }, { op: 'output' }];

describe('the host wire: JSON message frames, each followed by a bytes frame where the op carries bytes', () => {
  it('speaks protocol version 1', () => {
    expect(TERMINAL_PROTOCOL_VERSION).toBe(1);
  });

  it('encodes a failed end with its keys in order', () => {
    expect(new TextDecoder().decode(encodeMessage({ op: 'ended', reason: 'failed', cause: 'c' }).subarray(5))).toBe('{"op":"ended","reason":"failed","cause":"c"}');
  });

  it('encodes a message as one type-1 frame of its JSON', () => {
    const payload = new TextEncoder().encode('{"op":"stop"}');
    expect([...encodeMessage({ op: 'stop' })]).toEqual([1, 0, 0, 0, payload.length, ...payload]);
  });

  it('encodes a message that carries bytes as its JSON frame followed by a type-2 frame of the bytes', () => {
    const payload = new TextEncoder().encode('{"op":"input"}');
    expect([...encodeMessage({ op: 'input' }, Uint8Array.from([104, 105]))]).toEqual([1, 0, 0, 0, payload.length, ...payload, 2, 0, 0, 0, 2, 104, 105]);
  });

  it.each(WITHOUT_BYTES.map((message) => [JSON.stringify(message), message] as const))('round-trips %s', (_name, message) => {
    expect(createMessageReader(MAX).push(encodeMessage(message))).toEqual([{ message }]);
  });

  it.each(WITH_BYTES.map((message) => [message.op, message] as const))('round-trips %s with its bytes', (_name, message) => {
    const received = createMessageReader(MAX).push(encodeMessage(message, Uint8Array.from([0, 27, 255])));
    expect(received).toHaveLength(1);
    expect(received[0]?.message).toEqual(message);
    expect([...(received[0]?.bytes ?? [])]).toEqual([0, 27, 255]);
  });

  it('keeps empty bytes as empty bytes', () => {
    const received = createMessageReader(MAX).push(encodeMessage({ op: 'output' }, new Uint8Array(0)));
    expect(received).toHaveLength(1);
    expect([...(received[0]?.bytes ?? [1])]).toEqual([]);
  });

  it('holds a message that carries bytes until its bytes frame arrives', () => {
    const reader = createMessageReader(MAX);
    const [head, tail] = [encodeMessage({ op: 'output' }), frame(2, Uint8Array.from([7]))];
    expect(reader.push(head)).toEqual([]);
    const received = reader.push(tail);
    expect(received.map((item) => item.message)).toEqual([{ op: 'output' }]);
    expect([...(received[0]?.bytes ?? [])]).toEqual([7]);
  });

  it('reads many messages from one chunk and the same messages split at every byte', () => {
    const stream = concat(encodeMessage({ op: 'size', cols: 9, rows: 8 }), encodeMessage({ op: 'output' }, Uint8Array.from([65, 66])), encodeMessage({ op: 'title', title: 't' }));
    const summary = (items: ReadonlyArray<{ message: TerminalMessage; bytes?: Uint8Array }>) => items.map((item) => ({ message: item.message, bytes: item.bytes === undefined ? undefined : [...item.bytes] }));
    const expected = [
      { message: { op: 'size', cols: 9, rows: 8 }, bytes: undefined },
      { message: { op: 'output' }, bytes: [65, 66] },
      { message: { op: 'title', title: 't' }, bytes: undefined },
    ];
    expect(summary(createMessageReader(MAX).push(stream))).toEqual(expected);
    const reader = createMessageReader(MAX);
    expect(summary([...stream].flatMap((value) => reader.push(Uint8Array.from([value]))))).toEqual(expected);
  });

  it.each([
    ['malformed JSON', frame(1, new TextEncoder().encode('{"op":'))],
    ['a JSON value that is not an object', jsonFrame(['list'])],
    ['an unknown op', jsonFrame({ op: 'format-disk' })],
    ['a message with no op', jsonFrame({ terminalId: TERMINAL_ID })],
    ['create without sessionId', jsonFrame({ op: 'create', file: '/bin/sh', args: [], cwd: '/', env: {}, cols: 80, rows: 24 })],
    ['create with cols as a string', jsonFrame({ op: 'create', sessionId: SESSION_ID, file: '/bin/sh', args: [], cwd: '/', env: {}, cols: '80', rows: 24 })],
    ['create with args that are not strings', jsonFrame({ op: 'create', sessionId: SESSION_ID, file: '/bin/sh', args: [1], cwd: '/', env: {}, cols: 80, rows: 24 })],
    ['create with env values that are not strings', jsonFrame({ op: 'create', sessionId: SESSION_ID, file: '/bin/sh', args: [], cwd: '/', env: { A: 1 }, cols: 80, rows: 24 })],
    ['attach with an unknown take', jsonFrame({ op: 'attach', terminalId: TERMINAL_ID, cols: 80, rows: 24, take: 'sometimes' })],
    ['resize without rows', jsonFrame({ op: 'resize', cols: 80 })],
    ['control with a string controller', jsonFrame({ op: 'control', controller: 'yes' })],
    ['ended failed without a cause', jsonFrame({ op: 'ended', reason: 'failed' })],
    ['ended failed with a cause that is not a string', jsonFrame({ op: 'ended', reason: 'failed', cause: 7 })],
    ['ended with an unknown reason', jsonFrame({ op: 'ended', reason: 'bored' })],
    ['ended exit with neither code nor signal', jsonFrame({ op: 'ended', reason: 'exit', code: null, signal: null })],
    ['ended exit with both code and signal', jsonFrame({ op: 'ended', reason: 'exit', code: 0, signal: 'SIGHUP' })],
    ['attached with an unknown mouse encoding', jsonFrame({ op: 'attached', cols: 80, rows: 24, controller: true, title: '', mouseEncoding: 'morse', cursorVisible: true })],
    ['attached without cursorVisible', jsonFrame({ op: 'attached', cols: 80, rows: 24, controller: true, title: '', mouseEncoding: 'x10' })],
    ['attached with a string cursorVisible', jsonFrame({ op: 'attached', cols: 80, rows: 24, controller: true, title: '', mouseEncoding: 'x10', cursorVisible: 'true' })],
    ['hello with a string protocol', jsonFrame({ op: 'hello', protocol: '1', capability: 'c' })],
    ['a bytes frame first', frame(2, Uint8Array.from([1]))],
    ['a bytes frame after a message that takes none', concat(jsonFrame({ op: 'list' }), frame(2, Uint8Array.from([1])))],
    ['a second bytes frame', concat(jsonFrame({ op: 'output' }), frame(2, Uint8Array.from([1])), frame(2, Uint8Array.from([2])))],
    ['a frame of an unknown type', frame(3, Uint8Array.from([1]))],
  ])('refuses %s with TerminalWireError', (_name, chunk) => {
    expect(() => createMessageReader(MAX).push(chunk)).toThrow(TerminalWireError);
  });

  const SIZED: ReadonlyArray<readonly [string, (cols: number, rows: number) => unknown]> = [
    ['create', (cols, rows) => ({ op: 'create', sessionId: SESSION_ID, file: '/bin/sh', args: [], cwd: '/', env: {}, cols, rows })],
    ['attach', (cols, rows) => ({ op: 'attach', terminalId: TERMINAL_ID, cols, rows, take: 'always' })],
    ['attached', (cols, rows) => ({ op: 'attached', cols, rows, controller: true, title: '', mouseEncoding: 'x10', cursorVisible: true })],
    ['resize', (cols, rows) => ({ op: 'resize', cols, rows })],
    ['take', (cols, rows) => ({ op: 'take', cols, rows })],
    ['size', (cols, rows) => ({ op: 'size', cols, rows })],
    ['terminals', (cols, rows) => ({ op: 'terminals', terminals: [{ terminalId: TERMINAL_ID, sessionId: SESSION_ID, cols, rows, title: '' }] })],
  ];

  it.each(SIZED.flatMap(([op, make]) => [0, 65_536, 70_000].flatMap((bad) => [[op, 'cols', bad, make(bad, 24)] as const, [op, 'rows', bad, make(80, bad)] as const])))('refuses %s with %s of %i', (_op, _field, _bad, message) => {
    expect(() => createMessageReader(MAX).push(jsonFrame(message))).toThrow(TerminalWireError);
  });

  it.each(SIZED.flatMap(([op, make]) => [[op, make(1, 1)] as const, [op, make(65_535, 65_535)] as const]))('accepts %s at the edges of 1..65535', (_op, message) => {
    expect(createMessageReader(MAX).push(jsonFrame(message))).toHaveLength(1);
  });

  it('refuses a frame longer than its maximum with TerminalWireError, from the header alone', () => {
    const header = Uint8Array.from([1, 0, 0, 0, 65]);
    expect(() => createMessageReader(64).push(header)).toThrow(TerminalWireError);
  });
});
