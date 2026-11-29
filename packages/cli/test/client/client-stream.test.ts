import { afterMicrotasks, pollUntil } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import { DaemonMoved } from '../../src/client/runtime-client.ts';
import { createClientRecord } from '../../src/client/client-record.ts';
import type { CliClock } from '../../src/ports.ts';
import { virtualClock } from '../fake-supervisor.ts';
import { ADOPTING_PID, ADOPTING_STARTED_AT, REPORT, errno, refusal, scriptedClient } from './client-fixtures.ts';
import type { ScriptedAttach, ScriptedClient } from './client-fixtures.ts';

const BOUND_MS = 1000;
const WAIT = { boundMs: 3000 };

const recordOf = (scripted: ScriptedClient, extra: { kind?: 'tui' | 'print' | 'acp' | 'command'; follows?: boolean; report?: () => typeof REPORT | { values: Record<string, string>; pid: number; startedAt: string } } = {}) => {
  const base = virtualClock();
  const sleeps: number[] = [];
  const clock: CliClock = { ...base, sleep: async (ms, signal) => { sleeps.push(ms); await base.sleep(ms, signal); } };
  let restores = 0;
  const controller = new AbortController();
  const record = createClientRecord({
    client: scripted.client,
    kind: extra.kind ?? 'tui',
    follows: extra.follows ?? true,
    report: extra.report ?? (() => REPORT),
    clock,
    random: () => 0.5,
    reconnectBoundMs: BOUND_MS,
    restoreConnection: async () => {
      restores += 1;
    },
    signal: controller.signal,
  });
  return { record, sleeps, restores: () => restores, stop: () => controller.abort() };
};

const held = (clientId: string): ScriptedAttach => ({ kind: 'attached', clientId, then: 'hold' });
const dropped = (clientId: string, error: Error = errno('ECONNRESET')): ScriptedAttach => ({ kind: 'attached', clientId, then: error });
const refused = (status: number, code: string): ScriptedAttach => ({ kind: 'thrown', error: refusal(status, code) });

const reconnectOf = (clientId: string, report: { values: Record<string, string>; pid: number; startedAt: string } = REPORT) => ({ sessionId: 'session-1', kind: 'tui', source: 'reconnect', follows: true, ...report, clientId });

describe('a client follows its stream with main\'s follow loop, with reconnect as the request that reopens it (design §3.3 Losing the stream, C2 row j)', () => {
  it('reconnects with its clientId after one back-off of main\'s loop and one restore of the daemon', async () => {
    const scripted = scriptedClient([dropped('client-1'), held('client-1')]);
    const { record, sleeps, restores, stop } = recordOf(scripted);
    expect(await record.open({ sessionId: 'session-1', source: 'startup' })).toBe('client-1');
    await pollUntil(() => scripted.holding() === 1 && scripted.bodies.length === 2, { description: 'the reconnected stream', ...WAIT });
    expect(scripted.bodies[1]).toEqual(reconnectOf('client-1'));
    expect(sleeps).toEqual([100]);
    expect(restores()).toBe(1);
    expect(record.clientId).toBe('client-1');
    stop();
  });

  it('reconnects when its stream ends without an error, as main\'s loop reopens an ended stream', async () => {
    const scripted = scriptedClient([{ kind: 'attached', clientId: 'client-1', then: 'end' }, held('client-1')]);
    const { record, stop } = recordOf(scripted);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await pollUntil(() => scripted.holding() === 1, { description: 'the reconnected stream', ...WAIT });
    expect(scripted.bodies.map((body) => body['source'])).toEqual(['startup', 'reconnect']);
    stop();
  });

  it('reports its current values, pid and startedAt with the reconnect', async () => {
    const scripted = scriptedClient([dropped('client-1'), held('client-1')]);
    const reports = [REPORT, { values: { HOST_SURFACE_ID: 'surface-2' }, pid: ADOPTING_PID, startedAt: ADOPTING_STARTED_AT }];
    let asked = 0;
    const { record, stop } = recordOf(scripted, { report: () => reports[Math.min(asked++, 1)] ?? REPORT });
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await pollUntil(() => scripted.bodies.length === 2, { description: 'the reconnect', ...WAIT });
    expect(scripted.bodies[1]).toEqual(reconnectOf('client-1', { values: { HOST_SURFACE_ID: 'surface-2' }, pid: ADOPTING_PID, startedAt: ADOPTING_STARTED_AT }));
    stop();
  });

  it('follows a planned move to the serving generation with a restore and no back-off', async () => {
    const scripted = scriptedClient([dropped('client-1', new DaemonMoved(2, '1.2.4')), held('client-1')]);
    const { record, sleeps, restores, stop } = recordOf(scripted);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await pollUntil(() => scripted.holding() === 1 && scripted.bodies.length === 2, { description: 'the stream on the serving generation', ...WAIT });
    expect(scripted.bodies[1]).toEqual(reconnectOf('client-1'));
    expect(sleeps).toEqual([]);
    expect(restores()).toBe(1);
    stop();
  });
});

