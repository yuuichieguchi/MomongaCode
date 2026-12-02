import { describe, expect, it } from 'vitest';
import type { RuntimeStore } from '@momonga/store';
import { enqueue, harness, mustClaim, newSession } from './helpers.ts';

type Mark = (input: { sessionId: string; candidates: readonly string[] }) => { shown: string[] };

const markOf = (store: RuntimeStore): Mark => (store.warnings as unknown as { mark: Mark }).mark;

const stateEventsOf = (store: RuntimeStore, sessionId: string) =>
  store.readSessionEvents(sessionId, 0, 1000).flatMap((event) => (event.type === 'warnings.state' ? [event.messages] : []));

const noticesOf = (store: RuntimeStore, sessionId: string) => store.readSessionEvents(sessionId, 0, 1000).filter((event) => event.type === 'notice');

describe('store.warnings.mark', () => {
  it('shows the candidates not in the state, once each in candidate order, and writes them into the state', () => {
    const { store } = harness();
    const session = newSession(store);
    store.warnings.enterScreen(session.id, 'new');
    store.warnings.show({ stateSession: session.id, target: { kind: 'session', sessionId: session.id }, code: 'file_warning', candidates: ['b'] });

    expect(markOf(store)({ sessionId: session.id, candidates: ['c', 'b', 'a', 'c'] })).toEqual({ shown: ['c', 'a'] });
    expect(store.warnings.stateOf(session.id)).toEqual(['b', 'c', 'a']);
    expect(stateEventsOf(store, session.id)).toEqual([[], ['b', 'c', 'a']]);
  });

  it('shows nothing and writes nothing on a second identical call', () => {
    const { store } = harness();
    const session = newSession(store);

    expect(markOf(store)({ sessionId: session.id, candidates: ['x', 'y'] })).toEqual({ shown: ['x', 'y'] });
    expect(markOf(store)({ sessionId: session.id, candidates: ['x', 'y'] })).toEqual({ shown: [] });
    expect(stateEventsOf(store, session.id)).toEqual([['x', 'y']]);
    expect(store.warnings.stateOf(session.id)).toEqual(['x', 'y']);
  });

  it('writes no state event when every candidate was already shown', () => {
    const { store } = harness();
    const session = newSession(store);
    store.warnings.show({ stateSession: session.id, target: { kind: 'session', sessionId: session.id }, code: 'file_warning', candidates: ['x'] });

    expect(markOf(store)({ sessionId: session.id, candidates: ['x'] })).toEqual({ shown: [] });
    expect(stateEventsOf(store, session.id)).toEqual([]);
  });

  it('appends no notice to the session or to its run', async () => {
    const { store } = harness();
    const session = newSession(store);
    const run = await enqueue(store, session.id);
    mustClaim(store, 'w-mark');
    const before = store.readRunEvents(run.id, 0, 1000).length;

    markOf(store)({ sessionId: session.id, candidates: ['x'] });

    expect(noticesOf(store, session.id)).toEqual([]);
    expect(store.readRunEvents(run.id, 0, 1000)).toHaveLength(before);
  });
});
