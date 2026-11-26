import { spawn, spawnSync } from '@momonga/testkit/child-process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GroupContainmentError, attachKept, confirmByAttach, createJobGroupPort, createKeptGroupControl, createNodeKeeperHost, launchKept, nodeCommandRunner, stopKeptGroup, systemRandom, systemTiming } from '@momonga/foundation';
import type { KeeperHost, KeeperRun, KeptCommand, KeptGroup, KeptLaunch } from '@momonga/foundation';
import { createWindowsInspector } from '../packages/foundation/src/platform/windows-inspector.ts';
import { systemWaitTiming } from '../packages/foundation/src/system-timing.ts';
import { launch as launchCommand } from '../packages/sandbox/src/process.ts';
import type { LaunchOptions } from '../packages/sandbox/src/process.ts';
import { repoRoot } from './bundle.ts';
import { UNBOUNDED_BUILD_WAIT_MS } from './support/build-wait.ts';
import { createTempRoot, removeTempRoot } from './support/temp.ts';
import { WINDOWS_KEEPER_SOURCE, compileWindowsProgram } from './windows-keeper.ts';
import { requires } from '../test/support/required-tools.ts';
import { pollUntil, TEST_CHILD_UNPROTECTED } from '@momonga/testkit';

const ZIG_TARGET = 'x86_64-windows-gnu';
const WAIT_MS = 30_000;
const GRACE_MS = 10_000;
const BORN_IN_JOB_LAUNCHES = 1000;
const BORN_IN_JOB_TIMEOUT_MS = 1_800_000;
const JOB_PREFIX = 'Local\\momonga-';
const LONG_SLEEP = 'setInterval(() => undefined, 1000);';

type Started = KeeperRun & { pid: number; output(): string; received(slot: number): string };

const STANDARD_STDIO = ['ignore', 'pipe', 'pipe'] as const;
const LIFELINE_SLOT = 3;

const bounded = (): AbortSignal => AbortSignal.timeout(WAIT_MS);

const eventually = (holds: () => boolean | Promise<boolean>, what: string): Promise<void> => pollUntil(holds, { description: what, boundMs: WAIT_MS });

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
};

