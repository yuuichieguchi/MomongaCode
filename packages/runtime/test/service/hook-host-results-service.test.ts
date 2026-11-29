import { describe, expect, it } from 'vitest';
import type { HooksSettings } from '@momonga/protocol';
import { KEEP_ALIVE_MS, SWEEP_MS, attachBody, startClientsService } from './clients-harness.ts';
import type { ClientStream, ClientsEnv } from './clients-harness.ts';
import { onCleanup, parseSse, pollFor } from './helpers.ts';
import { cancelToEnd, enqueue } from '../../../store/test/helpers.ts';
import { row } from '../../../store/test/client-fixtures.ts';

const CANCELLED_HOOKS: HooksSettings = { StopCancelled: [{ hooks: [{ type: 'command', command: 'late.sh', async: true }] }] } as never;

const DROP_WARNING = 'Dropped a queued async hook "w0.sh" (Notification): the queue of 256 is full.';

const EXECUTION = { hookEvent: 'Stop' as const, command: 'notify.sh', outcome: 'error' as const, exitCode: 1, message: 'boom', durationMs: 12, mode: 'async' as const };

type SessionStream = { events: Record<string, unknown>[]; close(): void };

const openSessionStream = async (env: ClientsEnv, sessionId: string): Promise<SessionStream> => {
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const response = await env.client.request({ method: 'GET', path: `/v1/sessions/${sessionId}/events`, headers: { accept: 'text/event-stream' }, signal: controller.signal });
  expect(response.status).toBe(200);
  const events: Record<string, unknown>[] = [];
  void (async () => {
    try {
      for await (const frame of parseSse(response.body)) if (frame.data !== undefined) events.push(JSON.parse(frame.data) as Record<string, unknown>);
    } catch {
      return;
    }
  })();
  return { events, close: () => controller.abort() };
};

const ofType = (stream: SessionStream, type: string) => stream.events.filter((event) => event['type'] === type);

const onlyKeepAlivesAfterAttach = async (env: ClientsEnv, stream: ClientStream): Promise<void> => {
  const before = stream.frames.length;
  await env.sweep(KEEP_ALIVE_MS);
  await pollFor(() => stream.frames.length > before, 5_000, 'a keep-alive on the attach stream');
  expect(stream.frames.slice(1).every((frame) => frame.comment === 'keep-alive' && frame.data === undefined && frame.event === undefined)).toBe(true);
};

const fullQueueBehindRunningHead = (env: ClientsEnv, sessionId: string, runId: string | null): void => {
  const [head] = env.store.hookHost.write(sessionId, [row({ kind: 'queue', command: 'head.sh', runId })]).written;
  if (head === undefined) throw new Error('expected the head row');
  expect(env.store.hookHost.start(head.id, 99)).toMatchObject({ kind: 'started' });
  env.store.hookHost.write(sessionId, Array.from({ length: 256 }, (_, index) => row({ kind: 'queue', command: `w${index}.sh`, runId })));
};

const sweepUntil = async (env: ClientsEnv, done: () => boolean, description: string): Promise<void> => {
  for (let turn = 0; turn < 20 && !done(); turn += 1) await env.sweep(SWEEP_MS);
  await pollFor(done, 2_000, description);
};

const opened = async (hooks: HooksSettings = {}) => {
  const env = await startClientsService({ hooks });
  const session = await env.createSession();
  const tui = await env.attached(attachBody(session.id));
  return { env, session, tui };
};

