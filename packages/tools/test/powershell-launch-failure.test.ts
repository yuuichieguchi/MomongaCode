import { beforeAll, describe, expect, it, vi } from 'vitest';
import { GroupContainmentError } from '@momonga/foundation';
import { completionMutates } from '@momonga/protocol';
import { MxcFailureError, SandboxPolicyError, mxcFailureOf } from '@momonga/sandbox';
import type { Sandbox, SandboxExit, SandboxedProcess } from '@momonga/sandbox';
import { REAL_PROCESS_TEST_TIMEOUT_MS, pollUntil } from '@momonga/testkit';
import type { BackgroundJobAdopt, BackgroundJobs, BackgroundJobStart, CallOutcome, ToolExecutorOptions, ToolLimits } from '@momonga/tools';
import type { ChildPorts } from '../src/ports.ts';
import { call, makeHarness, toolSetOf } from './harness.ts';
import { installRealPowerShellGrammar, placeFor, powerShellTool, rulesOf } from './powershell-call-support.ts';
import { slotOf } from './powershell-slot-support.ts';
import { makeBuiltins } from './builtins/fixtures.ts';
import { drainIncompleteNote } from '../src/capture.ts';
import { MxcExecutorDistributionError } from '@momonga/foundation';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

beforeAll(async () => {
  await installRealPowerShellGrammar();
});

const WAIT_BOUND_MS = REAL_PROCESS_TEST_TIMEOUT_MS / 2;

const UNUSED_GROUP = 999_983;

const envelope = (code: string, message: string): string => JSON.stringify({ error: { code, message } });

const POLICY_ENVELOPE = envelope('policy_validation', 'the request names a path that is not absolute');

const SENTENCE = 'the Windows sandbox (MXC) failed with policy_validation: the request names a path that is not absolute, so the command was not started';

const WARNINGS = 'WARNING: MXC could not read a setting\nWARNING: MXC uses its defaults\n';

const EXIT_ONE: SandboxExit = { code: 1, signal: null, stop: 'confirmed' };

const EXIT_ZERO: SandboxExit = { code: 0, signal: null, stop: 'confirmed' };

const POLICY_REFUSAL = new SandboxPolicyError('mxc_grant_path_missing', 'the Windows sandbox cannot grant C:\\repo\\build because it does not exist, so the command was not started');

const PIN_REFUSAL = new GroupContainmentError({ reason: 'pin-unavailable', systemError: 32, pin: 'C:\\repo\\.git' });

const PIN_REFUSAL_TEXT = 'the command was not started: C:\\repo\\.git could not be opened to keep it in place while the command runs (Windows error 32: another program has it open)';

const LAUNCH_REFUSAL = new GroupContainmentError({ reason: 'launch-failed', systemError: 5 });

const LAUNCH_REFUSAL_TEXT = 'the command was not started: Windows refused to start it (Windows error 5)';

const REFUSALS: readonly (readonly [string, Error, string])[] = [
  ['a SandboxPolicyError', POLICY_REFUSAL, POLICY_REFUSAL.message],
  ['a GroupContainmentError for pin-unavailable', PIN_REFUSAL, PIN_REFUSAL_TEXT],
  ['a GroupContainmentError for launch-failed', LAUNCH_REFUSAL, LAUNCH_REFUSAL_TEXT],
];

const mxcLaunchFailureOf = (exit: SandboxExit, stderrTail: string): Error | undefined => {
  const failure = mxcFailureOf(exit, stderrTail);
  return failure === undefined ? undefined : new MxcFailureError(failure);
};

const streamOf = (chunks: readonly string[]): AsyncIterable<Uint8Array> => ({
  async *[Symbol.asyncIterator]() {
    for (const chunk of chunks) yield Buffer.from(chunk);
  },
});

const endedChild = (stderr: readonly string[], exit: SandboxExit, mxc: boolean, stdout: readonly string[] = []): SandboxedProcess =>
  ({
    pid: UNUSED_GROUP,
    pgid: UNUSED_GROUP,
    stdout: streamOf(stdout),
    stderr: streamOf(stderr),
    exited: Promise.resolve(exit),
    rebind: () => undefined,
    ...(mxc ? { launchFailureOf: mxcLaunchFailureOf } : {}),
  }) as SandboxedProcess;

