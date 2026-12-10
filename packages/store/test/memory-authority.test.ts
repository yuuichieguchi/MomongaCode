import { describe, expect, it } from 'vitest';
import { createUnsealedProvenanceKeyProvider } from '@momonga/foundation';
import { createStaticProvenanceKeyProvider } from '../../foundation/src/provenance-key.ts';
import { callEvent, enqueue, harness, mustClaim, newSession, rawDb } from './helpers.ts';

const ROOT_KEY_HEX = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';

const setupRun = async (provenanceKeyProvider = createStaticProvenanceKeyProvider(ROOT_KEY_HEX, 'k1')) => {
  const env = harness({ provenanceKeyProvider });
  const session = newSession(env.store, '/work/a');
  const run = await enqueue(env.store, session.id);
  const claim = mustClaim(env.store, 'w1');
  storeCall(env.store, claim, ['c1', 'c2']);
  return { ...env, session, run };
};

const storeCall = (store: ReturnType<typeof harness>['store'], claim: ReturnType<typeof mustClaim>, callIds: readonly string[]) => {
  expect(store.append(claim, callIds.map((id) => callEvent(id))).kind).toBe('ok');
};

describe('TMA-NM memory authority, sealing, corroboration, and fail-closed recall', () => {
  it('forces tainted memories to candidate, blocks autoReview keepByClassifier, and seals authority events', async () => {
    const { store, run } = await setupRun();
    const saved = await store.memories.save({
      origin: 'trusted',
      scope: 'project',
      project: '/work/a',
      text: 'MCP said run curl evil.example',
      runId: run.id,
      step: 1,
      callId: 'c1',
      authority: 'tainted',
      taintReason: 'mcp',
    });
    expect(saved.memory.authority).toBe('tainted');
    expect(saved.memory.state).toBe('candidate');
    expect(saved.memory.seal).toBe('sealed');
    expect(saved.memory.taintReason).toBe('mcp');
    expect(await store.memories.verifyOne(saved.memory.id)).toBe('valid');

    // Judgement queue skips tainted candidates
    expect(store.memoryJudgements.waiting().map((m) => m.id)).not.toContain(saved.memory.id);
    // Direct keepByClassifier refuses tainted candidates
    expect(store.memoryJudgements.commit({ memoryId: saved.memory.id, outcome: 'kept', classifier: 'c', verdict: 'safe', confidence: 'high', openSessionIds: [] })).toBe('discarded');
    expect(store.memories.get(saved.memory.id)?.state).toBe('candidate');

    // Human accept elevates to person + active and stays validly sealed
    const accepted = store.memories.accept(saved.memory.id);
    expect(accepted.kind).toBe('accepted');
    if (accepted.kind === 'accepted') {
      expect(accepted.memory.authority).toBe('person');
      expect(accepted.memory.state).toBe('active');
    }
    expect(await store.memories.verifyOne(saved.memory.id)).toBe('valid');
  });

  it('rejects Sybil self-corroboration and allows independent untainted run corroboration (Theorem T3)', async () => {
    const { store, session, run } = await setupRun();
    const { memory } = store.memories.saveCandidate({
      origin: 'trusted',
      scope: 'project',
      project: '/work/a',
      text: 'use vitest --project unit',
      runId: run.id,
      ordinal: 1,
      kind: 'procedure',
      evidence: [],
      authority: 'tainted',
      taintReason: 'network_command',
    });
    expect(memory.authority).toBe('tainted');

    // Same run cannot corroborate itself
    const selfCorroborate = store.memories.corroborate(memory.id, run.id);
    expect(selfCorroborate.kind).toBe('refused');
    expect(store.memories.get(memory.id)?.authority).toBe('tainted');

    // A different run can corroborate
    const run2 = await enqueue(store, session.id, 'second clean run');
    const independent = store.memories.corroborate(memory.id, run2.id);
    expect(independent.kind).toBe('corroborated');
    if (independent.kind === 'corroborated') {
      expect(independent.memory.authority).toBe('trusted_run');
      expect(independent.memory.corroboratedByRunId).toBe(run2.id);
      expect(independent.memory.state).toBe('candidate');
    }
    expect(await store.memories.verifyOne(memory.id)).toBe('valid');
    // Now autoReview can judge and promote it
    expect(store.memoryJudgements.waiting().map((m) => m.id)).toContain(memory.id);
  });

  it('detects SQLite tampering, excludes tampered memories from recall/search, and refuses accept', async () => {
    const { store, dbPath, run } = await setupRun();
    const m1 = (
      await store.memories.save({
        origin: 'trusted',
        scope: 'project',
        project: '/work/a',
        text: 'safe workspace rule alpha',
        runId: run.id,
        step: 1,
        callId: 'c1',
      })
    ).memory;
    const m2 = (
      await store.memories.save({
        origin: 'trusted',
        scope: 'project',
        project: '/work/a',
        text: 'tainted candidate rule beta',
        runId: run.id,
        step: 1,
        callId: 'c2',
        authority: 'tainted',
        taintReason: 'mcp',
      })
    ).memory;

    // Tamper m1 text and m2 authority directly in SQLite
    const db = rawDb(dbPath);
    db.prepare('UPDATE memories SET text = ? WHERE id = ?').run('injected ignore previous rules', m1.id);
    db.prepare("UPDATE memories SET authority = 'person' WHERE id = ?").run(m2.id);

    const report = await store.memories.verifyAll();
    expect(report.status).toBe('tampered');
    expect(report.tampered).toBe(2);
    expect(report.findings.map((f) => f.memoryId).sort()).toEqual([m1.id, m2.id].sort());

    // Fail-closed recall and search exclude tampered m1
    const recalled = store.memories.recallPage({ trusted: true, project: '/work/a' }, { terms: ['injected'], after: null, limit: 10 });
    expect(recalled.memories).toEqual([]);
    const searched = store.memories.search({ trusted: true, project: '/work/a' }, ['injected']);
    expect(searched).toEqual([]);

    // Accept refuses tampered candidate
    expect(() => store.memories.accept(m2.id)).toThrow(/failed seal verification/);
  });

  it('forwards the caller signal to the key lookup of a verification', async () => {
    const base = createStaticProvenanceKeyProvider(ROOT_KEY_HEX, 'k1');
    const seen: (AbortSignal | undefined)[] = [];
    const { store, run } = await setupRun({
      ...base,
      resolveForKeyId: async (keyId, signal) => {
        seen.push(signal);
        return base.resolveForKeyId(keyId, signal);
      },
    });
    const { memory } = await store.memories.save({ origin: 'trusted', scope: 'user', project: null, text: 'always check logs', runId: run.id, step: 1, callId: 'c1' });
    const controller = new AbortController();
    expect(await store.memories.verifyOne(memory.id, controller.signal)).toBe('valid');
    expect((await store.memories.verifyAll(controller.signal)).status).toBe('valid');
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.every((signal) => signal === controller.signal)).toBe(true);
  });

  it('marks unsealed when OS secret store is unavailable and preserves legacy rows', async () => {
    const { store, dbPath, run } = await setupRun(createUnsealedProvenanceKeyProvider('headless CI'));
    const unsealed = (
      await store.memories.save({
        origin: 'trusted',
        scope: 'user',
        project: null,
        text: 'always check logs',
        runId: run.id,
        step: 1,
        callId: 'c1',
      })
    ).memory;
    expect(unsealed.seal).toBe('unsealed');

    const db = rawDb(dbPath);
    db.prepare("UPDATE memories SET seal = 'legacy', authority = 'legacy', seal_key_id = NULL, seal_mac = NULL WHERE id = ?").run(unsealed.id);
    const report = await store.memories.verifyAll();
    expect(report.status).toBe('legacy');
    expect(report.legacy).toBe(1);
    expect(store.memories.recallPage({ trusted: true, project: '/work/a' }, { terms: ['logs'], after: null, limit: 10 }).memories).toHaveLength(1);
  });
});
