import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MODEL_REASONING_UNDECLARED_CODE } from '@momonga/protocol';
import type { StreamEvent } from '@momonga/protocol';
import { REAL_PROCESS_TEST_TIMEOUT_MS, usageOf } from '@momonga/testkit';
import { compactInputOf, compactPinOf } from '../../src/worker/compact-pin.ts';
import { deferred } from './deferred.ts';
import type { ScriptStep } from './fake-gateway.ts';
import { DEADLINE_MS, capabilitiesFor, createdRun, makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { MODEL_ID, assistantMessage, callsStep, textStep } from './scripts.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const SETTINGS_FILE = '/home/u/.momonga/settings.json';
const undeclaredText = (connection: number, model: number): string =>
  `${SETTINGS_FILE}: models.connections[${connection}].models[${model}]: capabilities.reasoning is not declared; declare its thinking form`;

const RUN_MODEL_TEXT = undeclaredText(0, 0);
const CLASSIFIER_TEXT = undeclaredText(0, 1);
const FALLBACK_TEXT = undeclaredText(1, 0);
const CHILD_TEXT = undeclaredText(2, 0);
const GRANDCHILD_TEXT = undeclaredText(2, 1);
const DECOY_TEXT = undeclaredText(9, 9);

const CLASSIFIER = 'guard';
const FALLBACK_TARGET = 'secondary';
const CHILD_MODEL = 'child-model';
const GRANDCHILD_MODEL = 'grandchild-model';
const HOLD_MS = 3_600_000;
const MAX_CLAIMS = 6;
const SAFE = JSON.stringify({ verdict: 'safe', confidence: 'high', rationale: 'writes a file the user asked for' });

const undeclared = (env: Env, entries: Record<string, string>): void => {
  env.settings.reasoningNoticesValue = new Map(Object.entries(entries));
};

const modelWarningsOf = (env: Env, runId: string): string[] =>
  env.ofType(runId, 'notice')
    .filter((notice) => notice.code === MODEL_REASONING_UNDECLARED_CODE)
    .map((notice) => notice.message);

const completedRun = async (env: Env, input: string) => {
  env.gateway.script.push(textStep('Done.'));
  const run = await env.enqueue(input);
  await env.runOnce(env.worker());
  expect(env.run(run.id).status).toBe('COMPLETED');
  return run;
};

const writeStep = (env: Env, callId: string, file: string) => callsStep([{ callId, name: 'Write', args: { file_path: path.join(env.project, file), content: 'x' } }]);

const drive = async (env: Env, runId: string): Promise<void> => {
  for (let claim = 0; claim < MAX_CLAIMS && !['COMPLETED', 'FAILED', 'STOPPED', 'WAITING_HUMAN'].includes(env.run(runId).status); claim += 1) {
    await env.runOnce(env.worker());
  }
};

const startedRoot = async (env: Env) => {
  const created = await env.store.createRunAndEnqueue(env.session.id, { input: 'Delegate', timeoutMs: DEADLINE_MS - env.clock.now(), limits: {}, pins: {} });
  if (created.kind !== 'created') throw new Error(`the root run was not created: ${created.kind}`);
  const claim = await env.seed(created.run.id, [{ type: 'run.started', attempt: 1, now: env.clock.now(), pins: { model: MODEL_ID, roles: {} }, mode: 'manual' }], 'hold');
  return { run: created.run, claim };
};

const childOf = async (env: Env, parentRunId: string, callId: string, model: string) => {
  const child = await env.store.createChildRun({ parentRunId, parentCallId: callId, input: `Work as ${model}`, pins: {}, model });
  if (child.kind !== 'created') throw new Error(`the child run was not created: ${child.kind}`);
  return child.run;
};

const release = async (env: Env, claim: Awaited<ReturnType<Env['seed']>>): Promise<void> => {
  const released = await env.store.releaseLease(claim, { availableAt: env.clock.now() + HOLD_MS });
  if (released.kind !== 'ok') throw new Error(`the held run could not be released: ${released.kind}`);
};

const answeredByFallback = (step: ScriptStep): ScriptStep => ({
  ...step,
  events: step.events.map(
    (event): StreamEvent =>
      event.type === 'response.completed'
        ? {
            ...event,
            response: {
              ...event.response,
              momonga: {
                model: MODEL_ID,
                usageSource: 'reported',
                target: FALLBACK_TARGET,
                attempts: 2,
                fallbackFrom: ['primary'],
                fallbackCauses: [{ target: 'primary', code: 'provider_unavailable', message: 'the chat-completions upstream is unreachable' }],
              } as never,
            },
          }
        : event,
  ),
});

describe('the answering model of a root run (design 3.7)', () => {
  it('shows the undeclared model of the run once, as a warning notice of the run, keyed by the canon name the request sends', async () => {
    const env = await makeEnv();
    undeclared(env, { [MODEL_ID]: RUN_MODEL_TEXT, primary: DECOY_TEXT });

    const run = await completedRun(env, 'First');

    expect(env.gateway.streams.map((stream) => stream.body.model)).toEqual([MODEL_ID]);
    expect(env.ofType(run.id, 'notice').filter((notice) => notice.code === MODEL_REASONING_UNDECLARED_CODE)).toEqual([
      expect.objectContaining({ type: 'notice', level: 'warning', code: MODEL_REASONING_UNDECLARED_CODE, message: RUN_MODEL_TEXT }),
    ]);
    expect(env.store.warnings.stateOf(env.session.id)).toEqual([RUN_MODEL_TEXT]);
  });

  it('shows it in the first run of the session and not in the second', async () => {
    const env = await makeEnv();
    undeclared(env, { [MODEL_ID]: RUN_MODEL_TEXT });

    const first = await completedRun(env, 'First');
    const second = await completedRun(env, 'Second');

    expect(modelWarningsOf(env, first.id)).toEqual([RUN_MODEL_TEXT]);
    expect(modelWarningsOf(env, second.id)).toEqual([]);
  });

  it('shows it once per run even when the run sends several model requests', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    undeclared(env, { [MODEL_ID]: RUN_MODEL_TEXT });
    env.gateway.script.push(writeStep(env, 'call_w_1', 'a.txt'), writeStep(env, 'call_w_2', 'b.txt'), textStep('Written.'));
    const run = await env.enqueue('Write two files');

    await env.runOnce(env.worker());

    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.gateway.streams).toHaveLength(3);
    expect(modelWarningsOf(env, run.id)).toEqual([RUN_MODEL_TEXT]);
  });

  it('shows nothing in a session that carried the screen of a session that already showed it', async () => {
    const env = await makeEnv();
    undeclared(env, { [MODEL_ID]: RUN_MODEL_TEXT });
    const first = await completedRun(env, 'First');
    const cleared = env.store.createSession({ cwd: env.project, env: { PATH: '/usr/bin:/bin', LANG: 'C' }, permissionMode: 'manual', model: MODEL_ID });
    env.store.warnings.enterScreen(cleared.id, { carry: env.session.id });
    env.gateway.script.push(textStep('Done again.'));
    const afterClear = createdRun(await env.store.createRunAndEnqueue(cleared.id, { input: 'After clear', timeoutMs: DEADLINE_MS - env.clock.now(), limits: {}, pins: {} }));

    await env.runOnce(env.worker());

    expect(env.run(afterClear.id).status).toBe('COMPLETED');
    expect(modelWarningsOf(env, first.id)).toEqual([RUN_MODEL_TEXT]);
    expect(modelWarningsOf(env, afterClear.id)).toEqual([]);
    expect(env.store.warnings.stateOf(cleared.id)).toEqual([RUN_MODEL_TEXT]);
  });

  it('shows it once more after the session enters a new screen', async () => {
    const env = await makeEnv();
    undeclared(env, { [MODEL_ID]: RUN_MODEL_TEXT });
    const first = await completedRun(env, 'First');
    env.store.warnings.enterScreen(env.session.id, 'new');
    const reopened = await completedRun(env, 'After reopening');

    expect(modelWarningsOf(env, first.id)).toEqual([RUN_MODEL_TEXT]);
    expect(modelWarningsOf(env, reopened.id)).toEqual([RUN_MODEL_TEXT]);
  });

  it('adds no second copy when the same run is claimed again and sends its next request', async () => {
    const env = await makeEnv();
    undeclared(env, { [MODEL_ID]: RUN_MODEL_TEXT });
    env.gateway.script.push(writeStep(env, 'call_w_1', 'out.txt'));
    const run = await env.enqueue('Write a file');
    await env.runOnce(env.worker('worker-1'));
    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    await env.resolveApproval(run.id, 'allow_once');
    env.gateway.script.push(textStep('Written.'));

    await env.runOnce(env.worker('worker-2'));

    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.gateway.streams).toHaveLength(2);
    expect(modelWarningsOf(env, run.id)).toEqual([RUN_MODEL_TEXT]);
  });
});

