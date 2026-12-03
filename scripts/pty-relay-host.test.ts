import { execFileSync, spawn } from '@momonga/testkit/child-process';
import type { ChildProcess } from '@momonga/testkit/child-process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SANDBOX_KILL_GRACE_MS } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, createTempDir, hostBuiltPtyRelay, killGroupsForCleanup, pollUntil } from '@momonga/testkit';
import { UNBOUNDED_BUILD_WAIT_MS } from './support/build-wait.ts';
import { createTempRoot, removeTempRoot } from './support/temp.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const WAIT_MS = 20_000;
const MARGIN_MS = 3000;
const FRAME_DATA = 1;
const FRAME_RESIZE = 2;
const FRAME_HANGUP = 3;
const FRAME_EXIT = 2;
const HEADER_BYTES = 5;
const FRAME_MAX_BYTES = 1_048_576;
const SIGHUP_NUMBER = 1;
const SIGKILL_NUMBER = 9;

type Frame = { type: number; payload: Buffer };
type ExitFrame = { code: number; signal: number };
type Relay = {
  proc: ChildProcess;
  frames: Frame[];
  output: () => string;
  stderr: () => string;
  exitFrame: () => ExitFrame | undefined;
  ended: () => { code: number | null; signal: NodeJS.Signals | null } | undefined;
  send: (bytes: Buffer) => void;
  control: (bytes: Buffer) => void;
};

const frameOf = (type: number, payload: Buffer = Buffer.alloc(0)): Buffer => {
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt8(type, 0);
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
};

const dataFrame = (text: string): Buffer => frameOf(FRAME_DATA, Buffer.from(text, 'utf8'));

const resizeFrame = (cols: number, rows: number): Buffer => {
  const payload = Buffer.alloc(4);
  payload.writeUInt16BE(cols, 0);
  payload.writeUInt16BE(rows, 2);
  return frameOf(FRAME_RESIZE, payload);
};

const frameDecoder = (onFrame: (frame: Frame) => void): ((chunk: Buffer) => void) => {
  let pending = Buffer.alloc(0);
  return (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= HEADER_BYTES) {
      const length = pending.readUInt32BE(1);
      if (pending.length < HEADER_BYTES + length) return;
      onFrame({ type: pending.readUInt8(0), payload: Buffer.from(pending.subarray(HEADER_BYTES, HEADER_BYTES + length)) });
      pending = pending.subarray(HEADER_BYTES + length);
    }
  };
};

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
};

