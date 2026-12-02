import { describe, expect, it } from 'vitest';
import { MIGRATIONS } from '../src/schema.ts';
import { harness, rawDb } from './helpers.ts';

const VERSION = 66;

describe('migration 66: the indexes of the warning state fold', () => {
  it('is the newest migration', () => {
    expect(Math.max(...MIGRATIONS.map((candidate) => candidate.version))).toBe(VERSION);
  });

  it('adds the partial indexes on warnings.state and notice events', () => {
    const { dbPath, store } = harness();
    store.close();
    const indexes = rawDb(dbPath).prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'events' AND sql IS NOT NULL").all().map((row) => String(row['sql']).replace(/\s+/g, ' '));
    expect(indexes.some((sql) => /ON events \(session_id, id\) WHERE type = 'warnings\.state'$/.test(sql))).toBe(true);
    expect(indexes.some((sql) => /ON events \(session_id, id\) WHERE type = 'notice'$/.test(sql))).toBe(true);
  });
});
