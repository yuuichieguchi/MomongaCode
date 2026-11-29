import { describe, expect, it, vi } from 'vitest';
import type { RuntimeStore } from '@momonga/store';
import { attach, enqueue, hookRecords, hostHarness, mustClaim, newSession, pendingApproval, row, settle } from './hook-host-fixtures.ts';

const failRun = async (store: RuntimeStore, sessionId: string, clientId?: string) => {
  const created = await store.createRunAndEnqueue(sessionId, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {}, ...(clientId === undefined ? {} : { clientId }) });
  if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
  const claim = mustClaim(store, 'w1');
  const ended = await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'server_error', message: 'x' } });
  if (ended.kind !== 'ok') throw new Error(`expected FAILED, got ${ended.kind}`);
  return created.run;
};

describe('§6.2 the host reaches a run-end occurrence', () => {
  it('selects the items by the reason matcher and writes a row per way of running', async () => {
    const h = hostHarness({
      hooks: {
        StopFailure: [
          { matcher: 'server_error', hooks: [{ type: 'command', command: 'ended.sh', async: true }, { type: 'command', command: 'event.sh' }, { type: 'command', command: 'wake.sh', asyncRewake: true }] },
          { matcher: 'other_code', hooks: [{ type: 'command', command: 'skipped.sh' }] },
        ],
      } as never,
    });
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    const run = await failRun(h.store, session.id, tui.clientId);
    await h.tick();
    expect(h.store.hookHost.rowsOf(session.id).map((written) => ({ kind: written.kind, command: written.command, runId: written.runId, clientId: written.clientId }))).toEqual([
      { kind: 'queue', command: 'ended.sh', runId: run.id, clientId: tui.clientId },
      { kind: 'event', command: 'event.sh', runId: run.id, clientId: tui.clientId },
      { kind: 'wake', command: 'wake.sh', runId: run.id, clientId: tui.clientId },
    ]);
  });

  it('writes no wake row when the run client is closed when the host reaches the occurrence', async () => {
    const h = hostHarness({ hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'wake.sh', asyncRewake: true }] }] } as never });
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    await failRun(h.store, session.id, tui.clientId);
    h.store.clients.detach(tui.clientId, 'other');
    await h.tick();
    expect(h.store.hookHost.rowsOf(session.id).filter((written) => written.kind === 'wake')).toEqual([]);
  });

  it('runs an async item of the run end before an async item of a later event of the session', async () => {
    const h = hostHarness({ hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'ended.sh', async: true }] }] } as never });
    const session = newSession(h.store);
    await failRun(h.store, session.id);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', event: 'UserPromptSubmit', command: 'next.sh' })]);
    await h.tick();
    expect(h.runner.commands()).toEqual(['ended.sh']);
  });

  it('records the single drop warning on the session when the full queue drops a row at the run end', async () => {
    const h = hostHarness({ hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'ended.sh', async: true }] }] } as never });
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'head.sh', clientId: tui.clientId })]);
    await h.tick();
    expect(h.runner.commands()).toEqual(['head.sh']);
    h.store.hookHost.write(session.id, Array.from({ length: 256 }, (_, index) => row({ kind: 'queue', command: `w${index}.sh`, clientId: tui.clientId })));
    await failRun(h.store, session.id);
    await h.tick();
    expect(h.records.filter((entry) => entry.type === 'warning')).toEqual([{ type: 'warning', target: { sessionId: session.id }, message: 'Dropped a queued async hook "w0.sh" (Notification): the queue of 256 is full.' }]);
  });
});

