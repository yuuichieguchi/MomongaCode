import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { closeMarkerDescriptor, ensureMomongaDirs, momongaPaths } from '@momonga/foundation';
import type { Sandbox, SandboxCommand } from '@momonga/sandbox';
import { REAL_PROCESS_TEST_TIMEOUT_MS, fakePolicyFilesystem, withTempDir, testProcessInspector } from '@momonga/testkit';
import { readOnlyEnvironment } from '@momonga/tools';
import { createEvidenceRunner } from '../../src/process/evidence-run.ts';
import { fixedSandboxBindings } from '@momonga/runtime';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const bytes = async function* (text: string): AsyncGenerator<Uint8Array> {
  yield new TextEncoder().encode(text);
};

const recordingSandbox = () => {
  const spawned: SandboxCommand[] = [];
  const sandbox: Sandbox = {
    kind: 'none',
    spawn: (command, _policy, _signal, descriptors) => {
      spawned.push(command);
      if (descriptors?.markerFd !== undefined) closeMarkerDescriptor(descriptors.markerFd);
      return { pid: 999_989, pgid: 999_989, rebind: () => undefined, stdout: bytes(''), stderr: bytes(''), exited: Promise.resolve({ code: 0, signal: null, stop: 'confirmed' }) };
    },
  };
  return { sandbox, spawned };
};

describe('the environment of the evidence runner is main and carries no marker (design §9.2 out of scope)', () => {
  it('is exactly readOnlyEnvironment of the runner PATH and the command own env', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, process.env);
    await ensureMomongaDirs(paths);
    const project = fs.realpathSync(withTempDir(context));
    const { sandbox, spawned } = recordingSandbox();
    const run = createEvidenceRunner({ reap: { inspector: testProcessInspector() }, paths, home, fs: fakePolicyFilesystem(), sandboxes: fixedSandboxBindings(sandbox), env: { PATH: '/usr/bin' } })(project);
    await run({ argv: ['git', 'status'], cwd: project, env: { GIT_TERMINAL_PROMPT: '0' }, network: 'deny' }, new AbortController().signal);
    const seen = spawned[0]?.env ?? {};
    expect(seen).toEqual(readOnlyEnvironment({ PATH: '/usr/bin', GIT_TERMINAL_PROMPT: '0' }));
    expect(seen).toMatchObject({ PATH: '/usr/bin', GIT_TERMINAL_PROMPT: '0' });
    expect('MOMONGACODE' in seen).toBe(false);
  });
});
