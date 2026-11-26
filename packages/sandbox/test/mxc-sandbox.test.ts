import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nodeFilesystemPort } from '@momonga/sandbox';
import type { Sandbox, SandboxCommand, SandboxPolicy, SandboxedProcess } from '@momonga/sandbox';
import { NEVER_CANCELLED, REAL_PROCESS_TEST_TIMEOUT_MS, killGroupsForCleanup, testKernelLock, waitForFile } from '@momonga/testkit';
import { createMxcSandbox, prepareMxcLaunch } from '../src/mxc.ts';
import { planMxc } from '../src/mxc-plan.ts';
import { mxcRequestOf } from '../src/mxc-request.ts';
import { collect, run } from './helpers.ts';
import { KILL_GRACE_MS, RECORDING_BODY, WINDOWS_NEEDS, envelope, mxcWorld, recordingRandom } from './mxc-stand-ins.ts';
import type { MxcWorld } from './mxc-stand-ins.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const READY_BOUND_MS = REAL_PROCESS_TEST_TIMEOUT_MS / 2;

let worlds: MxcWorld[] = [];
let spawned: SandboxedProcess[] = [];

afterEach(async () => {
  try {
    await killGroupsForCleanup(spawned.map((child) => child.pgid));
  } finally {
    for (const world of worlds) world.dispose();
    worlds = [];
    spawned = [];
  }
});

const newWorld = (): MxcWorld => {
  const world = mxcWorld();
  worlds.push(world);
  return world;
};

const sandboxOf = (world: MxcWorld, body: string, extra: Partial<Parameters<typeof createMxcSandbox>[0]> = {}): Sandbox =>
  createMxcSandbox({
    executable: () => world.standIn(body),
    tmpRoot: world.tmpRoot,
    lock: testKernelLock(),
    killGraceMs: KILL_GRACE_MS,
    readRoots: () => [world.base],
    protectedAreas: [],
    flavour: 'posix',
    ...extra,
  });

const commandOf = (world: MxcWorld, extra: Partial<SandboxCommand> = {}): SandboxCommand => ({
  argv: ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', '-NoProfile', '-Command', 'Get-Location'],
  cwd: world.work,
  env: { PATH: '/usr/bin:/bin', ...WINDOWS_NEEDS },
  ...extra,
});

const started = async (sandbox: Sandbox, command: SandboxCommand, policy: SandboxPolicy, signal: AbortSignal = NEVER_CANCELLED): Promise<SandboxedProcess> => {
  const child = await sandbox.spawn(command, policy, signal);
  spawned.push(child);
  return child;
};

const outcomeOf = async (child: SandboxedProcess) => {
  const [stdout, stderr, exited] = await Promise.allSettled([collect(child.stdout), collect(child.stderr), child.exited]);
  return { stdout, stderr, exited };
};

