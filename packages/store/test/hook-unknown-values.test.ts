import { describe, expect, it } from 'vitest';
import { UNKNOWN_VALUE } from '@momonga/protocol';
import { enqueue, harness, newSession, rawDb } from './helpers.ts';
import { appendForeignRunEvent, appendForeignSessionEvent, recordNewerMigration } from './compat/fixtures.ts';
import { attach, row } from './client-fixtures.ts';

type Column = 'kind' | 'event' | 'status';

const foreignRow = (column: Column, newer: boolean) => {
  const env = harness({ generation: 1 });
  const session = newSession(env.store);
  const { written } = env.store.hookHost.write(session.id, [row({ kind: 'event', command: 'future.sh' }), row({ kind: 'event', command: 'known.sh' })]);
  const [future, known] = written;
  if (future === undefined || known === undefined) throw new Error('expected two rows');
  const db = rawDb(env.dbPath);
  if (newer) recordNewerMigration(db);
  db.exec('PRAGMA ignore_check_constraints = ON');
  db.prepare(`UPDATE hook_rows SET ${column} = 'fromANewerBuild' WHERE id = ?`).run(future.id);
  db.close();
  return { ...env, session, future, known };
};

const storedRow = (dbPath: string, id: string) => rawDb(dbPath).prepare('SELECT kind, event, status, generation FROM hook_rows WHERE id = ?').get(id);

const insertOccurrence = (dbPath: string, sessionId: string, event: string, newer: boolean, clientState: string | null = null): void => {
  const db = rawDb(dbPath);
  if (newer) recordNewerMigration(db);
  db.exec('PRAGMA ignore_check_constraints = ON');
  db.prepare(
    `INSERT INTO hook_occurrences (id, session_id, seq, event, payload_json, run_id, subject_run_id, client_id, client_state, client_pid, client_started_at, values_json, reached, queue_dropped, created_at)
     VALUES ('occ-future', ?, 100, ?, '{}', 'run-x', 'run-x', NULL, ?, NULL, NULL, NULL, 0, 0, 1)`,
  ).run(sessionId, event, clientState);
  db.close();
};

describe('a hook row holding a value a newer build wrote', () => {
  for (const column of ['kind', 'event', 'status'] as const) {
    it(`lists the row with an unknown ${column}, never starts it, leaves it as stored, and still starts the other rows`, () => {
      const { store, dbPath, session, future, known } = foreignRow(column, true);
      const before = storedRow(dbPath, future.id);
      expect(store.hookHost.get(future.id)?.[column]).toBe(UNKNOWN_VALUE);
      expect(store.hookHost.rowsOf(session.id).map((stored) => stored.id)).toEqual([future.id, known.id]);
      expect(store.hookHost.startable(1).map((stored) => stored.id)).toEqual([known.id]);
      expect(store.hookHost.start(future.id, 1)).toEqual({ kind: 'not_runnable' });
      store.hookHost.generationStarted([]);
      store.hookHost.generationGone(1);
      expect(storedRow(dbPath, future.id)).toEqual(before);
    });

    it(`refuses an unknown ${column} as corruption in a database that is not newer`, () => {
      const { store, future } = foreignRow(column, false);
      expect(() => store.hookHost.get(future.id)).toThrow(new RegExp(`is corrupt: column ${column} has unexpected value "fromANewerBuild"`));
    });
  }
});

const markNewer = (dbPath: string, id: string): void => {
  const db = rawDb(dbPath);
  recordNewerMigration(db);
  db.prepare("UPDATE hook_rows SET event = 'fromANewerBuild' WHERE id = ?").run(id);
  db.close();
};

