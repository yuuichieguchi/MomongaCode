import { spawn } from '@momonga/testkit/child-process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ensureMomongaDirs, groupAlive, momongaPaths, recordMarkerGroup, scopeToGeneration } from '@momonga/foundation';
import { HOLD_UNTIL_SIGNALLED, REAL_PROCESS_TEST_TIMEOUT_MS, testProcessInspector, withTempDir } from '@momonga/testkit';
import { createMarkerOwners } from '@momonga/tools';
import { HOOK_HOST_MARKER_PREFIX, reapHookHostMarkers } from '../../src/process/hook-host-markers.ts';
import { trackGroup } from './helpers.ts';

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
