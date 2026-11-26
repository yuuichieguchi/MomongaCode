import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_CHILD_UNPROTECTED } from '@momonga/testkit';
import { ruleEnforcementOf } from '@momonga/foundation';
import { createUnsandboxed } from '@momonga/sandbox';
import type { Sandbox } from '@momonga/sandbox';
import type { SandboxBindings } from '../../src/ports.ts';
import path from 'node:path';
import type { CommandShell } from '@momonga/sandbox';
import { DEADLINE_MS, createdRun, makeEnv } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

type Spawned = { argv: readonly string[]; env: Readonly<Record<string, string>> };

const fakeShell = {
  description: 'fake-shell',
  argvOf: async (script: string, _env: Readonly<Record<string, string | undefined>>, positional?: readonly string[]) => ['/fake/sh', '-c', script, ...(positional ?? [])],
  envOf: (env: Readonly<Record<string, string>>) => ({ ...env, FAKE_SHELL_MARK: '1' }),
  builtins: new Set<string>(),
};

const translating = (spawned: Spawned[]): Sandbox => {
  const inner = createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 });
  return {
    kind: inner.kind,
    spawn: (command, policy, signal, descriptors) => {
      spawned.push({ argv: [...command.argv], env: { ...command.env } });
      const argv = command.argv[0] === '/fake/sh' ? ['/bin/sh', ...command.argv.slice(1)] : command.argv;
      return inner.spawn({ ...command, argv }, policy, signal, descriptors);
    },
  };
};

const bindingsOf = (sandbox: Sandbox, shell: CommandShell = fakeShell): SandboxBindings =>
  ({ acquire: async () => ({ value: { sandbox, ruleEnforcement: ruleEnforcementOf(sandbox.kind), shellOf: () => shell }, release: () => undefined }) }) as unknown as SandboxBindings;

const countingShell = (): { shell: CommandShell; given: Readonly<Record<string, string>>[] } => {
  const given: Readonly<Record<string, string>>[] = [];
  return {
    given,
    shell: {
      description: 'fake-shell',
      argvOf: async (script, _env, positional) => ['/fake/sh', '-c', script, ...(positional ?? [])],
      envOf: (env) => {
        given.push(env);
        const { LANG: _dropped, ...rest } = env;
        return { ...rest, FAKE_SHELL_MARK: String(Number(env['FAKE_SHELL_MARK'] ?? '0') + 1) };
      },
      builtins: new Set<string>(),
    },
  };
};

const expectThroughShellOnce = (spawned: Spawned[], script: string, given: Readonly<Record<string, string>>[]): void => {
  const throughShell = spawned.filter((entry) => entry.argv[0] === '/fake/sh');
  const target = throughShell.filter((entry) => entry.argv.at(-1) === script);
  expect(target.map((entry) => entry.argv)).toEqual([['/fake/sh', '-c', script]]);
  expect(target[0]?.env['FAKE_SHELL_MARK']).toBe('1');
  expect(target[0]?.env).not.toHaveProperty('LANG');
  expect(given.length).toBe(throughShell.length);
  expect(given.every((env) => env['LANG'] === 'C')).toBe(true);
};

describe('a hook runs with the shell of the sandbox binding the worker holds', () => {
  it('spawns the UserPromptSubmit hook as shell.argvOf(command) with the env passed through shell.envOf', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo prompt-context' }] }] };
    env.gateway.script.push(textStep('Hi.'));
    const spawned: Spawned[] = [];
    const run = await env.enqueue('hello');
    await env.runOnce(env.worker('worker-1', { tools: { sandboxes: bindingsOf(translating(spawned)) } }));
    expect(env.run(run.id).status).toBe('COMPLETED');
    const hook = spawned.filter((entry) => entry.argv[0] === '/fake/sh');
    expect(hook.map((entry) => entry.argv)).toEqual([['/fake/sh', '-c', 'echo prompt-context']]);
    expect(hook[0]?.env['FAKE_SHELL_MARK']).toBe('1');
    expect(spawned.some((entry) => entry.argv[0]?.endsWith('bash') === true)).toBe(false);
  });

  it('spawns a verification condition as shell.argvOf(command) with the env passed through shell.envOf once', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.gateway.script.push(textStep('Done.'));
    const { shell, given } = countingShell();
    const spawned: Spawned[] = [];
    const run = createdRun(
      await env.store.createRunAndEnqueue(env.session.id, { input: 'check', timeoutMs: DEADLINE_MS - env.clock.now(), limits: {}, pins: {}, mandate: { completion: { conditions: [{ command: 'exit 0' }] } } } as never),
    );
    await env.runOnce(env.worker('worker-1', { tools: { sandboxes: bindingsOf(translating(spawned), shell) } }));
    expect(env.run(run.id).status).toBe('COMPLETED');
    expectThroughShellOnce(spawned, 'exit 0', given);
  });

  it('spawns a PreToolUse hook as shell.argvOf(command) with the env passed through shell.envOf once', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = { PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'echo frozen >&2; exit 2' }] }] };
    env.gateway.script.push(callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: path.join(env.project, 'out.txt'), content: 'x' } }]), textStep('Blocked.'));
    const { shell, given } = countingShell();
    const spawned: Spawned[] = [];
    const run = await env.enqueue('write it');
    await env.runOnce(env.worker('worker-1', { tools: { sandboxes: bindingsOf(translating(spawned), shell) } }));
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.ofType(run.id, 'hook.completed')).toMatchObject([{ hookEvent: 'PreToolUse', outcome: 'blocked' }]);
    expectThroughShellOnce(spawned, 'echo frozen >&2; exit 2', given);
  });
});