describe('a hook row with an unknown event is left as stored by the paths that end rows', () => {
  it('a cold start keeps a waiting queue row with an unknown event and drops the known one', () => {
    const { store, dbPath } = harness({ generation: 1 });
    const session = newSession(store);
    const [future, known] = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'future.sh' }), row({ kind: 'queue', command: 'known.sh' })]).written;
    if (future === undefined || known === undefined) throw new Error('expected two rows');
    markNewer(dbPath, future.id);
    store.hookHost.generationStarted([]);
    expect(store.hookHost.get(future.id)?.status).toBe('waiting');
    expect(store.hookHost.get(known.id)?.status).toBe('dropped');
  });

  it('a gone generation keeps a running row with an unknown event as running', () => {
    const { store, dbPath } = harness({ generation: 1 });
    const session = newSession(store);
    const [future] = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'future.sh' })]).written;
    if (future === undefined) throw new Error('expected a row');
    expect(store.hookHost.start(future.id, 1)).toMatchObject({ kind: 'started' });
    markNewer(dbPath, future.id);
    store.hookHost.generationGone(1);
    expect(storedRow(dbPath, future.id)).toEqual({ kind: 'queue', event: 'fromANewerBuild', status: 'running', generation: 1 });
    expect(() => store.hookHost.finish(future.id, 1, { kind: 'exited', code: 0 })).toThrow(/holds a value this build does not know; it is left as it is/);
    expect(() => store.hookHost.conditionHolds(future.id)).toThrow(/holds a value this build does not know; it is left as it is/);
  });
});

describe('a hook occurrence holding an event a newer build wrote', () => {
  it('lists it with an unknown event and leaves it as stored across a cold start', () => {
    const { store, dbPath } = harness({ generation: 1 });
    const session = newSession(store);
    insertOccurrence(dbPath, session.id, 'FutureEvent', true);
    expect(store.hookHost.occurrences(session.id).map((occurrence) => occurrence.event)).toEqual([UNKNOWN_VALUE]);
    expect(store.hookHost.unreached()).toEqual([]);
    store.hookHost.generationStarted([]);
    expect(rawDb(dbPath).prepare('SELECT reached, queue_dropped FROM hook_occurrences WHERE id = ?').get('occ-future')).toEqual({ reached: 0, queue_dropped: 0 });
    expect(() => store.hookHost.reach('occ-future', [])).toThrow(/holds a value this build does not know; it is left as it is/);
    expect(rawDb(dbPath).prepare('SELECT reached FROM hook_occurrences WHERE id = ?').get('occ-future')).toEqual({ reached: 0 });
  });

  it('leaves an occurrence whose copied client state a newer build wrote out of the unreached ones and stored as it is', () => {
    const { store, dbPath } = harness({ generation: 1 });
    const session = newSession(store);
    insertOccurrence(dbPath, session.id, 'StopFailure', true, 'fromANewerBuild');
    expect(store.hookHost.occurrences(session.id).map((occurrence) => occurrence.id)).toEqual(['occ-future']);
    expect(store.hookHost.unreached()).toEqual([]);
    expect(rawDb(dbPath).prepare('SELECT reached FROM hook_occurrences WHERE id = ?').get('occ-future')).toEqual({ reached: 0 });
  });

  it('refuses an unknown copied client state as corruption in a database that is not newer', () => {
    const { store, dbPath } = harness({ generation: 1 });
    const session = newSession(store);
    insertOccurrence(dbPath, session.id, 'StopFailure', false, 'fromANewerBuild');
    expect(() => store.hookHost.occurrences(session.id)).toThrow(/is corrupt: column client_state has unexpected value "fromANewerBuild"/);
  });

  it('refuses an unknown event as corruption in a database that is not newer', () => {
    const { store, dbPath } = harness({ generation: 1 });
    const session = newSession(store);
    insertOccurrence(dbPath, session.id, 'FutureEvent', false);
    expect(() => store.hookHost.occurrences(session.id)).toThrow(/is corrupt: column event has unexpected value "FutureEvent"/);
  });
});

