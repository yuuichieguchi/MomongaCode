import { expect } from 'vitest';
import { McpUnavailableError } from '@momonga/mcp';
import { makeRemoteConnection, startHttpFixture } from './remote-harness.ts';
import { startGate } from './headers-helper-fakes.ts';
import type { GateAnswer } from './headers-helper-fakes.ts';

export const FAILURES_THAT_OPEN = 3;

export const CONNECT_OPENING = 'server/discover';

export const serverWithOpenBreaker = async () => {
  const fixture = await startHttpFixture({ era: 'legacy' });
  const gate = await startGate(fixture.url);
  gate.answer = (): GateAnswer => 503;
  const harness = makeRemoteConnection({ fixture: gate });
  for (let failure = 0; failure < FAILURES_THAT_OPEN; failure += 1) await harness.connection.connect().catch(() => undefined);
  const refused = await harness.connection.connect().then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(McpUnavailableError);
  expect(gate.rpc(CONNECT_OPENING)).toHaveLength(FAILURES_THAT_OPEN);
  return { fixture, gate, ...harness };
};