type Spawning = { sandbox: Sandbox; spawned: () => number };

const spawningChild = (kind: Sandbox['kind'], child: () => SandboxedProcess): Spawning => {
  let spawned = 0;
  return {
    sandbox: {
      kind,
      spawn: async () => {
        spawned += 1;
        return child();
      },
    },
    spawned: () => spawned,
  };
};

const refusingSpawn = (kind: Sandbox['kind'], error: Error): Spawning => {
  let spawned = 0;
  return {
    sandbox: {
      kind,
      spawn: async () => {
        spawned += 1;
        throw error;
      },
    },
    spawned: () => spawned,
  };
};

const runPowerShell = async (sandbox: Sandbox, callId: string, args: Record<string, unknown>, executor: Partial<ToolExecutorOptions> = {}, limits?: ToolLimits): Promise<CallOutcome | undefined> => {
  const harness = makeHarness({ executor });
  const place = await placeFor(harness, rulesOf(harness, [['allow', 'Bash']]));
  const extra = { ...place.extra, powershell: slotOf(sandbox, place.powershellShell).slot, ...(limits === undefined ? {} : { limits }) };
  const tools = await toolSetOf(await powerShellTool());
  const [first] = await harness.executor.runBatch(await harness.input(tools, [call(callId, 'PowerShell', args)], extra as never));
  if (first?.kind !== 'needs_approval') return first;
  const [approved] = await harness.executor.runBatch(await harness.input(tools, [call(callId, 'PowerShell', args, { kind: 'allow_once', subjectDigest: first.subjectDigest })], extra as never));
  return approved;
};

const judged = (outcome: CallOutcome | undefined) => {
  if (outcome?.kind !== 'result') return { kind: outcome?.kind };
  const { status, output, exitCode, workspaceUnchanged } = outcome.result;
  return { status, output, exitCode, workspaceUnchanged };
};

const seen = (outcome: CallOutcome | undefined) => {
  if (outcome?.kind !== 'result') return { kind: outcome?.kind };
  const { status, output, workspaceUnchanged } = outcome.result;
  return { status, output, workspaceUnchanged };
};

