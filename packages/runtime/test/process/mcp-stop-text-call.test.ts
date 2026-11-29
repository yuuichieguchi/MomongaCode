import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { SERVER, SESSION_PATH, callContext, clientFixture, clientOf, gatedFixture, helperServer, runOf, toolSetOf } from './mcp-client-fixtures.ts';
import { startGate } from '../../../mcp/test/headers-helper-fakes.ts';
import { startHttpFixture } from '../../../mcp/test/remote-harness.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const ECHO = `mcp__${SERVER}__echo`;
const LONG_TASK = `mcp__${SERVER}__long_task`;
const TASK_CANCELLED = 'The task was cancelled on the server.';

type CallContext = ReturnType<typeof callContext>;

type ListedTool = {
  execute(input: unknown, ctx: CallContext): Promise<unknown>;
  stopText?(stop: { bound: 'total'; ms: number; checkpoint: Record<string, unknown> | undefined; ctx: CallContext }): Promise<string>;
};

const listedTool = (set: { get(name: string): unknown }, name: string): ListedTool => {
  const tool = set.get(name) as ListedTool | undefined;
  if (tool === undefined) throw new Error(`the tool set has no ${name}`);
  return tool;
};

const sessionOfFixture = (f: Awaited<ReturnType<typeof clientFixture>>) =>
  f.store.createSession({ cwd: f.temp.project, env: { PATH: SESSION_PATH }, permissionMode: 'manual', model: 'default' });

describe('the stop text of an MCP call comes from the tool that ran the call', () => {
  it('asks the connection that ran the call for the cancel of its task when the values changed during the call, and opens or lists nothing', async () => {
    const fixture = await startHttpFixture({ era: 'modern' });
    const gate = await startGate(fixture.url);
    const f = await clientFixture({ user: helperServer(gate) });
    const session = sessionOfFixture(f);
    const clientId = clientOf(f.store, session.id, { SURFACE_ID: 's1' });
    const set = await toolSetOf(f, session, await runOf(f.store, session.id, clientId), { runStart: true });
    const stopping = new AbortController();
    const ctx = callContext(stopping.signal);
    const tool = listedTool(set, LONG_TASK);
    const call = tool.execute({}, ctx).catch(() => undefined);
    await vi.waitFor(() => expect(fixture.taskIds()).toHaveLength(1), { timeout: 5_000 });
    const taskId = fixture.taskIds()[0] ?? '';
    stopping.abort(new Error('the call was stopped'));
    await call;
    f.store.clients.detach(clientId, 'other');
    const opened = { initialize: gate.rpc('initialize').length, list: gate.rpc('tools/list').length };

    const text = await tool.stopText?.({ bound: 'total', ms: 1_000, checkpoint: { kind: 'task', taskId, answered: [] }, ctx });

    expect(text?.slice(-TASK_CANCELLED.length)).toBe(TASK_CANCELLED);
    expect(gate.rpc('tasks/cancel').map((record) => record.headers['x-surface'])).toEqual(['s1']);
    expect({ initialize: gate.rpc('initialize').length, list: gate.rpc('tools/list').length }).toEqual(opened);
  });

  it('answers with the listed tool for a call that never resolved a tool, without reading the settings again', async () => {
    const { gate } = await gatedFixture();
    const f = await clientFixture({ user: helperServer(gate) });
    const session = sessionOfFixture(f);
    const clientId = clientOf(f.store, session.id, { SURFACE_ID: 's1' });
    const set = await toolSetOf(f, session, await runOf(f.store, session.id, clientId), { runStart: true });
    f.store.clients.detach(clientId, 'other');
    f.settings.referenceEnvFor = () => Promise.reject(new Error('the settings were read at stop time'));
    const listed = gate.rpc('tools/list').length;

    const text = await listedTool(set, ECHO).stopText?.({ bound: 'total', ms: 1_000, checkpoint: undefined, ctx: callContext(new AbortController().signal) });

    expect(text).toContain(SERVER);
    expect(gate.rpc('tools/list').length).toBe(listed);
  });
});
