import { describe, expect, it } from 'vitest';
import { NEVER_ABORTED } from './mcp-harness.ts';
import { CONNECT_OPENING, FAILURES_THAT_OPEN, serverWithOpenBreaker } from './run-start-fakes.ts';

describe('a connect attempt at a run start is tried while the breaker is open (10.5)', () => {
  it('reaches the server, and its success closes the breaker', async () => {
    const { connection, gate } = await serverWithOpenBreaker();
    gate.answer = () => 'forward';

    const tools = await connection.listTools({ signal: NEVER_ABORTED, runStart: true } as never);

    expect(tools.map((tool) => tool.name)).toContain('echo');
    expect(gate.rpc(CONNECT_OPENING)).toHaveLength(FAILURES_THAT_OPEN + 1);
    expect(connection.diagnostics().state).toBe('connected');
    expect((await connection.listTools({ signal: NEVER_ABORTED })).map((tool) => tool.name)).toContain('echo');
  });
});
