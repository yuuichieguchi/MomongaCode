import { describe, expect, it } from 'vitest';
import { decodeSse, SSE_EVENT_MAX_BYTES } from '@momonga/foundation';
import { afterMicrotasks, fixtureCompactionItem } from '@momonga/testkit';
import { MAX_PAGE_BYTES, coalesceDeltaEvents } from '../../src/service/event-stream.ts';
import { LEASE_MS, START_MS, expectError, openStore, startService, pollFor } from './helpers.ts';
import type { ServiceEnv, StreamEvent } from './helpers.ts';

const range = (from: number, to: number): number[] => Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => from + index);

const seqsOf = (events: readonly StreamEvent[]): number[] => events.map((event) => event.seq as number);

const runningRunWithNotices = async (env: ServiceEnv, count: number) => {
  const session = await env.createSession();
  const run = await env.createRun(session.id);
  const claim = env.claimRun(run.id);
  env.append(claim, env.notices(count));
  const current = await env.getRun(run.id);
  return { session, run, claim, lastSeq: current.lastSeq as number };
};

describe('run stream cursor', () => {
  it('delivers k+1..end exactly once from Last-Event-ID', async () => {
    const env = await startService();
    const { run, claim, lastSeq } = await runningRunWithNotices(env, 6);
    const k = lastSeq - 4;

    const stream = await env.stream(`/v1/runs/${run.id}/events`, { headers: { 'last-event-id': String(k) } });
    expect(stream.status).toBe(200);
    expect(stream.headers['content-type']).toMatch(/^text\/event-stream/);
    const delivered = await stream.until((event) => event.seq === lastSeq);
    expect(seqsOf(delivered)).toEqual(range(k + 1, lastSeq));

    env.append(claim, env.notices(1, 'later'));
    const next = await stream.next();
    expect(next).toMatchObject({ seq: lastSeq + 1, type: 'notice', message: 'later1' });
    expect(seqsOf(stream.events)).toEqual(range(k + 1, lastSeq + 1));
  });

  it('prefers Last-Event-ID over ?after=', async () => {
    const env = await startService();
    const { run, lastSeq } = await runningRunWithNotices(env, 5);
    const stream = await env.stream(`/v1/runs/${run.id}/events?after=1`, { headers: { 'last-event-id': String(lastSeq - 1) } });
    const delivered = await stream.until((event) => event.seq === lastSeq);
    expect(seqsOf(delivered)).toEqual([lastSeq]);
  });

  it('uses ?after= when the header is absent and 0 when neither is given', async () => {
    const env = await startService();
    const { run, lastSeq } = await runningRunWithNotices(env, 3);
    const after = await env.stream(`/v1/runs/${run.id}/events?after=2`);
    expect(seqsOf(await after.until((event) => event.seq === lastSeq))).toEqual(range(3, lastSeq));
    const fromStart = await env.stream(`/v1/runs/${run.id}/events`);
    expect(seqsOf(await fromStart.until((event) => event.seq === lastSeq))).toEqual(range(1, lastSeq));
  });

  it.each(['abc', '-1', '1.5', '', '1e2'])('rejects the cursor %j with 400', async (cursor) => {
    const env = await startService();
    const { run } = await runningRunWithNotices(env, 2);
    const viaQuery = await env.stream(`/v1/runs/${run.id}/events?after=${encodeURIComponent(cursor)}`);
    expect(viaQuery.status).toBe(400);
    expect((viaQuery as unknown as { json: unknown }).json).toMatchObject({ error: { code: 'invalid_request' } });
    if (cursor !== '') {
      const viaHeader = await env.stream(`/v1/runs/${run.id}/events`, { headers: { 'last-event-id': cursor } });
      expect(viaHeader.status).toBe(400);
    }
  });

  it('rejects a cursor above lastSeq with 400', async () => {
    const env = await startService();
    const { run, lastSeq } = await runningRunWithNotices(env, 2);
    expect((await env.stream(`/v1/runs/${run.id}/events?after=${lastSeq + 1}`)).status).toBe(400);
    expect((await env.stream(`/v1/runs/${run.id}/events`, { headers: { 'last-event-id': String(lastSeq + 1) } })).status).toBe(400);
    expect((await env.stream(`/v1/runs/${run.id}/events?after=${lastSeq}`)).status).toBe(200);
  });

  it('answers an unknown run with 404 before streaming', async () => {
    const env = await startService();
    const stream = await env.stream('/v1/runs/run_missing/events');
    expect(stream.status).toBe(404);
    expect((stream as unknown as { json: unknown }).json).toMatchObject({ error: { type: 'not_found', code: 'not_found' } });
  });
});

