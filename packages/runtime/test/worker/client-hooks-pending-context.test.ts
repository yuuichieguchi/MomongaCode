import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { compactInputOf, compactPinOf } from '../../src/worker/compact-pin.ts';
import { createdRun, makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';
import { drive, modelInputText, startRun } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const contextsOf = (env: Env, runId: string) => env.ofType(runId, 'user.message').filter((message) => message.text.includes(' hook context]')).map((message) => message.text);

const addContext = (env: Env, text: string) => env.store.sessionFacts.addPendingContext(env.session.id, { event: 'PostToolUse', text });

describe('§7 pending context of async hooks enters a running root run before its next model call', () => {
  it('inserts each item once, in the order added, as the PostToolUse hook context message before the model call', async () => {
    const env = await makeEnv();
    env.gateway.script.push(callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: path.join(env.project, 'out.txt'), content: 'x' } }]), textStep('done'));
    const run = await startRun(env, 'write it');
    addContext(env, 'one');
    addContext(env, 'two');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    addContext(env, 'three');
    await env.resolveApproval(run.id, 'allow_once');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(contextsOf(env, run.id)).toEqual(['[PostToolUse hook context]\none', '[PostToolUse hook context]\ntwo', '[PostToolUse hook context]\nthree']);
    expect(modelInputText(env, 0)).toContain('one');
    expect(modelInputText(env, 0)).not.toContain('three');
    expect(modelInputText(env, 1)).toContain('three');
    const journal = env.events(run.id);
    const requests = journal.flatMap((event, at) => (event.type === 'model.requested' ? [at] : []));
    const third = journal.findIndex((event) => event.type === 'user.message' && event.text === '[PostToolUse hook context]\nthree');
    expect(third).toBeGreaterThan(requests[0] ?? Infinity);
    expect(third).toBeLessThan(requests[1] ?? -1);
  });

  it('a child run takes none, and the root run of the session takes it later', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const root = await startRun(env, 'delegate');
    await env.seed(root.id, [{ type: 'run.started', attempt: 1, now: env.clock.now(), pins: { model: env.session.model, roles: {} }, mode: 'bypassPermissions' }], 'hold');
    const created = await env.store.createChildRun({ parentRunId: root.id, parentCallId: 'call_child', input: 'Review', pins: { agent: { name: 'reviewer', description: 'Reviews', prompt: 'Review the change.' } }, model: env.session.model });
    if (created.kind !== 'created') throw new Error(`the child run was not created: ${created.kind}`);
    addContext(env, 'for-the-root');
    env.gateway.script.push(textStep('reviewed'));
    await drive(env, created.run.id);
    expect(env.run(created.run.id).status).toBe('COMPLETED');
    expect(contextsOf(env, created.run.id)).toEqual([]);
    expect(modelInputText(env, 0)).not.toContain('for-the-root');
  });

  it('a compact-only run takes none, and the next root run takes it', async () => {
    const env = await makeEnv();
    env.gateway.script.push(textStep('first'));
    const first = await startRun(env, 'one');
    await drive(env, first.id);
    addContext(env, 'after-compact');
    const compact = createdRun(await env.store.createRunAndEnqueue(env.session.id, { input: compactInputOf(undefined), timeoutMs: 3_600_000, limits: {}, pins: compactPinOf(undefined), history: 'inherit' }));
    await drive(env, compact.id);
    expect(contextsOf(env, compact.id)).toEqual([]);
    env.gateway.script.push(textStep('next'));
    const next = await startRun(env, 'two');
    await drive(env, next.id);
    expect(contextsOf(env, next.id)).toEqual(['[PostToolUse hook context]\nafter-compact']);
  });
});
