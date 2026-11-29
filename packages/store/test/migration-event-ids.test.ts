import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate } from '@momonga/foundation';
import { createFakeClock } from '@momonga/testkit';
import { MIGRATIONS } from '../src/schema.ts';
import { migrationFormViolations } from '../src/migration-form.ts';
import { START_MS, enqueue, harness, makeStoreDir, mustClaim, newSession, openStoreAt } from './helpers.ts';
import { UUIDV7, attachInput, startRow } from './client-fixtures.ts';

const MAIN_LAST_MIGRATION = 62;

const EVENT_ID_MIGRATION = 63;

const COPIED_TABLES = ['sessions', 'runs', 'events', 'client_records', 'id_series', 'hook_occurrences', 'hook_rows'];

const columnsOf = (db: DatabaseSync, table: string): string[] => db.prepare(`PRAGMA table_info(${table})`).all().map((column) => String(column['name']));

const migrationOf = (version: number) => MIGRATIONS.find((migration) => migration.version === version);

const mainDatabaseWithHostRowsAndAnOccurrence = async () => {
  const source = harness();
  const session = newSession(source.store);
  const attached = source.store.clients.attach(attachInput(session.id), { rows: [startRow('startup')] });
  if (attached.kind !== 'attached') throw new Error(`expected the client to attach, got ${attached.kind}`);
  await enqueue(source.store, session.id);
  const claim = mustClaim(source.store, 'w1');
  expect((await source.store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'server_error', message: 'x' } })).kind).toBe('ok');
  source.store.close();
  const dbPath = path.join(makeStoreDir(), 'runtime.db');
  const db = new DatabaseSync(dbPath);
  try {
    migrate(db, MIGRATIONS.filter((migration) => migration.version <= MAIN_LAST_MIGRATION));
    db.exec(`ATTACH DATABASE '${source.dbPath}' AS head`);
    db.exec('DELETE FROM id_series');
    for (const table of COPIED_TABLES) {
      const columns = columnsOf(db, table).join(', ');
      db.exec(`INSERT INTO ${table} (${columns}) SELECT ${columns} FROM head.${table}`);
    }
    db.exec('DETACH DATABASE head');
  } finally {
    db.close();
  }
  fs.chmodSync(dbPath, 0o600);
  return { dbPath, sessionId: session.id };
};

const columnsAt = (dbPath: string, table: string): string[] => {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return columnsOf(db, table);
  } finally {
    db.close();
  }
};

describe('§6.5 the migration of event ids', () => {
  it('is migration 63, after the last migration of main, which stays as it is', () => {
    expect(migrationOf(MAIN_LAST_MIGRATION)).toBeDefined();
    expect(migrationOf(EVENT_ID_MIGRATION)).toBeDefined();
    expect(MIGRATIONS.at(-1)?.version).toBe(EVENT_ID_MIGRATION);
  });

  it('has only additive forms', () => {
    const migration = migrationOf(EVENT_ID_MIGRATION);
    if (migration === undefined) throw new Error('no migration 63');
    expect(migrationFormViolations(migration.sql)).toEqual([]);
  });

  it('migrates a database with 61 and 62 applied and gives host rows and occurrences an event_id column', async () => {
    const { dbPath, sessionId } = await mainDatabaseWithHostRowsAndAnOccurrence();
    const store = openStoreAt(dbPath, createFakeClock(START_MS + 1));
    expect(store.hookHost.rowsOf(sessionId).map((written) => ({ event: written.event, eventId: written.eventId }))).toEqual([{ event: 'SessionStart', eventId: null }]);
    const occurrences = store.hookHost.occurrences(sessionId);
    expect(occurrences.map((occurrence) => occurrence.event)).toContain('StopFailure');
    expect(occurrences.map((occurrence) => occurrence.eventId)).toEqual(occurrences.map(() => null));
    store.close();
    expect(columnsAt(dbPath, 'hook_rows')).toContain('event_id');
    expect(columnsAt(dbPath, 'hook_occurrences')).toContain('event_id');
  });

  it('issues event ids on a migrated database', async () => {
    const { dbPath, sessionId } = await mainDatabaseWithHostRowsAndAnOccurrence();
    const store = openStoreAt(dbPath, createFakeClock(START_MS - 60_000));
    const attached = store.clients.attach(attachInput(sessionId), { rows: [startRow('startup')] });
    if (attached.kind !== 'attached') throw new Error(`expected the client to attach, got ${attached.kind}`);
    expect(attached.rows.map((written) => written.eventId)).toEqual([expect.stringMatching(UUIDV7)]);
  });

  it('accepts a host row and an occurrence written in the form of a build without migration 63', async () => {
    const { dbPath, sessionId } = await mainDatabaseWithHostRowsAndAnOccurrence();
    openStoreAt(dbPath, createFakeClock(START_MS + 1)).close();
    const db = new DatabaseSync(dbPath);
    try {
      expect(columnsOf(db, 'hook_rows')).toContain('event_id');
      db.prepare(
        `INSERT INTO hook_rows (id, session_id, seq, position, kind, event, command, payload_json, cwd, permission_mode, status, created_at)
         VALUES ('older-row', :sessionId, 9999, 0, 'event', 'Notification', 'n.sh', '{}', '/work/a', 'manual', 'waiting', 1)`,
      ).run({ sessionId });
      db.prepare(
        `INSERT INTO hook_occurrences (id, session_id, seq, event, payload_json, run_id, subject_run_id, reached, queue_dropped, created_at)
         VALUES ('older-occurrence', :sessionId, 9998, 'StopFailure', '{}', 'r', 'r', 0, 0, 1)`,
      ).run({ sessionId });
    } finally {
      db.close();
    }
    const store = openStoreAt(dbPath, createFakeClock(START_MS + 2));
    expect(store.hookHost.rowsOf(sessionId).find((written) => written.id === 'older-row')).toMatchObject({ event: 'Notification', eventId: null });
    expect(store.hookHost.occurrences(sessionId).find((occurrence) => occurrence.id === 'older-occurrence')).toMatchObject({ event: 'StopFailure', eventId: null });
    store.close();
  });
});
