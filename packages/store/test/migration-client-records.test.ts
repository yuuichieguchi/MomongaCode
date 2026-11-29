import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate } from '@momonga/foundation';
import { createFakeClock } from '@momonga/testkit';
import { MIGRATIONS } from '../src/schema.ts';
import { migrationFormViolations } from '../src/migration-form.ts';
import { START_MS, enqueue, harness, makeStoreDir, mustClaim, newSession, openStoreAt } from './helpers.ts';

const MAIN_LAST_MIGRATION = 60;

const columnsOf = (db: DatabaseSync, table: string): string[] => db.prepare(`PRAGMA table_info(${table})`).all().map((column) => String(column['name']));

const added = () => MIGRATIONS.filter((migration) => migration.version > MAIN_LAST_MIGRATION);

const mainDatabaseWithARun = async () => {
  const source = harness();
  const session = newSession(source.store);
  const run = await enqueue(source.store, session.id);
  const idle = newSession(source.store);
  const claim = mustClaim(source.store, 'w1');
  source.store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
  const requested = await source.store.requestApproval(claim, { callId: 'call_1', options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }], event: { subjectDigest: 'a'.repeat(64), reason: 'edits', shown: { title: 'approval', input: {} } } });
  if (requested.kind !== 'ok') throw new Error(`expected an approval, got ${requested.kind}`);
  await source.store.resolveApproval(requested.approval.id, 'allow_once', 'tui');
  source.store.close();
  const dbPath = path.join(makeStoreDir(), 'runtime.db');
  const db = new DatabaseSync(dbPath);
  try {
    migrate(db, MIGRATIONS.filter((migration) => migration.version <= MAIN_LAST_MIGRATION));
    db.exec(`ATTACH DATABASE '${source.dbPath}' AS head`);
    for (const table of ['sessions', 'runs', 'events', 'approvals']) {
      const columns = columnsOf(db, table).join(', ');
      db.exec(`INSERT INTO ${table} (${columns}) SELECT ${columns} FROM head.${table}`);
    }
    db.exec('DETACH DATABASE head');
  } finally {
    db.close();
  }
  fs.chmodSync(dbPath, 0o600);
  return { dbPath, sessionId: session.id, runId: run.id, idleSessionId: idle.id, approvalId: requested.approval.id };
};

describe('the migration of client records, host rows and session facts from main', () => {
  it('exists after the last migration of main', () => {
    expect(added().length).toBeGreaterThan(0);
  });

  it('has only additive forms', () => {
    expect(added().length).toBeGreaterThan(0);
    for (const migration of added()) expect(migrationFormViolations(migration.sql)).toEqual([]);
  });

  it('keeps an existing session and run, which records no client', async () => {
    const { dbPath, sessionId, runId } = await mainDatabaseWithARun();
    const store = openStoreAt(dbPath, createFakeClock(START_MS + 1));
    expect(store.getSession(sessionId)?.id).toBe(sessionId);
    expect(store.getRun(runId)).toMatchObject({ id: runId, clientId: null });
    expect(store.hookHost.occurrences(sessionId)).toEqual([]);
  });

  it('issues the next run id after the existing one', async () => {
    const { dbPath, sessionId, runId } = await mainDatabaseWithARun();
    const store = openStoreAt(dbPath, createFakeClock(START_MS - 60_000));
    const next = await enqueue(store, sessionId);
    expect(next.id > runId).toBe(true);
  });

  it('records an existing resolved approval as not humanOnly and without a resolution message', async () => {
    const { dbPath, approvalId } = await mainDatabaseWithARun();
    const store = openStoreAt(dbPath, createFakeClock(START_MS + 1));
    const approval = store.approvals.get(approvalId);
    expect(approval).toMatchObject({ status: 'resolved', resolvedBy: 'tui', humanOnly: false });
    expect(approval).not.toHaveProperty('resolutionMessage');
  });

  it('records every existing session as not announced, with or without a root run', async () => {
    const { dbPath, sessionId, idleSessionId } = await mainDatabaseWithARun();
    const store = openStoreAt(dbPath, createFakeClock(START_MS + 1));
    expect(store.getSession(sessionId)?.startAnnounced).toBe(false);
    expect(store.getSession(idleSessionId)?.startAnnounced).toBe(false);
  });
});
