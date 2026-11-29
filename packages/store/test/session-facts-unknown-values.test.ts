import { describe, expect, it } from 'vitest';
import { harness, enqueue, mustClaim, newSession, rawDb } from './helpers.ts';
import { recordNewerMigration } from './compat/fixtures.ts';
import { attach } from './client-fixtures.ts';

const PREPARED = { eventTypes: ['user.message' as const], measure: () => ({ type: 'context.contribution' as const, items: [{ kind: 'memory' as const, id: 'm1', contributed: true }] }) };

const execution = { hookEvent: 'SessionStart' as const, command: 'known.sh', outcome: 'success' as const, exitCode: 0, durationMs: 3 };

describe('a pending context whose event a newer build wrote', () => {
  const pending = async (newer: boolean) => {
    const env = harness();
    const session = newSession(env.store);
    env.store.sessionFacts.addPendingContext(session.id, { event: 'Stop', text: 'known' });
    const db = rawDb(env.dbPath);
    if (newer) recordNewerMigration(db);
    db.prepare("INSERT INTO pending_contexts (session_id, event, text, created_at) VALUES (?, 'FutureEvent', 'future', 1)").run(session.id);
    db.close();
    await enqueue(env.store, session.id);
    return { ...env, session, claim: mustClaim(env.store, 'w1') };
  };

  it('is not taken and stays stored, while the known context is taken', async () => {
    const { store, dbPath, claim } = await pending(true);
    expect(await store.sessionFacts.takePendingContext(claim)).toEqual({ kind: 'taken', items: [{ event: 'Stop', text: 'known' }] });
    expect(rawDb(dbPath).prepare('SELECT event, text FROM pending_contexts').all()).toEqual([{ event: 'FutureEvent', text: 'future' }]);
  });

  it('is a corruption error in a database that is not newer', async () => {
    const { store, claim } = await pending(false);
    await expect(store.sessionFacts.takePendingContext(claim)).rejects.toThrow(/is corrupt: column event has unexpected value "FutureEvent"/);
  });
});

describe('a held start outcome holding a value a newer build wrote', () => {
  const held = async (newer: boolean) => {
    const env = harness({ contribution: PREPARED });
    const session = newSession(env.store);
    const client = attach(env.store, session.id);
    env.store.sessionFacts.holdStartOutcome(session.id, client.clientId, { execution });
    const db = rawDb(env.dbPath);
    if (newer) recordNewerMigration(db);
    db.prepare("INSERT INTO held_start_outcomes (session_id, client_id, context, halt_reason, execution_json, created_at) VALUES (?, ?, NULL, NULL, ?, 1)").run(
      session.id,
      client.clientId,
      JSON.stringify({ ...execution, command: 'future.sh', mode: 'fromANewerBuild' }),
    );
    db.close();
    await enqueue(env.store, session.id);
    return { ...env, session, clientId: client.clientId, claim: mustClaim(env.store, 'w1') };
  };

  it('is not taken and stays stored, while the known outcome is taken', async () => {
    const { store, dbPath, claim, clientId } = await held(true);
    expect(await store.sessionFacts.takeStartOutcomes(claim)).toEqual({ kind: 'taken', outcomes: [{ clientId, execution }] });
    expect(rawDb(dbPath).prepare('SELECT execution_json FROM held_start_outcomes').all().map((stored) => JSON.parse(String(stored['execution_json'])).command)).toEqual(['future.sh']);
  });

  it('is a corruption error in a database that is not newer', async () => {
    const { store, claim } = await held(false);
    await expect(store.sessionFacts.takeStartOutcomes(claim)).rejects.toThrow(/is corrupt: column mode has unexpected value "fromANewerBuild"/);
  });
});
