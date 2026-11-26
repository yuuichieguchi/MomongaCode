import { describe, expect, it } from 'vitest';
import type { Sandbox } from '@momonga/sandbox';
import type { SandboxBindings } from '../../src/ports.ts';
import { holdSandbox } from '../../src/worker/held-sandbox.ts';

type LazyShell = { shell: () => Promise<unknown> };

describe('holdSandbox', () => {
  it('(R8) resolves when the binding cannot build its shell, the first shell() rejects with that error, and done() releases the lease exactly once', async () => {
    const failure = new Error('the shell could not be built');
    let released = 0;
    const sandbox: Sandbox = {
      kind: 'seatbelt',
      spawn: () => {
        throw new Error('not spawned');
      },
    };
    const bindings: SandboxBindings = {
      acquire: async () => ({
        value: {
          sandbox,
          ruleEnforcement: 'seatbelt-profile',
          shellOf: async () => {
            throw failure;
          },
        },
        release: () => {
          released += 1;
        },
      }),
    };
    const held = await holdSandbox(bindings, { PATH: '/usr/bin:/bin' }, new AbortController().signal);
    expect(released).toBe(0);
    await expect((held as unknown as LazyShell).shell()).rejects.toBe(failure);
    held.done();
    held.done();
    expect(released).toBe(1);
  });
});
