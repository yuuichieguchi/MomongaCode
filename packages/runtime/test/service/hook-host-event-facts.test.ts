import { describe, expect, it } from 'vitest';
import type { HooksSettings } from '@momonga/protocol';
import type { RuntimeStore } from '@momonga/store';
import { attach, enqueue, hookRecords, hostHarness, mustClaim, newSession, row, settle } from './hook-host-fixtures.ts';
import { harness, rawDb } from '../../../store/test/helpers.ts';
import { recordNewerMigration } from '../../../store/test/compat/fixtures.ts';
import { CLIENT_STARTED_AT, READY_BOUND_MS, SWEEP_MS, attachBody, expectAccepted, startClientsService } from './clients-harness.ts';

const SUB = '/work/a/sub';

const folderPerSession = (store: RuntimeStore) => (sessionId: string): string => {
  const session = store.getSession(sessionId);
  if (session === undefined) throw new Error(`session ${sessionId} does not exist`);
  return `${session.cwd}/shell-of-${sessionId}`;
};

const stdinOf = (h: ReturnType<typeof hostHarness>, command: string): Record<string, unknown> => JSON.parse(h.runner.of(command).request.stdin) as Record<string, unknown>;

const factsOf = (rows: readonly { command: string; cwd?: unknown; permissionMode?: unknown }[]) =>
  rows.map((written) => ({ command: written.command, cwd: written.cwd, permissionMode: written.permissionMode })).sort((a, b) => a.command.localeCompare(b.command));

const failRun = async (store: RuntimeStore, sessionId: string) => {
  const created = await store.createRunAndEnqueue(sessionId, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {} });
  if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
  const claim = mustClaim(store, 'w1');
  const ended = await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'server_error', message: 'x' } });
  if (ended.kind !== 'ok') throw new Error(`expected FAILED, got ${ended.kind}`);
  return created.run;
};

describe('§6.5 a host row runs with the cwd and permission_mode of its event', () => {
  it('gives the stdin the row cwd and permission_mode and starts the command in the row cwd', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    expect(session.permissionMode).toBe('manual');
    h.store.hookHost.write(session.id, [row({ kind: 'queue', event: 'PreToolUse', command: 'q.sh', payload: { tool_name: 'Bash' }, cwd: SUB, permissionMode: 'acceptEdits' })]);
    await h.tick();
    expect(stdinOf(h, 'q.sh')).toMatchObject({ session_id: session.id, cwd: SUB, project_dir: '/work/a', permission_mode: 'acceptEdits' });
    expect(h.runner.of('q.sh').request.cwd).toBe(SUB);
  });

  it('keeps the row permission_mode when the session mode changes between the write and the run', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', event: 'PreToolUse', command: 'q.sh', payload: { tool_name: 'Bash' }, cwd: SUB, permissionMode: 'manual' })]);
    expect(h.store.setPermissionMode(session.id, 'bypassPermissions').kind).toBe('ok');
    await h.tick();
    expect(stdinOf(h, 'q.sh')).toMatchObject({ cwd: SUB, permission_mode: 'manual' });
    expect(h.runner.of('q.sh').request.cwd).toBe(SUB);
  });

  it('never asks the tool environment for a folder or a mode', async () => {
    const h = hostHarness({ toolEnvironment: { env: { PATH: '/usr/bin' }, projectDir: '/work/a', sandboxPolicy: { kind: 'test-policy' }, sandboxKind: 'seatbelt', sandboxNetwork: 'deny', cwd: '/elsewhere', permissionMode: 'plan' } as never });
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'e.sh', cwd: SUB, permissionMode: 'acceptEdits' })]);
    await h.tick();
    expect(stdinOf(h, 'e.sh')).toMatchObject({ cwd: SUB, permission_mode: 'acceptEdits' });
    expect(h.runner.of('e.sh').request.cwd).toBe(SUB);
  });
});

