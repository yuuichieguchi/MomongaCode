import { StatementSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { harness, newSession } from './helpers.ts';
import { row } from './client-fixtures.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

const readsOfOneStartable = (waitingRows: number): number => {
  const { store } = harness({ generation: 1 });
  const session = newSession(store);
  store.hookHost.write(session.id, Array.from({ length: waitingRows }, (_, index) => row({ kind: 'queue', command: `q${index}.sh` })));
  const all = vi.spyOn(StatementSync.prototype, 'all');
  const get = vi.spyOn(StatementSync.prototype, 'get');
  const started = store.hookHost.startable(1);
  expect(started).toHaveLength(1);
  const reads = all.mock.calls.length + get.mock.calls.length;
  all.mockRestore();
  get.mockRestore();
  return reads;
};

describe('the cost of one startable call', () => {
  it('reads the same number of times for 2 and for 50 waiting queue rows of one session', () => {
    expect(readsOfOneStartable(50)).toBe(readsOfOneStartable(2));
  });
});
