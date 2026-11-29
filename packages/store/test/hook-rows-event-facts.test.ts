import { describe, expect, it } from 'vitest';
import type { Claim, HostRow, HostRowInput, RuntimeStore } from '@momonga/store';
import { harness, mustClaim, newSession, openStoreAt, rawDb } from './helpers.ts';
import { UNKNOWN_VALUE } from '@momonga/protocol';
import { recordNewerMigration } from './compat/fixtures.ts';
import { attach, row } from './client-fixtures.ts';
import { EXPIRES_MS, INPUT_REQUESTS } from './approval-fixture.ts';

const SUB = '/work/a/sub';

const OPTIONS = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' as const },
];

const event = { subjectDigest: 'a'.repeat(64), reason: 'edits', shown: { title: 'approval', input: {} } };

const factsOf = (rows: readonly HostRow[]) => rows.map((written) => ({ command: written.command, cwd: written.cwd, permissionMode: written.permissionMode }));

const claimWithCall = async (store: RuntimeStore, sessionId: string, clientId: string): Promise<Claim> => {
  const created = await store.createRunAndEnqueue(sessionId, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {}, clientId });
  if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
  const claim = mustClaim(store, 'w1');
  store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
  return claim;
};

const announced = (clientId: string, command: string) => {
  const { runId: _runId, approvalId: _approvalId, ...rest } = row({ kind: 'event', event: 'Notification', command, clientId, cwd: SUB, permissionMode: 'plan' });
  return rest;
};

