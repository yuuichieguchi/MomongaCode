import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { UUIDV7, timeOf } from '../../../store/test/client-fixtures.ts';
import { LEASE_MS, makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';
import { attachClient, captureStdin, drive, group, hooksOf, hostRowsOf, startRun, stdinsOf, touch, workerWithProcesses } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const EVENTS = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop'] as const;

const firingOf = (env: Env, event: string) => [group([{ command: captureStdin(env, event) }, { command: captureStdin(env, `${event}-two`) }, { command: touch(env, `${event}-async`), async: true }])];

const scriptEchoAndUnknown = (env: Env): void => {
  env.gateway.script.push(
    callsStep([{ callId: 'call_e_1', name: 'Echo', args: { value: 'v' } }]),
    callsStep([{ callId: 'call_x_1', name: 'NoSuchTool', args: {} }]),
    textStep('done'),
  );
};

const idsOf = (env: Env, event: string): unknown[] => stdinsOf(env, event).map((stdin) => stdin['event_id']);

const oneIdOf = (env: Env, event: string): string => {
  const ids = [...idsOf(env, event), ...idsOf(env, `${event}-two`)];
  expect(ids).toHaveLength(2);
  const [id, other] = ids;
  expect(id).toMatch(UUIDV7);
  expect(other).toBe(id);
  return String(id);
};

describe('§6.5 one event id per firing of an event inside a claim', () => {
  it.each(EVENTS)('%s gives its awaited commands and the row of its async item one id', async (event) => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.hooksValue = hooksOf({ [event]: firingOf(env, event) });
    scriptEchoAndUnknown(env);
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    const id = oneIdOf(env, event);
    expect(hostRowsOf(env, env.session.id, event).map((row) => row.eventId)).toEqual([id]);
  });

  it('gives each firing of a run its own id, later firings greater', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.hooksValue = hooksOf(Object.fromEntries(EVENTS.map((event) => [event, [group([{ command: captureStdin(env, event) }])]])));
    scriptEchoAndUnknown(env);
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    const ids = EVENTS.map((event) => {
      const [id] = idsOf(env, event);
      expect(id).toMatch(UUIDV7);
      return String(id);
    });
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(EVENTS.length);
  });

  it('gives two firings of the same event two ids, the later one greater', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.hooksValue = hooksOf({ PreToolUse: [group([{ command: captureStdin(env, 'PreToolUse') }])] });
    env.gateway.script.push(callsStep([{ callId: 'call_e_1', name: 'Echo', args: { value: 'a' } }]), callsStep([{ callId: 'call_e_2', name: 'Echo', args: { value: 'b' } }]), textStep('done'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    const [first, second] = idsOf(env, 'PreToolUse');
    expect(first).toMatch(UUIDV7);
    expect(second).toMatch(UUIDV7);
    expect(String(second) > String(first)).toBe(true);
  });

  it('issues nothing for a firing that selects no command', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.hooksValue = hooksOf({
      UserPromptSubmit: [group([{ command: captureStdin(env, 'UserPromptSubmit') }])],
      PreToolUse: [group([{ command: captureStdin(env, 'PreToolUse') }], 'NoSuchMatcher')],
      Stop: [group([{ command: captureStdin(env, 'Stop') }])],
    });
    env.gateway.script.push(callsStep([{ callId: 'call_e_1', name: 'Echo', args: { value: 'v' } }]), textStep('done'));
    const startedAt = env.clock.now();
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.clock.now()).toBe(startedAt);
    expect(stdinsOf(env, 'PreToolUse')).toEqual([]);
    const [prompt] = idsOf(env, 'UserPromptSubmit');
    const [stop] = idsOf(env, 'Stop');
    expect(prompt).toMatch(UUIDV7);
    expect(stop).toMatch(UUIDV7);
    expect(timeOf(String(stop))).toBe(timeOf(String(prompt)) + 1);
  });

  it('gives the queue row and the wake row of a Stop firing for a following client the id its awaited command received', async () => {
    const env = await makeEnv();
    const { record } = attachClient(env, env.session.id, { follows: true });
    env.settings.hooksValue = hooksOf({ Stop: [group([{ command: captureStdin(env, 'Stop') }, { command: touch(env, 'Stop-async'), async: true }, { command: touch(env, 'Stop-wake'), asyncRewake: true }])] });
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello', { clientId: record.clientId });
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    const ids = idsOf(env, 'Stop');
    expect(ids).toHaveLength(1);
    const [id] = ids;
    expect(id).toMatch(UUIDV7);
    const rows = hostRowsOf(env, env.session.id, 'Stop');
    expect(rows.map((row) => row.kind).sort()).toEqual(['queue', 'wake']);
    expect(rows.map((row) => row.eventId)).toEqual([id, id]);
  });

  it('gives the fallback SessionStart one id for its awaited commands and its async row', async () => {
    const env = await makeEnv();
    env.settings.hooksValue = hooksOf({ SessionStart: firingOf(env, 'SessionStart') });
    env.gateway.script.push(textStep('Hi.'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    const id = oneIdOf(env, 'SessionStart');
    expect(hostRowsOf(env, env.session.id, 'SessionStart').map((row) => row.eventId)).toEqual([id]);
  });
});

describe('§6.5 an event fired again by a later claim of the same run', () => {
  it('has a new, greater id while the rows of the first firing keep theirs', async () => {
    const env = await makeEnv();
    const real = env.store.hookHost.write.bind(env.store.hookHost);
    let lost = false;
    vi.spyOn(env.store.hookHost, 'write').mockImplementation((sessionId, rows, options) => {
      const result = real(sessionId, rows, options);
      if (!lost && rows.some((row) => row.event === 'SessionStart')) {
        lost = true;
        env.clock.advance(LEASE_MS + 1);
        if (env.store.claim('another-worker') === null) throw new Error('another worker could not take the expired claim');
        env.clock.advance(LEASE_MS + 1);
      }
      return result;
    });
    env.settings.hooksValue = hooksOf({ SessionStart: [group([{ command: captureStdin(env, 'awaited') }, { command: touch(env, 'start-async'), async: true }])] });
    env.gateway.script.push(textStep('Hi.'));
    const run = await startRun(env, 'hello');
    await env.runOnce(workerWithProcesses(env));
    const [firstRow] = hostRowsOf(env, env.session.id, 'SessionStart');
    if (firstRow === undefined) throw new Error('expected the async row of the first firing');
    const firstId = firstRow.eventId;
    expect(firstId).toMatch(UUIDV7);
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    const awaited = idsOf(env, 'awaited');
    const last = awaited.at(-1);
    expect(last).toMatch(UUIDV7);
    if (firstId === null) throw new Error('no event id');
    expect(String(last) > firstId).toBe(true);
    expect(hostRowsOf(env, env.session.id, 'SessionStart').map((row) => row.eventId)).toEqual([firstId]);
  });
});