describe('the terminal relay, compiled on this host, runs a program on a terminal and speaks frames', () => {
  const relayBinary = hostBuiltPtyRelay();
  let root = '';
  let started: Relay[] = [];
  let childGroups: number[] = [];

  beforeAll(() => {
    root = fs.realpathSync(createTempRoot());
    relayBinary();
  }, UNBOUNDED_BUILD_WAIT_MS);

  afterAll(async () => {
    await removeTempRoot(root);
  });

  afterEach(async () => {
    try {
      await killGroupsForCleanup([...started.map((relay) => relay.proc.pid as number), ...childGroups]);
    } finally {
      started = [];
      childGroups = [];
    }
  });

  const start = (args: readonly string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; extraStdio?: ReadonlyArray<number | 'pipe'>; launcher?: readonly string[] } = {}): Relay => {
    const launcher = options.launcher ?? [];
    const proc = spawn(launcher[0] ?? relayBinary(), [...launcher.slice(1), ...(launcher.length > 0 ? [relayBinary()] : []), ...args], { cwd: options.cwd ?? root, env: options.env ?? { PATH: '/usr/bin:/bin', HOME: root }, stdio: ['pipe', 'pipe', 'pipe', 'pipe', ...(options.extraStdio ?? [])], detached: true });
    const frames: Frame[] = [];
    let stderr = '';
    proc.stdout?.on('data', frameDecoder((frame) => frames.push(frame)));
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    proc.stdin?.on('error', () => undefined);
    (proc.stdio[3] as NodeJS.WritableStream | null)?.on('error', () => undefined);
    let ending: { code: number | null; signal: NodeJS.Signals | null } | undefined;
    proc.on('close', (code, signal) => {
      ending = { code, signal };
    });
    const relay: Relay = {
      proc,
      frames,
      output: () => Buffer.concat(frames.filter((frame) => frame.type === FRAME_DATA).map((frame) => frame.payload)).toString('utf8'),
      stderr: () => stderr,
      exitFrame: () => {
        const exit = frames.find((frame) => frame.type === FRAME_EXIT);
        return exit === undefined ? undefined : { code: exit.payload.readInt32BE(0), signal: exit.payload.readInt32BE(4) };
      },
      ended: () => ending,
      send: (bytes) => {
        proc.stdin?.write(bytes);
      },
      control: (bytes) => {
        (proc.stdio[3] as NodeJS.WritableStream | null)?.write(bytes);
      },
    };
    started.push(relay);
    return relay;
  };

  const sh = (script: string, size: readonly [number, number] = [80, 24], options: { cwd?: string; env?: NodeJS.ProcessEnv; extraStdio?: ReadonlyArray<number | 'pipe'> } = {}): Relay => start([String(size[0]), String(size[1]), '/bin/sh', '-c', script], options);

  const outputMatching = async (relay: Relay, pattern: RegExp, what: string): Promise<RegExpMatchArray> => {
    await pollUntil(() => pattern.test(relay.output()), { description: what, boundMs: WAIT_MS });
    return relay.output().match(pattern) as RegExpMatchArray;
  };

  const exitedWithin = async (relay: Relay, boundMs: number, what: string): Promise<{ code: number | null; signal: NodeJS.Signals | null }> => {
    await pollUntil(() => relay.ended() !== undefined, { description: what, boundMs });
    return relay.ended() as { code: number | null; signal: NodeJS.Signals | null };
  };

  const childPidOf = async (relay: Relay): Promise<number> => {
    const match = await outputMatching(relay, /pid=(\d+)\r?\n/, 'the child printed its pid');
    const pid = Number(match[1]);
    childGroups.push(pid);
    return pid;
  };

  it('gives the child a terminal of the asked size, relays its output, then sends its exit code and exits 0', async () => {
    const relay = sh('tty; stty size; printf ok; exit 3');
    expect(await exitedWithin(relay, WAIT_MS, 'the relay exit')).toEqual({ code: 0, signal: null });
    expect(relay.output()).toMatch(/\/dev\/\S+/);
    expect(relay.output()).toContain('24 80');
    expect(relay.output()).toContain('ok');
    expect(relay.exitFrame()).toEqual({ code: 3, signal: -1 });
    expect(relay.frames.at(-1)?.type).toBe(FRAME_EXIT);
  });

  it('makes the terminal the standard input and the controlling terminal of a child that leads its own session', async () => {
    const relay = sh('test -t 0 && echo stdin=yes; echo "pid=$$ pgid=$(ps -o pgid= -p $$ | tr -d " ") tpgid=$(ps -o tpgid= -p $$ | tr -d " ")"');
    await exitedWithin(relay, WAIT_MS, 'the relay exit');
    expect(relay.output()).toContain('stdin=yes');
    const match = relay.output().match(/pid=(\d+) pgid=(\d+) tpgid=(\d+)/) as RegExpMatchArray;
    expect(match).not.toBeNull();
    expect(match[2]).toBe(match[1]);
    expect(match[3]).toBe(match[1]);
    expect(Number(match[1])).not.toBe(relay.proc.pid);
  });

  it('resizes the terminal on a resize frame', async () => {
    const relay = sh('read line; stty size');
    relay.control(resizeFrame(100, 30));
    relay.send(dataFrame('go\n'));
    await exitedWithin(relay, WAIT_MS, 'the relay exit');
    expect(relay.output()).toContain('30 100');
    expect(relay.exitFrame()).toEqual({ code: 0, signal: -1 });
  });

  it('hangs up the child on a hangup frame, and reports the hangup signal in the exit frame', async () => {
    const relay = sh('echo "pid=$$"; sleep 30');
    await childPidOf(relay);
    relay.control(frameOf(FRAME_HANGUP));
    expect(await exitedWithin(relay, SANDBOX_KILL_GRACE_MS + MARGIN_MS, 'the relay exit after a hangup')).toEqual({ code: 0, signal: null });
    expect(relay.exitFrame()).toEqual({ code: -1, signal: SIGHUP_NUMBER });
  });

  it('hangs up the child group and exits when its standard input ends', async () => {
    const relay = sh('echo "pid=$$"; sleep 30');
    const child = await childPidOf(relay);
    relay.proc.stdin?.end();
    await exitedWithin(relay, SANDBOX_KILL_GRACE_MS + MARGIN_MS, 'the relay exit after its input ended');
    await pollUntil(() => !isAlive(child), { description: 'the child is gone', boundMs: MARGIN_MS });
  });

  it('kills a child that ignores the hangup once the grace has passed, writing no exit frame once its input has ended', async () => {
    const relay = sh('trap "" HUP; echo "pid=$$"; sleep 30; echo survived');
    const child = await childPidOf(relay);
    const ended = performance.now();
    relay.proc.stdin?.end();
    await exitedWithin(relay, SANDBOX_KILL_GRACE_MS + MARGIN_MS, 'the relay exit after the grace');
    await pollUntil(() => !isAlive(child), { description: 'the child is gone', boundMs: MARGIN_MS });
    expect(performance.now() - ended).toBeGreaterThanOrEqual(SANDBOX_KILL_GRACE_MS - 100);
    expect(relay.output()).not.toContain('survived');
    expect(relay.exitFrame()).toBeUndefined();
  });

  it('kills a child that ignores a hangup frame after the grace, and still writes the exit frame with the kill signal', async () => {
    const relay = sh('trap "" HUP; echo "pid=$$"; sleep 30; echo survived');
    const child = await childPidOf(relay);
    relay.control(frameOf(FRAME_HANGUP));
    expect(await exitedWithin(relay, SANDBOX_KILL_GRACE_MS + MARGIN_MS, 'the relay exit after the grace')).toEqual({ code: 0, signal: null });
    await pollUntil(() => !isAlive(child), { description: 'the child is gone', boundMs: MARGIN_MS });
    expect(relay.output()).not.toContain('survived');
    expect(relay.exitFrame()).toEqual({ code: -1, signal: SIGKILL_NUMBER });
  });

  it('kills a child that ignores a hangup frame and keeps printing, although the host has stopped reading the output', async () => {
    const relay = sh('trap "" HUP; echo "pid=$$"; while :; do echo x; done');
    const child = await childPidOf(relay);
    relay.proc.stdout?.pause();
    relay.control(frameOf(FRAME_HANGUP));
    await pollUntil(() => relay.proc.exitCode !== null, { description: 'the relay exit with its output unread', boundMs: SANDBOX_KILL_GRACE_MS + MARGIN_MS });
    expect(relay.proc.exitCode).toBe(0);
    await pollUntil(() => !isAlive(child), { description: 'the child is gone', boundMs: MARGIN_MS });
    relay.proc.stdout?.resume();
  });

  it('delivers more than 1 MiB of input in order to a child that does not read yet, dropping nothing', async () => {
    const total = 2 * 1024 * 1024 + 777;
    const pattern = Buffer.alloc(total);
    for (let index = 0; index < total; index += 1) pattern[index] = index % 251;
    const gate = path.join(root, `gate-${process.pid}-${total}`);
    const expected = path.join(root, `expected-${process.pid}-${total}`);
    fs.writeFileSync(expected, pattern);
    execFileSync('/usr/bin/mkfifo', [gate]);
    const relay = sh(`stty raw -echo; echo ready; cat "$GATE" >/dev/null; head -c ${total} | cmp - "$EXPECTED" && echo same-bytes`, [80, 24], { env: { PATH: '/usr/bin:/bin', HOME: root, GATE: gate, EXPECTED: expected } });
    await outputMatching(relay, /ready/, 'the child is waiting at its gate');
    const chunk = 60_000;
    for (let offset = 0; offset < total; offset += chunk) relay.send(frameOf(FRAME_DATA, pattern.subarray(offset, Math.min(total, offset + chunk))));
    fs.writeFileSync(gate, 'go');
    await outputMatching(relay, /same-bytes/, 'every byte arrived in order');
    await exitedWithin(relay, WAIT_MS, 'the relay exit');
  });

  it('reads frames whose header and payload arrive a byte at a time', async () => {
    const relay = start(['80', '24', '/bin/sh']);
    for (const byte of resizeFrame(90, 33)) relay.control(Buffer.from([byte]));
    for (const byte of dataFrame('echo split-$((2+3)); stty size\n')) relay.send(Buffer.from([byte]));
    await outputMatching(relay, /split-5/, 'the shell ran the line sent byte by byte');
    await outputMatching(relay, /33 90/, 'the size sent byte by byte was applied');
    relay.send(dataFrame('exit\n'));
    expect(await exitedWithin(relay, WAIT_MS, 'the relay exit')).toEqual({ code: 0, signal: null });
  });

  it('leaves the child with the terminal as its only open descriptors', async () => {
    const extra = fs.openSync('/dev/null', 'r');
    try {
      const relay = sh('for fd in 3 4 5 6 7 8 9; do if { true >&$fd; } 2>/dev/null; then echo "open=$fd"; fi; done; echo scanned', [80, 24], { extraStdio: [extra, 'pipe'] });
      await exitedWithin(relay, WAIT_MS, 'the relay exit');
      expect(relay.output()).toContain('scanned');
      expect(relay.output()).not.toContain('open=');
    } finally {
      fs.closeSync(extra);
    }
  });

  it('gives the child the default disposition of SIGPIPE', async () => {
    const relay = sh('yes | head -1 >/dev/null; echo finished');
    await exitedWithin(relay, WAIT_MS, 'the relay exit');
    expect(relay.output()).toContain('finished');
    expect(relay.output()).not.toMatch(/broken pipe/i);
  });

  it('hangs up a child that never reads although more than 2 MiB of input is waiting, because control has its own channel', async () => {
    const relay = sh('echo "pid=$$"; sleep 1000');
    const child = await childPidOf(relay);
    const chunk = Buffer.alloc(60_000, 97);
    for (let count = 0; count < 45; count += 1) relay.send(frameOf(FRAME_DATA, chunk));
    relay.control(frameOf(FRAME_HANGUP));
    await exitedWithin(relay, SANDBOX_KILL_GRACE_MS + MARGIN_MS, 'the relay exit after a hangup behind a full input queue');
    await pollUntil(() => !isAlive(child), { description: 'the child is gone', boundMs: MARGIN_MS });
  });

  it('applies a resize while the queue of input for the terminal is full', async () => {
    const relay = sh('trap "stty size" WINCH; echo "pid=$$"; sleep 1000 & while :; do wait; done');
    await childPidOf(relay);
    const chunk = Buffer.alloc(60_000, 97);
    for (let count = 0; count < 45; count += 1) relay.send(frameOf(FRAME_DATA, chunk));
    relay.control(resizeFrame(100, 30));
    await outputMatching(relay, /30 100/, 'the resize was applied');
    relay.control(frameOf(FRAME_HANGUP));
    await exitedWithin(relay, SANDBOX_KILL_GRACE_MS + MARGIN_MS, 'the relay exit');
  });

  it.each([
    ['a control type on standard input', FRAME_HANGUP, 'stdin'],
    ['a resize type on standard input', FRAME_RESIZE, 'stdin'],
    ['a data type on the control channel', FRAME_DATA, 'control'],
  ] as const)('ends with status 2 on %s', async (_what, type, channel) => {
    const relay = sh('echo "pid=$$"; sleep 30');
    await childPidOf(relay);
    const frame = frameOf(type, type === FRAME_HANGUP ? Buffer.alloc(0) : Buffer.alloc(4));
    if (channel === 'stdin') relay.send(frame);
    else relay.control(frame);
    expect(await exitedWithin(relay, SANDBOX_KILL_GRACE_MS + MARGIN_MS, 'the relay exit')).toEqual({ code: 2, signal: null });
  });

  it('stops when the control channel ends', async () => {
    const relay = sh('echo "pid=$$"; sleep 30');
    const child = await childPidOf(relay);
    (relay.proc.stdio[3] as NodeJS.WritableStream).end();
    await exitedWithin(relay, SANDBOX_KILL_GRACE_MS + MARGIN_MS, 'the relay exit after the control channel ended');
    await pollUntil(() => !isAlive(child), { description: 'the child is gone', boundMs: MARGIN_MS });
  });

  it('refuses to start without the control channel as descriptor 3, with a usage message and status 64', async () => {
    const relay = start(['80', '24', '/bin/sh', '-c', 'echo started'], { launcher: ['/bin/sh', '-c', 'exec "$0" "$@" 3>&-'] });
    expect(await exitedWithin(relay, WAIT_MS, 'the relay exit')).toEqual({ code: 64, signal: null });
    expect(relay.stderr()).toMatch(/usage/i);
    expect(relay.frames).toEqual([]);
  });

  it.each(['SIGTERM', 'SIGHUP'] as const)('stops, and takes its child group with it, on %s sent to the relay itself', async (signal) => {
    const relay = sh('trap "" HUP; echo "pid=$$"; sleep 30');
    const child = await childPidOf(relay);
    process.kill(relay.proc.pid as number, signal);
    expect(await exitedWithin(relay, SANDBOX_KILL_GRACE_MS + MARGIN_MS, 'the relay exit after the signal')).toEqual({ code: 0, signal: null });
    await pollUntil(() => !isAlive(child), { description: 'the child is gone', boundMs: MARGIN_MS });
  });

  it('delivers every byte of large output written just before the child exits', async () => {
    const size = 2 * 1024 * 1024;
    const relay = sh(`head -c ${size} /dev/zero | tr '\\000' a; printf END; exit 5`);
    expect(await exitedWithin(relay, WAIT_MS, 'the relay exit')).toEqual({ code: 0, signal: null });
    const output = relay.output();
    expect(output.split('a').length - 1).toBe(size);
    expect(output.endsWith('END')).toBe(true);
    expect(relay.exitFrame()).toEqual({ code: 5, signal: -1 });
    expect(relay.frames.at(-1)?.type).toBe(FRAME_EXIT);
  });

  it('writes the reason to the terminal and exits 127 when the program cannot be started', async () => {
    const relay = start(['80', '24', '/nonexistent/x']);
    expect(await exitedWithin(relay, WAIT_MS, 'the relay exit')).toEqual({ code: 0, signal: null });
    expect(relay.output()).toContain('momonga-pty-relay: /nonexistent/x: ');
    expect(relay.exitFrame()).toEqual({ code: 127, signal: -1 });
  });

  it('writes data frames to the terminal of an interactive shell', async () => {
    const relay = start(['80', '24', '/bin/sh']);
    relay.send(dataFrame('echo in-$((1+1))\n'));
    await outputMatching(relay, /in-2/, 'the shell ran the typed line');
    relay.send(dataFrame('exit\n'));
    expect(await exitedWithin(relay, WAIT_MS, 'the relay exit')).toEqual({ code: 0, signal: null });
    expect(relay.exitFrame()).toEqual({ code: 0, signal: -1 });
  });

  it('ends with status 2 on a frame longer than 1 MiB', async () => {
    const relay = sh('echo "pid=$$"; sleep 30');
    await childPidOf(relay);
    const header = Buffer.alloc(HEADER_BYTES);
    header.writeUInt8(FRAME_DATA, 0);
    header.writeUInt32BE(FRAME_MAX_BYTES + 1, 1);
    relay.send(header);
    expect(await exitedWithin(relay, SANDBOX_KILL_GRACE_MS + MARGIN_MS, 'the relay exit')).toEqual({ code: 2, signal: null });
  });

  it('ends with status 2 on a frame of an unknown type', async () => {
    const relay = sh('echo "pid=$$"; sleep 30');
    await childPidOf(relay);
    relay.send(frameOf(9));
    expect(await exitedWithin(relay, SANDBOX_KILL_GRACE_MS + MARGIN_MS, 'the relay exit')).toEqual({ code: 2, signal: null });
  });

  it.each([
    ['0', '24'],
    ['x', '24'],
    ['80', '0'],
    ['65536', '24'],
  ])('refuses the size %s x %s with a usage message and status 64, starting nothing', async (cols, rows) => {
    const relay = start([cols, rows, '/bin/sh', '-c', 'echo started']);
    expect(await exitedWithin(relay, WAIT_MS, 'the relay exit')).toEqual({ code: 64, signal: null });
    expect(relay.stderr()).toMatch(/usage/i);
    expect(relay.frames).toEqual([]);
  });

  it('gives the child its own working folder and environment', async () => {
    const cwd = createTempDir({ parent: root });
    const relay = sh('echo "dir=$(pwd -P)"; echo "probe=$PTY_RELAY_PROBE"', [80, 24], { cwd, env: { PATH: '/usr/bin:/bin', HOME: root, PTY_RELAY_PROBE: '1' } });
    await exitedWithin(relay, WAIT_MS, 'the relay exit');
    expect(relay.output()).toContain(`dir=${cwd}`);
    expect(relay.output()).toContain('probe=1');
  });
});
