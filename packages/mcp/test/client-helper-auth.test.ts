import { describe, expect, it } from 'vitest';
import { McpUnavailableError } from '@momonga/mcp';
import { NEVER_ABORTED } from './mcp-harness.ts';
import { HELPER_AUTHORIZATION, exited, SUCCEEDS } from './headers-helper-fakes.ts';
import type { GateAnswer } from './headers-helper-fakes.ts';
import { CONNECT_OPENING, FAILURES_THAT_OPEN, serverWithOpenBreaker } from './run-start-fakes.ts';
import { BREAKER_OPEN_MS, failureOf, gated, helperConnection, rejectedText } from './client-fixtures.ts';

const NO_AUTHORIZATION = exited(0, JSON.stringify({ 'X-Team': 'blue' }));

describe('authState is headers_helper when the helper overrides a settings Authorization (10.2, C4)', () => {
  it('reports headers_helper, not static_header, and sends only the helper Authorization', async () => {
    const gate = await gated();
    const { connection } = helperConnection(gate, [SUCCEEDS], { Authorization: 'Bearer static-header-value' });

    expect(await connection.authState(NEVER_ABORTED)).toEqual({ state: 'headers_helper' });
    expect(gate.rpc(CONNECT_OPENING).map((record) => record.authorization)).toEqual([HELPER_AUTHORIZATION]);
  });
});

describe('without helper Authorization a 401 or 403 is handled as main handles it (10.1, C4)', () => {
  it('a 403 while connecting fails the connect without running the helper again', async () => {
    const gate = await gated();
    gate.answer = (): GateAnswer => 403;
    const { connection, helper } = helperConnection(gate, [NO_AUTHORIZATION]);

    const failure = await failureOf(() => connection.connect());

    expect(failure).toBeDefined();
    expect(failure?.message).not.toBe(rejectedText(403));
    expect(helper.requests).toHaveLength(1);
    expect(gate.rpc(CONNECT_OPENING)).toHaveLength(1);
    expect(gate.rpc(CONNECT_OPENING)[0]?.headers['x-team']).toBe('blue');
  });

  it.each([401, 403] as const)('a %d on a tool call is not retried with the helper', async (status) => {
    const gate = await gated();
    gate.answer = (record): GateAnswer => (record.method === 'tools/call' ? status : 'forward');
    const { connection, helper } = helperConnection(gate, [NO_AUTHORIZATION]);
    await connection.connect();

    const failure = await failureOf(() => connection.callTool({ name: 'echo', arguments: { text: 'x' }, signal: NEVER_ABORTED }));

    expect(failure).toBeDefined();
    expect(failure?.message).not.toBe(rejectedText(status));
    expect(helper.requests).toHaveLength(1);
    expect(gate.rpc(CONNECT_OPENING)).toHaveLength(1);
  });
});

describe('a failed run-start attempt does not restart the 60 s of an open breaker (10.5, C4)', () => {
  it('reaches the server while open, fails, and the breaker still lets a call through 60 s after it opened', async () => {
    const { connection, gate, clock } = await serverWithOpenBreaker();
    clock.advance(BREAKER_OPEN_MS / 2);

    const attempt = await failureOf(() => connection.listTools({ signal: NEVER_ABORTED, runStart: true } as never));

    expect(attempt).toBeDefined();
    expect(gate.rpc(CONNECT_OPENING)).toHaveLength(FAILURES_THAT_OPEN + 1);
    clock.advance(BREAKER_OPEN_MS / 2);
    gate.answer = () => 'forward';
    const tools = await connection.listTools({ signal: NEVER_ABORTED });
    expect(tools.map((tool) => tool.name)).toContain('echo');
  });

  it('counts the failed run-start attempt as main counts a failed connect: calls inside the run still fail fast', async () => {
    const { connection, gate } = await serverWithOpenBreaker();

    await failureOf(() => connection.listTools({ signal: NEVER_ABORTED, runStart: true } as never));
    const reached = gate.records.length;
    const call = await failureOf(() => connection.callTool({ name: 'echo', arguments: { text: 'x' }, signal: NEVER_ABORTED }));

    expect(gate.rpc(CONNECT_OPENING)).toHaveLength(FAILURES_THAT_OPEN + 1);
    expect(call).toBeInstanceOf(McpUnavailableError);
    expect(gate.records).toHaveLength(reached);
  });
});