describe('the root state prune keeps a model text only while the model is undeclared (design 3.6, 3.7)', () => {
  it('shows nothing while the kept text holds, and once more after it was dropped and the model is undeclared again', async () => {
    const env = await makeEnv();
    env.store.warnings.mark({ sessionId: env.session.id, candidates: [RUN_MODEL_TEXT] });
    undeclared(env, { [MODEL_ID]: RUN_MODEL_TEXT });
    const kept = await completedRun(env, 'Still undeclared');
    const stateWhileKept = env.store.warnings.stateOf(env.session.id);
    undeclared(env, {});
    const declared = await completedRun(env, 'Declared');
    const stateWhileDeclared = env.store.warnings.stateOf(env.session.id);
    undeclared(env, { [MODEL_ID]: RUN_MODEL_TEXT });

    const again = await completedRun(env, 'Undeclared again');

    expect(modelWarningsOf(env, kept.id)).toEqual([]);
    expect(stateWhileKept).toEqual([RUN_MODEL_TEXT]);
    expect(modelWarningsOf(env, declared.id)).toEqual([]);
    expect(stateWhileDeclared).toEqual([]);
    expect(modelWarningsOf(env, again.id)).toEqual([RUN_MODEL_TEXT]);
  });
});

describe('the auto-mode classifier inside a run (design 3.7)', () => {
  const autoEnv = async () => {
    const env = await makeEnv({ mode: 'auto' });
    env.settings.classifierModel = CLASSIFIER;
    env.gateway.capabilitiesByModel[CLASSIFIER] = capabilitiesFor(env.gateway.capabilitiesValue.contextWindow, { structuredOutput: 'json_schema' });
    return env;
  };

  it('shows the undeclared classifier model once as a notice of the run, and nothing for the declared run model', async () => {
    const env = await autoEnv();
    undeclared(env, { [CLASSIFIER]: CLASSIFIER_TEXT });
    env.gateway.script.push(writeStep(env, 'call_w_1', 'a.txt'), textStep(SAFE), writeStep(env, 'call_w_2', 'b.txt'), textStep(SAFE), textStep('Written.'));
    const run = await env.enqueue('Write two files');

    await env.runOnce(env.worker());

    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.gateway.streams.filter((stream) => stream.role === 'classifier').map((stream) => stream.body.model)).toEqual([CLASSIFIER, CLASSIFIER]);
    expect(env.ofType(run.id, 'notice').filter((notice) => notice.code === MODEL_REASONING_UNDECLARED_CODE)).toEqual([
      expect.objectContaining({ level: 'warning', code: MODEL_REASONING_UNDECLARED_CODE, message: CLASSIFIER_TEXT }),
    ]);
    expect(env.store.warnings.stateOf(env.session.id)).toEqual([CLASSIFIER_TEXT]);
  });

  it('shows the run model and the classifier model once each in the first run, and neither in the second', async () => {
    const env = await autoEnv();
    undeclared(env, { [MODEL_ID]: RUN_MODEL_TEXT, [CLASSIFIER]: CLASSIFIER_TEXT });
    env.gateway.script.push(writeStep(env, 'call_w_1', 'a.txt'), textStep(SAFE), textStep('Written.'));
    const first = await env.enqueue('Write a.txt');
    await env.runOnce(env.worker());
    env.gateway.script.push(writeStep(env, 'call_w_2', 'b.txt'), textStep(SAFE), textStep('Written.'));
    const second = await env.enqueue('Write b.txt');
    await env.runOnce(env.worker());

    expect(env.run(second.id).status).toBe('COMPLETED');
    expect(modelWarningsOf(env, first.id)).toEqual([RUN_MODEL_TEXT, CLASSIFIER_TEXT]);
    expect(modelWarningsOf(env, second.id)).toEqual([]);
  });
});

