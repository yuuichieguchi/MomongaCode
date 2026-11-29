import { describe, expect, it, vi } from 'vitest';
import { HOST_READ_BOUND_MS, OperationLimitError } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, driveFakeTime } from '@momonga/testkit';
import { SERVER, SESSION_PATH, clientFixture, clientOf, gatedFixture, helperServer, runOf, toolSetOf } from './mcp-client-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const ECHO = `mcp__${SERVER}__echo`;

type Stopping = { stopText?(stop: { bound: string; ms: number; checkpoint: Record<string, unknown> | undefined }): Promise<string> };

describe('the stop text of an MCP call answered on a new pool is bounded', () => {
  it('ends with the host read bound when the settings read of the new pool never settles', async () => {
    const { gate } = await gatedFixture();
    const f = await clientFixture({ user: helperServer(gate) });
    const session = f.store.createSession({ cwd: f.temp.project, env: { PATH: SESSION_PATH }, permissionMode: 'manual', model: 'default' });
    const clientId = clientOf(f.store, session.id, { SURFACE_ID: 's1' });
    const set = await toolSetOf(f, session, await runOf(f.store, session.id, clientId), { runStart: true });
    const tool = set.get(ECHO) as Stopping | undefined;
    f.store.clients.detach(clientId, 'other');
    f.settings.referenceEnvFor = (_session, _snapshot, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    let settled = false;
    const stopping = tool?.stopText?.({ bound: 'total', ms: 1_000, checkpoint: undefined }).finally(() => {
      settled = true;
    });
    const outcome = stopping?.catch((error: unknown) => error);
    await driveFakeTime(f.timers, { done: () => settled, horizonAt: f.timers.now() + HOST_READ_BOUND_MS, description: 'the stop text to end at the host read bound' });
    expect(await outcome).toBeInstanceOf(OperationLimitError);
  });
});
