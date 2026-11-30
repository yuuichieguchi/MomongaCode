import { describe, expect, it } from 'vitest';
import type { HooksSettings } from '@momonga/protocol';
import { createFakeClock, createFakeTimers } from '@momonga/testkit';
import { eventStreamResponse } from '../../src/service/event-stream.ts';
import type { EventStreamOptions } from '../../src/service/event-stream.ts';
import { attachBody, startClientsService } from './clients-harness.ts';
import { START_MS, openEventStream, pollFor } from './helpers.ts';

const END_HOOKS: HooksSettings = { SessionEnd: [{ hooks: [{ type: 'command', command: 'end-any.sh' }] }] };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const STOPPING_FRAME = encoder.encode('event: daemon.stopping\ndata: {}\n\n');
const CURRENT_FRAME = encoder.encode('event: daemon.current\ndata: {}\n\n');
const READ_BOUND_MS = 1000;

const OPENING_FRAME = encoder.encode('event: client.attached\ndata: {}\n\n');

const settledWithin = (condition: () => boolean, description: string, boundMs = 2000): Promise<boolean> =>
  pollFor(condition, boundMs, description).then(
    () => true,
    () => false,
  );

describe('§3.3 (c) the holder has ended a client stream from the moment its ending frame is due', () => {
  it('a drain marks the record awaiting when daemon.stopping is due, while the client still holds the stream', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    env.service.beginDraining();
    expect(await stream.nextFrame()).toEqual({ event: 'daemon.stopping', data: '{}' });
    const awaiting = await settledWithin(() => env.stateOf(clientId) === 'awaiting', 'the record awaiting on the drain');
    expect({ awaiting, ended: stream.isEnded(), state: env.stateOf(clientId) }).toEqual({ awaiting: true, ended: false, state: 'awaiting' });
    stream.close();
  });

  it('a drain whose client closes the connection on reading daemon.stopping leaves the record awaiting with no SessionEnd, also after the service closed', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    env.service.beginDraining();
    expect(await stream.nextFrame()).toEqual({ event: 'daemon.stopping', data: '{}' });
    stream.close();
    await stream.ended;
    const left = await settledWithin(() => env.stateOf(clientId) !== 'open', 'the record left open after the client closed');
    expect({ left, state: env.stateOf(clientId), ends: env.rowsOf(session.id, 'SessionEnd') }).toEqual({ left: true, state: 'awaiting', ends: [] });
    await env.closeService();
    expect({ state: env.stateOf(clientId), ends: env.rowsOf(session.id, 'SessionEnd') }).toEqual({ state: 'awaiting', ends: [] });
  });

  it('a drain reaches every held client stream: each record is awaiting and none has a SessionEnd', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const one = await env.createSession();
    const two = await env.createSession();
    const first = await env.attached(attachBody(one.id));
    const second = await env.attached(attachBody(two.id, { kind: 'print', follows: false }));
    env.service.beginDraining();
    expect(await first.stream.nextFrame()).toEqual({ event: 'daemon.stopping', data: '{}' });
    expect(await second.stream.nextFrame()).toEqual({ event: 'daemon.stopping', data: '{}' });
    first.stream.close();
    second.stream.close();
    await Promise.all([first.stream.ended, second.stream.ended]);
    await settledWithin(() => env.stateOf(first.clientId) !== 'open' && env.stateOf(second.clientId) !== 'open', 'both records left open');
    expect({ states: [env.stateOf(first.clientId), env.stateOf(second.clientId)], ends: [...env.rowsOf(one.id, 'SessionEnd'), ...env.rowsOf(two.id, 'SessionEnd')] }).toEqual({ states: ['awaiting', 'awaiting'], ends: [] });
  });

  it('a retiring generation: the client that closes the connection on reading daemon.current leaves the record awaiting with no SessionEnd', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    env.role.set('retiring');
    env.service.applyRole();
    const retiring = env.service.retire({ generation: 2, version: '1.2.4' });
    const frame = await stream.nextFrame().catch(() => undefined);
    stream.close();
    await stream.ended;
    await retiring;
    expect({ frame: frame?.event, state: env.stateOf(clientId), ends: env.rowsOf(session.id, 'SessionEnd') }).toEqual({ frame: 'daemon.current', state: 'awaiting', ends: [] });
  });

  it('a client that goes away by itself, with no ending by the holder, is a client end: closed with SessionEnd other, and a later drain changes nothing', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id));
    stream.close();
    await stream.ended;
    const closed = await settledWithin(() => env.stateOf(clientId) === 'closed', 'the record closed by the client end');
    env.service.beginDraining();
    await env.closeService();
    expect({ closed, state: env.stateOf(clientId), reasons: env.rowsOf(session.id, 'SessionEnd').map((row) => row.payload['reason']) }).toEqual({ closed: true, state: 'closed', reasons: ['other'] });
  });

  it('a session stream gets daemon.stopping on a drain and stays open, as before', async () => {
    const env = await startClientsService({ hooks: END_HOOKS });
    const session = await env.createSession();
    const stream = await openEventStream(env.client, `/v1/sessions/${session.id}/events`);
    expect(stream.status).toBe(200);
    env.service.beginDraining();
    void stream.next().catch(() => undefined);
    const stopped = await settledWithin(() => stream.daemonStopping === 1, 'the session stream told of the stop');
    const ended = await settledWithin(() => stream.ended, 'the session stream ended', 300);
    expect({ stopped, ended }).toEqual({ stopped: true, ended: false });
    stream.close();
  });
});

