import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { NO_CHECK_DECLARED_CODE } from '@momonga/runtime';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import type { Run } from '@momonga/store';
import type { WorkTreeObserver } from '@momonga/tools';
import { DEADLINE_MS, createdRun, makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { mcpTool } from './mcp-tool-fixtures.ts';
import { callsStep, textStep } from './scripts.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

describe('a run that changed the workspace with no declared check', () => {
  it('completes unverified with one notice that names how to declare a check', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.gateway.script.push(callsStep([{ callId: 'call_w', name: 'Write', args: { file_path: path.join(env.project, 'out.txt'), content: 'x' } }]), textStep('Written.'));
    const run = await env.enqueue('Write the file');

    await env.runOnce(env.worker());

    expect(env.run(run.id).status).toBe('COMPLETED');
    const notes = env.fold(run.id).notes.filter((note) => note.code === NO_CHECK_DECLARED_CODE);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.message).toContain('verification.commands');
  });

  it('gives no such notice when the run changed nothing', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.gateway.script.push(textStep('Nothing to change.'));
    const run = await env.enqueue('Look around');

    await env.runOnce(env.worker());

    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.fold(run.id).notes.filter((note) => note.code === NO_CHECK_DECLARED_CODE)).toEqual([]);
  });
});

const lookTool = () => mcpTool('srv', 'look', { kind: 'other', sideEffect: 'write', effectUnclassified: true });

const observerOf = (from: string, to: string): WorkTreeObserver => {
  const mark = (tree: string) => ({ tree, oversized: [], unseen: false, ignored: { identities: new Map<string, string>(), overLimit: false } });
  return {
    mark: async () => mark(from),
    changedSince: async () => ({ files: [], mark: mark(to), oversized: [], complete: true }),
  };
};

type Observation = 'unobserved' | 'observed change';

const mcpWorker = (env: Env, observation: Observation) =>
  env.worker('worker-1', {
    toolList: () => [...env.toolbox.tools(), lookTool()],
    ...(observation === 'observed change' ? { tools: { workTreeObserver: () => observerOf('tree-before', 'tree-after') } } : {}),
  });

const enqueueWith = async (env: Env, input: string, conditions: { command: string; when: 'after_mutation' }[] | undefined): Promise<Run> =>
  createdRun(
    await env.store.createRunAndEnqueue(env.session.id, {
      input,
      timeoutMs: DEADLINE_MS - env.clock.now(),
      limits: {},
      pins: {},
      ...(conditions === undefined ? {} : { mandate: { completion: { conditions } } }),
    } as never),
  );

const scriptOneLook = (env: Env): void => {
  env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false };
  env.gateway.script.push(callsStep([{ callId: 'call_m', name: 'mcp__srv__look', args: { query: 'q' } }]), textStep('Looked.'));
};

const noCheckNotes = (env: Env, runId: string) => env.fold(runId).notes.filter((note) => note.code === NO_CHECK_DECLARED_CODE);

describe('a run whose only call is an MCP call', () => {
  it('gives no notice and counts no mutation when the call showed no observed change', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    scriptOneLook(env);
    const run = await env.enqueue('Look it up');

    await env.runOnce(mcpWorker(env, 'unobserved'));

    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.ofType(run.id, 'tool.completed').map((event) => event.status)).toEqual(['completed']);
    expect(noCheckNotes(env, run.id)).toEqual([]);
    expect(env.fold(run.id).lastMutationSeq).toBe(0);
  });

  it('gives the notice when the work tree observation shows a change', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    scriptOneLook(env);
    const run = await env.enqueue('Look it up');

    await env.runOnce(mcpWorker(env, 'observed change'));

    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(noCheckNotes(env, run.id)).toHaveLength(1);
    expect(env.fold(run.id).lastMutationSeq).toBe(env.ofType(run.id, 'tool.completed')[0]?.seq);
  });

  it('completes under verification.required with no declared condition when unobserved', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.verificationValue = { ...env.settings.verificationValue, conditions: [], required: true } as never;
    scriptOneLook(env);
    const run = await enqueueWith(env, 'Look it up', undefined);

    await env.runOnce(mcpWorker(env, 'unobserved'));

    expect(env.run(run.id).status).toBe('COMPLETED');
  });

  it('stops conditions_unmet under verification.required with no declared condition when a change was observed', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.verificationValue = { ...env.settings.verificationValue, conditions: [], required: true } as never;
    scriptOneLook(env);
    const run = await enqueueWith(env, 'Look it up', undefined);

    await env.runOnce(mcpWorker(env, 'observed change'));

    expect(env.run(run.id)).toMatchObject({ status: 'STOPPED', stopReason: 'conditions_unmet' });
  });

  it.each([
    ['unobserved', 0],
    ['observed change', 1],
  ] as const)('runs a declared after_mutation check %s: %i starts', async (observation, startsCount) => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    scriptOneLook(env);
    const run = await enqueueWith(env, 'Look it up', [{ command: 'true', when: 'after_mutation' }]);

    await env.runOnce(mcpWorker(env, observation));

    expect(env.ofType(run.id, 'verification.started' as never)).toHaveLength(startsCount);
  });
});
