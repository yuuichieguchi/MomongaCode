import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { attach, hookRecords, hostHarness, newSession, openStoreAt, row, settle, until } from './hook-host-fixtures.ts';
import type { WakeAdmission } from './hook-host-fixtures.ts';

const withWake = async (wake?: () => WakeAdmission) => {
  const h = hostHarness(wake === undefined ? {} : { wake });
  const session = newSession(h.store);
  const tui = attach(h.store, session.id);
  const [written] = h.store.hookHost.write(session.id, [row({ kind: 'wake', event: 'SessionStart', command: 'wake.sh', clientId: tui.clientId })]).written;
  await h.tick();
  return { h, session, tui, written: written! };
};

describe('§8 exit code 2 wakes the session', () => {
  it('adds an inbox row with the prompt and the trimmed stderr, carrying the row client', async () => {
    const { h, session, tui, written } = await withWake();
    h.runner.of('wake.sh').exit(2, { stderr: '\n  new message from worker 3 \n', stdout: 'ignored' });
    await until(() => h.records.length > 0, 'the rewake record after the store applied the wake');
    expect(h.wakes).toEqual([{ rowId: written.id, sessionId: session.id, clientId: tui.clientId, text: 'Hook "wake.sh" woke the session:\nnew message from worker 3' }]);
    expect(hookRecords(h.records).map((entry) => ({ mode: entry.execution.mode, exitCode: entry.execution.exitCode }))).toEqual([{ mode: 'rewake', exitCode: 2 }]);
    expect(h.finishesOf(written.id)).toEqual([]);
    expect(h.store.listRuns(session.id).map((run) => run.clientId)).toEqual([tui.clientId]);
  });

  it('takes the trimmed stdout when stderr is empty after trimming', async () => {
    const { h, session, tui, written } = await withWake();
    h.runner.of('wake.sh').exit(2, { stderr: '   ', stdout: ' from stdout\n' });
    await until(() => h.wakes.length > 0 && h.records.length > 0, 'the wake applied by the store');
    expect(h.wakes).toEqual([{ rowId: written.id, sessionId: session.id, clientId: tui.clientId, text: 'Hook "wake.sh" woke the session:\nfrom stdout' }]);
  });

  it('wakes nothing when the record closed before the exit was recorded', async () => {
    const h = hostHarness({ endOnStop: false });
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'wake', event: 'SessionStart', command: 'wake.sh', clientId: tui.clientId })]).written;
    await h.tick();
    h.store.clients.detach(tui.clientId, 'other');
    const wakes = vi.spyOn(h.store.hookHost, 'wake');
    h.runner.of('wake.sh').exit(2, { stderr: 'late' });
    await settle();
    for (const result of wakes.mock.results) await result.value;
    await settle();
    expect(h.store.inbox.list(session.id)).toEqual([]);
    expect(h.store.listRuns(session.id)).toEqual([]);
    expect(h.records).toEqual([]);
    expect(h.finishesOf(written!.id).filter((call) => call.ending.kind === 'exited')).toEqual([]);
  });

  it('asks the admission once with the row and records nothing when it answers that the condition ended', async () => {
    const { h, session, tui, written } = await withWake(() => ({ kind: 'condition_ended' }));
    h.runner.of('wake.sh').exit(2, { stderr: 'ping' });
    await settle();
    expect(h.wakes).toEqual([{ rowId: written.id, sessionId: session.id, clientId: tui.clientId, text: 'Hook "wake.sh" woke the session:\nping' }]);
    expect(h.records).toEqual([]);
    expect(h.finishesOf(written.id)).toEqual([]);
  });
});

