import { describe, expect, it } from 'vitest';
import { attach, hookRecords, hostHarness, newSession, openStoreAt, row, settle } from './hook-host-fixtures.ts';
import { harness } from '../../../store/test/helpers.ts';

describe('§5.1 only the serving generation runs rows', () => {
  it('starts a waiting row at a tick of the serving generation', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'a.sh' })]);
    await h.tick();
    expect(h.runner.commands()).toEqual(['a.sh']);
  });

  it('starts no row once it began to retire', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const retired = h.host.retire();
    await settle();
    h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'a.sh' }), row({ kind: 'queue', command: 'q.sh' })]);
    await h.tick();
    await retired;
    expect(h.runner.commands()).toEqual([]);
    expect(h.store.hookHost.rowsOf(session.id).map((candidate) => candidate.status)).toEqual(['waiting', 'waiting']);
  });
});

describe('§5.2 queue rows', () => {
  it('runs one at a time per session in seq order, and each at most once', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'a.sh' }), row({ kind: 'queue', command: 'b.sh' })]);
    await h.tick();
    expect(h.runner.commands()).toEqual(['a.sh']);
    h.runner.of('a.sh').exit(0);
    await settle();
    await h.tick();
    expect(h.runner.commands()).toEqual(['a.sh', 'b.sh']);
    h.runner.of('b.sh').exit(1);
    await settle();
    await h.tick();
    await h.tick();
    expect(h.runner.commands()).toEqual(['a.sh', 'b.sh']);
  });

  it('runs the queues of two sessions side by side', async () => {
    const h = hostHarness();
    const one = newSession(h.store);
    const two = newSession(h.store, '/work/b');
    h.store.hookHost.write(one.id, [row({ kind: 'queue', command: 'one.sh' })]);
    h.store.hookHost.write(two.id, [row({ kind: 'queue', command: 'two.sh' })]);
    await h.tick();
    expect(h.runner.commands().sort()).toEqual(['one.sh', 'two.sh']);
  });
});

describe('§5.2 event rows', () => {
  it('runs the rows of one event in parallel', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'a.sh' }), row({ kind: 'event', command: 'b.sh' })]);
    await h.tick();
    expect(h.runner.commands().sort()).toEqual(['a.sh', 'b.sh']);
  });

  it('completes the row on any own ending and does not run it again', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'a.sh' })]).written;
    await h.tick();
    h.runner.of('a.sh').exit(1, { stderr: 'boom' });
    await settle();
    await h.tick();
    expect(h.store.hookHost.get(written!.id)?.status).toBe('done');
    expect(h.runner.commands()).toEqual(['a.sh']);
  });
});

describe('§5.2 wake rows hold while the record follows and is not closed', () => {
  it('stops the command when its record closes and records nothing', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    h.store.hookHost.write(session.id, [row({ kind: 'wake', event: 'SessionStart', command: 'wake.sh', clientId: tui.clientId })]);
    await h.tick();
    expect(h.runner.of('wake.sh').stopped()).toBe(false);
    h.store.clients.detach(tui.clientId, 'other');
    await h.tick();
    expect(h.runner.of('wake.sh').stopped()).toBe(true);
    expect(h.records).toEqual([]);
    expect(h.wakes).toEqual([]);
  });

  it('keeps running while the record is awaiting', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    h.store.hookHost.write(session.id, [row({ kind: 'wake', event: 'SessionStart', command: 'wake.sh', clientId: tui.clientId })]);
    await h.tick();
    h.store.clients.streamEnded(tui.clientId, 'holder');
    await h.tick();
    expect(h.runner.of('wake.sh').stopped()).toBe(false);
  });
});

describe('§5.2 timeout', () => {
  it('bounds each execution by the timeout of the item the row carries', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'slow.sh', timeout: 7 })]);
    await h.tick();
    expect(h.runner.of('slow.sh').request.timeoutMs).toBe(7_000);
  });

  it('keeps the timeout of the row when the settings changed after its event', async () => {
    const h = hostHarness({ hooks: { Notification: [{ hooks: [{ type: 'command', command: 'slow.sh', timeout: 9 }] }] } as never });
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'slow.sh', timeout: 7 })]);
    await h.tick();
    expect(h.runner.of('slow.sh').request.timeoutMs).toBe(7_000);
  });

  it('defaults the bound to 600 s', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event' })]);
    await h.tick();
    expect(h.runner.of('notify.sh').request.timeoutMs).toBe(600_000);
  });

  it('ends a timed-out row as done, records the timeout and never runs it again', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'slow.sh' })]).written;
    await h.tick();
    h.runner.of('slow.sh').timeOut();
    await settle();
    await h.tick();
    expect(h.store.hookHost.get(written!.id)?.status).toBe('done');
    expect(h.runner.commands()).toEqual(['slow.sh']);
    expect(h.records.filter((entry) => entry.type === 'hook').map((entry) => entry.type === 'hook' && entry.execution.outcome)).toEqual(['timed_out']);
  });
});

