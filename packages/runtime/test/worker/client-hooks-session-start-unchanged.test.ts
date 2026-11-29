import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { makeEnv } from './harness.ts';
import { textStep } from './scripts.ts';
import { captureStdin, drive, group, hooksOf, modelInputText, startRun, stdinsOf } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

describe('§4 the SessionStart of a run that never attached, as main', () => {
  it('fires SessionStart startup once at the root run of ordinal 1 and never at a later run', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = hooksOf({ SessionStart: [group([{ command: `${captureStdin(env, 'SessionStart')}; echo start-context` }])] });
    env.gateway.script.push(textStep('first'), textStep('second'));
    const first = await startRun(env, 'one');
    await drive(env, first.id);
    const second = await startRun(env, 'two');
    await drive(env, second.id);
    expect(env.run(second.id).status).toBe('COMPLETED');
    expect(stdinsOf(env, 'SessionStart')).toMatchObject([{ hook_event_name: 'SessionStart', source: 'startup', session_id: env.session.id }]);
    expect(env.ofType(first.id, 'user.message').map((message) => message.text)).toContain('[SessionStart hook context]\nstart-context');
    expect(modelInputText(env, 0)).toContain('start-context');
    expect(env.ofType(second.id, 'hook.completed')).toEqual([]);
  });

  it('fires nothing and writes nothing at the root run of ordinal 1 with no SessionStart item, and leaves the session not announced', async () => {
    const env = await makeEnv();
    env.gateway.script.push(textStep('Hi.'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.ofType(run.id, 'hook.completed')).toEqual([]);
    expect(env.ofType(run.id, 'user.message').map((message) => message.text)).toEqual(['hello']);
    expect(env.store.getSession(env.session.id)?.startAnnounced === true).toBe(false);
  });

  it('fires SessionStart again at the next claim when the first claim was lost before its hook records were written', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = hooksOf({ SessionStart: [group([{ command: captureStdin(env, 'SessionStart') }])] });
    env.gateway.script.push(textStep('Hi.'));
    const run = await startRun(env, 'hello');
    await env.seed(run.id, [], 'crash');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(stdinsOf(env, 'SessionStart')).toMatchObject([{ hook_event_name: 'SessionStart', source: 'startup' }]);
    expect(env.ofType(run.id, 'hook.completed').map((record) => record.hookEvent)).toEqual(['SessionStart']);
  });
});
