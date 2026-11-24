import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_BUILTIN_TOOL_OFFER, TEST_TOOL_LIMITS, pollUntil, testPaths } from '@momonga/testkit';
import { systemRandom } from '@momonga/foundation';
import type { Sandbox, SandboxExit, SandboxedProcess } from '@momonga/sandbox';
import type { BackgroundJobAdopt, BackgroundJobStart, BackgroundJobs, ToolLimits } from '@momonga/tools';
import type { ChildPorts } from '../../src/ports.ts';
import { bashToolFor } from '../../src/builtins/bash.ts';
import { shellCommandToolFor } from '../../src/builtins/shell-command.ts';
import type { ShellCommandInput } from '../../src/builtins/shell-command.ts';
import { call, toolSetOf } from '../harness.ts';
import { BASE_ENV, makeBuiltins, resultOf } from './fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const WAIT_BOUND_MS = REAL_PROCESS_TEST_TIMEOUT_MS / 2;
const STAND_IN = 'StandInShell';
const NONCE = 'ab'.repeat(16);
const fixedNonce = { ...systemRandom, hex: (bytes: number) => 'ab'.repeat(bytes) };
const JOB_ID = 'bash_aaaaaaaaaaaa';

type Armed = { callback: () => void; ms: number };

const fakeTimers = (): { port: ChildPorts; armed: Map<number, Armed>; fire(ms: number): void } => {
  const armed = new Map<number, Armed>();
  let next = 0;
  return {
    armed,
    port: {
      spawn: () => {
        throw new Error('this test starts no process through the child port');
      },
      setTimeout: (callback, ms) => {
        next += 1;
        armed.set(next, { callback, ms });
        return next;
      },
      clearTimeout: (handle) => void armed.delete(handle as number),
    },
    fire: (ms) => {
      for (const [handle, timer] of [...armed]) {
        if (timer.ms !== ms) continue;
        armed.delete(handle);
        timer.callback();
      }
    },
  };
};

const UNUSED_GROUP = 999_983;

const streamOf = () => {
  const queued: Uint8Array[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  const stream: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        for (;;) {
          const chunk = queued.shift();
          if (chunk !== undefined) return { done: false, value: chunk };
          if (ended) return { done: true, value: undefined };
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      },
      return: async () => {
        ended = true;
        return { done: true, value: undefined };
      },
    }),
  };
  const poke = (): void => {
    const woken = wake;
    wake = undefined;
    woken?.();
  };
  return {
    stream,
    write: (text: string) => {
      queued.push(Buffer.from(text));
      poke();
    },
    end: () => {
      ended = true;
      poke();
    },
  };
};

type Spawned = { argv: readonly string[]; cwd: string };

const fakeCommands = (printed: () => string, exits: boolean) => {
  const spawned: Spawned[] = [];
  const finishers: Array<(exit: SandboxExit) => void> = [];
  const sandbox: Sandbox = {
    kind: 'none',
    spawn: (command, _policy, signal) => {
      spawned.push({ argv: [...command.argv], cwd: command.cwd });
      const stdout = streamOf();
      const stderr = streamOf();
      let finished = false;
      let finish: (exit: SandboxExit) => void = () => undefined;
      const exited = new Promise<SandboxExit>((resolve) => {
        finish = (exit) => {
          if (finished) return;
          finished = true;
          stdout.end();
          stderr.end();
          resolve(exit);
        };
      });
      finishers.push(finish);
      let bound: { signal: AbortSignal; listener: () => void } | undefined;
      const bindTo = (next: AbortSignal): void => {
        if (bound !== undefined) bound.signal.removeEventListener('abort', bound.listener);
        const listener = (): void => finish({ code: null, signal: 'SIGTERM', killedBy: 'abort', stop: 'confirmed' });
        bound = { signal: next, listener };
        next.addEventListener('abort', listener, { once: true });
        if (next.aborted) listener();
      };
      bindTo(signal);
      const text = printed();
      if (text !== '') stdout.write(text);
      if (exits) finish({ code: 0, signal: null, stop: 'confirmed' });
      const child: SandboxedProcess = { pid: UNUSED_GROUP, pgid: UNUSED_GROUP, stdout: stdout.stream, stderr: stderr.stream, exited, rebind: bindTo };
      return child;
    },
  };
  return { sandbox, spawned, stopAll: () => finishers.forEach((finish) => finish({ code: null, signal: 'SIGTERM', killedBy: 'abort', stop: 'confirmed' })) };
};

