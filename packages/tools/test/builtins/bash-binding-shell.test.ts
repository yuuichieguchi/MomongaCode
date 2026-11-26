import { describe, expect, it } from 'vitest';
import { EMPTY_FILE_RULES, EMPTY_PROTECTED_SET } from '@momonga/foundation';
import type { Sandbox, SandboxPolicy } from '@momonga/sandbox';
import { TEST_BUILTIN_TOOL_OFFER, TEST_TOOL_LIMITS } from '@momonga/testkit';
import type { ShellHost } from '@momonga/tools';
import { nodeShellHost } from '@momonga/tools';
import { createBuiltinTools } from '../../src/builtins/index.ts';
import type { BackgroundJobStart, BackgroundJobs } from '../../src/ports.ts';
import type { ToolContext } from '../../src/types.ts';
import { fakeSandbox } from '../helpers.ts';
import { makeBuiltins } from './fixtures.ts';

type Env = Readonly<Record<string, string | undefined>>;

type ArgvCall = { script: string; env: Env; positional: readonly string[] | undefined };

const fakeShellOf = () => {
  const calls: ArgvCall[] = [];
  const shell = {
    description: 'fake-shell',
    argvOf: async (script: string, env: Env, positional?: readonly string[]): Promise<readonly string[]> => {
      calls.push({ script, env, positional });
      return ['/fake/sh', '-c', script, ...(positional ?? [])];
    },
    envOf: (env: Readonly<Record<string, string>>): Record<string, string> => {
      const { DROPPED_BY_SHELL: _dropped, ...rest } = env;
      return { ...rest, FAKE_SHELL_MARK: '1' };
    },
    builtins: new Set<string>(),
  };
  return { shell, calls };
};

type Spawned = { argv: readonly string[]; env: Readonly<Record<string, string>> };

const REFUSED = 'the recording sandbox runs nothing';

const recordingSandbox = (spawned: Spawned[], inner: Sandbox = fakeSandbox): Sandbox => ({
  kind: 'seatbelt',
  spawn: (command, policy, signal, descriptors) => {
    spawned.push({ argv: [...command.argv], env: { ...command.env } });
    if (command.argv[0] === '/fake/sh') return Promise.reject(new Error(REFUSED));
    return inner.spawn(command, policy, signal, descriptors);
  },
});

const askedHost = (asked: string[]): ShellHost => ({
  platform: 'linux',
  isExecutable: (file) => {
    asked.push(file);
    return true;
  },
  child: nodeShellHost().child,
});

const POLICY: SandboxPolicy = { writableRoots: ['/work'], writeDenied: [], writeDeniedLiterals: [], readDenied: [], network: 'deny', fileRules: EMPTY_FILE_RULES, protectedSet: EMPTY_PROTECTED_SET };

const ENV = { PATH: '/usr/bin:/bin', DROPPED_BY_SHELL: 'x' };

const bashTool = () => {
  const tool = createBuiltinTools(TEST_BUILTIN_TOOL_OFFER).find((candidate) => candidate.name === 'Bash');
  if (tool === undefined) throw new Error('no Bash tool');
  return tool;
};

const contextOf = (extra: Record<string, unknown>): ToolContext =>
  ({
    runId: 'run-1',
    idemKey: 'k'.repeat(64),
    callId: 'call-1',
    env: ENV,
    sandboxPolicy: POLICY,
    session: { cwd: '/work' },
    limits: TEST_TOOL_LIMITS,
    random: { hex: (bytes: number) => 'a'.repeat(bytes * 2) },
    clock: { now: () => 1000 },
    expired: new AbortController().signal,
    signal: new AbortController().signal,
    stopForTimeout: () => undefined,
    spawnMarker: async () => ({ file: '/markers/bash-1', fd: 3, mode: 'flock', settle: async () => undefined }),
    ...extra,
  }) as unknown as ToolContext;

const expectFakeShellSpawn = (spawned: Spawned[], asked: string[], scriptEnding: string): void => {
  const ours = spawned.filter((entry) => entry.argv[0] === '/fake/sh');
  expect(ours).toHaveLength(1);
  const [only] = ours;
  expect(only?.argv.slice(0, 2)).toEqual(['/fake/sh', '-c']);
  expect(only?.argv).toHaveLength(3);
  expect(only?.argv[2]?.endsWith(scriptEnding)).toBe(true);
  expect(only?.env['FAKE_SHELL_MARK']).toBe('1');
  expect(only?.env['DROPPED_BY_SHELL']).toBeUndefined();
  expect(only?.env['PAGER']).toBe('cat');
  expect(only?.env['GIT_TERMINAL_PROMPT']).toBe('0');
  expect(spawned.some((entry) => entry.argv[0]?.endsWith('bash') === true)).toBe(false);
  expect(asked).toEqual([]);
};

describe('the Bash tool runs the shell its sandbox binding declares', () => {
  it('a foreground command spawns the argv and the env of ctx.shell, and looks up no host bash', async () => {
    const { shell, calls } = fakeShellOf();
    const spawned: Spawned[] = [];
    const asked: string[] = [];
    const ctx = contextOf({ shell: async () => shell, sandbox: recordingSandbox(spawned), shellHost: askedHost(asked) });
    await expect(bashTool().execute({ command: 'echo from-the-model' }, ctx, { waitUntil: 0 })).rejects.toThrow();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.script.endsWith('\necho from-the-model')).toBe(true);
    expectFakeShellSpawn(spawned, asked, '\necho from-the-model');
  });

  it('a background job spawns exactly [..., command] from ctx.shell, and looks up no host bash', async () => {
    const { shell, calls } = fakeShellOf();
    const spawned: Spawned[] = [];
    const asked: string[] = [];
    const started: BackgroundJobStart[] = [];
    const jobs = { start: async (request: BackgroundJobStart) => (started.push(request), { jobId: 'bash_aaaaaaaaaaaa' }) } as unknown as BackgroundJobs;
    const ctx = contextOf({ shell: async () => shell, jobs, sandbox: recordingSandbox(spawned), shellHost: askedHost(asked) });
    const result = await bashTool().execute({ command: 'sleep 1', run_in_background: true }, ctx, { waitUntil: 0 });
    expect(result).toMatchObject({ status: 'completed', detached: true });
    expect(started).toHaveLength(1);
    await expect(started[0]?.spawn('/markers/job-1', new AbortController().signal, 4)).rejects.toThrow();
    expect(calls.map((call) => call.script)).toEqual(['sleep 1']);
    expect(spawned.filter((entry) => entry.argv[0] === '/fake/sh').map((entry) => entry.argv)).toEqual([['/fake/sh', '-c', 'sleep 1']]);
    expectFakeShellSpawn(spawned, asked, 'sleep 1');
  });

  it('the executor hands the shell of the batch to the Bash tool', async () => {
    const { shell } = fakeShellOf();
    const spawned: Spawned[] = [];
    const tools = await makeBuiltins({ sandbox: recordingSandbox(spawned) });
    await tools.run('Bash', { command: 'echo through-the-executor' }, { mode: 'bypassPermissions', env: ENV, shell: async () => shell } as Record<string, unknown>);
    const ours = spawned.filter((entry) => entry.argv[0] === '/fake/sh');
    expect(ours).toHaveLength(1);
    expect(ours[0]?.argv[2]?.endsWith('\necho through-the-executor')).toBe(true);
    expect(ours[0]?.env['FAKE_SHELL_MARK']).toBe('1');
    expect(spawned.some((entry) => entry.argv[0]?.endsWith('bash') === true)).toBe(false);
  });
});
