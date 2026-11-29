import { describe, expect, it } from 'vitest';
import type { RuntimeStore } from '@momonga/store';
import { harness, mustClaim, newSession } from './helpers.ts';
import { attach, row } from './client-fixtures.ts';

const OPTIONS = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' as const },
];

const permissionRow = async (store: RuntimeStore) => {
  const session = newSession(store);
  const record = attach(store, session.id);
  const created = await store.createRunAndEnqueue(session.id, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {}, clientId: record.clientId });
  if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
  const claim = mustClaim(store, 'w1');
  store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
  const requested = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event: { subjectDigest: 'a'.repeat(64), reason: 'edits', shown: { title: 'approval', input: {} } } });
  if (requested.kind !== 'ok') throw new Error(`expected an approval, got ${requested.kind}`);
  const [written] = store.hookHost.write(session.id, [row({ kind: 'permission', event: 'PermissionRequest', runId: created.run.id, clientId: record.clientId, approvalId: requested.approval.id })]).written;
  if (written === undefined) throw new Error('expected a row');
  expect(store.hookHost.start(written.id, 1)).toMatchObject({ kind: 'started' });
  return { run: created.run, approval: requested.approval, row: written, clientId: record.clientId };
};

const resolvedEvents = (store: RuntimeStore, runId: string) =>
  store.readRunEvents(runId, 0, 1000).flatMap((event) => (event.type === 'tool.permission.resolved' ? [{ approvalId: event.approvalId, optionId: event.optionId, resolvedBy: event.resolvedBy }] : []));

describe('a PermissionRequest hook answer is applied only while its row condition holds', () => {
  it('applies the answer as the hook, with the events resolveApproval writes', async () => {
    const { store } = harness({ generation: 1 });
    const { run, approval, row: written } = await permissionRow(store);
    const answered = await store.answerApprovalFromHook(written.id, 'reject_once', { message: 'no' });
    expect(answered).toMatchObject({ kind: 'applied', approval: { id: approval.id, status: 'resolved' } });
    expect(store.approvals.get(approval.id)).toMatchObject({ status: 'resolved', optionId: 'reject_once', resolvedBy: 'hook' });
    expect(resolvedEvents(store, run.id)).toEqual([{ approvalId: approval.id, optionId: 'reject_once', resolvedBy: 'hook' }]);
  });

  it('writes nothing once the client record closed between the hook end and the answer, and a person can still answer', async () => {
    const { store } = harness({ generation: 1 });
    const { run, approval, row: written, clientId } = await permissionRow(store);
    store.clients.detach(clientId, 'gone');
    expect(await store.answerApprovalFromHook(written.id, 'allow_once')).toEqual({ kind: 'condition_ended' });
    expect(store.approvals.get(approval.id)?.status).toBe('pending');
    expect(resolvedEvents(store, run.id)).toEqual([]);
    expect((await store.resolveApproval(approval.id, 'allow_once', 'tui')).kind).toBe('ok');
  });
});
