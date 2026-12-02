import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_VERIFICATION_MANIFESTS } from '@momonga/config';
import { MODEL_REASONING_UNDECLARED_CODE } from '@momonga/protocol';
import type { RunEventPayload } from '@momonga/protocol';
import { createFakeTimers, NEVER_CANCELLED } from '@momonga/testkit';
import type { RuntimeStore } from '@momonga/store';
import { enqueue, harness, makeStoreDir, newSession } from '../../../store/test/helpers.ts';
import { createFakeGateway } from '../worker/fake-gateway.ts';
import { capabilitiesFor } from '../worker/harness.ts';
import { withInProcessFacts } from './in-process-facts.ts';
import { textStep } from '../worker/scripts.ts';
import { checked, exported, fileTool, finishClaimed } from './reflection-fixture.ts';

type Reflector = { runOne(signal: AbortSignal): Promise<'idle' | 'busy' | 'ran'> };

const SIGNAL = new AbortController().signal;
const SHA = 'a'.repeat(64);
const REPLY = JSON.stringify({ candidates: [] });
const REFLECTION_MODEL = 'cheap';
const REFLECTION_TEXT = '/home/u/.momonga/settings.json: models.connections[0].models[1]: capabilities.reasoning is not declared; declare its thinking form';
const DECOY_TEXT = '/home/u/.momonga/settings.json: models.connections[9].models[9]: capabilities.reasoning is not declared; declare its thinking form';

const pinsWith = (roles: Record<string, string>): Record<string, unknown> => ({
  model: 'fm',
  systemPromptDigest: 'system-prompt-digest',
  toolSetDigest: 'tool-set-digest',
  capabilities: { contextWindow: 100_000, maxOutputTokens: 4096, parallelToolCalls: false, streaming: true, tokenCounting: 'exact', toolCalling: 'native' },
  roles,
});

const sessionNoticesOf = (store: RuntimeStore, sessionId: string) =>
  store
    .readSessionEvents(sessionId, 0, 10_000)
    .filter((event) => !('runId' in event) || event.runId === null)
    .flatMap((event) => (event.type === 'notice' ? [{ level: event.level, code: event.code, message: event.message }] : []));

const runModelWarningsOf = (store: RuntimeStore, runId: string): string[] =>
  store.readRunEvents(runId, 0, 10_000).flatMap((event) => (event.type === 'notice' && event.code === MODEL_REASONING_UNDECLARED_CODE ? [event.message] : []));

const setup = async () => {
  const opened = harness();
  const { clock } = opened;
  const store = withInProcessFacts(opened.store, opened.dbPath);
  const project = makeStoreDir();
  await store.trust.setAsked(project, 'trusted', NEVER_CANCELLED);
  const session = newSession(store, project);
  const gateway = createFakeGateway(capabilitiesFor(100_000, { structuredOutput: 'json_schema' }));
  gateway.capabilitiesByModel[REFLECTION_MODEL] = capabilitiesFor(100_000, { structuredOutput: 'json_schema' });
  const notices: { value: ReadonlyMap<string, string> } = { value: new Map([[REFLECTION_MODEL, REFLECTION_TEXT], ['primary', DECOY_TEXT]]) };
  const open = new Set<string>();
  const settings = {
    trusted: async (target: { cwd: string }) => (await store.trust.decisionAsked(target.cwd, NEVER_CANCELLED)).decision === 'trusted',
    verification: async () => ({ commands: ['npm test'], conditions: ['npm test'], manifests: [...DEFAULT_VERIFICATION_MANIFESTS] }),
    memory: async () => ({ reflection: { enabled: true }, forgetAfterDays: 90 }),
    modelReasoningNotices: async () => notices.value,
  };
  const reflector = (): Reflector =>
    exported<(options: unknown) => Reflector>('createReflector')({
      store,
      gateway,
      settings,
      clock,
      isIdle: () => true,
      openSessionIds: () => [...open],
      evidenceRun: () => async () => ({ exitCode: null }),
      maxAttempts: 3,
      attemptTimeoutMs: 600_000,
      timers: createFakeTimers(clock),
      random: () => 0.5,
    });
  const verified: RunEventPayload[] = [...fileTool('w1', 'Write', { path: path.join(project, 'src/a.ts'), sha256: SHA, access: 'write' }), ...checked('npm test', 0, 'ok')];
  const reflectedRun = async () => {
    const run = await enqueue(store, session.id, 'fix the bug');
    await finishClaimed(store, verified, 'COMPLETED', pinsWith({ reflection: REFLECTION_MODEL }));
    gateway.script.push(textStep(REPLY));
    expect(await reflector().runOne(SIGNAL)).toBe('ran');
    return run;
  };
  return { store, gateway, notices, open, session, reflectedRun };
};

describe('reflection with an undeclared reflection model (design 3.7, a request with no live run)', () => {
  it('shows the model once as a session notice of the open root session, keyed by the canon name it sends, and adds nothing to the ended run', async () => {
    const env = await setup();
    env.open.add(env.session.id);

    const run = await env.reflectedRun();

    expect(env.gateway.streams.map((stream) => stream.body.model)).toEqual([REFLECTION_MODEL]);
    expect(sessionNoticesOf(env.store, env.session.id)).toEqual([{ level: 'warning', code: MODEL_REASONING_UNDECLARED_CODE, message: REFLECTION_TEXT }]);
    expect(runModelWarningsOf(env.store, run.id)).toEqual([]);
    expect(env.store.warnings.stateOf(env.session.id)).toEqual([REFLECTION_TEXT]);
  });

  it('shows nothing for a second reflection on the same screen', async () => {
    const env = await setup();
    env.open.add(env.session.id);

    await env.reflectedRun();
    await env.reflectedRun();

    expect(env.gateway.streams.map((stream) => stream.body.model)).toEqual([REFLECTION_MODEL, REFLECTION_MODEL]);
    expect(sessionNoticesOf(env.store, env.session.id).map((notice) => notice.message)).toEqual([REFLECTION_TEXT]);
  });

  it('writes nothing while the root session is not open, and shows it once the session is open', async () => {
    const env = await setup();

    const unwatched = await env.reflectedRun();
    const stateWhileClosed = env.store.warnings.stateOf(env.session.id);
    const noticesWhileClosed = sessionNoticesOf(env.store, env.session.id);
    env.open.add(env.session.id);
    await env.reflectedRun();

    expect(stateWhileClosed).toEqual([]);
    expect(noticesWhileClosed).toEqual([]);
    expect(runModelWarningsOf(env.store, unwatched.id)).toEqual([]);
    expect(sessionNoticesOf(env.store, env.session.id).map((notice) => notice.message)).toEqual([REFLECTION_TEXT]);
  });

  it('shows nothing for a declared reflection model, and the undeclared one once it becomes undeclared', async () => {
    const env = await setup();
    env.open.add(env.session.id);
    env.notices.value = new Map();

    await env.reflectedRun();
    const whileDeclared = sessionNoticesOf(env.store, env.session.id);
    env.notices.value = new Map([[REFLECTION_MODEL, REFLECTION_TEXT]]);
    await env.reflectedRun();

    expect(whileDeclared).toEqual([]);
    expect(sessionNoticesOf(env.store, env.session.id).map((notice) => notice.message)).toEqual([REFLECTION_TEXT]);
  });
});
