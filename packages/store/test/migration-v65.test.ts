import { describe, expect, it } from 'vitest';
import { EVENT_TYPES } from '@momonga/protocol';
import { MIGRATIONS } from '../src/schema.ts';
import { migrationFormViolations } from '../src/migration-form.ts';

const VERSION = 65;

describe('migration 65: the run event type tool.unclassified', () => {
  const migration = MIGRATIONS.find((candidate) => candidate.version === VERSION);
  if (migration === undefined) throw new Error(`no migration ${VERSION}`);

  it('is the newest migration', () => {
    expect(Math.max(...MIGRATIONS.map((candidate) => candidate.version))).toBe(VERSION);
  });

  it('names the run event type it records', () => {
    expect(migration.name).toMatch(/run event type tool\.unclassified/);
    expect(EVENT_TYPES as readonly string[]).toContain('tool.unclassified');
  });

  it('changes no table', () => {
    expect(migration.sql.trim()).toBe("SELECT 'run event type: tool.unclassified';");
    expect(migrationFormViolations(migration.sql)).toEqual([]);
  });
});