describe('run stream under concurrent writes', () => {
  it('delivers every seq exactly once and in order to subscribers at several cursors while 500 events are appended', async () => {
    const env = await startService();
    const { run, claim, lastSeq: initial } = await runningRunWithNotices(env, 3);
    const early = await env.stream(`/v1/runs/${run.id}/events`);
    const atEnd = await env.stream(`/v1/runs/${run.id}/events?after=${initial}`);
    const lateCursors: number[] = [];
    const late: Awaited<ReturnType<typeof env.stream>>[] = [];

    for (let batch = 0; batch < 50; batch += 1) {
      env.append(claim, env.notices(10, `b${batch}-`));
      if (batch === 20) {
        const cursor = (await env.getRun(run.id)).lastSeq as number;
        lateCursors.push(cursor - 7);
        late.push(await env.stream(`/v1/runs/${run.id}/events`, { headers: { 'last-event-id': String(cursor - 7) } }));
      }
      await afterMicrotasks();
    }
    const transition = await env.store.transition(claim, ['RUNNING'], 'COMPLETED');
    expect(transition.kind).toBe('ok');
    const finalSeq = (await env.getRun(run.id)).lastSeq as number;
    expect(finalSeq).toBeGreaterThanOrEqual(initial + 501);

    const lateStream = late[0];
    const lateCursor = lateCursors[0];
    if (lateStream === undefined || lateCursor === undefined) throw new Error('late subscriber missing');
    expect(seqsOf(await early.toEnd())).toEqual(range(1, finalSeq));
    expect(seqsOf(await atEnd.toEnd())).toEqual(range(initial + 1, finalSeq));
    expect(seqsOf(await lateStream.toEnd())).toEqual(range(lateCursor + 1, finalSeq));
  });
});

describe('run stream termination', () => {
  it('ends after a normal terminal status', async () => {
    const env = await startService();
    const { run, claim, lastSeq } = await runningRunWithNotices(env, 2);
    const stream = await env.stream(`/v1/runs/${run.id}/events?after=${lastSeq}`);
    await pollFor(() => env.notifier.subscriberCount() === 1, 5000, 'the subscriber to register');

    expect((await env.store.transition(claim, ['RUNNING'], 'COMPLETED')).kind).toBe('ok');

    const rest = await stream.toEnd();
    expect(rest.at(-1)).toMatchObject({ type: 'run.status', to: 'COMPLETED' });
    expect(seqsOf(rest)).toEqual(range(lastSeq + 1, (await env.getRun(run.id)).lastSeq));
    await pollFor(() => env.notifier.subscriberCount() === 0, 5000, 'the subscriber to unregister');
  });

  it('ends after a dead letter appended by the dead-letter sweep', async () => {
    const env = await startService({ maxAttempts: 1 });
    const session = await env.createSession();
    const run = await env.createRun(session.id);
    env.claimRun(run.id, 'doomed-worker');
    const before = await env.getRun(run.id);
    const stream = await env.stream(`/v1/runs/${run.id}/events?after=${before.lastSeq}`);
    await pollFor(() => env.notifier.subscriberCount() === 1, 5000, 'the subscriber to register');

    env.clock.advance(LEASE_MS + 1);
    expect(env.store.claim('next-worker')).toBeNull();
    expect(await env.store.deadLetterExhausted(() => undefined)).toEqual([run.id]);

    const after = await env.getRun(run.id);
    expect(['FAILED', 'STOPPED']).toContain(after.status);
    const rest = await stream.toEnd();
    expect(rest.at(-1)).toMatchObject({ type: 'run.status', to: after.status });
    expect(seqsOf(rest)).toEqual(range(before.lastSeq + 1, after.lastSeq));
  });

  it('ends immediately when the cursor is already at the end of a terminal run', async () => {
    const env = await startService();
    const session = await env.createSession();
    const run = await env.createRun(session.id);
    await env.http('POST', `/v1/runs/${run.id}/cancel`);
    expect(await env.store.finishCancelled(() => undefined)).toEqual([run.id]);
    const terminal = await env.getRun(run.id);
    expect(terminal.status).toBe('CANCELLED');

    const atEnd = await env.stream(`/v1/runs/${run.id}/events?after=${terminal.lastSeq}`);
    expect(atEnd.status).toBe(200);
    expect(await atEnd.toEnd()).toEqual([]);

    const fromStart = await env.stream(`/v1/runs/${run.id}/events`);
    expect(seqsOf(await fromStart.toEnd())).toEqual(range(1, terminal.lastSeq));
  });
});

