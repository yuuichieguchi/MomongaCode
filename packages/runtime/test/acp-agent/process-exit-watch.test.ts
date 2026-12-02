import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { groupAlive, nodeFileSystem, systemTiming } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_STDIO_LAUNCH, createTempDir, testProcessInspector } from '@momonga/testkit';
import { startAgentProgram } from '../../src/acp-agent/process.ts';
import { onCleanup, trackGroup } from '../process/helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const WATCH_LOST = 'the exit watch of the group leader was lost';

vi.mock('../../../foundation/src/platform/group-launch.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../foundation/src/platform/group-launch.ts')>();
  return {
    ...original,
    launchGroupLeader: async (...args: Parameters<typeof original.launchGroupLeader>) => {
      const launched = await original.launchGroupLeader(...args);
      if (args[0].marker === undefined) return launched;
      return { ...launched, onExit: (_exited: unknown, failed: (error: Error) => void) => queueMicrotask(() => failed(new Error(WATCH_LOST))) };
    },
  };
});

describe('an agent program whose exit watch fails', () => {
  it('reports the failure once as a marker warning, and stop still ends the group and sweeps the marker', async () => {
    const root = createTempDir();
    onCleanup(() => fs.rmSync(root, { recursive: true, force: true }));
    const dir = path.join(root, 'agents');
    fs.mkdirSync(dir, { mode: 0o700 });
    const warnings: string[] = [];
    const host = { files: nodeFileSystem, launch: TEST_STDIO_LAUNCH, markers: { dir, inspector: testProcessInspector(), onWarning: (message: string) => void warnings.push(message) }, env: { PATH: '/usr/bin:/bin' }, timing: systemTiming };
    const program = await startAgentProgram(host, { file: '/bin/sh', args: ['-c', "trap '' TERM; while :; do sleep 1; done"], cwd: root });
    trackGroup(program.pgid);
    await program.stop();
    expect(warnings.filter((warning) => warning.includes(WATCH_LOST))).toHaveLength(1);
    expect(await groupAlive(program.pgid)).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
