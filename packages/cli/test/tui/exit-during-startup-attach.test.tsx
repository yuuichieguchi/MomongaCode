import { createElement } from 'react';
import { systemTiming } from '@momonga/foundation';
import { pollUntil } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import { createClientRecord } from '../../src/client/client-record.ts';
import { App } from '../../src/tui/app.tsx';
import type { AppProps, TuiOutcome } from '../../src/tui/app.tsx';
import { fakeBackend } from '../fake-backend.ts';
import { virtualClock } from '../fake-supervisor.ts';
import { KEYS, renderObservable, untilFrame } from '../ink-helpers.ts';
import { REPORT, errno, scriptedClient } from '../client/client-fixtures.ts';
import type { ScriptedAttach } from '../client/client-fixtures.ts';
import { WIDE_TEST_SCREEN, fakeScreenTerminal } from './screen-fakes.ts';

const WAIT = { boundMs: 3000 };

const exitWhileAttaching = async (answer: ScriptedAttach) => {
  const scripted = scriptedClient([answer]);
  const gate = Promise.withResolvers<void>();
  const attachClient = scripted.client.attachClient.bind(scripted.client);
  scripted.client.attachClient = async function* (body, options) {
    await gate.promise;
    yield* attachClient(body, options);
  };
  const closing = new AbortController();
  const record = createClientRecord({ client: scripted.client, kind: 'tui', follows: true, report: () => REPORT, clock: virtualClock(), random: () => 0.5, reconnectBoundMs: 1000, restoreConnection: async () => undefined, signal: closing.signal });
  const backend = fakeBackend({});
  backend.attachClient = async (source) => {
    await record.open({ sessionId: 'session-1', source });
  };
  const detachAsked = Promise.withResolvers<void>();
  backend.detachClient = (reason) => {
    const detached = record.detach(reason);
    detachAsked.resolve();
    return detached;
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
  app.stdin.write(KEYS.ctrlD);
  await untilFrame(app, 'Press ctrl+d again to exit');
  app.stdin.write(KEYS.ctrlD);
  await detachAsked.promise;
  const beforeAttachEnded = outcomes.length;
  gate.resolve();
  await pollUntil(() => outcomes.length > 0, { description: 'the exit', ...WAIT });
  await record.ready();
  return { beforeAttachEnded, outcomes, detaches: scripted.detaches };
};

describe('ctrl+d twice while the startup attach is still in flight (D-a, D-c)', () => {
  it('waits for the attach, detaches it with prompt_input_exit, and exits once without an error', async () => {
    const { beforeAttachEnded, outcomes, detaches } = await exitWhileAttaching({ kind: 'attached', clientId: 'client-1', then: 'hold' });
    expect(beforeAttachEnded).toBe(0);
    expect(detaches).toEqual([{ clientId: 'client-1', reason: 'prompt_input_exit' }]);
    expect(outcomes.map((outcome) => outcome.error?.message)).toEqual([undefined]);
  });

  it('exits once without an error and detaches nothing when the attach in flight fails', async () => {
    const { outcomes, detaches } = await exitWhileAttaching({ kind: 'thrown', error: errno('ECONNREFUSED') });
    expect(detaches).toEqual([]);
    expect(outcomes.map((outcome) => outcome.error?.message)).toEqual([undefined]);
  });
});
