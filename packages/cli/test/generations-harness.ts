import { PLAN_PROFILES } from '@momonga/config';
import type { PlanProfiles } from '@momonga/config';
import { nodeFilesLockedBy } from '../src/node-ports.ts';
import fs from 'node:fs';
import path from 'node:path';
import { acquireProcessLock, ensureMomongaDirs, momongaPaths, terminalHostPathsOf } from '@momonga/foundation';
import type { MomongaPaths, ProcessLock } from '@momonga/foundation';
import type { TerminalHostClient } from '@momonga/terminal';
import { registerCleanup, testKernelLock, withTempDir } from '@momonga/testkit';
import type { TestContext } from 'vitest';
import type { DaemonPorts } from '../src/daemon/ensure-daemon.ts';
import type { SelfExecutable } from '../src/ports.ts';
import { createFakeWork, fakeSupervisorProcesses, installedProgram, recordingSpawn, startFakeSupervisor, virtualClock } from './fake-supervisor.ts';
import type { FakeSupervisor, FakeSupervisorOptions } from './fake-supervisor.ts';

export const SELF: SelfExecutable = { kind: 'script', execPath: '/opt/node', script: '/opt/momonga/main.js' };

export type Sink = { chunks: string[]; write(chunk: string): boolean };

export const sink = (): Sink => {
  const chunks: string[] = [];
  return { chunks, write: (chunk: string) => (chunks.push(chunk), true) };
};

export const setupGenerations = async (context: TestContext, version: string, installedVersion: string | (() => string) = version) => {
  const home = withTempDir(context, { asHome: true });
  const paths = momongaPaths(home, process.platform, process.env);
  await ensureMomongaDirs(paths);
  const work = createFakeWork();
  const running: FakeSupervisor[] = [];
  let highest = 0;
  registerCleanup(context, async () => {
    await work.settled();
    await Promise.all(running.map((supervisor) => supervisor.stop()));
  });
  const start = async (options: Omit<FakeSupervisorOptions, 'paths' | 'work'>): Promise<FakeSupervisor> => {
    const supervisor = await startFakeSupervisor({ paths, work, holdsKernelLock: true, ...options });
    running.push(supervisor);
    highest = Math.max(highest, options.generation ?? 1);
    fs.writeFileSync(path.join(paths.run, 'generation.counter'), String(highest));
    return supervisor;
  };
  const spawning = recordingSpawn(() => undefined);
  const installed = installedProgram(() => ({ exitCode: 0, stdout: `${typeof installedVersion === 'string' ? installedVersion : installedVersion()}\n`, stderr: '' }));
  const stdout = sink();
  const stderr = sink();
  const ports: DaemonPorts & { planProfiles: PlanProfiles; stdout: Sink; stderr: Sink } = { planProfiles: PLAN_PROFILES, files: nodeFilesLockedBy(testKernelLock), version, env: { PATH: '/usr/bin' }, home, clock: virtualClock(work), self: SELF, spawnDetached: spawning.spawn, process: fakeSupervisorProcesses(() => running), ...installed.ports, stdout, stderr };
  return { home, paths, start, ports, spawned: spawning.spawned, asked: installed.asked, stdout, stderr };
};

export const startFakeTerminalHost = async (context: TestContext, paths: MomongaPaths, version: string, onStop: () => void = () => undefined) => {
  const { lockPath, socketPath } = terminalHostPathsOf(paths, version);
  let held: ProcessLock | undefined = await acquireProcessLock(lockPath, undefined, { mechanism: testKernelLock() });
  const release = (): void => {
    held?.release();
    held = undefined;
  };
  registerCleanup(context, release);
  const client = (): TerminalHostClient => ({
    version,
    create: () => Promise.reject(new Error('the fake terminal host creates nothing')),
    list: async () => [],
    close: () => Promise.reject(new Error('the fake terminal host closes nothing')),
    stop: async () => {
      onStop();
      release();
    },
    attach: () => {
      throw new Error('the fake terminal host attaches nothing');
    },
    dispose: () => undefined,
  });
  return { socketPath, held: () => held !== undefined, client, release };
};
