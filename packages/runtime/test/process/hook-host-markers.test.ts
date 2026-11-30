import { spawn } from '@momonga/testkit/child-process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ensureMomongaDirs, groupAlive, momongaPaths, recordMarkerGroup, scopeToGeneration } from '@momonga/foundation';
import type { ProcessInspector } from '@momonga/foundation';
import { HOLD_UNTIL_SIGNALLED, REAL_PROCESS_TEST_TIMEOUT_MS, createTempDir, removeTempDir, testProcessInspector, withTempDir } from '@momonga/testkit';
import { createMarkerOwners } from '@momonga/tools';
import { HOOK_HOST_MARKER_PREFIX, reapHookHostMarkers } from '../../src/process/hook-host-markers.ts';
import { reapToolMarkers } from '../../src/process/tool-markers.ts';
import { hostHarness, newSession, openStoreAt, row } from '../service/hook-host-fixtures.ts';
import { harness } from '../../../store/test/helpers.ts';
import { onCleanup, trackGroup } from './helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const DEAD_GENERATION = 7;

const spawnHolder = async (marker: string): Promise<number> => {
  const fd = fs.openSync(marker, 'w', 0o600);
  let pid: number | undefined;
  try {
    pid = spawn('/bin/sh', ['-c', `exec ${HOLD_UNTIL_SIGNALLED}`], { detached: true, stdio: ['ignore', 'ignore', 'ignore', fd] }).pid;
  } finally {
    fs.closeSync(fd);
  }
  if (pid === undefined) throw new Error('the marker holder did not spawn');
  trackGroup(pid);
  await recordMarkerGroup(marker, pid);
  return pid;
};

describe('reaping the hook host markers of a generation that is gone', () => {
  it('stops the holder of a hook host marker in that generation\'s tool marker folder and leaves the holders of its other tool markers running', async (context) => {
    const home = withTempDir(context);
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const tools = scopeToGeneration(paths, DEAD_GENERATION).markers.tools;
    fs.mkdirSync(tools, { recursive: true, mode: 0o700 });
    const hookHolder = await spawnHolder(path.join(tools, `${HOOK_HOST_MARKER_PREFIX}one`));
    const toolHolder = await spawnHolder(path.join(tools, 'a'.repeat(64)));
    const warnings: string[] = [];

    await reapHookHostMarkers({
      sharedPaths: paths,
      generation: DEAD_GENERATION,
      inspector: testProcessInspector(),
      store: { idempotency: { get: () => undefined }, getRun: () => undefined } as never,
      killGraceMs: 2000,
      onWarning: (message) => void warnings.push(message),
      event: 'startup',
      owners: createMarkerOwners(),
    });

    expect(await groupAlive(hookHolder)).toBe(false);
    expect(await groupAlive(toolHolder)).toBe(true);
    expect(fs.existsSync(path.join(tools, `${HOOK_HOST_MARKER_PREFIX}one`))).toBe(false);
    expect(fs.existsSync(path.join(tools, 'a'.repeat(64)))).toBe(true);
    expect(warnings).toEqual([]);
  });
});

type MarkerAnswer = 'held' | 'free' | 'unknown';

const inspectorAnswering = (answer: { value: MarkerAnswer }): ProcessInspector =>
  ({
    markerState: async () => answer.value,
    holdersOf: async () => ({ kind: 'value', value: [] }),
    startTimeOf: async () => ({ kind: 'gone' }),
    groupsOf: async () => ({ kind: 'value', value: new Map() }),
  }) as unknown as ProcessInspector;

const NO_RUNS = { idempotency: { get: () => undefined, processGroupOf: () => undefined }, getRun: () => undefined } as never;

const markerHome = () => {
  const home = createTempDir();
  onCleanup(() => removeTempDir(home));
  const paths = momongaPaths(home, process.platform, {});
  const tools = scopeToGeneration(paths, DEAD_GENERATION).markers.tools;
  fs.mkdirSync(tools, { recursive: true, mode: 0o700 });
  const marker = path.join(tools, `${HOOK_HOST_MARKER_PREFIX}left`);
  fs.writeFileSync(marker, 'r00000\n');
  return { paths, tools, marker };
};

const unremoved = async () => ({ removed: false });