describe('run stream liveness', () => {
  it('sends a keep-alive comment every keepAliveMs while idle', async () => {
    const env = await startService({ fakeTimers: true, keepAliveMs: 15_000 });
    const timers = env.timers;
    if (timers === undefined) throw new Error('fake timers missing');
    const { run, lastSeq } = await runningRunWithNotices(env, 1);
    const stream = await env.stream(`/v1/runs/${run.id}/events?after=${lastSeq}`);
    await pollFor(() => env.notifier.subscriberCount() === 1, 5000, 'the subscriber to register');
    await pollFor(() => timers.pending().some((timer) => timer.delayMs === 15_000), 5000, 'the keep-alive timer');

    await timers.advanceAsync(15_000);
    expect(await stream.nextComment()).toBe('keep-alive');
    await pollFor(() => timers.pending().some((timer) => timer.delayMs === 15_000), 5000, 'the next keep-alive timer');
    await timers.advanceAsync(15_000);
    expect(await stream.nextComment()).toBe('keep-alive');
    expect(stream.events).toEqual([]);
  });

  it('returns subscriberCount to 0 after the client disconnects', async () => {
    const env = await startService();
    const { run, lastSeq } = await runningRunWithNotices(env, 1);
    const first = await env.stream(`/v1/runs/${run.id}/events?after=${lastSeq}`);
    const second = await env.stream(`/v1/runs/${run.id}/events?after=${lastSeq}`);
    await pollFor(() => env.notifier.subscriberCount() === 2, 5000, 'two subscribers');

    first.close();
    await pollFor(() => env.notifier.subscriberCount() === 1, 5000, 'one subscriber after the first disconnect');
    second.close();
    await pollFor(() => env.notifier.subscriberCount() === 0, 5000, 'no subscribers');
  });

  it('delivers events written through a second store connection via the data_version fallback', async () => {
    const env = await startService({ dataVersionPollMs: 20 });
    const session = await env.createSession();
    const run = await env.createRun(session.id);
    const initial = await env.getRun(run.id);
    const stream = await env.stream(`/v1/runs/${run.id}/events?after=${initial.lastSeq}`);
    await pollFor(() => env.notifier.subscriberCount() === 1, 5000, 'the subscriber to register');

    const second = openStore(env.layout.dbPath, env.clock);
    const claim = second.claim('remote-worker');
    if (claim === null) throw new Error('remote worker could not claim');
    expect(second.append(claim, [{ type: 'notice', level: 'info', message: 'from afar' }]).kind).toBe('ok');

    const seen = await stream.until((event) => event.type === 'notice');
    expect(seen.at(-1)).toMatchObject({ type: 'notice', message: 'from afar', runId: run.id });
  });
});

