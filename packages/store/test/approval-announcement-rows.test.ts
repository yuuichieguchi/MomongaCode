import { describe, expect, it } from 'vitest';
import type { Claim, RuntimeStore } from '@momonga/store';
import { harness, mustClaim, newSession } from './helpers.ts';
import { attach, row } from './client-fixtures.ts';
import { EXPIRES_MS, INPUT_REQUESTS } from './approval-fixture.ts';

const OPTIONS = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' as const },
];

const event = { subjectDigest: 'a'.repeat(64), reason: 'edits', shown: { title: 'approval', input: {} } };

const claimWithCall = async (store: RuntimeStore, sessionId: string, clientId: string): Promise<Claim> => {
  const created = await store.createRunAndEnqueue(sessionId, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {}, clientId });
  if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
  const claim = mustClaim(store, 'w1');
  store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
  return claim;
};

const announced = (store: RuntimeStore, runId: string) => store.readRunEvents(runId, 0, 1000).filter((candidate) => candidate.type === 'tool.permission.requested');

const hooksMayAnswerOf = (store: RuntimeStore, runId: string) => announced(store, runId).map((candidate) => (candidate as { hooksMayAnswer?: unknown }).hooksMayAnswer);

const permissionRow = (clientId: string, command = 'answer.sh') => row({ kind: 'permission', event: 'PermissionRequest', command, clientId });

const notificationRow = (clientId: string) => row({ kind: 'event', event: 'Notification', command: 'notify.sh', clientId });

const setUp = async () => {
  const h = harness({ generation: 1 });
  const session = newSession(h.store);
  const record = attach(h.store, session.id);
  const claim = await claimWithCall(h.store, session.id, record.clientId);
  return { ...h, session, record, claim };
};

describe('§6.3 the PermissionRequest rows are written in the transaction of the announcement', () => {
  it('writes the rows with the approval and its event, naming that approval and run, and says hooks may answer', async () => {
    const { store, session, record, claim } = await setUp();
    const result = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event }, [permissionRow(record.clientId, 'a.sh'), permissionRow(record.clientId, 'b.sh')]);
    if (result.kind !== 'ok') throw new Error(`expected an approval, got ${result.kind}`);
    expect(result.rows.map((written) => ({ command: written.command, kind: written.kind, approvalId: written.approvalId, runId: written.runId, clientId: written.clientId }))).toEqual([
      { command: 'a.sh', kind: 'permission', approvalId: result.approval.id, runId: claim.runId, clientId: record.clientId },
      { command: 'b.sh', kind: 'permission', approvalId: result.approval.id, runId: claim.runId, clientId: record.clientId },
    ]);
    expect(store.hookHost.rowsOf(session.id).map((written) => written.id)).toEqual(result.rows.map((written) => written.id));
    expect(hooksMayAnswerOf(store, claim.runId)).toEqual([true]);
  });

  it('says false with no rows', async () => {
    const { store, claim } = await setUp();
    const result = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event });
    if (result.kind !== 'ok') throw new Error(`expected an approval, got ${result.kind}`);
    expect(result.rows).toEqual([]);
    expect(hooksMayAnswerOf(store, claim.runId)).toEqual([false]);
  });

  it('says false when only queue and wake rows were given', async () => {
    const { store, session, record, claim } = await setUp();
    const result = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event }, [
      row({ kind: 'queue', event: 'PermissionRequest', command: 'log.sh', clientId: record.clientId }),
      row({ kind: 'wake', event: 'PermissionRequest', command: 'wake.sh', clientId: record.clientId }),
    ]);
    if (result.kind !== 'ok') throw new Error(`expected an approval, got ${result.kind}`);
    expect(result.rows.map((written) => written.kind)).toEqual(['queue', 'wake']);
    expect(store.hookHost.rowsOf(session.id)).toHaveLength(2);
    expect(hooksMayAnswerOf(store, claim.runId)).toEqual([false]);
  });

  it('does not count a wake row not written because its client does not follow', async () => {
    const { store, session, claim } = await setUp();
    const print = attach(store, session.id, { kind: 'print', follows: false });
    const result = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event }, [row({ kind: 'wake', event: 'PermissionRequest', command: 'wake.sh', clientId: print.clientId })]);
    if (result.kind !== 'ok') throw new Error(`expected an approval, got ${result.kind}`);
    expect(result.rows).toEqual([]);
    expect(store.hookHost.rowsOf(session.id)).toEqual([]);
    expect(hooksMayAnswerOf(store, claim.runId)).toEqual([false]);
  });

  it('writes the Notification rows of a humanOnly approval in the transaction of its announcement, and says hooks may not answer', async () => {
    const { store, session, record, claim } = await setUp();
    const result = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event, humanOnly: true }, [notificationRow(record.clientId)]);
    if (result.kind !== 'ok') throw new Error(`expected an approval, got ${result.kind}`);
    expect(store.approvals.get(result.approval.id)?.humanOnly).toBe(true);
    expect(result.rows.map((written) => ({ event: written.event, kind: written.kind, approvalId: written.approvalId, runId: written.runId }))).toEqual([
      { event: 'Notification', kind: 'event', approvalId: result.approval.id, runId: claim.runId },
    ]);
    expect(store.hookHost.rowsOf(session.id).map((written) => written.id)).toEqual(result.rows.map((written) => written.id));
    expect(hooksMayAnswerOf(store, claim.runId)).toEqual([false]);
  });

  it('throws on a permission row given with humanOnly, and writes nothing', async () => {
    const { store, session, record, claim } = await setUp();
    await expect(store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event, humanOnly: true }, [notificationRow(record.clientId), permissionRow(record.clientId)])).rejects.toThrow();
    expect(store.hookHost.rowsOf(session.id)).toEqual([]);
    expect(announced(store, claim.runId)).toEqual([]);
    expect(store.approvals.listPending(claim.runId)).toEqual([]);
  });

  it('writes nothing when the announcement fails', async () => {
    const { store, session, record, claim } = await setUp();
    const stale = { ...claim, leaseToken: claim.leaseToken + 1 };
    const result = await store.requestApproval(stale, { callId: 'call_1', options: OPTIONS, event }, [permissionRow(record.clientId)]);
    expect(result.kind).not.toBe('ok');
    expect(store.hookHost.rowsOf(session.id)).toEqual([]);
    expect(announced(store, claim.runId)).toEqual([]);
  });
});

