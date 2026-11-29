import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';
import { captureStdin, drive, group, hooksOf, startRun, stdinsOf } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const one = (env: Env, event: string): Record<string, unknown> => {
  const all = stdinsOf(env, event);
  expect(all).toHaveLength(1);
  return all[0] ?? {};
};

describe('§13 the stdin main gives, with no hooks file, no new key and no new event', () => {
  it('keeps every field main sends to UserPromptSubmit, PreToolUse, PostToolUse and Stop', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.hooksValue = hooksOf({
      UserPromptSubmit: [group([{ command: captureStdin(env, 'UserPromptSubmit') }])],
      PreToolUse: [group([{ command: captureStdin(env, 'PreToolUse') }])],
      PostToolUse: [group([{ command: captureStdin(env, 'PostToolUse') }])],
      Stop: [group([{ command: captureStdin(env, 'Stop') }])],
    });
    env.gateway.script.push(callsStep([{ callId: 'call_e_1', name: 'Echo', args: { value: 'v' } }]), textStep('done'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    const [call] = env.ofType(run.id, 'tool.call');
    const common = { session_id: env.session.id, cwd: env.project, permission_mode: 'bypassPermissions' };
    expect(one(env, 'UserPromptSubmit')).toMatchObject({ ...common, hook_event_name: 'UserPromptSubmit', prompt: 'hello' });
    expect(one(env, 'PreToolUse')).toMatchObject({ ...common, hook_event_name: 'PreToolUse', tool_name: 'Echo', tool_input: { value: 'v' }, tool_use_id: call?.callId });
    expect(one(env, 'PostToolUse')).toMatchObject({ ...common, hook_event_name: 'PostToolUse', tool_name: 'Echo', tool_input: { value: 'v' }, tool_response: 'echo:v', tool_use_id: call?.callId });
    expect(one(env, 'Stop')).toMatchObject({ ...common, hook_event_name: 'Stop', stop_hook_active: false });
  });

  it('runs no PostToolUse hook for a call that did not complete', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.hooksValue = hooksOf({ PostToolUse: [group([{ command: captureStdin(env, 'PostToolUse') }])] });
    env.gateway.script.push(callsStep([{ callId: 'call_x_1', name: 'NoSuchTool', args: {} }]), callsStep([{ callId: 'call_e_1', name: 'Echo', args: { value: 'v' } }]), textStep('done'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(stdinsOf(env, 'PostToolUse').map((stdin) => stdin['tool_name'])).toEqual(['Echo']);
  });

  it('still runs the awaited items of an event in the claim', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.hooksValue = hooksOf({ Stop: [group([{ command: captureStdin(env, 'StopA') }, { command: captureStdin(env, 'StopB') }])] });
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(stdinsOf(env, 'StopA')).toHaveLength(1);
    expect(stdinsOf(env, 'StopB')).toHaveLength(1);
    expect(env.ofType(run.id, 'hook.completed').map((record) => record.hookEvent)).toEqual(['Stop', 'Stop']);
  });
});