describe('when the bound passes the client holds no stream and shows nothing (design §3.3, C2 row k)', () => {
  it('backs off as main\'s loop does until the ready-wait bound and then stops reconnecting, rejecting nothing', async () => {
    const scripted = scriptedClient([dropped('client-1')]);
    const { record, sleeps, restores, stop } = recordOf(scripted);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await pollUntil(() => sleeps.length === 4 && scripted.bodies.length === 5, { description: 'the reconnects up to the bound', ...WAIT });
    await afterMicrotasks();
    expect(sleeps).toEqual([100, 200, 400, 800]);
    expect(restores()).toBe(4);
    expect(scripted.bodies.slice(1)).toEqual([reconnectOf('client-1'), reconnectOf('client-1'), reconnectOf('client-1'), reconnectOf('client-1')]);
    expect(scripted.holding()).toBe(0);
    stop();
  });

  it('opens the stream again with reconnect before its next request, and takes a new record with resume on client_closed', async () => {
    const script: ScriptedAttach[] = [dropped('client-1')];
    const scripted = scriptedClient(script);
    const { record, sleeps, stop } = recordOf(scripted);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await pollUntil(() => sleeps.length === 4 && scripted.bodies.length === 5, { description: 'the bound passed', ...WAIT });
    await afterMicrotasks();
    script.push(refused(409, 'client_closed'), held('client-2'));
    expect(await record.ready()).toBe('client-2');
    expect(scripted.bodies.slice(5)).toEqual([reconnectOf('client-1'), { sessionId: 'session-1', kind: 'tui', source: 'resume', follows: true, ...REPORT }]);
    expect(record.clientId).toBe('client-2');
    expect(scripted.detaches).toEqual([]);
    stop();
  });
});

describe('a refused reconnect (design §3.3 What a client does with a refused reconnect, C2 rows a and l)', () => {
  it.each([
    [409, 'client_closed'],
    [404, 'client_unknown'],
  ])('attaches again with resume and its current report on %i %s, and goes on with the new clientId', async (status, code) => {
    const scripted = scriptedClient([dropped('client-1'), refused(status, code), held('client-2')]);
    const { record, stop } = recordOf(scripted);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await pollUntil(() => record.clientId === 'client-2' && scripted.holding() === 1, { description: 'the new record', ...WAIT });
    expect(scripted.bodies.slice(1)).toEqual([reconnectOf('client-1'), { sessionId: 'session-1', kind: 'tui', source: 'resume', follows: true, ...REPORT }]);
    stop();
  });

  it('repeats the reconnect on client_attached and keeps its clientId once it is answered', async () => {
    const scripted = scriptedClient([dropped('client-1'), refused(409, 'client_attached'), refused(409, 'client_attached'), held('client-1')]);
    const { record, sleeps, stop } = recordOf(scripted);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await pollUntil(() => scripted.holding() === 1 && scripted.bodies.length === 4, { description: 'the answered reconnect', ...WAIT });
    expect(scripted.bodies.slice(1)).toEqual([reconnectOf('client-1'), reconnectOf('client-1'), reconnectOf('client-1')]);
    expect(sleeps).toEqual([100, 200, 400]);
    expect(record.clientId).toBe('client-1');
    stop();
  });

  it('gives the outcome of a lost stream when client_attached lasts past the bound, repeating with main\'s back-off', async () => {
    const script: ScriptedAttach[] = [dropped('client-1'), ...Array.from({ length: 40 }, () => refused(409, 'client_attached'))];
    const scripted = scriptedClient(script);
    const { record, sleeps, stop } = recordOf(scripted);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await pollUntil(() => sleeps.length === 4 && scripted.bodies.length === 5, { description: 'the repeats up to the bound', ...WAIT });
    for (let round = 0; round < 50; round += 1) await afterMicrotasks();
    expect(sleeps).toEqual([100, 200, 400, 800]);
    expect(scripted.bodies.slice(1)).toEqual([reconnectOf('client-1'), reconnectOf('client-1'), reconnectOf('client-1'), reconnectOf('client-1')]);
    expect(scripted.holding()).toBe(0);
    stop();
  });
});