const refusalOf = async (spawning: Promise<unknown>): Promise<unknown> =>
  spawning.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('the configuration file', () => {
  it('(㊱j) lies in its own mxc- folder under the temporary root, is the only file there, and is named by --config', async () => {
    const world = newWorld();
    const child = await started(sandboxOf(world, RECORDING_BODY), commandOf(world, { tmpDir: world.sessionTmp }), world.sessionPolicy());
    expect((await run(child)).code).toBe(0);
    const args = (world.logged('args') ?? '').split('\n').filter((line) => line !== '');
    expect(args).toHaveLength(2);
    expect(args[0]).toBe('--config');
    const config = args[1] as string;
    expect(path.basename(config)).toBe('request.json');
    expect(path.dirname(path.dirname(config))).toBe(world.tmpRoot);
    expect(path.basename(path.dirname(config))).toMatch(/^mxc-/);
    expect((world.logged('config-folder') ?? '').split('\n').filter((line) => line !== '')).toStrictEqual(['request.json']);
  });

  it('(㊱j) holds exactly the request of the plan for this command, written as UTF-8 JSON without a BOM', async () => {
    const world = newWorld();
    const { random, handed } = recordingRandom(3);
    const command = commandOf(world, { tmpDir: world.sessionTmp, env: { PATH: '/usr/bin:/bin', ...WINDOWS_NEEDS, Temp: '/elsewhere' } });
    const child = await started(sandboxOf(world, RECORDING_BODY, { random }), command, world.sessionPolicy());
    expect((await run(child)).code).toBe(0);
    const bytes = fs.readFileSync(path.join(world.log, 'request.json'));
    expect([...bytes.subarray(0, 3)]).not.toStrictEqual([0xef, 0xbb, 0xbf]);
    const written = JSON.parse(bytes.toString('utf8')) as { containerId: string };
    expect(handed.map((hex) => `momonga-${hex}`)).toContain(written.containerId);
    const plan = await planMxc(world.sessionPolicy(), { tmpDir: world.sessionTmp, readRoots: [world.base], protectedAreas: [] }, NEVER_CANCELLED, nodeFilesystemPort(testKernelLock()), 'posix');
    const env = { PATH: '/usr/bin:/bin', ...WINDOWS_NEEDS, TEMP: world.sessionTmp, TMP: world.sessionTmp };
    expect(written).toStrictEqual(JSON.parse(JSON.stringify(mxcRequestOf(plan, { argv: command.argv, cwd: world.work, env }, written.containerId))));
    expect(bytes.toString('utf8')).toBe(JSON.stringify(mxcRequestOf(plan, { argv: command.argv, cwd: world.work, env }, written.containerId)));
    expect(written).not.toHaveProperty(['process', 'timeout']);
  });

  it('(㊱j) is private to the person: its folder is 0700 and the file is 0600', async () => {
    const world = newWorld();
    const child = await started(sandboxOf(world, RECORDING_BODY), commandOf(world, { tmpDir: world.sessionTmp }), world.sessionPolicy());
    expect((await run(child)).code).toBe(0);
    expect(world.logged('directory-mode')).toMatch(/^drwx------/);
    expect(world.logged('file-mode')).toMatch(/^-rw-------/);
  });

  it('(㊱j) exists while the program runs and is gone with its folder after the command has ended', async () => {
    const world = newWorld();
    const child = await started(sandboxOf(world, RECORDING_BODY), commandOf(world, { tmpDir: world.sessionTmp }), world.sessionPolicy());
    expect((await run(child)).code).toBe(0);
    expect(world.logged('request.json')).toBeDefined();
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });

  it('(㊱j) a new folder for every command: two commands get two different files', async () => {
    const world = newWorld();
    const sandbox = sandboxOf(world, `${RECORDING_BODY}\nprintf "%s\\n" "$2" >> "$LOG/configs"`);
    for (let index = 0; index < 2; index += 1) expect((await run(await started(sandbox, commandOf(world, { tmpDir: world.sessionTmp }), world.sessionPolicy()))).code).toBe(0);
    const configs = (world.logged('configs') ?? '').split('\n').filter((line) => line !== '');
    expect(configs).toHaveLength(2);
    expect(new Set(configs).size).toBe(2);
  });

  it('(㊱j) the folder made by prepareMxcLaunch holds the file named in its arguments until it is disposed', async () => {
    const world = newWorld();
    const prepared = await prepareMxcLaunch({
      file: '/opt/wxc-exec',
      command: commandOf(world, { tmpDir: world.sessionTmp }),
      policy: world.sessionPolicy(),
      signal: NEVER_CANCELLED,
      tmpRoot: world.tmpRoot,
      lock: testKernelLock(),
      readRoots: () => [world.base],
      protectedAreas: [],
      flavour: 'posix',
    });
    expect(prepared.file).toBe('/opt/wxc-exec');
    expect(prepared.args[0]).toBe('--config');
    const config = prepared.args[1] as string;
    expect(prepared.args).toHaveLength(2);
    expect(fs.readdirSync(path.dirname(config))).toStrictEqual(['request.json']);
    expect(prepared.cwd).toBe(world.work);
    expect(prepared.pins).toStrictEqual([]);
    expect(prepared.env).toStrictEqual({ PATH: '/usr/bin:/bin', ...WINDOWS_NEEDS, TEMP: world.sessionTmp, TMP: world.sessionTmp });
    await prepared.dispose();
    expect(fs.existsSync(path.dirname(config))).toBe(false);
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });
});

