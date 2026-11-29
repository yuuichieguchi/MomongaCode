import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { makeEnv } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';
import { captureStdin, drive, group, hooksOf, startRun, stdinsOf } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

describe('§6.1 a failed call with no new event, as main', () => {
  it('runs the PreToolUse hook of a failed call and no PostToolUse hook, and the run goes on', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.toolbox.hooks['Echo'] = async () => {
      throw new Error('echo broke');
    };
    env.settings.hooksValue = hooksOf({ PreToolUse: [group([{ command: captureStdin(env, 'pre') }])], PostToolUse: [group([{ command: captureStdin(env, 'post') }])] });
    env.gateway.script.push(callsStep([{ callId: 'call_e_1', name: 'Echo', args: { value: 'v' } }]), textStep('done'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.ofType(run.id, 'tool.completed')).toMatchObject([{ status: 'failed' }]);
    expect(stdinsOf(env, 'pre')).toMatchObject([{ tool_name: 'Echo' }]);
    expect(stdinsOf(env, 'post')).toEqual([]);
    expect(env.ofType(run.id, 'hook.completed').map((record) => record.hookEvent)).toEqual(['PreToolUse']);
  });
});
