import { describe, expect, it } from 'vitest';
import type { RuntimeStore } from '@momonga/store';
import { enqueue, harness, mustClaim, newSession, openStoreAt } from './helpers.ts';

const OPTIONS = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' as const },
];

const pending = async (store: RuntimeStore): Promise<string> => {
  const session = newSession(store);
  await enqueue(store, session.id);
  const claim = mustClaim(store, 'w1');
  store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Bash', kind: 'execute', title: 'Bash', rawInput: {} }]);
  const requested = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event: { subjectDigest: 'a'.repeat(64), reason: 'asks', shown: { title: 'approval', input: {} } } });
  if (requested.kind !== 'ok') throw new Error(`expected an approval, got ${requested.kind}`);
  return requested.approval.id;
};

describe('§6.3 the message of a hook deny travels with the resolution', () => {
  it('is stored and read back for resolver hook with reject_once', async () => {
    const { store } = harness();
    const id = await pending(store);
    await store.resolveApproval(id, 'reject_once', 'hook', { message: 'not on main' });
    expect(store.approvals.get(id)).toMatchObject({ status: 'resolved', optionId: 'reject_once', resolvedBy: 'hook', resolutionMessage: 'not on main' });
  });

  it('is absent when not given', async () => {
    const { store } = harness();
    const id = await pending(store);
    await store.resolveApproval(id, 'reject_once', 'hook');
    const approval = store.approvals.get(id);
    expect(approval).toMatchObject({ resolvedBy: 'hook' });
    expect(approval).not.toHaveProperty('resolutionMessage');
  });

  it('keeps the first answer: a later answer with a message changes nothing', async () => {
    const { store } = harness();
    const id = await pending(store);
    await store.resolveApproval(id, 'allow_once', 'hook');
    await store.resolveApproval(id, 'reject_once', 'hook', { message: 'too late' });
    const approval = store.approvals.get(id);
    expect(approval).toMatchObject({ optionId: 'allow_once', resolvedBy: 'hook' });
    expect(approval).not.toHaveProperty('resolutionMessage');
  });

  it('survives a store reopen', async () => {
    const h = harness();
    const id = await pending(h.store);
    await h.store.resolveApproval(id, 'reject_once', 'hook', { message: 'kept' });
    h.store.close();
    expect(openStoreAt(h.dbPath, h.clock).approvals.get(id)?.resolutionMessage).toBe('kept');
  });
});
