import { describe, expect, it, vi } from 'vitest';
import type { Sandbox } from '@momonga/sandbox';
import { hostBashShell, nodeShellHost } from '@momonga/tools';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import type { SandboxBindings } from '../../src/ports.ts';
import { createRun, createSession, errnoError, inertSandbox, makeRuntimeFixture, signalNever } from './helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

describe('(R8) the Bash tool offer resolves the bound shell at offer time', () => {
  it('(R8) an error from the binding\'s shell itself (EIO) fails the tool set with that same error', async () => {
    const failure = errnoError('EIO', 'EIO: i/o error, read');
    let released = 0;
    const sandboxes: SandboxBindings = {
      acquire: async () => ({
        value: {
          sandbox: inertSandbox as Sandbox,
          ruleEnforcement: 'seatbelt-profile',
          shellOf: () => {
            throw failure;
          },
        },
        release: () => {
          released += 1;
        },
      }),
    };
    const f = await makeRuntimeFixture({ sandboxes });
    const session = createSession(f.store, f.temp.home);
    const runId = await createRun(f.store, session.id);
    await expect(f.toolRuntime.port.toolSet(runId, { signal: signalNever(), env: { PATH: '/usr/bin' } })).rejects.toBe(failure);
    expect(released).toBe(1);
  });

  const GIT_FILES = ['C:\\Git\\cmd\\git.exe', 'C:\\Git\\bin\\bash.exe'];

  const bashDescriptionWith = async (isExecutable: (file: string) => boolean): Promise<string | undefined> => {
    const sandboxes: SandboxBindings = {
      acquire: async () => ({
        value: {
          sandbox: inertSandbox as Sandbox,
          ruleEnforcement: 'seatbelt-profile',
          shellOf: (env) => hostBashShell({ ...nodeShellHost(), platform: 'win32', isExecutable }, env),
        },
        release: () => undefined,
      }),
    };
    const f = await makeRuntimeFixture({ sandboxes });
    const session = createSession(f.store, f.temp.home);
    const runId = await createRun(f.store, session.id);
    const toolSet = await f.toolRuntime.port.toolSet(runId, { signal: signalNever(), env: { Path: 'C:\\locked;C:\\Git\\cmd' } });
    return toolSet.get('Bash')?.description;
  };

  it('(R8) a Windows PATH entry whose check throws EACCES before the Git directory still gives the tool set, with the ordinary Bash description', async () => {
    const ordinary = await bashDescriptionWith((file) => GIT_FILES.includes(file));
    const locked = await bashDescriptionWith((file) => {
      if (file === 'C:\\locked\\git.exe') throw errnoError('EACCES', `EACCES: permission denied, access '${file}'`);
      return GIT_FILES.includes(file);
    });
    expect(ordinary).toContain('C:\\Git\\bin\\bash.exe');
    expect(locked).toBe(ordinary);
  });
});
