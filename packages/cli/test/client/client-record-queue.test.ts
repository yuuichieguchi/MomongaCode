import { pollUntil } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import { createClientRecord } from '../../src/client/client-record.ts';
import type { RuntimeClient } from '../../src/client/runtime-client.ts';
import { virtualClock } from '../fake-supervisor.ts';
import { REPORT, errno, refusal, scriptedClient } from './client-fixtures.ts';
import type { ScriptedAttach, ScriptedClient } from './client-fixtures.ts';

const WAIT = { boundMs: 3000 };

const recordOf = (client: RuntimeClient) => {
  const controller = new AbortController();
  const record = createClientRecord({
    client,
    kind: 'tui',
    follows: true,
    report: () => REPORT,
    clock: virtualClock(),
    random: () => 0.5,
    reconnectBoundMs: 1000,
    restoreConnection: async () => undefined,
    signal: controller.signal,
  });
  return { record, stop: () => controller.abort() };
};

const held = (clientId: string): ScriptedAttach => ({ kind: 'attached', clientId, then: 'hold' });

const gatedAttach = (scripted: ScriptedClient) => {
  const gate = Promise.withResolvers<void>();
  const attachClient = scripted.client.attachClient.bind(scripted.client);
  scripted.client.attachClient = async function* (body, options) {
    await gate.promise;
    yield* attachClient(body, options);
  };
  return gate;
};

describe('every operation on a client record goes through its one queue, in call order (D-a)', () => {
  it('a detach asked while the attach is in flight waits for it and then detaches with its reason', async () => {
    const scripted = scriptedClient([held('client-1')]);
    const gate = gatedAttach(scripted);
    const { record, stop } = recordOf(scripted.client);
    const opened = record.open({ sessionId: 'session-1', source: 'startup' });
    const detached = record.detach('prompt_input_exit');
    gate.resolve();
    await opened;
    await detached;
    expect(scripted.detaches).toEqual([{ clientId: 'client-1', reason: 'prompt_input_exit' }]);
    expect(scripted.holding()).toBe(0);
    stop();
  });

  it('a detach asked while the attach is in flight sends nothing when that attach fails', async () => {
    const scripted = scriptedClient([{ kind: 'thrown', error: errno('ECONNREFUSED') }]);
    const { record, stop } = recordOf(scripted.client);
    const opened = record.open({ sessionId: 'session-1', source: 'startup' });
    const detached = record.detach('prompt_input_exit');
    await expect(opened).rejects.toThrow('ECONNREFUSED');
    await expect(detached).resolves.toBeUndefined();
    expect(scripted.detaches).toEqual([]);
    stop();
  });

  it('an attach asked while another is in flight queues behind it and replaces the record the earlier one produced', async () => {
    const scripted = scriptedClient([held('client-1'), held('client-2')]);
    const gate = gatedAttach(scripted);
    const { record, stop } = recordOf(scripted.client);
    const first = record.open({ sessionId: 'session-1', source: 'startup' });
    const second = record.open({ sessionId: 'session-2', source: 'clear' });
    gate.resolve();
    expect(await first).toBe('client-1');
    expect(await second).toBe('client-2');
    expect(scripted.bodies.map((body) => [body['sessionId'], body['source'], body['replaces']])).toEqual([
      ['session-1', 'startup', undefined],
      ['session-2', 'clear', 'client-1'],
    ]);
    stop();
  });

  it('an attach after a failed attach replaces nothing', async () => {
    const scripted = scriptedClient([{ kind: 'thrown', error: errno('ECONNREFUSED') }, held('client-2')]);
    const { record, stop } = recordOf(scripted.client);
    await expect(record.open({ sessionId: 'session-1', source: 'startup' })).rejects.toThrow('ECONNREFUSED');
    await record.open({ sessionId: 'session-2', source: 'clear' });
    expect(scripted.bodies[1]?.['replaces']).toBeUndefined();
    stop();
  });
});

