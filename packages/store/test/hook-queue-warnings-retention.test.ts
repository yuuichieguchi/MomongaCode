import { describe, expect, it } from 'vitest';
import { NEVER_CANCELLED } from '@momonga/testkit';
import type { HostRowInput, RuntimeStore } from '@momonga/store';
import { cancelToEnd, enqueue, harness, newSession, rawDb } from './helpers.ts';
import { attach, row } from './client-fixtures.ts';

const DAY_MS = 86_400_000;
const PERIOD_DAYS = 30;

const overflow = (store: RuntimeStore, sessionId: string, owner: Pick<HostRowInput, 'runId' | 'clientId'>): (string | null)[] => {
  store.hookHost.write(sessionId, Array.from({ length: 256 }, (_, index) => row({ kind: 'queue', command: `w${index}.sh`, ...owner })));
  return store.hookHost.write(sessionId, [row({ kind: 'queue', ...owner }), row({ kind: 'queue', ...owner })]).dropped.map((dropped) => dropped.warning);
};

const warningsOf = (dbPath: string): number => Number(rawDb(dbPath).prepare('SELECT COUNT(*) AS n FROM hook_queue_warnings').get()?.['n']);

describe('hook queue drop warnings under retention', () => {
  it('warns once per run and once per client record, and retention deletes those records with their session and run', async () => {
    const { store, clock, dbPath } = harness({ generation: 1 });
    const old = newSession(store, '/work/old');
    const run = await enqueue(store, old.id);
    const client = attach(store, old.id);
    expect(overflow(store, old.id, { runId: run.id, clientId: null }).map((warning) => warning !== null)).toEqual([true, false]);
    expect(overflow(store, old.id, { runId: null, clientId: client.clientId }).map((warning) => warning !== null)).toEqual([true, false]);
    expect(warningsOf(dbPath)).toBe(2);
    await cancelToEnd(store, run.id);
    store.clients.detach(client.clientId, 'gone');
    clock.advance((PERIOD_DAYS + 1) * DAY_MS);
    const report = await store.retention.sweep({ periodMs: PERIOD_DAYS * DAY_MS, purges: [] }, NEVER_CANCELLED);
    expect(report.sessionsDeleted).toBe(1);
    expect(warningsOf(dbPath)).toBe(0);
  });
});
