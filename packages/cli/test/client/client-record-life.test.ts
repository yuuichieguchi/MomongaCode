import { afterMicrotasks, pollUntil } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import { createClientRecord } from '../../src/client/client-record.ts';
import type { RuntimeClient } from '../../src/client/runtime-client.ts';
import type { CliClock } from '../../src/ports.ts';
import { virtualClock } from '../fake-supervisor.ts';
import { REPORT, errno, fakeDaemon, runtimeClientOf, scriptedClient } from './client-fixtures.ts';
import type { ScriptedAttach } from './client-fixtures.ts';

const WAIT = { boundMs: 3000 };

const recordOn = (client: RuntimeClient, clock: CliClock = virtualClock()) => {
  const controller = new AbortController();
  const record = createClientRecord({ client, kind: 'tui', follows: true, report: () => REPORT, clock, random: () => 0.5, reconnectBoundMs: 60_000, restoreConnection: async () => undefined, signal: controller.signal });
  return { record, stop: () => controller.abort() };
};

const held = (clientId: string): ScriptedAttach => ({ kind: 'attached', clientId, then: 'hold' });

describe('a detach ends the record for every attach of its queue', () => {
  it('a renew asked after the detach attaches nothing and gives no id', async () => {
    const scripted = scriptedClient([held('client-1'), held('client-2')]);
    const { record, stop } = recordOn(scripted.client);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    const detached = record.detach('prompt_input_exit');
    const renewed = scripted.client.clientRecord?.renew();
    await detached;
    expect(await renewed).toBeUndefined();
    expect(scripted.bodies.map((body) => body['source'])).toEqual(['startup']);
    stop();
  });

  it('a request refused with client_closed after the detach fails with that refusal and attaches nothing', async (context) => {
    const daemon = await fakeDaemon(context);
    const client = runtimeClientOf(context, daemon);
    const { record, stop } = recordOn(client);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    daemon.refuseNext('POST', '/v1/sessions/session-1/runs', { status: 409, code: 'client_closed' });
    const run = client.createRun('session-1', 'go');
    await record.detach('prompt_input_exit');
    await expect(run).rejects.toMatchObject({ status: 409, code: 'client_closed' });
    expect(daemon.seen.filter((entry) => entry.method === 'POST' && entry.url === '/v1/clients')).toHaveLength(1);
    stop();
  });
});

describe('the streams a record opens', () => {
  it('establishes that aborting an attach stream of the runtime client rejects its next read', async (context) => {
    const daemon = await fakeDaemon(context);
    const client = runtimeClientOf(context, daemon);
    const stop = new AbortController();
    const stream = client.attachClient({ sessionId: 'session-1', kind: 'tui', source: 'startup', follows: true, ...REPORT }, { signal: stop.signal });
    await stream.next();
    const next = stream.next();
    stop.abort();
    await expect(next).rejects.toThrow();
  });

  it('observes the end of a stream it opened and then dropped because the record was detached during the reattach', async () => {
    const gate = Promise.withResolvers<void>();
    const unobserved: unknown[] = [];
    const onUnhandled = (reason: unknown): void => void unobserved.push(reason);
    process.on('unhandledRejection', onUnhandled);
    let attaches = 0;
    const client = {
      attachClient: async function* (_body: Record<string, unknown>, options: { signal?: AbortSignal } = {}) {
        attaches += 1;
        if (attaches === 1) {
          yield { type: 'client.attached', clientId: 'client-1' };
          throw errno('ECONNRESET');
        }
        await gate.promise;
        yield { type: 'client.attached', clientId: 'client-1' };
        await new Promise<void>((_resolve, reject) => {
          options.signal?.addEventListener('abort', () => reject(new Error('This operation was aborted')), { once: true });
        });
      },
      detachClient: async () => undefined,
      announceClientMove: async () => undefined,
    } as unknown as RuntimeClient;
    const { record, stop } = recordOn(client);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await pollUntil(() => attaches === 2, { description: 'the reattach', ...WAIT });
    const detached = record.detach('prompt_input_exit');
    gate.resolve();
    await detached;
    stop();
    await afterMicrotasks();
    process.off('unhandledRejection', onUnhandled);
    expect(unobserved).toEqual([]);
  });
});

describe('one stop for the whole follow of a record', () => {
  it('a detach during the second loss ends the back-off at once', async () => {
    const base = virtualClock();
    const sleeps: AbortSignal[] = [];
    const clock: CliClock = {
      ...base,
      sleep: async (ms, signal) => {
        if (signal !== undefined) sleeps.push(signal);
        if (sleeps.length === 1) return;
        await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
      },
    };
    const scripted = scriptedClient([
      { kind: 'attached', clientId: 'client-1', then: errno('ECONNRESET') },
      { kind: 'attached', clientId: 'client-1', then: errno('ECONNRESET') },
    ]);
    const { record, stop } = recordOn(scripted.client, clock);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await pollUntil(() => sleeps.length === 2, { description: 'the back-off of the second loss', ...WAIT });
    await record.detach('prompt_input_exit');
    expect(sleeps[1]?.aborted).toBe(true);
    stop();
  });
});
