import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { TestContext } from 'vitest';
import { LOCAL_REQUEST_HEADERS_TIMEOUT_MS, acquireProcessLock, ensureMomongaDirs, momongaPaths, terminalHostPathsOf } from '@momonga/foundation';
import type { KernelLockMechanism, MomongaPaths, ProcessLock } from '@momonga/foundation';
import { TerminalHostClosedError, TerminalHostProtocolError, TerminalHostRequestError } from '@momonga/terminal';
import type { TerminalHostClient, TerminalHostTarget } from '@momonga/terminal';
import { afterMicrotasks, createFakeClock, createFakeTimers, testKernelLock, withTempDir } from '@momonga/testkit';
import { DAEMON_POLL_INTERVAL_MS } from '../src/constants.ts';
import { DaemonStopTimeout, STOP_WAIT_WHEN_UNKNOWN_MS } from '../src/daemon/ensure-daemon.ts';
import { stopTerminalHosts } from '../src/daemon/terminal-hosts.ts';
import type { TerminalHostStopPorts } from '../src/daemon/terminal-hosts.ts';
import type { CliClock, CliProcess } from '../src/ports.ts';

type Answer = 'stopping' | 'closed' | 'refused' | 'dial-fails' | 'hangs' | 'greeting-closed' | 'greeting-wrong' | 'exits-unanswered';

type Sent = { pid: number; signal: NodeJS.Signals };

const clockOf = (): CliClock & { slept: number[] } => {
  let now = 0;
  const slept: number[] = [];
  return {
    slept,
    now: () => now,
    sleep: async (ms) => {
      slept.push(ms);
      now += ms;
      await afterMicrotasks();
    },
  };
};

