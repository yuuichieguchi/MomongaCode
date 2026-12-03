import { FILE_WARNING_CODE } from '@momonga/protocol';
import type { MomongaModelList } from '@momonga/protocol';
import type { RuntimeStore } from '@momonga/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODEL_ID } from '../../runtime/test/service/helpers.ts';
import { openSession } from '../src/run/open-session.ts';
import { createTuiBackend } from '../src/tui/backend.ts';
import type { TuiBackend } from '../src/tui/backend.ts';
import { startRealRuntime } from './real-runtime.ts';
import type { RealRuntime } from './real-runtime.ts';

vi.mock('../src/daemon/ensure-daemon.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/daemon/ensure-daemon.ts')>()),
  ensureSessionDaemon: async () => undefined,
}));

const SETTINGS_FACT = '/work/p/.momonga/settings.json: unknown setting "x" ignored';
const SKILL_FACT = '/work/p/.momonga/skills/bad/SKILL.md was skipped: the frontmatter is not valid YAML';
const FILE_FACTS = [
  { message: SETTINGS_FACT, asked: false },
  { message: SKILL_FACT, asked: false },
];

const CONNECTED: Pick<MomongaModelList, 'data' | 'start'> = { data: [{ id: MODEL_ID }] as unknown as MomongaModelList['data'], start: MODEL_ID };

const NO_TERMINALS = {
  find: async () => undefined,
  findAll: async () => [],
  all: async () => [],
  open: async () => {
    throw new Error('this test opens no terminal');
  },
  close: async () => false,
};

const runtimes: RealRuntime[] = [];
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.client.close()));
});

const started = async (): Promise<RealRuntime> => {
  const runtime = await startRealRuntime({ fileFacts: async () => FILE_FACTS, terminal: NO_TERMINALS });
  runtimes.push(runtime);
  return runtime;
};

const bootedBackend = async (runtime: RealRuntime): Promise<TuiBackend> => {
  const backend = createTuiBackend(runtime.ports, runtime.paths, {}, { load: async () => [], append: async () => undefined }, [], undefined, undefined);
  closers.push(() => backend.close());
  await backend.boot();
  return backend;
};

const storeOf = (runtime: RealRuntime): RuntimeStore => runtime.service.store;

const seedState = (runtime: RealRuntime, sessionId: string, messages: readonly string[]): void => {
  storeOf(runtime).warnings.show({ stateSession: sessionId, target: { kind: 'session', sessionId }, code: FILE_WARNING_CODE, candidates: messages });
};

const runShowing = async (runtime: RealRuntime, sessionId: string, message: string): Promise<void> => {
  const run = await runtime.service.createRun(sessionId);
  const claim = runtime.service.claimRun(run.id);
  runtime.service.append(claim, [{ type: 'notice', level: 'warning', code: FILE_WARNING_CODE, message }]);
};

const startWarnings = async (runtime: RealRuntime, sessionId: string): Promise<unknown> => {
  const response = await runtime.service.http('POST', `/v1/sessions/${sessionId}/warnings/start`);
  expect(response.status).toBe(200);
  return response.json;
};

const headlessReopen = async (runtime: RealRuntime, id: string): Promise<string> => {
  const session = await openSession(runtime.ports, runtime.paths, { signal: new AbortController().signal, reopen: { kind: 'id', id }, modelList: async () => CONNECTED });
  closers.push(() => session.close());
  return session.created.session.id;
};