describe('§8 and §9.3 other endings of a wake hook', () => {
  it('wakes nothing on exit 0 and records a rewake success', async () => {
    const { h } = await withWake();
    h.runner.of('wake.sh').exit(0, { stdout: 'quiet' });
    await settle();
    expect(h.wakes).toEqual([]);
    expect(hookRecords(h.records).map((entry) => ({ mode: entry.execution.mode, outcome: entry.execution.outcome, exitCode: entry.execution.exitCode }))).toEqual([{ mode: 'rewake', outcome: 'success', exitCode: 0 }]);
  });

  it.each([
    ['exit 1', (started: ReturnType<ReturnType<typeof hostHarness>['runner']['of']>) => started.exit(1, { stderr: 'bad' }), 'error'],
    ['a signal', (started: ReturnType<ReturnType<typeof hostHarness>['runner']['of']>) => started.signal('SIGKILL'), 'error'],
    ['its timeout', (started: ReturnType<ReturnType<typeof hostHarness>['runner']['of']>) => started.timeOut(), 'timed_out'],
    ['a start failure', (started: ReturnType<ReturnType<typeof hostHarness>['runner']['of']>) => started.notStarted('ENOENT'), 'error'],
  ] as const)('records one rewake failure on %s', async (_name, end, outcome) => {
    const { h } = await withWake();
    end(h.runner.of('wake.sh'));
    await settle();
    expect(h.wakes).toEqual([]);
    expect(hookRecords(h.records).map((entry) => ({ mode: entry.execution.mode, outcome: entry.execution.outcome, command: entry.execution.command }))).toEqual([{ mode: 'rewake', outcome, command: 'wake.sh' }]);
  });

  it('records the refusal as that hook failure when the inbox holds 20 waiting inputs (D5)', async () => {
    const { h, written } = await withWake(() => ({ kind: 'refused', message: 'the session already has 20 waiting inputs' }));
    h.runner.of('wake.sh').exit(2, { stderr: 'ping' });
    await settle();
    expect(h.wakes).toHaveLength(1);
    expect(h.finishesOf(written.id)).toEqual([]);
    expect(hookRecords(h.records).map((entry) => ({ mode: entry.execution.mode, outcome: entry.execution.outcome, message: entry.execution.message }))).toEqual([{ mode: 'rewake', outcome: 'error', message: 'the session already has 20 waiting inputs' }]);
  });

  it('records nothing for a wake command stopped because its client closed', async () => {
    const { h, tui, written } = await withWake();
    h.store.clients.detach(tui.clientId, 'other');
    await h.tick();
    expect(h.runner.of('wake.sh').stopped()).toBe(true);
    expect(h.records).toEqual([]);
    expect(h.finishesOf(written.id)).toEqual([]);
  });
});

describe('§8 two terminal UIs (C1 D4)', () => {
  it('stops the wake hooks of the closed terminal UI while those of the open one go on', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const a = attach(h.store, session.id);
    const b = attach(h.store, session.id);
    h.store.hookHost.write(session.id, [row({ kind: 'wake', event: 'SessionStart', command: 'a.sh', clientId: a.clientId }), row({ kind: 'wake', event: 'SessionStart', command: 'b.sh', clientId: b.clientId })]);
    await h.tick();
    h.store.clients.detach(a.clientId, 'other');
    await h.tick();
    expect(h.runner.of('a.sh').stopped()).toBe(true);
    expect(h.runner.of('b.sh').stopped()).toBe(false);
  });
});

describe('§8 after a generation switch', () => {
  it('is started again by the new serving generation after the retiring one released it', async () => {
    const one = hostHarness({ generation: 1 });
    const session = newSession(one.store);
    const tui = attach(one.store, session.id);
    one.store.hookHost.write(session.id, [row({ kind: 'wake', event: 'SessionStart', command: 'wake.sh', clientId: tui.clientId })]);
    await one.tick();
    const two = hostHarness({ generation: 2, store: one.store, clock: one.clock });
    await two.tick();
    expect(two.runner.commands()).toEqual([]);
    await one.host.retire();
    await two.tick();
    expect(two.runner.commands()).toEqual(['wake.sh']);
  });

  it('is started again by the serving generation when the generation that ran it is gone', async () => {
    const one = hostHarness({ generation: 1 });
    const session = newSession(one.store);
    const tui = attach(one.store, session.id);
    one.store.hookHost.write(session.id, [row({ kind: 'wake', event: 'SessionStart', command: 'wake.sh', clientId: tui.clientId })]);
    await one.tick();
    one.store.close();
    const store = openStoreAt(one.dbPath!, one.clock, { generation: 2 });
    const two = hostHarness({ generation: 2, store, clock: one.clock, notLive: [1] });
    await two.tick();
    expect(two.log).toEqual(['reap 1', 'start wake.sh']);
  });
});
