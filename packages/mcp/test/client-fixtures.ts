import { makeRemoteConnection, startHttpFixture } from './remote-harness.ts';
import { HELPER_COMMAND, scriptedHelper, startGate } from './headers-helper-fakes.ts';
import type { Gate, HelperScript } from './headers-helper-fakes.ts';

export const SERVER = 'remote';

export const BREAKER_OPEN_MS = 60_000;

export const rejectedText = (status: number): string => `MCP server "${SERVER}" rejected the headers from its headersHelper (HTTP ${status}).`;

export const gated = async (): Promise<Gate> => startGate((await startHttpFixture({ era: 'legacy' })).url);

export const helperConnection = (gate: Pick<Gate, 'url'>, script: readonly HelperScript[], headers?: Record<string, string>) => {
  const helper = scriptedHelper(...script);
  const harness = makeRemoteConnection({
    fixture: gate,
    connection: {
      config: { type: 'http', url: gate.url, headersHelper: HELPER_COMMAND, ...(headers === undefined ? {} : { headers }) },
      headersHelper: helper.port,
    } as never,
  });
  return { ...harness, helper };
};

export const failureOf = async (attempt: () => Promise<unknown>): Promise<Error | undefined> =>
  attempt().then(
    () => undefined,
    (error: unknown) => error as Error,
  );