describe('the screen boundary of the terminal UI backend, against the real runtime (warnings once, design 3.5)', () => {
  it('opens the first session of a screen with an empty state, and /clear opens the next one with the state of the session the screen leaves', async () => {
    const runtime = await started();
    const backend = await bootedBackend(runtime);
    const first = await backend.openSession(MODEL_ID, undefined);
    await runShowing(runtime, first.id, SETTINGS_FACT);

    const cleared = await backend.openSession(MODEL_ID, undefined);

    expect(storeOf(runtime).warnings.stateOf(first.id)).toEqual([SETTINGS_FACT]);
    expect(storeOf(runtime).warnings.stateOf(cleared.id)).toEqual([SETTINGS_FACT]);
    expect(await startWarnings(runtime, cleared.id)).toEqual({ shown: [{ message: SKILL_FACT, asked: false }] });
  });

  it('reopens a session at launch --resume as a new screen, even when nothing typed differs', async () => {
    const runtime = await started();
    const stored = await runtime.service.createSession({ model: MODEL_ID });
    seedState(runtime, stored.id, [SETTINGS_FACT, SKILL_FACT]);
    const backend = await bootedBackend(runtime);

    const resumed = await backend.resumeSession(stored.id, 'new');

    expect(resumed.id).toBe(stored.id);
    expect(storeOf(runtime).warnings.stateOf(stored.id)).toEqual([]);
    expect(await startWarnings(runtime, stored.id)).toEqual({ shown: FILE_FACTS });
  });

  it('reopens the newest worked session at launch --continue as a new screen', async () => {
    const runtime = await started();
    const stored = await runtime.service.createSession({ model: MODEL_ID });
    await runShowing(runtime, stored.id, SETTINGS_FACT);
    const backend = await bootedBackend(runtime);

    const continued = await backend.continueSession('new');

    expect(continued.id).toBe(stored.id);
    expect(storeOf(runtime).warnings.stateOf(stored.id)).toEqual([]);
  });

  it('/resume inside the running UI gives the resumed session the state of the session the screen leaves', async () => {
    const runtime = await started();
    const elsewhere = await runtime.service.createSession({ model: MODEL_ID });
    seedState(runtime, elsewhere.id, [SKILL_FACT]);
    const backend = await bootedBackend(runtime);
    const leaving = await backend.openSession(MODEL_ID, undefined);
    await runShowing(runtime, leaving.id, SETTINGS_FACT);

    await backend.resumeSession(elsewhere.id, { carry: leaving.id });

    expect(storeOf(runtime).warnings.stateOf(elsewhere.id)).toEqual([SETTINGS_FACT]);
  });

  it('leaves the state of the session as it is when a handover adoption reopens it with no screen', async () => {
    const runtime = await started();
    const stored = await runtime.service.createSession({ model: MODEL_ID });
    seedState(runtime, stored.id, [SETTINGS_FACT]);
    const fresh = await bootedBackend(runtime);
    const adopting = await bootedBackend(runtime);

    await adopting.resumeSession(stored.id, undefined);
    const stateAfterAdoption = storeOf(runtime).warnings.stateOf(stored.id);
    await fresh.resumeSession(stored.id, 'new');

    expect(stateAfterAdoption).toEqual([SETTINGS_FACT]);
    expect(storeOf(runtime).warnings.stateOf(stored.id)).toEqual([]);
  });
});

describe('the screen boundary of momonga -p, against the real runtime (warnings once, design 3.5)', () => {
  it('-p --resume after a run that showed a file fact reopens as a new screen, so the fact is shown once again', async () => {
    const runtime = await started();
    const stored = await runtime.service.createSession({ model: MODEL_ID });
    await runShowing(runtime, stored.id, SETTINGS_FACT);

    const reopened = await headlessReopen(runtime, stored.id);

    expect(reopened).toBe(stored.id);
    expect(storeOf(runtime).warnings.stateOf(stored.id)).toEqual([]);
    expect(await startWarnings(runtime, stored.id)).toEqual({ shown: FILE_FACTS });
  });

  it('-p --continue reopens the newest worked session as a new screen', async () => {
    const runtime = await started();
    const stored = await runtime.service.createSession({ model: MODEL_ID });
    await runShowing(runtime, stored.id, SETTINGS_FACT);

    const session = await openSession(runtime.ports, runtime.paths, { signal: new AbortController().signal, reopen: { kind: 'newest' }, modelList: async () => CONNECTED });
    closers.push(() => session.close());

    expect(session.created.session.id).toBe(stored.id);
    expect(storeOf(runtime).warnings.stateOf(stored.id)).toEqual([]);
  });
});