describe('§6.5 a host row keeps the cwd and permission_mode of its event', () => {
  it('write persists and returns them', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const written = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'q.sh', cwd: SUB, permissionMode: 'acceptEdits' })]);
    expect(factsOf(written.written)).toEqual([{ command: 'q.sh', cwd: SUB, permissionMode: 'acceptEdits' }]);
    expect(factsOf(store.hookHost.rowsOf(session.id))).toEqual([{ command: 'q.sh', cwd: SUB, permissionMode: 'acceptEdits' }]);
    expect(factsOf([store.hookHost.get(written.written[0]!.id)!])).toEqual([{ command: 'q.sh', cwd: SUB, permissionMode: 'acceptEdits' }]);
  });

  it('keeps them across a reopen of the store', () => {
    const { store, dbPath, clock } = harness({ generation: 1 });
    const session = newSession(store);
    store.hookHost.write(session.id, [row({ kind: 'event', command: 'w.sh', cwd: SUB, permissionMode: 'bypassPermissions' })]);
    store.close();
    const reopened = openStoreAt(dbPath, clock, { generation: 2 });
    try {
      expect(factsOf(reopened.hookHost.rowsOf(session.id))).toEqual([{ command: 'w.sh', cwd: SUB, permissionMode: 'bypassPermissions' }]);
    } finally {
      reopened.close();
    }
  });

  it('reach persists the facts given for the run-end occurrence', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    await store.createRunAndEnqueue(session.id, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {} });
    const claim = mustClaim(store, 'w1');
    expect((await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'server_error', message: 'x' } })).kind).toBe('ok');
    const [occurrence] = store.hookHost.unreached();
    if (occurrence === undefined) throw new Error('no run-end occurrence');
    const reached = store.hookHost.reach(occurrence.id, [row({ kind: 'queue', event: 'StopFailure', command: 'ended.sh', runId: occurrence.runId, cwd: SUB, permissionMode: 'plan' })]);
    expect(factsOf(reached.written)).toEqual([{ command: 'ended.sh', cwd: SUB, permissionMode: 'plan' }]);
    expect(factsOf(store.hookHost.rowsOf(session.id))).toEqual([{ command: 'ended.sh', cwd: SUB, permissionMode: 'plan' }]);
  });

  it('requestApproval persists them on its rows', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    const claim = await claimWithCall(store, session.id, record.clientId);
    const result = await store.requestApproval(claim, { callId: 'call_1', options: OPTIONS, event }, [row({ kind: 'permission', event: 'PermissionRequest', command: 'answer.sh', clientId: record.clientId, cwd: SUB, permissionMode: 'plan' })]);
    expect(result.kind).toBe('ok');
    expect(factsOf(store.hookHost.rowsOf(session.id))).toEqual([{ command: 'answer.sh', cwd: SUB, permissionMode: 'plan' }]);
  });

  it('requestUnknownAck persists them on its rows', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    const claim = await claimWithCall(store, session.id, record.clientId);
    const result = await store.requestUnknownAck(claim, { callIds: ['call_1'] }, [announced(record.clientId, 'ack.sh')]);
    expect(result.kind).toBe('ok');
    expect(factsOf(store.hookHost.rowsOf(session.id))).toEqual([{ command: 'ack.sh', cwd: SUB, permissionMode: 'plan' }]);
  });

  it('requestElicitation persists them on its rows', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    const claim = await claimWithCall(store, session.id, record.clientId);
    const result = await store.requestElicitation(claim, { callId: 'call_1', expiresAt: EXPIRES_MS, server: 'remote', requests: INPUT_REQUESTS }, [announced(record.clientId, 'ask.sh')]);
    expect(result.kind).toBe('ok');
    expect(factsOf(store.hookHost.rowsOf(session.id))).toEqual([{ command: 'ask.sh', cwd: SUB, permissionMode: 'plan' }]);
  });

  it('clients.attach and clients.detach persist them on their rows', () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id, {}, { rows: [row({ kind: 'event', event: 'SessionStart', command: 'start.sh', payload: { source: 'startup' }, cwd: SUB, permissionMode: 'acceptEdits' })] });
    const detached = store.clients.detach(record.clientId, 'other', [row({ kind: 'event', event: 'SessionEnd', command: 'end.sh', payload: { reason: 'other' }, clientId: record.clientId, cwd: '/work/a/other', permissionMode: 'plan' })]);
    expect(detached.kind).toBe('closed');
    expect(factsOf(store.hookHost.rowsOf(session.id))).toEqual([
      { command: 'start.sh', cwd: SUB, permissionMode: 'acceptEdits' },
      { command: 'end.sh', cwd: '/work/a/other', permissionMode: 'plan' },
    ]);
  });

  it('clients.closeExpired persists them on its rows', () => {
    const { store, clock } = harness({ generation: 1 });
    const session = newSession(store);
    const record = attach(store, session.id);
    store.clients.announceMove(record.clientId);
    expect(store.clients.streamEnded(record.clientId, 'holder')).toBe('awaiting');
    clock.advance(10_000);
    const closed = store.clients.closeExpired(1_000, (expired) => [row({ kind: 'event', event: 'SessionEnd', command: 'end.sh', payload: { reason: 'other' }, clientId: expired.clientId, cwd: SUB, permissionMode: 'bypassPermissions' })]);
    expect(closed).toEqual([record.clientId]);
    expect(factsOf(store.hookHost.rowsOf(session.id))).toEqual([{ command: 'end.sh', cwd: SUB, permissionMode: 'bypassPermissions' }]);
  });

  it('reads a stored permission mode this version does not know as the unknown marker in a database a newer version wrote', () => {
    const { store, dbPath } = harness({ generation: 1 });
    const session = newSession(store);
    const [written] = store.hookHost.write(session.id, [row({ kind: 'event', command: 'future.sh', cwd: SUB })]).written;
    const db = rawDb(dbPath);
    recordNewerMigration(db);
    db.prepare('UPDATE hook_rows SET permission_mode = ? WHERE id = ?').run('futureMode', written!.id);
    db.close();
    expect(store.hookHost.get(written!.id)?.permissionMode).toBe(UNKNOWN_VALUE);
    expect(store.hookHost.rowsOf(session.id).map((stored) => stored.permissionMode)).toEqual([UNKNOWN_VALUE]);
    expect(store.hookHost.startable(1).map((stored) => [stored.command, stored.permissionMode])).toEqual([['future.sh', UNKNOWN_VALUE]]);
  });

  it('refuses the same unknown permission mode as corruption in a database that is not newer', () => {
    const { store, dbPath } = harness({ generation: 1 });
    const session = newSession(store);
    const [written] = store.hookHost.write(session.id, [row({ kind: 'event', command: 'future.sh', cwd: SUB })]).written;
    const db = rawDb(dbPath);
    db.prepare('UPDATE hook_rows SET permission_mode = ? WHERE id = ?').run('futureMode', written!.id);
    db.close();
    expect(() => store.hookHost.get(written!.id)).toThrow(/is corrupt: column permission_mode has unexpected value "futureMode"/);
  });

  it('cannot be written without them', () => {
    const missing = { kind: 'queue', event: 'Notification', command: 'q.sh', payload: {}, runId: null, clientId: null } as const;
    // @ts-expect-error HostRowInput requires cwd and permissionMode
    const input: HostRowInput = missing;
    expect(input).toBe(missing);
  });
});
