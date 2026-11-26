import { describe, expect, it } from 'vitest';
import { GroupContainmentError } from '@momonga/foundation';
import type { SandboxedProcess } from '@momonga/sandbox';
import { MxcFailureError, runMxcLaunch } from '../src/mxc.ts';
import type { MxcLaunch } from '../src/mxc.ts';
import { settle } from '../../foundation/test/support/fake-keeper.ts';
import { collect } from './helpers.ts';
import { COMMAND_PID, KEEPER_PID, KILL_GRACE_MS, WINDOWS_NEEDS, envelope, keptWorld, runningKeeper } from './mxc-stand-ins.ts';
import type { KeptSpawn, KeptWorld } from './mxc-stand-ins.ts';

const WXC_EXEC = 'C:\\Users\\me\\AppData\\Local\\momonga\\executables\\mxc-executor-0123456789abcdef\\wxc-exec.exe';
const CONFIG = 'C:\\Users\\me\\AppData\\Local\\momonga\\tmp\\spawn\\mxc-ab12\\request.json';
const PIN = 'C:\\repo\\.git';
const ENV = { ...WINDOWS_NEEDS, TEMP: 'C:\\s', TMP: 'C:\\s' };

type Prepared = MxcLaunch & { disposed: () => number };

const preparedOf = (pins: readonly string[] = [PIN], cleanupFailure?: Error): Prepared => {
  let disposed = 0;
  return {
    file: WXC_EXEC,
    args: ['--config', CONFIG],
    cwd: 'C:\\repo',
    env: ENV,
    pins,
    dispose: () => {
      disposed += 1;
      if (cleanupFailure !== undefined) throw cleanupFailure;
    },
    disposed: () => disposed,
  };
};

const startIn = (world: KeptWorld, prepared: Prepared): Promise<SandboxedProcess> =>
  runMxcLaunch(prepared, { signal: world.controller.signal, killGraceMs: KILL_GRACE_MS, groupPort: world.port, spawnProcess: world.spawnProcess, timing: world.timing });

const refusingSpawn = (failure: Error): NonNullable<KeptWorld['spawnProcess']> =>
  (() => {
    throw failure;
  }) as unknown as NonNullable<KeptWorld['spawnProcess']>;

const rejectionOf = (starting: Promise<unknown>): Promise<unknown> =>
  starting.then(
    () => undefined,
    (error: unknown) => error,
  );

const keeperSpawn = (world: KeptWorld): KeptSpawn => world.spawned[0] as KeptSpawn;

const ending = async (child: SandboxedProcess) => {
  const [stdout, stderr, exited] = await Promise.allSettled([collect(child.stdout), collect(child.stderr), child.exited]);
  return { stdout, stderr, exited };
};

