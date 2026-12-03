import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { assertPlanProfile } from '@momonga/config';
import type { AcpAgentPlanProfile } from '@momonga/config';
import { nodeFileSystem, systemTiming } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_STDIO_LAUNCH, createFakeClock, createFakeTimers, createTempDir, pollUntil, testAgentProfileData, testProcessInspector } from '@momonga/testkit';
import type { FakeTimers } from '@momonga/testkit';
import { AGY_SIGNED_OUT_ERROR, agyCloseReaction, agyNewSessionResult, sessionUpdate, agyInitializeReaction, agyNewSessionReaction, agySignedOutReaction, installFakeAcpAgent, AGY_INITIALIZE_RESULT } from '@momonga/testkit/fake-acp-agent';
import type { FakeAcpAgentScript, FakeAcpReaction, InstalledFakeAcpAgent } from '@momonga/testkit/fake-acp-agent';
import type { CleanupContext } from '@momonga/testkit';
import { spawn } from '@momonga/testkit/child-process';
import { checkAgentProgram, createAgentChecks } from '../../src/acp-agent/check.ts';
import { agentAccountsOf } from '../../src/acp-agent/accounts.ts';
import type { AgentCheckHost } from '../../src/acp-agent/check.ts';
import { onCleanup } from '../process/helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const SID = 'agy-check-session';
const PROFILE = { command: 'agy', args: ['acp', '--sandbox'], installText: 'Install agy.', signInText: 'Sign in with agy.' };
const LONG_LIMIT = { limitMs: 600_000, label: 'the plan operation limit' };

const scriptOf = (reactions: Readonly<Record<string, readonly FakeAcpReaction[]>>): FakeAcpAgentScript => ({ requestIds: 'text-from-one', reactions });

const SIGNED_IN = scriptOf({ initialize: [agyInitializeReaction()], 'session/new': [agyNewSessionReaction(SID)], 'session/close': [agyCloseReaction()] });

type Harness = { readonly host: AgentCheckHost; readonly markers: string; readonly temp: string; readonly warnings: string[] };

const harnessOf = (searchPath: string | undefined, limit = LONG_LIMIT): Harness => {
  const root = createTempDir();
  onCleanup(() => fs.rmSync(root, { recursive: true, force: true }));
  const markers = path.join(root, 'agents');
  const temp = path.join(root, 'tmp');
  fs.mkdirSync(markers, { mode: 0o700 });
  fs.mkdirSync(temp);
  const warnings: string[] = [];
  const host: AgentCheckHost = {
    program: { files: nodeFileSystem, launch: TEST_STDIO_LAUNCH, markers: { dir: markers, inspector: testProcessInspector(), onWarning: (message) => void warnings.push(message) }, env: { PATH: searchPath ?? '' }, timing: systemTiming },
    searchPath,
    files: nodeFileSystem,
    tempRoot: temp,
    clientInfo: { name: 'MomongaCode', version: '0.0.0-test' },
    timing: systemTiming,
    limit,
  };
  return { host, markers, temp, warnings };
};

const installed = (context: CleanupContext, scripts: readonly FakeAcpAgentScript[]): InstalledFakeAcpAgent => installFakeAcpAgent(context, 'agy', scripts);

const sentMethods = (agent: InstalledFakeAcpAgent): string[][] =>
  agent.launches().map((launch) => launch.wire.flatMap((entry) => (entry.direction === 'received' && typeof entry.message['method'] === 'string' ? [entry.message['method']] : [])));

const receivedParams = (agent: InstalledFakeAcpAgent, method: string): unknown[] =>
  agent.launches().flatMap((launch) => launch.wire.flatMap((entry) => (entry.direction === 'received' && entry.message['method'] === method ? [entry.message['params']] : [])));

const cleanAfter = (harness: Harness): void => {
  expect(fs.readdirSync(harness.markers)).toEqual([]);
  expect(fs.readdirSync(harness.temp)).toEqual([]);
  expect(harness.warnings).toEqual([]);
};

