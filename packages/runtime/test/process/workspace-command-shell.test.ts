import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_CHILD_UNPROTECTED, createTempDir, removeTempDir } from '@momonga/testkit';
import { ensureMomongaDirs, momongaPaths } from '@momonga/foundation';
import { createUnsandboxed } from '@momonga/sandbox';
import type { CommandShell, Sandbox } from '@momonga/sandbox';
import { workspaceCommandSandbox } from '../../src/process/workspace-command-sandbox.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

type Spawned = { argv: readonly string[]; env: Readonly<Record<string, string>> };

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map(removeTempDir));
});

describe('workspaceCommandSandbox', () => {
  it('spawns shell.argvOf(command, input.env) with shell.envOf applied after the tool command environment', async () => {
    const home = createTempDir();
    const workspace = createTempDir();
    temps.push(home, workspace);
    const inputEnv = { PATH: '/usr/bin:/bin' };
    await ensureMomongaDirs(momongaPaths(fs.realpathSync(home), process.platform, inputEnv));
    const argvEnvs: Readonly<Record<string, string | undefined>>[] = [];
    const envInputs: Readonly<Record<string, string>>[] = [];
    const shell: CommandShell = {
      description: 'fake-shell',
      argvOf: (script, env, positional) => {
        argvEnvs.push(env);
        return ['/fake/sh', '-c', script, ...(positional ?? [])];
      },
      envOf: (env) => {
        envInputs.push(env);
        const { GIT_PAGER: _dropped, ...rest } = env;
        return { ...rest, FAKE_SHELL_MARK: '1' };
      },
      builtins: new Set<string>(),
    };
    const spawned: Spawned[] = [];
    const shellOfEnvs: Readonly<Record<string, string | undefined>>[] = [];
    const inner = createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 });
    const sandbox: Sandbox = {
      kind: 'seatbelt',
      spawn: (command, policy, signal, descriptors) => {
        spawned.push({ argv: [...command.argv], env: { ...command.env } });
        return inner.spawn({ ...command, argv: ['/bin/sh', ...command.argv.slice(1)] }, policy, signal, descriptors);
      },
    };
    const commands = await workspaceCommandSandbox(
      {
        home,
        platform: process.platform,
        env: inputEnv,
        signal: new AbortController().signal,
        sandbox: 'seatbelt',
        network: 'deny',
        warn: () => undefined,
        credentialNaming: { models: { connections: [] }, credentials: {} },
      },
      () => async () => ({ sandbox, shellOf: async (env) => (shellOfEnvs.push(env), shell) }),
    );
    const run = await commands.start('exit 0', workspace, { PATH: '/usr/bin:/bin', PAGER: 'less', GIT_PAGER: 'less' }, new AbortController().signal);
    expect(await run.exited).toEqual({ code: 0 });
    expect(spawned.map((entry) => entry.argv)).toEqual([['/fake/sh', '-c', 'exit 0']]);
    expect(shellOfEnvs).toEqual([inputEnv]);
    expect(argvEnvs).toEqual([inputEnv]);
    expect(envInputs).toHaveLength(1);
    expect(envInputs[0]?.['PAGER']).toBe('cat');
    expect(envInputs[0]?.['GIT_PAGER']).toBe('cat');
    expect(spawned[0]?.env['FAKE_SHELL_MARK']).toBe('1');
    expect(spawned[0]?.env['PAGER']).toBe('cat');
    expect(spawned[0]?.env).not.toHaveProperty('GIT_PAGER');
  });
});
