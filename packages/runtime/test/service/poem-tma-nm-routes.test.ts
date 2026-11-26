import { describe, expect, it } from 'vitest';
import { rawDb } from '../../../store/test/helpers.ts';
import { expectSchema, startService } from './helpers.ts';

describe('PoEM + TMA-NM service routes', () => {
  it('verifies memories via GET /v1/memories/verify and detects tampering', async () => {
    const env = await startService({ fakeTimers: true });
    const session = await env.createSession();
    const run = await env.createRun(session.id);
    const claim = env.claimRun(run.id);
    env.append(claim, [
      { type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'MemorySave', kind: 'other', title: 'Save', rawInput: {} },
    ]);
    const saved = await env.store.memories.save({
      origin: 'trusted',
      scope: 'project',
      project: session.cwd,
      text: 'build uses npm',
      runId: run.id,
      step: 1,
      callId: 'c1',
      authority: 'tainted',
      taintReason: 'mcp (mcp__docs__get)',
    });
    expect(saved.memory.state).toBe('candidate');

    const verifyOk = await env.http('GET', '/v1/memories/verify');
    expect(verifyOk.status).toBe(200);
    expect(verifyOk.json.status).toBe('unsealed');
    expect(verifyOk.json.tampered).toBe(0);
    expect(verifyOk.json.unsealed).toBe(1);

    const accepted = await env.http('POST', `/v1/memories/${saved.memory.id}/accept`, { headers: { 'x-momonga-person': '1' } });
    expect(accepted.status).toBe(200);
    expect(accepted.json.memory.authority).toBe('person');
    expect(accepted.json.memory.state).toBe('active');
    expectSchema('MemoryResponse', accepted.json);

    rawDb(env.layout.dbPath).prepare('UPDATE memories SET authority = ? WHERE id = ?').run('trusted_run', saved.memory.id);

    const verifyTampered = await env.http('GET', '/v1/memories/verify');
    expect(verifyTampered.status).toBe(200);
    expect(verifyTampered.json.status).toBe('tampered');
    expect(verifyTampered.json.tampered).toBe(1);
    expect(verifyTampered.json.findings[0]?.memoryId).toBe(saved.memory.id);
  });

  it('verifies run execution ledger via GET /v1/runs/:id/ledger/verify and detects tampering', async () => {
    const env = await startService({ fakeTimers: true });
    const session = await env.createSession();
    const run = await env.createRun(session.id);

    const missing = await env.http('GET', '/v1/runs/0193a1b2-0000-7000-8000-00000000dead/ledger/verify');
    expect(missing.status).toBe(404);

    await env.store.executionLedger.append(run.id, {
      eventSeq: 1,
      kind: 'verification.completed',
      payload: { conditionId: 'test', command: 'npm test', outcome: 'passed', exitCode: 0, mutationSeq: 0 },
    });

    const verifyOk = await env.http('GET', `/v1/runs/${run.id}/ledger/verify`);
    expect(verifyOk.status).toBe(200);
    expect(verifyOk.json.status).toBe('unsealed');
    expect(verifyOk.json.entries).toBe(1);
    expect(verifyOk.json.findings).toEqual([]);

    rawDb(env.layout.dbPath).prepare('UPDATE execution_ledger SET payload_json = ? WHERE run_id = ?').run('{"tampered":true}', run.id);

    const verifyTampered = await env.http('GET', `/v1/runs/${run.id}/ledger/verify`);
    expect(verifyTampered.status).toBe(200);
    expect(verifyTampered.json.status).toBe('tampered');
    expect(verifyTampered.json.findings.length).toBeGreaterThan(0);
  });
});
