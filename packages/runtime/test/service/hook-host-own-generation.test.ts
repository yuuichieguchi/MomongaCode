import { describe, expect, it, vi } from 'vitest';
import type { RuntimeStore } from '@momonga/store';
import { harness } from '../../../store/test/helpers.ts';
import { attach, hostHarness, newSession, openStoreAt, row } from './hook-host-fixtures.ts';

const GENERATION = 1;

const predecessorLeft = () => {
  const earlier = harness({ generation: GENERATION });
  const session = newSession(earlier.store);
  const follower = attach(earlier.store, session.id);
  const gone = attach(earlier.store, session.id);
  const [queue, nextQueue, event, wake, endedWake] = earlier.store.hookHost.write(session.id, [
    row({ kind: 'queue', command: 'left-queue.sh' }),
    row({ kind: 'queue', command: 'next-queue.sh' }),
    row({ kind: 'event', command: 'left-event.sh' }),
    row({ kind: 'wake', event: 'SessionStart', command: 'left-wake.sh', clientId: follower.clientId }),
    row({ kind: 'wake', event: 'SessionStart', command: 'ended-wake.sh', clientId: gone.clientId }),
  ]).written;
  if (queue === undefined || nextQueue === undefined || event === undefined || wake === undefined || endedWake === undefined) throw new Error('expected five rows');
  for (const left of [queue, event, wake, endedWake]) expect(earlier.store.hookHost.start(left.id, GENERATION)).toMatchObject({ kind: 'started' });
  earlier.store.clients.detach(gone.clientId, 'other');
  earlier.store.close();
  const store: RuntimeStore = openStoreAt(earlier.dbPath, earlier.clock, { generation: GENERATION });
  return { store, clock: earlier.clock, session, rows: { queue, nextQueue, event, wake, endedWake } };
};

const statusOf = (store: RuntimeStore, id: string) => store.hookHost.get(id)?.status;

describe('§5.2 rows its predecessor in the same generation left running', () => {
  it('reaps its own generation first, then drops the queue row, runs the next queue row of the session, and runs the event and wake rows again while their condition holds', async () => {
    const { store, clock, rows } = predecessorLeft();
    const host = hostHarness({ generation: GENERATION, store, clock });
    await host.tick();
    await host.tick();
    expect(host.log[0]).toBe(`reap ${GENERATION}`);
    expect({
      queue: statusOf(store, rows.queue.id),
      commands: [...host.runner.commands()].sort(),
      reaped: host.reaped,
      errors: host.errors,
    }).toEqual({ queue: 'dropped', commands: ['left-event.sh', 'left-wake.sh', 'next-queue.sh'], reaped: [GENERATION], errors: [] });
    expect(statusOf(store, rows.endedWake.id)).not.toBe('running');
  });

  it('a failed reap leaves those rows untouched, reports the error, serves the other rows meanwhile and is tried again on a later tick', async () => {
    const { store, clock, rows } = predecessorLeft();
    const failure = new Error('a hook command of the earlier process survived');
    const reap = { fails: true };
    const host = hostHarness({
      generation: GENERATION,
      store,
      clock,
      reapGeneration: async () => {
        if (reap.fails) throw failure;
      },
    });
    const other = newSession(store);
    store.hookHost.write(other.id, [row({ kind: 'event', command: 'other.sh' })]);
    await host.tick();
    await host.tick();
    expect({
      statuses: [rows.queue.id, rows.event.id, rows.wake.id].map((id) => statusOf(store, id)),
      next: statusOf(store, rows.nextQueue.id),
      commands: host.runner.commands(),
      errors: host.errors,
      tries: host.log.filter((entry) => entry === `reap ${GENERATION}`).length,
    }).toEqual({ statuses: ['running', 'running', 'running'], next: 'waiting', commands: ['other.sh'], errors: [failure, failure], tries: 2 });
    reap.fails = false;
    await host.tick();
    await host.tick();
    expect({ queue: statusOf(store, rows.queue.id), commands: [...host.runner.commands()].sort() }).toEqual({ queue: 'dropped', commands: ['left-event.sh', 'left-wake.sh', 'next-queue.sh', 'other.sh'] });
  });

  it('never touches a row it started itself after a failed reap, when a later reap succeeds', async () => {
    const { store, clock } = predecessorLeft();
    const reap = { fails: true };
    const host = hostHarness({
      generation: GENERATION,
      store,
      clock,
      reapGeneration: async () => {
        if (reap.fails) throw new Error('a hook command of the earlier process survived');
      },
    });
    const mine = newSession(store);
    const [ownQueue, ownEvent] = store.hookHost.write(mine.id, [row({ kind: 'queue', command: 'own-queue.sh' }), row({ kind: 'event', command: 'own-event.sh' })]).written;
    if (ownQueue === undefined || ownEvent === undefined) throw new Error('expected two rows');
    await host.tick();
    expect([statusOf(store, ownQueue.id), statusOf(store, ownEvent.id)]).toEqual(['running', 'running']);
    reap.fails = false;
    await host.tick();
    await host.tick();
    expect({
      own: [statusOf(store, ownQueue.id), statusOf(store, ownEvent.id)],
      ownStarts: host.runner.commands().filter((command) => command.startsWith('own-')).sort(),
      reaped: host.reaped,
    }).toEqual({ own: ['running', 'running'], ownStarts: ['own-event.sh', 'own-queue.sh'], reaped: [GENERATION] });
  });

  it('with nothing left running by a predecessor, does not reap its own generation', async () => {
    const earlier = harness({ generation: GENERATION });
    const session = newSession(earlier.store);
    earlier.store.hookHost.write(session.id, [row({ kind: 'event', command: 'fresh.sh' })]);
    earlier.store.close();
    const store = openStoreAt(earlier.dbPath, earlier.clock, { generation: GENERATION });
    const host = hostHarness({ generation: GENERATION, store, clock: earlier.clock });
    await host.tick();
    await host.tick();
    expect({ reaped: host.reaped, commands: host.runner.commands() }).toEqual({ reaped: [], commands: ['fresh.sh'] });
  });

  it('a first read of the rows left running that fails is reported, starts and reaps nothing in that tick, and is done on the next tick', async () => {
    const { store, clock, rows } = predecessorLeft();
    const failure = new Error('the rows left running could not be read');
    vi.spyOn(store.hookHost, 'runningBy').mockImplementationOnce(() => {
      throw failure;
    });
    const host = hostHarness({ generation: GENERATION, store, clock });
    await host.tick();
    expect({ errors: host.errors, commands: host.runner.commands(), reaped: host.reaped, queue: statusOf(store, rows.queue.id) }).toEqual({ errors: [failure], commands: [], reaped: [], queue: 'running' });
    await host.tick();
    await host.tick();
    expect({ errors: host.errors, reaped: host.reaped, queue: statusOf(store, rows.queue.id), commands: [...host.runner.commands()].sort() }).toEqual({
      errors: [failure],
      reaped: [GENERATION],
      queue: 'dropped',
      commands: ['left-event.sh', 'left-wake.sh', 'next-queue.sh'],
    });
  });
});
