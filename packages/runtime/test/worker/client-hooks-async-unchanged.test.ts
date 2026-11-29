import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { makeEnv } from './harness.ts';
import { textStep } from './scripts.ts';
import { drive, group, hooksOf, startRun } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

describe('§7 an item with neither async key on an event fired in the claim, as main', () => {
  it('holds the event: an awaited UserPromptSubmit exit 2 blocks the prompt before any model call', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = hooksOf({ UserPromptSubmit: [group([{ command: 'echo blocked >&2; exit 2' }])] });
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.run(run.id)).toMatchObject({ status: 'FAILED', error: { code: 'user_prompt_blocked', message: 'blocked' } });
    expect(env.gateway.streams).toHaveLength(0);
  });
});
