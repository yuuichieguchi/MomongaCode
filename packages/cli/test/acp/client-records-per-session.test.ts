import { describe, expect, it } from 'vitest';
import { createAcpClientRecords } from '../../src/acp/client-records.ts';
import { createClientRecord } from '../../src/client/client-record.ts';
import { virtualClock } from '../fake-supervisor.ts';
import { REPORT, scriptedClient } from '../client/client-fixtures.ts';

describe('one client record per session id on one ACP connection', () => {
  it('two concurrent loads of one session share one record, the second replacing the first, and the connection end detaches it once', async () => {
    const scripted = scriptedClient([
      { kind: 'attached', clientId: 'client-1', then: 'hold' },
      { kind: 'attached', clientId: 'client-2', then: 'hold' },
    ]);
    const closing = new AbortController();
    const records = createAcpClientRecords(async () => ({
      client: scripted.client,
      record: createClientRecord({ client: scripted.client, kind: 'acp', follows: false, report: () => REPORT, clock: virtualClock(), random: () => 0.5, reconnectBoundMs: 1000, restoreConnection: async () => undefined, signal: closing.signal }),
    }));
    await Promise.all([records.attach({ sessionId: 'session-1', source: 'resume' }), records.attach({ sessionId: 'session-1', source: 'resume' })]);
    expect(scripted.bodies.map((body) => body['replaces'])).toEqual([undefined, 'client-1']);
    expect(records.clientIdOf('session-1')).toBe('client-2');
    await records.detachAll('other');
    expect(scripted.detaches).toEqual([{ clientId: 'client-2', reason: 'other' }]);
    expect(scripted.holding()).toBe(0);
    closing.abort();
  });
});
