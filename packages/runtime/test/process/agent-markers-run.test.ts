import { spawn } from '@momonga/testkit/child-process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { EXTERNAL_CLI_PATH_ENV, groupAlive, recordMarkerGroup } from '@momonga/foundation';
import { HOLD_UNTIL_SIGNALLED, REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { trackGroup } from './helpers.ts';
import { launchRuntime, prepareGeneration, prepareStack, scopedPaths, stepsLogged } from './run-helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const spawnHolder = (marker: string): number => {
  const fd = fs.openSync(marker, 'w', 0o600);
  let pid: number | undefined;
  try {
    pid = spawn('/bin/sh', ['-c', `exec ${HOLD_UNTIL_SIGNALLED}`], { detached: true, stdio: ['ignore', 'ignore', 'ignore', fd] }).pid;
  } finally {
    fs.closeSync(fd);
  }
  if (pid === undefined) throw new Error('the marker holder did not spawn');
  trackGroup(pid);
  return pid;
};

describe('markers of kind agents through startRuntimeProcess (real processes, system timers)', () => {
  it('an agents marker left by a killed instance is reaped at start: its group is ended and the marker removed', async () => {
    const stack = await prepareStack();
    await prepareGeneration(stack.temp);
    const marker = path.join(scopedPaths(stack.temp).markers.agents, 'fx-left-behind');
    const pgid = spawnHolder(marker);
    await recordMarkerGroup(marker, pgid);
    expect(await groupAlive(pgid)).toBe(true);
    const launched = await launchRuntime(stack.temp);
    expect(stepsLogged(launched.logger)).toContain('agents-markers');
    expect(await groupAlive(pgid)).toBe(false);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('an agents marker held at stop is swept by the stop: its group is ended and the marker removed', async () => {
    const stack = await prepareStack();
    await prepareGeneration(stack.temp);
    const launched = await launchRuntime(stack.temp);
    const marker = path.join(scopedPaths(stack.temp).markers.agents, 'fx-held-at-stop');
    const pgid = spawnHolder(marker);
    await recordMarkerGroup(marker, pgid);
    await launched.handle.close();
    expect(stepsLogged(launched.logger, 'teardown.step')).toContain('agents-markers');
    expect(await groupAlive(pgid)).toBe(false);
    expect(fs.existsSync(marker)).toBe(false);
  });
});

describe('MOMONGA_EXTERNAL_CLI_PATH is the runtime’s own and never reaches what it starts', () => {
  it('the runtime takes the name out of its environment at start, so no child it starts and no session it opens from that environment carries it', async () => {
    const stack = await prepareStack();
    await prepareGeneration(stack.temp);
    process.env[EXTERNAL_CLI_PATH_ENV] = '/opt/agent-bin:/usr/bin:/bin';
    try {
      await launchRuntime(stack.temp);
      expect(process.env[EXTERNAL_CLI_PATH_ENV]).toBeUndefined();
    } finally {
      delete process.env[EXTERNAL_CLI_PATH_ENV];
    }
  });
});
