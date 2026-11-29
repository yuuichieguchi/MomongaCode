import { describe, expect, it, vi } from 'vitest';
import { attach, hookRecords, hostHarness, newSession, pendingApproval, permissionHooksEnded, row, settle } from './hook-host-fixtures.ts';

const decision = (value: unknown): string => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: value } });

const withPermissionRows = async (commands: string[] = ['perm.sh'], withClient = true, endOnStop = true) => {
  const h = hostHarness({ endOnStop, hooks: { PermissionRequest: [{ hooks: commands.map((command) => ({ type: 'command' as const, command })) }] } });
  const session = newSession(h.store);
  const record = withClient ? attach(h.store, session.id) : undefined;
  const { run, approval, claim } = await pendingApproval(h.store, session.id, record?.clientId);
  h.store.hookHost.write(
    session.id,
    commands.map((command) => row({ kind: 'permission', event: 'PermissionRequest', command, runId: run.id, clientId: record?.clientId ?? null, approvalId: approval.id, payload: { tool_name: 'Write', tool_input: {}, permission_mode: 'manual' } })),
  );
  const resolved = vi.spyOn(h.store, 'answerApprovalFromHook');
  const [written] = h.store.hookHost.rowsOf(session.id);
  await h.tick();
  return { h, session, record, run, approval, claim, resolved, rowId: written!.id };
};

describe('§6.3 a PermissionRequest hook answers the approval', () => {
  it('resolves allow as allow_once by the resolver hook', async () => {
    const { h, approval, resolved, rowId } = await withPermissionRows();
    h.runner.of('perm.sh').exit(0, { stdout: decision({ behavior: 'allow' }) });
    await settle();
    expect(h.store.approvals.get(approval.id)).toMatchObject({ status: 'resolved', optionId: 'allow_once', resolvedBy: 'hook' });
    expect(resolved.mock.calls).toEqual([[rowId, 'allow_once']]);
  });

  it('resolves deny as reject_once by the resolver hook', async () => {
    const { h, approval, resolved, rowId } = await withPermissionRows();
    h.runner.of('perm.sh').exit(0, { stdout: decision({ behavior: 'deny', message: 'not on main' }) });
    await settle();
    expect(h.store.approvals.get(approval.id)).toMatchObject({ status: 'resolved', optionId: 'reject_once', resolvedBy: 'hook' });
    expect(resolved.mock.calls).toEqual([[rowId, 'reject_once', { message: 'not on main' }]]);
  });

  it('resolves deny without a message with no answer argument', async () => {
    const { h, resolved, rowId } = await withPermissionRows();
    h.runner.of('perm.sh').exit(0, { stdout: decision({ behavior: 'deny' }) });
    await settle();
    expect(resolved.mock.calls).toEqual([[rowId, 'reject_once']]);
  });

  it('gives no answer for a message that is not a string, and records that hook error', async () => {
    const { h, approval, resolved } = await withPermissionRows();
    h.runner.of('perm.sh').exit(0, { stdout: decision({ behavior: 'deny', message: 7 }) });
    await settle();
    expect(resolved).not.toHaveBeenCalled();
    expect(h.store.approvals.get(approval.id)?.status).toBe('pending');
    expect(hookRecords(h.records).map((entry) => ({ mode: entry.execution.mode, outcome: entry.execution.outcome }))).toEqual([{ mode: 'awaited', outcome: 'error' }]);
  });

  it('takes the first answer and stops the other rows, using none of their later answers', async () => {
    const { h, approval } = await withPermissionRows(['first.sh', 'second.sh']);
    h.runner.of('first.sh').exit(0, { stdout: decision({ behavior: 'deny' }) });
    await settle();
    await h.tick();
    expect(h.runner.of('second.sh').stopped()).toBe(true);
    expect(h.store.approvals.get(approval.id)).toMatchObject({ status: 'resolved', optionId: 'reject_once', resolvedBy: 'hook' });
  });

  it('runs a permission row of a run without a client while the approval is pending', async () => {
    const { h, approval } = await withPermissionRows(['perm.sh'], false);
    expect(h.runner.commands()).toEqual(['perm.sh']);
    h.runner.of('perm.sh').exit(0, { stdout: decision({ behavior: 'allow' }) });
    await settle();
    expect(h.store.approvals.get(approval.id)?.resolvedBy).toBe('hook');
  });
});

