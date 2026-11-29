import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import type { RunEventPayload } from '@momonga/protocol';
import { ToolInputRequired, defineTool } from '@momonga/tools';
import type { AnyTool } from '@momonga/tools';
import { START_MS, makeEnv, toolKey } from './harness.ts';
import type { Env } from './harness.ts';
import { callsStep, functionCallItem, requestedOffering, textStep } from './scripts.ts';
import { attachClient, drive, group, hooksOf, hostRowsOf, startRun, touch, ran } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const ELICITING_SERVER = 'remote';

const askTool = (): AnyTool =>
  defineTool<Record<string, unknown>>({
    name: 'Ask',
    description: 'Asks the user for a name before answering',
    kind: 'other',
    sideEffect: 'read_only',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    timeoutMs: 60_000,
    title: () => 'Ask',
    subject: () => ({ kind: 'none', tool: 'Ask' }),
    execute: async () => {
      throw new ToolInputRequired({ server: ELICITING_SERVER, requests: [{ key: 'who', mode: 'form', message: 'Who are you?', requestedSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } }], checkpoint: { kind: 'mrtr', rounds: 1, requestState: 'ask' } });
    },
  });

const interruptedWrite = async (env: Env): Promise<string> => {
  const run = await env.enqueue('Write the file');
  const target = path.join(env.project, 'unknown.txt');
  const callId = 'call_u_1';
  const payloads: RunEventPayload[] = [
    requestedOffering(1, ['Write']),
    { type: 'model.responded', step: 1, attempt: 1, response: { status: 'completed', output: [functionCallItem({ callId, name: 'Write', args: { file_path: target, content: 'x' } })], usage: { input_tokens: 50, output_tokens: 5, total_tokens: 55 } } },
    { type: 'tool.call', callId, providerCallId: callId, name: 'Write', kind: 'edit', title: `Write ${target}`, rawInput: { file_path: target, content: 'x' } },
    { type: 'tool.started', callId, idemKey: toolKey(run.id, 1, callId) },
  ];
  await env.seed(run.id, payloads, 'crash');
  env.store.idempotency.begin(toolKey(run.id, 1, callId), { expiresAt: START_MS + 86_400_000, meta: { tool: 'Write' } });
  return run.id;
};

const HOOK_REJECTED = 'A PermissionRequest hook rejected this call, so it was not run.';

const askToWrite = async (env: Env, clientId?: string) => {
  const target = path.join(env.project, 'out.txt');
  env.gateway.script.push(callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: target, content: 'x' } }]));
  const run = await startRun(env, 'write it', clientId === undefined ? {} : { clientId });
  await drive(env, run.id);
  expect(env.run(run.id).status).toBe('WAITING_HUMAN');
  const [requested] = env.ofType(run.id, 'tool.permission.requested');
  if (requested === undefined) throw new Error('expected a permission request');
  return { run, target, requested };
};

const askToRunBash = async (env: Env, clientId?: string) => {
  env.gateway.script.push(callsStep([{ callId: 'call_b_1', name: 'Bash', args: { command: 'ls' } }]));
  const run = await startRun(env, 'list', clientId === undefined ? {} : { clientId });
  await drive(env, run.id);
  expect(env.run(run.id).status).toBe('WAITING_HUMAN');
  const [requested] = env.ofType(run.id, 'tool.permission.requested');
  if (requested === undefined) throw new Error('expected a permission request');
  return { run, requested };
};

const announcementSpies = (env: Env) => ({ requested: vi.spyOn(env.store, 'requestApproval'), written: vi.spyOn(env.store.hookHost, 'write') });

const rowsPassed = (spy: ReturnType<typeof announcementSpies>['requested']) => spy.mock.calls.map((call) => (call[2] ?? []) as ReadonlyArray<Record<string, unknown>>);

const permissionRowsWritten = (spy: ReturnType<typeof announcementSpies>['written']) => spy.mock.calls.flatMap((call) => call[1] as ReadonlyArray<{ event: string }>).filter((row) => row.event === 'PermissionRequest');

const notificationRowsWritten = (spy: ReturnType<typeof announcementSpies>['written']) => spy.mock.calls.flatMap((call) => call[1] as ReadonlyArray<{ event: string }>).filter((row) => row.event === 'Notification');

const kindsAndCommands = (rows: readonly { kind: string; command: string }[]) => rows.map((row) => [row.kind, row.command]).sort();

