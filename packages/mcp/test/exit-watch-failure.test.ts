import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { createTransport, groupExists, makeDir, rawConfig } from './raw-transport.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const WATCH_LOST = 'the exit watch of the group leader was lost';

vi.mock('../../foundation/src/platform/group-launch.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../foundation/src/platform/group-launch.ts')>();
  return {
    ...original,
    launchGroupLeader: async (...args: Parameters<typeof original.launchGroupLeader>) => {
      const launched = await original.launchGroupLeader(...args);
      if (args[0].marker === undefined) return launched;
      return { ...launched, onExit: (_exited: unknown, failed: (error: Error) => void) => queueMicrotask(() => failed(new Error(WATCH_LOST))) };
    },
  };
});

describe('an MCP stdio server whose exit watch fails', () => {
  it('reports the failure once, and close still ends the group and sweeps the marker', async () => {
    const dir = path.join(makeDir(), 'markers');
    fs.mkdirSync(dir, { mode: 0o700 });
    const transport = createTransport({ config: rawConfig(), markers: { dir, onWarning: () => undefined }, closeGraceMs: 200 });
    const errors: string[] = [];
    transport.onerror = (error) => void errors.push(error.message);
    await transport.start();
    const pgid = transport.pgid;
    await transport.close();
    expect(errors.filter((message) => message === WATCH_LOST)).toHaveLength(1);
    expect(await groupExists(pgid ?? 0)).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
