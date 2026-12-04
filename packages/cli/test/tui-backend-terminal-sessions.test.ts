import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODEL_ID } from '../../runtime/test/service/helpers.ts';
import { createTuiBackend } from '../src/tui/backend.ts';
import type { TuiBackend } from '../src/tui/backend.ts';
import { startRealRuntime } from './real-runtime.ts';
import type { RealRuntime } from './real-runtime.ts';

const terminalsOf = vi.hoisted(() => ({ live: [] as string[], calls: 0 }));

vi.mock('../src/daemon/ensure-daemon.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/daemon/ensure-daemon.ts')>()),
  ensureSessionDaemon: async () => undefined,
}));

const opened: { runtime: RealRuntime; backend: TuiBackend }[] = [];

afterEach(async () => {
  terminalsOf.live = [];
  terminalsOf.calls = 0;
  await Promise.all(
    opened.splice(0).map(async ({ runtime, backend }) => {
      await backend.close();
      await runtime.client.close();
    }),
  );
});

const terminalPort = {
  find: async () => undefined,
  findAll: async () => [],
  all: async () => {
    terminalsOf.calls += 1;
    return terminalsOf.live.map((sessionId) => ({ sessionId, terminalId: `t-${sessionId}`, socket: '/run/host.sock', version: '1.2.3' }));
  },
  open: async () => {
    throw new Error('this test opens no terminal');
  },
  close: async () => false,
};

const booted = async (): Promise<{ runtime: RealRuntime; backend: TuiBackend }> => {
  const runtime = await startRealRuntime({ terminal: terminalPort });
  const backend = createTuiBackend(runtime.ports, runtime.paths, {}, { load: async () => [], append: async () => undefined }, [], undefined, undefined);
  opened.push({ runtime, backend });
  await backend.boot();
  return { runtime, backend };
};

describe('the TUI backend lists and continues run-less sessions with a live terminal (H3, D19)', () => {
  it('lists a run-less session with a live terminal from one terminals() call per list, and continue chooses it', async () => {
    const { backend } = await booted();
    const withTerminal = await backend.openSession(MODEL_ID, undefined);
    const without = await backend.openSession(MODEL_ID, undefined);
    terminalsOf.live = [withTerminal.id];

    const listed = await backend.sessions();
    expect(listed.map((session) => session.id)).toEqual([withTerminal.id]);
    expect(terminalsOf.calls).toBe(1);
    await backend.sessions();
    expect(terminalsOf.calls).toBe(2);

    expect((await backend.continueSession()).id).toBe(withTerminal.id);
    expect(without.id).not.toBe(withTerminal.id);
  });
});
