import { describe, expect, it } from 'vitest';
import { harness, newSession, openStoreAt } from './helpers.ts';
import { attach } from './client-fixtures.ts';

describe('§3.3 the store tells its own generation', () => {
  it.each([1, 7])('is the generation it was opened with (%i)', (generation) => {
    const { store } = harness({ generation });
    expect(store.generation).toBe(generation);
  });
});

describe('§3.3 the generations that hold client records', () => {
  it('lists the distinct holders of records that are neither closed nor awaiting, ascending', () => {
    const h = harness({ generation: 3 });
    const session = newSession(h.store);
    attach(h.store, session.id);
    attach(h.store, session.id);
    h.store.close();
    const one = openStoreAt(h.dbPath, h.clock, { generation: 1 });
    attach(one, session.id);
    one.close();
    const two = openStoreAt(h.dbPath, h.clock, { generation: 2 });
    const own = attach(two, session.id);
    expect(two.clients.holders()).toEqual([1, 2, 3]);
    two.clients.detach(own.clientId, 'other');
    expect(two.clients.holders()).toEqual([1, 3]);
    two.clients.holderGone(1);
    expect(two.clients.holders()).toEqual([3]);
  });

  it('leaves out a record marked awaiting by its stream ending', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    expect(store.clients.holders()).toEqual([1]);
    store.clients.streamEnded(record.clientId, 'holder');
    expect(store.clients.holders()).toEqual([]);
  });

  it('is empty with no records', () => {
    const { store } = harness({ generation: 1 });
    expect(store.clients.holders()).toEqual([]);
  });
});
