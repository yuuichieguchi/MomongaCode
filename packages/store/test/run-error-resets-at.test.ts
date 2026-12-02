import { describe, expect, it } from 'vitest';
import { enqueue, harness, mustClaim, newSession, rawDb } from './helpers.ts';
import type { Harness } from './helpers.ts';

const PLAN = { profile: 'claude-code', account: 'claude-code' };
const RESETS_AT = 1_800_003_600_000;

const stoppedRun = async (h: Harness, error: Record<string, unknown>): Promise<string> => {
  const run = await enqueue(h.store, newSession(h.store).id);
  const claim = mustClaim(h.store, 'w1');
  expect((await h.store.transition(claim, ['RUNNING'], 'STOPPED', { stopReason: 'usage_limit', error } as never)).kind).toBe('ok');
  return run.id;
};

describe('a stored run error keeps the end of the usage window the stopping answer stated (sign-in.md 7.2)', () => {
  it('reads back resetsAt with the plan of a usage stop', async () => {
    const h = harness();
    const error = { code: 'plan_usage_limit', message: 'm', plan: PLAN, resetsAt: RESETS_AT };
    const id = await stoppedRun(h, error);
    expect(h.store.getRun(id)?.error).toEqual(error);
  });

  it('reads back resetsAt on an error with no plan, and no resetsAt key when none was written', async () => {
    const h = harness();
    const withReset = await stoppedRun(h, { code: 'plan_usage_limit', message: 'm', resetsAt: RESETS_AT });
    expect(h.store.getRun(withReset)?.error).toEqual({ code: 'plan_usage_limit', message: 'm', resetsAt: RESETS_AT });
    const plain = await stoppedRun(h, { code: 'plan_usage_limit', message: 'm' });
    expect(h.store.getRun(plain)?.error).toEqual({ code: 'plan_usage_limit', message: 'm' });
  });

  it.for(['1.5', '"1800003600000"', 'null', 'true', '{}'])('refuses the stored resetsAt %s as a corrupt row', async (resetsAt) => {
    const h = harness();
    const id = await stoppedRun(h, { code: 'c', message: 'm' });
    rawDb(h.dbPath).prepare('UPDATE runs SET error_json = ? WHERE id = ?').run(`{"code":"c","message":"m","resetsAt":${resetsAt}}`, id);
    expect(() => h.store.getRun(id)).toThrow(/column error_json must hold .*resetsAt/);
  });
});