describe.runIf(process.platform === 'win32')('the keeper on a Windows host', () => {
  beforeAll(() => {
    requires('zig');
  });

  let root = '';
  let keeper = '';
  let probe = '';
  let uiLimitedRun = '';
  let renameProbe = '';
  const groups: KeptGroup[] = [];

  const hostWith = (names: string[] = []): KeeperHost =>
    createNodeKeeperHost({ executable: async () => keeper, random: { hex: (bytes) => names.shift() ?? systemRandom.hex(bytes) }, env: process.env });

  const startThrough =
    (wrapper: string | undefined, extraSlots: readonly 'pipe'[] = []) =>
    (executable: string, args: readonly string[]): Started => {
      const child = spawn(wrapper ?? executable, wrapper === undefined ? [...args] : [executable, ...args], { detached: true, windowsHide: true, stdio: [...STANDARD_STDIO, ...extraSlots] });
      let output = '';
      const received = new Map<number, string>();
      child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
      child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
      extraSlots.forEach((_, index) => {
        const slot = STANDARD_STDIO.length + index;
        received.set(slot, '');
        child.stdio[slot]?.on('data', (chunk: Buffer) => received.set(slot, `${received.get(slot)}${chunk.toString('utf8')}`));
      });
      return {
        pid: child.pid as number,
        output: () => output,
        received: (slot) => {
          const text = received.get(slot);
          if (text === undefined) throw new Error(`the keeper was started with no pipe at slot ${slot}`);
          return text;
        },
        exited: new Promise<number | undefined>((resolve, reject) => {
          child.once('error', reject);
          child.once('exit', (code) => resolve(code ?? undefined));
        }),
      };
    };

  const launch = async (
    command: KeptCommand,
    options: { host?: KeeperHost; marker?: string; wrapper?: string; descriptors?: readonly number[]; extraSlots?: readonly 'pipe'[]; pins?: readonly string[] } = {},
  ): Promise<KeptLaunch<Started>> => {
    const launched = await launchKept(options.host ?? hostWith(), {
      command,
      onOwnerLoss: 'terminate',
      marker: options.marker,
      descriptors: options.descriptors ?? [],
      pins: options.pins ?? [],
      start: startThrough(options.wrapper, options.extraSlots),
      signal: bounded(),
    });
    if (launched.kind === 'started') groups.push(launched.group);
    return launched;
  };

  const started = async (command: KeptCommand, options: { host?: KeeperHost; marker?: string; pins?: readonly string[] } = {}): Promise<Extract<KeptLaunch<Started>, { kind: 'started' }>> => {
    const launched = await launch(command, options);
    if (launched.kind !== 'started') throw new Error(`the keeper refused: ${launched.reason} (${launched.systemError})`);
    return launched;
  };

  const node = (script: string): KeptCommand => ({ file: process.execPath, args: ['-e', script] });

  const stop = (group: KeptGroup, host: KeeperHost = hostWith()): Promise<string> => stopKeptGroup(group, { graceMs: GRACE_MS, timing: systemTiming, signal: bounded(), confirm: confirmByAttach(host) });

  const treeScript = (pidFile: string): string => {
    const grandchild = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); ${LONG_SLEEP}`;
    const intermediate = `process.getBuiltinModule('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { detached: true, stdio: 'ignore' }).unref(); process.exit(0);`;
    return `process.getBuiltinModule('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(intermediate)}], { stdio: 'ignore' }); ${LONG_SLEEP}`;
  };

  const grandchildOf = async (pidFile: string): Promise<number> => {
    await eventually(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '', `the grandchild wrote ${pidFile}`);
    return Number(fs.readFileSync(pidFile, 'utf8'));
  };

  beforeAll(() => {
    root = fs.realpathSync(createTempRoot());
    keeper = path.join(root, 'bin', 'momonga-keeper.exe');
    probe = path.join(root, 'bin', 'job-probe.exe');
    uiLimitedRun = path.join(root, 'bin', 'ui-limited-run.exe');
    renameProbe = path.join(root, 'bin', 'rename-probe.exe');
    compileWindowsProgram(WINDOWS_KEEPER_SOURCE, keeper, ZIG_TARGET);
    compileWindowsProgram(`${repoRoot}native/windows-keeper/test/job-probe.c`, probe, ZIG_TARGET);
    compileWindowsProgram(`${repoRoot}native/windows-keeper/test/ui-limited-run.c`, uiLimitedRun, ZIG_TARGET);
    compileWindowsProgram(`${repoRoot}native/windows-keeper/test/rename-probe.c`, renameProbe, ZIG_TARGET);
  }, UNBOUNDED_BUILD_WAIT_MS);

  afterAll(async () => {
    for (const group of groups) group.release();
    await removeTempRoot(root);
  });

  const productLaunch = (command: KeptCommand, signal: AbortSignal, extra: Partial<LaunchOptions> = {}) =>
    launchCommand({
      file: command.file,
      args: command.args,
      cwd: root,
      env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      signal,
      protection: TEST_CHILD_UNPROTECTED,
      killGraceMs: GRACE_MS,
      afterExit: () => undefined,
      groupPort: createJobGroupPort(createKeptGroupControl(hostWith())),
      ...extra,
    });

  it('T-JO-8: a descriptor the launch names reaches the command at its number, and one the keeper was not given fails the launch', async () => {
    const writesToLifeline = `const lifeline = new (require('node:net').Socket)({ fd: ${LIFELINE_SLOT} }); lifeline.end('reached');`;
    const launched = await launch(node(writesToLifeline), { descriptors: [LIFELINE_SLOT], extraSlots: ['pipe'] });
    if (launched.kind !== 'started') throw new Error(`the keeper refused: ${launched.reason} (${launched.systemError})`);
    await eventually(() => launched.process.received(LIFELINE_SLOT) === 'reached', `the command wrote to descriptor ${LIFELINE_SLOT}: ${launched.process.output()}`);
    const withoutThePipe = await launch(node(writesToLifeline), { descriptors: [LIFELINE_SLOT] });
    expect(withoutThePipe).toMatchObject({ kind: 'refused', reason: 'launch-failed' });
  });

  it('T-JO-1: a command starts an intermediate that starts a grandchild and exits at once; stopping the command leaves no grandchild', async () => {
    const pidFile = path.join(root, 'jo1.pid');
    const stopCommand = new AbortController();
    const launched = await productLaunch(node(treeScript(pidFile)), stopCommand.signal);
    const grandchild = await grandchildOf(pidFile);
    expect(isAlive(grandchild)).toBe(true);
    stopCommand.abort();
    const exit = await launched.exited;
    expect(exit.killedBy).toBe('abort');
    expect(exit.stop).toBe('confirmed');
    await eventually(() => !isAlive(grandchild), 'the grandchild is gone');
  });

  it('T-JO-1: a grandchild that outlives a command which exited by itself is stopped before the launch reports the exit', async () => {
    const pidFile = path.join(root, 'jo1b.pid');
    const grandchildScript = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); ${LONG_SLEEP}`;
    const intermediate = `process.getBuiltinModule('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchildScript)}], { detached: true, stdio: 'ignore' }).unref(); process.exit(0);`;
    const command = `process.getBuiltinModule('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(intermediate)}], { stdio: 'ignore' }); const fs = require('node:fs'); const wait = setInterval(() => { if (fs.existsSync(${JSON.stringify(pidFile)}) && fs.readFileSync(${JSON.stringify(pidFile)}, 'utf8') !== '') { clearInterval(wait); process.exit(7); } }, 20);`;
    const launched = await productLaunch(node(command), new AbortController().signal);
    const exit = await launched.exited;
    expect(exit.code).toBe(7);
    expect(exit.stop).toBe('confirmed');
    const grandchild = Number(fs.readFileSync(pidFile, 'utf8'));
    await eventually(() => !isAlive(grandchild), 'the grandchild is gone');
  });

  it('T-JO-2: killing the keeper ends the whole tree', async () => {
    const pidFile = path.join(root, 'jo2.pid');
    const { process: keeperProcess, commandPid, group } = await started(node(treeScript(pidFile)));
    const grandchild = await grandchildOf(pidFile);
    process.kill(keeperProcess.pid);
    await eventually(() => !isAlive(grandchild) && !isAlive(commandPid), 'the command and its grandchild are gone');
    expect(await group.ended(bounded())).toBe('closed');
  });

  it(
    `T-JO-3: the command is a member of the job at its first instruction, for ${BORN_IN_JOB_LAUNCHES} launches`,
    async () => {
      const outside: number[] = [];
      for (let index = 0; index < BORN_IN_JOB_LAUNCHES; index += 1) {
        const name = systemRandom.hex(16);
        const { group } = await started({ file: probe, args: [`${JOB_PREFIX}${name}`] }, { host: hostWith([name]) });
        const exit = await group.commandExit(bounded());
        if (exit.kind !== 'exit' || exit.code !== 0) outside.push(index);
        group.release();
      }
      expect(outside).toEqual([]);
    },
    BORN_IN_JOB_TIMEOUT_MS,
  );

  it('T-JO-5: the job name opens while a member lives and not afterwards, and a taken name is refused as name-taken', async () => {
    const name = systemRandom.hex(16);
    const job = `${JOB_PREFIX}${name}`;
    const { group } = await started(node(LONG_SLEEP), { host: hostWith([name]) });
    expect(group.job).toBe(job);
    const attached = await attachKept(hostWith(), job, bounded());
    expect(attached.kind).toBe('attached');
    if (attached.kind === 'attached') {
      const listed = await attached.group.members(bounded());
      expect(listed.kind === 'members' && listed.pids.length > 0).toBe(true);
      attached.group.release();
    }
    expect(await launch(node(LONG_SLEEP), { host: hostWith([name]) })).toMatchObject({ kind: 'refused', reason: 'name-taken' });
    expect(await stop(group)).toBe('terminated');
    await eventually(async () => (await attachKept(hostWith(), job, bounded())).kind === 'absent', 'the job name no longer opens');
  });

  it('T-JO-6: a process created through Win32_Process.Create is outside the job and is found as a holder of the marker', async () => {
    const marker = path.join(root, 'jo6.marker');
    const pidFile = path.join(root, 'jo6.pid');
    const holderScript = path.join(root, 'jo6-holder.ps1');
    const creatorScript = path.join(root, 'jo6-creator.ps1');
    fs.writeFileSync(marker, '');
    fs.writeFileSync(holderScript, `$held = [System.IO.File]::Open('${marker}', 'Open', 'Read', 'ReadWrite,Delete')\nSet-Content -LiteralPath '${pidFile}' -Value $PID -NoNewline\nStart-Sleep -Seconds 600\n`);
    fs.writeFileSync(
      creatorScript,
      `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${holderScript}"' } | Out-Null\nStart-Sleep -Seconds 600\n`,
    );
    const { group } = await started({ file: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', creatorScript] }, { marker });
    const outsider = await grandchildOf(pidFile);
    try {
      const listed = await group.members(bounded());
      expect(listed.kind === 'members' && !listed.pids.includes(outsider)).toBe(true);
      const inspector = createWindowsInspector({ timing: systemWaitTiming, run: nodeCommandRunner, env: process.env, groups: createKeptGroupControl(hostWith()), alive: isAlive });
      const holders = await inspector.holdersOf(marker, { signal: bounded() });
      expect(holders.kind === 'value' && holders.value.includes(outsider)).toBe(true);
      expect(await stop(group)).toBe('terminated');
      expect(isAlive(outsider)).toBe(true);
    } finally {
      process.kill(outsider);
    }
  });

  it('T-JO-7: inside an outer job that refuses nesting the product reports containment-unavailable and the command does not run', async () => {
    const ran = path.join(root, 'jo7.ran');
    const launched = await productLaunch(node(`require('node:fs').writeFileSync(${JSON.stringify(ran)}, 'ran');`), new AbortController().signal, {
      spawnProcess: ((file: string, args: readonly string[], options: object) => spawn(uiLimitedRun, [file, ...args], options)) as unknown as NonNullable<LaunchOptions['spawnProcess']>,
    });
    const failure = await launched.exited.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(GroupContainmentError);
    expect(failure).toMatchObject({ reason: 'containment-unavailable' });
    expect(fs.existsSync(ran)).toBe(false);
  });

  const RENAME_FORMS = ['classic', 'posix'] as const;

  const extended = (file: string): string => `\\\\?\\${file}`;

  const renameError = (form: (typeof RENAME_FORMS)[number], from: string, to: string): number => {
    const ran = spawnSync(renameProbe, [form, extended(from), extended(to)], { timeout: WAIT_MS, windowsHide: true });
    if (ran.error !== undefined) throw ran.error;
    if (ran.status === null) throw new Error(`the rename probe did not end within ${WAIT_MS} ms`);
    return ran.status;
  };

  const renamesBothWays = (from: string, to: string): Record<string, number> => {
    const errors: Record<string, number> = {};
    for (const form of RENAME_FORMS) {
      const error = renameError(form, from, to);
      errors[form] = error;
      if (error === 0) expect(renameError('classic', to, from)).toBe(0);
    }
    return errors;
  };

  const endedGroup = async (group: KeptGroup, keeperPid: number): Promise<void> => {
    expect(await stop(group)).toBe('terminated');
    await eventually(() => !isAlive(keeperPid), 'the keeper that held the pins ended');
  };

  it('T-JO-10 M-ancestor: an ancestor of a pinned folder cannot be renamed by either rename form while the command lives, and can after the group ended', async () => {
    const ancestor = path.join(root, 'jo10-ancestor');
    const pin = path.join(ancestor, 'middle', 'pinned');
    fs.mkdirSync(pin, { recursive: true });
    const moved = path.join(root, 'jo10-ancestor-moved');
    const { group, process: keeperProcess } = await started(node(LONG_SLEEP), { pins: [pin] });
    const held = renamesBothWays(ancestor, moved);
    expect(held.classic).not.toBe(0);
    expect(held.posix).not.toBe(0);
    expect(fs.existsSync(pin)).toBe(true);
    await endedGroup(group, keeperProcess.pid);
    expect(renamesBothWays(ancestor, moved)).toEqual({ classic: 0, posix: 0 });
  });

  it('T-JO-10 M-self: the pinned folder itself cannot be renamed by either rename form nor deleted while the command lives, and can after the group ended', async () => {
    const pin = path.join(root, 'jo10-self', 'objects');
    fs.mkdirSync(pin, { recursive: true });
    const moved = path.join(root, 'jo10-self', 'objects-moved');
    const { group, process: keeperProcess } = await started(node(LONG_SLEEP), { pins: [pin] });
    const held = renamesBothWays(pin, moved);
    expect(held.classic).not.toBe(0);
    expect(held.posix).not.toBe(0);
    expect(() => fs.rmdirSync(pin)).toThrow();
    expect(fs.existsSync(pin)).toBe(true);
    await endedGroup(group, keeperProcess.pid);
    expect(renamesBothWays(pin, moved)).toEqual({ classic: 0, posix: 0 });
    fs.rmdirSync(pin);
    expect(fs.existsSync(pin)).toBe(false);
  });

  it('T-JO-11: a missing pin fails the launch with pin-unavailable and its index, and the command does not run', async () => {
    const present = path.join(root, 'jo11-present');
    fs.mkdirSync(present, { recursive: true });
    const missing = path.join(present, 'absent');
    const ran = path.join(root, 'jo11.ran');
    const launched = await launch(node(`require('node:fs').writeFileSync(${JSON.stringify(ran)}, 'ran');`), { pins: [present, missing] });
    expect(launched).toMatchObject({ kind: 'refused', reason: 'pin-unavailable', systemError: 2, pin: missing });
    const signal = bounded();
    const exitCode = await Promise.race([
      launched.process.exited,
      new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error(`the refusing keeper did not end within ${WAIT_MS} ms`)), { once: true })),
    ]);
    expect(exitCode).toBe(0x4d4b000a);
    expect(fs.existsSync(ran)).toBe(false);
  });

  it('T-JO-12: a pin that is a junction holds the junction, not its target', async () => {
    const target = path.join(root, 'jo12-target');
    const junction = path.join(root, 'jo12-junction');
    fs.mkdirSync(target, { recursive: true });
    fs.symlinkSync(target, junction, 'junction');
    const { group, process: keeperProcess } = await started(node(LONG_SLEEP), { pins: [junction] });
    expect(renamesBothWays(target, path.join(root, 'jo12-target-moved'))).toEqual({ classic: 0, posix: 0 });
    const held = renamesBothWays(junction, path.join(root, 'jo12-junction-moved'));
    expect(held.classic).not.toBe(0);
    expect(held.posix).not.toBe(0);
    await endedGroup(group, keeperProcess.pid);
  });

  it('T-JO-13: 9000 pins are held, the last one as surely as the first', async () => {
    const folder = path.join(root, 'jo13');
    fs.mkdirSync(folder, { recursive: true });
    const pins = Array.from({ length: 9000 }, (_, index) => path.join(folder, `pin-${index}`));
    for (const pin of pins) fs.writeFileSync(pin, '');
    const { group, process: keeperProcess } = await started(node(LONG_SLEEP), { pins });
    for (const pin of [pins[0] ?? '', pins[8999] ?? '']) {
      const held = renamesBothWays(pin, `${pin}-moved`);
      expect(held.classic).not.toBe(0);
      expect(held.posix).not.toBe(0);
    }
    await endedGroup(group, keeperProcess.pid);
  });

  it('T-JO-14: the command does not inherit a pin handle: the keeper holds the pinned file and the command does not', async () => {
    const pin = path.join(root, 'jo14.pinned');
    fs.writeFileSync(pin, '');
    const { group, commandPid, process: keeperProcess } = await started(node(LONG_SLEEP), { pins: [pin] });
    const inspector = createWindowsInspector({ timing: systemWaitTiming, run: nodeCommandRunner, env: process.env, groups: createKeptGroupControl(hostWith()), alive: isAlive });
    const holders = await inspector.holdersOf(pin, { signal: bounded() });
    expect(holders.kind).toBe('value');
    if (holders.kind === 'value') {
      expect(holders.value).toContain(keeperProcess.pid);
      expect(holders.value).not.toContain(commandPid);
    }
    await endedGroup(group, keeperProcess.pid);
  });
});