describe('§5.2 a row whose generation is gone (C2 row d)', () => {
  const orphaned = async (kind: 'queue' | 'event') => {
    const one = hostHarness({ generation: 1 });
    const session = newSession(one.store);
    const [written] = one.store.hookHost.write(session.id, [row({ kind, command: 'left.sh' })]).written;
    one.store.hookHost.start(written!.id, 1);
    one.store.close();
    const store = openStoreAt(one.dbPath!, one.clock, { generation: 2 });
    const two = hostHarness({ generation: 2, store, clock: one.clock, notLive: [1] });
    await two.tick();
    return { two, written: written!, session };
  };

  it('reaps the marked processes of that generation before it runs the row again', async () => {
    const { two } = await orphaned('event');
    expect(two.log).toEqual(['reap 1', 'start left.sh']);
  });

  it('drops a queue row and never runs it', async () => {
    const { two, written } = await orphaned('queue');
    expect(two.reaped).toEqual([1]);
    expect(two.runner.commands()).toEqual([]);
    expect(two.store.hookHost.get(written.id)?.status).toBe('dropped');
  });

  it('reaps a gone generation once, not at every tick', async () => {
    const { two } = await orphaned('event');
    await two.tick();
    expect(two.reaped).toEqual([1]);
  });
});

describe('§5.2 retiring', () => {
  it('lets running queue and event commands finish and resolves only after them', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'q.sh' }), row({ kind: 'event', command: 'e.sh' })]);
    await h.tick();
    let retired = false;
    const retiring = h.host.retire().then(() => {
      retired = true;
    });
    await settle();
    expect(h.runner.of('q.sh').stopped()).toBe(false);
    expect(h.runner.of('e.sh').stopped()).toBe(false);
    expect(retired).toBe(false);
    h.runner.of('q.sh').exit(0);
    await settle();
    expect(retired).toBe(false);
    h.runner.of('e.sh').exit(0);
    await retiring;
    expect(retired).toBe(true);
  });

  it('stops permission and wake commands and releases their rows', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    const [wake] = h.store.hookHost.write(session.id, [row({ kind: 'wake', event: 'SessionStart', command: 'wake.sh', clientId: tui.clientId })]).written;
    await h.tick();
    await h.host.retire();
    expect(h.runner.of('wake.sh').stopped()).toBe(true);
    expect(h.store.hookHost.get(wake!.id)?.status).toBe('waiting');
    expect(h.records).toEqual([]);
    expect(h.finishesOf(wake!.id)).toEqual([]);
    expect(h.released.mock.calls).toEqual([[wake!.id, 1]]);
  });

  it('applies a wake exit 2 that arrives while the retiring generation is stopping the command', async () => {
    const h = hostHarness({ endOnStop: false });
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'wake', event: 'SessionStart', command: 'wake.sh', clientId: tui.clientId })]).written;
    await h.tick();
    const retiring = h.host.retire();
    await settle();
    expect(h.runner.of('wake.sh').stopped()).toBe(true);
    h.runner.of('wake.sh').exit(2, { stderr: ' ping ' });
    await retiring;
    expect(h.wakes).toEqual([{ rowId: written!.id, sessionId: session.id, clientId: tui.clientId, text: 'Hook "wake.sh" woke the session:\nping' }]);
  });
});

describe('§5.2 how a command ended decides', () => {
  it('uses the exit code and output of a command that exited by itself after a stop was asked', async () => {
    const h = hostHarness({ endOnStop: false });
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    h.store.hookHost.write(session.id, [row({ kind: 'wake', event: 'SessionStart', command: 'wake.sh', clientId: tui.clientId })]);
    await h.tick();
    const stopping = h.host.stop();
    await settle();
    h.runner.of('wake.sh').exit(1, { stderr: 'own failure' });
    await stopping;
    expect(h.records.map((entry) => entry.type === 'hook' && { mode: entry.execution.mode, outcome: entry.execution.outcome, exitCode: entry.execution.exitCode })).toEqual([{ mode: 'rewake', outcome: 'error', exitCode: 1 }]);
  });

  it('has no result for a command ended by the stop sequence', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'e.sh' })]).written;
    await h.tick();
    await h.host.stop();
    expect(h.runner.of('e.sh').stopped()).toBe(true);
    expect(h.records).toEqual([]);
    expect(h.finishesOf(written!.id)).toEqual([]);
  });
});

