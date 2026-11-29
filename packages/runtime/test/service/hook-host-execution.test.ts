import { describe, expect, it } from 'vitest';
import { STARTED_AT, TOOL_ENVIRONMENT, attach, enqueue, hookRecords, hostHarness, mustClaim, newSession, row, settle } from './hook-host-fixtures.ts';
import type { ToolEnvironment } from './hook-host-fixtures.ts';
import { callNetworkOf } from '../../../tools/src/network-scope.ts';
import { UUIDV7 } from '../../../store/test/client-fixtures.ts';

const stdinOf = (h: ReturnType<typeof hostHarness>, command: string): Record<string, unknown> => JSON.parse(h.runner.of(command).request.stdin) as Record<string, unknown>;

describe('§6.5 the stdin of a host hook', () => {
  it('carries the payload, the folders, the mode, the event and the row copies of the client', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const tui = attach(h.store, session.id, { pid: 4242, startedAt: STARTED_AT });
    h.store.hookHost.write(session.id, [row({ kind: 'event', event: 'SessionStart', command: 'start.sh', payload: { source: 'startup', client_id: tui.clientId }, clientId: tui.clientId })]);
    await h.tick();
    expect(stdinOf(h, 'start.sh')).toEqual({
      session_id: session.id,
      cwd: '/work/a',
      project_dir: '/work/a',
      permission_mode: 'manual',
      hook_event_name: 'SessionStart',
      source: 'startup',
      client_id: tui.clientId,
      client_pid: 4242,
      client_started_at: STARTED_AT,
      event_id: expect.stringMatching(UUIDV7),
    });
  });

  it('keeps the pid and start time the record had at the event after a reconnect reports others', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const tui = attach(h.store, session.id, { pid: 100 });
    h.store.hookHost.write(session.id, [row({ kind: 'queue', command: 'q.sh', clientId: tui.clientId })]);
    h.store.clients.streamEnded(tui.clientId, 'holder');
    h.store.clients.attach({ sessionId: session.id, clientId: tui.clientId, kind: 'tui', source: 'reconnect', follows: true, values: {}, pid: 200, startedAt: '2026-11-28T12:00:00.000Z' }, {});
    await h.tick();
    expect(stdinOf(h, 'q.sh')).toMatchObject({ client_id: tui.clientId, client_pid: 100, client_started_at: STARTED_AT });
  });

  it('carries no client fields for an event without a client', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event', command: 'e.sh' })]);
    await h.tick();
    const stdin = stdinOf(h, 'e.sh');
    expect(Object.keys(stdin).filter((key) => key.startsWith('client_'))).toEqual([]);
  });

  it('carries run_id for an event of a run', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const run = await enqueue(h.store, session.id);
    h.store.hookHost.write(session.id, [row({ kind: 'queue', event: 'Stop', command: 'q.sh', runId: run.id })]);
    await h.tick();
    expect(stdinOf(h, 'q.sh')['run_id']).toBe(run.id);
  });

  it('carries the root session, root run and the child agent inside a child run', async () => {
    const h = hostHarness({ hooks: { SubagentStart: [{ hooks: [{ type: 'command', command: 'sub.sh', async: true }] }] } as never });
    const session = newSession(h.store);
    const parent = await enqueue(h.store, session.id);
    mustClaim(h.store, 'w1');
    const child = await h.store.createChildRun({ parentRunId: parent.id, parentCallId: 'call_1', input: 'sub', pins: { agent: { name: 'helper' } }, model: 'fm' });
    if (child.kind !== 'created') throw new Error(`expected a child run, got ${child.kind}`);
    mustClaim(h.store, 'w2');
    await h.tick();
    expect(stdinOf(h, 'sub.sh')).toMatchObject({ session_id: session.id, run_id: parent.id, agent_id: child.session.id, agent_type: 'helper', hook_event_name: 'SubagentStart' });
  });
});

