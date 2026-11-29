import { describe, expect, it } from 'vitest';
import { attach, hookRecords, hostHarness, newSession, pendingApproval, row, settle } from './hook-host-fixtures.ts';

const allow = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });

describe('§6.3 a PermissionRequest answer applies only while its condition holds', () => {
  it('applies nothing when the client record closes between the hook exit and the answer', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const record = attach(h.store, session.id);
    const { run, approval } = await pendingApproval(h.store, session.id, record.clientId);
    h.store.hookHost.write(session.id, [row({ kind: 'permission', event: 'PermissionRequest', command: 'perm.sh', runId: run.id, clientId: record.clientId, approvalId: approval.id, payload: { tool_name: 'Write', tool_input: {}, permission_mode: 'manual' } })]);
    await h.tick();
    const closeOnce = { pending: true };
    const closeTheRecord = (): void => {
      if (!closeOnce.pending) return;
      closeOnce.pending = false;
      h.store.clients.detach(record.clientId, 'other');
    };
    const holds = h.store.hookHost.conditionHolds.bind(h.store.hookHost);
    const answer = h.store.answerApprovalFromHook.bind(h.store);
    const resolve = h.store.resolveApproval.bind(h.store);
    const resolvedDirectly: unknown[] = [];
    const exited = { now: false };
    h.store.hookHost.conditionHolds = (rowId) => {
      const held = holds(rowId);
      if (exited.now) closeTheRecord();
      return held;
    };
    h.store.answerApprovalFromHook = async (...args) => {
      closeTheRecord();
      return answer(...args);
    };
    h.store.resolveApproval = async (...args) => {
      resolvedDirectly.push(args);
      return resolve(...args);
    };
    exited.now = true;
    h.runner.of('perm.sh').exit(0, { stdout: allow });
    await settle();
    expect(h.store.approvals.get(approval.id)?.status).toBe('pending');
    expect(resolvedDirectly).toEqual([]);
    expect(hookRecords(h.records)).toEqual([]);
    expect(h.errors).toEqual([]);
  });
});
