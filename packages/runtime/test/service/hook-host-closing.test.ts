import { describe, expect, it } from 'vitest';
import type { HooksSettings } from '@momonga/protocol';
import type { RuntimeStore } from '@momonga/store';
import { harness } from '../../../store/test/helpers.ts';
import { SWEEP_MS, startClientsService } from './clients-harness.ts';
import type { ClientsEnv } from './clients-harness.ts';
import { mustClaim, newSession, row } from './hook-host-fixtures.ts';
import { pollFor } from './helpers.ts';

const failRun = async (store: RuntimeStore, sessionId: string): Promise<void> => {
  const created = await store.createRunAndEnqueue(sessionId, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {} });
  if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
  const claim = mustClaim(store, 'w1');
  const ended = await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'server_error', message: 'x' } });
  if (ended.kind !== 'ok') throw new Error(`expected FAILED, got ${ended.kind}`);
};

const STOP_FAILURE_HOOKS: HooksSettings = { StopFailure: [{ hooks: [{ type: 'command', command: 'ended.sh' }] }] };

const GENERATION = 1;

const predecessorLeftRunning = () => {
  const earlier = harness({ generation: GENERATION });
  const session = newSession(earlier.store);
  const [left] = earlier.store.hookHost.write(session.id, [row({ kind: 'event', command: 'left.sh' })]).written;
  if (left === undefined) throw new Error('expected the row its predecessor left');
  expect(earlier.store.hookHost.start(left.id, GENERATION)).toMatchObject({ kind: 'started' });
  earlier.store.close();
  return earlier;
};

const lifetimeEnds = async (env: ClientsEnv, lifetime: AbortController, closing: Error, inFlight: () => boolean, description: string): Promise<void> => {
  await pollFor(inFlight, 5000, description);
  lifetime.abort(closing);
  await env.closeService();
};

describe('a hook-host tick of the service when the runtime closes', () => {
  it('reports nothing when its wait for the generations is ended by the lifetime of the process', async () => {
    const lifetime = new AbortController();
    const closing = new Error('the runtime is closing');
    const env = await startClientsService({ lifetime: lifetime.signal, held: ['generations'] });
    await env.sweep(SWEEP_MS);
    await lifetimeEnds(env, lifetime, closing, () => env.waiting.includes('generations'), 'the wait for the generations');
    expect(env.errors).not.toContain(closing);
    expect(env.errors).toEqual([]);
  });

  it('reports nothing when the reap of a gone generation is ended by the lifetime of the process', async () => {
    const lifetime = new AbortController();
    const closing = new Error('the runtime is closing');
    const env = await startClientsService({ generation: 2, notLiveGenerations: [1], lifetime: lifetime.signal, held: ['reap'] });
    await env.sweep(SWEEP_MS);
    await lifetimeEnds(env, lifetime, closing, () => env.waiting.includes('reap 1'), 'the reap of the gone generation');
    expect(env.errors).not.toContain(closing);
    expect(env.errors).toEqual([]);
  });

  it('reports nothing when the reap of the rows its predecessor left running is ended by the lifetime of the process', async () => {
    const lifetime = new AbortController();
    const closing = new Error('the runtime is closing');
    const earlier = predecessorLeftRunning();
    const env = await startClientsService({ generation: GENERATION, dbPath: earlier.dbPath, clock: earlier.clock, lifetime: lifetime.signal, held: ['reap'] });
    await env.sweep(SWEEP_MS);
    await lifetimeEnds(env, lifetime, closing, () => env.waiting.includes(`reap ${GENERATION}`), 'the reap of the rows its predecessor left');
    expect(env.errors).not.toContain(closing);
    expect(env.errors).toEqual([]);
  });

  it('reports nothing when the read of the hook settings for an occurrence is ended by the lifetime of the process', async () => {
    const lifetime = new AbortController();
    const closing = new Error('the runtime is closing');
    const env = await startClientsService({ hooks: STOP_FAILURE_HOOKS, lifetime: lifetime.signal });
    const session = await env.createSession();
    env.hooksHeld.add(session.id);
    await failRun(env.store, session.id);
    await lifetimeEnds(env, lifetime, closing, () => env.hooksWaiting.includes(session.id), 'the hook settings read of the occurrence');
    expect(env.errors).not.toContain(closing);
    expect(env.errors).toEqual([]);
  });

  it('still reports a wait for the generations that fails for another reason', async () => {
    const failure = new Error('the generations could not be read');
    const env = await startClientsService({ generationsFailure: failure });
    await env.sweep(SWEEP_MS);
    await pollFor(() => env.errors.includes(failure), 5000, 'the failed wait for the generations reported');
    expect(new Set(env.errors)).toEqual(new Set([failure]));
  });

  it('still reports a reap of a gone generation that fails for another reason', async () => {
    const failure = new Error('a hook command of the gone generation survived');
    const env = await startClientsService({ generation: 2, notLiveGenerations: [1], reapFailure: failure });
    await env.sweep(SWEEP_MS);
    await pollFor(() => env.errors.includes(failure), 5000, 'the failed reap reported');
    expect(new Set(env.errors)).toEqual(new Set([failure]));
  });

  it('still reports a reap of the rows its predecessor left that fails for another reason', async () => {
    const failure = new Error('a hook command of the earlier process survived');
    const earlier = predecessorLeftRunning();
    const env = await startClientsService({ generation: GENERATION, dbPath: earlier.dbPath, clock: earlier.clock, reapFailure: failure });
    await env.sweep(SWEEP_MS);
    await pollFor(() => env.errors.includes(failure), 5000, 'the failed reap reported');
    expect(new Set(env.errors)).toEqual(new Set([failure]));
  });

  it('still reports a read of the hook settings for an occurrence that fails for another reason', async () => {
    const failure = new Error('the session vanished from the settings cache');
    const env = await startClientsService({ hooks: STOP_FAILURE_HOOKS });
    const session = await env.createSession();
    env.hooksFailures.set(session.id, failure);
    await failRun(env.store, session.id);
    await pollFor(() => env.errors.includes(failure), 5000, 'the failed hook settings read reported');
    expect(new Set(env.errors)).toEqual(new Set([failure]));
  });
});
