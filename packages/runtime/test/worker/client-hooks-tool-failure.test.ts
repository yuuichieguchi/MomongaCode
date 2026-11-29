import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';
import { captureStdin, drive, group, hooksOf, startRun, stdinsOf } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const failures = (env: Env) => stdinsOf(env, 'PostToolUseFailure');

const callIdOf = (env: Env, runId: string, name: string): string | undefined => env.ofType(runId, 'tool.call').find((call) => call.name === name)?.callId;

describe('§6.1 PostToolUseFailure after a call that was tried and did not complete', () => {
  it('fires for a failed call with tool_name, tool_input, tool_use_id and error', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.toolbox.hooks['Echo'] = async () => {
      throw new Error('echo broke');
    };
    env.settings.hooksValue = hooksOf({ PostToolUseFailure: [group([{ command: captureStdin(env, 'PostToolUseFailure') }])] });
    env.gateway.script.push(callsStep([{ callId: 'call_e_1', name: 'Echo', args: { value: 'v' } }]), textStep('done'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.ofType(run.id, 'tool.completed')).toMatchObject([{ status: 'failed' }]);
    const [stdin, extra] = failures(env);
    expect(extra).toBeUndefined();
    expect(stdin).toMatchObject({ hook_event_name: 'PostToolUseFailure', tool_name: 'Echo', tool_input: { value: 'v' }, tool_use_id: callIdOf(env, run.id, 'Echo'), session_id: env.session.id, project_dir: env.project, run_id: run.id });
    const [completed] = env.ofType(run.id, 'tool.completed');
    expect(stdin?.['error']).toBe(completed?.output);
  });

  it('fires for an unknown tool', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.hooksValue = hooksOf({ PostToolUseFailure: [group([{ command: captureStdin(env, 'PostToolUseFailure') }])] });
    env.gateway.script.push(callsStep([{ callId: 'call_x_1', name: 'NoSuchTool', args: { a: 1 } }]), textStep('done'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(failures(env)).toMatchObject([{ tool_name: 'NoSuchTool', tool_input: { a: 1 }, tool_use_id: callIdOf(env, run.id, 'NoSuchTool') }]);
    expect(failures(env)[0]?.['error']).toBe(env.ofType(run.id, 'tool.completed')[0]?.output);
  });

  it('is observe only: an exit 2 or a halt of the hook changes nothing of the run', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const halt = JSON.stringify({ continue: false, stopReason: 'no' });
    env.settings.hooksValue = hooksOf({ PostToolUseFailure: [group([{ command: `${captureStdin(env, 'PostToolUseFailure')}; echo '${halt}'` }, { command: 'echo refuse >&2; exit 2' }])] });
    env.gateway.script.push(callsStep([{ callId: 'call_x_1', name: 'NoSuchTool', args: {} }]), textStep('done'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(failures(env)).toHaveLength(1);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.gateway.streams).toHaveLength(2);
  });

  it('fires only for the failed call, not for a call a PreToolUse hook denied', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.hooksValue = hooksOf({
      PreToolUse: [group([{ command: 'echo frozen >&2; exit 2' }], 'Write')],
      PostToolUseFailure: [group([{ command: captureStdin(env, 'PostToolUseFailure') }])],
    });
    env.gateway.script.push(
      callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: path.join(env.project, 'out.txt'), content: 'x' } }]),
      callsStep([{ callId: 'call_x_1', name: 'NoSuchTool', args: {} }]),
      textStep('done'),
    );
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.ofType(run.id, 'tool.completed')).toMatchObject([{ status: 'failed', denial: { source: 'hook' } }, { status: 'failed' }]);
    expect(failures(env).map((stdin) => stdin['tool_name'])).toEqual(['NoSuchTool']);
  });

  it('fires only for the failed call, not for a call rejected by an approval answer, which also fires no PostToolUse', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = hooksOf({ PostToolUseFailure: [group([{ command: captureStdin(env, 'PostToolUseFailure') }])], PostToolUse: [group([{ command: captureStdin(env, 'PostToolUse') }])] });
    env.gateway.script.push(callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: path.join(env.project, 'out.txt'), content: 'x' } }]));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    await env.resolveApproval(run.id, 'reject_once');
    env.gateway.script.push(callsStep([{ callId: 'call_x_1', name: 'NoSuchTool', args: {} }]), textStep('done'));
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(failures(env).map((stdin) => stdin['tool_name'])).toEqual(['NoSuchTool']);
    expect(stdinsOf(env, 'PostToolUse')).toEqual([]);
  });

  it('fires only for the failed call, not for a call a permission rule denied', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const target = path.join(env.project, 'out.txt');
    env.settings.extraRules.push({ effect: 'deny', rule: `Write(/${target})` });
    env.settings.hooksValue = hooksOf({ PostToolUseFailure: [group([{ command: captureStdin(env, 'PostToolUseFailure') }])] });
    env.gateway.script.push(callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: target, content: 'x' } }]), callsStep([{ callId: 'call_x_1', name: 'NoSuchTool', args: {} }]), textStep('done'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.ofType(run.id, 'tool.completed')[0]).toMatchObject({ status: 'failed', denial: { source: 'rule' } });
    expect(failures(env).map((stdin) => stdin['tool_name'])).toEqual(['NoSuchTool']);
  });
});

describe('§9.1 the matcher of PostToolUseFailure, against the tool name', () => {
  it('selects the group whose matcher names the failed tool and leaves the others', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.hooksValue = hooksOf({ PostToolUseFailure: [group([{ command: captureStdin(env, 'matched') }], 'NoSuchTool'), group([{ command: captureStdin(env, 'other') }], 'Echo')] });
    env.gateway.script.push(callsStep([{ callId: 'call_x_1', name: 'NoSuchTool', args: {} }]), textStep('done'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(stdinsOf(env, 'matched')).toHaveLength(1);
    expect(stdinsOf(env, 'other')).toEqual([]);
  });
});
