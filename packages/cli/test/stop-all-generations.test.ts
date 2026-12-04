import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generationLayout, terminalHostPathsOf } from '@momonga/foundation';
import type { KernelLockMechanism } from '@momonga/foundation';
import type { TerminalHostTarget } from '@momonga/terminal';
import { createFakeClock, createFakeTimers, testKernelLock } from '@momonga/testkit';
import { DaemonStopTimeout, STOP_WAIT_WHEN_UNKNOWN_MS } from '../src/daemon/ensure-daemon.ts';
import { stopAllGenerations } from '../src/daemon/generations.ts';
import type { HostStopEffects } from '../src/daemon/generations.ts';
import type { CliClock, CliProcess } from '../src/ports.ts';
import { setupGenerations, startFakeTerminalHost } from './generations-harness.ts';

const unusedHosts: HostStopEffects = {
  timers: createFakeTimers(createFakeClock(0)),
  process: {
    pid: 1,
    uid: () => 501,
    runState: null,
    chdir: () => undefined,
    kill: () => {
      throw new Error('no host is signalled in this test');
    },
  },
  personCapability: () => Promise.reject(new Error('no host capability is read in this test')),
  terminalHost: { connect: () => Promise.reject(new Error('no host is dialled in this test')) },
};

type Signalled = { pid: number; signal: string; group: boolean };

const jumpingClock = (): CliClock => {
  let now = 0;
  return {
    now: () => now,
    sleep: async () => {
      now += 1_000_000;
    },
  };
};

const processes = (alive: Set<number>, dieOn: (sent: Signalled) => boolean) => {
  const signalled: Signalled[] = [];
  return {
    signalled,
    effects: {
      isAlive: (pid: number): boolean => alive.has(pid),
      signal: (pid: number, signal: NodeJS.Signals, group: boolean): void => {
        const sent = { pid, signal, group };
        signalled.push(sent);
        if (dieOn(sent)) alive.delete(pid);
      },
    },
  };
};