type HolderEndingOptions = EventStreamOptions & { holderSignals?: readonly AbortSignal[]; onHolderEnded?: () => void };

const emptySource = { read: () => ({ events: [], endsAt: undefined }), cursorOf: () => 0 };

const clientStreamOf = (given: { stopping?: AbortSignal; holder?: AbortSignal; request?: AbortSignal }) => {
  const timers = createFakeTimers(createFakeClock(START_MS));
  const endings: string[] = [];
  const errors: unknown[] = [];
  const options: HolderEndingOptions = {
    source: emptySource,
    cursor: 0,
    watch: () => () => undefined,
    timers,
    keepAliveMs: 15_000,
    signals: given.request === undefined ? [] : [given.request],
    holderSignals: given.holder === undefined ? [] : [given.holder],
    finalFrame: () => CURRENT_FRAME,
    stopping: { signal: given.stopping ?? new AbortController().signal, frame: STOPPING_FRAME },
    onError: (error) => void errors.push(error),
    opening: OPENING_FRAME,
    onHolderEnded: () => void endings.push('holder'),
    onClosed: () => void endings.push('closed'),
  };
  const response = eventStreamResponse(options);
  const reader = response.body!.getReader();
  const read = async (): Promise<string | 'end' | 'pending'> => {
    let delivered: string | 'end' | undefined;
    void reader.read().then((result) => {
      delivered = result.done ? 'end' : decoder.decode(result.value);
    });
    const arrived = await pollFor(() => delivered !== undefined, READ_BOUND_MS, 'the next chunk of the stream').then(
      () => true,
      () => false,
    );
    return arrived && delivered !== undefined ? delivered : 'pending';
  };
  return { endings, errors, read, cancel: () => reader.cancel() };
};

const aborted = (): AbortSignal => {
  const controller = new AbortController();
  controller.abort();
  return controller.signal;
};

describe('§3.3 (c) the stream itself tells its route that the holder ended it', () => {
  it('a stopping notice already aborted when the stream is created: the holder ending is told once, before the client goes away', async () => {
    const stream = clientStreamOf({ stopping: aborted() });
    expect(await stream.read()).toContain('client.attached');
    expect(await stream.read()).toContain('daemon.stopping');
    await stream.cancel();
    expect(stream.endings).toEqual(['holder', 'closed']);
  });

  it('a stopping notice that aborts later: the holder ending is told once when the frame is due', async () => {
    const stopping = new AbortController();
    const stream = clientStreamOf({ stopping: stopping.signal });
    expect(await stream.read()).toContain('client.attached');
    const next = stream.read();
    stopping.abort();
    expect(await next).toContain('daemon.stopping');
    expect(stream.endings).toEqual(['holder']);
    await stream.cancel();
    expect(stream.endings).toEqual(['holder', 'closed']);
  });

  it('a holder signal already aborted when the stream is created: the stream ends with the final frame and the holder ending is told once', async () => {
    const stream = clientStreamOf({ holder: aborted() });
    expect(await stream.read()).toContain('client.attached');
    expect(await stream.read()).toContain('daemon.current');
    expect(await stream.read()).toBe('end');
    expect(stream.endings).toEqual(['holder', 'closed']);
  });

  it('a holder signal after a stopping notice tells the holder ending only once', async () => {
    const stopping = new AbortController();
    const holder = new AbortController();
    const stream = clientStreamOf({ stopping: stopping.signal, holder: holder.signal });
    expect(await stream.read()).toContain('client.attached');
    const next = stream.read();
    stopping.abort();
    expect(await next).toContain('daemon.stopping');
    const last = stream.read();
    holder.abort();
    expect(await last).toContain('daemon.current');
    expect(await stream.read()).toBe('end');
    expect(stream.endings).toEqual(['holder', 'closed']);
  });

  it('the request signal alone ends the stream and tells no holder ending', async () => {
    const request = new AbortController();
    const stream = clientStreamOf({ request: request.signal });
    expect(await stream.read()).toContain('client.attached');
    const next = stream.read();
    request.abort();
    await next;
    expect(stream.endings).toEqual(['closed']);
  });

  it('a client that cancels with no holder ending tells only that it closed', async () => {
    const stream = clientStreamOf({});
    expect(await stream.read()).toContain('client.attached');
    await stream.cancel();
    expect(stream.endings).toEqual(['closed']);
  });
});
