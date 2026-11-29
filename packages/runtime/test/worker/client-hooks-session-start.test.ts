import { describe, expect, it, vi } from 'vitest';
import { HOOK_STOPPED_CODE } from '@momonga/protocol';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { textStep } from './scripts.ts';
import { attachClient, captureStdin, drive, group, hooksOf, modelInputText, ran, startRun, stdinsOf, touch, workerWithProcesses } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const startHooks = (env: Env) => hooksOf({ SessionStart: [group([{ command: captureStdin(env, 'SessionStart') }])] });

const executionOf = (command: string) => ({ hookEvent: 'SessionStart' as const, command, outcome: 'success' as const, exitCode: 0, durationMs: 3 });

const startRowOf = (env: Env) => ({ kind: 'event', event: 'SessionStart', command: 'start.sh', payload: { source: 'startup' }, runId: null, clientId: null, cwd: env.project, permissionMode: env.session.permissionMode });

describe('§4 Once: the fallback SessionStart of a session that never attached', () => {
  it('fires SessionStart startup at the root run of ordinal 1 and marks the session announced', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = startHooks(env);
    env.gateway.script.push(textStep('Hi.'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(stdinsOf(env, 'SessionStart')).toMatchObject([{ hook_event_name: 'SessionStart', source: 'startup', session_id: env.session.id, run_id: run.id }]);
    expect(env.store.getSession(env.session.id)?.startAnnounced).toBe(true);
  });

  it('fires none in a session an attach announced', async () => {
    const env = await makeEnv();
    const { record } = attachClient(env, env.session.id);
    env.settings.hooksValue = hooksOf({ SessionStart: [group([{ command: touch(env, 'fallback') }])], Stop: [group([{ command: touch(env, 'stop') }])] });
    env.gateway.script.push(textStep('Hi.'));
    const run = await startRun(env, 'hello', { clientId: record.clientId });
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(ran(env, 'stop')).toBe(true);
    expect(ran(env, 'fallback')).toBe(false);
    expect(env.ofType(run.id, 'hook.completed').map((record) => record.hookEvent)).toEqual(['Stop']);
  });
});

describe('§4 outcomes of an attach-time SessionStart, taken by the first root run that reaches the start hooks', () => {
  it('puts held context in attach order as the SessionStart hook context message the model sees', async () => {
    const env = await makeEnv();
    const a = attachClient(env, env.session.id).record;
    env.clock.advance(1);
    const b = attachClient(env, env.session.id).record;
    env.store.sessionFacts.holdStartOutcome(env.session.id, b.clientId, { context: 'context-from-b', execution: executionOf('b.sh') });
    env.store.sessionFacts.holdStartOutcome(env.session.id, a.clientId, { context: 'context-from-a', execution: executionOf('a.sh') });
    env.store.sessionFacts.holdStartOutcome(env.session.id, b.clientId, { execution: executionOf('silent.sh') });
    env.settings.hooksValue = hooksOf({ SessionStart: [group([{ command: touch(env, 'fallback') }])] });
    env.gateway.script.push(textStep('Hi.'), textStep('again'));
    const run = await startRun(env, 'hello', { clientId: b.clientId });
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(ran(env, 'fallback')).toBe(false);
    const contexts = env.ofType(run.id, 'user.message').filter((message) => message.text.startsWith('[SessionStart hook context]')).map((message) => message.text);
    expect(contexts).toEqual(['[SessionStart hook context]\ncontext-from-a', '[SessionStart hook context]\ncontext-from-b']);
    expect(modelInputText(env)).toContain('context-from-a');
    const journal = env.events(run.id).map((event) => event.type);
    expect(env.ofType(run.id, 'hook.completed')).toEqual([expect.objectContaining({ type: 'hook.completed', ...executionOf('a.sh') }), expect.objectContaining({ type: 'hook.completed', ...executionOf('b.sh') }), expect.objectContaining({ type: 'hook.completed', ...executionOf('silent.sh') })]);
    expect(journal.lastIndexOf('hook.completed')).toBeLessThan(journal.indexOf('model.requested'));
    expect(journal.indexOf('model.requested')).toBeGreaterThan(-1);
    const next = await startRun(env, 'next', { clientId: b.clientId });
    await drive(env, next.id);
    expect(env.ofType(next.id, 'user.message').some((message) => message.text.startsWith('[SessionStart hook context]'))).toBe(false);
  });

  it('ends the taking run FAILED with HOOK_STOPPED_CODE on a held halt, before any model call', async () => {
    const env = await makeEnv();
    const { record } = attachClient(env, env.session.id);
    env.store.sessionFacts.holdStartOutcome(env.session.id, record.clientId, { halt: { reason: 'stop here' }, execution: { ...executionOf('halt.sh'), halted: true, stopReason: 'stop here' } });
    env.gateway.script.push(textStep('Hi.'));
    const run = await startRun(env, 'hello', { clientId: record.clientId });
    await drive(env, run.id);
    expect(env.run(run.id)).toMatchObject({ status: 'FAILED', error: { code: HOOK_STOPPED_CODE, message: 'stop here' } });
    expect(env.gateway.streams).toHaveLength(0);
    expect(env.ofType(run.id, 'hook.completed')).toMatchObject([{ hookEvent: 'SessionStart', command: 'halt.sh', halted: true, stopReason: 'stop here' }]);
  });

  it('waits for a SessionStart row of an earlier attach that is not completed, bounded by the run deadline', async () => {
    const env = await makeEnv();
    const attached = attachClient(env, env.session.id, {}, { rows: [startRowOf(env)] });
    env.gateway.script.push(textStep('Hi.'));
    const run = await startRun(env, 'hello', { clientId: attached.record.clientId, deadlineAt: env.clock.now() + 10_000 });
    await env.settled(env.runOnce(workerWithProcesses(env)), 'the run waiting for the start row to reach its deadline', 30_000);
    expect(env.store.sessionFacts.startPending(env.session.id)).toBe(true);
    expect(env.gateway.streams).toHaveLength(0);
    expect(env.run(run.id)).toMatchObject({ status: 'STOPPED', stopReason: 'timeout' });
  });
});
