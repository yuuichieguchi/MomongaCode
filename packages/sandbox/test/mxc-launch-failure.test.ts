import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EMPTY_FILE_RULES, EMPTY_PROTECTED_SET } from '@momonga/foundation';
import { createUnsandboxed } from '@momonga/sandbox';
import type { SandboxExit, SandboxPolicy, SandboxedProcess } from '@momonga/sandbox';
import { TEST_CHILD_UNPROTECTED } from '@momonga/testkit';
import { runMxcLaunch } from '../src/mxc.ts';
import type { MxcLaunch } from '../src/mxc.ts';
import { settle } from '../../foundation/test/support/fake-keeper.ts';
import { collect, makeTempDir } from './helpers.ts';
import { COMMAND_PID, KILL_GRACE_MS, WINDOWS_NEEDS, envelope, keptWorld, runningKeeper } from './mxc-stand-ins.ts';
import type { KeptSpawn, KeptWorld } from './mxc-stand-ins.ts';

const WXC_EXEC = 'C:\\Users\\me\\AppData\\Local\\momonga\\executables\\mxc-executor-0123456789abcdef\\wxc-exec.exe';
const CONFIG = 'C:\\Users\\me\\AppData\\Local\\momonga\\tmp\\spawn\\mxc-cd34\\request.json';
const PIN = 'C:\\repo\\.git';
const ENV = { ...WINDOWS_NEEDS, TEMP: 'C:\\s', TMP: 'C:\\s' };

const SANDBOX_SOURCES = path.resolve(import.meta.dirname, '..', 'src');

const preparedOf = (): MxcLaunch => ({ file: WXC_EXEC, args: ['--config', CONFIG], cwd: 'C:\\repo', env: ENV, pins: [PIN], dispose: () => undefined });

const startIn = (world: KeptWorld): Promise<SandboxedProcess> =>
  runMxcLaunch(preparedOf(), { signal: world.controller.signal, killGraceMs: KILL_GRACE_MS, groupPort: world.port, spawnProcess: world.spawnProcess, timing: world.timing });

const keeperSpawn = (world: KeptWorld): KeptSpawn => world.spawned[0] as KeptSpawn;

type Judging = SandboxedProcess & { launchFailureOf?: (exit: SandboxExit, stderrTail: string) => Error | undefined };

const endedWith = async (stderr: string, code: number) => {
  let members = [COMMAND_PID];
  const world = keptWorld(runningKeeper(() => members));
  const child = (await startIn(world)) as Judging;
  const finishing = Promise.all([collect(child.stdout), collect(child.stderr), child.exited]);
  await settle();
  expect(child.stdout).toBe(keeperSpawn(world).stdout);
  expect(child.stderr).toBe(keeperSpawn(world).stderr);
  keeperSpawn(world).stderr.end(stderr);
  keeperSpawn(world).stdout.end();
  members = [];
  world.fake.keepers[0]?.say(`exit ${code}\n`);
  const [stdout, text, exit] = await finishing;
  return { child, stdout, text, exit };
};

describe('the child of the MXC launch carries the judgement of a launch that failed before the command (plan: 隔離内でコマンドを起動できなかった)', () => {
  it('runMxcLaunch gives the launched streams and exit unchanged, plus launchFailureOf that names a policy_validation envelope in the approved sentence (plan: 隔離内でコマンドを起動できなかった)', async () => {
    const tail = `WARNING: a warning line\n${envelope('policy_validation', 'cwd is not absolute')}\n`;
    const { child, stdout, text, exit } = await endedWith(tail, 1);
    expect(stdout).toBe('');
    expect(text).toBe(tail);
    expect(exit).toStrictEqual({ code: 1, signal: null, stop: 'confirmed' });
    expect(typeof child.launchFailureOf).toBe('function');
    const failure = child.launchFailureOf?.(exit, text);
    expect(failure?.name).toBe('MxcFailureError');
    expect(failure?.message).toBe('the Windows sandbox (MXC) failed with policy_validation: cwd is not absolute, so the command was not started');
  });

  it('launchFailureOf gives undefined for a backend_error envelope, which MXC can report after the command ran (plan: 隔離内でコマンドを起動できなかった)', async () => {
    const tail = `${envelope('backend_error', 'wait failed: 6')}\n`;
    const { child, exit } = await endedWith(tail, 4294967295);
    expect(typeof child.launchFailureOf).toBe('function');
    expect(child.launchFailureOf?.(exit, tail)).toBeUndefined();
  });

  it('launchFailureOf gives undefined for an exit of 0 with an envelope (plan: 隔離内でコマンドを起動できなかった)', async () => {
    const tail = `${envelope('policy_validation', 'cwd is not absolute')}\n`;
    const { child, exit } = await endedWith(tail, 0);
    expect(typeof child.launchFailureOf).toBe('function');
    expect(child.launchFailureOf?.(exit, tail)).toBeUndefined();
  });

  it('a child of the none sandbox carries no launchFailureOf (plan: 隔離内でコマンドを起動できなかった)', async () => {
    const none = createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 });
    const root = makeTempDir();
    const policy: SandboxPolicy = { writableRoots: [root], writeDenied: [], protectedSet: EMPTY_PROTECTED_SET, writeDeniedLiterals: [], fileRules: EMPTY_FILE_RULES, readDenied: [], network: 'deny' };
    try {
      const child = await none.spawn({ argv: ['/bin/sh', '-c', 'exit 0'], cwd: root, env: { PATH: '/usr/bin:/bin' } }, policy, new AbortController().signal);
      await Promise.all([collect(child.stdout), collect(child.stderr), child.exited]);
      expect('launchFailureOf' in child).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('only mxc.ts among the sandbox sources sets launchFailureOf, so seatbelt and bubblewrap children never carry it (plan: 隔離内でコマンドを起動できなかった)', () => {
    const setters = fs
      .readdirSync(SANDBOX_SOURCES)
      .filter((name) => name.endsWith('.ts') && name !== 'types.ts')
      .filter((name) => fs.readFileSync(path.join(SANDBOX_SOURCES, name), 'utf8').includes('launchFailureOf'));
    expect(setters).toEqual(['mxc.ts']);
  });
});