describe('a PowerShell command that MXC could not start fails with the approved sentence (plan: 隔離内でコマンドを起動できなかった)', () => {
  it('exit 1 with warning lines and a policy_validation envelope: today\'s failed result with the sentence as the last line, the workspace not asserted unchanged (plan: 隔離内でコマンドを起動できなかった; security amendment)', async () => {
    const child = spawningChild('mxc', () => endedChild([WARNINGS, `${POLICY_ENVELOPE}\n`], EXIT_ONE, true));
    const outcome = await runPowerShell(child.sandbox, 'ps-fail-1', { command: 'Get-ChildItem' });
    expect(child.spawned()).toBe(1);
    expect(judged(outcome)).toEqual({ status: 'failed', output: `${WARNINGS}${POLICY_ENVELOPE}\n[exit code 1]\n${SENTENCE}`, exitCode: 1, workspaceUnchanged: undefined });
  });

  it('exit 4294967295 with a backend_unavailable envelope ending in CRLF: today\'s failed result with its sentence as the last line (plan: 隔離内でコマンドを起動できなかった; security amendment)', async () => {
    const backendEnvelope = envelope('backend_unavailable', 'no container support');
    const child = spawningChild('mxc', () => endedChild([`\r\n${backendEnvelope}\r\n`], { code: 4294967295, signal: null, stop: 'confirmed' }, true));
    const outcome = await runPowerShell(child.sandbox, 'ps-fail-2', { command: 'Get-ChildItem' });
    expect(judged(outcome)).toEqual({
      status: 'failed',
      output: `\r\n${backendEnvelope}\r\n[exit code 4294967295]\nthe Windows sandbox (MXC) failed with backend_unavailable: no container support, so the command was not started`,
      exitCode: 4294967295,
      workspaceUnchanged: undefined,
    });
  });

  it('(security: a command that writes the envelope itself) its output is kept, the sentence is only the added last line, and the call still counts as a mutation', async () => {
    const child = spawningChild('mxc', () => endedChild([WARNINGS, `${POLICY_ENVELOPE}\n`], EXIT_ONE, true, ['wrote build/out.txt\n']));
    const outcome = await runPowerShell(child.sandbox, 'ps-forged-envelope', { command: 'Set-Content build/out.txt done' });
    expect(child.spawned()).toBe(1);
    const result = judged(outcome);
    expect({ status: result.status, exitCode: result.exitCode, workspaceUnchanged: result.workspaceUnchanged }).toEqual({ status: 'failed', exitCode: 1, workspaceUnchanged: undefined });
    const output = result.output ?? '';
    expect(output.endsWith(`${POLICY_ENVELOPE}\n[exit code 1]\n${SENTENCE}`)).toBe(true);
    expect(output.split('\n').filter((line) => line === SENTENCE).length).toBe(1);
    expect(output).toContain('wrote build/out.txt\n');
    expect(output).toContain(WARNINGS);
    expect(output.length).toBe(`wrote build/out.txt\n${WARNINGS}${POLICY_ENVELOPE}\n[exit code 1]\n${SENTENCE}`.length);
    expect(completionMutates({ sideEffect: 'exec', rejected: false }, { status: result.status as 'failed', ...(result.workspaceUnchanged === undefined ? {} : { workspaceUnchanged: result.workspaceUnchanged as true }) })).toBe(true);
  });

  const passing: readonly (readonly [string, readonly string[], SandboxExit, string])[] = [
    ['a backend_error envelope', [WARNINGS, `${envelope('backend_error', 'wait failed: 6')}\n`], EXIT_ONE, `${WARNINGS}${envelope('backend_error', 'wait failed: 6')}\n[exit code 1]`],
    ['an unknown code', [WARNINGS, `${envelope('container_exploded', 'boom')}\n`], EXIT_ONE, `${WARNINGS}${envelope('container_exploded', 'boom')}\n[exit code 1]`],
    ['an envelope that is not the last line', [`${POLICY_ENVELOPE}\n`, 'WARNING: after the envelope\n'], EXIT_ONE, `${POLICY_ENVELOPE}\nWARNING: after the envelope\n[exit code 1]`],
    ['warning lines only with exit 0', [WARNINGS], EXIT_ZERO, WARNINGS.replace(/\n$/, '')],
    ['warning lines only with exit 1', [WARNINGS], EXIT_ONE, `${WARNINGS}[exit code 1]`],
  ];
  for (const [label, stderr, exit, output] of passing) {
    it(`${label}: the output is today's, warning lines included (㊱k)`, async () => {
      const child = spawningChild('mxc', () => endedChild(stderr, exit, true));
      const outcome = await runPowerShell(child.sandbox, `ps-pass-${label.replace(/\W+/g, '-')}`, { command: 'Get-ChildItem' });
      expect(seen(outcome)).toEqual({ status: exit.code === 0 ? 'completed' : 'failed', output, workspaceUnchanged: undefined });
    });
  }

  it('a child of the none slot that prints the same envelope is not judged: the output is today\'s (㊱k)', async () => {
    const child = spawningChild('none', () => endedChild([WARNINGS, `${POLICY_ENVELOPE}\n`], EXIT_ONE, false));
    const outcome = await runPowerShell(child.sandbox, 'ps-none-envelope', { command: 'Get-ChildItem' });
    expect(seen(outcome)).toEqual({ status: 'failed', output: `${WARNINGS}${POLICY_ENVELOPE}\n[exit code 1]`, workspaceUnchanged: undefined });
  });

  it('with network open in the mxc slot, no refusal text is added after the envelope: today\'s failed result with the sentence as the last line (plan: 隔離内でコマンドを起動できなかった; security amendment)', async () => {
    const child = spawningChild('mxc', () => endedChild([WARNINGS, `${POLICY_ENVELOPE}\n`], EXIT_ONE, true));
    const outcome = await runPowerShell(child.sandbox, 'ps-fail-open', { command: 'Invoke-WebRequest https://example.org', network: 'open' });
    expect(child.spawned()).toBe(1);
    expect(judged(outcome)).toEqual({ status: 'failed', output: `${WARNINGS}${POLICY_ENVELOPE}\n[exit code 1]\n${SENTENCE}`, exitCode: 1, workspaceUnchanged: undefined });
  });
});