describe('§6.3 the condition of a permission row ends', () => {
  it('stops the command when the TUI answers first and does not use its later answer', async () => {
    const { h, approval } = await withPermissionRows();
    await h.store.resolveApproval(approval.id, 'allow_once', 'tui');
    await h.tick();
    expect(h.runner.of('perm.sh').stopped()).toBe(true);
    expect(h.store.approvals.get(approval.id)).toMatchObject({ optionId: 'allow_once', resolvedBy: 'tui' });
    expect(h.records).toEqual([]);
  });

  it('stops the command when the run fails', async () => {
    const { h, claim } = await withPermissionRows();
    await h.store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'server_error', message: 'x' } });
    await h.tick();
    expect(h.runner.of('perm.sh').stopped()).toBe(true);
  });

  it('stops the command when the run client record closes (C1 D15), the approval staying pending', async () => {
    const { h, record, approval } = await withPermissionRows();
    h.store.clients.detach(record!.clientId, 'other');
    await h.tick();
    expect(h.runner.of('perm.sh').stopped()).toBe(true);
    expect(h.store.approvals.get(approval.id)?.status).toBe('pending');
    expect(h.records).toEqual([]);
  });

  it('does not use an answer that arrives after the run client record closed', async () => {
    const { h, record, approval } = await withPermissionRows(['perm.sh'], true, false);
    h.store.clients.detach(record!.clientId, 'other');
    await h.tick();
    expect(h.runner.of('perm.sh').stopped()).toBe(true);
    h.runner.of('perm.sh').exit(0, { stdout: decision({ behavior: 'allow' }) });
    await settle();
    expect(h.store.approvals.get(approval.id)?.status).toBe('pending');
  });

  it('does not use an answer that arrives after the TUI answered', async () => {
    const { h, approval } = await withPermissionRows(['perm.sh'], true, false);
    await h.store.resolveApproval(approval.id, 'reject_once', 'tui');
    await h.tick();
    expect(h.runner.of('perm.sh').stopped()).toBe(true);
    h.runner.of('perm.sh').exit(0, { stdout: decision({ behavior: 'allow' }) });
    await settle();
    expect(h.store.approvals.get(approval.id)).toMatchObject({ optionId: 'reject_once', resolvedBy: 'tui' });
  });

  it('leaves the approval pending for a person and records on the run that the rows ended, when the last hook ends without an answer', async () => {
    const { h, run, approval } = await withPermissionRows(['a.sh', 'b.sh']);
    h.runner.of('a.sh').exit(0, { stdout: decision({ behavior: 'ask' }) });
    await settle();
    expect(permissionHooksEnded(h.store, run.id)).toEqual([]);
    h.runner.of('b.sh').exit(0);
    await settle();
    expect(h.store.approvals.get(approval.id)?.status).toBe('pending');
    expect(permissionHooksEnded(h.store, run.id)).toEqual([{ approvalId: approval.id }]);
  });

  it('records the rows ended once when the last row ends in another generation', async () => {
    const { h, run, approval } = await withPermissionRows(['a.sh', 'b.sh']);
    h.runner.of('a.sh').exit(0);
    await settle();
    await h.host.retire();
    const two = hostHarness({ generation: 2, store: h.store, clock: h.clock });
    await two.tick();
    expect(permissionHooksEnded(two.store, run.id)).toEqual([]);
    two.runner.of('b.sh').exit(0);
    await settle();
    expect(permissionHooksEnded(two.store, run.id)).toEqual([{ approvalId: approval.id }]);
  });

  it('does not count a row released by a retiring generation as ended', async () => {
    const { h, run } = await withPermissionRows(['a.sh']);
    await h.host.retire();
    expect(permissionHooksEnded(h.store, run.id)).toEqual([]);
  });

  it('does not count a queue or wake row of PermissionRequest toward the rows ended', async () => {
    const { h, session, record, run, approval } = await withPermissionRows(['a.sh']);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', event: 'PermissionRequest', command: 'q.sh', runId: run.id, clientId: record!.clientId, approvalId: approval.id }), row({ kind: 'wake', event: 'PermissionRequest', command: 'w.sh', runId: run.id, clientId: record!.clientId, approvalId: approval.id })]);
    await h.tick();
    h.runner.of('a.sh').exit(0);
    await settle();
    expect(permissionHooksEnded(h.store, run.id)).toEqual([{ approvalId: approval.id }]);
    expect(h.runner.of('q.sh').stopped()).toBe(false);
  });

  it('records a permission hook that ends without an answer as an awaited success', async () => {
    const { h } = await withPermissionRows();
    h.runner.of('perm.sh').exit(0);
    await settle();
    expect(hookRecords(h.records).map((entry) => ({ mode: entry.execution.mode, outcome: entry.execution.outcome }))).toEqual([{ mode: 'awaited', outcome: 'success' }]);
  });
});