describe('§6.5 a run-end row carries the folder and mode of the session of the run that ended, read when the host reaches it', () => {
  it('a root StopFailure carries shellFolderOf(root session) and the root session mode', async () => {
    const base = harness({ generation: 1 });
    const h = hostHarness({ store: base.store, clock: base.clock, shellFolderOf: folderPerSession(base.store), hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'ended.sh', async: true }] }] } as never });
    const session = newSession(h.store);
    await failRun(h.store, session.id);
    expect(h.store.setPermissionMode(session.id, 'acceptEdits').kind).toBe('ok');
    await h.tick();
    expect(factsOf(h.store.hookHost.rowsOf(session.id).filter((written) => written.event === 'StopFailure'))).toEqual([{ command: 'ended.sh', cwd: `/work/a/shell-of-${session.id}`, permissionMode: 'acceptEdits' }]);
    expect(stdinOf(h, 'ended.sh')).toMatchObject({ cwd: `/work/a/shell-of-${session.id}`, permission_mode: 'acceptEdits' });
  });

  it('a SubagentStop of a child carries shellFolderOf(child session) and the child session mode', async () => {
    const base = harness({ generation: 1 });
    const h = hostHarness({ store: base.store, clock: base.clock, shellFolderOf: folderPerSession(base.store), hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: 'sub-end.sh', async: true }] }] } as never });
    const session = newSession(h.store);
    const parent = await enqueue(h.store, session.id);
    mustClaim(h.store, 'w1');
    const child = await h.store.createChildRun({ parentRunId: parent.id, parentCallId: 'call_1', input: 'sub', pins: { agent: { name: 'helper' } }, model: 'fm' });
    if (child.kind !== 'created') throw new Error(`expected a child run, got ${child.kind}`);
    const childClaim = mustClaim(h.store, 'w2');
    expect(h.store.setPermissionMode(child.session.id, 'acceptEdits').kind).toBe('ok');
    const ended = await h.store.transition(childClaim, ['RUNNING'], 'COMPLETED', {});
    if (ended.kind !== 'ok') throw new Error(`expected COMPLETED, got ${ended.kind}`);
    await h.tick();
    const rows = h.store.hookHost.rowsOf(session.id).filter((written) => written.event === 'SubagentStop');
    expect(factsOf(rows)).toEqual([{ command: 'sub-end.sh', cwd: `/work/a/shell-of-${child.session.id}`, permissionMode: 'acceptEdits' }]);
    expect(stdinOf(h, 'sub-end.sh')).toMatchObject({ session_id: session.id, cwd: `/work/a/shell-of-${child.session.id}`, permission_mode: 'acceptEdits' });
  });
});

describe('§6.5 a row whose tool environment cannot be built', () => {
  it('ends as a spawn error with the rejection message as its record, and the next queue row still runs', async () => {
    let calls = 0;
    const h = hostHarness({
      toolEnvironmentOf: async () => {
        calls += 1;
        if (calls === 1) throw new Error('the policy of the session could not be built');
        return { env: { PATH: '/usr/bin' }, projectDir: '/work/a', sandboxPolicy: { kind: 'test-policy' }, sandboxKind: 'seatbelt', sandboxNetwork: 'deny' };
      },
    });
    const session = newSession(h.store);
    const tui = attach(h.store, session.id);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'first.sh', clientId: tui.clientId }), row({ kind: 'queue', command: 'second.sh', clientId: tui.clientId })]);
    await h.tick();
    await settle();
    await h.tick();
    const [first] = h.store.hookHost.rowsOf(session.id).filter((written) => written.command === 'first.sh');
    if (first === undefined) throw new Error('the first row is gone');
    expect(h.finishesOf(first.id).map((call) => call.ending)).toEqual([{ kind: 'spawn_error' }]);
    expect(hookRecords(h.records).map((entry) => entry.execution)).toEqual([
      expect.objectContaining({ command: 'first.sh', mode: 'async', outcome: 'error', message: 'the hook could not start: the policy of the session could not be built' }),
    ]);
    expect(h.errors).toEqual([]);
    expect(h.runner.commands()).toEqual(['second.sh']);
  });
});