describe('a hook.completed session event holding a value a newer build wrote', () => {
  const recorded = (field: 'hookEvent' | 'mode', newer: boolean) => {
    const env = harness({ generation: 1 });
    const session = newSession(env.store);
    const db = rawDb(env.dbPath);
    if (newer) recordNewerMigration(db);
    appendForeignSessionEvent(db, session.id, 'hook.completed', { hookEvent: 'Notification', command: 'future.sh', mode: 'async', outcome: 'success', durationMs: 1, [field]: 'fromANewerBuild' });
    db.close();
    env.store.hookHost.record({ sessionId: session.id }, { type: 'warning', message: 'after' });
    return { ...env, session };
  };

  for (const field of ['hookEvent', 'mode'] as const) {
    it(`reads the session's events with an unknown ${field} as an event this build does not understand`, () => {
      const { store, session } = recorded(field, true);
      const hookTypes = (types: readonly string[]) => types.filter((type) => type.endsWith('hook.completed') || type === 'notice');
      expect(hookTypes(store.readSessionEvents(session.id, 0, 100).map((event) => event.type))).toEqual(['notice']);
      expect(hookTypes(store.readSessionEventStream(session.id, 0, 100).map((event) => ('opaque' in event ? `opaque ${event.type}` : event.type)))).toEqual(['opaque hook.completed', 'notice']);
    });

    it(`refuses an unknown ${field} as corruption in a database that is not newer`, () => {
      const { store, session } = recorded(field, false);
      expect(() => store.readSessionEvents(session.id, 0, 100)).toThrow(new RegExp(`is corrupt: column ${field} has unexpected value "fromANewerBuild"`));
    });
  }
});

describe('a waiting queue row with an event a newer build wrote is outside this build\'s queue', () => {
  it('is not the queue head: the known row behind it starts', () => {
    const { store, dbPath } = harness({ generation: 1 });
    const session = newSession(store);
    const [future, known] = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'future.sh' }), row({ kind: 'queue', command: 'known.sh' })]).written;
    if (future === undefined || known === undefined) throw new Error('expected two rows');
    markNewer(dbPath, future.id);
    expect(store.hookHost.startable(1).map((stored) => stored.id)).toEqual([known.id]);
    expect(store.hookHost.start(known.id, 1)).toMatchObject({ kind: 'started' });
  });

  it('is not counted toward the 256 waiting rows, is never dropped, and stays as stored', () => {
    const { store, dbPath } = harness({ generation: 1 });
    const session = newSession(store);
    const waiting = store.hookHost.write(session.id, Array.from({ length: 256 }, (_, index) => row({ kind: 'queue', command: `w${index}.sh` }))).written;
    const future = waiting[0];
    if (future === undefined) throw new Error('expected rows');
    markNewer(dbPath, future.id);
    const before = storedRow(dbPath, future.id);
    expect(store.hookHost.write(session.id, [row({ kind: 'queue', command: 'late1.sh' })]).dropped).toEqual([]);
    expect(store.hookHost.write(session.id, [row({ kind: 'queue', command: 'late2.sh' })]).dropped.map((dropped) => dropped.row.id)).toEqual([waiting[1]?.id]);
    expect(storedRow(dbPath, future.id)).toEqual(before);
  });

  it('is a corruption error in a database that is not newer', () => {
    const { store, dbPath } = harness({ generation: 1 });
    const session = newSession(store);
    const [future] = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'future.sh' })]).written;
    if (future === undefined) throw new Error('expected a row');
    const db = rawDb(dbPath);
    db.prepare("UPDATE hook_rows SET event = 'fromANewerBuild' WHERE id = ?").run(future.id);
    db.close();
    expect(() => store.hookHost.rowsOf(session.id)).toThrow(/is corrupt: column event has unexpected value "fromANewerBuild"/);
    expect(() => store.hookHost.startable(1)).toThrow(/is corrupt: column event has unexpected value "fromANewerBuild"/);
  });
});

