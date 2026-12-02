import { FILE_WARNING_CODE, MODEL_REASONING_UNDECLARED_CODE } from '@momonga/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODEL_ID } from '../../runtime/test/service/helpers.ts';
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
const APPROVAL_LINE = 'MCP server remote needs approval before it can run';
const REASONING_NOTICE = '/h/.momonga/settings.json: models.connections[0].models[0]: capabilities.reasoning is not declared';

type StartWarningsBackend = TuiBackend & {
  startWarnings(): Promise<readonly { message: string; asked: boolean }[]>;
  markWarningsShown(messages: readonly string[]): Promise<readonly string[]>;
};

const runtimes: RealRuntime[] = [];
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.client.close()));
});

const started = async (asking: (string | undefined)[]): Promise<RealRuntime> => {
  const runtime = await startRealRuntime({
    fileFacts: async (_session, _signal, clientId) => {
      asking.push(clientId);
      return [
        { message: SETTINGS_FACT, asked: false },
        { message: APPROVAL_LINE, asked: true },
        { message: SKILL_FACT, asked: false },
      ];
    },
  });
  runtimes.push(runtime);
  return runtime;
};

const bootedBackend = async (runtime: RealRuntime): Promise<StartWarningsBackend> => {
  const backend = createTuiBackend(runtime.ports, runtime.paths, {}, { load: async () => [], append: async () => undefined }, [], undefined, undefined) as StartWarningsBackend;
  closers.push(() => backend.close());
  await backend.boot();
  return backend;
};

const runShowing = async (runtime: RealRuntime, sessionId: string, code: string, message: string): Promise<void> => {
  const run = await runtime.service.createRun(sessionId);
  const claim = runtime.service.claimRun(run.id);
  runtime.service.append(claim, [{ type: 'notice', level: 'warning', code, message }]);
};

describe('the terminal UI backend asks the start route for the session it shows, for its own client (warnings once, design 3.5)', () => {
  it('after attach startup and a quick first run that showed one fact, gives the other facts only, with their asked marks, computed for the attached client', async () => {
    const asking: (string | undefined)[] = [];
    const runtime = await started(asking);
    const backend = await bootedBackend(runtime);
    const session = await backend.openSession(MODEL_ID, undefined);
    await backend.attachClient('startup');
    await runShowing(runtime, session.id, FILE_WARNING_CODE, SETTINGS_FACT);

    const given = await backend.startWarnings();

    expect(given).toEqual([
      { message: APPROVAL_LINE, asked: true },
      { message: SKILL_FACT, asked: false },
    ]);
    expect(backend.clientId()).toBeDefined();
    expect(asking.at(-1)).toBe(backend.clientId());
    expect(await backend.startWarnings()).toEqual([]);
  });
});

describe('the terminal UI backend marks a warning shown on the screen of its session (warnings once, design 3.7, /context improve)', () => {
  it('gives the notice the first time, nothing the second time', async () => {
    const runtime = await started([]);
    const backend = await bootedBackend(runtime);
    await backend.openSession(MODEL_ID, undefined);
    await backend.attachClient('startup');

    expect(await backend.markWarningsShown([REASONING_NOTICE])).toEqual([REASONING_NOTICE]);
    expect(await backend.markWarningsShown([REASONING_NOTICE])).toEqual([]);
  });

  it('gives nothing when a run of the session already showed the notice', async () => {
    const runtime = await started([]);
    const backend = await bootedBackend(runtime);
    const session = await backend.openSession(MODEL_ID, undefined);
    await backend.attachClient('startup');
    await runShowing(runtime, session.id, MODEL_REASONING_UNDECLARED_CODE, REASONING_NOTICE);

    expect(await backend.markWarningsShown([REASONING_NOTICE])).toEqual([]);
  });
});
