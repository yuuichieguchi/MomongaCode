import { describe, expect, it } from 'vitest';
import type { HooksSettings } from '@momonga/protocol';
import { READY_BOUND_MS, SWEEP_MS, attachBody, expectAccepted, startClientsService } from './clients-harness.ts';
import { pollFor } from './helpers.ts';

const END_HOOKS: HooksSettings = { SessionEnd: [{ hooks: [{ type: 'command', command: 'end-any.sh' }] }] };

const stopWith = async (count: number) => {
  const lifetime = new AbortController();
  const closing = new Error('the runtime is closing');
  const env = await startClientsService({ lifetime: lifetime.signal, held: ['generations'] });
  const session = await env.createSession();
  const clients = [];
  for (let index = 0; index < count; index += 1) clients.push(await env.attached(attachBody(session.id, { values: { SURFACE_ID: `surface-${index}` } })));
  env.service.beginDraining();
  for (const { stream } of clients) {
    expect(await stream.nextFrame()).toEqual({ event: 'daemon.stopping', data: '{}' });
    stream.close();
    await stream.ended;
  }
  for (const { clientId } of clients) await env.waitForState(clientId, 'awaiting', 'the record awaiting after the stopping notice');
  lifetime.abort(closing);
  await env.closeService();
  return { env, closing, states: clients.map(({ clientId }) => env.stateOf(clientId)) };
};

const withHeldHooks = async () => {
  const lifetime = new AbortController();
  const closing = new Error('the runtime is closing');
  const env = await startClientsService({ hooks: END_HOOKS, lifetime: lifetime.signal });
  const session = await env.createSession();
  const hookReadWaiting = () => pollFor(() => env.hooksWaiting.includes(session.id), 5000, 'the hook settings read waiting on the lifetime');
  return { env, session, lifetime, closing, hookReadWaiting };
};

describe('a daemon stop with terminal UIs attached', () => {
  it('reports no error of the service for one attached client and leaves its record awaiting', async () => {
    const { env, closing, states } = await stopWith(1);
    expect({ closingReports: env.errors.filter((error) => error === closing).length, errors: env.errors, states }).toEqual({ closingReports: 0, errors: [], states: ['awaiting'] });
  });

  it('reports no error of the service for two attached clients and leaves both records awaiting', async () => {
    const { env, closing, states } = await stopWith(2);
    expect({ closingReports: env.errors.filter((error) => error === closing).length, errors: env.errors, states }).toEqual({ closingReports: 0, errors: [], states: ['awaiting', 'awaiting'] });
  });
});

describe('a client request whose hook settings read is ended by the lifetime of the process', () => {
  it('reports nothing when a client ends its stream and the read of its SessionEnd hooks is ended by the lifetime', async () => {
    const { env, session, lifetime, closing, hookReadWaiting } = await withHeldHooks();
    const { stream } = await env.attached(attachBody(session.id));
    env.hooksHeld.add(session.id);
    stream.close();
    await stream.ended;
    await hookReadWaiting();
    lifetime.abort(closing);
    await env.closeService();
    expect(env.errors).not.toContain(closing);
  });

  it('reports nothing when a detach waits on the read of its SessionEnd hooks and the lifetime ends it', async () => {
    const { env, session, lifetime, closing, hookReadWaiting } = await withHeldHooks();
    const { clientId } = await env.attached(attachBody(session.id));
    env.hooksHeld.add(session.id);
    const answered = env.detach(clientId, 'prompt_input_exit').catch(() => undefined);
    await hookReadWaiting();
    lifetime.abort(closing);
    await answered;
    await env.closeService();
    expect(env.errors).not.toContain(closing);
  });

  it('reports nothing when an attach waits on the read of its SessionStart hooks and the lifetime ends it', async () => {
    const { env, session, lifetime, closing, hookReadWaiting } = await withHeldHooks();
    env.hooksHeld.add(session.id);
    const opened = env.openClient(attachBody(session.id)).catch(() => undefined);
    await hookReadWaiting();
    lifetime.abort(closing);
    await opened;
    await env.closeService();
    expect(env.errors).not.toContain(closing);
  });

  it('reports nothing when the sweep of an expired record waits on the read of its SessionEnd hooks and the lifetime ends it', async () => {
    const lifetime = new AbortController();
    const closing = new Error('the runtime is closing');
    const env = await startClientsService({ hooks: END_HOOKS, sweepIntervalMs: 10 * READY_BOUND_MS, lifetime: lifetime.signal });
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    expectAccepted(await env.announceMove(clientId));
    stream.close();
    await env.waitForState(clientId, 'awaiting', 'the moved record awaiting');
    env.hooksHeld.add(session.id);
    env.clock.advance(READY_BOUND_MS + SWEEP_MS);
    await env.sweep(10 * READY_BOUND_MS);
    await pollFor(() => env.hooksWaiting.includes(session.id), 5000, 'the sweep waiting on the hook settings read');
    lifetime.abort(closing);
    await env.closeService();
    expect(env.errors).not.toContain(closing);
    expect(env.stateOf(clientId)).toBe('awaiting');
  });

  it('still reports a detach whose hook settings read fails for another reason', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id));
    const failure = new Error('the session vanished from the settings cache');
    env.hooksFailures.set(session.id, failure);
    await env.detach(clientId, 'prompt_input_exit');
    expect(env.errors).toContain(failure);
  });
});