describe('§6.3 the PermissionRequest rows a claim holder writes when it announces an approval', () => {
  it('writes a permission row for an awaited item, a queue row for async and a wake row for asyncRewake, and says hooks may answer', async () => {
    const env = await makeEnv();
    const { record } = attachClient(env, env.session.id);
    env.settings.hooksValue = hooksOf({ PermissionRequest: [group([{ command: touch(env, 'awaited') }, { command: touch(env, 'queued'), async: true }, { command: touch(env, 'woken'), asyncRewake: true }])] });
    const spies = announcementSpies(env);
    const { run, target, requested } = await askToWrite(env, record.clientId);
    const passed = rowsPassed(spies.requested);
    expect(passed.map((rows) => kindsAndCommands(rows as never))).toEqual([[['permission', touch(env, 'awaited')], ['queue', touch(env, 'queued')], ['wake', touch(env, 'woken')]]]);
    expect(passed[0]?.every((row) => !('runId' in row) && !('approvalId' in row) && row['event'] === 'PermissionRequest')).toBe(true);
    expect(permissionRowsWritten(spies.written)).toEqual([]);
    expect(typeof requested.hooksMayAnswer).toBe('boolean');
    const rows = hostRowsOf(env, env.session.id, 'PermissionRequest');
    expect(kindsAndCommands(rows)).toEqual([['permission', touch(env, 'awaited')], ['queue', touch(env, 'queued')], ['wake', touch(env, 'woken')]]);
    const permission = rows.find((row: { kind: string }) => row.kind === 'permission');
    expect(permission).toMatchObject({ runId: run.id, clientId: record.clientId, approvalId: requested.approvalId, payload: { tool_name: 'Write', tool_input: { file_path: target, content: 'x' }, permission_mode: 'manual' } });
    expect(requested).toMatchObject({ hooksMayAnswer: true });
    expect(ran(env, 'awaited')).toBe(false);
    expect(env.store.approvals.get(requested.approvalId)?.humanOnly).toBe(false);
  });

  it('says hooks may not answer when only async and asyncRewake items were written, and fires no Notification', async () => {
    const env = await makeEnv();
    const { record } = attachClient(env, env.session.id);
    env.settings.hooksValue = hooksOf({ PermissionRequest: [group([{ command: touch(env, 'queued'), async: true }])], Notification: [group([{ command: touch(env, 'notified') }])] });
    const spies = announcementSpies(env);
    const { requested } = await askToWrite(env, record.clientId);
    expect(kindsAndCommands(hostRowsOf(env, env.session.id, 'PermissionRequest'))).toEqual([['queue', touch(env, 'queued')]]);
    expect(requested.hooksMayAnswer).toBe(false);
    expect(rowsPassed(spies.requested).map((rows) => kindsAndCommands(rows as never))).toEqual([[['queue', touch(env, 'queued')]]]);
    expect(hostRowsOf(env, env.session.id, 'Notification')).toEqual([]);
  });

  it('selects by the tool name: a group whose matcher leaves the tool out writes no row', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = hooksOf({ PermissionRequest: [group([{ command: touch(env, 'for-write') }], 'Write'), group([{ command: touch(env, 'for-bash') }], 'Bash')] });
    const { requested } = await askToWrite(env);
    expect(kindsAndCommands(hostRowsOf(env, env.session.id, 'PermissionRequest'))).toEqual([['permission', touch(env, 'for-write')]]);
    expect(requested).toMatchObject({ hooksMayAnswer: true });
  });

  it('says hooks may not answer when a matcher leaves the tool out', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = hooksOf({ PermissionRequest: [group([{ command: touch(env, 'for-bash') }], 'Bash')] });
    const { requested } = await askToWrite(env);
    expect(requested.hooksMayAnswer).toBe(false);
    expect(hostRowsOf(env, env.session.id, 'PermissionRequest')).toEqual([]);
  });

  it('writes no wake row when the run has no client, while the other rows are written', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = hooksOf({ PermissionRequest: [group([{ command: touch(env, 'awaited') }, { command: touch(env, 'woken'), asyncRewake: true }])] });
    await askToWrite(env);
    expect(kindsAndCommands(hostRowsOf(env, env.session.id, 'PermissionRequest'))).toEqual([['permission', touch(env, 'awaited')]]);
  });

  it('writes no PermissionRequest row for a humanOnly approval and fires Notification permission_prompt instead', async () => {
    const env = await makeEnv();
    const { record } = attachClient(env, env.session.id);
    env.settings.hooksValue = hooksOf({ PermissionRequest: [group([{ command: touch(env, 'awaited') }])], Notification: [group([{ command: touch(env, 'notified') }])] });
    const spies = announcementSpies(env);
    const { run, requested } = await askToRunBash(env, record.clientId);
    expect(env.store.approvals.get(requested.approvalId)?.humanOnly).toBe(true);
    expect(spies.requested.mock.calls.map((call) => (call[1] as { humanOnly?: boolean }).humanOnly)).toEqual([true]);
    expect(rowsPassed(spies.requested)).toEqual([[expect.objectContaining({ kind: 'event', event: 'Notification', command: touch(env, 'notified'), payload: expect.objectContaining({ notification_type: 'permission_prompt', message: 'MomongaCode needs your permission to use Bash' }) })]]);
    expect(rowsPassed(spies.requested)[0]?.some((row) => row['kind'] === 'permission')).toBe(false);
    expect(permissionRowsWritten(spies.written)).toEqual([]);
    expect(notificationRowsWritten(spies.written)).toEqual([]);
    expect(hostRowsOf(env, env.session.id, 'PermissionRequest')).toEqual([]);
    expect(requested).toMatchObject({ hooksMayAnswer: false });
    expect(hostRowsOf(env, env.session.id, 'Notification')).toMatchObject([
      { kind: 'event', command: touch(env, 'notified'), runId: run.id, clientId: record.clientId, payload: { notification_type: 'permission_prompt', message: 'MomongaCode needs your permission to use Bash' } },
    ]);
    expect(ran(env, 'notified')).toBe(false);
  });

  it('gives the model the PermissionRequest rejection text when a hook answers reject_once', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = hooksOf({ PermissionRequest: [group([{ command: touch(env, 'awaited') }])] });
    const { run, requested, target } = await askToWrite(env);
    const reject = requested.options.find((option) => option.kind === 'reject_once');
    if (reject === undefined) throw new Error('expected a reject option');
    expect((await env.store.resolveApproval(requested.approvalId, reject.optionId, 'hook')).kind).toBe('ok');
    env.gateway.script.push(textStep('Understood.'));
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.ofType(run.id, 'tool.completed')).toMatchObject([{ status: 'failed', output: HOOK_REJECTED }]);
    expect(fs.existsSync(target)).toBe(false);
  });
});