describe('wxc-exec started through the keeper', () => {
  it('starts the keeper with wxc-exec, --config and the path after --, and the pins in its words and on its pipe', async () => {
    const world = keptWorld(runningKeeper(() => [COMMAND_PID]));
    const child = await startIn(world, preparedOf());
    child.exited.catch(() => undefined);
    await settle();
    expect(child.pid).toBe(KEEPER_PID);
    expect(world.spawned).toHaveLength(1);
    const { args, options } = keeperSpawn(world);
    expect(args[0]).toBe('launch');
    expect(args.slice(5)).toStrictEqual(['-', '17', '--', WXC_EXEC, '--config', CONFIG]);
    expect(options).toMatchObject({ cwd: 'C:\\repo', env: ENV });
    const written = world.fake.keepers[0]?.written ?? [];
    expect(written).toHaveLength(1);
    expect(Array.from(written[0] as Uint8Array)).toStrictEqual([...new TextEncoder().encode('\\\\?\\C:\\repo\\.git'), 0]);
  });

  it('resolves with 4294967295 and passes stderr through unchanged when it ends with a backend_unavailable envelope, and cleans up once', async () => {
    let members = [COMMAND_PID];
    const world = keptWorld(runningKeeper(() => members));
    const prepared = preparedOf();
    const child = await startIn(world, prepared);
    const finishing = ending(child);
    await settle();
    const tail = `\r\n${envelope('backend_unavailable', 'Windows ProcessContainer requires native PSEC denied-path support for this request')}\r\n`;
    keeperSpawn(world).stderr.end(tail);
    keeperSpawn(world).stdout.end();
    members = [];
    world.fake.keepers[0]?.say('exit 4294967295\n');
    expect(await finishing).toStrictEqual({
      stdout: { status: 'fulfilled', value: '' },
      stderr: { status: 'fulfilled', value: tail },
      exited: { status: 'fulfilled', value: { code: 4294967295, signal: null, stop: 'confirmed' } },
    });
    expect(prepared.disposed()).toBe(1);
  });

  it('gives the streams of the launched process themselves, with no stream put between', async () => {
    const world = keptWorld(runningKeeper(() => [COMMAND_PID]));
    const child = await startIn(world, preparedOf());
    child.exited.catch(() => undefined);
    await settle();
    expect(child.stdout).toBe(keeperSpawn(world).stdout);
    expect(child.stderr).toBe(keeperSpawn(world).stderr);
  });

  it('resolves with 4294967295 when the last line is a backend_error envelope, which MXC can report after the command ran', async () => {
    let members = [COMMAND_PID];
    const world = keptWorld(runningKeeper(() => members));
    const child = await startIn(world, preparedOf());
    const finishing = ending(child);
    await settle();
    const tail = `${envelope('backend_error', 'wait failed: 6')}\n`;
    keeperSpawn(world).stderr.end(tail);
    keeperSpawn(world).stdout.end();
    members = [];
    world.fake.keepers[0]?.say('exit 4294967295\n');
    const outcome = await finishing;
    expect(outcome.exited).toStrictEqual({ status: 'fulfilled', value: { code: 4294967295, signal: null, stop: 'confirmed' } });
    expect(outcome.stderr).toStrictEqual({ status: 'fulfilled', value: tail });
  });

  it('rejects naming the pin when the keeper cannot open it, starts nothing more, and cleans up once', async () => {
    const world = keptWorld((keeper) => keeper.say('failed pin-unavailable 32 0\n'));
    const prepared = preparedOf();
    const child = await startIn(world, prepared);
    const failure = await child.exited.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(GroupContainmentError);
    expect(failure).toMatchObject({ reason: 'pin-unavailable', systemError: 32 });
    expect((failure as Error).message).toBe('the command was not started: C:\\repo\\.git could not be opened to keep it in place while the command runs (Windows error 32: another program has it open)');
    expect(failure).not.toBeInstanceOf(MxcFailureError);
    expect(prepared.disposed()).toBe(1);
    expect(world.fake.keepers).toHaveLength(1);
  });

  it('resolves with code 1 and the output unchanged when the keeper reports exit 1 and there is no envelope', async () => {
    let members = [COMMAND_PID];
    const world = keptWorld(runningKeeper(() => members));
    const prepared = preparedOf();
    const child = await startIn(world, prepared);
    const finishing = ending(child);
    await settle();
    keeperSpawn(world).stdout.end('half\r\n');
    keeperSpawn(world).stderr.end('Get-Item: Cannot find path\r\n');
    members = [];
    world.fake.keepers[0]?.say('exit 1\n');
    expect(await finishing).toStrictEqual({
      stdout: { status: 'fulfilled', value: 'half\r\n' },
      stderr: { status: 'fulfilled', value: 'Get-Item: Cannot find path\r\n' },
      exited: { status: 'fulfilled', value: { code: 1, signal: null, stop: 'confirmed' } },
    });
    expect(prepared.disposed()).toBe(1);
  });

  it('rejects with the very error of a launch that fails before any process exists, and cleans up once', async () => {
    const world = keptWorld(runningKeeper(() => [COMMAND_PID]));
    const spawnFailure = new Error('spawn wxc-exec ENOENT');
    const prepared = preparedOf();
    const failure = await rejectionOf(startIn({ ...world, spawnProcess: refusingSpawn(spawnFailure) }, prepared));
    expect(failure).toBe(spawnFailure);
    expect(prepared.disposed()).toBe(1);
  });

  it('rejects with an AggregateError holding the launch error and the cleanup error, both messages joined by a semicolon, when the cleanup fails too', async () => {
    const world = keptWorld(runningKeeper(() => [COMMAND_PID]));
    const spawnFailure = new Error('spawn wxc-exec ENOENT');
    const cleanupFailure = new Error('the configuration folder could not be removed');
    const prepared = preparedOf([PIN], cleanupFailure);
    const failure = await rejectionOf(startIn({ ...world, spawnProcess: refusingSpawn(spawnFailure) }, prepared));
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toStrictEqual([spawnFailure, cleanupFailure]);
    expect((failure as AggregateError).errors[0]).toBe(spawnFailure);
    expect((failure as AggregateError).errors[1]).toBe(cleanupFailure);
    expect((failure as Error).message).toBe('spawn wxc-exec ENOENT; the configuration folder could not be removed');
    expect(prepared.disposed()).toBe(1);
  });
});
