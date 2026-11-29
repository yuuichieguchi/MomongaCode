import { describe, expect, it } from 'vitest';
import { INITIALIZE, startAgent } from './acp-harness.ts';
import { SESSION } from './fake-backend.ts';
import { createClientRecord } from '../src/client/client-record.ts';
import { virtualClock } from './fake-supervisor.ts';
import { REPORT, scriptedClient } from './client/client-fixtures.ts';

describe('the ACP bridge is released only after the detaches begun at the connection end settle (design §3.3)', () => {
  it('keeps released() pending while a detach is in flight and settles it once the detach ends', async () => {
    let finishDetach: (() => void) | undefined;
    const detachStarted = Promise.withResolvers<void>();
    const harness = startAgent({
      clientRecords: {
        attach: async () => harness.runtime,
        adopt: async () => harness.runtime,
        detach: async () => undefined,
        detachAll: () => {
          detachStarted.resolve();
          return new Promise<void>((resolve) => {
            finishDetach = resolve;
          });
        },
        clientIdOf: () => 'client-1',
      },
    });
    await harness.peer.request('initialize', INITIALIZE);
    await harness.peer.request('session/new', { cwd: SESSION.cwd, mcpServers: [] });
    await harness.peer.close();
    await detachStarted.promise;
    const released = harness.bridge.released();
    expect(await Promise.race([released, Promise.resolve('pending' as const)])).toBe('pending');
    finishDetach?.();
    await expect(released).resolves.toBeUndefined();
  });

  it('settles released() and reports nothing when the DELETE of a record fails (D-b)', async () => {
    const scripted = scriptedClient([{ kind: 'attached', clientId: 'client-1', then: 'hold' }]);
    scripted.client.detachClient = async () => {
      throw new Error('the daemon answered 500');
    };
    const closing = new AbortController();
    const record = createClientRecord({ client: scripted.client, kind: 'acp', follows: false, report: () => REPORT, clock: virtualClock(), random: () => 0.5, reconnectBoundMs: 1000, restoreConnection: async () => undefined, signal: closing.signal });
    const harness = startAgent({
      clientRecords: {
        attach: async ({ sessionId, source }) => {
          await record.open({ sessionId, source });
          return harness.runtime;
        },
        adopt: async () => harness.runtime,
        detach: (_sessionId, reason) => record.detach(reason),
        detachAll: (reason) => record.detach(reason),
        clientIdOf: () => 'client-1',
      },
    });
    await harness.peer.request('initialize', INITIALIZE);
    await harness.peer.request('session/new', { cwd: SESSION.cwd, mcpServers: [] });
    await harness.peer.close();
    await harness.bridge.released();
    expect(harness.reports).toEqual([]);
    expect(scripted.holding()).toBe(0);
    closing.abort();
  });
});