describe('opening, replacing, detaching and moving a record (design §3.3, C2 row i)', () => {
  it('opens with startup and reports kind, follows, values, pid and startedAt', async () => {
    const scripted = scriptedClient([held('client-1')]);
    const { record, stop } = recordOf(scripted);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    expect(scripted.bodies).toEqual([{ sessionId: 'session-1', kind: 'tui', source: 'startup', follows: true, ...REPORT }]);
    stop();
  });

  it.each(['clear', 'resume'] as const)('names the record it leaves in replaces with %s and sends no separate detach', async (source) => {
    const scripted = scriptedClient([held('client-1'), held('client-2')]);
    const { record, stop } = recordOf(scripted);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    expect(await record.open({ sessionId: 'session-2', source })).toBe('client-2');
    expect(scripted.bodies[1]).toEqual({ sessionId: 'session-2', kind: 'tui', source, follows: true, ...REPORT, replaces: 'client-1' });
    expect(scripted.detaches).toEqual([]);
    await pollUntil(() => scripted.holding() === 1, { description: 'the old stream released', ...WAIT });
    expect(record.clientId).toBe('client-2');
    stop();
  });

  it('detaches with its reason and releases its stream', async () => {
    const scripted = scriptedClient([held('client-1')]);
    const { record, stop } = recordOf(scripted);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await record.detach('prompt_input_exit');
    expect(scripted.detaches).toEqual([{ clientId: 'client-1', reason: 'prompt_input_exit' }]);
    await pollUntil(() => scripted.holding() === 0, { description: 'the stream released', ...WAIT });
    expect(scripted.bodies).toHaveLength(1);
    stop();
  });

  it('announces a move with its clientId', async () => {
    const scripted = scriptedClient([held('client-1')]);
    const { record, stop } = recordOf(scripted);
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await record.announceMove();
    expect(scripted.moves).toEqual(['client-1']);
    stop();
  });

  it('a print client reports follows false and detaches with other', async () => {
    const scripted = scriptedClient([held('client-1')]);
    const { record, stop } = recordOf(scripted, { kind: 'print', follows: false });
    await record.open({ sessionId: 'session-1', source: 'startup' });
    await record.detach('other');
    expect(scripted.bodies).toEqual([{ sessionId: 'session-1', kind: 'print', source: 'startup', follows: false, ...REPORT }]);
    expect(scripted.detaches).toEqual([{ clientId: 'client-1', reason: 'other' }]);
    stop();
  });

  it('a folder command opens a record with command and no session', async () => {
    const scripted = scriptedClient([held('client-1')]);
    const { record, stop } = recordOf(scripted, { kind: 'command', follows: false });
    await record.open({ source: 'command' });
    expect(scripted.bodies).toEqual([{ kind: 'command', source: 'command', follows: false, ...REPORT }]);
    stop();
  });

  it('an adopting process reconnects with the handed-over clientId and its own pid and startedAt, opening no new record', async () => {
    const scripted = scriptedClient([held('client-9')]);
    const adopting = { values: REPORT.values, pid: ADOPTING_PID, startedAt: ADOPTING_STARTED_AT };
    const { record, stop } = recordOf(scripted, { report: () => adopting });
    await record.adopt({ sessionId: 'session-1', clientId: 'client-9' });
    expect(scripted.bodies).toEqual([reconnectOf('client-9', adopting)]);
    expect(record.clientId).toBe('client-9');
    stop();
  });
});