describe('run stream projection', () => {
  it('omits lease tokens and reduces model.requested, run.started, context.compacted and instructions.loaded', async () => {
    const env = await startService();
    const session = await env.createSession();
    const run = await env.createRun(session.id);
    const claim = env.claimRun(run.id);
    const digest = 'd'.repeat(64);
    env.append(claim, [
      { type: 'run.started', attempt: 1, now: START_MS, pins: { gateway: 'pinned-secret-pin' } },
      { type: 'instructions.loaded', path: '/p/AGENTS.md', content: 'private instruction text' },
      { type: 'model.requested', step: 1, attempt: 1, digest, body: { input: 'private model body' } },
      { type: 'notice', level: 'warning', message: 'passed through' },
    ]);
    const lastSeq = (await env.getRun(run.id)).lastSeq as number;

    const stream = await env.stream(`/v1/runs/${run.id}/events`);
    const frames = await stream.until((event) => event.seq === lastSeq);

    for (const frame of frames) {
      expect(frame).not.toHaveProperty('leaseToken');
      expect(frame).toMatchObject({ runId: run.id, sessionId: session.id, id: expect.any(Number), seq: expect.any(Number), createdAt: expect.any(Number) });
    }
    const keysOf = (event: StreamEvent | undefined): string[] => Object.keys(event ?? {}).filter((key) => !['id', 'runId', 'sessionId', 'seq', 'createdAt', 'type', 'step'].includes(key)).sort();
    const modelRequested = frames.find((event) => event.type === 'model.requested');
    expect(modelRequested).toMatchObject({ step: 1, attempt: 1, digest });
    expect(keysOf(modelRequested)).toEqual(['attempt', 'digest']);
    const started = frames.filter((event) => event.type === 'run.started');
    expect(started.length).toBeGreaterThan(0);
    for (const event of started) expect(keysOf(event)).toEqual(['attempt']);
    const instructions = frames.find((event) => event.type === 'instructions.loaded');
    expect(keysOf(instructions)).toEqual(['path']);
    expect(instructions).toMatchObject({ path: '/p/AGENTS.md' });
    expect(frames.find((event) => event.type === 'notice' && event.message === 'passed through')).toMatchObject({ level: 'warning' });
    const serialized = JSON.stringify(frames);
    for (const secret of ['pinned-secret-pin', 'private instruction text', 'private model body']) expect(serialized).not.toContain(secret);
  });

  it('reduces context.compacted to its summary and replacedThroughSeq', async () => {
    const env = await startService();
    const session = await env.createSession();
    const run = await env.createRun(session.id);
    const claim = env.claimRun(run.id);
    env.append(claim, env.notices(2));
    const through = (await env.getRun(run.id)).lastSeq as number;
    env.append(claim, [
      { type: 'context.compacted', item: fixtureCompactionItem('cmp_1', 'earlier work summarized'), summary: 'earlier work summarized', replacedThroughSeq: through },
    ]);
    const lastSeq = (await env.getRun(run.id)).lastSeq as number;
    const stream = await env.stream(`/v1/runs/${run.id}/events?after=${through}`);
    const frames = await stream.until((event) => event.seq === lastSeq);
    const compacted = frames.find((event) => event.type === 'context.compacted');
    expect(compacted).toMatchObject({ summary: 'earlier work summarized', replacedThroughSeq: through });
    expect(compacted).not.toHaveProperty('item');
    expect(JSON.stringify(frames)).not.toContain(fixtureCompactionItem('cmp_1', 'earlier work summarized').encrypted_content);
  });
});