describe('§9.3 the service writes the results of its hook host through the store', () => {
  it('streams a host warning of a session as a notice of level warning on the session stream, and the attach stream carries only keep-alives', async () => {
    const { env, session, tui } = await opened(CANCELLED_HOOKS);
    const events = await openSessionStream(env, session.id);
    fullQueueBehindRunningHead(env, session.id, null);
    const ended = await enqueue(env.store, session.id);
    await cancelToEnd(env.store, ended.id);
    await sweepUntil(env, () => ofType(events, 'notice').some((event) => event['message'] === DROP_WARNING), 'the drop warning on the session stream');
    expect(ofType(events, 'notice').filter((event) => event['message'] === DROP_WARNING)).toEqual([expect.objectContaining({ type: 'notice', level: 'warning', message: DROP_WARNING, sessionId: session.id })]);
    await onlyKeepAlivesAfterAttach(env, tui.stream);
  });

  it('writes a host warning for a run that is not terminal into that run journal', async () => {
    const { env, session } = await opened(CANCELLED_HOOKS);
    const active = await enqueue(env.store, session.id, 'active');
    fullQueueBehindRunningHead(env, session.id, active.id);
    const ended = await enqueue(env.store, session.id, 'ended');
    await cancelToEnd(env.store, ended.id);
    const notices = () => env.store.readRunEvents(active.id, 0, 10_000).filter((event) => event.type === 'notice');
    await sweepUntil(env, () => notices().length > 0, 'the drop warning in the active run journal');
    expect(notices()).toEqual([expect.objectContaining({ type: 'notice', level: 'warning', message: DROP_WARNING })]);
  });

  it('streams a hook.completed of a session target and of a terminal run on that session stream only, and nothing of it on the attach stream', async () => {
    const { env, session, tui } = await opened();
    const other = await env.createSession();
    const events = await openSessionStream(env, session.id);
    const otherEvents = await openSessionStream(env, other.id);
    const ended = await enqueue(env.store, session.id);
    await cancelToEnd(env.store, ended.id);
    const sessionExecution = { ...EXECUTION, hookEvent: 'SessionEnd' as const, command: 'end.sh', mode: 'awaited' as const };
    expect(env.store.hookHost.record({ sessionId: session.id }, { type: 'hook', execution: sessionExecution })).toEqual({ kind: 'session' });
    expect(env.store.hookHost.record({ runId: ended.id }, { type: 'hook', execution: EXECUTION })).toEqual({ kind: 'session' });
    await pollFor(() => ofType(events, 'hook.completed').length === 2, 5_000, 'both hook records on the session stream');
    expect(ofType(events, 'hook.completed')).toEqual([expect.objectContaining({ type: 'hook.completed', sessionId: session.id, ...sessionExecution }), expect.objectContaining({ type: 'hook.completed', sessionId: session.id, ...EXECUTION })]);
    await onlyKeepAlivesAfterAttach(env, tui.stream);
    expect(ofType(otherEvents, 'hook.completed')).toEqual([]);
  });

  const startedBy = async (env: ClientsEnv, rowId: string) => {
    const started = (): boolean => env.runner.started.some((entry) => entry.request.rowId === rowId);
    await sweepUntil(env, started, 'the service host starting the row');
    const entry = env.runner.started.find((candidate) => candidate.request.rowId === rowId);
    if (entry === undefined) throw new Error('expected the row to be started');
    return entry;
  };

  it('ends an event row the service host ran for a session target as a hook.completed session event with mode awaited', async () => {
    const { env, session, tui } = await opened();
    const events = await openSessionStream(env, session.id);
    const [written] = env.store.hookHost.write(session.id, [row({ kind: 'event', event: 'Notification', command: 'notify.sh' })]).written;
    (await startedBy(env, written!.id)).exit(3, { stderr: 'three' });
    await pollFor(() => ofType(events, 'hook.completed').length > 0, 5_000, 'the hook record on the session stream');
    expect(ofType(events, 'hook.completed')).toEqual([expect.objectContaining({ type: 'hook.completed', sessionId: session.id, hookEvent: 'Notification', command: 'notify.sh', mode: 'awaited', outcome: 'error', exitCode: 3 })]);
    await onlyKeepAlivesAfterAttach(env, tui.stream);
  });

  it('writes the result of a queue row of a run that is not terminal into that run journal with mode async', async () => {
    const { env, session } = await opened();
    const active = await enqueue(env.store, session.id, 'active');
    const [written] = env.store.hookHost.write(session.id, [row({ kind: 'queue', event: 'Stop', command: 'q.sh', runId: active.id })]).written;
    (await startedBy(env, written!.id)).exit(1, { stderr: 'bad' });
    const records = () => env.store.readRunEvents(active.id, 0, 10_000).filter((event) => event.type === 'hook.completed');
    await pollFor(() => records().length > 0, 5_000, 'the hook record in the run journal');
    expect(records()).toEqual([expect.objectContaining({ type: 'hook.completed', hookEvent: 'Stop', command: 'q.sh', mode: 'async', outcome: 'error', exitCode: 1 })]);
  });
});
