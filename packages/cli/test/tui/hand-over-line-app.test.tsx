import { describe, expect, it, vi } from 'vitest';
import type { PublicRunEvent } from '@momonga/protocol';
import { displayMapOf } from '@momonga/protocol';
import type { RunEventFrame } from '../../src/client/runtime-client.ts';
import { listingViewsOf } from '../../src/client/gateway-client.ts';
import { SESSION, runView } from '../fake-backend.ts';
import type { FakeBackend, FakeConversation } from '../fake-backend.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame, untilOutput } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { frame, runStarted, start, type } from '../tui-harness.tsx';
import { SIDEBAR_WIDTH } from '../../src/tui/screen/surface.ts';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const ALPHA = 'alpha-model';
const BETA = 'beta-model';
const SWITCH = { modelSwitch: { from: ALPHA, to: BETA } };
const HANDED_OVER = `── conversation handed over: ${ALPHA} → ${BETA} ──`;
const READY = /◇ \w+/;
const BUSY_HINT = 'esc: stop';
const SIZE = { columns: 140, rows: 40 };
const SCREENS = ['fullscreen', 'scrollback'] as const;
const PARTS = /[│╭╮╰╯─\s]/gu;

const responded = (runId: string, target: string): RunEventFrame =>
  frame({ runId, type: 'model.responded', attempt: 0, target, response: { status: 'completed', output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });

const completed = (runId: string): RunEventFrame => frame({ runId, type: 'run.status', from: 'RUNNING', to: 'COMPLETED' });

const linesOf = (app: Instance): string[] => app.frames.join('\n').split('\n');

const mainLine = (line: string): string => (line.length >= SIDEBAR_WIDTH && line[SIDEBAR_WIDTH - 1] === '│' ? line.slice(SIDEBAR_WIDTH) : line);

const bare = (line: string): string => mainLine(line).replace(/^[│\s]+/, '').replace(/[│\s]+$/, '');

const expectDirectlyBefore = (app: Instance, line: string, prompt: string): void => {
  const lines = linesOf(app).map(bare);
  const at = lines.lastIndexOf(line);
  expect(at, `no line ${line}`).toBeGreaterThan(-1);
  const next = lines.findIndex((candidate, index) => index > at && candidate.replace(PARTS, '') !== '');
  expect(lines[next]).toContain(prompt);
};

const timesShown = (app: Instance, text: string): number => (app.lastFrame() ?? '').split(text).length - 1;

const idle = (app: Instance): Promise<string> => untilFrame(app, (shown) => !shown.includes(BUSY_HINT) && READY.test(shown));

const firstRunAnsweredBy = async (backend: FakeBackend, app: Instance, target: string): Promise<void> => {
  await runStarted(backend, app, 'first');
  backend.emit(responded('run-1', target));
  backend.emit(completed('run-1'));
  backend.finish(runView());
  await idle(app);
};

const SECOND = { id: 'run-2', ordinal: 2, previousRunId: 'run-1' };

describe('the hand-over line before the prompt of the first run on another model (cli-tui.md 6.4, D16)', () => {
  it.each(SCREENS)('a run the TUI starts whose view carries modelSwitch: one line directly before its prompt, and no model changed line after it (%s)', async (screen) => {
    const { backend, app } = await start({ startedRuns: [{}, { ...SECOND, ...SWITCH }] }, {}, { ...SIZE, screen });
    await idle(app);
    await firstRunAnsweredBy(backend, app, ALPHA);
    await runStarted(backend, app, 'keep going');
    backend.emit(responded('run-2', BETA));
    backend.emit(frame({ runId: 'run-2', type: 'agent.message.delta', attempt: 0, itemId: 'm2', text: 'Beta answers.' }));
    await untilOutput(app, 'Beta answers.');
    expectDirectlyBefore(app, HANDED_OVER, '> keep going');
    expect(app.frames.join('\n')).not.toContain('model changed:');
    if (screen === 'fullscreen') expect(timesShown(app, 'conversation handed over')).toBe(1);
    backend.emit(completed('run-2'));
    backend.finish(runView({ ...SECOND }));
    await idle(app);
    app.unmount();
  });

  it.each(SCREENS)('a run without modelSwitch draws no line, and the run after it that carries one draws it (%s)', async (screen) => {
    const { backend, app } = await start({ startedRuns: [{}, { ...SECOND, ...SWITCH }] }, {}, { ...SIZE, screen });
    await idle(app);
    await firstRunAnsweredBy(backend, app, ALPHA);
    expect(app.frames.join('\n')).not.toContain('conversation handed over');
    await runStarted(backend, app, 'keep going');
    await untilOutput(app, HANDED_OVER);
    app.unmount();
  });

  it.each(SCREENS)('a queued successor whose view carries modelSwitch: the line directly before its prompt (%s)', async (screen) => {
    const { backend, app } = await start({}, {}, { ...SIZE, screen });
    await idle(app);
    await runStarted(backend, app, 'one');
    await untilFrame(app, BUSY_HINT);
    await type(app, 'second task', 'second task');
    app.stdin.write(KEYS.tab);
    await backend.called('inbox:queue:second task');
    backend.deliverInbox('row-1');
    backend.succeed('run-1', runView({ ...SECOND, status: 'QUEUED', ...SWITCH }));
    backend.emit(responded('run-1', ALPHA));
    backend.emit(completed('run-1'));
    backend.finish(runView());
    await untilFrame(app, (shown) => !shown.includes('queued  second task') && shown.includes(BUSY_HINT));
    await untilFrame(app, () => backend.followed.includes('run-2'));
    backend.emit(frame({ runId: 'run-2', type: 'user.message', text: 'second task', source: 'queue' }));
    backend.emit(responded('run-2', BETA));
    backend.emit(frame({ runId: 'run-2', type: 'agent.message.delta', attempt: 0, itemId: 'm2', text: 'Beta answers.' }));
    await untilOutput(app, 'Beta answers.');
    expectDirectlyBefore(app, HANDED_OVER, '> second task');
    expect(app.frames.join('\n')).not.toContain('model changed:');
    app.unmount();
  });

  it.each(SCREENS)('a root run woken from the inbox whose view carries modelSwitch: the line directly before its prompt (%s)', async (screen) => {
    const { backend, app } = await start({}, {}, { ...SIZE, screen });
    await idle(app);
    await firstRunAnsweredBy(backend, app, ALPHA);
    backend.addExternalRun(runView({ id: 'run-peer', status: 'COMPLETED', lastSeq: 3, previousRunId: 'run-1', ...SWITCH }), [
      frame({ runId: 'run-peer', type: 'user.message', step: 0, text: 'from the peer', peerSender: { sessionId: 'sess-peer', name: 'bob', cwd: SESSION.cwd, tainted: false, trusted: true } }),
      responded('run-peer', BETA),
      frame({ runId: 'run-peer', type: 'agent.message.delta', step: 1, text: 'Beta replies.' }),
      completed('run-peer'),
    ]);
    await untilOutput(app, 'Beta replies.');
    expectDirectlyBefore(app, HANDED_OVER, 'from bob');
    expect(app.frames.join('\n')).not.toContain('model changed:');
    app.unmount();
  });

  it.each(SCREENS)('every run of a reopened session (/resume) draws the line where it was drawn live, and only there (%s)', async (screen) => {
    const events = (runId: string, prompt: string, target: string, answer: string): RunEventFrame[] =>
      [
        { type: 'user.message', text: prompt },
        { type: 'model.responded', attempt: 0, target, response: { status: 'completed', output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
        { type: 'agent.message.delta', attempt: 0, itemId: `m-${runId}`, text: answer },
        { type: 'run.status', from: 'RUNNING', to: 'COMPLETED' },
      ].map((event, index) => ({ id: index + 1, event: event.type, data: { runId, sessionId: 'aaaaaaaa11111111', step: 1, createdAt: 1000, id: index + 1, seq: index + 1, ...event } as PublicRunEvent }));
    const reopened: FakeConversation = {
      session: { id: 'aaaaaaaa11111111', createdAt: 1 },
      firstPrompt: 'first',
      runs: [
        { id: 'old-1', frames: events('old-1', 'first', ALPHA, 'Alpha answers.') },
        { id: 'old-2', frames: events('old-2', 'keep going', BETA, 'Beta answers.'), view: { previousRunId: 'old-1', ...SWITCH } },
        { id: 'old-3', frames: events('old-3', 'and more', BETA, 'Beta again.'), view: { previousRunId: 'old-2' } },
      ],
    };
    const { app } = await start({ conversations: [reopened] }, {}, { ...SIZE, screen });
    await idle(app);
    await type(app, '/resume aaaaaaaa', '/resume aaaaaaaa');
    app.stdin.write(KEYS.enter);
    await untilOutput(app, 'Beta again.');
    expectDirectlyBefore(app, HANDED_OVER, '> keep going');
    const all = app.frames.join('\n');
    expect(all).not.toContain('model changed:');
    const lines = linesOf(app).map(bare);
    expect(lines.lastIndexOf(HANDED_OVER)).toBeLessThan(lines.lastIndexOf('> and more'));
    expect(lines.lastIndexOf(HANDED_OVER)).toBeGreaterThan(lines.lastIndexOf('> first'));
    app.unmount();
  });

  it('names the models by their display names', async () => {
    const BACKUP = 'ollama/backup:latest';
    const { backend, app } = await start({ models: [SESSION.model, BACKUP], startedRuns: [{ modelSwitch: { from: SESSION.model, to: BACKUP } }] }, {}, SIZE);
    await idle(app);
    const displays = displayMapOf(listingViewsOf(await backend.models()));
    const to = displays.get(BACKUP) ?? BACKUP;
    const from = displays.get(SESSION.model) ?? SESSION.model;
    expect(to).not.toBe(BACKUP);
    await runStarted(backend, app, 'keep going');
    await untilOutput(app, `── conversation handed over: ${from} → ${to} ──`);
    expect(app.frames.join('\n')).not.toContain(`→ ${BACKUP} ──`);
    app.unmount();
  });

  it('escapes the names for the terminal', async () => {
    const { backend, app } = await start({ startedRuns: [{ modelSwitch: { from: ALPHA, to: 'beta\u001b[31mred' } }] }, {}, SIZE);
    await idle(app);
    await runStarted(backend, app, 'keep going');
    await untilOutput(app, String.raw`── conversation handed over: alpha-model → beta\u001b[31mred ──`);
    expect(app.frames.join('\n')).not.toContain('beta\u001b[31mred');
    app.unmount();
  });
});