describe('delta coalescing (?coalesce=deltas)', () => {
  const readSseFrames = async (
    env: ServiceEnv,
    path: string,
    headers: Record<string, string> = {},
  ): Promise<Array<{ id: string | undefined; event: string | undefined; data: StreamEvent }>> => {
    const response = await env.client.request({ method: 'GET', path, headers: { accept: 'text/event-stream', ...headers } });
    expect(response.status).toBe(200);
    const received: Array<{ id: string | undefined; event: string | undefined; data: StreamEvent }> = [];
    for await (const frame of decodeSse(response.body, { maxEventBytes: SSE_EVENT_MAX_BYTES })) {
      received.push({ id: frame.id, event: frame.event, data: JSON.parse(frame.data) as StreamEvent });
    }
    return received;
  };

  it('coalesces adjacent matching message and thought deltas, preserves first seq/createdAt, uses last seq as SSE id, and supports Last-Event-ID reconnect', async () => {
    const env = await startService();
    const session = await env.createSession();
    const run = await env.createRun(session.id);
    const claim = env.claimRun(run.id);
    env.append(claim, [
      { type: 'run.started', attempt: 1, now: START_MS, pins: {} },
      { type: 'agent.thought.delta', step: 1, attempt: 1, itemId: 't1', text: 'plan ' },
      { type: 'agent.thought.delta', step: 1, attempt: 1, itemId: 't1', text: 'step' },
      { type: 'agent.message.delta', step: 1, attempt: 1, itemId: 'm1', text: 'Hello ' },
      { type: 'agent.message.delta', step: 1, attempt: 1, itemId: 'm1', text: 'world' },
      // Different itemId does not coalesce
      { type: 'agent.message.delta', step: 1, attempt: 1, itemId: 'm2', text: 'Next' },
      // Different attempt does not coalesce
      { type: 'agent.message.delta', step: 1, attempt: 2, itemId: 'm2', text: 'Retry' },
      // Non-delta separates deltas
      { type: 'notice', level: 'info', message: 'mid' },
      { type: 'agent.message.delta', step: 1, attempt: 2, itemId: 'm2', text: 'After' },
    ]);
    await env.store.transition(claim, ['RUNNING'], 'COMPLETED');

    const plain = await (await env.stream(`/v1/runs/${run.id}/events`)).toEnd();
    const firstThought = plain.find((e) => e.type === 'agent.thought.delta')!;
    const secondThought = plain.filter((e) => e.type === 'agent.thought.delta')[1]!;
    const m1First = plain.find((e) => e.type === 'agent.message.delta' && e['itemId'] === 'm1')!;
    const m1Second = plain.filter((e) => e.type === 'agent.message.delta' && e['itemId'] === 'm1')[1]!;

    const frames = await readSseFrames(env, `/v1/runs/${run.id}/events?coalesce=deltas`);
    const thoughtFrames = frames.filter((f) => f.data.type === 'agent.thought.delta');
    expect(thoughtFrames).toHaveLength(1);
    expect(thoughtFrames[0]!.id).toBe(String(secondThought.seq));
    expect(thoughtFrames[0]!.data.seq).toBe(firstThought.seq);
    expect(thoughtFrames[0]!.data.createdAt).toBe(firstThought.createdAt);
    expect(thoughtFrames[0]!.data['text']).toBe('plan step');

    const m1Frames = frames.filter((f) => f.data.type === 'agent.message.delta' && f.data['itemId'] === 'm1');
    expect(m1Frames).toHaveLength(1);
    expect(m1Frames[0]!.id).toBe(String(m1Second.seq));
    expect(m1Frames[0]!.data.seq).toBe(m1First.seq);
    expect(m1Frames[0]!.data['text']).toBe('Hello world');

    const m2Frames = frames.filter((f) => f.data.type === 'agent.message.delta' && f.data['itemId'] === 'm2');
    expect(m2Frames).toHaveLength(3);
    expect(m2Frames.map((f) => f.data['text'])).toEqual(['Next', 'Retry', 'After']);

    // Reconnect using the coalesced SSE id (secondThought.seq) skips the coalesced thought without gap or duplicate
    const resumed = await readSseFrames(env, `/v1/runs/${run.id}/events?coalesce=deltas`, { 'last-event-id': thoughtFrames[0]!.id! });
    expect(resumed[0]!.data.seq).toBe(m1First.seq);
    expect(resumed.some((f) => f.data.type === 'agent.thought.delta')).toBe(false);
  });

  it('rejects unsupported coalesce query values with 400 invalid_request', async () => {
    const env = await startService();
    const { run } = await runningRunWithNotices(env, 1);
    const response = await env.client.request({ method: 'GET', path: `/v1/runs/${run.id}/events?coalesce=other` });
    expect(response.status).toBe(400);
    expect(JSON.parse(await response.text())).toMatchObject({ error: { code: 'invalid_request' } });
  });

  it('splits coalesced delta groups when combined text would exceed MAX_PAGE_BYTES / 4', () => {
    const maxText = Math.floor(MAX_PAGE_BYTES / 4);
    const half = 'a'.repeat(Math.floor(maxText / 2) + 10);
    const make = (seq: number, text: string) =>
      ({
        id: seq,
        runId: 'run-1',
        sessionId: 'sess-1',
        seq,
        step: 1,
        leaseToken: 1,
        attempt: 1,
        createdAt: 1000 + seq,
        type: 'agent.message.delta',
        itemId: 'm1',
        text,
      }) as const;
    const grouped = coalesceDeltaEvents([make(1, 'small '), make(2, half), make(3, half)], (e) => ('seq' in e && e.seq !== null ? e.seq : e.id));
    expect(grouped).toHaveLength(2);
    expect(grouped[0]!.cursor).toBe(2);
    expect((grouped[0]!.event as { text: string }).text).toBe(`small ${half}`);
    expect(grouped[1]!.cursor).toBe(3);
    expect((grouped[1]!.event as { text: string }).text).toBe(half);
  });
});