describe('the check of an agent program behind a plan profile', () => {
  it('a signed-in agent reports its models and modes as data; the check runs initialize, session/new in a fresh folder and session/close, never authenticate, with the profile args', async (context) => {
    const agent = installed(context, [SIGNED_IN]);
    const harness = harnessOf(agent.bin);
    const checked = await checkAgentProgram(harness.host, PROFILE, new AbortController().signal);
    expect(checked).toEqual({
      state: 'signedIn',
      models: [
        { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
        { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
        { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
        { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
        { id: 'gemini-pro-orchestrator-argon', name: 'Orchestrator (Argon)' },
        { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
        { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
      ],
      reported: [agyNewSessionResult(SID)],
    });
    expect(sentMethods(agent)).toEqual([['initialize', 'session/new', 'session/close']]);
    expect(agent.launches().map((launch) => launch.args)).toEqual([['acp', '--sandbox']]);
    const [opened] = receivedParams(agent, 'session/new') as Array<{ cwd: string }>;
    expect(path.dirname(opened!.cwd)).toBe(harness.temp);
    expect(fs.existsSync(opened!.cwd)).toBe(false);
    cleanAfter(harness);
  });

  it('every update that arrives before the last answer is returned with the session/new answer, as data and in wire order', async (context) => {
    const modeUpdate = sessionUpdate(SID, { sessionUpdate: 'current_mode_update', currentModeId: 'plan' });
    const titleUpdate = sessionUpdate(SID, { sessionUpdate: 'session_info_update', title: 'check' });
    const late = sessionUpdate(SID, { sessionUpdate: 'session_info_update', title: 'after the last answer' });
    const agent = installed(context, [scriptOf({ initialize: [agyInitializeReaction()], 'session/new': [{ ...agyNewSessionReaction(SID), afterAnswer: [modeUpdate] }], 'session/close': [{ steps: [titleUpdate], answer: { result: {} }, afterAnswer: [late] }] })]);
    const harness = harnessOf(agent.bin);
    const checked = await checkAgentProgram(harness.host, PROFILE, new AbortController().signal);
    expect(checked.state === 'signedIn' ? checked.reported : undefined).toEqual([agyNewSessionResult(SID), { sessionId: SID, update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' } }, { sessionId: SID, update: { sessionUpdate: 'session_info_update', title: 'check' } }]);
    cleanAfter(harness);
  });

  it('an agent that does not report session/close is not sent it', async (context) => {
    const { sessionCapabilities: _dropped, session_capabilities: _alsoDropped, ...capabilities } = AGY_INITIALIZE_RESULT['agentCapabilities'] as Record<string, never>;
    const agent = installed(context, [scriptOf({ initialize: [{ answer: { result: { ...AGY_INITIALIZE_RESULT, agentCapabilities: capabilities } } }], 'session/new': [agyNewSessionReaction(SID)] })]);
    const harness = harnessOf(agent.bin);
    expect((await checkAgentProgram(harness.host, PROFILE, new AbortController().signal)).state).toBe('signedIn');
    expect(sentMethods(agent)).toEqual([['initialize', 'session/new']]);
    cleanAfter(harness);
  });

  it('a program found only on the inherited PATH is never started: the command is looked up only on the plan-command path', async (context) => {
    const agent = installed(context, [SIGNED_IN]);
    vi.stubEnv('PATH', `${agent.bin}${path.delimiter}${process.env['PATH'] ?? ''}`);
    onCleanup(() => void vi.unstubAllEnvs());
    const empty = createTempDir();
    onCleanup(() => fs.rmSync(empty, { recursive: true, force: true }));
    const harness = harnessOf(empty);
    expect(await checkAgentProgram(harness.host, PROFILE, new AbortController().signal)).toEqual({ state: 'missing' });
    expect(agent.launches()).toEqual([]);
    cleanAfter(harness);
  });

  it('with no plan-command path at all the program is not installed', async (context) => {
    const agent = installed(context, [SIGNED_IN]);
    const harness = harnessOf(undefined);
    expect(await checkAgentProgram(harness.host, PROFILE, new AbortController().signal)).toEqual({ state: 'missing' });
    expect(agent.launches()).toEqual([]);
    cleanAfter(harness);
  });

  it('a signed-out answer to initialize or to session/new is not signed in, and authenticate is never sent', async (context) => {
    const agent = installed(context, [scriptOf({ initialize: [agySignedOutReaction()] }), scriptOf({ initialize: [agyInitializeReaction()], 'session/new': [agySignedOutReaction()] })]);
    const harness = harnessOf(agent.bin);
    expect(await checkAgentProgram(harness.host, PROFILE, new AbortController().signal)).toEqual({ state: 'signedOut' });
    expect(await checkAgentProgram(harness.host, PROFILE, new AbortController().signal)).toEqual({ state: 'signedOut' });
    expect(sentMethods(agent)).toEqual([['initialize'], ['initialize', 'session/new']]);
    expect(AGY_SIGNED_OUT_ERROR.code).toBe(-32_000);
    cleanAfter(harness);
  });

  it("another refusal shows the agent's message as it is", async (context) => {
    const agent = installed(context, [scriptOf({ initialize: [agyInitializeReaction()], 'session/new': [{ answer: { error: { code: -32_603, message: 'Internal error: quota service unavailable' } } }] })]);
    const harness = harnessOf(agent.bin);
    expect(await checkAgentProgram(harness.host, PROFILE, new AbortController().signal)).toEqual({ state: 'failed', message: 'Internal error: quota service unavailable' });
    cleanAfter(harness);
  });

  it('a program that exits before answering shows what it wrote on stderr, or else its exit code', async (context) => {
    const agent = installed(context, [scriptOf({ initialize: [{ steps: [{ kind: 'exit', code: 3 }], answer: { result: {} } }] })]);
    const harness = harnessOf(agent.bin);
    expect(await checkAgentProgram(harness.host, PROFILE, new AbortController().signal)).toEqual({ state: 'failed', message: 'agy exited with code 3' });
    expect(await checkAgentProgram(harness.host, PROFILE, new AbortController().signal)).toEqual({ state: 'failed', message: 'the fake agent agy has no script for start 2' });
    cleanAfter(harness);
  });

  it('a check that passes its bound closes the connection, stops the program and says so', async (context) => {
    const agent = installed(context, [scriptOf({ initialize: [{ steps: [{ kind: 'delay', ms: 600_000 }], answer: { result: {} } }] })]);
    const harness = harnessOf(agent.bin, { limitMs: 1_500, label: 'the plan operation limit' });
    expect(await checkAgentProgram(harness.host, PROFILE, new AbortController().signal)).toEqual({ state: 'failed', message: 'agy did not finish within the plan operation limit of 1500 ms' });
    cleanAfter(harness);
  });
});

describe('one check per profile at a time', () => {
  it('concurrent asks share one check, and one asker leaving does not end it for the others', async (context) => {
    const agent = installed(context, [scriptOf({ initialize: [{ steps: [{ kind: 'delay', ms: 300 }], answer: { result: AGY_INITIALIZE_RESULT } }], 'session/new': [agyNewSessionReaction(SID)], 'session/close': [agyCloseReaction()] }), SIGNED_IN]);
    const harness = harnessOf(agent.bin);
    const checks = createAgentChecks(harness.host, new AbortController().signal);
    const leaving = new AbortController();
    const first = checks.check('test-agent', PROFILE, leaving.signal);
    const second = checks.check('test-agent', PROFILE, new AbortController().signal);
    leaving.abort(new Error('the asker left'));
    await expect(first).rejects.toThrow('the asker left');
    expect((await second).state).toBe('signedIn');
    expect(agent.launches()).toHaveLength(1);
    expect((await checks.check('test-agent', PROFILE, new AbortController().signal)).state).toBe('signedIn');
    expect(agent.launches()).toHaveLength(2);
    cleanAfter(harness);
  });
});

describe('the facts of the last check of a profile are kept in memory, not stored', () => {
  it('a signed-in check keeps the state its report holds, a later signed-in check replaces it, and a profile never checked has none', async (context) => {
    const plan = sessionUpdate(SID, { sessionUpdate: 'current_mode_update', currentModeId: 'plan' });
    const agent = installed(context, [SIGNED_IN, scriptOf({ initialize: [agyInitializeReaction()], 'session/new': [{ ...agyNewSessionReaction(SID, { mode: 'plan' }), afterAnswer: [plan] }], 'session/close': [agyCloseReaction()] })]);
    const harness = harnessOf(agent.bin);
    const checks = createAgentChecks(harness.host, new AbortController().signal);
    expect(checks.stateOf('test-agent')).toBeUndefined();
    await checks.check('test-agent', PROFILE, new AbortController().signal);
    expect(checks.stateOf('test-agent')?.mode).toBe('default');
    await checks.check('test-agent', PROFILE, new AbortController().signal);
    expect(checks.stateOf('test-agent')?.mode).toBe('plan');
    expect(checks.stateOf('other-agent')).toBeUndefined();
    cleanAfter(harness);
  });
});

const agentProfileOf = (id: string, command: string): AcpAgentPlanProfile => {
  const data = testAgentProfileData() as { acpAgent: Record<string, unknown> };
  const profile = assertPlanProfile({ ...data, id, acpAgent: { ...data.acpAgent, command, args: ['acp'] } }, `test profile ${id}`);
  if (profile.adapter !== 'acp-agent') throw new Error('the test profile is not of the agent kind');
  return profile;
};

const FAILING = agentProfileOf('failing-agent', 'agy');
const ABSENT = agentProfileOf('absent-agent', 'absent-agent-program');

const accountsWith = (host: AgentCheckHost) =>
  agentAccountsOf({ profiles: [FAILING, ABSENT], checks: createAgentChecks(host, new AbortController().signal), planTargets: async () => [] })({ kind: 'all' }, new AbortController().signal);

const rowOf = (cause: unknown) => ({ profile: FAILING.id, label: FAILING.id, active: true, pinnedBy: [], state: 'needs_sign_in', cause });

const ABSENT_ROW = { profile: ABSENT.id, label: ABSENT.id, active: true, pinnedBy: [], state: 'needs_sign_in', cause: 'Install the Test Agent program.' };

describe('a check that fails gives the row of its profile with its cause, and the list still answers', () => {
  it('an agent that exits before answering', async (context) => {
    const agent = installed(context, [scriptOf({ initialize: [{ steps: [{ kind: 'exit', code: 3 }], answer: { result: {} } }] })]);
    const harness = harnessOf(agent.bin);
    expect((await accountsWith(harness.host)).accounts).toEqual([rowOf('agy exited with code 3'), ABSENT_ROW]);
    cleanAfter(harness);
  });

  it('an agent that passes the bound', async (context) => {
    const agent = installed(context, [scriptOf({ initialize: [{ steps: [{ kind: 'delay', ms: 600_000 }], answer: { result: {} } }] })]);
    const harness = harnessOf(agent.bin, { limitMs: 1_500, label: 'the plan operation limit' });
    expect((await accountsWith(harness.host)).accounts).toEqual([rowOf('agy did not finish within the plan operation limit of 1500 ms'), ABSENT_ROW]);
    cleanAfter(harness);
  });

  it('a start that rejects because its marker cannot be written', async (context) => {
    const agent = installed(context, [SIGNED_IN]);
    const harness = harnessOf(agent.bin);
    fs.rmSync(harness.markers, { recursive: true });
    const answer = await accountsWith(harness.host);
    expect(answer.accounts).toEqual([rowOf(expect.stringContaining(harness.markers)), ABSENT_ROW]);
    expect(agent.launches()).toEqual([]);
    expect(fs.existsSync(harness.markers)).toBe(false);
    expect(fs.readdirSync(harness.temp)).toEqual([]);
    expect(harness.warnings).toEqual([]);
  });
});

const HANGING = scriptOf({ initialize: [{ steps: [{ kind: 'delay', ms: 600_000 }], answer: { result: {} } }] });

const TEST_BOUND_MS = 15_000;

const STDERR_SETTLE_MS = 2_000;

const settlesAtTimer = async <T>(timers: FakeTimers, delayMs: number, check: { readonly result: Promise<T>; settled(): boolean }): Promise<T> => {
  await pollUntil(() => timers.pending().some((timer) => timer.delayMs === delayMs), { description: `a ${delayMs} ms timer of the check`, boundMs: TEST_BOUND_MS });
  const due = timers.pending().find((timer) => timer.delayMs === delayMs);
  expect(due).toBeDefined();
  await timers.advanceAsync((due?.dueAt ?? 0) - timers.now() - 1);
  expect(check.settled()).toBe(false);
  await timers.advanceAsync(1);
  return withinBound(check.result, 'the check');
};

const withinBound = async <T>(work: Promise<T>, what: string): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not end within ${TEST_BOUND_MS} ms`)), TEST_BOUND_MS);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
};

describe('the bound of a check governs every step from its creation', () => {
  it('a check asked after the lifetime ended starts nothing and makes no folder', async (context) => {
    const agent = installed(context, [SIGNED_IN]);
    const harness = harnessOf(agent.bin);
    const lifetime = new AbortController();
    const reason = new Error('the runtime is stopping');
    lifetime.abort(reason);
    const checks = createAgentChecks(harness.host, lifetime.signal);
    await expect(withinBound(checks.check('test-agent', PROFILE, new AbortController().signal), 'the check')).rejects.toBe(reason);
    expect(agent.launches()).toEqual([]);
    cleanAfter(harness);
  });

  it('the lifetime ending while the program is being started stops the program, even when it never answers', async (context) => {
    const agent = installed(context, [HANGING]);
    const harness = harnessOf(agent.bin);
    const lifetime = new AbortController();
    const reason = new Error('the runtime is stopping');
    const open: AgentCheckHost['program']['files']['open'] = async (...args) => {
      lifetime.abort(reason);
      return harness.host.program.files.open(...args);
    };
    const host: AgentCheckHost = { ...harness.host, program: { ...harness.host.program, files: { ...harness.host.program.files, open } } };
    await expect(withinBound(checkAgentProgram(host, PROFILE, lifetime.signal), 'the check')).rejects.toBe(reason);
    cleanAfter(harness);
  });

  it('a folder that cannot be made leaves no limit timer and no listener on the lifetime', async (context) => {
    const agent = installed(context, [SIGNED_IN]);
    const harness = harnessOf(agent.bin);
    const pending = new Set<unknown>();
    const timing: AgentCheckHost['timing'] = {
      ...systemTiming,
      setTimeout: (callback, ms) => {
        const timer = systemTiming.setTimeout(() => {
          pending.delete(timer);
          callback();
        }, ms);
        pending.add(timer);
        return timer;
      },
      clearTimeout: (timer) => {
        pending.delete(timer);
        systemTiming.clearTimeout(timer);
      },
    };
    const lifetime = new AbortController();
    const listening = new Set<unknown>();
    const add = lifetime.signal.addEventListener.bind(lifetime.signal);
    const remove = lifetime.signal.removeEventListener.bind(lifetime.signal);
    lifetime.signal.addEventListener = ((type: string, listener: Parameters<AbortSignal['addEventListener']>[1], options?: Parameters<AbortSignal['addEventListener']>[2]) => {
      listening.add(listener);
      add(type, listener, options);
    }) as AbortSignal['addEventListener'];
    lifetime.signal.removeEventListener = ((type: string, listener: Parameters<AbortSignal['removeEventListener']>[1], options?: Parameters<AbortSignal['removeEventListener']>[2]) => {
      listening.delete(listener);
      remove(type, listener, options);
    }) as AbortSignal['removeEventListener'];
    const refused = new Error('no folder can be made');
    const host: AgentCheckHost = { ...harness.host, timing, files: { ...harness.host.files, mkdtemp: async () => Promise.reject(refused) } };
    await expect(checkAgentProgram(host, PROFILE, lifetime.signal)).rejects.toBe(refused);
    expect(pending.size).toBe(0);
    expect(listening.size).toBe(0);
    expect(agent.launches()).toEqual([]);
    cleanAfter(harness);
  });
});

const EXITS_AT_ONCE = scriptOf({ initialize: [{ steps: [{ kind: 'exit', code: 3 }], answer: { result: {} } }] });

describe('the error output of a checked program is read within the bound of its stop', () => {
  it('a process that left the group, closed the marker and holds the error output open does not hold the check: its tail is the cause, within the stop bound, and the next check starts fresh', async (context) => {
    const agent = installed(context, [EXITS_AT_ONCE, EXITS_AT_ONCE]);
    const harness = harnessOf(agent.bin);
    const holderPidFile = path.join(harness.temp, '..', 'holder.pid');
    onCleanup(() => {
      if (!fs.existsSync(holderPidFile)) return;
      for (const pid of fs.readFileSync(holderPidFile, 'utf8').split('\n').filter((line) => line !== '')) {
        try {
          process.kill(Number(pid), 'SIGKILL');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
      }
    });
    const holder = `/usr/bin/perl -MPOSIX -e 'POSIX::close($_) for 3 .. 255; setpgrp(0, 0); open(my $f, ">>", $ARGV[0]); print $f "$$\\n"; close($f); print STDERR "held by a process outside the group\\n"; sleep 60' '${holderPidFile}' >/dev/null & exec "$0" "$@"`;
    const launch: AgentCheckHost['program']['launch'] = { ...TEST_STDIO_LAUNCH, commandOf: (argv) => ({ file: '/bin/sh', args: ['-c', holder, ...argv] }) };
    const timers = createFakeTimers(createFakeClock(0));
    const host: AgentCheckHost = { ...harness.host, program: { ...harness.host.program, launch, timing: { ...systemTiming, ...timers } } };
    const checks = createAgentChecks(host, new AbortController().signal);
    const first = await settlesAtTimer(timers, STDERR_SETTLE_MS, settledFlag(checks.check('test-agent', PROFILE, new AbortController().signal)));
    expect(first).toEqual({ state: 'failed', message: 'held by a process outside the group' });
    const second = await settlesAtTimer(timers, STDERR_SETTLE_MS, settledFlag(checks.check('test-agent', PROFILE, new AbortController().signal)));
    expect(second.state).toBe('failed');
    expect(agent.launches()).toHaveLength(2);
    expect(fs.readdirSync(harness.markers)).toEqual([]);
    expect(fs.readdirSync(harness.temp)).toEqual([]);
  });

  it('an error of the error output gives a row with a cause, not a thrown error', async (context) => {
    const agent = installed(context, [scriptOf({ initialize: [{ steps: [{ kind: 'delay', ms: 1_000 }, { kind: 'exit', code: 3 }], answer: { result: {} } }] })]);
    const harness = harnessOf(agent.bin);
    const broken = new Error('the error output broke');
    const spawnProcess = ((...args: Parameters<typeof spawn>) => {
      const child = spawn(...args);
      const input = child.stdin;
      if (input === null) throw new Error('the agent program was started without an input pipe');
      const write = input.write.bind(input);
      input.write = ((...written: Parameters<typeof write>) => {
        child.stderr?.destroy(broken);
        return write(...written);
      }) as typeof input.write;
      return child;
    }) as typeof spawn;
    const host: AgentCheckHost = { ...harness.host, program: { ...harness.host.program, spawnProcess } };
    const answer = await withinBound(accountsWith(host), 'the account list');
    expect(answer.accounts[0]).toEqual(rowOf(`agy exited with code 3 (its error output could not be read: ${broken.message})`));
    cleanAfter(harness);
  });
});

const SHORT_LIMIT = { limitMs: 1_500, label: 'the plan operation limit' };
const LIMIT_TEXT = 'agy did not finish within the plan operation limit of 1500 ms';


const lateStart = (harness: Harness): { readonly open: AgentCheckHost['program']['files']['open']; readonly asked: Promise<void>; go(): void } => {
  const asked = Promise.withResolvers<void>();
  const going = Promise.withResolvers<void>();
  return {
    open: async (...args) => {
      asked.resolve();
      await going.promise;
      return harness.host.program.files.open(...args);
    },
    asked: asked.promise,
    go: () => going.resolve(),
  };
};

const settledFlag = <T>(work: Promise<T>): { readonly result: Promise<T>; settled(): boolean } => {
  let settled = false;
  const result = work.finally(() => {
    settled = true;
  });
  return { result, settled: () => settled };
};


describe('every wait of a check ends with its bound, and every acquired thing is released on every path', () => {
  it('a program lookup that never answers ends with the bound and starts nothing', async (context) => {
    const agent = installed(context, [SIGNED_IN]);
    const harness = harnessOf(agent.bin, SHORT_LIMIT);
    const timers = createFakeTimers(createFakeClock(0));
    const asked = Promise.withResolvers<void>();
    const unanswered = (): Promise<never> => {
      asked.resolve();
      return new Promise<never>(() => undefined);
    };
    const host: AgentCheckHost = { ...harness.host, timing: { ...systemTiming, ...timers }, files: { ...harness.host.files, access: unanswered, stat: unanswered } };
    const ended = settledFlag(checkAgentProgram(host, PROFILE, new AbortController().signal));
    await withinBound(asked.promise, 'the program lookup');
    await timers.advanceAsync(SHORT_LIMIT.limitMs - 1);
    expect(ended.settled()).toBe(false);
    await timers.advanceAsync(1);
    expect(await withinBound(ended.result, 'the check')).toEqual({ state: 'failed', message: LIMIT_TEXT });
    expect(agent.launches()).toEqual([]);
    cleanAfter(harness);
  });

  it('a folder made after the bound ended gives the bound as the result, and the check settles once the late folder is removed', async (context) => {
    const agent = installed(context, [SIGNED_IN]);
    const harness = harnessOf(agent.bin, SHORT_LIMIT);
    const timers = createFakeTimers(createFakeClock(0));
    const made = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    const mkdtemp: AgentCheckHost['files']['mkdtemp'] = async (prefix) => {
      asked.resolve();
      await made.promise;
      return harness.host.files.mkdtemp(prefix);
    };
    const host: AgentCheckHost = { ...harness.host, timing: { ...systemTiming, ...timers }, files: { ...harness.host.files, mkdtemp } };
    const ended = settledFlag(checkAgentProgram(host, PROFILE, new AbortController().signal));
    await withinBound(asked.promise, 'the folder request');
    await timers.advanceAsync(SHORT_LIMIT.limitMs);
    expect(ended.settled()).toBe(false);
    made.resolve();
    expect(await withinBound(ended.result, 'the check')).toEqual({ state: 'failed', message: LIMIT_TEXT });
    expect(agent.launches()).toEqual([]);
    cleanAfter(harness);
  });

  it('a program started after the bound ended gives the bound as the result, and the check settles once the late program is stopped', async (context) => {
    const agent = installed(context, [scriptOf({ initialize: [{ steps: [{ kind: 'delay', ms: 600_000 }], answer: { result: {} } }] })]);
    const harness = harnessOf(agent.bin, SHORT_LIMIT);
    const timers = createFakeTimers(createFakeClock(0));
    const late = lateStart(harness);
    const host: AgentCheckHost = { ...harness.host, timing: { ...systemTiming, ...timers }, program: { ...harness.host.program, files: { ...harness.host.program.files, open: late.open } } };
    const check = settledFlag(checkAgentProgram(host, PROFILE, new AbortController().signal));
    await withinBound(late.asked, 'the start of the program');
    await timers.advanceAsync(SHORT_LIMIT.limitMs);
    expect(check.settled()).toBe(false);
    late.go();
    expect(await withinBound(check.result, 'the check')).toEqual({ state: 'failed', message: LIMIT_TEXT });
    cleanAfter(harness);
  });

  it('a program started after the bound ended whose stop fails still has its folder removed, and the failure is the one error of the check and of the teardown wait', async (context) => {
    const agent = installed(context, [HANGING]);
    const harness = harnessOf(agent.bin, SHORT_LIMIT);
    const refused = new Error('the late program could not be stopped');
    const timers = createFakeTimers(createFakeClock(0));
    const late = lateStart(harness);
    const groups: number[] = [];
    const terminate: NonNullable<AgentCheckHost['program']['terminate']> = async (pgid) => {
      groups.push(pgid);
      throw refused;
    };
    const host: AgentCheckHost = { ...harness.host, timing: { ...systemTiming, ...timers }, program: { ...harness.host.program, terminate, files: { ...harness.host.program.files, open: late.open } } };
    const checks = createAgentChecks(host, new AbortController().signal);
    const checked = checks.check('test-agent', PROFILE, new AbortController().signal);
    const ended = checks.ended();
    await withinBound(late.asked, 'the start of the program');
    await timers.advanceAsync(SHORT_LIMIT.limitMs);
    late.go();
    await expect(withinBound(checked, 'the check')).rejects.toBe(refused);
    await expect(withinBound(ended, 'the teardown wait')).rejects.toBe(refused);
    expect(fs.readdirSync(harness.temp)).toEqual([]);
    for (const group of groups) expect(() => process.kill(-group, 0)).toThrow(/ESRCH/);
  });

  it('an agent whose output a process outside its group holds open after it exits ends the check with the bound', async (context) => {
    const agent = installed(context, [EXITS_AT_ONCE]);
    const harness = harnessOf(agent.bin, SHORT_LIMIT);
    const holderPidFile = path.join(harness.temp, '..', 'output-holder.pid');
    onCleanup(() => {
      if (!fs.existsSync(holderPidFile)) return;
      try {
        process.kill(Number(fs.readFileSync(holderPidFile, 'utf8')), 'SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    });
    const holder = `/usr/bin/perl -MPOSIX -e 'POSIX::close($_) for 3 .. 255; setpgrp(0, 0); open(my $f, ">", $ARGV[0]); print $f $$; close($f); sleep 60' '${holderPidFile}' 2>/dev/null & exec "$0" "$@"`;
    const launch: AgentCheckHost['program']['launch'] = { ...TEST_STDIO_LAUNCH, commandOf: (argv) => ({ file: '/bin/sh', args: ['-c', holder, ...argv] }) };
    const timers = createFakeTimers(createFakeClock(0));
    const host: AgentCheckHost = { ...harness.host, timing: { ...systemTiming, ...timers }, program: { ...harness.host.program, launch } };
    const check = settledFlag(checkAgentProgram(host, PROFILE, new AbortController().signal));
    await pollUntil(() => fs.existsSync(holderPidFile) && agent.launches().length === 1, { description: 'the agent exited while its output is held', boundMs: TEST_BOUND_MS });
    expect(await settlesAtTimer(timers, SHORT_LIMIT.limitMs, check)).toEqual({ state: 'failed', message: LIMIT_TEXT });
    cleanAfter(harness);
  });
});

const RELEASE_BOUND_MS = 22_125;

const never = <T>(): Promise<T> => new Promise<never>(() => undefined);

const settlesAtReleaseBound = <T>(timers: FakeTimers, check: { readonly result: Promise<T>; settled(): boolean }): Promise<T> => settlesAtTimer(timers, RELEASE_BOUND_MS, check);

const failureOf = <T>(work: Promise<T>): Promise<unknown> =>
  work.then(
    (value) => {
      throw new Error(`the check did not fail: ${JSON.stringify(value)}`);
    },
    (error: unknown) => error,
  );

describe('every failure of a check is observed exactly once', () => {
  it('a check whose connection cannot be opened and whose folder cannot be removed throws both failures as one error', async (context) => {
    const agent = installed(context, [SIGNED_IN]);
    const harness = harnessOf(agent.bin);
    const opening = new Error('the connection cannot be opened');
    const removal = new Error('the folder cannot be removed');
    const host: AgentCheckHost = { ...harness.host, files: { ...harness.host.files, rm: async () => Promise.reject(removal) } };
    Object.defineProperty(host, 'clientInfo', {
      get: () => {
        throw opening;
      },
    });
    const error = await withinBound(failureOf(checkAgentProgram(host, PROFILE, new AbortController().signal)), 'the check');
    expect(error).toBeInstanceOf(AggregateError);
    expect(error).toMatchObject({ errors: [opening, removal] });
  });

  it('a release that fails within the bound is the error of the check, the warning at the bound still lists what is held, and a removal that fails after the bound is a warning that names it', async (context) => {
    const agent = installed(context, [HANGING]);
    const harness = harnessOf(agent.bin, SHORT_LIMIT);
    const timers = createFakeTimers(createFakeClock(0));
    const stopping = new Error('the program could not be stopped');
    const removal = new Error('the folder could not be removed');
    const opened = Promise.withResolvers<void>();
    const terminated = Promise.withResolvers<void>();
    const removing = Promise.withResolvers<void>();
    const removed = Promise.withResolvers<void>();
    const groups: number[] = [];
    const host: AgentCheckHost = {
      ...harness.host,
      timing: { ...systemTiming, ...timers },
      files: {
        ...harness.host.files,
        rm: async () => {
          removing.resolve();
          await removed.promise;
          throw removal;
        },
      },
      program: {
        ...harness.host.program,
        files: {
          ...harness.host.program.files,
          open: async (...args) => {
            opened.resolve();
            return harness.host.program.files.open(...args);
          },
        },
        terminate: async (pgid) => {
          groups.push(pgid);
          terminated.resolve();
          throw stopping;
        },
      },
    };
    const check = settledFlag(failureOf(checkAgentProgram(host, PROFILE, new AbortController().signal)));
    await withinBound(opened.promise, 'the start of the program');
    await timers.advanceAsync(SHORT_LIMIT.limitMs);
    await withinBound(terminated.promise, 'the stop of the program');
    await withinBound(removing.promise, 'the removal of the folder');
    expect(await settlesAtReleaseBound(timers, check)).toBe(stopping);
    expect(harness.warnings).toEqual([expect.stringContaining('folder still held')]);
    removed.resolve();
    await pollUntil(() => harness.warnings.length === 2, { description: 'the warning of the late removal', boundMs: TEST_BOUND_MS });
    expect(harness.warnings[1]).toContain('folder');
    expect(harness.warnings[1]).toContain(removal.message);
    for (const group of groups) expect(() => process.kill(-group, 0)).toThrow(/ESRCH/);
  });

  it('a program that exits before answering and whose stop fails gives that failure once, to the check and to the teardown wait', async (context) => {
    const agent = installed(context, [EXITS_AT_ONCE]);
    const harness = harnessOf(agent.bin);
    const stopping = new Error('the program could not be stopped');
    const host: AgentCheckHost = { ...harness.host, program: { ...harness.host.program, terminate: async () => Promise.reject(stopping) } };
    const checks = createAgentChecks(host, new AbortController().signal);
    const checked = failureOf(checks.check('test-agent', PROFILE, new AbortController().signal));
    const ended = failureOf(checks.ended());
    expect(await withinBound(checked, 'the check')).toBe(stopping);
    expect(await withinBound(ended, 'the teardown wait')).toBe(stopping);
  });

  it('the teardown wait returns only after every check settled, with the failures of all of them', async (context) => {
    const agent = installed(context, [SIGNED_IN]);
    const harness = harnessOf(agent.bin);
    const making = new Error('the first folder cannot be made');
    const removal = new Error('the second folder cannot be removed');
    const removing = Promise.withResolvers<void>();
    const removed = Promise.withResolvers<void>();
    let made = 0;
    const host: AgentCheckHost = {
      ...harness.host,
      files: {
        ...harness.host.files,
        mkdtemp: async (prefix) => {
          made += 1;
          if (made === 1) throw making;
          return harness.host.files.mkdtemp(prefix);
        },
        rm: async () => {
          removing.resolve();
          await removed.promise;
          throw removal;
        },
      },
    };
    const checks = createAgentChecks(host, new AbortController().signal);
    const failures = Promise.all([failureOf(checks.check('first-agent', PROFILE, new AbortController().signal)), failureOf(checks.check('second-agent', PROFILE, new AbortController().signal))]);
    const ended = settledFlag(failureOf(checks.ended()));
    await withinBound(removing.promise, 'the removal of the folder of the check that made one');
    expect(ended.settled()).toBe(false);
    removed.resolve();
    expect(await withinBound(failures, 'the checks')).toEqual(expect.arrayContaining([making, removal]));
    const error = await withinBound(ended.result, 'the teardown wait');
    expect(error).toBeInstanceOf(AggregateError);
    expect(error).toMatchObject({ errors: expect.arrayContaining([making, removal]) });
    expect(error).toMatchObject({ errors: { length: 2 } });
  });
});

describe('a release that never ends does not hold a check past its release bound', () => {
  it('a folder that is never made ends with the bound and settles at the release bound, saying what is still held', async (context) => {
    const agent = installed(context, [SIGNED_IN]);
    const harness = harnessOf(agent.bin, SHORT_LIMIT);
    const timers = createFakeTimers(createFakeClock(0));
    const asked = Promise.withResolvers<void>();
    const mkdtemp: AgentCheckHost['files']['mkdtemp'] = () => {
      asked.resolve();
      return never();
    };
    const host: AgentCheckHost = { ...harness.host, timing: { ...systemTiming, ...timers }, files: { ...harness.host.files, mkdtemp } };
    const check = settledFlag(checkAgentProgram(host, PROFILE, new AbortController().signal));
    await withinBound(asked.promise, 'the folder request');
    await timers.advanceAsync(SHORT_LIMIT.limitMs);
    expect(await settlesAtReleaseBound(timers, check)).toEqual({ state: 'failed', message: LIMIT_TEXT });
    expect(harness.warnings).toEqual([expect.stringContaining('folder still held')]);
    expect(agent.launches()).toEqual([]);
  });

  it('a program that never starts ends with the bound and settles at the release bound, saying the program and the folder it would start in are still held', async (context) => {
    const agent = installed(context, [SIGNED_IN]);
    const harness = harnessOf(agent.bin, SHORT_LIMIT);
    const timers = createFakeTimers(createFakeClock(0));
    const asked = Promise.withResolvers<void>();
    const open: AgentCheckHost['program']['files']['open'] = () => {
      asked.resolve();
      return never();
    };
    const host: AgentCheckHost = { ...harness.host, timing: { ...systemTiming, ...timers }, program: { ...harness.host.program, files: { ...harness.host.program.files, open } } };
    const check = settledFlag(checkAgentProgram(host, PROFILE, new AbortController().signal));
    await withinBound(asked.promise, 'the start of the program');
    await timers.advanceAsync(SHORT_LIMIT.limitMs);
    expect(await settlesAtReleaseBound(timers, check)).toEqual({ state: 'failed', message: LIMIT_TEXT });
    expect(harness.warnings).toEqual([expect.stringContaining('folder, program still held')]);
  });

  it('a program stop that never ends gives the bound as the result and settles at the release bound, saying the program is still held', async (context) => {
    const agent = installed(context, [HANGING]);
    const harness = harnessOf(agent.bin, SHORT_LIMIT);
    const timers = createFakeTimers(createFakeClock(0));
    const opened = Promise.withResolvers<void>();
    const terminated = Promise.withResolvers<void>();
    const groups: number[] = [];
    const host: AgentCheckHost = {
      ...harness.host,
      timing: { ...systemTiming, ...timers },
      program: {
        ...harness.host.program,
        files: {
          ...harness.host.program.files,
          open: async (...args) => {
            opened.resolve();
            return harness.host.program.files.open(...args);
          },
        },
        terminate: (pgid) => {
          groups.push(pgid);
          terminated.resolve();
          return never();
        },
      },
    };
    const check = settledFlag(checkAgentProgram(host, PROFILE, new AbortController().signal));
    await withinBound(opened.promise, 'the start of the program');
    await timers.advanceAsync(SHORT_LIMIT.limitMs);
    await withinBound(terminated.promise, 'the stop of the program');
    expect(await settlesAtReleaseBound(timers, check)).toEqual({ state: 'failed', message: LIMIT_TEXT });
    expect(groups).toHaveLength(1);
    expect(harness.warnings).toEqual([expect.stringContaining('program')]);
    for (const group of groups) expect(() => process.kill(-group, 0)).toThrow(/ESRCH/);
  });

  it('a folder removal that never ends gives the answer and settles at the release bound, saying what is still held', async (context) => {
    const agent = installed(context, [SIGNED_IN]);
    const harness = harnessOf(agent.bin);
    const timers = createFakeTimers(createFakeClock(0));
    const asked = Promise.withResolvers<void>();
    const rm: AgentCheckHost['files']['rm'] = () => {
      asked.resolve();
      return never();
    };
    const host: AgentCheckHost = { ...harness.host, timing: { ...systemTiming, ...timers }, files: { ...harness.host.files, rm } };
    const check = settledFlag(checkAgentProgram(host, PROFILE, new AbortController().signal));
    await withinBound(asked.promise, 'the removal of the folder');
    const value = await settlesAtReleaseBound(timers, check);
    expect(value.state).toBe('signedIn');
    expect(harness.warnings).toEqual([expect.stringContaining('folder still held')]);
    expect(fs.readdirSync(harness.markers)).toEqual([]);
  });
});
