import fs from 'node:fs';
import path from 'node:path';
import { EXIT_FAILURE } from '@momonga/foundation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODEL_ID } from '../../runtime/test/service/helpers.ts';
import { exitOfFailure } from '../src/program.ts';
import { SessionRefused, resolveSession } from '../src/run/resolve-session.ts';
import { inResumedFolder } from '../src/run/resumed-folder.ts';
import { createTuiBackend } from '../src/tui/backend.ts';
import type { TuiBackend } from '../src/tui/backend.ts';
import { startRealRuntime } from './real-runtime.ts';
import type { RealRuntime } from './real-runtime.ts';

const ensured = vi.hoisted(() => [] as { onNewer?: (version: string, own: string) => Promise<unknown> }[]);

vi.mock('../src/daemon/ensure-daemon.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/daemon/ensure-daemon.ts')>()),
  ensureSessionDaemon: async (_ports: unknown, _paths: unknown, options: { onNewer?: (version: string, own: string) => Promise<unknown> } = {}) => void ensured.push(options),
}));

const opened: RealRuntime[] = [];
const backends: TuiBackend[] = [];

afterEach(async () => {
  ensured.length = 0;
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
  await Promise.all(opened.splice(0).map((runtime) => runtime.client.close()));
});

const started = async (): Promise<RealRuntime> => {
  const runtime = await startRealRuntime();
  opened.push(runtime);
  return runtime;
};

const folderIn = (runtime: RealRuntime, name: string): string => {
  const folder = path.join(runtime.service.layout.root, name);
  fs.mkdirSync(folder);
  return folder;
};

const backendOf = (ports: RealRuntime['ports'], runtime: RealRuntime): TuiBackend => {
  const backend = createTuiBackend(ports, runtime.paths, {}, { load: async () => [], append: async () => undefined }, [], undefined, undefined);
  backends.push(backend);
  return backend;
};

describe('--resume <id> of a session of another folder at start (11)', () => {
  it('takes the folder of that session as the folder of the process and names it for the notice, before any model is asked for', async () => {
    const runtime = await started();
    const other = folderIn(runtime, 'other');
    const elsewhere = await runtime.service.createSession({ cwd: other });

    const moved = await inResumedFolder(runtime.ports, runtime.paths, { kind: 'id', id: elsewhere.id });

    expect(moved.ports.cwd).toBe(elsewhere.cwd);
    expect(moved.resumedIn).toBe(elsewhere.cwd);
    expect(runtime.stderr.join('')).toBe('');
    expect(runtime.stdout.join('')).toBe('');
  });

  it('takes the folder of that session for a unique prefix of 8 characters', async () => {
    const runtime = await started();
    const other = folderIn(runtime, 'other');
    const elsewhere = await runtime.service.createSession({ cwd: other });

    const moved = await inResumedFolder(runtime.ports, runtime.paths, { kind: 'id', id: elsewhere.id.slice(0, 8) });

    expect(moved.ports.cwd).toBe(elsewhere.cwd);
    expect(moved.resumedIn).toBe(elsewhere.cwd);
  });

  it('keeps the folder and names no notice for a session of this folder', async () => {
    const runtime = await started();
    const here = await runtime.service.createSession({ cwd: runtime.ports.cwd });

    const moved = await inResumedFolder(runtime.ports, runtime.paths, { kind: 'id', id: here.id });

    expect(moved.ports.cwd).toBe(runtime.ports.cwd);
    expect(moved.resumedIn).toBeUndefined();
    expect(runtime.stderr.join('')).toBe('');
  });

  it('keeps the folder and names no notice when no id is given', async () => {
    const runtime = await started();

    expect(await inResumedFolder(runtime.ports, runtime.paths, { kind: 'pick' })).toEqual({ ports: runtime.ports, resumedIn: undefined });
    expect(await inResumedFolder(runtime.ports, runtime.paths, { kind: 'newest' })).toEqual({ ports: runtime.ports, resumedIn: undefined });
    expect(await inResumedFolder(runtime.ports, runtime.paths, undefined)).toEqual({ ports: runtime.ports, resumedIn: undefined });
    expect(runtime.stderr.join('')).toBe('');
  });

  it('asks the trust of the folder of that session as at any start in it', async () => {
    const runtime = await started();
    const other = folderIn(runtime, 'other');
    const elsewhere = await runtime.service.createSession({ cwd: other });

    const moved = await inResumedFolder(runtime.ports, runtime.paths, { kind: 'id', id: elsewhere.id });
    const trust = await backendOf(moved.ports, runtime).boot();

    expect(trust).toMatchObject({ path: elsewhere.cwd, decision: null });
  });

  it('changes nothing when the folder of that session no longer exists, and the resolution then refuses it as a failed --resume', async () => {
    const runtime = await started();
    const gone = folderIn(runtime, 'gone');
    const elsewhere = await runtime.service.createSession({ cwd: gone });
    fs.rmdirSync(gone);

    expect(await inResumedFolder(runtime.ports, runtime.paths, { kind: 'id', id: elsewhere.id })).toEqual({ ports: runtime.ports, resumedIn: undefined });

    const failure = await resolveSession(runtime.client, runtime.ports.cwd, elsewhere.id, process.platform, async (folder) => fs.existsSync(folder)).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SessionRefused);
    expect((failure as Error).message).toBe(`The folder ${elsewhere.cwd} of that session no longer exists.`);
    expect(runtime.stderr.join('')).toBe('');
    const printed: string[] = [];
    expect(exitOfFailure(failure, { write: (text: string) => printed.push(text) })).toBe(EXIT_FAILURE);
    expect(printed.join('')).toBe(`momonga: The folder ${elsewhere.cwd} of that session no longer exists.\n`);
  });

  it('changes no folder and refuses nothing for an id no session has', async () => {
    const runtime = await started();

    expect(await inResumedFolder(runtime.ports, runtime.paths, { kind: 'id', id: 'ffffffff' })).toEqual({ ports: runtime.ports, resumedIn: undefined });
    expect(await inResumedFolder(runtime.ports, runtime.paths, { kind: 'id', id: 'fffffff' })).toEqual({ ports: runtime.ports, resumedIn: undefined });
    expect(runtime.stderr.join('')).toBe('');
  });
});

