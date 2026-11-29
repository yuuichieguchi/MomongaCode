import { describe, expect, it } from 'vitest';
import { TIMEOUT_MS, enqueue, harness, mustClaim, newSession } from './helpers.ts';

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('§13 a store used with no client stays as main', () => {
  it('creates a root run with no client as a lowercase UUIDv7, ordinal 1 then 2', async () => {
    const { store, clock } = harness();
    const session = newSession(store);
    const first = await enqueue(store, session.id);
    clock.advance(1);
    const second = await enqueue(store, session.id);
    expect(first.id).toMatch(UUIDV7);
    expect(second.id > first.id).toBe(true);
    expect([first.ordinal, second.ordinal]).toEqual([1, 2]);
    expect(first.status).toBe('QUEUED');
  });

  it('adds an inbox row with no client behind an active run and starts it at the terminal transition', async () => {
    const { store } = harness();
    const session = newSession(store);
    const busy = await enqueue(store, session.id);
    const added = await store.inbox.add(session.id, { delivery: 'queue', text: 'next', run: { timeoutMs: TIMEOUT_MS, limits: { maxSteps: 1 }, pins: {} } });
    expect(added.kind).toBe('added');
    const claim = mustClaim(store, 'w1');
    expect((await store.transition(claim, ['RUNNING'], 'COMPLETED')).kind).toBe('ok');
    expect(store.inbox.successorOf(busy.id)?.status).toBe('QUEUED');
  });

  it('resolves an approval by a surface and records it', async () => {
    const { store } = harness();
    const session = newSession(store);
    await enqueue(store, session.id);
    const claim = mustClaim(store, 'w1');
    store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
    const requested = await store.requestApproval(claim, {
      callId: 'call_1',
      options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }],
      event: { subjectDigest: 'a'.repeat(64), reason: 'edits', shown: { title: 'approval', input: {} } },
    });
    if (requested.kind !== 'ok') throw new Error(`expected an approval, got ${requested.kind}`);
    await store.resolveApproval(requested.approval.id, 'allow_once', 'tui');
    expect(store.approvals.get(requested.approval.id)).toMatchObject({ status: 'resolved', optionId: 'allow_once', resolvedBy: 'tui' });
  });
});