describe('§7 async queue rows', () => {
  it('turns additionalContext into pending context of the session', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const added = vi.spyOn(h.store.sessionFacts, 'addPendingContext');
    h.store.hookHost.write(session.id, [row({ kind: 'queue', event: 'SessionStart', command: 'q.sh' })]);
    await h.tick();
    h.runner.of('q.sh').exit(0, { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'remember the plan' } }) });
    await settle();
    expect(added.mock.calls).toEqual([[session.id, { event: 'SessionStart', text: 'remember the plan' }]]);
  });

  it('turns plain stdout into pending context of the session', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const added = vi.spyOn(h.store.sessionFacts, 'addPendingContext');
    h.store.hookHost.write(session.id, [row({ kind: 'queue', event: 'SessionStart', command: 'q.sh' })]);
    await h.tick();
    h.runner.of('q.sh').exit(0, { stdout: 'plain words' });
    await settle();
    expect(added.mock.calls).toEqual([[session.id, { event: 'SessionStart', text: 'plain words' }]]);
  });

  it('gives exit code 2 no effect: no wake, no answer', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const record = attach(h.store, session.id);
    const { run, approval } = await pendingApproval(h.store, session.id, record.clientId);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', event: 'PermissionRequest', command: 'q.sh', runId: run.id, clientId: record.clientId, approvalId: approval.id })]);
    await h.tick();
    h.runner.of('q.sh').exit(2, { stderr: 'blocked' });
    await settle();
    expect(h.wakes).toEqual([]);
    expect(h.store.approvals.get(approval.id)?.status).toBe('pending');
  });

  it('gives a decision in its output no effect', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const record = attach(h.store, session.id);
    const { run, approval } = await pendingApproval(h.store, session.id, record.clientId);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', event: 'PermissionRequest', command: 'q.sh', runId: run.id, clientId: record.clientId, approvalId: approval.id })]);
    await h.tick();
    h.runner.of('q.sh').exit(0, { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }) });
    await settle();
    expect(h.store.approvals.get(approval.id)?.status).toBe('pending');
  });
});

describe('§9.3 where a host result is written and what is recorded', () => {
  it('writes an async failure into the journal of its run while the run is not terminal', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const run = await enqueue(h.store, session.id);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', event: 'Stop', command: 'q.sh', runId: run.id })]);
    await h.tick();
    h.runner.of('q.sh').exit(1, { stderr: 'bad' });
    await settle();
    expect(hookRecords(h.records).map((entry) => ({ target: entry.target, mode: entry.execution.mode, outcome: entry.execution.outcome, exitCode: entry.execution.exitCode }))).toEqual([{ target: { runId: run.id }, mode: 'async', outcome: 'error', exitCode: 1 }]);
  });

  it('writes a result as a session event once its run is terminal', async () => {
    const h = hostHarness({ hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'ended.sh', async: true }] }] } as never });
    const session = newSession(h.store);
    await failRun(h.store, session.id);
    await h.tick();
    h.runner.of('ended.sh').timeOut();
    await settle();
    expect(hookRecords(h.records).map((entry) => ({ target: entry.target, mode: entry.execution.mode, outcome: entry.execution.outcome }))).toEqual([{ target: { sessionId: session.id }, mode: 'async', outcome: 'timed_out' }]);
  });

  it('records an async start failure', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'q.sh' })]);
    await h.tick();
    h.runner.of('q.sh').notStarted('ENOENT');
    await settle();
    expect(hookRecords(h.records).map((entry) => ({ mode: entry.execution.mode, outcome: entry.execution.outcome }))).toEqual([{ mode: 'async', outcome: 'error' }]);
  });

  it.each([
    ['queue', 'async'],
    ['event', 'awaited'],
  ] as const)('records the success of a %s row with mode %s', async (kind, mode) => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind, command: 'ok.sh' })]);
    await h.tick();
    h.runner.of('ok.sh').exit(0);
    await settle();
    expect(hookRecords(h.records).map((entry) => ({ target: entry.target, mode: entry.execution.mode, outcome: entry.execution.outcome, exitCode: entry.execution.exitCode }))).toEqual([{ target: { sessionId: session.id }, mode, outcome: 'success', exitCode: 0 }]);
  });

  it('records an event row as awaited', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'e.sh' })]);
    await h.tick();
    h.runner.of('e.sh').exit(1, { stderr: 'bad' });
    await settle();
    expect(hookRecords(h.records).map((entry) => entry.execution.mode)).toEqual(['awaited']);
  });

  it('writes no record for a command MomongaCode stopped (C4)', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'q.sh' }), row({ kind: 'event', command: 'e.sh' })]);
    await h.tick();
    await h.host.stop();
    expect(h.records).toEqual([]);
  });
});