const recordingJobs = () => {
  const started: BackgroundJobStart[] = [];
  const adopted: BackgroundJobAdopt[] = [];
  const port: BackgroundJobs = {
    start: async (request) => {
      started.push(request);
      return { jobId: JOB_ID };
    },
    adopt: async (request) => {
      adopted.push(request);
      request.process.rebind(new AbortController().signal);
      return { jobId: JOB_ID };
    },
    byCall: () => undefined,
    status: () => {
      throw new Error('unused');
    },
    read: () => {
      throw new Error('unused');
    },
    kill: () => {
      throw new Error('unused');
    },
  };
  return { port, started, adopted };
};

const LIMITS: ToolLimits = {
  ...TEST_TOOL_LIMITS,
  bash: { defaultTimeoutMs: 5_000, maxTimeoutMs: 10_000, onTimeout: 'background', backgroundTimeoutMs: 50_000, maxBackgroundTimeoutMs: 100_000, drainIdleMs: 1000 },
};

const standInFor = (folder: string, identity?: { policyName: string }) =>
  shellCommandToolFor<ShellCommandInput>({
    name: STAND_IN,
    ...(identity === undefined ? {} : { identity }),
    offer: TEST_BUILTIN_TOOL_OFFER,
    description: 'Runs a stand-in shell command in a fixed folder.',
    conciseDescription: 'Runs a stand-in shell command.',
    folderOf: () => folder,
    foregroundOf: (input) => ({ script: input.command }),
  });

const setUp = async (options: { printed?: (project: string) => string; exits?: boolean } = {}) => {
  const timers = fakeTimers();
  let project = '';
  const commands = fakeCommands(() => options.printed?.(project) ?? '', options.exits ?? true);
  const jobs = recordingJobs();
  const builtins = await makeBuiltins({
    sandbox: commands.sandbox,
    jobs: jobs.port,
    executor: { shellHost: { platform: process.platform, isExecutable: () => true, child: timers.port }, random: fixedNonce },
  });
  project = fs.realpathSync(builtins.layout.project);
  builtins.session.cwd = project;
  builtins.session.workingDirectory = project;
  const folder = path.join(project, 'fixed');
  fs.mkdirSync(folder);
  const toolSet = await toolSetOf(standInFor(folder), bashToolFor(TEST_BUILTIN_TOOL_OFFER));
  const run = async (name: string, args: Record<string, unknown>) => {
    const batch = await builtins.input(toolSet, [call(builtins.nextCallId(), name, args, 'allow_once')], {
      env: BASE_ENV,
      tmpDir: builtins.tmpDir,
      sandbox: commands.sandbox,
      sandboxPolicy: builtins.sandboxPolicy,
      limits: LIMITS,
    });
    const [outcome] = await builtins.executor.runBatch(batch);
    return resultOf(outcome);
  };
  return { builtins, timers, commands, jobs, project, folder, run };
};

const armedMs = (timers: { armed: Map<number, Armed> }): number[] => [...timers.armed.values()].map((timer) => timer.ms);

