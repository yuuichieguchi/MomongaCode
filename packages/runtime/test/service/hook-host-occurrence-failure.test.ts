import { describe, expect, it } from 'vitest';
import { ConfigError } from '@momonga/config';
import type { RuntimeStore } from '@momonga/store';
import { rawDb } from '../../../store/test/helpers.ts';
import { recordNewerMigration } from '../../../store/test/compat/fixtures.ts';
import { hostHarness, mustClaim, newSession, row } from './hook-host-fixtures.ts';

const failRun = async (store: RuntimeStore, sessionId: string): Promise<void> => {
  const created = await store.createRunAndEnqueue(sessionId, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {} });
  if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
  const claim = mustClaim(store, 'w1');
  const ended = await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'server_error', message: 'x' } });
  if (ended.kind !== 'ok') throw new Error(`expected FAILED, got ${ended.kind}`);
};

describe('§5.2 an occurrence the host cannot reach', () => {
  it('leaves the other sessions\' occurrences reached and the waiting rows started, and reports the error', async () => {
    const failure = new Error('the settings of the session could not be read');
    const unreadable: { sessionId: string | undefined } = { sessionId: undefined };
    const h = hostHarness({
      hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'ended.sh' }] }] } as never,
      hooksOf: async (sessionId, settings) => {
        if (sessionId === unreadable.sessionId) throw failure;
        return settings;
      },
    });
    const broken = newSession(h.store);
    const other = newSession(h.store);
    unreadable.sessionId = broken.id;
    await failRun(h.store, broken.id);
    await failRun(h.store, other.id);
    h.store.hookHost.write(broken.id, [row({ kind: 'event', command: 'waiting.sh' })]);
    await h.tick();
    expect(h.store.hookHost.unreached().map((occurrence) => occurrence.sessionId)).toEqual([broken.id]);
    expect(h.runner.commands().sort()).toEqual(['ended.sh', 'waiting.sh']);
    expect(h.errors).toEqual([failure]);
  });

  it('reaches an occurrence whose settings cannot be read with no rows, reports it once, and goes on with the later occurrences', async () => {
    const failure = new ConfigError('/work/a/.momonga/settings.json: not JSON');
    let unreadable = true;
    const h = hostHarness({
      hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'ended.sh' }] }] } as never,
      hooksOf: async (_sessionId, settings) => {
        if (unreadable) throw failure;
        return settings;
      },
    });
    const session = newSession(h.store);
    await failRun(h.store, session.id);
    await h.tick();
    expect(h.store.hookHost.unreached()).toEqual([]);
    expect(h.store.hookHost.rowsOf(session.id)).toEqual([]);
    expect(h.errors).toEqual([failure]);
    unreadable = false;
    await failRun(h.store, session.id);
    await h.tick();
    expect(h.errors).toEqual([failure]);
    expect(h.runner.commands()).toEqual(['ended.sh']);
  });

  it('leaves an occurrence of an event a newer build wrote unreached, reports nothing, and reaches the later occurrences of its session', async () => {
    const h = hostHarness({ hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'ended.sh' }] }] } as never });
    const session = newSession(h.store);
    await failRun(h.store, session.id);
    const [occurrence] = h.store.hookHost.unreached();
    const db = rawDb(h.dbPath!);
    recordNewerMigration(db);
    db.exec('PRAGMA ignore_check_constraints = ON');
    db.prepare("UPDATE hook_occurrences SET event = 'fromANewerBuild' WHERE id = ?").run(occurrence!.id);
    db.close();
    await failRun(h.store, session.id);
    await h.tick();
    await h.tick();
    expect(h.store.hookHost.unreached()).toEqual([]);
    expect(rawDb(h.dbPath!).prepare('SELECT reached FROM hook_occurrences WHERE id = ?').get(occurrence!.id)).toEqual({ reached: 0 });
    expect(h.runner.commands()).toEqual(['ended.sh']);
    expect(h.errors).toEqual([]);
  });
});