const setup = async (context: TestContext, options: { holderText?: Map<string, string> } = {}) => {
  const home = withTempDir(context, { asHome: true });
  const paths: MomongaPaths = momongaPaths(home, process.platform, process.env);
  await ensureMomongaDirs(paths);
  const base = testKernelLock();
  const lock: KernelLockMechanism = { ...base, readHolder: async (lockPath) => options.holderText?.get(lockPath) ?? base.readHolder(lockPath) };
  const held = new Map<string, ProcessLock>();
  const answers = new Map<string, Answer>();
  const alive = new Set<number>([process.pid]);
  const sent: Sent[] = [];
  const probes: number[] = [];
  const asked: string[] = [];
  const disposed: string[] = [];
  const release = (version: string): void => {
    held.get(version)?.release();
    held.delete(version);
    if (held.size === 0) alive.delete(process.pid);
  };
  const versionOf = (socketPath: string): string => [...held.keys(), ...answers.keys()].find((version) => terminalHostPathsOf(paths, version).socketPath === socketPath) ?? 'none';
  const hold = async (version: string, answer: Answer): Promise<void> => {
    held.set(version, await acquireProcessLock(terminalHostPathsOf(paths, version).lockPath, undefined, { mechanism: lock }));
    answers.set(version, answer);
    context.onTestFinished(() => held.get(version)?.release());
  };
  const clientOf = (version: string, answer: Answer): TerminalHostClient => ({
    version,
    create: () => Promise.reject(new Error('the daemon stop creates nothing')),
    list: () => Promise.reject(new Error('the daemon stop lists nothing')),
    close: () => Promise.reject(new Error('the daemon stop closes nothing')),
    stop: async () => {
      asked.push(version);
      if (answer === 'refused') throw new TerminalHostRequestError('stop', 'no');
      release(version);
      if (answer === 'closed') throw new TerminalHostClosedError('the connection to the terminal host closed');
    },
    attach: () => {
      throw new Error('the daemon stop attaches nothing');
    },
    dispose: () => void disposed.push(version),
  });
  const timers = createFakeTimers(createFakeClock(0));
  const processPort: CliProcess = {
    pid: 1,
    uid: () => 501,
    runState: null,
    chdir: () => undefined,
    kill: (pid, signal) => {
      if (signal === 0) {
        probes.push(pid);
        if (!alive.has(pid)) throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
        return;
      }
      if (typeof signal !== 'string') throw new Error(`unexpected signal ${signal}`);
      sent.push({ pid, signal });
      const wasAlive = alive.has(pid);
      for (const version of [...held.keys()]) release(version);
      if (!wasAlive) throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
    },
  };
  const connect = async (target: TerminalHostTarget, signal: AbortSignal): Promise<TerminalHostClient> => {
    expect(target.capability).toBe('the-capability');
    const version = versionOf(target.socketPath);
    const answer = answers.get(version);
    if (answer === undefined || answer === 'dial-fails') throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    if (answer === 'exits-unanswered') {
      release(version);
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    }
    if (answer === 'greeting-closed') throw new TerminalHostClosedError('the connection to the terminal host closed');
    if (answer === 'greeting-wrong') throw new TerminalHostProtocolError('the terminal host sent stopping, which this connection did not wait for');
    if (answer === 'hangs') {
      return new Promise<TerminalHostClient>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    return clientOf(version, answer);
  };
  const clock = clockOf();
  const ports: TerminalHostStopPorts = { clock, timers, process: processPort, personCapability: async () => 'the-capability', terminalHost: { connect }, home };
  return { paths, lock, hold, ports, sent, probes, asked, disposed, alive, clock, timers, held, release };
};

describe('stopTerminalHosts (table S)', () => {
  it('S1 no held host: nothing, stopped 0', async (context) => {
    const { paths, lock, ports, sent } = await setup(context);
    expect(await stopTerminalHosts(ports, paths, { lock })).toEqual({ stopped: 0 });
    fs.rmSync(paths.run, { recursive: true, force: true });
    expect(await stopTerminalHosts(ports, paths, { lock })).toEqual({ stopped: 0 });
    expect(sent).toEqual([]);
  });

  it('S2 a held host whose socket answers is asked to stop, then waited for until its lock is free and its pid is dead', async (context) => {
    const { paths, lock, hold, ports, sent, asked, disposed, clock } = await setup(context);
    await hold('1.0.0', 'stopping');
    expect(await stopTerminalHosts(ports, paths, { lock })).toEqual({ stopped: 1 });
    expect(asked).toEqual(['1.0.0']);
    expect(disposed).toEqual(['1.0.0']);
    expect(sent).toEqual([]);
    expect(clock.slept.every((ms) => ms === DAEMON_POLL_INTERVAL_MS)).toBe(true);
  });

  it('S3 a stop answered by the connection closing counts as stopping', async (context) => {
    const { paths, lock, hold, ports, sent } = await setup(context);
    await hold('1.0.0', 'closed');
    expect(await stopTerminalHosts(ports, paths, { lock })).toEqual({ stopped: 1 });
    expect(sent).toEqual([]);
  });

  it.for(['dial-fails', 'refused', 'greeting-closed', 'greeting-wrong'] as const)('S4 a socket that does not answer (%s) and a known pid: SIGTERM to the holder', async (answer, context) => {
    const { paths, lock, hold, ports, sent } = await setup(context);
    await hold('1.0.0', answer);
    expect(await stopTerminalHosts(ports, paths, { lock })).toEqual({ stopped: 1 });
    expect(sent).toEqual([{ pid: process.pid, signal: 'SIGTERM' }]);
  });

  it('S4 the socket attempt is bounded by LOCAL_REQUEST_HEADERS_TIMEOUT_MS, then SIGTERM', async (context) => {
    const { paths, lock, hold, ports, sent, timers } = await setup(context);
    await hold('1.0.0', 'hangs');
    const stopping = stopTerminalHosts(ports, paths, { lock });
    await expect.poll(() => timers.pending().map((timer) => timer.delayMs)).toEqual([LOCAL_REQUEST_HEADERS_TIMEOUT_MS]);
    expect(sent).toEqual([]);
    await timers.advanceAsync(LOCAL_REQUEST_HEADERS_TIMEOUT_MS);
    expect(await stopping).toEqual({ stopped: 1 });
    expect(sent).toEqual([{ pid: process.pid, signal: 'SIGTERM' }]);
  });

  it('S5 a SIGTERM answered ESRCH: the holder is gone, the poll goes on', async (context) => {
    const { paths, lock, hold, ports, sent, alive } = await setup(context);
    await hold('1.0.0', 'dial-fails');
    alive.delete(process.pid);
    expect(await stopTerminalHosts(ports, paths, { lock })).toEqual({ stopped: 1 });
    expect(sent).toEqual([{ pid: process.pid, signal: 'SIGTERM' }]);
  });

  it('S6 a SIGTERM that fails otherwise propagates', async (context) => {
    const { paths, lock, hold, ports } = await setup(context);
    await hold('1.0.0', 'dial-fails');
    const denied = Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    const failing: TerminalHostStopPorts = {
      ...ports,
      process: {
        ...ports.process,
        kill: (pid, signal) => {
          if (signal === 'SIGTERM') throw denied;
          ports.process.kill(pid, signal);
        },
      },
    };
    await expect(stopTerminalHosts(failing, paths, { lock })).rejects.toBe(denied);
  });

  it('S7 an unreadable holder whose socket answers is asked to stop', async (context) => {
    const holderText = new Map<string, string>();
    const { paths, lock, hold, ports, sent, asked } = await setup(context, { holderText });
    await hold('1.0.0', 'stopping');
    holderText.set(terminalHostPathsOf(paths, '1.0.0').lockPath, 'not a pid');
    expect(await stopTerminalHosts(ports, paths, { lock })).toEqual({ stopped: 1 });
    expect(asked).toEqual(['1.0.0']);
    expect(sent).toEqual([]);
  });

  it('S8 an unreadable holder whose socket does not answer is inspected again at each poll and signalled once a pid appears', async (context) => {
    const holderText = new Map<string, string>();
    const { paths, lock, hold, ports, sent, clock } = await setup(context, { holderText });
    await hold('1.0.0', 'dial-fails');
    const lockPath = terminalHostPathsOf(paths, '1.0.0').lockPath;
    holderText.set(lockPath, 'not a pid');
    const sleep = clock.sleep;
    clock.sleep = async (ms) => {
      await sleep(ms);
      if (clock.slept.length === 3) holderText.delete(lockPath);
    };
    expect(await stopTerminalHosts(ports, paths, { lock })).toEqual({ stopped: 1 });
    expect(sent).toEqual([{ pid: process.pid, signal: 'SIGTERM' }]);
    expect(clock.slept.length).toBeGreaterThanOrEqual(3);
  });

  it('S9 the wait ends with a lock still held: DaemonStopTimeout in the existing wording, no SIGKILL; an unknown pid is worded pid unknown', async (context) => {
    const holderText = new Map<string, string>();
    const { paths, lock, hold, ports, sent, timers } = await setup(context, { holderText });
    await hold('1.0.0', 'hangs');
    await hold('2.0.0', 'dial-fails');
    holderText.set(terminalHostPathsOf(paths, '2.0.0').lockPath, 'not a pid');
    const stubborn: TerminalHostStopPorts = {
      ...ports,
      process: {
        ...ports.process,
        kill: (pid, signal) => {
          if (typeof signal === 'string') sent.push({ pid, signal });
        },
      },
    };
    const stopping = stopTerminalHosts(stubborn, paths, { lock, stopMs: 500 });
    await expect.poll(() => timers.pending().length).toBe(1);
    await timers.advanceAsync(LOCAL_REQUEST_HEADERS_TIMEOUT_MS);
    const failure = await stopping.catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DaemonStopTimeout);
    expect((failure as Error).message).toBe(`the daemon (v2.0.0, pid unknown) did not stop within 500 ms; the daemon (v1.0.0, pid ${process.pid}) did not stop within 500 ms`);
    expect(sent.map((entry) => entry.signal)).not.toContain('SIGKILL');
  });

  it('S10 several held hosts are asked at once and waited for together', async (context) => {
    const { paths, lock, hold, ports, asked } = await setup(context);
    await hold('1.0.0', 'stopping');
    await hold('2.0.0', 'stopping');
    expect(await stopTerminalHosts(ports, paths, { lock })).toEqual({ stopped: 2 });
    expect(asked.sort()).toEqual(['1.0.0', '2.0.0']);
  });

  it('S11 a lock that is free at the listing is not touched', async (context) => {
    const { paths, lock, ports, asked, sent } = await setup(context);
    fs.writeFileSync(terminalHostPathsOf(paths, '1.0.0').lockPath, '');
    expect(await stopTerminalHosts(ports, paths, { lock })).toEqual({ stopped: 0 });
    expect(asked).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('S12 the wait is the existing stop wait, counted from the asking', async (context) => {
    const { paths, lock, hold, ports, clock } = await setup(context);
    await hold('1.0.0', 'refused');
    const stride = STOP_WAIT_WHEN_UNKNOWN_MS / 4;
    const striding: CliClock = { now: clock.now, sleep: async () => clock.sleep(stride) };
    const stubborn: TerminalHostStopPorts = { ...ports, clock: striding, process: { ...ports.process, kill: (pid, signal) => (signal === 0 ? ports.process.kill(pid, 0) : undefined) } };
    const failure = await stopTerminalHosts(stubborn, paths, { lock }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DaemonStopTimeout);
    expect((failure as Error).message).toBe(`the daemon (v1.0.0, pid ${process.pid}) did not stop within ${STOP_WAIT_WHEN_UNKNOWN_MS} ms`);
    expect(clock.now()).toBe(STOP_WAIT_WHEN_UNKNOWN_MS);
  });

  it('the lock becomes free between the listing and the first poll: no kill, the host counts as gone', async (context) => {
    const { paths, lock, hold, ports, sent, probes } = await setup(context);
    await hold('1.0.0', 'exits-unanswered');
    expect(await stopTerminalHosts(ports, paths, { lock })).toEqual({ stopped: 1 });
    expect(sent).toEqual([]);
    expect(probes).toEqual([]);
  });

  it('the lock is held by pid A at each poll: A gets SIGTERM once over several polls', async (context) => {
    const { paths, lock, hold, ports, sent, probes, clock, release } = await setup(context);
    await hold('1.0.0', 'dial-fails');
    const sleep = clock.sleep;
    clock.sleep = async (ms) => {
      await sleep(ms);
      if (clock.slept.length === 4) release('1.0.0');
    };
    const stubborn: TerminalHostStopPorts = { ...ports, process: { ...ports.process, kill: (pid, signal) => (typeof signal === 'string' ? void sent.push({ pid, signal }) : ports.process.kill(pid, signal)) } };
    expect(await stopTerminalHosts(stubborn, paths, { lock })).toEqual({ stopped: 1 });
    expect(sent).toEqual([{ pid: process.pid, signal: 'SIGTERM' }]);
    expect(clock.slept.length).toBeGreaterThanOrEqual(4);
    expect(probes).toEqual([]);
  });

  it('held by A, then free: gone without any liveness probe of A', async (context) => {
    const { paths, lock, hold, ports, probes, clock, release, alive } = await setup(context);
    await hold('1.0.0', 'refused');
    const sleep = clock.sleep;
    clock.sleep = async (ms) => {
      await sleep(ms);
      if (clock.slept.length === 2) {
        release('1.0.0');
        alive.add(process.pid);
      }
    };
    const stubborn: TerminalHostStopPorts = { ...ports, process: { ...ports.process, kill: (pid, signal) => (typeof signal === 'string' ? undefined : ports.process.kill(pid, signal)) } };
    expect(await stopTerminalHosts(stubborn, paths, { lock })).toEqual({ stopped: 1 });
    expect(probes).toEqual([]);
  });

  it('an unreadable holder is never signalled; the timeout names pid unknown', async (context) => {
    const holderText = new Map<string, string>();
    const { paths, lock, hold, ports, sent, probes } = await setup(context, { holderText });
    await hold('1.0.0', 'dial-fails');
    holderText.set(terminalHostPathsOf(paths, '1.0.0').lockPath, 'not a pid');
    const failure = await stopTerminalHosts(ports, paths, { lock, stopMs: 100 }).catch((error: unknown) => error);
    expect((failure as Error).message).toBe('the daemon (v1.0.0, pid unknown) did not stop within 100 ms');
    expect(sent).toEqual([]);
    expect(probes).toEqual([]);
  });
});
