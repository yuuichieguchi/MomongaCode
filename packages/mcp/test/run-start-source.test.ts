import { describe, expect, it } from 'vitest';
import { McpUnavailableError, createMcpToolSource } from '@momonga/mcp';
import { NEVER_ABORTED } from './mcp-harness.ts';
import { CONNECT_OPENING, FAILURES_THAT_OPEN, serverWithOpenBreaker } from './run-start-fakes.ts';

describe('the mcp tool source forwards the run-start flag to the connection (10.5)', () => {
  it('a listing without the flag fails fast while the breaker is open', async () => {
    const { connection, gate } = await serverWithOpenBreaker();
    gate.answer = () => 'forward';
    const source = createMcpToolSource({ server: 'remote', connection });

    const failure = await source.list({ signal: NEVER_ABORTED }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(McpUnavailableError);
    expect(gate.rpc(CONNECT_OPENING)).toHaveLength(FAILURES_THAT_OPEN);
  });

  it('a listing at run start gets through the open breaker and lists the server tools', async () => {
    const { connection, gate } = await serverWithOpenBreaker();
    gate.answer = () => 'forward';
    const source = createMcpToolSource({ server: 'remote', connection });

    const tools = await source.list({ signal: NEVER_ABORTED, runStart: true });

    expect(tools.map((tool) => tool.name)).toContain('mcp__remote__echo');
    expect(gate.rpc(CONNECT_OPENING)).toHaveLength(FAILURES_THAT_OPEN + 1);
    expect(connection.diagnostics().state).toBe('connected');
  });
});
