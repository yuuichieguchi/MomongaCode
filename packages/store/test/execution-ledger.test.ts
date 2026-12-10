import { describe, expect, it } from 'vitest';
import { createUnsealedProvenanceKeyProvider } from '@momonga/foundation';
import { createStaticProvenanceKeyProvider } from '../../foundation/src/provenance-key.ts';
import { callEvent, enqueue, harness, mustClaim, newSession, openStoreAt, rawDb } from './helpers.ts';

const ROOT_KEY_HEX = '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff';

const startRun = async (provenanceKeyProvider = createStaticProvenanceKeyProvider(ROOT_KEY_HEX, 'key-1')) => {
  const env = harness({ provenanceKeyProvider });
  const session = newSession(env.store, '/work/a');
  const run = await enqueue(env.store, session.id);
  const claim = mustClaim(env.store, 'w1');
  return { ...env, session, run, claim };
};

describe('execution ledger (PoEM)', () => {
  it('records HMAC-chained entries, verifies integrity, and computes passing checks after last mutation', async () => {
    const { store, run, claim } = await startRun();
    const appended = store.append(claim, [
      callEvent('c1'),
      { type: 'tool.completed', callId: 'c1', status: 'completed', output: 'edited', mutated: true },
      { type: 'verification.started', round: 1, conditionId: 'test', command: 'npm test', mutationSeq: 3, attempt: 1 },
      {
        type: 'verification.completed',
        round: 1,
        conditionId: 'test',
        command: 'npm test',
        outcome: 'passed',
        exitCode: 0,
        durationMs: 12,
        output: 'ok',
        mutationSeq: 3,
        screenshotSha256: 'ab'.repeat(32),
      },
    ]);
    expect(appended.kind).toBe('ok');
    const events = store.readRunEvents(run.id, 0, 20);
    const mutEvent = events.find((event) => event.type === 'tool.completed')!;
    const checkEvent = events.find((event) => event.type === 'verification.completed')!;

    const r1 = await store.executionLedger.append(run.id, {
      eventSeq: mutEvent.seq,
      kind: 'tool.completed',
      payload: { callId: 'c1', status: 'completed', mutates: true },
    });
    const r2 = await store.executionLedger.append(run.id, {
      eventSeq: checkEvent.seq,
      kind: 'verification.completed',
      payload: {
        conditionId: 'test',
        command: 'npm test',
        outcome: 'passed',
        exitCode: 0,
        mutationSeq: mutEvent.seq,
        screenshotSha256: 'ab'.repeat(32),
      },
    });
    expect(r1.seal).toBe('sealed');
    expect(r2.entrySeq).toBe(2);
    expect(r2.mac).toBeTypeOf('string');

    const report = await store.executionLedger.verifyRun(run.id);
    expect(report).toEqual({ runId: run.id, status: 'valid', entries: 2, findings: [] });

    const checks = await store.executionLedger.verifiedChecksAfterLastMutation(run.id);
    expect(checks.ok).toBe(true);
    expect(checks.entries).toBe(2);
    expect(checks.tailMac).toBe(r2.mac);
    expect(checks.findings).toEqual([]);
    expect(checks.lastMutationSeq).toBe(mutEvent.seq);
    expect(checks.checks).toEqual([
      {
        conditionId: 'test',
        command: 'npm test',
        exitCode: 0,
        outcome: 'passed',
        screenshotSha256: 'ab'.repeat(32),
        eventSeq: checkEvent.seq,
        mutationSeq: mutEvent.seq,
        ledgerSeq: 2,
        ledgerMac: r2.mac,
      },
    ]);
  });

  it('detects tampering (modified payload, deleted entry, missing ledger entry for run event) and fails closed', async () => {
    const { store, dbPath, run, claim } = await startRun();
    store.append(claim, [
      callEvent('c1'),
      { type: 'tool.completed', callId: 'c1', status: 'completed', output: 'edited', mutated: true },
      { type: 'verification.completed', round: 1, conditionId: 'test', command: 'npm test', outcome: 'passed', exitCode: 0, durationMs: 10, output: 'ok', mutationSeq: 3 },
    ]);
    const events = store.readRunEvents(run.id, 0, 20);
    const mutEvent = events.find((event) => event.type === 'tool.completed')!;
    const checkEvent = events.find((event) => event.type === 'verification.completed')!;
    await store.executionLedger.append(run.id, { eventSeq: mutEvent.seq, kind: 'tool.completed', payload: { callId: 'c1', mutates: true } });
    const appendedCheck = await store.executionLedger.append(run.id, {
      eventSeq: checkEvent.seq,
      kind: 'verification.completed',
      payload: { conditionId: 'test', command: 'npm test', outcome: 'passed', exitCode: 0, mutationSeq: mutEvent.seq },
    });

    // Tamper payload_json in SQLite
    const db = rawDb(dbPath);
    db.prepare('UPDATE execution_ledger SET payload_json = ? WHERE run_id = ? AND entry_seq = 2').run('{"tampered":true}', run.id);

    const tampered = await store.executionLedger.verifyRun(run.id);
    expect(tampered.status).toBe('tampered');
    expect(tampered.findings.length).toBeGreaterThan(0);

    const checks = await store.executionLedger.verifiedChecksAfterLastMutation(run.id);
    expect(checks).toEqual({
      ok: false,
      status: 'tampered',
      entries: 2,
      tailMac: appendedCheck.mac,
      findings: tampered.findings,
      lastMutationSeq: 0,
      checks: [],
    });

    // Delete entry 2 and confirm cross-check against run_events flags missing entry
    db.prepare('DELETE FROM execution_ledger WHERE run_id = ? AND entry_seq = 2').run(run.id);
    const deleted = await store.executionLedger.verifyRun(run.id);
    expect(deleted.status).toBe('tampered');
    expect(deleted.findings.some((finding) => finding.reason.includes('missing from execution_ledger'))).toBe(true);
  });

  it('reports unsealed when no OS key provider is present and key_missing when sealing key disappears', async () => {
    const unsealedEnv = await startRun(createUnsealedProvenanceKeyProvider('no OS store'));
    await unsealedEnv.store.executionLedger.append(unsealedEnv.run.id, { eventSeq: 1, kind: 'verification.completed', payload: { outcome: 'passed', mutationSeq: 0, command: 'npm test', conditionId: 'test' } });
    expect((await unsealedEnv.store.executionLedger.verifyRun(unsealedEnv.run.id)).status).toBe('unsealed');

    const env = await startRun(createStaticProvenanceKeyProvider(ROOT_KEY_HEX, 'key-only-here'));
    const sealedEntry = await env.store.executionLedger.append(env.run.id, {
      eventSeq: 1,
      kind: 'verification.completed',
      payload: { outcome: 'passed', mutationSeq: 0 },
    });
    env.store.close();
    const reopened = openStoreAt(env.dbPath, env.clock, { provenanceKeyProvider: createUnsealedProvenanceKeyProvider('key gone') });
    const report = await reopened.executionLedger.verifyRun(env.run.id);
    expect(report.status).toBe('key_missing');
    expect(report.findings[0]?.reason).toContain('key missing');
    expect(await reopened.executionLedger.verifiedChecksAfterLastMutation(env.run.id)).toEqual({
      ok: false,
      status: 'key_missing',
      entries: 1,
      tailMac: sealedEntry.mac,
      findings: report.findings,
      lastMutationSeq: 0,
      checks: [],
    });
  });

  it('forwards the caller signal to the key lookup of a verification', async () => {
    const base = createStaticProvenanceKeyProvider(ROOT_KEY_HEX, 'key-1');
    const seen: (AbortSignal | undefined)[] = [];
    const { store, run } = await startRun({
      ...base,
      resolveForKeyId: async (keyId, signal) => {
        seen.push(signal);
        return base.resolveForKeyId(keyId, signal);
      },
    });
    await store.executionLedger.append(run.id, { eventSeq: 1, kind: 'verification.completed', payload: { outcome: 'passed', mutationSeq: 0, command: 'npm test', conditionId: 'test' } });
    const controller = new AbortController();
    await store.executionLedger.verifyRun(run.id, controller.signal);
    await store.executionLedger.verifiedChecksAfterLastMutation(run.id, controller.signal);
    expect(seen).toEqual([controller.signal, controller.signal]);
  });

  it('reports legacy when run has events from before ledger existed', async () => {
    const { store, dbPath, run, claim } = await startRun();
    store.append(claim, [
      callEvent('c1'),
      { type: 'tool.completed', callId: 'c1', status: 'completed', output: 'ok' },
    ]);
    rawDb(dbPath).prepare('DELETE FROM execution_ledger WHERE run_id = ?').run(run.id);
    const report = await store.executionLedger.verifyRun(run.id);
    expect(report).toEqual({ runId: run.id, status: 'legacy', entries: 0, findings: [] });
  });
});
