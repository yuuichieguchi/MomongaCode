import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { SERVER, SUCCESSFUL_HELPER_STDOUT, callTool, clientFixture, clientOf, gatedFixture, helperEnvs, helperServer, runOf, sessionOf, toolSetOf } from './mcp-client-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const ECHO = `mcp__${SERVER}__echo`;
const SLOW = `mcp__${SERVER}__slow`;

const surfacesOfCalls = (gate: Awaited<ReturnType<typeof gatedFixture>>['gate']) => gate.rpc('tools/call').map((record) => record.headers['x-surface']);

const runningClient = async (values: Record<string, string> = { SURFACE_ID: 's1' }) => {
  const { gate, fixture } = await gatedFixture();
  const f = await clientFixture({ user: helperServer(gate) });
  const session = sessionOf(f.store, f.temp.project);
  const clientId = clientOf(f.store, session.id, values);
  const set = await toolSetOf(f, session, await runOf(f.store, session.id, clientId));
  return { gate, fixture, f, session, clientId, set };
};

describe('the declared values of an MCP call are those of the run record at the call (3.2, K15)', () => {
  it('uses the connection with the record values before the record closes', async () => {
    const { gate, set } = await runningClient();

    await callTool(set, ECHO, { text: 'before' });

    expect(surfacesOfCalls(gate)).toEqual(['s1']);
  });

  it('does not reach the server with the old headers after the record closed, and runs the helper again without the declared names', async () => {
    const { gate, f, clientId, set } = await runningClient();
    await callTool(set, ECHO, { text: 'before' });

    f.store.clients.detach(clientId, 'other');
    await callTool(set, ECHO, { text: 'after' });

    expect(surfacesOfCalls(gate)).toEqual(['s1', 'none']);
    expect(helperEnvs(f)).toHaveLength(2);
    expect('SURFACE_ID' in (helperEnvs(f)[1] ?? {})).toBe(false);
  });

  it('fails the call after the close with the helper failure text when the helper then fails', async () => {
    const { gate } = await gatedFixture();
    const f = await clientFixture({ user: helperServer(gate), script: [{ stdout: SUCCESSFUL_HELPER_STDOUT }, { code: 5 }] });
    const session = sessionOf(f.store, f.temp.project);
    const clientId = clientOf(f.store, session.id, { SURFACE_ID: 's1' });
    const set = await toolSetOf(f, session, await runOf(f.store, session.id, clientId));
    await callTool(set, ECHO, { text: 'before' });

    f.store.clients.detach(clientId, 'other');
    const failure = await callTool(set, ECHO, { text: 'after' }).then(
      (result) => JSON.stringify(result),
      (error: unknown) => (error as Error).message,
    );

    expect(failure).toContain(`headersHelper of MCP server "${SERVER}" exited with code 5.`);
    expect(surfacesOfCalls(gate)).toEqual(['s1']);
  });

  it('lets a call in flight at the close complete on its connection', async () => {
    const { gate, fixture, f, clientId, set } = await runningClient();

    const inFlight = callTool(set, SLOW, {});
    await vi.waitFor(() => expect(gate.rpc('tools/call')).toHaveLength(1), { timeout: 5_000 });
    f.store.clients.detach(clientId, 'other');
    fixture.releaseSlow();

    await expect(inFlight).resolves.toBeDefined();
    expect(surfacesOfCalls(gate)).toEqual(['s1']);
    expect(helperEnvs(f)).toHaveLength(1);
  });

  it('leaves the connection of another client with its own values untouched', async () => {
    const { gate, f, session, clientId, set } = await runningClient();
    const other = clientOf(f.store, session.id, { SURFACE_ID: 's2' });
    const otherSet = await toolSetOf(f, session, await runOf(f.store, session.id, other));
    await callTool(otherSet, ECHO, { text: 'other' });

    f.store.clients.detach(clientId, 'other');
    await callTool(set, ECHO, { text: 'closed' });
    await callTool(otherSet, ECHO, { text: 'other again' });

    expect(surfacesOfCalls(gate)).toEqual(['s2', 'none', 's2']);
    expect(helperEnvs(f).map((env) => env['SURFACE_ID'])).toEqual(['s1', 's2', undefined]);
  });

  it('keeps the values of an awaiting record', async () => {
    const { gate, f, clientId, set } = await runningClient();

    expect(f.store.clients.streamEnded(clientId, 'holder')).toBe('awaiting');
    await callTool(set, ECHO, { text: 'awaiting' });

    expect(surfacesOfCalls(gate)).toEqual(['s1']);
    expect(helperEnvs(f)).toHaveLength(1);
  });
});
