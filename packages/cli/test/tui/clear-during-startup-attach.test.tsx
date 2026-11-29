import { createElement } from 'react';
import { systemTiming } from '@momonga/foundation';
import { pollUntil } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import { createClientRecord } from '../../src/client/client-record.ts';
import { App } from '../../src/tui/app.tsx';
import type { AppProps, TuiOutcome } from '../../src/tui/app.tsx';
import type { TuiBackend } from '../../src/tui/backend.ts';
import { fakeBackend } from '../fake-backend.ts';
import { virtualClock } from '../fake-supervisor.ts';
import { KEYS, renderObservable, untilFrame } from '../ink-helpers.ts';
import { type } from '../tui-harness.tsx';
import { REPORT, scriptedClient } from '../client/client-fixtures.ts';
import { WIDE_TEST_SCREEN, fakeScreenTerminal } from './screen-fakes.ts';

const WAIT = { boundMs: 3000 };

describe('/clear while the startup attach is still in flight (D-a)', () => {
  it('attaches clear for the new session behind the startup attach, replacing its record, and exits with prompt_input_exit', async () => {
    const scripted = scriptedClient([
      { kind: 'attached', clientId: 'client-1', then: 'hold' },
      { kind: 'attached', clientId: 'client-2', then: 'hold' },
    ]);
    const gate = Promise.withResolvers<void>();
    const attachClient = scripted.client.attachClient.bind(scripted.client);
    scripted.client.attachClient = async function* (body, options) {
      await gate.promise;
      yield* attachClient(body, options);
    };
    const closing = new AbortController();
    const record = createClientRecord({ client: scripted.client, kind: 'tui', follows: true, report: () => REPORT, clock: virtualClock(), random: () => 0.5, reconnectBoundMs: 1000, restoreConnection: async () => undefined, signal: closing.signal });
    const backend = fakeBackend({});
    const open = backend.openSession.bind(backend);
    const sessionIds: string[] = [];
    backend.openSession = async (...given: Parameters<TuiBackend['openSession']>) => {
      const session = await open(...given);
      sessionIds.push(session.id);
      return session;
    };
    backend.attachClient = async (source) => {
      await record.open({ sessionId: sessionIds.at(-1) ?? 'none', source });
    };
    backend.detachClient = (reason) => record.detach(reason);
    const outcomes: TuiOutcome[] = [];
    const app = renderObservable(
      createElement(App, {
        backend,
        terminal: fakeScreenTerminal({ ...WIDE_TEST_SCREEN }),
        initialMode: undefined,
        now: Date.now,
        timers: systemTiming,
        onExit: (outcome: TuiOutcome) => {
          outcomes.push(outcome);
          closing.abort();
        },
      } as AppProps),
    );
    await untilFrame(app, 'mode: manual');
    await pollUntil(() => sessionIds.length === 1, { description: 'the first session', ...WAIT });
    await type(app, '/clear', '> /clear');
    app.stdin.write(KEYS.enter);
    await pollUntil(() => sessionIds.length === 2, { description: 'the session of /clear', ...WAIT });
    app.stdin.write(KEYS.ctrlD);
    await untilFrame(app, 'Press ctrl+d again to exit');
    app.stdin.write(KEYS.ctrlD);
    gate.resolve();
    await pollUntil(() => outcomes.length > 0, { description: 'the exit', ...WAIT });
    expect(scripted.bodies.map((body) => [body['sessionId'], body['source'], body['replaces']])).toEqual([
      [sessionIds[0], 'startup', undefined],
      [sessionIds[1], 'clear', 'client-1'],
    ]);
    expect(scripted.detaches).toEqual([{ clientId: 'client-2', reason: 'prompt_input_exit' }]);
    expect(outcomes.map((outcome) => outcome.error?.message)).toEqual([undefined]);
  });

  it('attaches nothing for a /clear session that opens after the exit detached, and exits once', async () => {
    const scripted = scriptedClient([{ kind: 'attached', clientId: 'client-1', then: 'hold' }, { kind: 'attached', clientId: 'client-2', then: 'hold' }]);
    const closing = new AbortController();
    const record = createClientRecord({ client: scripted.client, kind: 'tui', follows: true, report: () => REPORT, clock: virtualClock(), random: () => 0.5, reconnectBoundMs: 1000, restoreConnection: async () => undefined, signal: closing.signal });
    const backend = fakeBackend({});
    const open = backend.openSession.bind(backend);
    const sessionIds: string[] = [];
    const secondOpen = Promise.withResolvers<void>();
    const detachSent = Promise.withResolvers<void>();
    backend.openSession = async (...given: Parameters<TuiBackend['openSession']>) => {
      if (sessionIds.length === 1) await secondOpen.promise;
      const session = await open(...given);
      sessionIds.push(session.id);
      return session;
    };
    backend.attachClient = async (source) => {
      await record.open({ sessionId: sessionIds.at(-1) ?? 'none', source });
    };
    backend.detachClient = async (reason) => {
      const detached = record.detach(reason);
      detachSent.resolve();
      await detached;
    };
    const outcomes: TuiOutcome[] = [];
    const app = renderObservable(
      createElement(App, {
        backend,
        terminal: fakeScreenTerminal({ ...WIDE_TEST_SCREEN }),
        initialMode: undefined,
        now: Date.now,
        timers: systemTiming,
        onExit: (outcome: TuiOutcome) => {
          outcomes.push(outcome);
          closing.abort();
        },
      } as AppProps),
    );
    await untilFrame(app, 'mode: manual');
    await pollUntil(() => scripted.bodies.length === 1, { description: 'the startup attach', ...WAIT });
    await type(app, '/clear', '> /clear');
    app.stdin.write(KEYS.enter);
    app.stdin.write(KEYS.ctrlD);
    await untilFrame(app, 'Press ctrl+d again to exit');
    app.stdin.write(KEYS.ctrlD);
    await detachSent.promise;
    secondOpen.resolve();
    await pollUntil(() => outcomes.length > 0, { description: 'the exit', ...WAIT });
    await pollUntil(() => sessionIds.length === 2, { description: 'the session of /clear', ...WAIT });
    await record.ready();
    expect(scripted.bodies.map((body) => body['source'])).toEqual(['startup']);
    expect(scripted.detaches).toEqual([{ clientId: 'client-1', reason: 'prompt_input_exit' }]);
    expect(outcomes.map((outcome) => outcome.error?.message)).toEqual([undefined]);
  });

  it('a run typed while the clear attach is in flight is sent with the new record id', async () => {
    const scripted = scriptedClient([{ kind: 'attached', clientId: 'client-1', then: 'hold' }, { kind: 'attached', clientId: 'client-2', then: 'hold' }]);
    const closing = new AbortController();
    const record = createClientRecord({ client: scripted.client, kind: 'tui', follows: true, report: () => REPORT, clock: virtualClock(), random: () => 0.5, reconnectBoundMs: 1000, restoreConnection: async () => undefined, signal: closing.signal });
    const backend = fakeBackend({});
    const open = backend.openSession.bind(backend);
    const sessionIds: string[] = [];
    backend.openSession = async (...given: Parameters<TuiBackend['openSession']>) => {
      const session = await open(...given);
      sessionIds.push(session.id);
      return session;
    };
    const clearGate = Promise.withResolvers<void>();
    backend.attachClient = async (source) => {
      const sessionId = sessionIds.at(-1) ?? 'none';
      if (source === 'clear') {
        const opening = record.open({ sessionId, source });
        await clearGate.promise;
        await opening;
        return;
      }
      await record.open({ sessionId, source });
    };
    backend.detachClient = (reason) => record.detach(reason);
    const carried: { sessionId: string | undefined; clientId: string | undefined }[] = [];
    const startRun = backend.startRun.bind(backend);
    let runsAsked = 0;
    backend.startRun = async (...given: Parameters<TuiBackend['startRun']>) => {
      runsAsked += 1;
      carried.push({ sessionId: sessionIds.at(-1), clientId: await record.ready() });
      return startRun(...given);
    };
    const gate = Promise.withResolvers<void>();
    const attachClient = scripted.client.attachClient.bind(scripted.client);
    let attaches = 0;
    scripted.client.attachClient = async function* (body, options) {
      attaches += 1;
      if (attaches === 2) await gate.promise;
      yield* attachClient(body, options);
    };
    const app = renderObservable(
      createElement(App, { backend, terminal: fakeScreenTerminal({ ...WIDE_TEST_SCREEN }), initialMode: undefined, now: Date.now, timers: systemTiming, onExit: () => closing.abort() } as AppProps),
    );
    await untilFrame(app, 'mode: manual');
    await pollUntil(() => scripted.bodies.length === 1, { description: 'the startup attach', ...WAIT });
    await type(app, '/clear', '> /clear');
    app.stdin.write(KEYS.enter);
    await pollUntil(() => sessionIds.length === 2, { description: 'the session of /clear', ...WAIT });
    clearGate.resolve();
    await type(app, 'go', '> go');
    app.stdin.write(KEYS.enter);
    await pollUntil(() => runsAsked === 1, { description: 'the run asking for the record id', ...WAIT });
    gate.resolve();
    await pollUntil(() => carried.length === 1, { description: 'the run', ...WAIT });
    expect(carried).toEqual([{ sessionId: sessionIds[1], clientId: 'client-2' }]);
    app.unmount();
    closing.abort();
  });
});