describe('§9.2 the environment of a host hook', () => {
  it('is the tool environment of the session with the folder variable', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event' })]);
    await h.tick();
    expect(h.runner.of('notify.sh').request.env).toMatchObject({ PATH: '/usr/bin', MOMONGACODE: '1', MOMONGA_PROJECT_DIR: '/work/a' });
    expect(h.runner.of('notify.sh').request.cwd).toBe('/work/a');
    expect(h.runner.of('notify.sh').request.sandboxPolicy).toEqual({ kind: 'test-policy' });
  });

  it('sets a keepEnv name from the row values', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const tui = attach(h.store, session.id, { values: { SURFACE_ID: 's1' } });
    h.store.hookHost.write(session.id, [row({ kind: 'event', clientId: tui.clientId, keepEnv: ['SURFACE_ID'] })]);
    await h.tick();
    expect(h.runner.of('notify.sh').request.env['SURFACE_ID']).toBe('s1');
  });

  it('leaves a declared name absent when the row has no value, never taking the session env', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const tui = attach(h.store, session.id, { values: {} });
    h.store.hookHost.write(session.id, [row({ kind: 'event', clientId: tui.clientId, keepEnv: ['SURFACE_ID'] })]);
    await h.tick();
    expect('SURFACE_ID' in h.runner.of('notify.sh').request.env).toBe(false);
  });

  it('leaves a declared name absent for a row without a client', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event', keepEnv: ['SURFACE_ID'] })]);
    await h.tick();
    expect('SURFACE_ID' in h.runner.of('notify.sh').request.env).toBe(false);
  });

  it('keeps the session env value of a name the item does not declare', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event' })]);
    await h.tick();
    expect(h.runner.of('notify.sh').request.env['SURFACE_ID']).toBe('from-session-env');
  });

  it('keeps MOMONGACODE=1 after keepEnv, also when an item declares MOMONGACODE', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    const tui = attach(h.store, session.id, { values: { MOMONGACODE: '0' } });
    h.store.hookHost.write(session.id, [row({ kind: 'event', clientId: tui.clientId, keepEnv: ['MOMONGACODE'] })]);
    await h.tick();
    expect(h.runner.of('notify.sh').request.env['MOMONGACODE']).toBe('1');
  });

  it('keeps the keepEnv of the row when the settings changed after its event', async () => {
    const h = hostHarness({ hooks: { Notification: [{ hooks: [{ type: 'command', command: 'notify.sh' }] }] } as never });
    const session = newSession(h.store);
    const tui = attach(h.store, session.id, { values: { SURFACE_ID: 's1' } });
    h.store.hookHost.write(session.id, [row({ kind: 'event', clientId: tui.clientId, keepEnv: ['SURFACE_ID'] })]);
    await h.tick();
    expect(h.runner.of('notify.sh').request.env['SURFACE_ID']).toBe('s1');
  });

  it('denies the network to an item without hosts', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event' })]);
    await h.tick();
    expect(h.runner.of('notify.sh').request.network).toEqual({ kind: 'denied' });
  });

  it('grants the hosts of an item where the sandbox names hosts', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event', hosts: ['api.example.com'] })]);
    await h.tick();
    expect(h.runner.of('notify.sh').request.network).toEqual({ kind: 'hosts', hosts: ['api.example.com'] });
  });

  it('records the refused-connection lines of the egress proxy in that hook record', async () => {
    const h = hostHarness();
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event', hosts: ['api.example.com'] })]);
    await h.tick();
    h.runner.of('notify.sh').exit(0, { refusals: ['[network] refused other.example.com', '[network] refused third.example.com'] });
    await settle();
    expect(hookRecords(h.records).map((entry) => entry.execution.systemMessage)).toEqual(['[network] refused other.example.com\n[network] refused third.example.com']);
  });

  it.each([
    ['ask', { kind: 'open' }],
    ['allow', { kind: 'open' }],
  ] as const)('opens the network for hosts where the sandbox cannot name them and sandboxNetwork is %s', async (sandboxNetwork, network) => {
    const toolEnvironment: ToolEnvironment = { ...TOOL_ENVIRONMENT, sandboxKind: 'mxc', sandboxNetwork };
    const h = hostHarness({ toolEnvironment });
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event', hosts: ['api.example.com'] })]);
    await h.tick();
    expect(h.runner.of('notify.sh').request.network).toEqual(network);
  });

  it('records the tool rule refusal as that hook start failure where the sandbox cannot name hosts and sandboxNetwork is deny', async () => {
    const toolEnvironment: ToolEnvironment = { ...TOOL_ENVIRONMENT, sandboxKind: 'mxc', sandboxNetwork: 'deny' };
    const h = hostHarness({ toolEnvironment });
    const session = newSession(h.store);
    h.store.hookHost.write(session.id, [row({ kind: 'event', hosts: ['api.example.com'] })]);
    await h.tick();
    const requested = { kind: 'hosts', hosts: ['api.example.com'] } as const;
    const refused = callNetworkOf({ requested, granted: requested, sandbox: 'mxc', unkeptHosts: 'deny' });
    if (refused.kind !== 'refused') throw new Error('expected the tool rule to refuse');
    expect(h.runner.commands()).toEqual([]);
    expect(h.records).toEqual([{ type: 'hook', target: { sessionId: session.id }, execution: expect.objectContaining({ command: 'notify.sh', mode: 'awaited', outcome: 'error', message: refused.reason }) }]);
    expect(h.finished.mock.calls.map((call) => call[2])).toEqual([{ kind: 'spawn_error' }]);
  });
});
