import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SANDBOX_KILL_GRACE_MS } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, createTempDir, hostBuiltPtyRelay, killGroupsForCleanup, pollUntil } from '@momonga/testkit';
import { RELAY_DATA_CHUNK_BYTES, RELAY_MAX_FRAME_BYTES, nodeRelayPorts, startRelay } from '@momonga/terminal';
import type { RelayEnd, RelayProcess } from '@momonga/terminal';
import fs from 'node:fs';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const WAIT_MS = 20_000;
const MARGIN_MS = 3000;
const BUILD_WAIT_MS = 600_000;

type Started = { relay: RelayProcess; output: () => string };

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
};

describe('startRelay runs a program on a terminal through the real relay', () => {
  const relayBinary = hostBuiltPtyRelay();
  let root = '';
  let started: RelayProcess[] = [];
  let childGroups: number[] = [];

  beforeAll(() => {
    root = createTempDir();
    relayBinary();
  }, BUILD_WAIT_MS);

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  afterEach(async () => {
    try {
      await Promise.all(started.map((relay) => relay.stop()));
      await killGroupsForCleanup(childGroups);
    } finally {
      started = [];
      childGroups = [];
    }
  });

  const start = (file: string, args: readonly string[], size: readonly [number, number] = [80, 24], relayPath: string = relayBinary()): Started => {
    const relay = startRelay(nodeRelayPorts, { relayPath, cols: size[0], rows: size[1], file, args: [...args], cwd: root, env: { PATH: '/usr/bin:/bin', HOME: root } });
    started.push(relay);
    const decoder = new TextDecoder();
    let text = '';
    relay.onOutput((bytes) => {
      text += decoder.decode(bytes, { stream: true });
    });
    return { relay, output: () => text };
  };

  const sh = (script: string, size?: readonly [number, number]): Started => start('/bin/sh', ['-c', script], size);

  const endedWithin = async (relay: RelayProcess, boundMs: number, what: string): Promise<RelayEnd> => {
    let end: RelayEnd | undefined;
    void relay.ended.then((value) => {
      end = value;
    });
    await pollUntil(() => end !== undefined, { description: what, boundMs });
    return end as RelayEnd;
  };

  const outputMatching = async (started: Started, pattern: RegExp, what: string): Promise<RegExpMatchArray> => {
    await pollUntil(() => pattern.test(started.output()), { description: what, boundMs: WAIT_MS });
    return started.output().match(pattern) as RegExpMatchArray;
  };

  const childPidOf = async (started: Started): Promise<number> => {
    const match = await outputMatching(started, /pid=(\d+)\r?\n/, 'the child printed its pid');
    const pid = Number(match[1]);
    childGroups.push(pid);
    return pid;
  };

  it('has a frame bound of 1 MiB and a data chunk of 64 KiB', () => {
    expect(RELAY_MAX_FRAME_BYTES).toBe(1_048_576);
    expect(RELAY_DATA_CHUNK_BYTES).toBe(65_536);
  });

  it('delivers the output of the program', async () => {
    const run = sh('printf ok');
    expect(await endedWithin(run.relay, WAIT_MS, 'the relay end')).toEqual({ kind: 'exit', code: 0, signal: null });
    expect(run.output()).toContain('ok');
  });

  it('reports the exit code of the program', async () => {
    const run = sh('exit 3');
    expect(await endedWithin(run.relay, WAIT_MS, 'the relay end')).toEqual({ kind: 'exit', code: 3, signal: null });
  });

  it('writes input to an interactive shell', async () => {
    const run = start('/bin/sh', []);
    run.relay.write(new TextEncoder().encode('echo in-$((1+1))\n'));
    await outputMatching(run, /in-2/, 'the shell ran the typed line');
    run.relay.write(new TextEncoder().encode('exit\n'));
    expect(await endedWithin(run.relay, WAIT_MS, 'the relay end')).toEqual({ kind: 'exit', code: 0, signal: null });
  });

  it('starts the terminal at the asked size and resizes it', async () => {
    const run = start('/bin/sh', [], [80, 24]);
    run.relay.write(new TextEncoder().encode('echo "first=$(stty size)"\n'));
    await outputMatching(run, /first=24 80/, 'the first size');
    run.relay.resize(100, 30);
    run.relay.write(new TextEncoder().encode('echo "second=$(stty size)"\n'));
    await outputMatching(run, /second=30 100/, 'the size after the resize');
    run.relay.write(new TextEncoder().encode('exit\n'));
    await endedWithin(run.relay, WAIT_MS, 'the relay end');
  });

  it('stops the program by a hangup, delivers the output written before it and reports the hangup signal by name', async () => {
    const run = sh('echo "before=stop"; echo "pid=$$"; sleep 30');
    const child = await childPidOf(run);
    void run.relay.stop();
    expect(await endedWithin(run.relay, SANDBOX_KILL_GRACE_MS + MARGIN_MS, 'the relay end after a hangup')).toEqual({ kind: 'exit', code: null, signal: 'SIGHUP' });
    expect(run.output()).toContain('before=stop');
    await pollUntil(() => !isAlive(child), { description: 'the child is gone', boundMs: MARGIN_MS });
  });

  it('delivers a write larger than one frame bound whole, in frames the relay accepts', async () => {
    const total = RELAY_MAX_FRAME_BYTES + 3 * RELAY_DATA_CHUNK_BYTES + 7;
    const run = sh(`stty raw -echo; echo ready; head -c ${total} | wc -c | tr -d ' '; echo done`);
    await outputMatching(run, /ready/, 'the child is reading');
    run.relay.write(new Uint8Array(total).fill(97));
    await outputMatching(run, new RegExp(`\\b${total}\\b[\\s\\S]*done`), 'every byte arrived');
    expect(await endedWithin(run.relay, WAIT_MS, 'the relay end')).toEqual({ kind: 'exit', code: 0, signal: null });
  });

  it('stops a program that ignores the hangup within twice the kill grace, and stop is idempotent', async () => {
    const run = sh('trap "" HUP; echo "pid=$$"; sleep 30');
    const child = await childPidOf(run);
    let first: RelayEnd | undefined;
    void run.relay.stop().then((value) => {
      first = value;
    });
    await pollUntil(() => first !== undefined, { description: 'stop resolved', boundMs: 2 * SANDBOX_KILL_GRACE_MS + MARGIN_MS });
    await pollUntil(() => !isAlive(child), { description: 'the child is gone', boundMs: MARGIN_MS });
    expect(await run.relay.stop()).toEqual(first);
    expect(await run.relay.ended).toEqual(first);
  });

  it('ends as failed when the relay cannot be started', async () => {
    const missing = `${root}/no-such-relay`;
    const relay = startRelay(nodeRelayPorts, { relayPath: missing, cols: 80, rows: 24, file: '/bin/sh', args: ['-c', 'exit 0'], cwd: root, env: { PATH: '/usr/bin:/bin', HOME: root } });
    started.push(relay);
    const end = await endedWithin(relay, WAIT_MS, 'the failed start');
    expect(end.kind).toBe('failed');
  });

  it('reports started once the real relay has spawned, and still ends', async () => {
    const run = sh('exit 0');
    expect(await run.relay.started).toEqual({ kind: 'started' });
    expect(await endedWithin(run.relay, WAIT_MS, 'the relay end')).toEqual({ kind: 'exit', code: 0, signal: null });
  });

  it('reports failed with the spawn error when the relay path is missing, and still ends', async () => {
    const missing = `${root}/no-such-relay`;
    const relay = startRelay(nodeRelayPorts, { relayPath: missing, cols: 80, rows: 24, file: '/bin/sh', args: ['-c', 'exit 0'], cwd: root, env: { PATH: '/usr/bin:/bin', HOME: root } });
    started.push(relay);
    const start = await relay.started;
    expect(start.kind).toBe('failed');
    expect(start.kind === 'failed' ? start.cause : '').toContain('ENOENT');
    expect((await endedWithin(relay, WAIT_MS, 'the failed start end')).kind).toBe('failed');
  });

  it('kills a stopped relay, ends as failed with its signal, and the shell is hung up by the kernel', async () => {
    const run = sh('echo "relay=$PPID"; echo "pid=$$"; sleep 30');
    const child = await childPidOf(run);
    const relayPid = Number((await outputMatching(run, /relay=(\d+)/, 'the relay pid'))[1]);
    process.kill(relayPid, 'SIGSTOP');
    run.relay.kill();
    const end = await endedWithin(run.relay, WAIT_MS, 'the relay end after a kill');
    expect(end.kind).toBe('failed');
    expect(end.kind === 'failed' ? end.cause : '').toContain('SIGKILL');
    await pollUntil(() => !isAlive(child), { description: 'the shell is gone after the master closed', boundMs: MARGIN_MS });
    expect(() => run.relay.kill()).not.toThrow();
  });

  it('shows the input backlog growing past the relay queue when the program never reads, and still ends after a stop', async () => {
    const run = sh('echo "pid=$$"; sleep 30');
    await childPidOf(run);
    run.relay.write(new Uint8Array(4 * 1_048_576).fill(97));
    await pollUntil(() => run.relay.inputBacklogBytes() > 1_048_576, { description: 'the backlog passed 1 MiB', boundMs: WAIT_MS });
    let end: RelayEnd | undefined;
    void run.relay.stop().then((value) => {
      end = value;
    });
    await pollUntil(() => end !== undefined, { description: 'the relay ended after a stop', boundMs: 2 * SANDBOX_KILL_GRACE_MS + MARGIN_MS });
  });

  it('stops delivering output to a listener once it is removed', async () => {
    const run = start('/bin/sh', []);
    const decoder = new TextDecoder();
    let removedSaw = '';
    const remove = run.relay.onOutput((bytes) => {
      removedSaw += decoder.decode(bytes, { stream: true });
    });
    run.relay.write(new TextEncoder().encode('echo first-$((1+1))\n'));
    await outputMatching(run, /first-2/, 'the first line');
    expect(removedSaw).toContain('first-2');
    remove();
    run.relay.write(new TextEncoder().encode('echo second-$((2+2))\n'));
    await outputMatching(run, /second-4/, 'the second line');
    expect(removedSaw).not.toContain('second-4');
    run.relay.write(new TextEncoder().encode('exit\n'));
    await endedWithin(run.relay, WAIT_MS, 'the relay end');
  });
});