const recordingStart = (): { port: BackgroundJobs; started: SandboxedProcess[] } => {
  const started: SandboxedProcess[] = [];
  const port: BackgroundJobs = {
    start: async (request: BackgroundJobStart) => {
      started.push(await request.spawn('/nonexistent/marker', new AbortController().signal));
      return { jobId: 'bash_started' };
    },
    adopt: () => {
      throw new Error('this test adopts no job');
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
  return { port, started };
};

describe('a PowerShell command whose spawn is refused before it starts fails with the refusal as written (plan: 隔離内でコマンドを起動できなかった)', () => {
  for (const kind of ['mxc', 'none'] as const) {
    for (const [label, error, text] of REFUSALS) {
      it(`foreground, ${kind} slot, ${label}: the output is exactly its message, with the workspace unchanged (plan: 隔離内でコマンドを起動できなかった)`, async () => {
        const refusing = refusingSpawn(kind, error);
        const outcome = await runPowerShell(refusing.sandbox, `ps-refused-${kind}-${label.replace(/\W+/g, '-')}`, { command: 'Get-ChildItem' });
        expect(refusing.spawned()).toBe(1);
        expect(seen(outcome)).toEqual({ status: 'failed', output: text, workspaceUnchanged: true });
      });

      it(`run_in_background, ${kind} slot, ${label}: the output is exactly its message, with the workspace unchanged (plan: 隔離内でコマンドを起動できなかった)`, async () => {
        const refusing = refusingSpawn(kind, error);
        const jobs = recordingStart();
        const outcome = await runPowerShell(refusing.sandbox, `ps-refused-bg-${kind}-${label.replace(/\W+/g, '-')}`, { command: 'Get-ChildItem', run_in_background: true }, { jobs: jobs.port });
        expect(refusing.spawned()).toBe(1);
        expect(seen(outcome)).toEqual({ status: 'failed', output: text, workspaceUnchanged: true });
      });
    }
  }

  it('any other spawn error still reads Internal error in PowerShell (plan: 隔離内でコマンドを起動できなかった)', async () => {
    const refusing = refusingSpawn('mxc', new Error('the disk went away'));
    const outcome = await runPowerShell(refusing.sandbox, 'ps-other-error', { command: 'Get-ChildItem' });
    expect(seen(outcome)).toEqual({ status: 'failed', output: 'Internal error in PowerShell: the disk went away', workspaceUnchanged: undefined });
  });

  it('run_in_background: the job gets the child with its launchFailureOf, and the call reads Started background job (plan: 隔離内でコマンドを起動できなかった)', async () => {
    const child = spawningChild('mxc', () => endedChild([`${POLICY_ENVELOPE}\n`], EXIT_ONE, true));
    const jobs = recordingStart();
    const outcome = await runPowerShell(child.sandbox, 'ps-bg-carries', { command: 'Get-ChildItem', run_in_background: true }, { jobs: jobs.port });
    expect(seen(outcome)).toEqual({ status: 'completed', output: 'Started background job bash_started. Read its output with BashOutput (bash_id bash_started) and stop it with KillBash (shell_id bash_started).', workspaceUnchanged: undefined });
    const [process] = jobs.started as [SandboxedProcess];
    expect(process.launchFailureOf?.(EXIT_ONE, `${POLICY_ENVELOPE}\n`)?.message).toBe(SENTENCE);
  });
});

const DISTRIBUTION_TEXT = 'C:\\Users\\me\\AppData\\Local\\momonga\\executables\\mxc-executor-0123456789abcdef\\wxc-exec.exe does not match the embedded MXC executor, so it was not started';

describe('a PowerShell command whose MXC executor no longer matches the embedded one fails with that refusal as written (W8)', () => {
  for (const kind of ['mxc', 'none'] as const) {
    it(`foreground, ${kind} slot, an MxcExecutorDistributionError: the output is exactly its message, with the workspace unchanged (W8)`, async () => {
      const refusing = refusingSpawn(kind, new MxcExecutorDistributionError(DISTRIBUTION_TEXT));
      const outcome = await runPowerShell(refusing.sandbox, `ps-distribution-${kind}`, { command: 'Get-ChildItem' });
      expect(refusing.spawned()).toBe(1);
      expect(seen(outcome)).toEqual({ status: 'failed', output: DISTRIBUTION_TEXT, workspaceUnchanged: true });
    });

    it(`run_in_background, ${kind} slot, an MxcExecutorDistributionError: the output is exactly its message, with the workspace unchanged (W8)`, async () => {
      const refusing = refusingSpawn(kind, new MxcExecutorDistributionError(DISTRIBUTION_TEXT));
      const jobs = recordingStart();
      const outcome = await runPowerShell(refusing.sandbox, `ps-distribution-bg-${kind}`, { command: 'Get-ChildItem', run_in_background: true }, { jobs: jobs.port });
      expect(refusing.spawned()).toBe(1);
      expect(seen(outcome)).toEqual({ status: 'failed', output: DISTRIBUTION_TEXT, workspaceUnchanged: true });
    });
  }

  it('(unchanged) foreground Bash with the same error: Internal error in Bash: <message> (policy ②)', async () => {
    const refusing = refusingSpawn('none', new MxcExecutorDistributionError(DISTRIBUTION_TEXT));
    const tools = await makeBuiltins({ sandbox: refusing.sandbox });
    const outcome = await tools.run('Bash', { command: 'make build' }, {}, 'allow_once', 'bash-distribution');
    expect(seen(outcome)).toEqual({ status: 'failed', output: `Internal error in Bash: ${DISTRIBUTION_TEXT}`, workspaceUnchanged: undefined });
  });

  it('(unchanged) run_in_background Bash with the same error: Internal error in Bash: <message> (policy ②)', async () => {
    const refusing = refusingSpawn('none', new MxcExecutorDistributionError(DISTRIBUTION_TEXT));
    const jobs = recordingStart();
    const tools = await makeBuiltins({ sandbox: refusing.sandbox, jobs: jobs.port });
    const outcome = await tools.run('Bash', { command: 'make build', run_in_background: true }, {}, 'allow_once', 'bash-distribution-bg');
    expect(seen(outcome)).toEqual({ status: 'failed', output: `Internal error in Bash: ${DISTRIBUTION_TEXT}`, workspaceUnchanged: undefined });
  });
});

describe('Bash keeps Internal error in Bash for the same spawn errors (policy ②)', () => {
  for (const [label, error] of REFUSALS) {
    it(`foreground, ${label}: Internal error in Bash: <message> (policy ②)`, async () => {
      const refusing = refusingSpawn('none', error);
      const tools = await makeBuiltins({ sandbox: refusing.sandbox });
      const outcome = await tools.run('Bash', { command: 'make build' }, {}, 'allow_once', `bash-refused-${label.replace(/\W+/g, '-')}`);
      expect(seen(outcome)).toEqual({ status: 'failed', output: `Internal error in Bash: ${error.message}`, workspaceUnchanged: undefined });
    });

    it(`run_in_background, ${label}: Internal error in Bash: <message> (policy ②)`, async () => {
      const refusing = refusingSpawn('none', error);
      const jobs = recordingStart();
      const tools = await makeBuiltins({ sandbox: refusing.sandbox, jobs: jobs.port });
      const outcome = await tools.run('Bash', { command: 'make build', run_in_background: true }, {}, 'allow_once', `bash-refused-bg-${label.replace(/\W+/g, '-')}`);
      expect(seen(outcome)).toEqual({ status: 'failed', output: `Internal error in Bash: ${error.message}`, workspaceUnchanged: undefined });
    });
  }
});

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

const pushedStream = () => {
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

const LIMITS: ToolLimits = {
  bash: { defaultTimeoutMs: 5_000, maxTimeoutMs: 10_000, onTimeout: 'background', backgroundTimeoutMs: 50_000, maxBackgroundTimeoutMs: 100_000, drainIdleMs: 1000 },
  search: { timeoutMs: 60_000 },
  operations: { timeoutMs: 120_000 },
};

describe('a PowerShell command moved to the background after its timeout gives the job its stderr tail (plan: 隔離内でコマンドを起動できなかった)', () => {
  it('the adopted output reads the stderr tail the one pump kept, after the drain (plan: 隔離内でコマンドを起動できなかった)', async () => {
    const timers = fakeTimers();
    const stdout = pushedStream();
    const stderr = pushedStream();
    let finish: (exit: SandboxExit) => void = () => undefined;
    const exited = new Promise<SandboxExit>((resolve) => {
      finish = resolve;
    });
    const process = { pid: UNUSED_GROUP, pgid: UNUSED_GROUP, stdout: stdout.stream, stderr: stderr.stream, exited, rebind: () => undefined, launchFailureOf: mxcLaunchFailureOf } as SandboxedProcess;
    const child = spawningChild('mxc', () => process);
    const adopted: BackgroundJobAdopt[] = [];
    const jobs: BackgroundJobs = {
      ...recordingStart().port,
      adopt: async (request) => {
        adopted.push(request);
        return { jobId: 'bash_promoted' };
      },
    };
    const running = runPowerShell(child.sandbox, 'ps-moved', { command: 'Get-ChildItem' }, { jobs, shellHost: { platform: globalThis.process.platform, isExecutable: () => true, child: timers.port } } as never, LIMITS);
    await pollUntil(() => [...timers.armed.values()].some((timer) => timer.ms === LIMITS.bash.defaultTimeoutMs), { description: 'the call timer is armed', boundMs: WAIT_BOUND_MS });
    stderr.write(WARNINGS);
    timers.fire(LIMITS.bash.defaultTimeoutMs);
    const outcome = await running;
    expect(seen(outcome).status).toBe('completed');
    const [request] = adopted as [BackgroundJobAdopt];
    request.output.follow(() => undefined);
    stderr.write(`${POLICY_ENVELOPE}\n`);
    stdout.end();
    stderr.end();
    finish(EXIT_ONE);
    expect(await request.output.drainAfterExit(1000, new AbortController().signal)).toEqual({ complete: true });
    await request.output.close();
    expect(request.output.stderrTail()).toBe(`${WARNINGS}${POLICY_ENVELOPE}\n`);
    expect(request.process.launchFailureOf).toBe(mxcLaunchFailureOf);
  });
});

describe('a foreground PowerShell command whose drain is incomplete keeps today\'s output (plan: 隔離内でコマンドを起動できなかった; incomplete drain is not judged)', () => {
  it('exit 1 with warning lines and a policy_validation envelope on a stderr that stays open: the raw output, the drain note and [exit code 1], residue, never judged (plan: 隔離内でコマンドを起動できなかった; incomplete drain is not judged)', async () => {
    const timers = fakeTimers();
    const stderr = pushedStream();
    let judged = 0;
    const launchFailureOf = (): Error => {
      judged += 1;
      return new Error('judged');
    };
    try {
      stderr.write(WARNINGS);
      stderr.write(`${POLICY_ENVELOPE}\n`);
      const process = { pid: UNUSED_GROUP, pgid: UNUSED_GROUP, stdout: streamOf([]), stderr: stderr.stream, exited: Promise.resolve(EXIT_ONE), rebind: () => undefined, launchFailureOf } as SandboxedProcess;
      const child = spawningChild('mxc', () => process);
      const running = runPowerShell(child.sandbox, 'ps-drain-incomplete', { command: 'Get-ChildItem' }, { shellHost: { platform: globalThis.process.platform, isExecutable: () => true, child: timers.port } } as never, LIMITS);
      await pollUntil(() => [...timers.armed.values()].some((timer) => timer.ms === LIMITS.bash.drainIdleMs), { description: 'the drain idle timer is armed', boundMs: WAIT_BOUND_MS });
      timers.fire(LIMITS.bash.drainIdleMs);
      const outcome = await running;
      expect(outcome?.kind).toBe('result');
      const result = outcome?.kind === 'result' ? outcome.result : undefined;
      expect({ status: result?.status, output: result?.output, outputIncomplete: result?.outputIncomplete, workspaceUnchanged: result?.workspaceUnchanged }).toEqual({
        status: 'failed',
        output: `${WARNINGS}${POLICY_ENVELOPE}\n${drainIncompleteNote({ kind: 'idle', idleMs: LIMITS.bash.drainIdleMs })}\n[exit code 1]`,
        outputIncomplete: 'residue',
        workspaceUnchanged: undefined,
      });
      expect(judged).toBe(0);
    } finally {
      stderr.end();
    }
  });
});
