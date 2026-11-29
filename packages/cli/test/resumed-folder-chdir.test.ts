import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inResumedFolder } from '../src/run/resumed-folder.ts';
import { startRealRuntime } from './real-runtime.ts';
import type { RealRuntime } from './real-runtime.ts';

vi.mock('../src/daemon/ensure-daemon.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/daemon/ensure-daemon.ts')>()),
  ensureSessionDaemon: async () => undefined,
}));

const opened: RealRuntime[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((runtime) => runtime.client.close()));
});

describe('--resume <id> of a session of another folder changes the folder through the process port', () => {
  it('leaves the working directory of the test process alone and records the folder on the fake', async () => {
    const runtime = await startRealRuntime();
    opened.push(runtime);
    const other = path.join(runtime.service.layout.root, 'other');
    fs.mkdirSync(other);
    const elsewhere = await runtime.service.createSession({ cwd: other });
    const before = process.cwd();
    const moved = await inResumedFolder(runtime.ports, runtime.paths, { kind: 'id', id: elsewhere.id });
    const after = process.cwd();
    process.chdir(before);
    expect(after).toBe(before);
    expect(moved.resumedIn).toBe(elsewhere.cwd);
    expect(runtime.changedFolders).toEqual([elsewhere.cwd]);
  });
});