describe('§6.4 the other waits write their Notification rows in the transaction of their announcement', () => {
  it('requestUnknownAck writes and returns the given rows', async () => {
    const { store, session, record, claim } = await setUp();
    store.append(claim, [
      { type: 'tool.started', callId: 'call_1', idemKey: 'idem-call_1' },
      { type: 'tool.reconciled', callId: 'call_1', outcome: 'unknown', output: 'interrupted' },
    ]);
    const asked = await store.requestUnknownAck(claim, { callIds: ['call_1'] }, [notificationRow(record.clientId)]);
    if (asked.kind !== 'ok') throw new Error(`expected an unknown ask, got ${asked.kind}`);
    expect(asked.rows.map((written) => ({ event: written.event, approvalId: written.approvalId, runId: written.runId }))).toEqual([{ event: 'Notification', approvalId: asked.approval.id, runId: claim.runId }]);
    expect(store.hookHost.rowsOf(session.id).map((written) => written.id)).toEqual(asked.rows.map((written) => written.id));
  });

  it('requestUnknownAck throws on a permission row and writes nothing', async () => {
    const { store, session, record, claim } = await setUp();
    store.append(claim, [
      { type: 'tool.started', callId: 'call_1', idemKey: 'idem-call_1' },
      { type: 'tool.reconciled', callId: 'call_1', outcome: 'unknown', output: 'interrupted' },
    ]);
    await expect(store.requestUnknownAck(claim, { callIds: ['call_1'] }, [permissionRow(record.clientId)])).rejects.toThrow();
    expect(store.hookHost.rowsOf(session.id)).toEqual([]);
    expect(store.readRunEvents(claim.runId, 0, 1000).filter((candidate) => candidate.type === 'tool.unknown.requested')).toEqual([]);
  });

  it('requestElicitation writes and returns the given rows', async () => {
    const { store, session, record, claim } = await setUp();
    const asked = await store.requestElicitation(claim, { callId: 'call_1', expiresAt: EXPIRES_MS, server: 'remote', requests: INPUT_REQUESTS }, [notificationRow(record.clientId)]);
    if (asked.kind !== 'ok') throw new Error(`expected a request for input, got ${asked.kind}`);
    expect(asked.rows.map((written) => ({ event: written.event, approvalId: written.approvalId, runId: written.runId }))).toEqual([{ event: 'Notification', approvalId: asked.approval.id, runId: claim.runId }]);
    expect(store.hookHost.rowsOf(session.id).map((written) => written.id)).toEqual(asked.rows.map((written) => written.id));
  });

  it('requestElicitation throws on a permission row and writes nothing', async () => {
    const { store, session, record, claim } = await setUp();
    await expect(store.requestElicitation(claim, { callId: 'call_1', expiresAt: EXPIRES_MS, server: 'remote', requests: INPUT_REQUESTS }, [permissionRow(record.clientId)])).rejects.toThrow();
    expect(store.hookHost.rowsOf(session.id)).toEqual([]);
    expect(store.readRunEvents(claim.runId, 0, 1000).filter((candidate) => candidate.type === 'tool.elicitation.requested')).toEqual([]);
  });
});
