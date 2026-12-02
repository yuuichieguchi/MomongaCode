import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { groupAlive, nodeFileSystem, systemTiming } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_STDIO_LAUNCH, createTempDir, testProcessInspector } from '@momonga/testkit';
import { startAgentProgram } from '../../src/acp-agent/process.ts';
import { onCleanup } from '../process/helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const control = vi.hoisted(() => ({ recordedGroups: [] as number[] }));

vi.mock('../../../foundation/src/platform/marker-record.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../foundation/src/platform/marker-record.ts')>();
  return {
    ...original,
    recordMarkerGroup: async (...args: Parameters<typeof original.recordMarkerGroup>) => {
      control.recordedGroups.push(args[1]);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    },
  };
});

describe('an agent program whose group cannot be recorded in its marker', () => {
  it('is stopped, its marker removed, and the start fails with the record error', async () => {
    const root = createTempDir();
    onCleanup(() => fs.rmSync(root, { recursive: true, force: true }));
    const dir = path.join(root, 'agents');
    fs.mkdirSync(dir, { mode: 0o700 });
    const host = { files: nodeFileSystem, launch: TEST_STDIO_LAUNCH, markers: { dir, inspector: testProcessInspector(), onWarning: () => undefined }, env: { PATH: '/usr/bin:/bin' }, timing: systemTiming };
    await expect(startAgentProgram(host, { file: '/bin/sh', args: ['-c', "trap '' TERM; while :; do sleep 1; done"], cwd: root })).rejects.toThrow(/ENOSPC/);
    expect(control.recordedGroups).toHaveLength(1);
    expect(await groupAlive(control.recordedGroups[0] ?? 0)).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