describe('/resume <id> of a session of another folder in the real TUI backend (11)', () => {
  it('looks a session of another folder up as one of another folder, and takes nothing over nor applies anything to it', async () => {
    const runtime = await started();
    const other = folderIn(runtime, 'other');
    const elsewhere = await runtime.service.createSession({ cwd: other });
    const before = await runtime.client.getSession(elsewhere.id);
    const backend = backendOf(runtime.ports, runtime);
    await backend.boot();

    const located = await backend.locateSession(elsewhere.id);

    expect(located.folder).toBe('other');
    expect(located.session).toMatchObject({ id: elsewhere.id, cwd: elsewhere.cwd });
    expect(await runtime.client.getSession(elsewhere.id)).toEqual(before);
  });

  it('looks a session of this folder up as one of this folder when the folder of the process is named by another path to it', async () => {
    const runtime = await started();
    const here = await runtime.service.createSession({ cwd: runtime.ports.cwd });
    const linked = path.join(runtime.service.layout.root, 'linked');
    fs.symlinkSync(runtime.ports.cwd, linked);
    const backend = backendOf(runtime.portsIn(linked), runtime);
    await backend.boot();

    const located = await backend.locateSession(here.id);

    expect(located.folder).toBe('this');
    expect(located.session.id).toBe(here.id);
  });

  it('refuses it when its folder no longer exists', async () => {
    const runtime = await started();
    const gone = folderIn(runtime, 'gone');
    const elsewhere = await runtime.service.createSession({ cwd: gone, model: MODEL_ID });
    fs.rmdirSync(gone);
    const backend = backendOf(runtime.ports, runtime);
    await backend.boot();

    await expect(backend.resumeSession(elsewhere.id)).rejects.toThrow(new SessionRefused(`The folder ${elsewhere.cwd} of that session no longer exists.`));
  });

});

describe('the id lookup at start connects as the mode start does (11)', () => {
  it('ensures the daemon with the newer-daemon handling of the mode start', async () => {
    const runtime = await started();
    const elsewhere = await runtime.service.createSession({ cwd: folderIn(runtime, 'other') });
    const learned: string[] = [];
    const mover = { learned: async (version: string, own: string) => void learned.push(`${version}/${own}`), standing: async (version: string) => `standing ${version}` };
    const ports = { ...runtime.ports, handover: { ...runtime.ports.handover, mover } } as unknown as RealRuntime['ports'];

    await inResumedFolder(ports, runtime.paths, { kind: 'id', id: elsewhere.id });

    expect(ensured).toHaveLength(1);
    const onNewer = ensured[0]?.onNewer;
    expect(onNewer).toBeTypeOf('function');
    expect(await onNewer?.('10.0.0', '9.9.9')).toBe('standing 10.0.0');
    expect(learned).toEqual(['10.0.0/9.9.9']);
  });
});