describe('the paths the command may write', () => {
  it('(㊱f) are exactly the workspace and the session temporary folder, as the plan computes them', async () => {
    const world = newWorld();
    const child = await started(sandboxOf(world, RECORDING_BODY), commandOf(world, { tmpDir: world.sessionTmp }), world.sessionPolicy());
    expect((await run(child)).code).toBe(0);
    const written = JSON.parse(world.logged('request.json') ?? '{}') as { filesystem: { readwritePaths: string[]; readonlyPaths: string[]; deniedPaths: string[] } };
    expect([...written.filesystem.readwritePaths].sort()).toStrictEqual([world.sessionTmp, world.work].sort());
    const plan = await planMxc(world.sessionPolicy(), { tmpDir: world.sessionTmp, readRoots: [world.base], protectedAreas: [] }, NEVER_CANCELLED, nodeFilesystemPort(testKernelLock()), 'posix');
    expect(written.filesystem).toStrictEqual({ readwritePaths: plan.readwritePaths, readonlyPaths: plan.readonlyPaths, deniedPaths: plan.deniedPaths });
  });

  it('(㊱f) are the workspace and the owned scratch folder when the command has no session folder', async () => {
    const world = newWorld();
    const child = await started(sandboxOf(world, RECORDING_BODY), commandOf(world), world.policy());
    expect((await run(child)).code).toBe(0);
    const written = JSON.parse(world.logged('request.json') ?? '{}') as { filesystem: { readwritePaths: string[] } };
    expect([...written.filesystem.readwritePaths].sort()).toStrictEqual([world.logged('TEMP'), world.work].sort());
  });
});

describe('TEMP and TMP', () => {
  it('(㊱g) point to the session temporary folder, in the request and for the program, replacing the ones of the command', async () => {
    const world = newWorld();
    const command = commandOf(world, { tmpDir: world.sessionTmp, env: { PATH: '/usr/bin:/bin', ...WINDOWS_NEEDS, Temp: '/a', tmp: '/b' } });
    const child = await started(sandboxOf(world, RECORDING_BODY), command, world.sessionPolicy());
    expect((await run(child)).code).toBe(0);
    expect(world.logged('TEMP')).toBe(world.sessionTmp);
    expect(world.logged('TMP')).toBe(world.sessionTmp);
    const written = JSON.parse(world.logged('request.json') ?? '{}') as { process: { env: string[] } };
    expect(written.process.env.filter((entry) => /^te?mp=/i.test(entry))).toStrictEqual([`TEMP=${world.sessionTmp}`, `TMP=${world.sessionTmp}`]);
    expect(fs.existsSync(world.sessionTmp)).toBe(true);
  });

  it('(㊱g) point to an owned sandbox- folder under the temporary root without a session folder, which exists during the run and is gone after', async () => {
    const world = newWorld();
    const child = await started(sandboxOf(world, RECORDING_BODY), commandOf(world), world.policy());
    expect((await run(child)).code).toBe(0);
    const temp = world.logged('TEMP') ?? '';
    expect(path.dirname(temp)).toBe(world.tmpRoot);
    expect(path.basename(temp)).toMatch(/^sandbox-[0-9a-f]+$/);
    expect(world.logged('TMP')).toBe(temp);
    expect(world.logged('temp-existed')).toBe('yes\n');
    const written = JSON.parse(world.logged('request.json') ?? '{}') as { process: { env: string[] } };
    expect(written.process.env.filter((entry) => /^te?mp=/i.test(entry))).toStrictEqual([`TEMP=${temp}`, `TMP=${temp}`]);
    expect(fs.existsSync(temp)).toBe(false);
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });
});

describe('the output of the program', () => {
  it('(㊱k) keeps a warning line of MXC on stderr byte for byte, and the exit 0', async () => {
    const world = newWorld();
    const warning = '\n{"warning":{"message":"telemetry: ETW provider registration failed"}}\n';
    const body = `printf 'done\\n'\nprintf '%s' '${warning}' >&2\nexit 0`;
    const result = await run(await started(sandboxOf(world, body), commandOf(world, { tmpDir: world.sessionTmp }), world.sessionPolicy()));
    expect(result).toStrictEqual({ stdout: 'done\n', stderr: warning, code: 0, signal: null, stop: 'confirmed' });
  });

  it('passes stdout, stderr and the exit code of the command through', async () => {
    const world = newWorld();
    const result = await run(await started(sandboxOf(world, "printf 'out\\n'\nprintf 'err\\n' >&2\nexit 3"), commandOf(world, { tmpDir: world.sessionTmp }), world.sessionPolicy()));
    expect(result).toStrictEqual({ stdout: 'out\n', stderr: 'err\n', code: 3, signal: null, stop: 'confirmed' });
  });

  it.each([['backend_error'], ['lifecycle_failed']])('passes an envelope of %s with exit 1 through as the output of the command', async (code) => {
    const world = newWorld();
    const tail = `\n${envelope(code, 'wait failed: 6')}\n`;
    const result = await run(await started(sandboxOf(world, `printf 'partial\\n'\nprintf '%s' '${tail}' >&2\nexit 1`), commandOf(world, { tmpDir: world.sessionTmp }), world.sessionPolicy()));
    expect(result).toStrictEqual({ stdout: 'partial\n', stderr: tail, code: 1, signal: null, stop: 'confirmed' });
  });
});

