import { describe, expect, it } from 'vitest';
import { attach, hostHarness, newSession, pendingApproval, row, settle } from './hook-host-fixtures.ts';
import type { HostCommandEnding, HostCommandRequest } from './hook-host-fixtures.ts';

const failingFor =
  (command: string, failure: Error) =>
  (request: HostCommandRequest, run: (request: HostCommandRequest) => Promise<HostCommandEnding>): Promise<HostCommandEnding> =>
    request.command === command ? Promise.reject(failure) : run(request);

describe('§5.2 an execution that fails after its row started ends its row', () => {
  it('a queue row whose command could not be run ends, the next row of the session queue starts, and the error is reported once', async () => {
    const failure = new Error('the sandbox could not be held');
    const h = hostHarness({ runCommand: failingFor('first.sh', failure) });
    const session = newSession(h.store);
    const [first] = h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'first.sh' }), row({ kind: 'queue', command: 'second.sh' })]).written;
    await h.tick();
    await settle();
    expect(h.store.hookHost.get(first!.id)?.status).toBe('done');
    expect(h.runner.commands()).toEqual(['second.sh']);
    expect(h.errors).toEqual([failure]);
    expect(h.records).toEqual([]);
  });

  it('a wake row whose wake could not be applied ends, and the error is reported once', async () => {
    const failure = new Error('the inbox could not be written');
    const h = hostHarness({ wake: () => Promise.reject(failure) });
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'wake', event: 'SessionStart', command: 'wake.sh', clientId: tui.clientId })]).written;
    await h.tick();
    h.runner.of('wake.sh').exit(2, { stderr: 'wake up' });
    await settle();
    expect(h.store.hookHost.get(written!.id)?.status).toBe('done');
    expect(h.errors).toEqual([failure]);
    expect(h.records).toEqual([]);
    await h.tick();
    expect(h.runner.commands()).toEqual(['wake.sh']);
  });

  it('a row that was already ended before the failure is not ended a second time', async () => {
    const failure = new Error('the record could not be written');
    const h = hostHarness();
    const session = newSession(h.store);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'q.sh' }), row({ kind: 'queue', command: 'next.sh' })]).written;
    let thrown = false;
    const recordOnce = h.store.sessionFacts.addPendingContext.bind(h.store.sessionFacts);
    h.store.sessionFacts.addPendingContext = (...args) => {
      if (thrown) return recordOnce(...args);
      thrown = true;
      throw failure;
    };
    await h.tick();
    h.runner.of('q.sh').exit(0, { stdout: 'context' });
    await settle();
    expect(h.finishesOf(written!.id)).toHaveLength(1);
    expect(h.store.hookHost.get(written!.id)?.status).toBe('done');
    expect(h.errors).toEqual([failure]);
    expect(h.runner.commands()).toEqual(['q.sh', 'next.sh']);
  });

  const permissionRow = async (h: ReturnType<typeof hostHarness>) => {
    const session = newSession(h.store);
    const record = attach(h.store, session.id);
    const { run, approval } = await pendingApproval(h.store, session.id, record.clientId);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'permission', event: 'PermissionRequest', command: 'perm.sh', runId: run.id, clientId: record.clientId, approvalId: approval.id, payload: { tool_name: 'Write', tool_input: {}, permission_mode: 'manual' } })]).written;
    await h.tick();
    return written!;
  };

  it('a command that exited by itself while the host was stopping it ends its row by that exit when applying its result throws', async () => {
    const failure = new Error('the answer could not be written');
    const h = hostHarness({ endOnStop: false });
    const written = await permissionRow(h);
    h.store.answerApprovalFromHook = () => Promise.reject(failure);
    const retired = h.host.retire();
    await settle();
    h.runner.of('perm.sh').exit(0, { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }) });
    await retired;
    expect(h.store.hookHost.get(written.id)?.status).toBe('done');
    expect(h.released.mock.calls).toEqual([]);
    expect(h.errors).toEqual([failure]);
  });

  it('a command the host stopped, whose run then fails without an ending, is released for the serving generation', async () => {
    const failure = new Error('the sandbox went away while stopping');
    const h = hostHarness({ runCommand: (request) => new Promise((_resolve, reject) => request.signal.addEventListener('abort', () => reject(failure), { once: true })) });
    const written = await permissionRow(h);
    await h.host.retire();
    expect(h.store.hookHost.get(written.id)?.status).toBe('waiting');
    expect(h.errors).toEqual([failure]);
  });
});
