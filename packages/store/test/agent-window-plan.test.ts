import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrate } from '@momonga/foundation';
import { MIGRATIONS } from '../src/schema.ts';
import { LATEST_AGENT_WINDOW_SQL } from '../src/agent-window.ts';
import { makeStoreDir } from './helpers.ts';

describe('the reader of the window an agent reported by profile', () => {
  it('reads the usage facts and the agent sessions through their partial indexes, never by scanning every event', () => {
    const db = new DatabaseSync(path.join(makeStoreDir(), 'runtime.db'));
    try {
      migrate(db, MIGRATIONS);
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${LATEST_AGENT_WINDOW_SQL}`).all({ profile: 'p' } as never) as { detail: string }[];
      const details = plan.map((row) => row.detail);
      expect(details.some((detail) => /SCAN u USING INDEX events_agent_states/.test(detail))).toBe(true);
      expect(details.some((detail) => /SEARCH s USING INDEX events_agent_sessions/.test(detail))).toBe(true);
      expect(details.filter((detail) => /^SCAN \w+$/.test(detail) || /SCAN (u|s)$/.test(detail))).toEqual([]);
    } finally {
      db.close();
    }
  });
});