describe('§5.2 §9.3 how an ending reaches the store', () => {
  it('finishes the row as exited with the exit code of a command that exited by itself', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'e.sh' })]).written;
    await h.tick();
    h.runner.of('e.sh').exit(3, { stderr: 'three' });
    await settle();
    expect(h.finishesOf(written!.id)).toEqual([{ generation: 1, ending: { kind: 'exited', code: 3 } }]);
  });

  it('finishes the row as signaled for a signal the host did not send, and records a failure', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'e.sh' })]).written;
    await h.tick();
    h.runner.of('e.sh').signal('SIGSEGV');
    await settle();
    expect(h.finishesOf(written!.id)).toEqual([{ generation: 1, ending: { kind: 'signaled', signal: 'SIGSEGV' } }]);
    expect(hookRecords(h.records).map((entry) => ({ command: entry.execution.command, outcome: entry.execution.outcome, mode: entry.execution.mode }))).toEqual([{ command: 'e.sh', outcome: 'error', mode: 'awaited' }]);
    expect(hookRecords(h.records)[0]?.execution.message).toContain('SIGSEGV');
  });

  it('finishes the row as spawn_error for a command that could not start, and records an error with the reason', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'e.sh' })]).written;
    await h.tick();
    h.runner.of('e.sh').notStarted('ENOENT: no such file');
    await settle();
    expect(h.finishesOf(written!.id)).toEqual([{ generation: 1, ending: { kind: 'spawn_error' } }]);
    expect(hookRecords(h.records).map((entry) => entry.execution.outcome)).toEqual(['error']);
    expect(hookRecords(h.records)[0]?.execution.message).toContain('ENOENT: no such file');
  });

  it('finishes the row as timed_out at its timeout', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'slow.sh' })]).written;
    await h.tick();
    h.runner.of('slow.sh').timeOut();
    await settle();
    expect(h.finishesOf(written!.id)).toEqual([{ generation: 1, ending: { kind: 'timed_out' } }]);
  });

  it('calls no finish for a command the host stopped because the condition ended', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'wake', event: 'SessionStart', command: 'wake.sh', clientId: tui.clientId })]).written;
    await h.tick();
    h.store.clients.detach(tui.clientId, 'other');
    await h.tick();
    expect(h.runner.of('wake.sh').stopped()).toBe(true);
    expect(h.finishesOf(written!.id)).toEqual([]);
    expect(h.records).toEqual([]);
  });
});

describe('§5.2 daemon stop (K18d)', () => {
  it('stops every host command when the generation stops', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'q.sh' }), row({ kind: 'event', command: 'e.sh' }), row({ kind: 'wake', event: 'SessionStart', command: 'w.sh', clientId: tui.clientId })]);
    await h.tick();
    await h.host.stop();
    expect(h.runner.started.map((entry) => entry.stopped())).toEqual([true, true, true]);
  });

  it('drops waiting and running queue rows at a cold start and runs the other rows', async () => {
    const one = hostHarness({ generation: 1 });
    const session = newSession(one.store);
    const { written } = one.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'run.sh' }), row({ kind: 'queue', command: 'wait.sh' }), row({ kind: 'event', command: 'end.sh' })]);
    await one.tick();
    await one.host.stop();
    one.store.close();
    const store = openStoreAt(one.dbPath!, one.clock, { generation: 2 });
    store.hookHost.generationStarted([]);
    const two = hostHarness({ generation: 2, store, clock: one.clock, notLive: [1] });
    await two.tick();
    expect(written.map((candidate) => two.store.hookHost.get(candidate.id)?.status)).toEqual(['dropped', 'dropped', 'running']);
    expect(two.runner.commands()).toEqual(['end.sh']);
  });

  it('runs a queue row written after a cold start generation started, before its host started', async () => {
    const base = harness({ generation: 1 });
    base.store.hookHost.generationStarted([]);
    const session = newSession(base.store);
    const { written } = base.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'fresh.sh' })]);
    const h = hostHarness({ store: base.store, clock: base.clock });
    await h.tick();
    expect(h.store.hookHost.get(written[0]!.id)?.status).toBe('running');
    expect(h.runner.commands()).toEqual(['fresh.sh']);
  });

  it('drops nothing when it starts beside a generation that is serving or retiring', async () => {
    const one = hostHarness({ generation: 1 });
    const session = newSession(one.store);
    const { written } = one.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'run.sh' }), row({ kind: 'queue', command: 'wait.sh' })]);
    await one.tick();
    const two = hostHarness({ generation: 2, store: one.store, clock: one.clock });
    await two.tick();
    expect(written.map((candidate) => two.store.hookHost.get(candidate.id)?.status)).toEqual(['running', 'waiting']);
    expect(two.runner.commands()).toEqual([]);
  });
});
