import { PLAN_PROFILES } from '@momonga/config';
import { spawn } from '@momonga/testkit/child-process';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigError } from '@momonga/config';
import { nodeChildPorts } from '@momonga/tools';
import { FIRST_GENERATION, ProcessLockHeldError, ensureMomongaDirs, generationLayout, momongaPaths } from '@momonga/foundation';
import type { Worker, WorkerOptions } from '@momonga/runtime';
import { createPlaceholderJournal, identityOf } from '@momonga/sandbox';
import { REAL_PROCESS_TEST_TIMEOUT_MS, afterMicrotasks, createFakeClock, lockFileOf, startLockHolder, firstGeneration, prepareGenerationForTest, registerOwned, testKernelLock } from '@momonga/testkit';
import { START_MS, errnoError, trackGroup, writeInvalidUserSettings, writeUserSettings, onCleanup } from './helpers.ts';
import {
  RUNTIME_VERSION,
  STARTUP_STEPS,
  captureStream,
  clientOf,
  entriesNamed,
  failureOf,
  hookLogger,
  isLockFree,
  launchRuntime,
  makeRunHome,
  prepareStack,
  runtimeAlreadyRunningError,
  startRuntimeProcess,
  startRuntimeProcessUnprepared,
  startStack,
  stepsLogged,
} from './run-helpers.ts';
import type { RunHome } from './run-helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const control = vi.hoisted(() => ({
  events: [] as string[],
  failTelemetry: undefined as Error | undefined,
  failWorkerAt: -1,
  fatalOnStart: undefined as Error | undefined,
  workerCount: 0,
}));

vi.mock('@momonga/store', async (importOriginal) => {
  const original = await importOriginal<typeof import('@momonga/store')>();
  return {
    ...original,
    openRuntimeStore: (options: Parameters<typeof original.openRuntimeStore>[0]) => {
      const store = original.openRuntimeStore(options);
      return new Proxy(store, {
        get: (target, key, receiver) => {
          if (key === 'close') {
            return () => {
              control.events.push('store.close');
              target.close();
            };
          }
          return Reflect.get(target, key, receiver);
        },
      });
    },
  };
});

vi.mock('@momonga/observability', async (importOriginal) => {
  const original = await importOriginal<typeof import('@momonga/observability')>();
  return {
    ...original,
    openTraceStore: (options: Parameters<typeof original.openTraceStore>[0]) => {
      const traceStore = original.openTraceStore(options);
      return new Proxy(traceStore, {
        get: (target, key, receiver) => {
          if (key === 'close') {
            return () => {
              control.events.push('trace-store.close');
              target.close();
            };
          }
          return Reflect.get(target, key, receiver);
        },
      });
    },
    createTelemetry: (options: Parameters<typeof original.createTelemetry>[0]) => {
      if (control.failTelemetry !== undefined) throw control.failTelemetry;
      return original.createTelemetry(options);
    },
  };
});

vi.mock('../../src/worker/worker.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/worker/worker.ts')>();
  return {
    ...original,
    createWorker: (options: WorkerOptions): Worker => {
      const index = control.workerCount;
      control.workerCount += 1;
      if (index === control.failWorkerAt) throw new Error(`worker ${index} failed to start`);
      const worker = original.createWorker(options);
      return {
        ...worker,
        start: () => {
          worker.start();
          if (control.fatalOnStart !== undefined) options.onFatal(control.fatalOnStart);
        },
        abort: async (reason) => {
          control.events.push(`abort ${options.workerId}`);
          await worker.abort(reason);
        },
      };
    },
  };
});

beforeEach(() => {
  control.events = [];
  control.failTelemetry = undefined;
  control.failWorkerAt = -1;
  control.fatalOnStart = undefined;
  control.workerCount = 0;
});

const spawnDetachedSleeper = (): number => {
  const child = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' });
  const pid = child.pid;
  if (pid === undefined) throw new Error('sleeper did not spawn');
  child.unref();
  trackGroup(pid);
  return pid;
};

