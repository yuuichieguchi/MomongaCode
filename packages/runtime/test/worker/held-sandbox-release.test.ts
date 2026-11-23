import { describe, expect, it } from 'vitest';
import type { Sandbox } from '@momonga/sandbox';
import type { SandboxBindings } from '../../src/ports.ts';
import { holdSandbox } from '../../src/worker/held-sandbox.ts';

describe('holdSandbox', () => {
  it('releases the lease once and rejects with the same error when the binding cannot build its shell', async () => {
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
    let held: unknown;
    const attempt = holdSandbox(bindings, { PATH: '/usr/bin:/bin' }, new AbortController().signal).then((value) => {
      held = value;
    });
    await expect(attempt).rejects.toBe(failure);
    expect(released).toBe(1);
    expect(held).toBeUndefined();
  });
});