describe('§6.3 the message of a PermissionRequest hook deny', () => {
  it('gives the model the rejection text, a new line and the hook message', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = hooksOf({ PermissionRequest: [group([{ command: touch(env, 'awaited') }])] });
    const { run, requested } = await askToWrite(env);
    const reject = requested.options.find((option) => option.kind === 'reject_once');
    if (reject === undefined) throw new Error('expected a reject option');
    expect((await env.store.resolveApproval(requested.approvalId, reject.optionId, 'hook', { message: 'not on main' })).kind).toBe('ok');
    expect(env.store.approvals.get(requested.approvalId)).toMatchObject({ resolvedBy: 'hook' });
    env.gateway.script.push(textStep('Understood.'));
    await drive(env, run.id);
    expect(env.ofType(run.id, 'tool.completed')).toMatchObject([{ status: 'failed', output: `${HOOK_REJECTED}\nnot on main` }]);
    const input = env.gateway.streams[1]?.body.input;
    expect(Array.isArray(input) && input.some((item) => item.type === 'function_call_output' && item.output === `${HOOK_REJECTED}\nnot on main`)).toBe(true);
  });
});

describe('§6.4 §9.1 the Notification rows, with notification_type as the matcher target', () => {
  it('selects the group whose matcher names permission_prompt and leaves elicitation_dialog out', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = hooksOf({
      Notification: [group([{ command: touch(env, 'prompt') }], 'permission_prompt'), group([{ command: touch(env, 'elicitation') }], 'elicitation_dialog'), group([{ command: touch(env, 'queued'), async: true }])],
    });
    await askToRunBash(env);
    expect(kindsAndCommands(hostRowsOf(env, env.session.id, 'Notification'))).toEqual([['event', touch(env, 'prompt')], ['queue', touch(env, 'queued')]]);
  });

  it('writes no Notification row for an approval that gets PermissionRequest rows', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = hooksOf({ PermissionRequest: [group([{ command: touch(env, 'awaited') }])], Notification: [group([{ command: touch(env, 'notified') }])] });
    await askToWrite(env);
    expect(hostRowsOf(env, env.session.id, 'PermissionRequest')).toHaveLength(1);
    expect(hostRowsOf(env, env.session.id, 'Notification')).toEqual([]);
  });
});

