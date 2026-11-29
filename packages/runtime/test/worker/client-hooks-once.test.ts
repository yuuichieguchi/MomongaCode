import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import type { HostRowInput, HostWriteOptions } from '@momonga/store';
import { LEASE_MS, makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';
import { attachClient, captureStdin, drive, group, hooksOf, hostRowsOf, startRun, stdinsOf, touch, workerWithProcesses } from './client-hooks-fixtures.ts';
import { UUIDV7 } from '../../../store/test/client-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

type WriteCall = { rows: readonly HostRowInput[]; options: HostWriteOptions | undefined };

const watchWrites = (env: Env, loseAfter?: string) => {
  const real = env.store.hookHost.write.bind(env.store.hookHost);
  const calls: WriteCall[] = [];
  let lost = false;
  vi.spyOn(env.store.hookHost, 'write').mockImplementation((sessionId, rows, options) => {
    calls.push({ rows, options });
    const result = real(sessionId, rows, options);
    if (!lost && loseAfter !== undefined && rows.some((row) => row.event === loseAfter)) {
      lost = true;
      env.clock.advance(LEASE_MS + 1);
      if (env.store.claim('another-worker') === null) throw new Error('another worker could not take the expired claim');
      env.clock.advance(LEASE_MS + 1);
    }
    return result;
  });
  return { of: (event: string) => calls.filter((call) => call.rows.some((row) => row.event === event)) };
};

const askToWrite = (env: Env) => {
  env.gateway.script.push(callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: path.join(env.project, 'out.txt'), content: 'x' } }]), textStep('done'));
};

const approveAndFinish = async (env: Env, runId: string) => {
  expect(env.run(runId).status).toBe('WAITING_HUMAN');
  await env.resolveApproval(runId, 'allow_once');
  await drive(env, runId);
  expect(env.run(runId).status).toBe('COMPLETED');
};

const commandsOf = (rows: readonly { kind: string; command: string }[]) => rows.map((row) => [row.kind, row.command]).sort();

const startContextOf = (env: Env, runId: string) => env.ofType(runId, 'user.message').filter((message) => message.text.startsWith('[SessionStart hook context]')).map((message) => message.text);

describe('§5.2 the rows of one UserPromptSubmit are written once across the claims of a run', () => {
  it('writes one set of async UserPromptSubmit rows for a root run claimed twice, with the run id as identity key', async () => {
    const env = await makeEnv();
    const writes = watchWrites(env);
    env.settings.hooksValue = hooksOf({ UserPromptSubmit: [group([{ command: touch(env, 'prompt-a'), async: true }, { command: touch(env, 'prompt-b'), async: true }])] });
    askToWrite(env);
    const run = await startRun(env, 'write it');
    await drive(env, run.id);
    await approveAndFinish(env, run.id);
    expect(commandsOf(hostRowsOf(env, env.session.id, 'UserPromptSubmit'))).toEqual([['queue', touch(env, 'prompt-a')], ['queue', touch(env, 'prompt-b')]]);
    const identities = writes.of('UserPromptSubmit').map((call) => call.options?.identity);
    expect(identities.length).toBeGreaterThan(0);
    for (const identity of identities) expect(identity).toEqual({ runId: run.id, event: 'UserPromptSubmit', key: run.id });
  });
});

describe('§4 Once: an async-only fallback SessionStart', () => {
  it('announces the session with its one set of rows at the first claim, and the second claim writes and fires nothing', async () => {
    const env = await makeEnv();
    const writes = watchWrites(env);
    env.settings.hooksValue = hooksOf({ SessionStart: [group([{ command: touch(env, 'start-async'), async: true }])] });
    askToWrite(env);
    const run = await startRun(env, 'write it');
    await drive(env, run.id);
    expect(env.store.getSession(env.session.id)?.startAnnounced).toBe(true);
    expect(commandsOf(hostRowsOf(env, env.session.id, 'SessionStart'))).toEqual([['queue', touch(env, 'start-async')]]);
    await approveAndFinish(env, run.id);
    expect(commandsOf(hostRowsOf(env, env.session.id, 'SessionStart'))).toEqual([['queue', touch(env, 'start-async')]]);
    expect(writes.of('SessionStart').map((call) => call.options)).toEqual([{ identity: { runId: run.id, event: 'SessionStart', key: run.id }, eventId: expect.stringMatching(UUIDV7), announceStart: true }]);
    expect(env.ofType(run.id, 'hook.completed')).toEqual([]);
  });
});

describe('§4 Once: a mixed fallback SessionStart whose claim is lost before its records', () => {
  it('runs the awaited item again at the next claim, keeps one set of async rows, and announces only with the records', async () => {
    const env = await makeEnv();
    watchWrites(env, 'SessionStart');
    env.settings.hooksValue = hooksOf({ SessionStart: [group([{ command: captureStdin(env, 'awaited') }, { command: touch(env, 'start-async'), async: true }])] });
    env.gateway.script.push(textStep('Hi.'));
    const run = await startRun(env, 'hello');
    await env.runOnce(workerWithProcesses(env));
    expect(env.ofType(run.id, 'hook.completed')).toEqual([]);
    expect(env.store.getSession(env.session.id)?.startAnnounced === true).toBe(false);
    expect(commandsOf(hostRowsOf(env, env.session.id, 'SessionStart'))).toEqual([['queue', touch(env, 'start-async')]]);
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(stdinsOf(env, 'awaited').length).toBeGreaterThan(0);
    expect(env.ofType(run.id, 'hook.completed').map((record) => record.hookEvent)).toEqual(['SessionStart']);
    expect(commandsOf(hostRowsOf(env, env.session.id, 'SessionStart'))).toEqual([['queue', touch(env, 'start-async')]]);
    expect(env.store.getSession(env.session.id)?.startAnnounced).toBe(true);
  });
});

