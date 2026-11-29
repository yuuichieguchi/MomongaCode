import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { makeEnv } from './harness.ts';
import { textStep } from './scripts.ts';
import { captureEnv, drive, envOf, group, hooksOf, sessionWithEnv, startRun } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

describe('§3.2 §13 the environment main gives a hook with no new key', () => {
  it('gives UserPromptSubmit and Stop items the stored session env with the session folder', async () => {
    const env = await makeEnv();
    const session = sessionWithEnv(env, { SURFACE_ID: 'from-session', OTHER: 'kept' });
    env.settings.hooksValue = hooksOf({ UserPromptSubmit: [group([{ command: captureEnv(env, 'prompt') }])], Stop: [group([{ command: captureEnv(env, 'stop') }])] });
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello', { sessionId: session.id });
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    for (const name of ['prompt', 'stop']) {
      expect(envOf(env, name)).toMatchObject({ SURFACE_ID: 'from-session', OTHER: 'kept', LANG: 'C', MOMONGA_PROJECT_DIR: env.project });
    }
  });
});
