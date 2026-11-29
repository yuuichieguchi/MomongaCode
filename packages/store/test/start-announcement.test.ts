import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { enqueue, harness, mustClaim, newSession } from './helpers.ts';
import { attach, row } from './client-fixtures.ts';

const SRC = path.resolve(import.meta.dirname, '..', 'src');

describe('the start of a session is announced through one statement', () => {
  it('has one statement that writes start_announced', () => {
    const writers = readdirSync(SRC)
      .filter((name) => name.endsWith('.ts'))
      .flatMap((name) => (readFileSync(path.join(SRC, name), 'utf8').match(/SET start_announced = 1/g) ?? []).map(() => name));
    expect(writers).toEqual(['start-announcement.ts']);
  });

  it('a host row write announces once: a later announcement is not the first', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    store.hookHost.write(session.id, [row({ kind: 'event', event: 'SessionStart' })], { announceStart: true });
    expect(store.getSession(session.id)?.startAnnounced).toBe(true);
    expect(store.sessionFacts.announceStart(session.id)).toBe(false);
  });

  it('an append announces once: a later announcement is not the first', async () => {
    const { store } = harness();
    const session = newSession(store);
    await enqueue(store, session.id);
    store.append(mustClaim(store, 'w1'), [], { announceStart: true });
    expect(store.getSession(session.id)?.startAnnounced).toBe(true);
    expect(store.sessionFacts.announceStart(session.id)).toBe(false);
  });

  it('an attach announces once: a later announcement is not the first', () => {
    const { store } = harness();
    const session = newSession(store);
    attach(store, session.id);
    expect(store.sessionFacts.announceStart(session.id)).toBe(false);
  });
});
