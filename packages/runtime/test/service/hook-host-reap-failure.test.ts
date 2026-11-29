import { describe, expect, it } from 'vitest';
import { hostHarness, newSession, openStoreAt, row } from './hook-host-fixtures.ts';

describe('§5.2 a row of a gone generation runs again only after that generation was reaped', () => {
  it('keeps the rows of a generation whose reap failed running, starts the other rows, and runs the row once after a later reap succeeds', async () => {
    const one = hostHarness({ generation: 1 });
    const session = newSession(one.store);
    const [left] = one.store.hookHost.write(session.id, [row({ kind: 'event', command: 'left.sh' })]).written;
    one.store.hookHost.start(left!.id, 1);
    one.store.close();
    const store = openStoreAt(one.dbPath!, one.clock, { generation: 2 });
    const failure = new Error('a hook command of generation 1 survived');
    const reap = { fails: true };
    const two = hostHarness({
      generation: 2,
      store,
      clock: one.clock,
      notLive: [1],
      reapGeneration: async () => {
        if (reap.fails) throw failure;
      },
    });
    const other = newSession(store);
    store.hookHost.write(other.id, [row({ kind: 'event', command: 'other.sh' })]);
    await two.tick();
    expect(store.hookHost.get(left!.id)?.status).toBe('running');
    expect(two.runner.commands()).toEqual(['other.sh']);
    expect(two.errors).toEqual([failure]);
    reap.fails = false;
    await two.tick();
    await two.tick();
    expect(two.runner.commands()).toEqual(['other.sh', 'left.sh']);
  });
});