describe('stopAllGenerations, the teardown of a private home (20.78)', () => {
  it('signals the supervisor of every live generation and returns when all are gone', async (context) => {
    const { paths, start } = await setupGenerations(context, '1.2.4');
    await start({ version: '1.2.3', generation: 1 });
    await start({ version: '1.2.4', generation: 2 });
    const { signalled, effects } = processes(new Set([process.pid]), () => true);

    await stopAllGenerations({ clock: jumpingClock(), ...effects, hosts: unusedHosts }, paths);

    expect(signalled).toEqual([
      { pid: process.pid, signal: 'SIGTERM', group: false },
      { pid: process.pid, signal: 'SIGTERM', group: false },
    ]);
  });

  it('kills the group of a supervisor that outlasts the stop wait, and fails when it survives that', async (context) => {
    const { paths, start } = await setupGenerations(context, '1.2.4');
    await start({ version: '1.2.4', generation: 1 });
    const killed = processes(new Set([process.pid]), (sent) => sent.signal === 'SIGKILL' && !sent.group);

    await stopAllGenerations({ clock: jumpingClock(), ...killed.effects, hosts: unusedHosts }, paths);

    expect(killed.signalled.map((sent) => `${sent.signal}${sent.group ? ' group' : ''}`)).toEqual(['SIGTERM', 'SIGKILL group', 'SIGKILL']);

    const immortal = processes(new Set([process.pid]), () => false);
    await expect(stopAllGenerations({ clock: jumpingClock(), ...immortal.effects, hosts: unusedHosts }, paths)).rejects.toThrow(`the daemon with pid ${process.pid} did not stop after SIGTERM and SIGKILL`);
  });

  it('does nothing in a home where no generation is live', async (context) => {
    const { paths } = await setupGenerations(context, '1.2.4');
    const { signalled, effects } = processes(new Set(), () => true);

    await stopAllGenerations({ clock: jumpingClock(), ...effects, hosts: unusedHosts }, paths);

    expect(signalled).toEqual([]);
  });

  it('sends no SIGKILL when the supervisor lock is released after SIGTERM even if the pid is still alive', async (context) => {
    const { paths, start } = await setupGenerations(context, '1.2.4');
    const supervisor = await start({ version: '1.2.4', generation: 1 });
    const { signalled, effects } = processes(new Set([process.pid]), () => false);
    let now = 0;
    let stopping: Promise<void> | undefined;

    await stopAllGenerations(
      {
        clock: {
          now: () => now,
          sleep: async () => {
            now += 10;
            await stopping;
          },
        },
        isAlive: effects.isAlive,
        signal: (pid, signal, group) => {
          effects.signal(pid, signal, group);
          if (signal === 'SIGTERM') stopping = supervisor.stop();
        },
        hosts: unusedHosts,
      },
      paths,
    );

    expect(signalled).toEqual([{ pid: process.pid, signal: 'SIGTERM', group: false }]);
  });

  it('re-checks the supervisor lock before SIGKILL when the stop wait expires just as the lock clears', async (context) => {
    const { paths, start } = await setupGenerations(context, '1.2.4');
    await start({ version: '1.2.4', generation: 1 });
    const baseLock = testKernelLock();
    const supervisorLock = generationLayout(path.dirname(paths.root), 1).locks.supervisor;
    let supervisorChecks = 0;
    const lock: KernelLockMechanism = {
      ...baseLock,
      isHeld: async (file) => {
        if (file === supervisorLock) {
          supervisorChecks += 1;
          if (supervisorChecks >= 5) return false;
        }
        return baseLock.isHeld(file);
      },
    };
    const { signalled, effects } = processes(new Set([process.pid]), () => false);

    await stopAllGenerations({ clock: jumpingClock(), ...effects, hosts: unusedHosts }, paths, { lock });

    expect(signalled).toEqual([{ pid: process.pid, signal: 'SIGTERM', group: false }]);
    expect(supervisorChecks).toBe(5);
  });

  it('sends no SIGTERM if the supervisor lock is released before stopHolder inspects it', async (context) => {
    const { paths, start } = await setupGenerations(context, '1.2.4');
    await start({ version: '1.2.4', generation: 1 });
    const baseLock = testKernelLock();
    const supervisorLock = generationLayout(path.dirname(paths.root), 1).locks.supervisor;
    let supervisorChecks = 0;
    const lock: KernelLockMechanism = {
      ...baseLock,
      isHeld: async (file) => {
        if (file === supervisorLock) {
          supervisorChecks += 1;
          if (supervisorChecks >= 2) return false;
        }
        return baseLock.isHeld(file);
      },
    };
    const { signalled, effects } = processes(new Set([process.pid]), () => false);

    await stopAllGenerations({ clock: jumpingClock(), ...effects, hosts: unusedHosts }, paths, { lock });

    expect(signalled).toEqual([]);
  });
});