describe('§6.5 rows the service writes itself carry shellFolderOf(the session) and its mode', () => {
  const HOOKS: HooksSettings = {
    SessionStart: [{ hooks: [{ type: 'command', command: 'start.sh' }] }],
    SessionEnd: [{ hooks: [{ type: 'command', command: 'end.sh' }] }],
  };

  it('SessionStart at an attach', async () => {
    let store: RuntimeStore | undefined;
    const env = await startClientsService({ hooks: HOOKS, shellFolderOf: (sessionId) => folderPerSession(store!)(sessionId) });
    store = env.store;
    const session = await env.createSession();
    expect(env.store.setPermissionMode(session.id, 'acceptEdits').kind).toBe('ok');
    await env.attached(attachBody(session.id));
    expect(factsOf(env.rowsOf(session.id, 'SessionStart'))).toEqual([{ command: 'start.sh', cwd: `${env.layout.project}/shell-of-${session.id}`, permissionMode: 'acceptEdits' }]);
  });

  it('SessionEnd at a detach', async () => {
    let store: RuntimeStore | undefined;
    const env = await startClientsService({ hooks: HOOKS, shellFolderOf: (sessionId) => folderPerSession(store!)(sessionId) });
    store = env.store;
    const session = await env.createSession();
    const { clientId } = await env.attached(attachBody(session.id));
    expect(env.store.setPermissionMode(session.id, 'plan').kind).toBe('ok');
    expectAccepted(await env.detach(clientId, 'prompt_input_exit'));
    expect(factsOf(env.rowsOf(session.id, 'SessionEnd'))).toEqual([{ command: 'end.sh', cwd: `${env.layout.project}/shell-of-${session.id}`, permissionMode: 'plan' }]);
  });

  it('SessionEnd from the sweeper', async () => {
    let store: RuntimeStore | undefined;
    const env = await startClientsService({ hooks: HOOKS, shellFolderOf: (sessionId) => folderPerSession(store!)(sessionId) });
    store = env.store;
    const session = await env.createSession();
    const { clientId, stream } = await env.attached(attachBody(session.id, { startedAt: CLIENT_STARTED_AT }));
    expectAccepted(await env.announceMove(clientId));
    stream.close();
    await env.waitForState(clientId, 'awaiting', 'the moved record awaiting');
    expect(env.store.setPermissionMode(session.id, 'bypassPermissions').kind).toBe('ok');
    await env.sweep(READY_BOUND_MS + 2 * SWEEP_MS);
    expect(env.stateOf(clientId)).toBe('closed');
    expect(factsOf(env.rowsOf(session.id, 'SessionEnd'))).toEqual([{ command: 'end.sh', cwd: `${env.layout.project}/shell-of-${session.id}`, permissionMode: 'bypassPermissions' }]);
  });
});

const GOOD_ENVIRONMENT = { env: { PATH: '/usr/bin' }, projectDir: '/work/a', sandboxPolicy: { kind: 'test-policy' }, sandboxKind: 'seatbelt' as const, sandboxNetwork: 'deny' as const };

describe('§6.5 a stored permission mode this version does not know', () => {
  it('ends the row as a spawn error naming the permission mode, and the next queue row runs', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const [written] = h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'future.sh', cwd: SUB }), row({ kind: 'queue', command: 'next.sh' })]).written;
    const db = rawDb(h.dbPath!);
    recordNewerMigration(db);
    db.prepare('UPDATE hook_rows SET permission_mode = ? WHERE id = ?').run('futureMode', written!.id);
    db.close();
    await h.tick();
    await settle();
    await h.tick();
    expect(h.errors).toEqual([]);
    const executions = hookRecords(h.records).map((entry) => entry.execution);
    expect(executions.map((execution) => ({ command: execution.command, outcome: execution.outcome }))).toEqual([{ command: 'future.sh', outcome: 'error' }]);
    expect(executions[0]?.message?.startsWith('the hook could not start: ')).toBe(true);
    expect(executions[0]?.message).toMatch(/permission mode/);
    expect(h.store.hookHost.get(written!.id)?.status).not.toBe('running');
    expect(h.runner.commands()).toEqual(['next.sh']);
  });
});

describe('§6.5 any failure while the host prepares a row', () => {
  it('ends the row as a spawn error with its message, runs the next queue row, and leaves no row running', async () => {
    let calls = 0;
    const h = hostHarness({
      toolEnvironmentOf: async () => {
        calls += 1;
        if (calls > 1) return GOOD_ENVIRONMENT;
        return {
          ...GOOD_ENVIRONMENT,
          get env(): Record<string, string> {
            throw new Error('the environment broke');
          },
        };
      },
    });
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'first.sh' }), row({ kind: 'queue', command: 'second.sh' })]);
    await h.tick();
    await settle();
    await h.tick();
    expect(hookRecords(h.records).map((entry) => entry.execution)).toEqual([expect.objectContaining({ command: 'first.sh', outcome: 'error', message: 'the hook could not start: the environment broke' })]);
    expect(h.errors).toEqual([]);
    expect(h.runner.commands()).toEqual(['second.sh']);
    expect(h.store.hookHost.rowsOf(session.id).filter((written) => written.command === 'first.sh').map((written) => written.status)).not.toContain('running');
  });
});

describe('§6.5 the folder of a row is gone when its command starts', () => {
  it('records the spawn failure of the runner as the hook could not start, and the queue goes on', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'gone.sh', cwd: '/work/a/gone' }), row({ kind: 'queue', command: 'after.sh' })]);
    await h.tick();
    h.runner.of('gone.sh').notStarted('failed to spawn /bin/sh in /work/a/gone');
    await settle();
    await h.tick();
    expect(hookRecords(h.records).map((entry) => entry.execution)).toEqual([expect.objectContaining({ command: 'gone.sh', outcome: 'error', message: 'the hook could not start: failed to spawn /bin/sh in /work/a/gone' })]);
    expect(h.runner.commands()).toEqual(['gone.sh', 'after.sh']);
  });
});
