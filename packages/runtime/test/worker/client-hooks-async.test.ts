import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';
import { attachClient, captureStdin, drive, group, hooksOf, hostRowsOf, ran, startRun, stdinsOf, touch } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const writeCall = (env: Env) => {
  const target = path.join(env.project, 'out.txt');
  env.gateway.script.push(callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: target, content: 'x' } }]), textStep('done'));
  return target;
};

const halt = JSON.stringify({ continue: false, stopReason: 'no' });
const deny = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no' } });

const kindsAndCommands = (rows: readonly { kind: string; command: string }[]) => rows.map((row) => [row.kind, row.command]).sort();

describe('§7 an async item on an event fired in the claim', () => {
  it('writes a queue row and the tool runs at once, whatever the item would decide', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const asyncItems = [
      { command: `${touch(env, 'deny')}; echo '${deny}'`, async: true as const },
      { command: `${touch(env, 'halt')}; echo '${halt}'`, async: true as const },
      { command: `${touch(env, 'exit2')}; exit 2`, async: true as const },
    ];
    env.settings.hooksValue = hooksOf({ PreToolUse: [group(asyncItems, 'Write')] });
    const target = writeCall(env);
    const run = await startRun(env, 'write it');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(fs.readFileSync(target, 'utf8')).toBe('x');
    expect(['deny', 'halt', 'exit2'].map((name) => ran(env, name))).toEqual([false, false, false]);
    const rows = hostRowsOf(env, env.session.id, 'PreToolUse');
    expect(kindsAndCommands(rows)).toEqual(asyncItems.map((item) => ['queue', item.command]).sort());
    expect(rows.every((row: { runId: string | null }) => row.runId === run.id)).toBe(true);
    expect(env.ofType(run.id, 'hook.completed')).toEqual([]);
  });

  it('writes queue rows for Stop and UserPromptSubmit and the run completes at once', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = hooksOf({
      UserPromptSubmit: [group([{ command: 'echo blocked >&2; exit 2', async: true }])],
      Stop: [group([{ command: 'echo again >&2; exit 2', async: true }])],
    });
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.gateway.streams).toHaveLength(1);
    expect(kindsAndCommands([...hostRowsOf(env, env.session.id, 'UserPromptSubmit'), ...hostRowsOf(env, env.session.id, 'Stop')])).toEqual([
      ['queue', 'echo again >&2; exit 2'],
      ['queue', 'echo blocked >&2; exit 2'],
    ]);
  });

  it('still runs the awaited items of the same event in the claim', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.hooksValue = hooksOf({ PreToolUse: [group([{ command: captureStdin(env, 'awaited') }, { command: touch(env, 'queued'), async: true }], 'Write')] });
    writeCall(env);
    const run = await startRun(env, 'write it');
    await drive(env, run.id);
    expect(stdinsOf(env, 'awaited')).toMatchObject([{ tool_name: 'Write' }]);
    expect(ran(env, 'queued')).toBe(false);
    expect(env.ofType(run.id, 'hook.completed')).toMatchObject([{ hookEvent: 'PreToolUse', command: captureStdin(env, 'awaited') }]);
    expect(kindsAndCommands(hostRowsOf(env, env.session.id, 'PreToolUse'))).toEqual([['queue', touch(env, 'queued')]]);
  });
});

describe('§8 an asyncRewake item on an event fired in the claim', () => {
  it('writes a wake row when the run client follows and is not closed', async () => {
    const env = await makeEnv();
    const { record } = attachClient(env, env.session.id, { follows: true });
    env.settings.hooksValue = hooksOf({ Stop: [group([{ command: touch(env, 'woken'), asyncRewake: true }, { command: touch(env, 'queued'), async: true }])] });
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello', { clientId: record.clientId });
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(ran(env, 'woken')).toBe(false);
    const rows = hostRowsOf(env, env.session.id, 'Stop');
    expect(kindsAndCommands(rows)).toEqual([['queue', touch(env, 'queued')], ['wake', touch(env, 'woken')]]);
    expect(rows.find((row: { kind: string }) => row.kind === 'wake')).toMatchObject({ clientId: record.clientId, runId: run.id });
  });

  it('writes no wake row for a run client that does not follow, while the queue row is written', async () => {
    const env = await makeEnv();
    const { record } = attachClient(env, env.session.id, { kind: 'print', follows: false });
    env.settings.hooksValue = hooksOf({ Stop: [group([{ command: touch(env, 'woken'), asyncRewake: true }, { command: touch(env, 'queued'), async: true }])] });
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello', { clientId: record.clientId });
    await drive(env, run.id);
    expect(kindsAndCommands(hostRowsOf(env, env.session.id, 'Stop'))).toEqual([['queue', touch(env, 'queued')]]);
    expect(ran(env, 'woken')).toBe(false);
  });

  it('writes no wake row for a run whose client closed, nor for a run with no client', async () => {
    const env = await makeEnv();
    const { record } = attachClient(env, env.session.id);
    env.settings.hooksValue = hooksOf({ Stop: [group([{ command: touch(env, 'woken'), asyncRewake: true }, { command: touch(env, 'queued'), async: true }])] });
    env.gateway.script.push(textStep('first'), textStep('second'));
    const closed = await startRun(env, 'one', { clientId: record.clientId });
    env.store.clients.detach(record.clientId, 'other');
    await drive(env, closed.id);
    const none = await startRun(env, 'two');
    await drive(env, none.id);
    const rows = hostRowsOf(env, env.session.id, 'Stop');
    expect(rows.map((row: { kind: string; runId: string | null }) => [row.kind, row.runId])).toEqual([
      ['queue', closed.id],
      ['queue', none.id],
    ]);
    expect(ran(env, 'woken')).toBe(false);
  });
});
