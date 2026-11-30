import path from 'node:path';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate } from '@momonga/foundation';
import { createFakeClock } from '@momonga/testkit';
import type { RuntimeStore } from '@momonga/store';
import { MIGRATIONS } from '../src/schema.ts';
import { migrationFormViolations } from '../src/migration-form.ts';
import { START_MS, makeStoreDir, newSession, openStoreAt, rawDb } from './helpers.ts';
import { row } from './client-fixtures.ts';

const VERSION = 64;

const objectsOf = (db: DatabaseSync): Array<{ type: string; name: string; sql: string | null }> =>
  db
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all()
    .map((entry) => ({ type: String(entry['type']), name: String(entry['name']), sql: entry['sql'] === null ? null : String(entry['sql']) }));

const generationStarted = (store: RuntimeStore, othersLive: readonly boolean[]): boolean => {
  const start = (store.hookHost as unknown as Record<string, unknown>)['generationStarted'];
  if (typeof start !== 'function') throw new Error('store.hookHost has no generationStarted');
  return (start as (others: readonly boolean[]) => boolean).call(store.hookHost, othersLive);
};

describe('migration 64: the record of the generations whose start was handled', () => {
  const migration = MIGRATIONS.find((candidate) => candidate.version === VERSION);

  it('is the newest migration and passes the migration form', () => {
    if (migration === undefined) throw new Error(`no migration ${VERSION}`);
    expect(Math.max(...MIGRATIONS.map((candidate) => candidate.version))).toBe(VERSION);
    expect(migrationFormViolations(migration.sql)).toEqual([]);
  });

  it('only adds: every object of a database at the previous newest migration is kept as it was, and at least one table is added', () => {
    if (migration === undefined) throw new Error(`no migration ${VERSION}`);
    const dbPath = path.join(makeStoreDir(), 'runtime.db');
    const db = new DatabaseSync(dbPath);
    try {
      migrate(db, MIGRATIONS.filter((candidate) => candidate.version < VERSION));
      const before = objectsOf(db);
      migrate(db, MIGRATIONS);
      const after = objectsOf(db);
      expect(after.filter((object) => before.some((earlier) => earlier.type === object.type && earlier.name === object.name))).toEqual(before);
      expect(after.filter((object) => object.type === 'table' && !before.some((earlier) => earlier.name === object.name)).length).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });

  it('a database at the previous newest migration migrates with no generation recorded: its first start alone is a daemon start', () => {
    const dbPath = path.join(makeStoreDir(), 'runtime.db');
    const db = new DatabaseSync(dbPath);
    try {
      migrate(db, MIGRATIONS.filter((candidate) => candidate.version < VERSION));
    } finally {
      db.close();
    }
    fs.chmodSync(dbPath, 0o600);
    const store = openStoreAt(dbPath, createFakeClock(START_MS), { generation: 1 });
    const session = newSession(store);
    const [waiting] = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'waiting.sh' })]).written;
    if (waiting === undefined) throw new Error('expected a row');
    expect(generationStarted(store, [])).toBe(true);
    expect(store.hookHost.get(waiting.id)?.status).toBe('dropped');
    store.close();
    expect(rawDb(dbPath).prepare('SELECT MAX(version) AS version FROM schema_migrations').get()?.['version']).toBe(VERSION);
  });
});