describe('stopAllGenerations and the terminal hosts (table A)', () => {
  type Hosts = { effects: HostStopEffects; dialled: string[]; capabilityHomes: string[]; kills: Array<{ pid: number; signal: string | number }>; events: string[] };

  const hostsOf = (connect: (target: TerminalHostTarget) => ReturnType<HostStopEffects['terminalHost']['connect']>, onKill: (pid: number, signal: string | number) => void = () => undefined, events: string[] = []): Hosts => {
    const dialled: string[] = [];
    const capabilityHomes: string[] = [];
    const kills: Array<{ pid: number; signal: string | number }> = [];
    const processPort: CliProcess = {
      pid: 1,
      uid: () => 501,
      runState: null,
      chdir: () => undefined,
      kill: (pid, signal) => {
        kills.push({ pid, signal });
        onKill(pid, signal);
      },
    };
    return {
      effects: {
        timers: createFakeTimers(createFakeClock(0)),
        process: processPort,
        personCapability: async (home) => {
          capabilityHomes.push(home);
          return 'the-capability';
        },
        terminalHost: {
          connect: (target, signal) => {
            void signal;
            dialled.push(target.socketPath);
            events.push('host dialled');
            return connect(target);
          },
        },
      },
      dialled,
      capabilityHomes,
      kills,
      events,
    };
  };

  const refused = (): Promise<never> => Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));

  it('A1 a held host is asked to stop over its socket, with the capability of the home being torn down, and no signal is sent', async (context) => {
    const { paths } = await setupGenerations(context, '1.2.4');
    const host = await startFakeTerminalHost(context, paths, '1.2.4');
    const hosts = hostsOf(async () => host.client());
    const { signalled, effects } = processes(new Set([process.pid]), () => true);

    await stopAllGenerations({ clock: jumpingClock(), ...effects, hosts: hosts.effects }, paths);

    expect(hosts.dialled).toEqual([host.socketPath]);
    expect(hosts.capabilityHomes).toEqual([path.dirname(paths.root)]);
    expect(hosts.kills).toEqual([]);
    expect(signalled).toEqual([]);
    expect(host.held()).toBe(false);
  });

  it('A2 a host whose socket does not answer gets SIGTERM to the holder of a fresh inspection of its lock, never through the supervisor stop', async (context) => {
    const { paths } = await setupGenerations(context, '1.2.4');
    const host = await startFakeTerminalHost(context, paths, '1.2.4');
    const hosts = hostsOf(refused, (_pid, signal) => {
      if (signal === 'SIGTERM') host.release();
    });
    const { signalled, effects } = processes(new Set([process.pid]), () => true);

    await stopAllGenerations({ clock: jumpingClock(), ...effects, hosts: hosts.effects }, paths);

    expect(hosts.kills).toEqual([{ pid: process.pid, signal: 'SIGTERM' }]);
    expect(signalled).toEqual([]);
  });

  it('A3 a host lock that is free is not touched', async (context) => {
    const { paths } = await setupGenerations(context, '1.2.4');
    fs.writeFileSync(terminalHostPathsOf(paths, '1.0.0').lockPath, '');
    const hosts = hostsOf(refused);
    const { signalled, effects } = processes(new Set([process.pid]), () => true);

    await stopAllGenerations({ clock: jumpingClock(), ...effects, hosts: hosts.effects }, paths);

    expect(hosts.dialled).toEqual([]);
    expect(hosts.kills).toEqual([]);
    expect(signalled).toEqual([]);
  });

  it('A4 a host that outlasts the existing stop wait fails with the stop-timeout error', async (context) => {
    const { paths } = await setupGenerations(context, '1.2.4');
    await startFakeTerminalHost(context, paths, '1.2.4');
    const hosts = hostsOf(refused);
    const { effects } = processes(new Set([process.pid]), () => true);

    const failure = await stopAllGenerations({ clock: jumpingClock(), ...effects, hosts: hosts.effects }, paths).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DaemonStopTimeout);
    expect((failure as Error).message).toBe(`the daemon (v1.2.4, pid ${process.pid}) did not stop within ${STOP_WAIT_WHEN_UNKNOWN_MS} ms`);
    expect(hosts.kills).toEqual([{ pid: process.pid, signal: 'SIGTERM' }]);
  });

  it('A5 the hosts are stopped after the supervisors are gone', async (context) => {
    const { paths, start } = await setupGenerations(context, '1.2.4');
    await start({ version: '1.2.4', generation: 1 });
    const host = await startFakeTerminalHost(context, paths, '1.2.4');
    const events: string[] = [];
    const hosts = hostsOf(async () => host.client(), () => undefined, events);
    const { effects } = processes(new Set([process.pid]), () => true);

    await stopAllGenerations(
      {
        clock: jumpingClock(),
        isAlive: (pid) => {
          const alive = effects.isAlive(pid);
          events.push(`alive ${alive}`);
          return alive;
        },
        signal: (pid, signal, group) => {
          events.push(signal);
          effects.signal(pid, signal, group);
        },
        hosts: hosts.effects,
      },
      paths,
    );

    expect(events).toEqual(['SIGTERM', 'alive false', 'host dialled']);
  });
});