describe('a hook row whose client_state a newer build wrote', () => {
  const foreignState = (newer: boolean) => {
    const env = harness({ generation: 1 });
    const session = newSession(env.store);
    const [future, known] = env.store.hookHost.write(session.id, [row({ kind: 'event', command: 'future.sh' }), row({ kind: 'event', command: 'known.sh' })]).written;
    if (future === undefined || known === undefined) throw new Error('expected two rows');
    const db = rawDb(env.dbPath);
    if (newer) recordNewerMigration(db);
    db.exec('PRAGMA ignore_check_constraints = ON');
    db.prepare("UPDATE hook_rows SET client_state = 'fromANewerBuild' WHERE id = ?").run(future.id);
    db.close();
    return { ...env, session, future, known };
  };

  it('is listed, not started, not acted on, and left as stored', () => {
    const { store, dbPath, session, future, known } = foreignState(true);
    const before = rawDb(dbPath).prepare('SELECT * FROM hook_rows WHERE id = ?').get(future.id);
    expect(store.hookHost.rowsOf(session.id).map((stored) => stored.id)).toEqual([future.id, known.id]);
    expect(store.hookHost.startable(1).map((stored) => stored.id)).toEqual([known.id]);
    expect(store.hookHost.start(future.id, 1)).toEqual({ kind: 'not_runnable' });
    expect(() => store.hookHost.conditionHolds(future.id)).toThrow(/holds a value this build does not know; it is left as it is/);
    store.hookHost.generationStarted([]);
    expect(rawDb(dbPath).prepare('SELECT * FROM hook_rows WHERE id = ?').get(future.id)).toEqual(before);
  });

  it('is a corruption error in a database that is not newer', () => {
    const { store, future } = foreignState(false);
    expect(() => store.hookHost.get(future.id)).toThrow(/is corrupt: column client_state has unexpected value "fromANewerBuild"/);
  });
});

describe('a run-scoped hook.completed event holding a value a newer build wrote', () => {
  const recorded = async (newer: boolean) => {
    const env = harness({ generation: 1 });
    const session = newSession(env.store);
    const run = await enqueue(env.store, session.id);
    const db = rawDb(env.dbPath);
    if (newer) recordNewerMigration(db);
    appendForeignRunEvent(db, run.id, 'hook.completed', { hookEvent: 'fromANewerBuild', command: 'future.sh', outcome: 'success', durationMs: 1 });
    db.close();
    return { ...env, run };
  };

  it('is read as an event this build does not understand', async () => {
    const { store, run } = await recorded(true);
    expect(store.readRunEvents(run.id, 0, 100).filter((event) => event.type === 'hook.completed')).toEqual([]);
    expect(store.readRunEventStream(run.id, 0, 100).filter((event) => 'opaque' in event).map((event) => event.type)).toEqual(['hook.completed']);
  });

  it('is a corruption error in a database that is not newer', async () => {
    const { store, run } = await recorded(false);
    expect(() => store.readRunEvents(run.id, 0, 100)).toThrow(/is corrupt: column hookEvent has unexpected value "fromANewerBuild"/);
  });
});

type RowColumn = 'kind' | 'event' | 'status' | 'client_state' | 'permission_mode';

const ROW_COLUMNS: readonly RowColumn[] = ['kind', 'event', 'status', 'client_state', 'permission_mode'];

const storedWhole = (dbPath: string, id: string) => rawDb(dbPath).prepare('SELECT * FROM hook_rows WHERE id = ?').get(id);

const makeForeign = (dbPath: string, column: RowColumn, ids: string | readonly string[], newer: boolean): void => {
  const db = rawDb(dbPath);
  if (newer) recordNewerMigration(db);
  db.exec('PRAGMA ignore_check_constraints = ON');
  for (const id of typeof ids === 'string' ? [ids] : ids) db.prepare(`UPDATE hook_rows SET ${column} = 'fromANewerBuild' WHERE id = ?`).run(id);
  db.close();
};

