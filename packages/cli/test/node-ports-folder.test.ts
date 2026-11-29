import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nodePorts } from '../src/node-ports.ts';
import { inResumedFolder } from '../src/run/resumed-folder.ts';
import { freshHome } from './fresh-home.ts';
import { startRealRuntime } from './real-runtime.ts';
import type { RealRuntime } from './real-runtime.ts';

const settingsRead = vi.hoisted(() => ({ projectDirs: [] as string[] }));

vi.mock('@momonga/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@momonga/config')>()),
  loadSettings: async (input: { projectDir: string }) => {
    settingsRead.projectDirs.push(input.projectDir);
    throw new Error('settings are only recorded here');
  },
}));

vi.mock('../src/daemon/ensure-daemon.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/daemon/ensure-daemon.ts')>()),
  ensureSessionDaemon: async () => undefined,
}));

const QUIET = { stdout: { write: () => true }, stderr: { write: () => true } } as never;

const opened: RealRuntime[] = [];

afterEach(async () => {
  settingsRead.projectDirs.length = 0;
  await Promise.all(opened.splice(0).map((runtime) => runtime.client.close()));
});

const folderBound = (home: string) => {
  const built = nodePorts('9.9.9', new AbortController().signal, home, QUIET);
  return { probe: built.probe, sandboxCheck: built.sandboxCheck };
};

const sandboxedOnce = async (ports: { probe(env: Readonly<Record<string, string>>): { run(command: string, timeoutMs: number, cwd: string): Promise<unknown> }; cwd: string }): Promise<void> => {
  await ports.probe({}).run('true', 1000, ports.cwd).catch(() => undefined);
};

describe('the folder-bound members of the node ports follow their cwd (11)', () => {
  it('the sandbox check and the probe read the settings of the ports cwd, not of the process folder', async () => {
    const folder = '/work/given-folder';
    const ports = { ...nodePorts('9.9.9', new AbortController().signal, freshHome(), QUIET), cwd: folder };

    await ports.sandboxCheck({ signal: new AbortController().signal }).catch(() => undefined);
    await sandboxedOnce(ports);

    expect(settingsRead.projectDirs).toEqual([folder, folder]);
    expect(settingsRead.projectDirs).not.toContain(process.cwd());
  });

  it('the ports inResumedFolder returns after a move act on the folder of the session', async () => {
    const runtime = await startRealRuntime();
    opened.push(runtime);
    const other = path.join(runtime.service.layout.root, 'other');
    fs.mkdirSync(other);
    const elsewhere = await runtime.service.createSession({ cwd: other });
    const start = { ...runtime.ports, ...folderBound(runtime.ports.home) };

    const moved = await inResumedFolder(start, runtime.paths, { kind: 'id', id: elsewhere.id });
    await moved.ports.sandboxCheck({ signal: new AbortController().signal }).catch(() => undefined);
    await sandboxedOnce(moved.ports);

    expect(moved.ports.cwd).toBe(elsewhere.cwd);
    expect(settingsRead.projectDirs).toEqual([elsewhere.cwd, elsewhere.cwd]);
  });
});