describe('§6.4 Notification rows', () => {
  it('are not stopped when the wait ends and end by their own timeout', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const record = attach(h.store, session.id);
    const { run, approval } = await pendingApproval(h.store, session.id, record.clientId);
    h.store.hookHost.write(session.id, [row({ kind: 'event', event: 'Notification', command: 'notify.sh', runId: run.id, clientId: record.clientId, payload: { notification_type: 'permission_prompt', message: 'MomongaCode needs your permission to use Write' } })]);
    await h.tick();
    await h.store.resolveApproval(approval.id, 'allow_once', 'tui');
    await h.tick();
    expect(h.runner.of('notify.sh').stopped()).toBe(false);
    h.runner.of('notify.sh').timeOut();
    await settle();
    expect(hookRecords(h.records).map((entry) => entry.execution.outcome)).toEqual(['timed_out']);
  });

  it('carries notification_type and message in stdin', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event', event: 'Notification', command: 'notify.sh', payload: { notification_type: 'elicitation_dialog', message: 'MomongaCode is waiting for your input for docs' } })]);
    await h.tick();
    expect(JSON.parse(h.runner.of('notify.sh').request.stdin)).toMatchObject({ hook_event_name: 'Notification', notification_type: 'elicitation_dialog', message: 'MomongaCode is waiting for your input for docs' });
  });
});

describe('§5.2 the host finds occurrences through the store and reaches each once', () => {
  it('lists the occurrences not yet reached and reaches them with the settings asked for that session at that tick', async () => {
    const h = hostHarness({ hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'old.sh' }] }] } as never });
    const session = newSession(h.store);
    const listed = vi.spyOn(h.store.hookHost, 'unreached');
    const reached = vi.spyOn(h.store.hookHost, 'reach');
    const run = await failRun(h.store, session.id);
    h.setHooks({ StopFailure: [{ hooks: [{ type: 'command', command: 'new.sh' }] }] } as never);
    await h.tick();
    expect(listed).toHaveBeenCalled();
    expect(h.hooksAsked).toContain(session.id);
    expect(reached).toHaveBeenCalledTimes(1);
    expect(h.store.hookHost.rowsOf(session.id).map((written) => ({ kind: written.kind, command: written.command, runId: written.runId }))).toEqual([{ kind: 'event', command: 'new.sh', runId: run.id }]);
    expect(h.store.hookHost.unreached().filter((occurrence) => occurrence.sessionId === session.id)).toEqual([]);
  });

  it('reaches the occurrences of two sessions at one tick', async () => {
    const h = hostHarness({ hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'ended.sh' }] }] } as never });
    const one = newSession(h.store);
    const two = newSession(h.store, '/work/b');
    await failRun(h.store, one.id);
    await failRun(h.store, two.id);
    await h.tick();
    expect([one.id, two.id].map((sessionId) => h.store.hookHost.rowsOf(sessionId).map((written) => written.command))).toEqual([['ended.sh'], ['ended.sh']]);
  });

  it('reaches nothing again at a second tick, nor in a second host of another generation', async () => {
    const h = hostHarness({ hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'ended.sh' }] }] } as never });
    const session = newSession(h.store);
    await failRun(h.store, session.id);
    await h.tick();
    await h.tick();
    const two = hostHarness({ generation: 2, store: h.store, clock: h.clock, hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'ended.sh' }] }] } as never });
    await two.tick();
    expect(h.store.hookHost.rowsOf(session.id).map((written) => written.command)).toEqual(['ended.sh']);
  });

  it('records no warning for a drop whose warning is null', async () => {
    const h = hostHarness({ hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'ended.sh', async: true }] }] } as never });
    const session = newSession(h.store);
    const reach = h.store.hookHost.reach.bind(h.store.hookHost);
    vi.spyOn(h.store.hookHost, 'reach').mockImplementation((id, rows) => {
      const reached = reach(id, rows);
      return { ...reached, dropped: reached.written.map((written) => ({ row: written, warning: null })) };
    });
    await failRun(h.store, session.id);
    await h.tick();
    expect(h.records.filter((entry) => entry.type === 'warning')).toEqual([]);
  });
});