describe('§6.4 the Notification rows go with the announcement of the wait', () => {
  it('passes queue and wake rows of a humanOnly approval as rows of requestApproval, never a permission row', async () => {
    const env = await makeEnv();
    const { record } = attachClient(env, env.session.id);
    env.settings.hooksValue = hooksOf({ Notification: [group([{ command: touch(env, 'queued'), async: true }, { command: touch(env, 'woken'), asyncRewake: true }])] });
    const spies = announcementSpies(env);
    await askToRunBash(env, record.clientId);
    expect(rowsPassed(spies.requested).map((rows) => kindsAndCommands(rows as never))).toEqual([[['queue', touch(env, 'queued')], ['wake', touch(env, 'woken')]]]);
    expect(notificationRowsWritten(spies.written)).toEqual([]);
  });

  it('passes no wake row of a humanOnly approval when the run has no client', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = hooksOf({ Notification: [group([{ command: touch(env, 'notified') }, { command: touch(env, 'woken'), asyncRewake: true }])] });
    const spies = announcementSpies(env);
    await askToRunBash(env);
    expect(rowsPassed(spies.requested).map((rows) => kindsAndCommands(rows as never))).toEqual([[['event', touch(env, 'notified')]]]);
  });

  it('passes no rows when no Notification item is set, as main', async () => {
    const env = await makeEnv();
    const spies = announcementSpies(env);
    await askToRunBash(env);
    expect(rowsPassed(spies.requested)).toEqual([[]]);
    expect(env.store.hookHost.rowsOf(env.session.id)).toEqual([]);
  });

  it('passes the Notification rows of an unknown_effect wait to requestUnknownAck', async () => {
    const env = await makeEnv({ mode: 'acceptEdits' });
    env.settings.hooksValue = hooksOf({ Notification: [group([{ command: touch(env, 'notified') }])] });
    const acked = vi.spyOn(env.store, 'requestUnknownAck');
    const written = vi.spyOn(env.store.hookHost, 'write');
    const runId = await interruptedWrite(env);
    await env.runOnce(env.worker());
    expect(env.run(runId).status).toBe('WAITING_HUMAN');
    expect(acked.mock.calls.map((call) => call[2])).toEqual([[expect.objectContaining({ kind: 'event', event: 'Notification', command: touch(env, 'notified'), payload: expect.objectContaining({ notification_type: 'permission_prompt', message: 'MomongaCode needs your permission to continue Write' }) })]]);
    expect(written.mock.calls.flatMap((call) => call[1] as ReadonlyArray<{ event: string }>).filter((row) => row.event === 'Notification')).toEqual([]);
    expect(hostRowsOf(env, env.session.id, 'Notification')).toMatchObject([{ kind: 'event', runId, payload: { notification_type: 'permission_prompt', message: 'MomongaCode needs your permission to continue Write' } }]);
  });

  it('passes no rows to requestUnknownAck when no Notification item is set', async () => {
    const env = await makeEnv({ mode: 'acceptEdits' });
    const acked = vi.spyOn(env.store, 'requestUnknownAck');
    await interruptedWrite(env).then(() => env.runOnce(env.worker()));
    expect(acked.mock.calls.map((call) => call[2] ?? [])).toEqual([[]]);
  });

  it('passes the Notification rows of a form elicitation to requestElicitation', async () => {
    const env = await makeEnv();
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    env.settings.hooksValue = hooksOf({ Notification: [group([{ command: touch(env, 'notified') }])] });
    const elicited = vi.spyOn(env.store, 'requestElicitation');
    const written = vi.spyOn(env.store.hookHost, 'write');
    env.gateway.script.push(callsStep([{ callId: 'call_ask', name: 'Ask', args: {} }]));
    const run = await env.enqueue('Ask the user');
    await env.runOnce(env.worker('worker-1', { toolList: () => [askTool()] }));
    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    expect(elicited.mock.calls.map((call) => call[2])).toEqual([[expect.objectContaining({ kind: 'event', event: 'Notification', command: touch(env, 'notified'), payload: expect.objectContaining({ notification_type: 'elicitation_dialog', message: `MomongaCode is waiting for your input for ${ELICITING_SERVER}` }) })]]);
    expect(written.mock.calls.flatMap((call) => call[1] as ReadonlyArray<{ event: string }>).filter((row) => row.event === 'Notification')).toEqual([]);
  });
});

describe('the worker builds no Notification text of its own (6.4)', () => {
  const source = fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'src', 'worker', 'client-hooks.ts'), 'utf8');

  it('takes the text from hookNotificationOf of the protocol', () => {
    expect(source).toMatch(/\bhookNotificationOf\b/);
  });

  it('holds no literal of the Notification texts', () => {
    expect(source).not.toContain('needs your permission');
    expect(source).not.toContain('is waiting for your input');
  });
});
