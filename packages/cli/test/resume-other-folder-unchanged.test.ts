import fs from 'node:fs';
import path from 'node:path';
import { EXIT_CONFIG } from '@momonga/foundation';
import { messageOf } from '@momonga/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runHeadless } from '../src/run/headless.ts';
import type { HeadlessOptions } from '../src/run/headless.ts';
import { createTuiBackend } from '../src/tui/backend.ts';
import type { TuiBackend } from '../src/tui/backend.ts';
import { startRealRuntime } from './real-runtime.ts';
import type { RealRuntime } from './real-runtime.ts';

vi.mock('../src/daemon/ensure-daemon.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/daemon/ensure-daemon.ts')>()),
  ensureSessionDaemon: async () => undefined,
}));

const opened: { runtime: RealRuntime; backend: TuiBackend }[] = [];

afterEach(async () => {
  await Promise.all(
    opened.splice(0).map(async ({ runtime, backend }) => {
      await backend.close();
      await runtime.client.close();
    }),
  );
});

const booted = async (): Promise<{ runtime: RealRuntime; backend: TuiBackend }> => {
  const runtime = await startRealRuntime();
  const backend = createTuiBackend(runtime.ports, runtime.paths, {}, { load: async () => [], append: async () => undefined }, [], undefined, undefined);
  opened.push({ runtime, backend });
  await backend.boot();
  return { runtime, backend };
};

describe('resuming a session of this folder is unchanged (11)', () => {
  it('/resume <id> and --resume <id> of a session of this folder open it in this folder', async () => {
    const { runtime, backend } = await booted();
    const here = await runtime.service.createSession({ cwd: runtime.ports.cwd });

    expect(await backend.resumeSession(here.id)).toMatchObject({ id: here.id, cwd: runtime.ports.cwd });
    expect(await backend.resumeSession(here.id.slice(0, 8))).toMatchObject({ id: here.id, cwd: runtime.ports.cwd });
  });
});

describe('a start that fails before a session is opened writes no Resumed in line (11, C4)', () => {
  it('-p --resume <id> of another folder with no model connected gives the no-model text only', async () => {
    const { runtime } = await booted();
    const other = path.join(runtime.service.layout.root, 'other');
    fs.mkdirSync(other);
    const elsewhere = await runtime.service.createSession({ cwd: other });
    const options = { prompt: async () => 'go on', format: 'text', verbose: false, interrupt: new AbortController().signal, reopen: { kind: 'id', id: elsewhere.id }, resumedIn: elsewhere.cwd, capabilitiesOf: async () => { throw new Error('the capabilities of no model are read'); }, modelList: async () => ({ data: [], start: null }) } as unknown as HeadlessOptions;

    expect(await runHeadless(runtime.portsIn(elsewhere.cwd), runtime.paths, options)).toBe(EXIT_CONFIG);

    expect(runtime.stderr.join('')).toContain(messageOf('noModelConnected', 'cli'));
    expect(runtime.stderr.join('')).not.toContain('Resumed in');
  });
});
