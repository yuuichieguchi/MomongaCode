import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createUnsandboxed } from '@momonga/sandbox';
import { fixedSandboxBindings } from '@momonga/runtime';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_CHILD_UNPROTECTED } from '@momonga/testkit';
import { DEADLINE_MS, createdRun, makeEnv } from './harness.ts';
import { textStep } from './scripts.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const envLines = (file: string): Record<string, string> =>
  Object.fromEntries(
    fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.indexOf('=') > 0)
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );

describe('a configured verification command of a run is started with the tool environment as it is (design §9.2)', () => {
  it('carries MOMONGACODE=1 and the other names of the tool environment', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const session = env.store.createSession({ cwd: env.project, env: { PATH: '/usr/bin:/bin', LANG: 'C', MOMONGACODE: '1', HOST_SURFACE_ID: 'surface-1' }, permissionMode: 'bypassPermissions', model: env.session.model });
    const captured = path.join(env.project, 'verification.env');
    env.gateway.script.push(textStep('All done.'));
    const run = createdRun(
      await env.store.createRunAndEnqueue(session.id, {
        input: 'check',
        timeoutMs: DEADLINE_MS - env.clock.now(),
        limits: {},
        pins: {},
        mandate: { completion: { conditions: [{ command: `env > '${captured}'` }] } },
      } as never),
    );

    await env.runOnce(env.worker('worker-1', { tools: { sandboxes: fixedSandboxBindings(createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 })) } }));

    expect(env.run(run.id)).toMatchObject({ status: 'COMPLETED' });
    expect(envLines(captured)).toMatchObject({ MOMONGACODE: '1', HOST_SURFACE_ID: 'surface-1', LANG: 'C' });
  });
});