const startBare = (temp: RunHome, extra: Record<string, unknown> = {}) => {
  const logger = hookLogger(() => undefined);
  const stdout = captureStream();
  return { logger, stdout, started: registerOwned(onCleanup, () => startRuntimeProcess({ planProfiles: PLAN_PROFILES, generation: FIRST_GENERATION, home: temp.home, version: RUNTIME_VERSION, logger, stdout, ...extra })) };
};

const sandboxNoneHome = (): RunHome => {
  const temp = makeRunHome();
  writeUserSettings(temp.home, { sandbox: 'none' });
  return temp;
};

describe('startRuntimeProcess startup (system timers)', () => {
  it('logs startup.step lines in the pinned order', async () => {
    const stack = await startStack();
    const launched = await launchRuntime(stack.temp);
    expect(stepsLogged(launched.logger)).toEqual([...STARTUP_STEPS]);
    expect(entriesNamed(launched.logger, 'startup.step').every((entry) => entry.level === 'debug')).toBe(true);
    expect(entriesNamed(launched.logger, 'runtime ready')).toHaveLength(1);
  });

  it('writes exactly one ready line to stdout, equal to RuntimeProcess.ready', async () => {
    const stack = await startStack();
    const launched = await launchRuntime(stack.temp, { clock: createFakeClock(START_MS) });
    const lines = launched.stdout.lines();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual({ event: 'ready', ...launched.handle.ready });
    expect(launched.stdout.progressSteps.slice(0, 3)).toEqual(['dirs', 'role', 'lock']);
    expect(launched.stdout.progressSteps.at(-1)).toBe('ready');
    expect(launched.handle.ready).toEqual({
      service: 'runtime',
      pid: process.pid,
      version: RUNTIME_VERSION,
      socketPath: firstGeneration(stack.temp.paths).sockets.runtime,
      startedAt: new Date(START_MS).toISOString(),
    });
    expect(launched.handle.sandbox).toBe('none');
  });

  it('takes the lock before the database: a held lock on a fresh home throws ProcessLockHeldError and state/runtime.db does not exist', async (context) => {
    const temp = sandboxNoneHome();
    await ensureMomongaDirs(temp.paths);
    fs.mkdirSync(firstGeneration(temp.paths).dir, { mode: 0o700 });
    const holder = (await startLockHolder(context, firstGeneration(temp.paths).locks.runtime)).pid;
    const { started, stdout } = startBare(temp);
    const error = await failureOf(started);
    expect(error).toBeInstanceOf(ProcessLockHeldError);
    expect(error).toBeInstanceOf(runtimeAlreadyRunningError());
    expect(error).toMatchObject({ lockPath: firstGeneration(temp.paths).locks.runtime, holderPid: holder });
    expect(fs.existsSync(temp.paths.databases.runtime)).toBe(false);
    expect(await testKernelLock().readHolder(firstGeneration(temp.paths).locks.runtime)).toBe(String(holder));
    expect(stdout.chunks).toEqual([]);
  });

  it('a second instance on the same home throws ProcessLockHeldError whose lockPath is the runtime lock', async () => {
    const stack = await startStack();
    await launchRuntime(stack.temp);
    const { started, stdout } = startBare(stack.temp);
    const error = await failureOf(started);
    expect(error).toBeInstanceOf(runtimeAlreadyRunningError());
    expect(error).toMatchObject({ lockPath: firstGeneration(stack.temp.paths).locks.runtime, holderPid: process.pid });
    expect(stdout.chunks).toEqual([]);
    expect((await clientOf(stack.temp).http('GET', '/v1/health')).status).toBe(200);
  });

  it('a ProcessLockHeldError from the runtime socket lock (a live pid in runtime.sock.lock) has a lockPath other than the runtime lock', async (context) => {
    const temp = sandboxNoneHome();
    await ensureMomongaDirs(temp.paths);
    fs.mkdirSync(firstGeneration(temp.paths).dir, { mode: 0o700 });
    const holder = (await startLockHolder(context, `${firstGeneration(temp.paths).sockets.runtime}.lock`)).pid;
    const { started, stdout } = startBare(temp);
    const error = await failureOf(started);
    expect(error).toBeInstanceOf(ProcessLockHeldError);
    expect(error).not.toBeInstanceOf(runtimeAlreadyRunningError());
    expect(error).toMatchObject({ lockPath: `${firstGeneration(temp.paths).sockets.runtime}.lock`, holderPid: holder });
    expect(await isLockFree(firstGeneration(temp.paths).locks.runtime)).toBe(true);
    expect(stdout.chunks).toEqual([]);
  });

  it('invalid user settings throw ConfigError, release the lock and print no ready line', async () => {
    const temp = makeRunHome();
    fs.mkdirSync(temp.paths.root, { recursive: true, mode: 0o700 });
    writeInvalidUserSettings(temp.home);
    const { started, stdout, logger } = startBare(temp);
    const error = await failureOf(started);
    expect(error).toBeInstanceOf(ConfigError);
    expect(stepsLogged(logger).at(-1)).toBe('settings');
    expect(await isLockFree(firstGeneration(temp.paths).locks.runtime)).toBe(true);
    expect(fs.existsSync(temp.paths.databases.runtime)).toBe(false);
    expect(stdout.chunks).toEqual([]);
  });

  it('an EMFILE during the startup settings read is thrown unchanged, not as ConfigError (exit class 1)', async () => {
    const temp = sandboxNoneHome();
    const injected = errnoError('EMFILE');
    const realLstat = fs.promises.lstat;
    const spy = vi.spyOn(fs.promises, 'lstat').mockImplementation((async (file: fs.PathLike, options?: fs.StatOptions) => {
      if (String(file) === temp.paths.settingsFile) throw injected;
      return realLstat(file, options);
    }) as typeof fs.promises.lstat);
    try {
      const { started, logger } = startBare(temp);
      const error = await failureOf(started);
      expect(error).not.toBeInstanceOf(ConfigError);
      expect(error).toMatchObject({ code: 'EMFILE' });
      expect(stepsLogged(logger).at(-1)).toBe('settings');
    } finally {
      spy.mockRestore();
    }
    expect(await isLockFree(firstGeneration(temp.paths).locks.runtime)).toBe(true);
  });

  it('a missing sandbox-exec (sandboxExecPath) throws ConfigError with the remediation text', async () => {
    const temp = makeRunHome();
    writeUserSettings(temp.home, { sandbox: 'seatbelt' });
    const missing = path.join(temp.root, 'no-sandbox-exec');
    const { started, stdout, logger } = startBare(temp, { sandboxExecPath: missing, platform: 'darwin' });
    const error = await failureOf(started);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toBe(
      `sandbox-exec is not available at ${missing}; the sandbox launchers looked for are /usr/bin/sandbox-exec (seatbelt) and /usr/bin/bwrap (bubblewrap); set "sandbox": "none" in ${temp.paths.settingsFile} to run without a sandbox (Bash will then ask before every command)`,
    );
    expect(stepsLogged(logger).at(-1)).toBe('sandbox');
    expect(await isLockFree(firstGeneration(temp.paths).locks.runtime)).toBe(true);
    expect(stdout.chunks).toEqual([]);
  });

  it('a missing bwrap throws ConfigError naming bwrap on linux', async () => {
    const temp = makeRunHome();
    writeUserSettings(temp.home, { sandbox: 'bubblewrap' });
    const missing = path.join(temp.root, 'no-bwrap');
    const { started } = startBare(temp, { sandboxExecPath: missing, platform: 'linux' });
    const error = await failureOf(started);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toBe(
      `bwrap is not available at ${missing}; the sandbox launchers looked for are /usr/bin/sandbox-exec (seatbelt) and /usr/bin/bwrap (bubblewrap); set "sandbox": "none" in ${temp.paths.settingsFile} to run without a sandbox (Bash will then ask before every command)`,
    );
    expect(await isLockFree(firstGeneration(temp.paths).locks.runtime)).toBe(true);
  });

  describe.runIf(process.platform === 'linux')('the empty placeholder that a killed runtime left in a workspace', () => {
    const leave = async (temp: RunHome): Promise<string> => {
      await ensureMomongaDirs(temp.paths);
      fs.mkdirSync(firstGeneration(temp.paths).dir, { mode: 0o700 });
      const leftover = path.join(temp.root, '.mcp.json');
      const journal = createPlaceholderJournal(path.join(temp.paths.state, 'placeholders'));
      await journal.intend(leftover, Date.now());
      fs.writeFileSync(leftover, '');
      await journal.complete(leftover, await identityOf(leftover));
      return leftover;
    };

    it.each(['bubblewrap', 'none'] as const)('is removed at start with the setting %s, found by its journal record, before any command runs', async (setting) => {
      const temp = makeRunHome();
      writeUserSettings(temp.home, { sandbox: setting });
      const leftover = await leave(temp);
      fs.writeFileSync(firstGeneration(temp.paths).sockets.runtime, 'not a socket');
      const { started, logger } = startBare(temp, { sandboxExecPath: '/bin/true', platform: 'linux' });
      await failureOf(started);
      expect(fs.existsSync(leftover)).toBe(false);
      expect(logger.entries).toContainEqual(expect.objectContaining({ level: 'warn', msg: expect.stringContaining(leftover) }));
    });

    it('is kept at start while another runtime of the home is live, and not removed by the start', async (context) => {
      const temp = makeRunHome();
      writeUserSettings(temp.home, { sandbox: 'none' });
      const leftover = await leave(temp);
      prepareGenerationForTest(temp.home, FIRST_GENERATION + 1, RUNTIME_VERSION);
      await startLockHolder(context, generationLayout(path.dirname(temp.paths.root), FIRST_GENERATION + 1).locks.runtime);
      fs.writeFileSync(firstGeneration(temp.paths).sockets.runtime, 'not a socket');
      const { started, logger } = startBare(temp, { sandboxExecPath: '/bin/true', platform: 'linux' });
      await failureOf(started);
      expect(fs.existsSync(leftover)).toBe(true);
      expect(logger.entries).not.toContainEqual(expect.objectContaining({ msg: expect.stringContaining(leftover) }));
    });

    it('is removed even when bwrap is missing and the start fails because of it', async () => {
      const temp = makeRunHome();
      writeUserSettings(temp.home, { sandbox: 'bubblewrap' });
      const leftover = await leave(temp);
      const { started } = startBare(temp, { sandboxExecPath: path.join(temp.root, 'no-bwrap'), platform: 'linux' });
      expect(await failureOf(started)).toBeInstanceOf(ConfigError);
      expect(fs.existsSync(leftover)).toBe(false);
    });
  });

  describe('a bwrap that is present but cannot create the sandbox', () => {
    const blockedBwrap = (temp: RunHome): string => {
      const file = path.join(temp.root, 'blocked-bwrap');
      fs.writeFileSync(file, "#!/bin/sh\necho \"bwrap: Can't mount proc on /newroot/proc: Operation not permitted\" >&2\nexit 1\n", { mode: 0o755 });
      return file;
    };

    it('is a ConfigError carrying the stderr of bwrap and the advice to set the sandbox to none', async () => {
      const temp = makeRunHome();
      writeUserSettings(temp.home, { sandbox: 'bubblewrap' });
      const { started } = startBare(temp, { sandboxExecPath: blockedBwrap(temp), platform: 'linux' });
      const error = await failureOf(started);
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).toContain("bwrap: Can't mount proc on /newroot/proc: Operation not permitted");
      expect((error as Error).message).toContain(`set "sandbox": "none" in ${temp.paths.settingsFile}`);
      expect(await isLockFree(firstGeneration(temp.paths).locks.runtime)).toBe(true);
    });
  });

  describe('the shell that the bwrap probe runs', () => {
    const recordingBwrap = (temp: RunHome): { file: string; log: string } => {
      const file = path.join(temp.root, 'recording-bwrap');
      const log = path.join(temp.root, 'bwrap-arguments');
      fs.writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' "$@" > ${log}\nexit 0\n`, { mode: 0o755 });
      return { file, log };
    };

    it('is the shell that Bash runs commands with, found through the same candidates', async () => {
      const stack = await prepareStack();
      stack.settings({ sandbox: 'bubblewrap' });
      const { file, log } = recordingBwrap(stack.temp);
      const shellHost = { platform: 'linux' as const, isExecutable: (candidate: string) => candidate === '/usr/bin/bash', child: nodeChildPorts() };
      await launchRuntime(stack.temp, { sandboxExecPath: file, platform: 'linux', shellHost });
      const lines = fs.readFileSync(log, 'utf8').trimEnd().split('\n');
      expect(lines.slice(-3)).toEqual(['/usr/bin/bash', '-c', ':']);
      expect(lines).not.toContain('/bin/true');
    });

    it('stops the start with a ConfigError when no shell is found, before bwrap runs', async () => {
      const temp = makeRunHome();
      writeUserSettings(temp.home, { sandbox: 'bubblewrap' });
      const { file, log } = recordingBwrap(temp);
      const shellHost = { platform: 'linux' as const, isExecutable: () => false, child: nodeChildPorts() };
      const { started } = startBare(temp, { sandboxExecPath: file, platform: 'linux', shellHost });
      const error = await failureOf(started);
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).toContain('/bin/bash or /usr/bin/bash');
      expect(fs.existsSync(log)).toBe(false);
      expect(await isLockFree(firstGeneration(temp.paths).locks.runtime)).toBe(true);
    });
  });

  it('a sandbox kind whose launcher is not executable on this host is a ConfigError naming the launchers looked for, whatever the platform name', async () => {
    const temp = makeRunHome();
    writeUserSettings(temp.home, { sandbox: 'seatbelt' });
    const { started } = startBare(temp, { platform: 'darwin', sandboxExecPath: path.join(temp.root, 'no-sandbox-exec') });
    const error = await failureOf(started);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toContain(`sandbox-exec is not available at ${path.join(temp.root, 'no-sandbox-exec')}`);
    expect((error as Error).message).toContain('the sandbox launchers looked for are /usr/bin/sandbox-exec (seatbelt) and /usr/bin/bwrap (bubblewrap)');
  });

  it('sandbox none skips the sandbox-exec check and logs the warning', async () => {
    const stack = await prepareStack();
    const launched = await launchRuntime(stack.temp, { sandboxExecPath: path.join(stack.temp.root, 'no-sandbox-exec') });
    expect(launched.handle.sandbox).toBe('none');
    expect(launched.logger.entries).toContainEqual(expect.objectContaining({ level: 'warn', msg: 'sandbox is none: Bash asks before every command' }));
    expect((await launched.http('GET', '/v1/health')).json).toMatchObject({ sandbox: 'none' });
  });

  it('a late failure (runtime.sock path occupied by a regular file) unwinds: the lock is free, the store is closed and the error is rethrown unchanged', async () => {
    const temp = sandboxNoneHome();
    await ensureMomongaDirs(temp.paths);
    fs.mkdirSync(firstGeneration(temp.paths).dir, { mode: 0o700 });
    fs.writeFileSync(firstGeneration(temp.paths).sockets.runtime, 'not a socket');
    const { started, stdout, logger } = startBare(temp);
    const error = await failureOf(started);
    expect(error).not.toBeInstanceOf(AggregateError);
    expect((error as Error).message).toBe(`${firstGeneration(temp.paths).sockets.runtime} exists and is not a socket`);
    expect(stepsLogged(logger).at(-1)).toBe('service');
    expect(stepsLogged(logger, 'teardown.step')).toEqual(['agent-programs', 'cancel-upstream', 'mcp-pools', 'agents-markers', 'background-jobs', 'tool-markers', 'gateway-client', 'telemetry', 'trace-store', 'store', 'sandbox', 'lock']);
    expect(control.events).toEqual(['trace-store.close', 'store.close']);
    expect(await isLockFree(firstGeneration(temp.paths).locks.runtime)).toBe(true);
    expect(stdout.chunks).toEqual([]);
  });

  it('a telemetry failure after the trace store opened closes the trace store', async () => {
    const temp = sandboxNoneHome();
    const injected = new Error('telemetry failed');
    control.failTelemetry = injected;
    const { started, stdout, logger } = startBare(temp);
    expect(await failureOf(started)).toBe(injected);
    expect(stepsLogged(logger).at(-1)).toBe('telemetry');
    expect(stepsLogged(logger, 'teardown.step')).toEqual(['trace-store', 'store', 'sandbox', 'lock']);
    expect(control.events).toEqual(['trace-store.close', 'store.close']);
    expect(await isLockFree(firstGeneration(temp.paths).locks.runtime)).toBe(true);
    expect(stdout.chunks).toEqual([]);
  });

  it('a failure on worker 1 aborts worker 0 first and closes the store after it', async () => {
    const temp = sandboxNoneHome();
    control.failWorkerAt = 1;
    const { started, stdout } = startBare(temp, { workerCount: 3, clock: createFakeClock(START_MS) });
    const error = await failureOf(started);
    expect((error as Error).message).toBe('worker 1 failed to start');
    expect(control.events).toEqual([`abort runtime-${process.pid}-${START_MS}-0`, 'trace-store.close', 'store.close']);
    expect(control.workerCount).toBe(2);
    expect(await isLockFree(firstGeneration(temp.paths).locks.runtime)).toBe(true);
    expect(stdout.chunks).toEqual([]);
  });

  it('a fatal latched during startup, in any step before ready, fails startup with that error and unwinds', async () => {
    const temp = sandboxNoneHome();
    const fatal = new Error('fatal while starting');
    control.fatalOnStart = fatal;
    const { started, stdout, logger } = startBare(temp);
    expect(await failureOf(started)).toBe(fatal);
    expect(logger.entries).toContainEqual(expect.objectContaining({ level: 'error', msg: 'runtime.fatal', fields: expect.objectContaining({ err: fatal }) }));
    expect(stepsLogged(logger)).toEqual([...STARTUP_STEPS]);
    expect(stepsLogged(logger, 'teardown.step')).toEqual(['timers', 'workers', 'service', 'agent-programs', 'cancel-upstream', 'mcp-pools', 'agents-markers', 'background-jobs', 'tool-markers', 'gateway-client', 'telemetry', 'trace-store', 'store', 'sandbox', 'lock']);
    expect(control.events.at(-1)).toBe('store.close');
    expect(await isLockFree(firstGeneration(temp.paths).locks.runtime)).toBe(true);
    expect(stdout.chunks).toEqual([]);
  });

  it('starts without the gateway running', async () => {
    const stack = await prepareStack();
    const launched = await launchRuntime(stack.temp);
    expect(launched.stdout.lines()).toHaveLength(1);
    expect(fs.existsSync(firstGeneration(stack.temp.paths).sockets.gateway)).toBe(false);
    expect((await launched.http('GET', '/v1/health')).status).toBe(200);
  });

  it('defaults to 4 workers when workerCount is omitted', async () => {
    const temp = sandboxNoneHome();
    const { started } = startBare(temp, { clock: createFakeClock(START_MS) });
    await started;
    expect(control.workerCount).toBe(4);
  });

  it('an invalid home, gatewaySocketPath, workerCount or leaseMs throws before any step', async () => {
    const temp = sandboxNoneHome();
    const cases: [Record<string, unknown>, ErrorConstructor | TypeErrorConstructor | RangeErrorConstructor][] = [
      [{ home: 'relative/home' }, TypeError],
      [{ gatewaySocketPath: 'relative/gateway.sock' }, TypeError],
      [{ workerCount: 0 }, RangeError],
      [{ workerCount: 1.5 }, RangeError],
      [{ leaseMs: 0 }, RangeError],
      [{ leaseMs: 2.5 }, RangeError],
    ];
    for (const [options, kind] of cases) {
      const logger = hookLogger(() => undefined);
      const stdout = captureStream();
      const started = startRuntimeProcessUnprepared({ generation: FIRST_GENERATION, home: temp.home, version: RUNTIME_VERSION, logger, stdout, ...options });
      const error = await failureOf(started);
      expect(error, JSON.stringify(options)).toBeInstanceOf(kind);
      expect(stepsLogged(logger), JSON.stringify(options)).toEqual([]);
      expect(stdout.chunks).toEqual([]);
    }
    expect(fs.existsSync(temp.paths.run)).toBe(false);
  });

  it('uses the canonical home everywhere for a symlinked or case-variant home', async () => {
    const stack = await prepareStack();
    const link = path.join(stack.temp.root, 'link');
    fs.symlinkSync(stack.temp.home, link);
    const viaLink = await registerOwned(onCleanup, () => startRuntimeProcess({ planProfiles: PLAN_PROFILES, generation: FIRST_GENERATION, home: link, version: RUNTIME_VERSION, logger: hookLogger(() => undefined), stdout: captureStream() }));
    expect(viaLink.ready.socketPath).toBe(firstGeneration(stack.temp.paths).sockets.runtime);
    expect(fs.existsSync(stack.temp.paths.databases.runtime)).toBe(true);
    expect(fs.existsSync(lockFileOf(testKernelLock(), firstGeneration(stack.temp.paths).locks.runtime))).toBe(true);
    expect(fs.existsSync(path.join(link, '.momonga'))).toBe(true);
    expect(fs.lstatSync(path.join(stack.temp.home, '.momonga')).isDirectory()).toBe(true);
    await viaLink.close();
    const upper = path.join(path.dirname(stack.temp.home), path.basename(stack.temp.home).toUpperCase());
    if (fs.existsSync(upper)) {
      const viaCase = await registerOwned(onCleanup, () => startRuntimeProcess({ planProfiles: PLAN_PROFILES, generation: FIRST_GENERATION, home: upper, version: RUNTIME_VERSION, logger: hookLogger(() => undefined), stdout: captureStream() }));
      expect(viaCase.ready.socketPath).toBe(generationLayout(stack.temp.home, FIRST_GENERATION).sockets.runtime);
    }
  });
});