describe('§4 §9.3 the result of an attach-time SessionStart event row is held on the session', () => {
  const started = async (stdout: string, exitCode = 0) => {
    const h = hostHarness();
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    h.store.hookHost.write(session.id, [row({ kind: 'event', event: 'SessionStart', command: 'start.sh', payload: { source: 'startup' }, clientId: tui.clientId })]);
    await h.tick();
    h.runner.of('start.sh').exit(exitCode, { stdout });
    await settle();
    return { h, session, tui };
  };

  it('holds additionalContext as the context, with the execution, and records nothing', async () => {
    const { h, session, tui } = await started(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'from json' } }));
    expect(h.held.mock.calls).toEqual([[session.id, tui.clientId, { context: 'from json', execution: expect.objectContaining({ mode: 'awaited', hookEvent: 'SessionStart', command: 'start.sh', outcome: 'success', exitCode: 0 }) }]]);
    expect(h.records).toEqual([]);
  });

  it('holds plain stdout as the context', async () => {
    const { h, session, tui } = await started('plain start words');
    expect(h.held.mock.calls).toEqual([[session.id, tui.clientId, { context: 'plain start words', execution: expect.objectContaining({ mode: 'awaited', hookEvent: 'SessionStart', command: 'start.sh', outcome: 'success' }) }]]);
  });

  it('holds continue false as a halt with its stopReason', async () => {
    const { h, session, tui } = await started(JSON.stringify({ continue: false, stopReason: 'stop here' }));
    expect(h.held.mock.calls).toEqual([[session.id, tui.clientId, { halt: { reason: 'stop here' }, execution: expect.objectContaining({ mode: 'awaited', hookEvent: 'SessionStart', command: 'start.sh', halted: true, stopReason: 'stop here' }) }]]);
    expect(h.records).toEqual([]);
  });

  it('holds a hook without output as its execution alone', async () => {
    const { h, session, tui } = await started('');
    expect(h.held.mock.calls).toEqual([[session.id, tui.clientId, { execution: expect.objectContaining({ mode: 'awaited', hookEvent: 'SessionStart', command: 'start.sh', outcome: 'success', exitCode: 0 }) }]]);
  });

  it('holds exit 2 as an error execution with no halt, as main reads SessionStart', async () => {
    const { h, session, tui } = await started('', 2);
    expect(h.held.mock.calls).toEqual([[session.id, tui.clientId, { execution: expect.objectContaining({ mode: 'awaited', hookEvent: 'SessionStart', command: 'start.sh', outcome: 'error', exitCode: 2 }) }]]);
    expect(h.records).toEqual([]);
  });

  it.each(['SessionEnd', 'Notification', 'StopFailure', 'StopCancelled', 'SubagentStart', 'SubagentStop'] as const)('records the result of a %s event row and holds nothing', async (event) => {
    const h = hostHarness();
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    h.store.hookHost.write(session.id, [row({ kind: 'event', event, command: 'other.sh', clientId: tui.clientId })]);
    await h.tick();
    h.runner.of('other.sh').exit(0, { stdout: 'words' });
    await settle();
    expect(h.held).not.toHaveBeenCalled();
    expect(hookRecords(h.records).map((entry) => ({ hookEvent: entry.execution.hookEvent, command: entry.execution.command }))).toEqual([{ hookEvent: event, command: 'other.sh' }]);
  });
});
