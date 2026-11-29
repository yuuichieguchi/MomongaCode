import { describe, expect, it } from 'vitest';
import { McpUnavailableError } from '@momonga/mcp';
import { NEVER_ABORTED } from './mcp-harness.ts';
import { makeRemoteConnection } from './remote-harness.ts';
import { HELPER_AUTHORIZATION } from './headers-helper-fakes.ts';
import { CONNECT_OPENING, FAILURES_THAT_OPEN, serverWithOpenBreaker } from './run-start-fakes.ts';
import { BREAKER_OPEN_MS, failureOf, gated } from './client-fixtures.ts';

describe('a server without headersHelper keeps main authState (10.2)', () => {
  it('reports a static Authorization as static_header', async () => {
    const gate = await gated();
    const { connection } = makeRemoteConnection({ fixture: gate, headers: { Authorization: HELPER_AUTHORIZATION } });

    expect(await connection.authState(NEVER_ABORTED)).toEqual({ state: 'static_header' });
  });
});

describe('main breaker timing outside a run start (10.5)', () => {
  it('refuses before 60 s and lets one call through once 60 s have passed since it opened', async () => {
    const { connection, gate, clock } = await serverWithOpenBreaker();
    gate.answer = () => 'forward';
    clock.advance(BREAKER_OPEN_MS - 1);

    expect(await failureOf(() => connection.listTools({ signal: NEVER_ABORTED }))).toBeInstanceOf(McpUnavailableError);
    expect(gate.rpc(CONNECT_OPENING)).toHaveLength(FAILURES_THAT_OPEN);
    clock.advance(1);
    expect((await connection.listTools({ signal: NEVER_ABORTED })).map((tool) => tool.name)).toContain('echo');
  });
});
