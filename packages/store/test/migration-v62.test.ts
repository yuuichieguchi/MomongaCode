import { describe, expect, it } from 'vitest';
import { USAGE_CHARGE_PURPOSES } from '@momonga/protocol';
import { MIGRATIONS } from '../src/schema.ts';
import { migrationFormViolations } from '../src/migration-form.ts';

describe('migration 62: the charge purpose suggestion', () => {
  const migration = MIGRATIONS.find((candidate) => candidate.version === 62);
  if (migration === undefined) throw new Error('no migration 62');

  it('is the newest migration and names the charge purpose it records', () => {
    expect(Math.max(...MIGRATIONS.map((candidate) => candidate.version))).toBe(62);
    expect(migration.name).toMatch(/charge purpose suggestion/);
    expect(USAGE_CHARGE_PURPOSES).toContain('suggestion');
  });

  it('changes no table', () => {
    expect(migration.sql.trim()).toBe("SELECT 'charge purpose: suggestion';");
    expect(migrationFormViolations(migration.sql)).toEqual([]);
  });
});
