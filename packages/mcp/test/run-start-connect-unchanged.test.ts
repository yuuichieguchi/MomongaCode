import { describe, expect, it } from 'vitest';
import { McpUnavailableError } from '@momonga/mcp';
import { NEVER_ABORTED } from './mcp-harness.ts';
import { serverWithOpenBreaker } from './run-start-fakes.ts';

describe('calls inside a run keep failing fast while the breaker is open (10.5)', () => {
  it('a tool call and a tools/list made outside a run start do not reach the server', async () => {
    const { connection, gate } = await serverWithOpenBreaker();
    gate.answer = () => 'forward';
    const before = gate.records.length;

    const call = await connection.callTool({ name: 'echo', arguments: { text: 'x' }, signal: NEVER_ABORTED }).catch((error: unknown) => error);
    const list = await connection.listTools({ signal: NEVER_ABORTED }).catch((error: unknown) => error);

    expect(call).toBeInstanceOf(McpUnavailableError);
    expect(list).toBeInstanceOf(McpUnavailableError);
    expect(gate.records).toHaveLength(before);
  });
});