describe('a fallback model that answers (design 3.7, model-step)', () => {
  it('shows the undeclared fallback target once, after the fallback_target notice, keyed by momonga.target', async () => {
    const env = await makeEnv();
    undeclared(env, { [FALLBACK_TARGET]: FALLBACK_TEXT });
    env.gateway.script.push(answeredByFallback(textStep('Done.')));
    const run = await env.enqueue('Work');

    await env.runOnce(env.worker());

    expect(env.run(run.id).status).toBe('COMPLETED');
    const codes = env.ofType(run.id, 'notice').map((notice) => notice.code);
    expect(codes.filter((code) => code === 'fallback_target' || code === MODEL_REASONING_UNDECLARED_CODE)).toEqual(['fallback_target', MODEL_REASONING_UNDECLARED_CODE]);
    expect(modelWarningsOf(env, run.id)).toEqual([FALLBACK_TEXT]);
    expect(env.store.warnings.stateOf(env.session.id)).toEqual([FALLBACK_TEXT]);
  });

  it('does not show the fallback target again when it answers in a later run of the same screen', async () => {
    const env = await makeEnv();
    undeclared(env, { [FALLBACK_TARGET]: FALLBACK_TEXT });
    env.gateway.script.push(answeredByFallback(textStep('Done.')));
    const first = await env.enqueue('Work');
    await env.runOnce(env.worker());
    env.gateway.script.push(answeredByFallback(textStep('Done again.')));
    const second = await env.enqueue('Work again');
    await env.runOnce(env.worker());

    expect(env.run(second.id).status).toBe('COMPLETED');
    expect(modelWarningsOf(env, first.id)).toEqual([FALLBACK_TEXT]);
    expect(modelWarningsOf(env, second.id)).toEqual([]);
  });

  it('shows the undeclared fallback target once, before the fallback_target notice, when a truncated answer ends the run in one write', async () => {
    const env = await makeEnv({ capabilities: capabilitiesFor(8192, { maxOutputTokens: 1024 }) });
    undeclared(env, { [FALLBACK_TARGET]: FALLBACK_TEXT });
    env.gateway.script.push(answeredByFallback(textStep('Done.', { usage: usageOf(10, 5) })));
    const run = await env.enqueue(`Work ${'padding '.repeat(500)}`);

    await env.runOnce(env.worker());

    expect(env.run(run.id)).toMatchObject({ status: 'FAILED', error: { code: 'input_truncated' } });
    const codes = env.ofType(run.id, 'notice').map((notice) => notice.code);
    expect(codes.filter((code) => code === 'fallback_target' || code === MODEL_REASONING_UNDECLARED_CODE)).toEqual([MODEL_REASONING_UNDECLARED_CODE, 'fallback_target']);
    expect(modelWarningsOf(env, run.id)).toEqual([FALLBACK_TEXT]);
    expect(env.store.warnings.stateOf(env.session.id)).toEqual([FALLBACK_TEXT]);
  });
});