describe('a failure of MXC before the command', () => {
  it.each([['malformed_request'], ['policy_validation'], ['unsupported_containment'], ['backend_unavailable']])(
    'passes an envelope of %s as the last stderr line with exit 1 through unchanged: exited resolves with code 1, and both folders are removed',
    async (code) => {
      const world = newWorld();
      const tail = `log line\n\n${envelope(code, 'readwritePaths[1] does not exist')}\n`;
      const child = await started(sandboxOf(world, `printf '%s' '${tail}' >&2\nexit 1`), commandOf(world), world.policy());
      expect(await outcomeOf(child)).toStrictEqual({
        stdout: { status: 'fulfilled', value: '' },
        stderr: { status: 'fulfilled', value: tail },
        exited: { status: 'fulfilled', value: { code: 1, signal: null, stop: 'confirmed' } },
      });
      expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
    },
  );
});

describe('a refusal before the start leaves nothing behind and starts nothing', () => {
  const ranMarker = 'touch "$LOG/ran"';

  it('rejects when the program cannot be named, before any folder exists', async () => {
    const world = newWorld();
    const cause = new Error('/cache/wxc-exec does not match the embedded MXC executor, so it was not started');
    const sandbox = sandboxOf(world, ranMarker, {
      executable: () => {
        throw cause;
      },
    });
    expect(await refusalOf(started(sandbox, commandOf(world, { tmpDir: world.sessionTmp }), world.sessionPolicy()))).toBe(cause);
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });

  it('rejects a policy that names hosts with the committed text', async () => {
    const world = newWorld();
    const error = await refusalOf(started(sandboxOf(world, ranMarker), commandOf(world, { tmpDir: world.sessionTmp }), world.sessionPolicy({ network: { loopbackPort: 9 } })));
    expect(error).toMatchObject({
      name: 'SandboxPolicyError',
      code: 'named_hosts_unsupported',
      message: 'the command may reach only the hosts it was granted, and the Windows sandbox (MXC) cannot restrict traffic to named hosts, so the command was not started',
    });
    expect(world.logged('ran')).toBeUndefined();
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });

  it('rejects a missing workspace with the text the other sandboxes give', async () => {
    const world = newWorld();
    const missing = path.join(world.base, 'gone');
    const error = await refusalOf(started(sandboxOf(world, ranMarker), commandOf(world, { tmpDir: world.sessionTmp }), world.sessionPolicy({ writableRoots: [missing, world.sessionTmp] })));
    expect(error).toMatchObject({ name: 'SandboxPolicyError', code: 'writable_root_missing', message: `writable root does not exist or is not a directory: ${missing}` });
    expect(world.logged('ran')).toBeUndefined();
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });

  it('rejects a session folder that is not one of the read-allowed entries, as the other sandboxes validate it', async () => {
    const world = newWorld();
    const error = await refusalOf(started(sandboxOf(world, ranMarker), commandOf(world, { tmpDir: world.sessionTmp }), world.sessionPolicy({ readAllowed: [] })));
    expect(error).toMatchObject({ name: 'SandboxPolicyError', code: 'session_tmp_not_read_allowed' });
    expect(world.logged('ran')).toBeUndefined();
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });

  it('rejects a session folder that does not exist', async () => {
    const world = newWorld();
    const missing = path.join(world.sessionsRoot, 'no-session');
    const error = await refusalOf(started(sandboxOf(world, ranMarker), commandOf(world, { tmpDir: missing }), world.sessionPolicy({ writableRoots: [world.work], readAllowed: [missing] })));
    expect(error).toMatchObject({ name: 'SandboxPolicyError', code: 'writable_root_missing', message: `writable root does not exist or is not a directory: ${missing}` });
    expect(world.logged('ran')).toBeUndefined();
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });

  it('rejects when the temporary root does not exist', async () => {
    const world = newWorld();
    const absentRoot = path.join(world.base, 'absent-root');
    const error = await refusalOf(started(sandboxOf(world, ranMarker, { tmpRoot: absentRoot }), commandOf(world), world.policy()));
    expect(error).toMatchObject({ code: 'ENOENT' });
    expect(world.logged('ran')).toBeUndefined();
    expect(fs.existsSync(absentRoot)).toBe(false);
  });

  it('rejects when the configuration folder cannot be made under a temporary root that is not writable, with a session folder', async () => {
    const world = newWorld();
    fs.chmodSync(world.tmpRoot, 0o500);
    const error = await refusalOf(started(sandboxOf(world, ranMarker), commandOf(world, { tmpDir: world.sessionTmp }), world.sessionPolicy()));
    fs.chmodSync(world.tmpRoot, 0o700);
    expect(error).toMatchObject({ code: 'EACCES' });
    expect(world.logged('ran')).toBeUndefined();
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
    expect(fs.readdirSync(world.sessionTmp)).toStrictEqual([]);
  });

  it('rejects when the temporary root is not writable, without a session folder', async () => {
    const world = newWorld();
    fs.chmodSync(world.tmpRoot, 0o500);
    const error = await refusalOf(started(sandboxOf(world, ranMarker), commandOf(world), world.policy()));
    fs.chmodSync(world.tmpRoot, 0o700);
    expect(error).toMatchObject({ code: 'EACCES' });
    expect(world.logged('ran')).toBeUndefined();
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });

  it('rejects an environment the request refuses and removes both folders', async () => {
    const world = newWorld();
    const error = await refusalOf(started(sandboxOf(world, ranMarker), commandOf(world, { env: { PATH: '/usr/bin:/bin' } }), world.policy()));
    expect(error).toMatchObject({ name: 'SandboxPolicyError', code: 'mxc_request_invalid' });
    expect(world.logged('ran')).toBeUndefined();
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });

  it('rejects with the reason of the signal when it is aborted before the start', async () => {
    const world = newWorld();
    const controller = new AbortController();
    const reason = new Error('the turn ended');
    controller.abort(reason);
    expect(await refusalOf(started(sandboxOf(world, ranMarker), commandOf(world), world.policy(), controller.signal))).toBe(reason);
    expect(world.logged('ran')).toBeUndefined();
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });

  it('rejects with the very error the read roots throw and removes both folders', async () => {
    const world = newWorld();
    const cause = new Error('the read roots could not be listed');
    const sandbox = sandboxOf(world, ranMarker, {
      readRoots: () => {
        throw cause;
      },
    });
    expect(await refusalOf(started(sandbox, commandOf(world), world.policy()))).toBe(cause);
    expect(world.logged('ran')).toBeUndefined();
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });

  it('rejects with the very error the read roots reject with and removes both folders', async () => {
    const world = newWorld();
    const cause = new Error('the read roots could not be listed');
    const sandbox = sandboxOf(world, ranMarker, { readRoots: () => Promise.reject(cause) });
    expect(await refusalOf(started(sandbox, commandOf(world), world.policy()))).toBe(cause);
    expect(world.logged('ran')).toBeUndefined();
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });

  it('rejects with the reason of the signal when it is aborted while the read roots are pending and removes both folders', async () => {
    const world = newWorld();
    const controller = new AbortController();
    const reason = new Error('the turn ended');
    const entered = Promise.withResolvers<void>();
    const sandbox = sandboxOf(world, ranMarker, {
      readRoots: () => {
        entered.resolve();
        return new Promise<readonly string[]>(() => undefined);
      },
    });
    const spawning = refusalOf(started(sandbox, commandOf(world), world.policy(), controller.signal));
    await entered.promise;
    controller.abort(reason);
    expect(await spawning).toBe(reason);
    expect(world.logged('ran')).toBeUndefined();
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });
});

describe('an abort while the program runs', () => {
  it('ends the command as stopped by the abort and removes both folders', async () => {
    const world = newWorld();
    const ready = path.join(world.log, 'ready');
    const controller = new AbortController();
    const child = await started(sandboxOf(world, `touch '${ready}'\nexec /usr/bin/tail -f /dev/null`), commandOf(world), world.policy(), controller.signal);
    const finishing = outcomeOf(child);
    await waitForFile(ready, { description: 'the stand-in to start', boundMs: READY_BOUND_MS });
    controller.abort();
    const outcome = await finishing;
    expect(outcome.exited).toMatchObject({ status: 'fulfilled', value: { killedBy: 'abort', stop: 'confirmed' } });
    expect(world.leftIn(world.tmpRoot)).toStrictEqual([]);
  });
});

describe('the sandbox', () => {
  it('is of the kind mxc and has no sweep and no recovery', () => {
    const world = newWorld();
    const sandbox = sandboxOf(world, 'exit 0');
    expect(sandbox.kind).toBe('mxc');
    expect(sandbox.sweep).toBeUndefined();
    expect(sandbox.recover).toBeUndefined();
  });
});