describe('one rule for a hook row a newer build wrote, whichever field it is in', () => {
  for (const column of ROW_COLUMNS) {
    it(`a waiting queue row with an unknown ${column} is not startable, not the head, and start leaves it as stored`, () => {
      const { store, dbPath } = harness({ generation: 1 });
      const session = newSession(store);
      const [future, known] = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'future.sh' }), row({ kind: 'queue', command: 'known.sh' })]).written;
      if (future === undefined || known === undefined) throw new Error('expected two rows');
      makeForeign(dbPath, column, future.id, true);
      const before = storedWhole(dbPath, future.id);
      expect(store.hookHost.startable(1).map((stored) => stored.id)).toEqual([known.id]);
      expect(store.hookHost.start(future.id, 1)).toEqual({ kind: 'not_runnable' });
      expect(storedWhole(dbPath, future.id)).toEqual(before);
      expect(store.hookHost.start(known.id, 1)).toMatchObject({ kind: 'started' });
    });

    it(`a waiting queue row with an unknown ${column} is not counted toward 256 and never dropped`, () => {
      const { store, dbPath } = harness({ generation: 1 });
      const session = newSession(store);
      const waiting = store.hookHost.write(session.id, Array.from({ length: 256 }, (_, index) => row({ kind: 'queue', command: `w${index}.sh` }))).written;
      const future = waiting[0];
      if (future === undefined) throw new Error('expected rows');
      makeForeign(dbPath, column, future.id, true);
      const before = storedWhole(dbPath, future.id);
      expect(store.hookHost.write(session.id, [row({ kind: 'queue', command: 'late1.sh' })]).dropped).toEqual([]);
      expect(store.hookHost.write(session.id, [row({ kind: 'queue', command: 'late2.sh' })]).dropped.map((dropped) => dropped.row.id)).toEqual([waiting[1]?.id]);
      expect(storedWhole(dbPath, future.id)).toEqual(before);
    });

    it(`a row with an unknown ${column} is untouched by a cold start, a gone generation and a closed client`, () => {
      const { store, dbPath } = harness({ generation: 1 });
      const session = newSession(store);
      const client = attach(store, session.id);
      const [queued, running, wake] = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'q.sh' }), row({ kind: 'event', command: 'r.sh' }), row({ kind: 'wake', clientId: client.clientId })]).written;
      if (queued === undefined || running === undefined || wake === undefined) throw new Error('expected three rows');
      expect(store.hookHost.start(running.id, 1)).toMatchObject({ kind: 'started' });
      makeForeign(dbPath, column, [queued.id, running.id, wake.id], true);
      const before = [queued.id, running.id, wake.id].map((id) => storedWhole(dbPath, id));
      store.clients.detach(client.clientId, 'other');
      store.hookHost.generationGone(1);
      store.hookHost.generationStarted([]);
      expect([queued.id, running.id, wake.id].map((id) => storedWhole(dbPath, id))).toEqual(before);
    });

    it(`a row with an unknown ${column} is a corruption error on a plain read of a database that is not newer`, () => {
      const { store, dbPath } = harness({ generation: 1 });
      const session = newSession(store);
      const [future] = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'future.sh' })]).written;
      if (future === undefined) throw new Error('expected a row');
      makeForeign(dbPath, column, future.id, false);
      expect(() => store.hookHost.get(future.id)).toThrow(new RegExp(`is corrupt: column ${column} has unexpected value "fromANewerBuild"`));
    });
  }
});

describe('an unreached occurrence whose copied client state a newer build wrote', () => {
  it('keeps queue_dropped = 0 across a cold start', () => {
    const { store, dbPath } = harness({ generation: 1 });
    const session = newSession(store);
    insertOccurrence(dbPath, session.id, 'StopFailure', true, 'fromANewerBuild');
    store.hookHost.generationStarted([]);
    expect(rawDb(dbPath).prepare('SELECT reached, queue_dropped FROM hook_occurrences WHERE id = ?').get('occ-future')).toEqual({ reached: 0, queue_dropped: 0 });
  });
});

