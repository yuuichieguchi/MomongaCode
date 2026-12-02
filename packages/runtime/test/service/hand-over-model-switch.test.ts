import { describe, expect, it } from 'vitest';
import { OTHER_MODEL_ID, expectSchema, startService } from './helpers.ts';
import type { ServiceEnv } from './helpers.ts';

const switchModel = async (env: ServiceEnv, sessionId: string, model: string): Promise<void> => {
  const response = await env.http('PATCH', `/v1/sessions/${sessionId}`, { body: { model } });
  if (response.status !== 200) throw new Error(`the model switch failed with ${response.status}: ${response.text}`);
};

const listedSwitches = async (env: ServiceEnv, sessionId: string): Promise<Array<{ from: string; to: string } | undefined>> => {
  const list = await env.http('GET', `/v1/sessions/${sessionId}/runs`);
  for (const run of list.json.runs) expectSchema('RunView', run);
  return list.json.runs.map((run: { modelSwitch?: { from: string; to: string } }) => run.modelSwitch);
};

const fetchedSwitch = async (env: ServiceEnv, runId: string): Promise<{ from: string; to: string } | undefined> => {
  const run = await env.getRun(runId);
  expectSchema('RunView', run);
  return run.modelSwitch;
};

describe('a root run view carries the model switch made before its prompt (cli-tui.md 6.4 Hand-over line)', () => {
  it('carries the switch to another model of the same provider on the created, fetched and listed view of the next run', async () => {
    const env = await startService();
    const session = await env.createSession();
    const first = await env.createRun(session.id, { input: 'first' });
    await switchModel(env, session.id, OTHER_MODEL_ID);

    const second = await env.createRun(session.id, { input: 'second' });

    const handOver = { from: session.model, to: OTHER_MODEL_ID };
    expectSchema('RunView', second);
    expect(second.modelSwitch).toEqual(handOver);
    expect(await fetchedSwitch(env, second.id)).toEqual(handOver);
    expect(await fetchedSwitch(env, first.id)).toBeUndefined();
    expect(await listedSwitches(env, session.id)).toEqual([undefined, handOver]);
  });

  it('carries nothing for a switch and a switch back, and only the next switch on the run after', async () => {
    const env = await startService();
    const session = await env.createSession();
    await env.createRun(session.id, { input: 'first' });
    await switchModel(env, session.id, OTHER_MODEL_ID);
    await switchModel(env, session.id, session.model);
    const second = await env.createRun(session.id, { input: 'second' });
    await switchModel(env, session.id, OTHER_MODEL_ID);

    const third = await env.createRun(session.id, { input: 'third' });

    expect(second.modelSwitch).toBeUndefined();
    expect(third.modelSwitch).toEqual({ from: session.model, to: OTHER_MODEL_ID });
    expect(await listedSwitches(env, session.id)).toEqual([undefined, undefined, { from: session.model, to: OTHER_MODEL_ID }]);
  });

  it('carries nothing for an effort-only change', async () => {
    const env = await startService();
    const session = await env.createSession();
    await env.createRun(session.id, { input: 'first' });
    expect((await env.http('PATCH', `/v1/sessions/${session.id}`, { body: { effort: 'high' } })).status).toBe(200);
    const second = await env.createRun(session.id, { input: 'second' });
    await switchModel(env, session.id, OTHER_MODEL_ID);

    const third = await env.createRun(session.id, { input: 'third' });

    expect(second.modelSwitch).toBeUndefined();
    expect(third.modelSwitch).toEqual({ from: session.model, to: OTHER_MODEL_ID });
  });

  it('carries nothing on the first run of a session, and counts only the switches after the previous prompt', async () => {
    const env = await startService();
    const session = await env.createSession();
    await switchModel(env, session.id, OTHER_MODEL_ID);
    const first = await env.createRun(session.id, { input: 'first' });
    await switchModel(env, session.id, session.model);

    const second = await env.createRun(session.id, { input: 'second' });

    expect(first.previousRunId).toBeNull();
    expect(first.modelSwitch).toBeUndefined();
    expect(second.modelSwitch).toEqual({ from: OTHER_MODEL_ID, to: session.model });
  });

  it('carries nothing on a run with fresh history, and the next inherit run counts from the fresh run prompt', async () => {
    const env = await startService();
    const session = await env.createSession();
    await env.createRun(session.id, { input: 'first' });
    await switchModel(env, session.id, OTHER_MODEL_ID);
    const fresh = await env.createRun(session.id, { input: 'clear', history: 'fresh' });
    await switchModel(env, session.id, session.model);

    const after = await env.createRun(session.id, { input: 'after' });

    expect(fresh.modelSwitch).toBeUndefined();
    expect(await fetchedSwitch(env, fresh.id)).toBeUndefined();
    expect(after.modelSwitch).toEqual({ from: OTHER_MODEL_ID, to: session.model });
  });

  it('carries a switch made while the previous run was working on the next run', async () => {
    const env = await startService();
    const session = await env.createSession();
    const first = await env.createRun(session.id, { input: 'first' });
    env.claimRun(first.id);
    expect(env.store.getRun(first.id)?.status).toBe('RUNNING');
    await switchModel(env, session.id, OTHER_MODEL_ID);

    const second = await env.createRun(session.id, { input: 'second' });

    expect(second.modelSwitch).toEqual({ from: session.model, to: OTHER_MODEL_ID });
  });

  it('carries the switch on the successor started from a waiting message', async () => {
    const env = await startService();
    const session = await env.createSession();
    const run = await env.createRun(session.id, { input: 'first' });
    const claim = env.claimRun(run.id);
    const added = await env.http('POST', `/v1/sessions/${session.id}/inbox`, { body: { delivery: 'queue', text: 'then this' } });
    expect(added.status).toBe(201);
    await switchModel(env, session.id, OTHER_MODEL_ID);
    expect((await env.http('POST', `/v1/runs/${run.id}/cancel`)).status).toBe(202);
    expect((await env.store.transition(claim, ['CANCELLING'], 'CANCELLED')).kind).toBe('ok');

    const successor = (await env.http('GET', `/v1/runs/${run.id}/successor`)).json.successor;

    expectSchema('RunView', successor);
    expect(successor).toMatchObject({ previousRunId: run.id, history: 'inherit' });
    expect(successor.modelSwitch).toEqual({ from: session.model, to: OTHER_MODEL_ID });
  });
});
