import { describe, expect, it } from 'vitest';
import { SURFACES } from '@momonga/protocol';
import { enqueue, harness, mustClaim, newSession } from './helpers.ts';

describe('§6.3 a resolution by a person stays as main', () => {
  it.each(SURFACES.map((surface) => [surface]))('records %s with no resolution message, and keeps the first answer', async (surface) => {
    const { store } = harness();
    const session = newSession(store);
    await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Bash', kind: 'execute', title: 'Bash', rawInput: {} }]);
    const requested = await store.requestApproval(claim, {
      callId: 'call_1',
      options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }],
      event: { subjectDigest: 'a'.repeat(64), reason: 'asks', shown: { title: 'approval', input: {} } },
    });
    if (requested.kind !== 'ok') throw new Error(`expected an approval, got ${requested.kind}`);
    await store.resolveApproval(requested.approval.id, 'reject_once', surface);
    await store.resolveApproval(requested.approval.id, 'allow_once', surface);
    const approval = store.approvals.get(requested.approval.id);
    expect(approval).toMatchObject({ status: 'resolved', optionId: 'reject_once', resolvedBy: surface });
    expect(approval).not.toHaveProperty('resolutionMessage');
  });
});