describe('a request issued while an open is in flight carries the record that open produces', () => {
  it.each(['clear', 'resume'] as const)('ready() during open(%s) waits for it and gives the new id', async (source) => {
    const scripted = scriptedClient([held('client-1'), held('client-2')]);
    const { record, stop } = recordOf(scripted.client);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    const gate = gatedAttach(scripted);
    const opened = record.open({ sessionId: 'session-2', source });
    const ready = record.ready();
    gate.resolve();
    await opened;
    expect(await ready).toBe('client-2');
    stop();
  });

  it('a renew after a refused request attaches for the session the record holds after the in-flight open', async () => {
    const scripted = scriptedClient([held('client-1'), held('client-2'), held('client-3')]);
    const { record, stop } = recordOf(scripted.client);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await record.open({ sessionId: 'session-2', source: 'clear' });
    await scripted.client.clientRecord?.renew();
    expect(scripted.bodies[2]).toMatchObject({ sessionId: 'session-2', source: 'resume' });
    stop();
  });
});

describe('a detach ends the record object', () => {
  it('attaches nothing for an open or adopt asked after the detach', async () => {
    const scripted = scriptedClient([held('client-1'), held('client-2')]);
    const { record, stop } = recordOf(scripted.client);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    const detached = record.detach('prompt_input_exit');
    await expect(record.open({ sessionId: 'session-2', source: 'clear' })).resolves.toBeUndefined();
    await expect(record.adopt({ sessionId: 'session-2', clientId: 'client-9' })).resolves.toBeUndefined();
    await detached;
    expect(scripted.bodies.map((body) => body['source'])).toEqual(['startup']);
    expect(scripted.detaches).toEqual([{ clientId: 'client-1', reason: 'prompt_input_exit' }]);
    expect(record.clientId).toBeUndefined();
    stop();
  });
});

describe('a detach that cannot be delivered changes nothing of the client (D-b)', () => {
  it('resolves when the DELETE fails, and releases its stream', async () => {
    const scripted = scriptedClient([held('client-1')]);
    scripted.client.detachClient = async () => {
      throw errno('ECONNREFUSED');
    };
    const { record, stop } = recordOf(scripted.client);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await expect(record.detach('other')).resolves.toBeUndefined();
    expect(scripted.holding()).toBe(0);
    expect(record.clientId).toBeUndefined();
    stop();
  });
});

describe('a move announcement that cannot be delivered does not stop the move', () => {
  it('resolves when the PATCH fails, so the process is still replaced', async () => {
    const scripted = scriptedClient([held('client-1')]);
    scripted.client.announceClientMove = async () => {
      throw errno('ENOENT');
    };
    const { record, stop } = recordOf(scripted.client);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await expect(record.announceMove()).resolves.toBeUndefined();
    expect(record.clientId).toBe('client-1');
    stop();
  });
});

describe('a client whose follow loop failed takes a record again before its next request (design §3.3)', () => {
  it('attaches again with resume instead of failing every later request', async () => {
    const scripted = scriptedClient([{ kind: 'attached', clientId: 'client-1', then: refusal(409, 'client_closed') }, { kind: 'thrown', error: refusal(409, 'client_closed') }, held('client-2')]);
    const { record, stop } = recordOf(scripted.client);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await pollUntil(async () => (await record.ready()) === 'client-2', { description: 'the record taken again after the failed follow loop', ...WAIT });
    expect(scripted.bodies.map((body) => body['source'])).toEqual(['startup', 'reconnect', 'resume']);
    stop();
  });

  it('fails the request whose attach fails, and tries again at the next request', async () => {
    const scripted = scriptedClient([{ kind: 'attached', clientId: 'client-1', then: refusal(409, 'client_closed') }, { kind: 'thrown', error: errno('ECONNREFUSED') }, held('client-1')]);
    const { record, stop } = recordOf(scripted.client);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    let failure: unknown;
    await pollUntil(
      async () =>
        record.ready().then(
          () => false,
          (error: unknown) => {
            failure = error;
            return true;
          },
        ),
      { description: 'the failed attach after the failed follow loop', ...WAIT },
    );
    expect(String(failure)).toContain('ECONNREFUSED');
    expect(await record.ready()).toBe('client-1');
    stop();
  });
});
