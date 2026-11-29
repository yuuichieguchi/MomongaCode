import { describe, expect, it } from 'vitest';
import { createClientRecord } from '../../src/client/client-record.ts';
import type { RuntimeClient } from '../../src/client/runtime-client.ts';
import { virtualClock } from '../fake-supervisor.ts';
import { REPORT, scriptedClient } from './client-fixtures.ts';

describe('a detach reaches the daemon while the stream of the record is still held (design §3.3 TUI, §4 SessionEnd)', () => {
  it.each(['prompt_input_exit', 'resume', 'other'] as const)('sends DELETE with %s before it releases its stream, so the daemon never sees the stream end first', async (reason) => {
    const scripted = scriptedClient([{ kind: 'attached', clientId: 'client-1', then: 'hold' }]);
    const streams: AbortSignal[] = [];
    const releasedAtDetach: boolean[] = [];
    const client = { ...scripted.client, attachClient: (body: Parameters<RuntimeClient['attachClient']>[0], options: { signal?: AbortSignal } = {}) => {
      if (options.signal !== undefined) streams.push(options.signal);
      return scripted.client.attachClient(body, options);
    }, detachClient: async (clientId: string, given: string) => {
      releasedAtDetach.push(...streams.map((signal) => signal.aborted));
      await scripted.client.detachClient(clientId, given as typeof reason);
    } } as RuntimeClient;
    const controller = new AbortController();
    const record = createClientRecord({ client, kind: 'tui', follows: true, report: () => REPORT, clock: virtualClock(), random: () => 0.5, reconnectBoundMs: 1000, restoreConnection: async () => {}, signal: controller.signal });
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await record.detach(reason);
    expect(releasedAtDetach).toEqual([false]);
    expect(streams.map((signal) => signal.aborted)).toEqual([true]);
    expect(scripted.detaches).toEqual([{ clientId: 'client-1', reason }]);
    expect(scripted.bodies.map((body) => body['source'])).toEqual(['startup']);
    controller.abort();
  });
});