describe('a compaction (design 3.7, context-step compactAdmitted)', () => {
  const conversation = [
    { type: 'model.responded' as const, step: 1, attempt: 1, response: { status: 'completed' as const, output: [assistantMessage('m1', `answer one ${'x'.repeat(40_000)}`)], usage: { input_tokens: 50, output_tokens: 5, total_tokens: 55 } } },
    { type: 'user.message' as const, text: 'question two' },
    { type: 'model.responded' as const, step: 2, attempt: 1, response: { status: 'completed' as const, output: [assistantMessage('m2', `answer two ${'y'.repeat(40_000)}`)], usage: { input_tokens: 50, output_tokens: 5, total_tokens: 55 } } },
    { type: 'user.message' as const, text: 'question three' },
  ];

  it('shows the undeclared compaction model once as a notice of the compaction run, keyed by the model the compact request sends', async () => {
    const env = await makeEnv({ capabilities: capabilitiesFor(200_000) });
    const first = await env.enqueue('question one');
    await env.seed(first.id, conversation, 'release');
    env.gateway.script.push(textStep('Done.'));
    await env.runOnce(env.worker());
    expect(env.run(first.id).status).toBe('COMPLETED');
    undeclared(env, { [MODEL_ID]: RUN_MODEL_TEXT, primary: DECOY_TEXT });
    const compaction = createdRun(
      await env.store.createRunAndEnqueue(env.session.id, { input: compactInputOf(undefined), timeoutMs: HOLD_MS, limits: {}, pins: compactPinOf(undefined), history: 'inherit' }),
    );

    await env.runOnce(env.worker());

    expect(env.run(compaction.id).status).toBe('COMPLETED');
    expect(env.gateway.compacts.map((compact) => compact.request.model)).toEqual([MODEL_ID]);
    expect(modelWarningsOf(env, first.id)).toEqual([]);
    expect(modelWarningsOf(env, compaction.id)).toEqual([RUN_MODEL_TEXT]);
  });
});

