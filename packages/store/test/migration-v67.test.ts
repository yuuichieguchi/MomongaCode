import { describe, expect, it } from 'vitest';
import { EVENT_TYPES } from '@momonga/protocol';
import { MIGRATIONS } from '../src/schema.ts';
import { migrationFormViolations } from '../src/migration-form.ts';

const VERSION = 67;

const RECORDED = ['agent.tool.call', 'agent.tool.started', 'agent.tool.updated', 'agent.tool.completed', 'agent.state', 'agent.session'];

describe("migration 67: the event types of an agent's conversation", () => {
  const migration = MIGRATIONS.find((candidate) => candidate.version === VERSION);
  if (migration === undefined) throw new Error(`no migration ${VERSION}`);

  it('is a migration of this build', () => {
    expect(Math.max(...MIGRATIONS.map((candidate) => candidate.version))).toBeGreaterThanOrEqual(VERSION);
  });

  it('names every event type it records, and this build writes them', () => {
    for (const type of RECORDED) {
      expect(migration.name).toContain(type);
      expect(EVENT_TYPES as readonly string[]).toContain(type);
    }
  });

  it('changes no table', () => {
    expect(migration.sql.trim()).toBe("SELECT 'event types: agent.tool.call, agent.tool.started, agent.tool.updated, agent.tool.completed, agent.state, agent.session';");
    expect(migrationFormViolations(migration.sql)).toEqual([]);
  });
});