describe('a tool built from the shell-command runner', () => {
  it('spawns a foreground command in the folder the tool names, not the session cwd (plan §4)', async () => {
    const { commands, project, folder, run } = await setUp({ printed: () => 'hello\n' });
    const result = await run(STAND_IN, { command: 'echo hello' });
    expect(result).toMatchObject({ status: 'completed', output: 'hello' });
    expect(commands.spawned.map((entry) => entry.cwd)).toEqual([folder]);
    expect(folder).not.toBe(project);
  });

  it('spawns a background job in the folder the tool names, not the session cwd (plan §4)', async () => {
    const { commands, jobs, folder, run } = await setUp();
    await run(STAND_IN, { command: 'serve', run_in_background: true });
    const [request] = jobs.started;
    await request?.spawn('/markers/key', new AbortController().signal);
    expect(commands.spawned.map((entry) => entry.cwd)).toEqual([folder]);
  });

  it('leaves the session cwd unchanged after a foreground run whose output holds a Bash cwd record (plan §4)', async () => {
    const recordIn = (project: string): string => `__MOMONGA_CWD_${NONCE}__=${path.join(project, 'sub')}`;
    const runPrinting = async (name: string) => {
      const context = await setUp({ printed: (project) => `done\n${recordIn(project)}\n` });
      fs.mkdirSync(path.join(context.project, 'sub'));
      const result = await context.run(name, { command: 'cd sub' });
      return { result, cwd: context.builtins.session.cwd, project: context.project, record: recordIn(context.project) };
    };
    const bash = await runPrinting('Bash');
    expect(bash.cwd).toBe(path.join(bash.project, 'sub'));
    const standIn = await runPrinting(STAND_IN);
    expect(standIn.cwd).toBe(standIn.project);
    expect(standIn.result).toEqual({ status: 'completed', output: `done\n${standIn.record}`, command: 'cd sub', exitCode: 0 });
  });

  it('returns a job id for run_in_background in the same output shape as Bash (plan §4)', async () => {
    const { jobs, run } = await setUp();
    const bash = await run('Bash', { command: 'serve', run_in_background: true });
    const standIn = await run(STAND_IN, { command: 'serve', run_in_background: true });
    expect(standIn).toEqual(bash);
    expect(standIn.output).toContain(`Started background job ${JOB_ID}`);
    expect(jobs.started.map((request) => ({ command: request.command, timeoutMs: request.timeoutMs }))).toEqual([
      { command: 'serve', timeoutMs: LIMITS.bash.backgroundTimeoutMs },
      { command: 'serve', timeoutMs: LIMITS.bash.backgroundTimeoutMs },
    ]);
  });

  it('moves a call past its timeout to the background in the same output shape as Bash (plan §4)', async () => {
    const moved = async (name: string) => {
      const context = await setUp({ printed: () => 'first\n', exits: false });
      const running = context.run(name, { command: 'long-command' });
      await pollUntil(() => armedMs(context.timers).includes(LIMITS.bash.defaultTimeoutMs), { description: 'the call timer is armed at the default', boundMs: WAIT_BOUND_MS });
      context.timers.fire(LIMITS.bash.defaultTimeoutMs);
      const result = await running;
      const adopted = context.jobs.adopted.map((request) => ({ command: request.command, timeoutMs: request.timeoutMs, seen: Buffer.from(request.output.seen).toString('utf8') }));
      const cwds = context.commands.spawned.map((entry) => entry.cwd);
      context.commands.stopAll();
      return { result, adopted, cwds, folder: context.folder, project: context.project };
    };
    const bash = await moved('Bash');
    const standIn = await moved(STAND_IN);
    expect(standIn.result).toEqual(bash.result);
    expect(standIn.result).toEqual({
      status: 'completed',
      output: `first\nThe command did not complete within its timeout of ${LIMITS.bash.defaultTimeoutMs} ms and was moved to the background as ${JOB_ID}. Read its output with BashOutput (bash_id ${JOB_ID}) and stop it with KillBash (shell_id ${JOB_ID}).`,
    });
    expect(standIn.adopted).toEqual([{ command: 'long-command', timeoutMs: LIMITS.bash.backgroundTimeoutMs, seen: 'first\n' }]);
    expect(standIn.adopted).toEqual(bash.adopted);
    expect(standIn.cwds).toEqual([standIn.folder]);
    expect(bash.cwds).toEqual([bash.project]);
  });
});

describe('the permission subject of a tool built from the shell-command runner', () => {
  const subjectContext = { cwd: '/work', workingDirectory: '/work', home: '/home/someone', roots: ['/work'], paths: testPaths() };

  it('names the tool itself when the spec gives no policy name (plan §2)', () => {
    const tool = standInFor('/work/fixed');
    expect(tool.subject({ command: 'ls -la' }, subjectContext)).toEqual({ kind: 'command', tool: STAND_IN, command: 'ls -la' });
    expect('policyName' in tool).toBe(false);
  });

  it('names the policy name the tool declares in its identity (plan §2)', () => {
    const tool = standInFor('/work/fixed', { policyName: 'Bash' });
    expect(tool.subject({ command: 'ls -la' }, subjectContext)).toEqual({ kind: 'command', tool: 'Bash', command: 'ls -la' });
    expect(tool.policyName).toBe('Bash');
    expect(tool.name).toBe(STAND_IN);
  });
});