describe('a session-scoped event whose strictly checked field a newer build wrote', () => {
  const cases = [
    { name: 'notice level', type: 'notice', payload: { level: 'fromANewerBuild', message: 'm' }, field: 'level' },
    { name: 'hook.completed outcome', type: 'hook.completed', payload: { hookEvent: 'Notification', command: 'c.sh', outcome: 'fromANewerBuild', durationMs: 1 }, field: 'outcome' },
    { name: 'hook.completed decision', type: 'hook.completed', payload: { hookEvent: 'Notification', command: 'c.sh', outcome: 'success', decision: 'fromANewerBuild', durationMs: 1 }, field: 'decision' },
    { name: 'peer.message.resolved decision', type: 'peer.message.resolved', payload: { messageId: 'm1', decision: 'fromANewerBuild' }, field: 'decision' },
  ] as const;

  const written = (type: string, payload: Record<string, unknown>, newer: boolean) => {
    const env = harness({ generation: 1 });
    const session = newSession(env.store);
    const db = rawDb(env.dbPath);
    if (newer) recordNewerMigration(db);
    appendForeignSessionEvent(db, session.id, type, payload);
    db.close();
    return { ...env, session };
  };

  for (const { name, type, payload } of cases) {
    it(`reads a ${name} it does not know as an event this build does not understand`, () => {
      const { store, session } = written(type, payload, true);
      expect(store.readSessionEvents(session.id, 0, 100).filter((event) => event.type === type)).toEqual([]);
      expect(store.readSessionEventStream(session.id, 0, 100).filter((event) => 'opaque' in event).map((event) => event.type)).toEqual([type]);
    });

    it(`refuses a ${name} it does not know as corruption in a database that is not newer`, () => {
      const { store, session } = written(type, payload, false);
      expect(() => store.readSessionEvents(session.id, 0, 100)).toThrow(/is corrupt/);
    });
  }
});

describe('a hook row or occurrence out of its set in a database that is not newer is corruption wherever the store acts on it', () => {
  const CORRUPT = /is corrupt: column event has unexpected value "fromANewerBuild"/;

  const corruptRows = () => {
    const env = harness({ generation: 1 });
    const session = newSession(env.store);
    const client = attach(env.store, session.id);
    const [queued, running, wake] = env.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'q.sh' }), row({ kind: 'event', command: 'r.sh' }), row({ kind: 'wake', clientId: client.clientId })]).written;
    if (queued === undefined || running === undefined || wake === undefined) throw new Error('expected three rows');
    expect(env.store.hookHost.start(running.id, 1)).toMatchObject({ kind: 'started' });
    makeForeign(env.dbPath, 'event', [queued.id, running.id, wake.id], false);
    return { ...env, session, client };
  };

  it('startable throws', () => {
    const { store } = corruptRows();
    expect(() => store.hookHost.startable(1)).toThrow(CORRUPT);
  });

  it('a cold start throws', () => {
    const { store } = corruptRows();
    expect(() => store.hookHost.generationStarted([])).toThrow(CORRUPT);
  });

  it('a gone generation throws', () => {
    const { store } = corruptRows();
    expect(() => store.hookHost.generationGone(1)).toThrow(CORRUPT);
  });

  it('closing the client throws', () => {
    const { store, client } = corruptRows();
    expect(() => store.clients.detach(client.clientId, 'other')).toThrow(CORRUPT);
  });

  it('queue admission throws', () => {
    const { store, session } = corruptRows();
    expect(() => store.hookHost.write(session.id, [row({ kind: 'queue', command: 'late.sh' })])).toThrow(CORRUPT);
  });

  for (const [name, event, clientState] of [['event', 'fromANewerBuild', null], ['client_state', 'StopFailure', 'fromANewerBuild']] as const) {
    it(`a cold start over an unreached occurrence with an out-of-set ${name} throws and leaves queue_dropped at 0`, () => {
      const { store, dbPath } = harness({ generation: 1 });
      const session = newSession(store);
      insertOccurrence(dbPath, session.id, event, false, clientState);
      expect(() => store.hookHost.generationStarted([])).toThrow(new RegExp(`is corrupt: column ${name} has unexpected value "fromANewerBuild"`));
      expect(rawDb(dbPath).prepare('SELECT queue_dropped FROM hook_occurrences WHERE id = ?').get('occ-future')).toEqual({ queue_dropped: 0 });
    });
  }

  it('unreached throws for an occurrence', () => {
    const { store, dbPath } = harness({ generation: 1 });
    const session = newSession(store);
    insertOccurrence(dbPath, session.id, 'fromANewerBuild', false);
    expect(() => store.hookHost.unreached()).toThrow(CORRUPT);
  });
});