describe('§5.2 the rows of one Stop are written once per model response', () => {
  const onceThenAllow = (env: Env) => `if [ -e ${JSON.stringify(path.join(env.project, 'stop.flag'))} ]; then exit 0; fi; touch ${JSON.stringify(path.join(env.project, 'stop.flag'))}; echo again >&2; exit 2`;

  it('writes a new set after another model response, keyed by the response it follows', async () => {
    const env = await makeEnv();
    const writes = watchWrites(env);
    env.settings.hooksValue = hooksOf({ Stop: [group([{ command: onceThenAllow(env) }, { command: touch(env, 'stop-async'), async: true }])] });
    env.gateway.script.push(textStep('first'), textStep('second'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.gateway.streams).toHaveLength(2);
    expect(commandsOf(hostRowsOf(env, env.session.id, 'Stop'))).toEqual([['queue', touch(env, 'stop-async')], ['queue', touch(env, 'stop-async')]]);
    const responses = env.ofType(run.id, 'model.responded').map((event) => event.response?.id);
    expect(responses).toHaveLength(2);
    expect(writes.of('Stop').map((call) => call.options?.identity)).toEqual(responses.map((key) => ({ runId: run.id, event: 'Stop', key })));
  });

  it('writes none at a later claim after the same response', async () => {
    const env = await makeEnv();
    const writes = watchWrites(env, 'Stop');
    env.settings.hooksValue = hooksOf({ Stop: [group([{ command: captureStdin(env, 'stop-awaited') }, { command: touch(env, 'stop-async'), async: true }])] });
    env.gateway.script.push(textStep('only'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.ofType(run.id, 'hook.completed').map((record) => record.hookEvent)).toEqual(['Stop']);
    expect(env.gateway.streams).toHaveLength(1);
    expect(commandsOf(hostRowsOf(env, env.session.id, 'Stop'))).toEqual([['queue', touch(env, 'stop-async')]]);
    const [responded] = env.ofType(run.id, 'model.responded');
    expect(writes.of('Stop').map((call) => call.options?.identity)).toEqual([0, 1].map(() => ({ runId: run.id, event: 'Stop', key: responded?.response?.id })));
  });
});

const executionOf = (command: string) => ({ hookEvent: 'SessionStart' as const, command, outcome: 'success' as const, exitCode: 0, durationMs: 3 });

const startRowOf = (env: Env) => ({ kind: 'event', event: 'SessionStart', command: 'start.sh', payload: { source: 'startup' }, runId: null, clientId: null, cwd: env.project, permissionMode: env.session.permissionMode });

describe('§4 held start outcomes are taken only before the run first calls the model', () => {
  it('a run that already called the model takes no held outcome at its next claim; the next root run takes it', async () => {
    const env = await makeEnv();
    askToWrite(env);
    const run = await startRun(env, 'write it');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    const { record } = attachClient(env, env.session.id);
    env.store.sessionFacts.holdStartOutcome(env.session.id, record.clientId, { context: 'late-context', execution: executionOf('late.sh') });
    await approveAndFinish(env, run.id);
    expect(startContextOf(env, run.id)).toEqual([]);
    expect(env.ofType(run.id, 'hook.completed')).toEqual([]);
    env.gateway.script.push(textStep('next'));
    const next = await startRun(env, 'next', { clientId: record.clientId });
    await drive(env, next.id);
    expect(startContextOf(env, next.id)).toEqual(['[SessionStart hook context]\nlate-context']);
  });

  it('a run that already called the model is not halted by a held halt at its next claim', async () => {
    const env = await makeEnv();
    askToWrite(env);
    const run = await startRun(env, 'write it');
    await drive(env, run.id);
    const { record } = attachClient(env, env.session.id);
    env.store.sessionFacts.holdStartOutcome(env.session.id, record.clientId, { halt: { reason: 'stop here' }, execution: { ...executionOf('halt.sh'), halted: true, stopReason: 'stop here' } });
    await approveAndFinish(env, run.id);
  });

  it('a run that already called the model does not wait for a SessionStart row of a later attach', async () => {
    const env = await makeEnv();
    askToWrite(env);
    const run = await startRun(env, 'write it', { deadlineAt: env.clock.now() + 60_000 });
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    attachClient(env, env.session.id, {}, { rows: [startRowOf(env)] });
    await env.resolveApproval(run.id, 'allow_once');
    await env.settled(drive(env, run.id), 'the claim after the approval', 30_000);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.gateway.streams).toHaveLength(2);
  });

  it('a run whose first claim was lost before its model call takes at its next claim what has ended since', async () => {
    const env = await makeEnv();
    env.gateway.script.push(textStep('Hi.'));
    const { record } = attachClient(env, env.session.id);
    const run = await startRun(env, 'hello', { clientId: record.clientId });
    await env.seed(run.id, [], 'crash');
    env.store.sessionFacts.holdStartOutcome(env.session.id, record.clientId, { context: 'ended-since', execution: executionOf('since.sh') });
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(startContextOf(env, run.id)).toEqual(['[SessionStart hook context]\nended-since']);
  });
});
