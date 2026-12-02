import { describe, expect, it } from 'vitest';
import { MODEL_REASONING_UNDECLARED_CODE } from '@momonga/protocol';
import { NEVER_CANCELLED, createFakeTimers } from '@momonga/testkit';
import type { RuntimeStore } from '@momonga/store';
import { cancelToEnd, harness, makeStoreDir, mustClaim, newSession } from '../../../store/test/helpers.ts';
import { createMemoryJudge } from '../../src/memory/judge.ts';
import { createFakeGateway } from '../worker/fake-gateway.ts';
import { capabilitiesFor } from '../worker/harness.ts';
import { textStep } from '../worker/scripts.ts';

const CLASSIFIER = 'guard';
const SIGNAL = new AbortController().signal;
const CLASSIFIER_TEXT = '/home/u/.momonga/settings.json: models.connections[0].models[1]: capabilities.reasoning is not declared; declare its thinking form';
const DECOY_TEXT = '/home/u/.momonga/settings.json: models.connections[9].models[9]: capabilities.reasoning is not declared; declare its thinking form';
const SAFE = JSON.stringify({ verdict: 'safe', confidence: 'high', rationale: 'judged in a fixture' });

const sessionNoticesOf = (store: RuntimeStore, sessionId: string) =>
  store
    .readSessionEvents(sessionId, 0, 10_000)
    .filter((event) => !('runId' in event) || event.runId === null)
    .flatMap((event) => (event.type === 'notice' ? [{ level: event.level, code: event.code, message: event.message }] : []));

const setup = async () => {
  const { store, clock } = harness();
  const project = makeStoreDir();
  await store.trust.setAsked(project, 'trusted', NEVER_CANCELLED);
  const auto = newSession(store, project);
  store.setPermissionMode(auto.id, 'auto');
  const source = newSession(store, project);
  const created = await store.createRunAndEnqueue(source.id, { input: 'fix the bug', timeoutMs: 3_600_000, limits: { maxSteps: 10 }, pins: { model: 'fm' } });
  if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
  const run = await cancelToEnd(store, created.run.id);
  const gateway = createFakeGateway(capabilitiesFor(100_000, { structuredOutput: 'json_schema' }));
  gateway.capabilitiesByModel[CLASSIFIER] = capabilitiesFor(100_000, { structuredOutput: 'json_schema' });
  const open = new Set<string>();
  const settings = {
    trusted: async (session: { cwd: string }) => (await store.trust.decisionAsked(session.cwd, NEVER_CANCELLED)).decision === 'trusted',
    autoModeClassifier: () => CLASSIFIER,
    modelReasoningNotices: async () => new Map([[CLASSIFIER, CLASSIFIER_TEXT], ['primary', DECOY_TEXT]]),
  };
  const judge = () =>
    createMemoryJudge({
      store,
      gateway,
      settings,
      clock,
      role: { refresh: async () => 'serving' as const },
      isIdle: () => true,
      openSessionIds: () => [...open],
      autoReview: () => ({ enabled: true, model: CLASSIFIER }),
      timers: createFakeTimers(clock),
      attemptTimeoutMs: 600_000,
    } as unknown as Parameters<typeof createMemoryJudge>[0]);
  let ordinal = 0;
  const review = async (text: string) => {
    clock.advance(1);
    ordinal += 1;
    store.memories.saveCandidate({ scope: 'project', origin: 'trusted', project, text, runId: run.id, ordinal, kind: 'fact', evidence: [] });
    gateway.script.push(textStep(SAFE));
    expect(await judge().runOne(SIGNAL)).toBe('ran');
  };
  const childSessionOf = async (rootId: string): Promise<string> => {
    const parent = await store.createRunAndEnqueue(rootId, { input: 'delegate', timeoutMs: 3_600_000, limits: { maxSteps: 10 }, pins: { model: 'fm' } });
    if (parent.kind !== 'created') throw new Error(`expected a run, got ${parent.kind}`);
    mustClaim(store, 'w1');
    const child = await store.createChildRun({ parentRunId: parent.run.id, parentCallId: 'call_child', input: 'look', pins: {}, model: 'fm' });
    if (child.kind !== 'created') throw new Error(`the child run was not created: ${child.kind}`);
    return child.run.sessionId;
  };
  const asked = () => gateway.streams.filter((stream) => stream.body.metadata?.['purpose'] === 'memory_classifier');
  return { store, auto, source, open, review, childSessionOf, asked };
};

describe('memory review with an undeclared review model (design 3.7, no run and no session)', () => {
  it('shows the model once to each open root session, keyed by the canon name it sends, and to no child session', async () => {
    const env = await setup();
    const child = await env.childSessionOf(env.auto.id);
    env.open.add(env.auto.id);
    env.open.add(env.source.id);
    env.open.add(child);

    await env.review('tests live in test/');

    expect(env.asked().map((stream) => stream.body.model)).toEqual([CLASSIFIER]);
    const shown = [{ level: 'warning', code: MODEL_REASONING_UNDECLARED_CODE, message: CLASSIFIER_TEXT }];
    expect(sessionNoticesOf(env.store, env.auto.id)).toEqual(shown);
    expect(sessionNoticesOf(env.store, env.source.id)).toEqual(shown);
    expect(sessionNoticesOf(env.store, child)).toEqual([]);
    expect(env.store.warnings.stateOf(env.auto.id)).toEqual([CLASSIFIER_TEXT]);
    expect(env.store.warnings.stateOf(env.source.id)).toEqual([CLASSIFIER_TEXT]);
  });

  it('shows nothing in a second review, and nothing to a session that is not open', async () => {
    const env = await setup();
    env.open.add(env.auto.id);

    await env.review('tests live in test/');
    await env.review('the build runs with npm run build');

    expect(env.asked()).toHaveLength(2);
    expect(sessionNoticesOf(env.store, env.auto.id).map((notice) => notice.message)).toEqual([CLASSIFIER_TEXT]);
    expect(sessionNoticesOf(env.store, env.source.id)).toEqual([]);
    expect(env.store.warnings.stateOf(env.source.id)).toEqual([]);
  });

  it('shows nothing to an open root session whose screen already showed it, and once to one that did not', async () => {
    const env = await setup();
    env.store.warnings.mark({ sessionId: env.auto.id, candidates: [CLASSIFIER_TEXT] });
    env.open.add(env.auto.id);
    env.open.add(env.source.id);

    await env.review('tests live in test/');

    expect(sessionNoticesOf(env.store, env.auto.id)).toEqual([]);
    expect(sessionNoticesOf(env.store, env.source.id).map((notice) => notice.message)).toEqual([CLASSIFIER_TEXT]);
  });
});
