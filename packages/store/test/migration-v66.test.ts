import { describe, expect, it } from 'vitest';
import { harness, rawDb } from './helpers.ts';

describe('migration 66: the indexes of the warning state fold', () => {
  it('adds the partial indexes on warnings.state and notice events', () => {
    const { dbPath, store } = harness();
    store.close();
    const indexes = rawDb(dbPath).prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'events' AND sql IS NOT NULL").all().map((row) => String(row['sql']).replace(/\s+/g, ' '));
    expect(indexes.some((sql) => /ON events \(session_id, id\) WHERE type = 'warnings\.state'$/.test(sql))).toBe(true);
    expect(indexes.some((sql) => /ON events \(session_id, id\) WHERE type = 'notice'$/.test(sql))).toBe(true);
  });
});