describe('a subagent run (design 3.7)', () => {
  it('shows the undeclared model of a child as a notice of the child run and marks the root session', async () => {
    const env = await makeEnv();
    undeclared(env, { [CHILD_MODEL]: CHILD_TEXT });
    env.gateway.listed = [MODEL_ID, CHILD_MODEL];
    const root = await startedRoot(env);
    const child = await childOf(env, root.run.id, 'call_child', CHILD_MODEL);
    await release(env, root.claim);
    env.gateway.script.push(textStep('Looked.'));

    await drive(env, child.id);

    expect(env.run(child.id).status).toBe('COMPLETED');
    expect(env.gateway.streams.map((stream) => stream.body.model)).toEqual([CHILD_MODEL]);
    expect(modelWarningsOf(env, child.id)).toEqual([CHILD_TEXT]);
    expect(modelWarningsOf(env, root.run.id)).toEqual([]);
    expect(env.store.warnings.stateOf(env.session.id)).toEqual([CHILD_TEXT]);
  });

  it('shows nothing in a later child once an earlier child showed it', async () => {
    const env = await makeEnv();
    undeclared(env, { [CHILD_MODEL]: CHILD_TEXT });
    env.gateway.listed = [MODEL_ID, CHILD_MODEL];
    const root = await startedRoot(env);
    const first = await childOf(env, root.run.id, 'call_child_1', CHILD_MODEL);
    await release(env, root.claim);
    env.gateway.script.push(textStep('Looked.'));
    await drive(env, first.id);
    const second = await childOf(env, root.run.id, 'call_child_2', CHILD_MODEL);
    env.gateway.script.push(textStep('Looked again.'));

    await drive(env, second.id);

    expect(env.run(second.id).status).toBe('COMPLETED');
    expect(modelWarningsOf(env, first.id)).toEqual([CHILD_TEXT]);
    expect(modelWarningsOf(env, second.id)).toEqual([]);
  });

  it('marks the root session two levels up when a grandchild is the first to use an undeclared model', async () => {
    const env = await makeEnv();
    undeclared(env, { [GRANDCHILD_MODEL]: GRANDCHILD_TEXT });
    env.gateway.listed = [MODEL_ID, CHILD_MODEL, GRANDCHILD_MODEL];
    const root = await startedRoot(env);
    const child = await childOf(env, root.run.id, 'call_child', CHILD_MODEL);
    const childClaim = await env.seed(child.id, [{ type: 'run.started', attempt: 1, now: env.clock.now(), pins: { model: CHILD_MODEL, roles: {} }, mode: 'manual' }], 'hold');
    const grandchild = await childOf(env, child.id, 'call_grandchild', GRANDCHILD_MODEL);
    await release(env, childClaim);
    await release(env, root.claim);
    env.gateway.script.push(textStep('Looked deep.'));

    await drive(env, grandchild.id);

    expect(env.run(grandchild.id).status).toBe('COMPLETED');
    expect(env.store.rootSessionId(grandchild.sessionId)).toBe(env.session.id);
    expect(modelWarningsOf(env, grandchild.id)).toEqual([GRANDCHILD_TEXT]);
    expect(env.store.warnings.stateOf(env.session.id)).toEqual([GRANDCHILD_TEXT]);
  });

  it('shows the model once in total when two children use it at the same time', async () => {
    const env = await makeEnv();
    undeclared(env, { [CHILD_MODEL]: CHILD_TEXT });
    env.gateway.listed = [MODEL_ID, CHILD_MODEL];
    const bothArrived = deferred<void>();
    env.settings.reasoningNoticesHook = async (read) => {
      if (read > 2) return;
      if (read === 2) bothArrived.resolve();
      await bothArrived.promise;
    };
    const root = await startedRoot(env);
    const first = await childOf(env, root.run.id, 'call_child_1', CHILD_MODEL);
    const second = await childOf(env, root.run.id, 'call_child_2', CHILD_MODEL);
    await release(env, root.claim);
    env.gateway.script.push(textStep('One.'), textStep('Two.'));

    await Promise.all([env.runOnce(env.worker('worker-a')), env.runOnce(env.worker('worker-b'))]);

    expect(bothArrived.settled()).toBe(true);
    expect(env.run(first.id).status).toBe('COMPLETED');
    expect(env.run(second.id).status).toBe('COMPLETED');
    expect([...modelWarningsOf(env, first.id), ...modelWarningsOf(env, second.id)]).toEqual([CHILD_TEXT]);
    expect(env.store.warnings.stateOf(env.session.id)).toEqual([CHILD_TEXT]);
  });
});