const reapOnce = (tools: string, inspector: ProcessInspector) =>
  reapToolMarkers({ dir: tools, selects: (name) => name.startsWith(HOOK_HOST_MARKER_PREFIX), store: NO_RUNS, killGraceMs: 100, onWarning: () => undefined, inspector, reap: unremoved as never, event: 'startup', owners: createMarkerOwners(), signal: new AbortController().signal });

const reapHookHost = (paths: ReturnType<typeof momongaPaths>, inspector: ProcessInspector, owners = createMarkerOwners()) =>
  reapHookHostMarkers({ sharedPaths: paths, generation: DEAD_GENERATION, inspector, store: NO_RUNS, killGraceMs: 100, onWarning: () => undefined, reap: unremoved as never, event: 'startup', owners, signal: new AbortController().signal });

const outcomeOf = (promise: Promise<unknown>): Promise<'resolved' | 'rejected'> =>
  promise.then(
    () => 'resolved' as const,
    () => 'rejected' as const,
  );

describe('§5.2 a reap succeeds only when no selected marker is left that is not known to be free', () => {
  it('a held marker whose retry occasion is already spent is not reaped: the second call lists it again', async () => {
    const { tools, marker } = markerHome();
    const inspector = inspectorAnswering({ value: 'held' });
    expect(await reapOnce(tools, inspector)).toEqual([marker]);
    expect(await reapOnce(tools, inspector)).toEqual([marker]);
  });

  it('a marker whose state cannot be determined is not reaped', async () => {
    const { tools, marker } = markerHome();
    expect(await reapOnce(tools, inspectorAnswering({ value: 'unknown' }))).toEqual([marker]);
  });

  it('a free marker is reaped and removed, also after earlier failed attempts', async () => {
    const { tools, marker } = markerHome();
    const answer: { value: MarkerAnswer } = { value: 'held' };
    const inspector = inspectorAnswering(answer);
    await reapOnce(tools, inspector);
    await reapOnce(tools, inspector);
    answer.value = 'free';
    expect(await reapOnce(tools, inspector)).toEqual([]);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('the hook host reap of a gone generation fails on every attempt while its marker is held or unknown, and succeeds once it is free', async () => {
    const { paths } = markerHome();
    const answer: { value: MarkerAnswer } = { value: 'held' };
    const inspector = inspectorAnswering(answer);
    const attempts = [await outcomeOf(reapHookHost(paths, inspector)), await outcomeOf(reapHookHost(paths, inspector))];
    answer.value = 'unknown';
    attempts.push(await outcomeOf(reapHookHost(paths, inspector)));
    answer.value = 'free';
    attempts.push(await outcomeOf(reapHookHost(paths, inspector)));
    expect(attempts).toEqual(['rejected', 'rejected', 'rejected', 'resolved']);
  });

  it('the hook host leaves the rows of a gone generation untouched on every tick while its marker is held, and acts on them once it is free', async () => {
    const { paths } = markerHome();
    const earlier = harness({ generation: DEAD_GENERATION });
    const session = newSession(earlier.store);
    const [event, queue] = earlier.store.hookHost.write(session.id, [row({ kind: 'event', command: 'left-event.sh' }), row({ kind: 'queue', command: 'left-queue.sh' })]).written;
    if (event === undefined || queue === undefined) throw new Error('expected two rows');
    earlier.store.hookHost.start(event.id, DEAD_GENERATION);
    earlier.store.hookHost.start(queue.id, DEAD_GENERATION);
    earlier.store.close();
    const store = openStoreAt(earlier.dbPath, earlier.clock, { generation: DEAD_GENERATION + 1 });
    const answer: { value: MarkerAnswer } = { value: 'held' };
    const inspector = inspectorAnswering(answer);
    const host = hostHarness({ generation: DEAD_GENERATION + 1, store, clock: earlier.clock, notLive: [DEAD_GENERATION], reapGeneration: (generation) => reapHookHost(paths, inspector).then(() => expect(generation).toBe(DEAD_GENERATION)) });
    await host.tick();
    await host.tick();
    await host.tick();
    expect({ statuses: [store.hookHost.get(event.id)?.status, store.hookHost.get(queue.id)?.status], commands: host.runner.commands(), errors: host.errors.length }).toEqual({ statuses: ['running', 'running'], commands: [], errors: 3 });
    answer.value = 'free';
    await host.tick();
    await host.tick();
    expect({ queue: store.hookHost.get(queue.id)?.status, commands: host.runner.commands() }).toEqual({ queue: 'dropped', commands: ['left-event.sh'] });
  });
});
