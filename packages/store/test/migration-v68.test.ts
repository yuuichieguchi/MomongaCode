import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate } from '@momonga/foundation';
import { createFakeClock } from '@momonga/testkit';
import { MIGRATIONS } from '../src/schema.ts';
import { migrationFormViolations } from '../src/migration-form.ts';
import { START_MS, makeStoreDir, openStoreAt, rawDb } from './helpers.ts';

const columnsOf = (db: DatabaseSync, table: string): string[] => db.prepare(`PRAGMA table_info(${table})`).all().map((column) => String(column['name']));

describe('migration 68: the choices of an agent program on a session, and the indexes of its facts', () => {
  const migration = MIGRATIONS.find((candidate) => candidate.version === 68);

  it('is the newest migration and passes the migration form', () => {
    if (migration === undefined) throw new Error('no migration 68');
    expect(Math.max(...MIGRATIONS.map((candidate) => candidate.version))).toBe(68);
    expect(migrationFormViolations(migration.sql)).toEqual([]);
  });

  it('adds sessions.agent_mode, NULL for every session made before, and the partial indexes of agent.state and agent.session', () => {
    const dbPath = path.join(makeStoreDir(), 'runtime.db');
    const db = new DatabaseSync(dbPath);
    try {
      migrate(db, MIGRATIONS.filter((candidate) => candidate.version <= 67));
      expect(columnsOf(db, 'sessions')).not.toContain('agent_mode');
    } finally {
      db.close();
    }
    fs.chmodSync(dbPath, 0o600);
    openStoreAt(dbPath, createFakeClock(START_MS + 1)).close();
    const migrated = rawDb(dbPath);
    expect(columnsOf(migrated, 'sessions')).toContain('agent_mode');
    expect(migrated.prepare('SELECT COUNT(*) AS rows FROM sessions WHERE agent_mode IS NOT NULL').get()?.['rows']).toBe(0);
    const indexes = migrated.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'events' AND sql IS NOT NULL").all().map((row) => String(row['sql']).replace(/\s+/g, ' '));
    expect(indexes.some((sql) => /ON events \(id\) WHERE type = 'agent\.state'$/.test(sql))).toBe(true);
    expect(indexes.some((sql) => /ON events \(session_id, id\) WHERE type = 'agent\.state'$/.test(sql))).toBe(true);
    expect(indexes.some((sql) => /ON events \(session_id, id\) WHERE type = 'agent\.session'$/.test(sql))).toBe(true);
    migrated.close();
  });
});
