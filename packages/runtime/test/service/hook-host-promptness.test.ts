import { describe, expect, it } from 'vitest';
import { PERMISSION_OPTIONS, attach, mustClaim, openStoreAt, row } from './hook-host-fixtures.ts';
import { attachBody, startClientsService } from './clients-harness.ts';
import type { ClientsEnv } from './clients-harness.ts';
import { pollFor } from './helpers.ts';

const NEVER_MS = 3_600_000;
const PROMPT_MS = 2_000;

const promptEnv = (hooks = {}) => startClientsService({ sweepIntervalMs: NEVER_MS, hooks: hooks as never });

const started = (env: ClientsEnv, command: string): boolean => env.runner.commands().includes(command);

const untilStarted = (env: ClientsEnv, command: string): Promise<void> => pollFor(() => started(env, command), PROMPT_MS, `${command} to start without a sweep`);

const rowOf = (_env: ClientsEnv, _sessionId: string, cwd: string, overrides: Parameters<typeof row>[0]) => row({ cwd, permissionMode: 'manual', ...overrides });

const runWithCall = async (env: ClientsEnv, sessionId: string, clientId: string) => {
  const created = await env.store.createRunAndEnqueue(sessionId, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {}, clientId });
  if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
  const claim = mustClaim(env.store, 'w1');
  env.store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
  return { run: created.run, claim };
};

describe('§7 the hook host acts at once, without waiting for the sweep interval', () => {
  it('a. runs three queue rows of one commit in seq order, one at a time, each as soon as the previous ended', async () => {
    const env = await promptEnv();
    const session = await env.createSession();
    env.store.hookHost.write(session.id, ['a.sh', 'b.sh', 'c.sh'].map((command) => rowOf(env, session.id, session.cwd, { kind: 'queue', command })));
    await untilStarted(env, 'a.sh');
    expect(env.runner.commands()).toEqual(['a.sh']);
    env.runner.of('a.sh').exit(0);
    await untilStarted(env, 'b.sh');
    expect(env.runner.commands()).toEqual(['a.sh', 'b.sh']);
    env.runner.of('b.sh').exit(0);
    await untilStarted(env, 'c.sh');
    expect(env.runner.commands()).toEqual(['a.sh', 'b.sh', 'c.sh']);
  });

  it('b. starts a queue row written while the host is idle', async () => {
    const env = await promptEnv();
    const session = await env.createSession();
    env.store.hookHost.write(session.id, [rowOf(env, session.id, session.cwd, { kind: 'queue', command: 'idle.sh' })]);
    await untilStarted(env, 'idle.sh');
  });

  it('c. starts the permission and Notification rows of an approval at once, and stops the permission command at once when the approval is answered', async () => {
    const env = await promptEnv();
    const session = await env.createSession();
    const tui = attach(env.store, session.id);
    const { claim } = await runWithCall(env, session.id, tui.clientId);
    const requested = await env.store.requestApproval(claim, { callId: 'call_1', options: PERMISSION_OPTIONS, event: { subjectDigest: 'a'.repeat(64), reason: 'edits', shown: { title: 'approval', input: {} } } }, [
      rowOf(env, session.id, session.cwd, { kind: 'permission', event: 'PermissionRequest', command: 'answer.sh', clientId: tui.clientId }),
      rowOf(env, session.id, session.cwd, { kind: 'event', event: 'Notification', command: 'notify.sh', clientId: tui.clientId }),
    ]);
    if (requested.kind !== 'ok') throw new Error(`expected an approval, got ${requested.kind}`);
    await untilStarted(env, 'answer.sh');
    await untilStarted(env, 'notify.sh');
    await env.store.resolveApproval(requested.approval.id, 'allow_once', 'tui');
    await pollFor(() => env.runner.of('answer.sh').stopped(), PROMPT_MS, 'the permission command to be stopped without a sweep');
  });

  it('d. stops a wake command at once when its client record closes', async () => {
    const env = await promptEnv();
    const session = await env.createSession();
    const tui = attach(env.store, session.id);
    env.store.hookHost.write(session.id, [rowOf(env, session.id, session.cwd, { kind: 'wake', event: 'Stop', command: 'wake.sh', clientId: tui.clientId })]);
    await untilStarted(env, 'wake.sh');
    env.store.clients.detach(tui.clientId, 'other');
    await pollFor(() => env.runner.of('wake.sh').stopped(), PROMPT_MS, 'the wake command to be stopped without a sweep');
  });

  it('e. reaches a run-end occurrence of a terminal transition and starts its rows', async () => {
    const env = await promptEnv({ StopFailure: [{ hooks: [{ type: 'command', command: 'ended.sh', async: true }] }] });
    const session = await env.createSession();
    const created = await env.store.createRunAndEnqueue(session.id, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {} });
    if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
    const claim = mustClaim(env.store, 'w1');
    expect((await env.store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'server_error', message: 'x' } })).kind).toBe('ok');
    await untilStarted(env, 'ended.sh');
  });

  it('f. starts each row exactly once under a burst of commits', async () => {
    const env = await promptEnv();
    const session = await env.createSession();
    const commands = Array.from({ length: 20 }, (_, index) => `burst-${index}.sh`);
    for (const command of commands) env.store.hookHost.write(session.id, [rowOf(env, session.id, session.cwd, { kind: 'event', command })]);
    await pollFor(() => commands.every((command) => started(env, command)), PROMPT_MS, 'every burst row to start without a sweep');
    expect([...env.runner.commands()].sort()).toEqual([...commands].sort());
  });

  it('h. a stopped host starts nothing on a commit', async () => {
    const env = await promptEnv();
    const session = await env.createSession();
    await env.closeService();
    env.store.hookHost.write(session.id, [rowOf(env, session.id, session.cwd, { kind: 'queue', command: 'late.sh' })]);
    await env.timers.advanceAsync(NEVER_MS);
    expect(env.runner.commands()).toEqual([]);
  });
});

describe('§7 the sweep stays the bound for a change made by another process', () => {
  it('g. a row written by another store on the same file is started at the sweep', async () => {
    const env = await startClientsService({ sweepIntervalMs: 1_000 });
    const session = await env.createSession();
    const other = openStoreAt(env.dbPath, env.clock);
    try {
      other.hookHost.write(session.id, [rowOf(env, session.id, session.cwd, { kind: 'queue', command: 'other.sh' })]);
    } finally {
      other.close();
    }
    await env.sweep(2_000);
    await untilStarted(env, 'other.sh');
  });
});