describe('startup cancellation through signal (system timers)', () => {
  it('a signal aborted on entry throws its reason before step 1', async () => {
    const temp = sandboxNoneHome();
    const controller = new AbortController();
    const reason = new Error('cancelled before start');
    controller.abort(reason);
    const { started, logger, stdout } = startBare(temp, { signal: controller.signal });
    expect(await failureOf(started)).toBe(reason);
    expect(stepsLogged(logger)).toEqual([]);
    expect(stepsLogged(logger, 'teardown.step')).toEqual([]);
    expect(fs.existsSync(temp.paths.root)).toBe(true);
    expect(fs.existsSync(temp.paths.run)).toBe(false);
    expect(stdout.chunks).toEqual([]);
  });

  it.each([
    ['lock', ['lock']],
    ['store', ['store', 'sandbox', 'lock']],
    ['telemetry', ['telemetry', 'trace-store', 'store', 'sandbox', 'lock']],
    ['workers', ['workers', 'service', 'agent-programs', 'cancel-upstream', 'mcp-pools', 'agents-markers', 'background-jobs', 'tool-markers', 'gateway-client', 'telemetry', 'trace-store', 'store', 'sandbox', 'lock']],
  ] as const)(
    'a signal aborted by the logger hook during step %s unwinds the registered cleanups and throws the reason unchanged, with no ready line and the lock free',
    async (step, teardown) => {
      const temp = sandboxNoneHome();
      const controller = new AbortController();
      const reason = new Error(`cancelled during ${step}`);
      const logger = hookLogger((logged, msg) => {
        if (msg === 'startup.step' && logged === step) controller.abort(reason);
      });
      const stdout = captureStream();
      const error = await failureOf(registerOwned(onCleanup, () => startRuntimeProcess({ planProfiles: PLAN_PROFILES, generation: FIRST_GENERATION, home: temp.home, version: RUNTIME_VERSION, logger, stdout, signal: controller.signal })));
      expect(error).toBe(reason);
      expect(stepsLogged(logger).at(-1)).toBe(step);
      expect(stepsLogged(logger, 'teardown.step')).toEqual([...teardown]);
      expect(stdout.chunks).toEqual([]);
      expect(await isLockFree(firstGeneration(temp.paths).locks.runtime)).toBe(true);
    },
  );

  it('a signal aborted during step 19 (ready) is honoured before the ready line', async () => {
    const temp = sandboxNoneHome();
    const controller = new AbortController();
    const reason = new Error('cancelled at ready');
    const logger = hookLogger((logged, msg) => {
      if (msg === 'startup.step' && logged === 'ready') controller.abort(reason);
    });
    const stdout = captureStream();
    const error = await failureOf(registerOwned(onCleanup, () => startRuntimeProcess({ planProfiles: PLAN_PROFILES, generation: FIRST_GENERATION, home: temp.home, version: RUNTIME_VERSION, logger, stdout, signal: controller.signal })));
    expect(error).toBe(reason);
    expect(stepsLogged(logger)).toEqual([...STARTUP_STEPS]);
    expect(stepsLogged(logger, 'teardown.step')).toEqual(['timers', 'workers', 'service', 'agent-programs', 'cancel-upstream', 'mcp-pools', 'agents-markers', 'background-jobs', 'tool-markers', 'gateway-client', 'telemetry', 'trace-store', 'store', 'sandbox', 'lock']);
    expect(stdout.chunks).toEqual([]);
    expect(entriesNamed(logger, 'runtime ready')).toEqual([]);
    expect(await isLockFree(firstGeneration(temp.paths).locks.runtime)).toBe(true);
  });

  it('a signal aborted after ready has no effect', async () => {
    const stack = await prepareStack();
    const controller = new AbortController();
    const launched = await launchRuntime(stack.temp, { signal: controller.signal });
    controller.abort(new Error('too late'));
    await afterMicrotasks();
    const health = await launched.http('GET', '/v1/health');
    expect(health.status).toBe(200);
    expect(health.json).toMatchObject({ state: 'running' });
    expect(stepsLogged(launched.logger, 'teardown.step')).toEqual([]);
    expect(await isLockFree(firstGeneration(stack.temp.paths).locks.runtime)).toBe(false);
  });

  it('the abort reason is not mapped to a config or lock class', async () => {
    const temp = sandboxNoneHome();
    const plain = new AbortController();
    plain.abort();
    const defaultReason = plain.signal.reason as unknown;
    const first = await failureOf(startBare(temp, { signal: plain.signal }).started);
    expect(first).toBe(defaultReason);
    expect(first).toMatchObject({ name: 'AbortError' });
    expect(first).not.toBeInstanceOf(ConfigError);
    expect(first).not.toBeInstanceOf(ProcessLockHeldError);

    const controller = new AbortController();
    const reason = new Error('cancelled at settings');
    const logger = hookLogger((logged, msg) => {
      if (msg === 'startup.step' && logged === 'settings') controller.abort(reason);
    });
    const second = await failureOf(registerOwned(onCleanup, () => startRuntimeProcess({ planProfiles: PLAN_PROFILES, generation: FIRST_GENERATION, home: temp.home, version: RUNTIME_VERSION, logger, stdout: captureStream(), signal: controller.signal })));
    expect(second).toBe(reason);
    expect(second).not.toBeInstanceOf(ConfigError);
    expect(second).not.toBeInstanceOf(ProcessLockHeldError);
  });
});
