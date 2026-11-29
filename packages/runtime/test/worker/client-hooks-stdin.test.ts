import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';
import { CLIENT_PID, STARTED_AT, attachClient, captureStdin, drive, group, hooksOf, startRun, stdinsOf } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const EVENTS = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'PostToolUseFailure'] as const;

const everyEventCaptured = (env: Env) =>
  hooksOf(Object.fromEntries(EVENTS.map((event) => [event, [group([{ command: captureStdin(env, event) }])]])));

const scriptEchoAndUnknown = (env: Env): void => {
  env.gateway.script.push(
    callsStep([{ callId: 'call_e_1', name: 'Echo', args: { value: 'v' } }]),
    callsStep([{ callId: 'call_x_1', name: 'NoSuchTool', args: {} }]),
    textStep('done'),
  );
};

const one = (env: Env, event: string): Record<string, unknown> => {
  const [stdin, extra] = stdinsOf(env, event);
  if (stdin === undefined) throw new Error(`no ${event} hook ran`);
  if (extra !== undefined) throw new Error(`the ${event} hook ran more than once`);
  return stdin;
};

describe('§6.5 the stdin of every hook awaited in the claim', () => {
  it.each(EVENTS)('%s carries project_dir beside cwd, and the root run id', async (event) => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.hooksValue = everyEventCaptured(env);
    scriptEchoAndUnknown(env);
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(one(env, event)).toMatchObject({ session_id: env.session.id, cwd: env.project, project_dir: env.project, hook_event_name: event, run_id: run.id });
  });

  it.each(EVENTS)('%s carries no client fields for a run with no client', async (event) => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.hooksValue = everyEventCaptured(env);
    scriptEchoAndUnknown(env);
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    const stdin = one(env, event);
    expect(stdin['project_dir']).toBe(env.project);
    expect(Object.keys(stdin).filter((key) => key.startsWith('client_'))).toEqual([]);
  });

  it.each(EVENTS)('%s carries client_id, client_pid and client_started_at of an open client record', async (event) => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const { record } = attachClient(env, env.session.id, { pid: 777, startedAt: STARTED_AT });
    env.settings.hooksValue = everyEventCaptured(env);
    scriptEchoAndUnknown(env);
    const run = await startRun(env, 'hello', { clientId: record.clientId });
    await drive(env, run.id);
    expect(one(env, event)).toMatchObject({ client_id: record.clientId, client_pid: 777, client_started_at: STARTED_AT, run_id: run.id });
  });

  it('carries the client fields of an awaiting record', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const { record } = attachClient(env, env.session.id);
    env.store.clients.streamEnded(record.clientId, 'holder');
    env.settings.hooksValue = everyEventCaptured(env);
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello', { clientId: record.clientId });
    await drive(env, run.id);
    expect(one(env, 'Stop')).toMatchObject({ client_id: record.clientId, client_pid: CLIENT_PID, client_started_at: STARTED_AT });
  });

  it('gives no client fields to hooks of events after the run client closed (plan C1 D1)', async () => {
    const env = await makeEnv();
    const { record } = attachClient(env, env.session.id);
    env.settings.hooksValue = hooksOf({
      UserPromptSubmit: [group([{ command: captureStdin(env, 'UserPromptSubmit') }])],
      PostToolUse: [group([{ command: captureStdin(env, 'PostToolUse') }])],
      Stop: [group([{ command: captureStdin(env, 'Stop') }])],
    });
    env.gateway.script.push(callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: `${env.project}/out.txt`, content: 'x' } }]));
    const run = await startRun(env, 'write it', { clientId: record.clientId });
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    env.store.clients.detach(record.clientId, 'other');
    await env.resolveApproval(run.id, 'allow_once');
    env.gateway.script.push(textStep('written'));
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(one(env, 'UserPromptSubmit')).toMatchObject({ client_id: record.clientId, client_pid: CLIENT_PID, run_id: run.id });
    for (const event of ['PostToolUse', 'Stop']) {
      const stdin = one(env, event);
      expect(stdin['run_id']).toBe(run.id);
      expect(Object.keys(stdin).filter((key) => key.startsWith('client_'))).toEqual([]);
    }
  });
});

describe('§6.5 the stdin of a hook inside a child run (K5e)', () => {
  const AGENT = { name: 'reviewer', description: 'Reviews', prompt: 'Review the change.' };

  it('carries the root session id, agent_id, agent_type, and the root run id and client fields', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const { record } = attachClient(env, env.session.id, { pid: 999 });
    const root = await startRun(env, 'delegate', { clientId: record.clientId });
    await env.seed(root.id, [{ type: 'run.started', attempt: 1, now: env.clock.now(), pins: { model: env.session.model, roles: {} }, mode: 'bypassPermissions' }], 'hold');
    const created = await env.store.createChildRun({ parentRunId: root.id, parentCallId: 'call_child', input: 'Review', pins: { agent: AGENT }, model: env.session.model });
    if (created.kind !== 'created') throw new Error(`the child run was not created: ${created.kind}`);
    const child = created.run;
    env.settings.hooksValue = hooksOf({ PreToolUse: [group([{ command: captureStdin(env, 'PreToolUse') }])] });
    env.gateway.script.push(callsStep([{ callId: 'call_e_1', name: 'Echo', args: { value: 'v' } }]), textStep('reviewed'));
    await drive(env, child.id);
    expect(env.run(child.id).status).toBe('COMPLETED');
    expect(one(env, 'PreToolUse')).toMatchObject({
      session_id: env.session.id,
      agent_id: child.sessionId,
      agent_type: 'reviewer',
      run_id: root.id,
      client_id: record.clientId,
      client_pid: 999,
      client_started_at: STARTED_AT,
      project_dir: env.project,
    });
  });
});
