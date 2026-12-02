import { describe, expect, it } from 'vitest';
import { MODEL_REASONING_UNDECLARED_CODE } from '@momonga/protocol';
import { usageOf } from '@momonga/testkit';
import { createFakeGateway } from '../worker/fake-gateway.ts';
import type { FakeGateway } from '../worker/fake-gateway.ts';
import { capabilitiesFor } from '../worker/harness.ts';
import { textStep } from '../worker/scripts.ts';
import { MODEL_ID, attachWorkerKit, startService } from './helpers.ts';
import type { ServiceEnv, WorkerKit } from './helpers.ts';

const MODEL_TEXT = '/home/u/.momonga/settings.json: models.connections[0].models[0]: capabilities.reasoning is not declared; declare its thinking form';
const DECOY_TEXT = '/home/u/.momonga/settings.json: models.connections[9].models[9]: capabilities.reasoning is not declared; declare its thinking form';
const USAGE = usageOf(400, 10);

type World = { env: ServiceEnv; kit: WorkerKit; gateway: FakeGateway; notices: { value: ReadonlyMap<string, string> } };

const worldOf = async (): Promise<World> => {
  const gateway = createFakeGateway(capabilitiesFor(100_000));
  const notices: { value: ReadonlyMap<string, string> } = { value: new Map([[MODEL_ID, MODEL_TEXT], ['primary', DECOY_TEXT]]) };
  const env = await startService({ gateway, modelReasoningNotices: async () => notices.value });
  const kit = attachWorkerKit(env, gateway);
  return { env, kit, gateway, notices };
};

const endedRun = async (world: World, sessionId: string, input: string) => {
  world.gateway.script.push(textStep('Fixed the test.', { usage: USAGE }));
  const run = await world.env.createRun(sessionId, { input });
  await world.kit.runOnce(world.kit.worker());
  const ended = await world.env.getRun(run.id);
  expect(ended.status).toBe('COMPLETED');
  return ended;
};

const suggested = async (world: World, sessionId: string, runId: string): Promise<void> => {
  world.gateway.script.push(textStep('run the tests', { usage: USAGE }));
  const response = await world.env.http('POST', `/v1/sessions/${sessionId}/suggestion`, { body: { runId } });
  expect(response.json).toEqual({ suggestion: 'run the tests' });
};

const opened = async (world: World, sessionId: string) => world.env.stream(`/v1/sessions/${sessionId}/events`, { idField: 'id', headers: { 'last-event-id': '0' } });

const sessionNoticesOf = (world: World, sessionId: string) =>
  world.env.store
    .readSessionEvents(sessionId, 0, 10_000)
    .filter((event) => !('runId' in event) || event.runId === null)
    .flatMap((event) => (event.type === 'notice' ? [{ level: event.level, code: event.code, message: event.message }] : []));

const runModelWarningsOf = (world: World, runId: string): string[] =>
  world.env.ofType(runId, 'notice').flatMap((notice) => (notice.code === MODEL_REASONING_UNDECLARED_CODE ? [notice.message] : []));

const suggestionModels = (world: World) => world.gateway.streams.filter((stream) => stream.role === 'suggestion').map((stream) => stream.body.model);

describe('the next-prompt suggestion with an undeclared model (design 3.7, a request with no live run)', () => {
  it('shows the model once as a session notice of the open session, keyed by the canon name it sends, and adds nothing to the ended run', async () => {
    const world = await worldOf();
    const session = await world.env.createSession();
    const run = await endedRun(world, session.id, 'fix the failing test');
    const stream = await opened(world, session.id);

    await suggested(world, session.id, run.id);
    stream.close();

    expect(suggestionModels(world)).toEqual([MODEL_ID]);
    expect(sessionNoticesOf(world, session.id)).toEqual([{ level: 'warning', code: MODEL_REASONING_UNDECLARED_CODE, message: MODEL_TEXT }]);
    expect(runModelWarningsOf(world, run.id)).toEqual([]);
    expect(world.env.store.warnings.stateOf(session.id)).toEqual([MODEL_TEXT]);
  });

  it('shows nothing for a second suggestion on the same screen', async () => {
    const world = await worldOf();
    const session = await world.env.createSession();
    const run = await endedRun(world, session.id, 'fix the failing test');
    const stream = await opened(world, session.id);
    await suggested(world, session.id, run.id);

    await suggested(world, session.id, run.id);
    stream.close();

    expect(suggestionModels(world)).toEqual([MODEL_ID, MODEL_ID]);
    expect(sessionNoticesOf(world, session.id).map((notice) => notice.message)).toEqual([MODEL_TEXT]);
  });

  it('writes nothing while no screen has the session open, and shows it once a screen opens it', async () => {
    const world = await worldOf();
    const session = await world.env.createSession();
    const run = await endedRun(world, session.id, 'fix the failing test');

    await suggested(world, session.id, run.id);
    const stateWhileClosed = world.env.store.warnings.stateOf(session.id);
    const noticesWhileClosed = sessionNoticesOf(world, session.id);
    const stream = await opened(world, session.id);
    await suggested(world, session.id, run.id);
    stream.close();

    expect(suggestionModels(world)).toEqual([MODEL_ID, MODEL_ID]);
    expect(stateWhileClosed).toEqual([]);
    expect(noticesWhileClosed).toEqual([]);
    expect(sessionNoticesOf(world, session.id).map((notice) => notice.message)).toEqual([MODEL_TEXT]);
  });
});
