import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import { createKeyBindings } from '../../src/tui/keys/store.ts';
import { displayWidth } from '../../src/tui/screen/wrap.ts';
import { NOT_NOW_LABEL, invitationLine } from '../../src/tui/screen/menu.tsx';
import { DEFAULT_KEY_TABLE } from '../../src/tui/keys/table.ts';
import { HISTORY_SEARCH_TITLE } from '../../src/tui/app.tsx';
import { SETTINGS_TITLE } from '../../src/tui/settings-screen.tsx';
import { runView } from '../fake-backend.ts';
import { freshPlace } from './settings-harness.tsx';
import { layoutInput } from '../../src/tui/screen/input-box.tsx';
import type { FakeBackend } from '../fake-backend.ts';
import { CHATGPT, startPlan } from '../fake-plan-gateway.tsx';
import { rowValueOf, searchBoxOf } from './settings-screen-harness.tsx';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { frame, runStarted, start } from '../tui-harness.tsx';
import { inputLineOf } from './keys-shown-screen.tsx';
import { WIDE_TEST_SCREEN, columnOf } from './screen-fakes.ts';
import { COLUMN_MAX_WIDTH } from '../../src/tui/screen/surface.ts';
import { CONVERSATION } from './keys-shown-screen-cases.tsx';
import { RESUME_PICKER_TITLE } from '../../src/tui/commands/resume.ts';
import { busyHint } from '../../src/tui/busy-input.ts';
import type { KeyName, TerminalEvent } from '../../src/tui/terminal/events.ts';
import { SCRIPTED_MODEL, testKernelLock } from '@momonga/testkit';
import { writeTuiSetting } from '@momonga/config';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const READY = 'mode: manual';
const infoRowShowsMode = (frame: string, mode: string, columns = WIDE.columns): boolean =>
  columnOf(stripVTControlCharacters(frame), columns)
    .map((line) => line.replace(/^│ /, ''))
    .some((line) => line.startsWith(`mode: ${mode}`) || line.startsWith(`${mode} `));
const SUGGESTION = 'run the tests';
const HINT = 'right or tab accept suggestion';
const EMPTY = '>';
const WIDE = { columns: 120, rows: 40 };
const WORKING = busyHint(DEFAULT_KEY_TABLE, false);
const PNG = { mediaType: 'image/png' as const, data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64') };

type Reply = { resolve(value: string | null): void; settled: Promise<string | null>; signal: AbortSignal; runId: string };

const plain = { ctrl: false, alt: false, shift: false, super: false, hyper: false, meta: false };
const named = (name: KeyName): TerminalEvent => ({ type: 'key', name, ...plain });
const mouse = (kind: 'press' | 'release' | 'move', col: number, row: number): TerminalEvent => ({ type: 'mouse', kind, button: 'left', col, row, ...plain });

const settingsPort = (given: Partial<TuiSettingsPort['initial']> = {}): TuiSettingsPort => ({
  initial: { theme: 'auto', notify: 'off', screenReader: false, reducedMotion: false, screen: 'fullscreen', mouse: true, copyOnSelect: true, attachFileMentions: true, promptSuggestions: true, ...given } as TuiSettingsPort['initial'],
  save: async () => undefined,
});

const answering = (backend: FakeBackend): Reply[] => {
  const replies: Reply[] = [];
  Object.assign(backend, {
    suggest: (runId: string, signal: AbortSignal): Promise<string | null> => {
      let resolve: (value: string | null) => void = () => undefined;
      const settled = new Promise<string | null>((given) => {
        resolve = given;
      });
      backend.suggestions.push({ runId, signal });
      replies.push({ resolve, settled, signal, runId });
      return settled;
    },
  });
  return replies;
};

const untilAsked = async (replies: readonly Reply[], count: number): Promise<Reply> => {
  const { pollUntil } = await import('@momonga/testkit');
  await pollUntil(() => replies.length >= count, { description: `suggestion request ${count}`, boundMs: 10_000 });
  return replies[count - 1] as Reply;
};

const promptLineOf = (shown: string, columns = WIDE.columns): string =>
  columnOf(stripVTControlCharacters(shown), columns)
    .filter((row) => row.startsWith('│ '))
    .map((row) => row.replace(/^│ /, '').replace(/\s*│$/, '').trimEnd())
    .findLast((row) => /^[>!](?: |$)/.test(row)) ?? '';

const line = (app: Instance): string => inputLineOf(app.lastFrame() ?? '', WIDE.columns);

const rowsOf = (shown: string, columns = WIDE.columns): string[] => columnOf(stripVTControlCharacters(shown), columns).map((row) => row.trimEnd());
const lastRowOf = (shown: string, columns = WIDE.columns): string => rowsOf(shown, columns).at(-1) ?? '';
const boxTopOf = (shown: string): number => rowsOf(shown).findLastIndex((row) => row.startsWith('╭'));
const hintRowShown = (shown: string): boolean => lastRowOf(shown) === HINT;
const FOOTER_ROW = /^tokens: \d+ · context: /;

const untilLine = (app: Instance, shown: string, columns = WIDE.columns): Promise<string> => untilFrame(app, (now) => inputLineOf(now, columns) === shown);

const endTurn = async (backend: FakeBackend, app: Instance, prompt = 'fix the test', ordinal = 1, columns = WIDE.columns): Promise<void> => {
  await runStarted(backend, app, prompt);
  backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: `m${ordinal}`, text: 'Fixed it.' }));
  backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
  backend.finish(runView({ id: `run-${ordinal}`, ordinal }));
  await untilFrame(app, (now) => now.includes('Fixed it.') && inputLineOf(now, columns) === EMPTY);
};

const untilIdle = (app: Instance): Promise<string> => untilFrame(app, (now) => !now.includes(WORKING) && now.includes(READY));

const printedRows = (app: Instance, text: string): number => app.frames.flatMap((shown) => stripVTControlCharacters(shown).split('\n')).filter((row) => row.trimEnd() === text).length;

type AnswerShown = 'in the last frame' | 'printed to the history';

const endTurnIdle = async (backend: FakeBackend, app: Instance, prompt = 'fix the test', ordinal = 1, answer: AnswerShown = 'in the last frame'): Promise<void> => {
  await runStarted(backend, app, prompt);
  await untilFrame(app, WORKING);
  backend.emit(frame({ runId: `run-${ordinal}`, type: 'agent.message.delta', attempt: 0, itemId: `m${ordinal}`, text: 'Fixed it.' }));
  backend.emit(frame({ runId: `run-${ordinal}`, type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
  backend.finish(runView({ id: `run-${ordinal}`, ordinal }));
  if (answer === 'in the last frame') {
    await untilFrame(app, (now) => now.includes('Fixed it.') && !now.includes(WORKING));
    return;
  }
  await untilFrame(app, (now) => printedRows(app, 'Fixed it.') >= 1 && !now.includes(WORKING));
  expect(printedRows(app, 'Fixed it.')).toBe(1);
};

const settledAndSeen = async (app: Instance, reply: Reply, value: string | null, columns = WIDE.columns): Promise<string> => {
  reply.resolve(value);
  await reply.settled;
  app.stdin.write('x');
  await untilLine(app, '> x', columns);
  app.stdin.write(KEYS.backspace);
  return untilFrame(app, (now) => inputLineOf(now, columns) !== '> x');
};

const started = async (settings: Partial<TuiSettingsPort['initial']> = {}, screen: { columns: number; rows: number } = WIDE, options: Parameters<typeof start>[0] = {}) => {
  const run = await start(options, { tuiSettings: settingsPort(settings) }, screen);
  await untilFrame(run.app, READY);
  const replies = answering(run.backend);
  return { ...run, replies };
};

const shown = async (settings: Partial<TuiSettingsPort['initial']> = {}) => {
  const run = await started(settings);
  await endTurn(run.backend, run.app);
  const reply = await untilAsked(run.replies, 1);
  reply.resolve(SUGGESTION);
  await untilLine(run.app, `> ${SUGGESTION}`);
  return run;
};

describe('a prompt suggestion after a run ends normally', () => {
  it('asks once for the ended run and shows nothing until the reply arrives', async () => {
    const { app, backend, replies } = await started();
    await endTurn(backend, app);
    const reply = await untilAsked(replies, 1);
    expect(reply.runId).toBe('run-1');
    expect(line(app)).toBe(EMPTY);
    expect(app.lastFrame()).not.toContain(HINT);
    reply.resolve(SUGGESTION);
    const now = await untilLine(app, `> ${SUGGESTION}`);
    expect(now).toContain(HINT);
    expect(backend.suggestions).toHaveLength(1);
    app.unmount();
  });

  it('shows nothing when the reply is null', async () => {
    const { app, backend, replies } = await started();
    await endTurn(backend, app);
    const now = await settledAndSeen(app, await untilAsked(replies, 1), null);
    expect(inputLineOf(now, WIDE.columns)).toBe(EMPTY);
    expect(now).not.toContain(HINT);
    app.unmount();
  });

  it('the event that shows a null reply drew nothing shows a text reply drawn', async () => {
    const { app, backend, replies } = await started();
    await endTurn(backend, app);
    const now = await settledAndSeen(app, await untilAsked(replies, 1), SUGGESTION);
    expect(inputLineOf(now, WIDE.columns)).toBe(`> ${SUGGESTION}`);
    expect(now).toContain(HINT);
    app.unmount();
  });

  it('the ask is made before the first frame that is no longer working', async () => {
    const { app, backend, replies } = await started();
    await endTurnIdle(backend, app);
    expect(replies.map((reply) => reply.runId)).toEqual(['run-1']);
    app.unmount();
  });

  it('right puts the suggestion into the input, and enter sends it as an ordinary message', async () => {
    const { app, backend } = await shown();
    app.stdin.write(KEYS.right);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && !now.includes(HINT));
    app.stdin.write(KEYS.enter);
    await untilFrame(app, () => backend.started.length === 2);
    expect(backend.started.map((run) => run.text)).toEqual(['fix the test', SUGGESTION]);
    app.unmount();
  });

  it('tab puts the suggestion into the input', async () => {
    const { app, backend } = await shown();
    app.stdin.write(KEYS.tab);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && !now.includes(HINT));
    app.stdin.write(' now');
    await untilLine(app, `> ${SUGGESTION} now`);
    app.stdin.write(KEYS.enter);
    await untilFrame(app, () => backend.started.length === 2);
    expect(backend.started[1]?.text).toBe(`${SUGGESTION} now`);
    app.unmount();
  });

  it('an empty enter while the suggestion is shown sends nothing and keeps it', async () => {
    const { app, backend } = await shown();
    app.stdin.write(KEYS.enter);
    app.stdin.write('x');
    await untilLine(app, '> x');
    expect(backend.started).toHaveLength(1);
    app.stdin.write(KEYS.backspace);
    await untilLine(app, `> ${SUGGESTION}`);
    app.unmount();
  });
});

describe('keys pressed before the suggestion was drawn', () => {
  it('right in the same moment as the reply does not accept it', async () => {
    const { app, backend, replies } = await started();
    await endTurn(backend, app);
    const reply = await untilAsked(replies, 1);
    reply.resolve(SUGGESTION);
    app.stdin.write(KEYS.right);
    await untilLine(app, `> ${SUGGESTION}`);
    app.stdin.write(KEYS.enter);
    app.stdin.write('x');
    await untilLine(app, '> x');
    expect(backend.started).toHaveLength(1);
    app.unmount();
  });

  it('tab in the same moment as the reply does not accept it', async () => {
    const { app, backend, replies } = await started();
    await endTurn(backend, app);
    const reply = await untilAsked(replies, 1);
    reply.resolve(SUGGESTION);
    app.stdin.write(KEYS.tab);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.stdin.write('x');
    await untilLine(app, '> x');
    app.unmount();
  });

  it('esc in the same moment as the reply does not hide it', async () => {
    const { app, backend, replies } = await started();
    await endTurn(backend, app);
    const reply = await untilAsked(replies, 1);
    reply.resolve(SUGGESTION);
    app.stdin.write(KEYS.escape);
    await untilLine(app, `> ${SUGGESTION}`);
    app.stdin.write(KEYS.tab);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && !now.includes(HINT));
    app.stdin.write(KEYS.enter);
    await untilFrame(app, () => backend.started.length === 2);
    expect(backend.started[1]?.text).toBe(SUGGESTION);
    app.unmount();
  });
});

describe('esc and the suggestion', () => {
  it('esc right after tab keeps the accepted text in the input', async () => {
    const { app, backend } = await shown();
    app.stdin.write(`${KEYS.tab}${KEYS.escape}`);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && !now.includes(HINT));
    app.stdin.write(KEYS.enter);
    await untilFrame(app, () => backend.started.length === 2);
    expect(backend.started[1]?.text).toBe(SUGGESTION);
    app.unmount();
  });

  it('esc on the empty input hides the suggestion until the next one, and typing does not bring it back', async () => {
    const { app } = await shown();
    app.stdin.write(KEYS.escape);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === EMPTY && !now.includes(HINT));
    app.stdin.write('r');
    await untilLine(app, '> r');
    app.stdin.write(KEYS.backspace);
    await untilLine(app, EMPTY);
    app.unmount();
  });

  it('hides the invitation line at the first esc and the suggestion at the second', async () => {
    const plan = await startPlan({ accounts: [] }, { initialPrompt: 'fix the test' });
    const backend = plan.backend as unknown as FakeBackend;
    const replies = answering(backend);
    const invitation = invitationLine({ profile: CHATGPT }, DEFAULT_KEY_TABLE);
    await untilFrame(plan.app, () => backend.started.length === 1);
    backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'Fixed it.' }));
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView({ id: 'run-1', ordinal: 1 }));
    (await untilAsked(replies, 1)).resolve(SUGGESTION);
    await untilFrame(plan.app, (now) => inputLineOf(now, WIDE_TEST_SCREEN.columns) === `> ${SUGGESTION}` && now.includes(invitation));
    plan.app.stdin.write(KEYS.escape);
    await untilFrame(plan.app, (now) => !now.includes(invitation) && inputLineOf(now, WIDE_TEST_SCREEN.columns) === `> ${SUGGESTION}`);
    plan.app.stdin.write(KEYS.escape);
    await untilFrame(plan.app, (now) => inputLineOf(now, WIDE_TEST_SCREEN.columns) === EMPTY);
    expect(plan.app.lastFrame()).not.toContain(NOT_NOW_LABEL);
    plan.app.unmount();
  });
});

describe('typing over the suggestion', () => {
  it('shows the rest while the typed text matches its start, hides it on a difference, and shows it again when the input is empty', async () => {
    const { app } = await shown();
    app.stdin.write('run');
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.stdin.write('x');
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === '> runx' && !now.includes(HINT));
    app.stdin.write(KEYS.backspace);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.stdin.write(`${KEYS.ctrlA}${KEYS.ctrlK}`);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.unmount();
  });

  it('right after typed text that matches accepts only the rest', async () => {
    const { app, backend } = await shown();
    app.stdin.write('run');
    await untilFrame(app, (now) => now.includes(HINT));
    app.stdin.write(KEYS.right);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && !now.includes(HINT));
    app.stdin.write(KEYS.enter);
    await untilFrame(app, () => backend.started.length === 2);
    expect(backend.started[1]?.text).toBe(SUGGESTION);
    app.unmount();
  });

  it('tab consumes the suggestion: deleting back to its start draws no rest and no hint, and tab inserts nothing', async () => {
    const { app } = await shown();
    app.stdin.write(KEYS.tab);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && !now.includes(HINT));
    app.stdin.write(`${KEYS.backspace}${KEYS.backspace}${KEYS.backspace}`);
    const now = await untilLine(app, '> run the te');
    expect(now).not.toContain(HINT);
    app.stdin.write(`${KEYS.tab}x`);
    await untilLine(app, '> run the tex');
    app.unmount();
  });

  it('right after a typed start consumes the suggestion: a backspace draws no rest', async () => {
    const { app } = await shown();
    app.stdin.write('run');
    await untilFrame(app, (now) => now.includes(HINT));
    app.stdin.write(KEYS.right);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && !now.includes(HINT));
    app.stdin.write(KEYS.backspace);
    const now = await untilLine(app, '> run the test');
    expect(now).not.toContain(HINT);
    app.unmount();
  });

  it('hides the rest while the caret is not at the end of the text', async () => {
    const { app } = await shown();
    app.stdin.write('run');
    await untilFrame(app, (now) => now.includes(HINT));
    app.stdin.write(KEYS.left);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === '> run' && !now.includes(HINT));
    app.stdin.write(KEYS.right);
    await untilFrame(app, (now) => now.includes(HINT));
    app.unmount();
  });
});

describe('a late reply is dropped', () => {
  it('after a message was sent', async () => {
    const { app, backend, replies } = await started();
    await endTurn(backend, app);
    const late = await untilAsked(replies, 1);
    await runStarted(backend, app, 'something else');
    expect(late.signal.aborted).toBe(true);
    late.resolve(SUGGESTION);
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView({ id: 'run-2', ordinal: 2 }));
    (await untilAsked(replies, 2)).resolve(null);
    app.stdin.write('x');
    await untilLine(app, '> x');
    app.stdin.write(KEYS.backspace);
    await untilLine(app, EMPTY);
    expect(app.lastFrame()).not.toContain(HINT);
    app.unmount();
  });

  it('after /clear', async () => {
    const { app, backend, replies } = await started();
    await endTurn(backend, app);
    const late = await untilAsked(replies, 1);
    app.stdin.write('/clear');
    await untilLine(app, '> /clear');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, (now) => !now.includes('Fixed it.') && inputLineOf(now, WIDE.columns) === EMPTY);
    expect(late.signal.aborted).toBe(true);
    late.resolve(SUGGESTION);
    app.stdin.write('x');
    await untilLine(app, '> x');
    app.stdin.write(KEYS.backspace);
    await untilLine(app, EMPTY);
    expect(app.lastFrame()).not.toContain(HINT);
    app.unmount();
  });

  it('after resuming another session, and no suggestion is shown right after the resume', async () => {
    const { app, backend, replies } = await started({}, WIDE, { conversations: [CONVERSATION] });
    await endTurn(backend, app);
    const late = await untilAsked(replies, 1);
    app.stdin.write('/resume');
    await untilLine(app, '> /resume');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, RESUME_PICKER_TITLE);
    app.stdin.write(KEYS.enter);
    await untilFrame(app, (now) => now.includes('Three tests added.') && inputLineOf(now, WIDE.columns) === EMPTY);
    expect(backend.calls.some((call) => call.startsWith('resume:'))).toBe(true);
    expect(late.signal.aborted).toBe(true);
    late.resolve(SUGGESTION);
    app.stdin.write('x');
    await untilLine(app, '> x');
    app.stdin.write(KEYS.backspace);
    await untilLine(app, EMPTY);
    expect(app.lastFrame()).not.toContain(HINT);
    expect(replies).toHaveLength(1);
    app.unmount();
  });

  it('after the setting was switched off', async () => {
    const place = freshPlace();
    const run = await start({ settingsPlace: { home: place.home, projectDir: place.project } }, { tuiSettings: { ...settingsPort(), save: (name, value, signal) => writeTuiSetting(place.home, place.userFile, name, value, { lock: testKernelLock(), signal }) } }, WIDE);
    await untilFrame(run.app, READY);
    const { app, backend } = run;
    const replies = answering(backend);
    await endTurn(backend, app);
    const late = await untilAsked(replies, 1);
    app.stdin.write('/config');
    await untilLine(app, '> /config');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, (now) => now.includes('Search settings…'));
    app.stdin.write('Prompt suggestions');
    await untilFrame(app, (now) => searchBoxOf(now).startsWith('Prompt suggestions'));
    app.stdin.write(KEYS.right);
    await untilFrame(app, (now) => rowValueOf(now, 'Prompt suggestions') === 'off');
    app.stdin.write(KEYS.escape);
    await untilFrame(app, (now) => searchBoxOf(now).trim() === 'Search settings…');
    app.stdin.write(KEYS.escape);
    await untilFrame(app, (now) => !now.includes('Search settings…'));
    expect(late.signal.aborted).toBe(true);
    late.resolve(SUGGESTION);
    app.stdin.write('x');
    await untilLine(app, '> x');
    app.stdin.write(KEYS.backspace);
    await untilLine(app, EMPTY);
    expect(app.lastFrame()).not.toContain(HINT);
    await endTurn(backend, app, 'again', 2);
    expect(replies).toHaveLength(1);
    app.unmount();
  });
});

describe('screens that hide the suggestion', () => {
  it('the slash menu hides it, and closing the menu shows it again', async () => {
    const { app } = await shown();
    app.stdin.write('/');
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === '> /' && !now.includes(HINT));
    app.stdin.write(KEYS.backspace);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.unmount();
  });

  it('the @ list hides it', async () => {
    const { app } = await shown();
    app.stdin.write('@');
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === '> @' && !now.includes(HINT));
    app.unmount();
  });

  it('the ! mode hides it, and leaving it shows the suggestion again', async () => {
    const { app } = await shown();
    app.stdin.write('!');
    await untilFrame(app, (now) => !now.includes(SUGGESTION) && !now.includes(HINT));
    app.stdin.write(KEYS.backspace);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.unmount();
  });

  it('a ! command run to completion asks nothing and keeps the shown suggestion, which tab still accepts', async () => {
    const { app, backend } = await shown();
    app.stdin.write('!ls');
    await untilFrame(app, (now) => promptLineOf(now) === '! ls' && !now.includes(HINT));
    app.stdin.write(KEYS.enter);
    await untilFrame(app, (now) => now.includes('✓ ! ls') && now.includes('out of ls') && promptLineOf(now) === `> ${SUGGESTION}` && now.includes(HINT));
    expect(backend.calls).toContain('shell:!:ls');
    expect(backend.suggestions).toHaveLength(1);
    expect(backend.suggestions[0]?.runId).toBe('run-1');
    app.stdin.write(KEYS.tab);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && !now.includes(HINT));
    expect(backend.suggestions).toHaveLength(1);
    app.unmount();
  });

  it('a ! command run to completion with no suggestion yet asks nothing', async () => {
    const { app, backend } = await started();
    app.stdin.write('!ls');
    await untilFrame(app, (now) => promptLineOf(now) === '! ls');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, (now) => now.includes('✓ ! ls') && now.includes('out of ls') && promptLineOf(now) === EMPTY);
    app.stdin.write('x');
    await untilFrame(app, (now) => now.includes('✓ ! ls') && inputLineOf(now, WIDE.columns) === '> x');
    expect(backend.calls).toContain('shell:!:ls');
    expect(backend.suggestions).toHaveLength(0);
    expect(app.lastFrame()).not.toContain(HINT);
    app.unmount();
  });

  it('the history search hides it', async () => {
    const { app } = await shown();
    app.stdin.write(KEYS.ctrlR);
    await untilFrame(app, (now) => now.includes(HISTORY_SEARCH_TITLE) && !now.includes(HINT) && inputLineOf(now, WIDE.columns) !== `> ${SUGGESTION}`);
    app.unmount();
  });

  it('an overlay hides it, and the suggestion is still there when it closes', async () => {
    const place = freshPlace();
    const { app, backend, replies } = await started({}, WIDE, { settingsPlace: { home: place.home, projectDir: place.project } });
    await endTurn(backend, app);
    (await untilAsked(replies, 1)).resolve(SUGGESTION);
    await untilLine(app, `> ${SUGGESTION}`);
    app.stdin.write('/config');
    await untilLine(app, '> /config');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, (now) => now.includes(SETTINGS_TITLE) && !now.includes(HINT) && !now.includes(`> ${SUGGESTION}`));
    app.stdin.write(KEYS.escape);
    await untilFrame(app, (now) => !now.includes(SETTINGS_TITLE) && inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.unmount();
  });

  it('the plan mode hides it, tab and right insert nothing there, and leaving plan shows it again', async () => {
    const { app } = await shown();
    app.stdin.write(KEYS.shiftTab);
    await untilFrame(app, (now) => infoRowShowsMode(now, 'acceptEdits') && inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}`);
    app.stdin.write(KEYS.shiftTab);
    await untilFrame(app, (now) => now.includes('mode: plan') && inputLineOf(now, WIDE.columns) === EMPTY);
    app.stdin.write(`${KEYS.tab}${KEYS.right}x`);
    await untilLine(app, '> x');
    app.stdin.write(KEYS.backspace);
    await untilFrame(app, (now) => now.includes('mode: plan') && inputLineOf(now, WIDE.columns) === EMPTY && !now.includes(HINT));
    app.stdin.write(KEYS.shiftTab);
    await untilFrame(app, (now) => infoRowShowsMode(now, 'auto') && inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}`);
    app.stdin.write('r');
    await untilFrame(app, (now) => infoRowShowsMode(now, 'auto') && inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.unmount();
  });

  it('a run that starts removes it', async () => {
    const { app, backend } = await shown();
    await runStarted(backend, app, 'something else');
    await untilFrame(app, (now) => !now.includes(HINT) && inputLineOf(now, WIDE.columns) === EMPTY);
    app.unmount();
  });
});

describe('when no suggestion is asked for', () => {
  it('with the screen-reader display on', async () => {
    const { app, backend, replies } = await started({ screenReader: true });
    await endTurnIdle(backend, app, 'fix the test', 1, 'printed to the history');
    expect(replies).toEqual([]);
    app.unmount();
  });

  it('with the setting off', async () => {
    const { app, backend, replies } = await started({ promptSuggestions: false });
    await endTurnIdle(backend, app);
    expect(replies).toEqual([]);
    app.unmount();
  });

  it('after a run that stopped', async () => {
    const { app, backend, replies } = await started();
    await runStarted(backend, app, 'fix the test');
    await untilFrame(app, WORKING);
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'STOPPED' }));
    backend.finish(runView({ status: 'STOPPED' }));
    await untilIdle(app);
    expect(replies).toEqual([]);
    app.unmount();
  });

  it('after a compaction run', async () => {
    const { app, backend, replies } = await started();
    app.stdin.write('/compact');
    await untilLine(app, '> /compact');
    app.stdin.write(KEYS.enter);
    await backend.called('compact');
    await untilFrame(app, WORKING);
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView());
    await untilIdle(app);
    expect(replies).toEqual([]);
    app.unmount();
  });

  it('after a run that failed or was cancelled', async () => {
    const { app, backend, replies } = await started();
    await runStarted(backend, app, 'fix the test');
    await untilFrame(app, WORKING);
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'FAILED' }));
    backend.finish(runView({ status: 'FAILED' }));
    await untilIdle(app);
    expect(replies).toEqual([]);
    await runStarted(backend, app, 'try again');
    await untilFrame(app, WORKING);
    backend.emit(frame({ runId: 'run-2', type: 'run.status', from: 'RUNNING', to: 'CANCELLED' }));
    backend.finish(runView({ id: 'run-2', ordinal: 2, status: 'CANCELLED' }));
    await untilIdle(app);
    expect(replies).toEqual([]);
    app.unmount();
  });

});

describe('attachments and the suggestion', () => {
  it('an image label in the draft hides the ghost, and right does not insert the suggestion', async () => {
    const { app, backend, replies } = await started({}, WIDE, { imageInput: true, clipboard: { kind: 'image', image: PNG } });
    await endTurn(backend, app);
    (await untilAsked(replies, 1)).resolve(SUGGESTION);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.stdin.write(KEYS.ctrlV);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === '> [Image #1]' && !now.includes(HINT));
    app.stdin.write(KEYS.right);
    app.stdin.write('x');
    const now = await untilFrame(app, (shown) => inputLineOf(shown, WIDE.columns) === '> [Image #1]x');
    expect(now).not.toContain(SUGGESTION);
    app.unmount();
  });

  it('attachments with empty text count as an empty draft: the ghost shows, right accepts it, and enter sends its text with the attachments', async () => {
    const { app, backend, replies } = await started({}, WIDE, { imageInput: true, images: { '/work/shot.png': PNG } });
    await endTurn(backend, app);
    (await untilAsked(replies, 1)).resolve(SUGGESTION);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.stdin.write(`${KEYS.pasteStart}/work/shot.png${KEYS.pasteEnd}`);
    await untilFrame(app, (now) => now.includes('attached shot.png') && inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.stdin.write(KEYS.right);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && !now.includes(HINT));
    app.stdin.write(KEYS.enter);
    await untilFrame(app, () => backend.started.length === 2);
    expect(backend.started[1]).toEqual({ text: SUGGESTION, options: { images: [PNG] } });
    app.unmount();
  });
});

describe('the drawn suggestion', () => {
  it('is cut to the cells left in the row, between whole wide characters, with no mark', async () => {
    const columns = 30;
    const run = await started({}, { columns, rows: 30 });
    await endTurn(run.backend, run.app, 'fix the test', 1, columns);
    (await untilAsked(run.replies, 1)).resolve('テストを実行してからコミットしてプッシュしてください');
    const now = await untilFrame(run.app, (shown) => inputLineOf(shown, columns).startsWith('> テスト'));
    const drawn = inputLineOf(now, columns);
    expect(displayWidth(drawn)).toBeLessThanOrEqual(columns);
    expect('> テストを実行してからコミットしてプッシュしてください'.startsWith(drawn)).toBe(true);
    expect(drawn).not.toMatch(/[…→]$/);
    expect(now.split('\n').filter((row) => row.includes('テスト'))).toHaveLength(1);
    run.app.unmount();
  });

  it('names the rebound key on the hint row and is accepted by it', async () => {
    const content = JSON.stringify({ bindings: [{ context: 'suggestion', bindings: { 'ctrl+f': 'suggestion.accept' } }] });
    const keyBindings = createKeyBindings({
      file: '/home/u/.momonga/keybindings.json',
      shownFile: '~/.momonga/keybindings.json',
      files: { stat: async () => ({ mtimeMs: 1, size: Buffer.byteLength(content) }), read: async () => content, write: async () => undefined },
    });
    await keyBindings.load();
    const run = await start({}, { tuiSettings: settingsPort(), keyBindings }, WIDE);
    await untilFrame(run.app, READY);
    const replies = answering(run.backend);
    await endTurn(run.backend, run.app);
    (await untilAsked(replies, 1)).resolve(SUGGESTION);
    const now = await untilLine(run.app, `> ${SUGGESTION}`);
    expect(lastRowOf(now)).toBe('ctrl+f or right or tab accept suggestion');
    expect(rowsOf(now).filter((row) => row.includes('accept suggestion'))).toEqual(['ctrl+f or right or tab accept suggestion']);
    run.app.stdin.write('\u0006');
    await untilFrame(run.app, (shown) => inputLineOf(shown, WIDE.columns) === `> ${SUGGESTION}` && !shown.includes('accept suggestion'));
    run.app.unmount();
  });

  it('with no cell left on the caret row is not drawn, has no hint, and tab and right insert nothing', async () => {
    const columns = WIDE.columns;
    const width = Math.min(columns, COLUMN_MAX_WIDTH);
    const rowCells = Array.from({ length: width }, (_, index) => index + 1).findLast((count) => layoutInput('a'.repeat(count), count, width).rows.length === 1) ?? 0;
    const typed = 'a'.repeat(rowCells);
    const run = await started({}, { columns, rows: 30 });
    await endTurn(run.backend, run.app);
    (await untilAsked(run.replies, 1)).resolve(`${typed} and push`);
    await untilFrame(run.app, (now) => now.includes(HINT));
    run.app.stdin.write(typed);
    const now = await untilFrame(run.app, (shown) => inputLineOf(shown, WIDE.columns) === `> ${typed}` && !shown.includes(HINT));
    expect(now).not.toContain('and push');
    run.app.stdin.write(KEYS.tab);
    run.app.stdin.write(KEYS.right);
    run.app.stdin.write(KEYS.enter);
    await untilFrame(run.app, () => run.backend.started.length === 2);
    expect(run.backend.started[1]?.text).toBe(typed);
    run.app.unmount();
  });
});

describe('runs that follow one another', () => {
  it('asks after the last run of a queued chain only', async () => {
    const { app, backend, replies } = await started();
    await runStarted(backend, app, 'fix the test');
    await untilFrame(app, WORKING);
    app.stdin.write('second task');
    await untilLine(app, '> second task');
    app.stdin.write(KEYS.tab);
    await untilFrame(app, 'queued  second task');
    backend.deliverInbox('row-1');
    backend.succeed('run-1', runView({ id: 'run-2', ordinal: 2, status: 'QUEUED', previousRunId: 'run-1' }));
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView());
    await untilFrame(app, (now) => !now.includes('queued  second task') && now.includes(WORKING));
    backend.emit(frame({ runId: 'run-2', type: 'user.message', text: 'second task', source: 'queue' }));
    await untilFrame(app, (now) => now.includes('> second task') && now.includes(WORKING));
    expect(replies).toEqual([]);
    backend.emit(frame({ runId: 'run-2', type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView({ id: 'run-2', ordinal: 2 }));
    await untilIdle(app);
    expect(replies.map((reply) => reply.runId)).toEqual(['run-2']);
    app.unmount();
  });

  it('asks after a skill run', async () => {
    const { app, backend, replies } = await started({}, WIDE, { skills: [{ name: 'pdf', description: 'Extract PDF text', scope: 'project', location: '/p/.agents/skills/pdf/SKILL.md' }] });
    app.stdin.write('/pdf summarize report.pdf');
    await untilLine(app, '> /pdf summarize report.pdf');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, WORKING);
    expect(backend.started).toEqual([{ text: 'summarize report.pdf', options: { skill: 'pdf' } }]);
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView());
    await untilIdle(app);
    expect(replies.map((reply) => reply.runId)).toEqual(['run-1']);
    app.unmount();
  });
});

describe('the settings screen row switches the suggestion off at once', () => {
  const placed = async () => {
    const place = freshPlace();
    const run = await start({ settingsPlace: { home: place.home, projectDir: place.project } }, { tuiSettings: { ...settingsPort(), save: (name, value, signal) => writeTuiSetting(place.home, place.userFile, name, value, { lock: testKernelLock(), signal }) } }, WIDE);
    await untilFrame(run.app, READY);
    return { ...run, replies: answering(run.backend) };
  };

  const switchOffThroughTheRow = async (app: Instance): Promise<void> => {
    app.stdin.write('/config');
    await untilLine(app, '> /config');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'Search settings…');
    app.stdin.write('Prompt suggestions');
    await untilFrame(app, (now) => searchBoxOf(now).startsWith('Prompt suggestions'));
    app.stdin.write(KEYS.enter);
    await untilFrame(app, (now) => rowValueOf(now, 'Prompt suggestions') === 'off');
    app.stdin.write(KEYS.escape);
    await untilFrame(app, (now) => searchBoxOf(now).trim() === 'Search settings…');
    app.stdin.write(KEYS.escape);
    await untilFrame(app, (now) => !now.includes(SETTINGS_TITLE) && now.includes(READY));
  };

  it('a shown suggestion and its hint are gone when the screen closes, and the next turn asks for none', async () => {
    const { app, backend, replies } = await placed();
    await endTurn(backend, app);
    (await untilAsked(replies, 1)).resolve(SUGGESTION);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    await switchOffThroughTheRow(app);
    const closed = app.lastFrame() ?? '';
    expect(inputLineOf(closed, WIDE.columns)).toBe(EMPTY);
    expect(closed).not.toContain(HINT);
    await endTurnIdle(backend, app, 'again', 2);
    expect(replies).toHaveLength(1);
    app.unmount();
  });

  it('an ask in flight is aborted and its late reply draws nothing', async () => {
    const { app, backend, replies } = await placed();
    await endTurn(backend, app);
    const late = await untilAsked(replies, 1);
    await switchOffThroughTheRow(app);
    expect(late.signal.aborted).toBe(true);
    const now = await settledAndSeen(app, late, SUGGESTION);
    expect(inputLineOf(now, WIDE.columns)).toBe(EMPTY);
    expect(now).not.toContain(HINT);
    app.unmount();
  });
});

describe('more screens that hide the suggestion', () => {
  it('the subagent view hides it, tab and right insert nothing there, and the main view shows it again', async () => {
    const columns = 100;
    const run = await started({}, { columns, rows: 40 });
    const { app, backend, replies, terminal } = run;
    await runStarted(backend, app, 'go');
    backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'main says hello' }));
    await untilFrame(app, 'main says hello');
    const follow = backend.following();
    follow.onChildStarted('reviewer', 'child-1', 0, SCRIPTED_MODEL, undefined);
    follow.onChildEvent(frame({ runId: 'child-1', type: 'agent.message.delta', attempt: 0, itemId: 'c1', text: 'child one looks' }), 'reviewer');
    await untilFrame(app, 'reviewer ·');
    terminal.emit(named('down'));
    terminal.emit(named('down'));
    terminal.emit(named('enter'));
    await untilFrame(app, 'Subagent reviewer');
    follow.onChildEnded('reviewer', 'child-1', { kind: 'finished', run: runView({ id: 'child-1', status: 'COMPLETED' }) });
    await untilFrame(app, 'momonga: run child-1 COMPLETED');
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView());
    const reply = await untilAsked(replies, 1);
    const hidden = await settledAndSeen(app, reply, SUGGESTION, columns);
    expect(hidden).toContain('Subagent reviewer');
    expect(hidden).not.toContain(HINT);
    expect(hidden).not.toContain(SUGGESTION);
    app.stdin.write(`${KEYS.tab}${KEYS.right}`);
    terminal.emit(named('down'));
    terminal.emit(named('enter'));
    await untilFrame(app, (now) => now.includes('main says hello') && !now.includes('Subagent reviewer') && inputLineOf(now, columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.unmount();
  });

  it('the inspector hides it, tab and right insert nothing there, and closing it shows it again', async () => {
    const { app } = await shown();
    app.stdin.write(`${KEYS.ctrlX}i`);
    await untilFrame(app, (now) => now.includes('AGENT INSPECTOR') && !now.includes(HINT) && !now.includes(`> ${SUGGESTION}`));
    app.stdin.write(`${KEYS.tab}${KEYS.right}`);
    app.stdin.write(KEYS.escape);
    await untilFrame(app, (now) => !now.includes('AGENT INSPECTOR') && inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.unmount();
  });

  it('the tool view hides it, tab and right insert nothing there, and closing it shows it again', async () => {
    const { app, backend, replies } = await started();
    await runStarted(backend, app, 'fix the test');
    backend.emit(frame({ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash seq', rawInput: {} }));
    backend.emit(frame({ type: 'tool.completed', callId: 'c1', status: 'completed', output: Array.from({ length: 30 }, (_, index) => `out ${index}`).join('\n') }));
    await untilFrame(app, 'out 29');
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView());
    (await untilAsked(replies, 1)).resolve(SUGGESTION);
    await untilFrame(app, (now) => inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.stdin.write(KEYS.ctrlO);
    await untilFrame(app, (now) => rowsOf(now)[0]?.startsWith('out 0') === true && !now.includes(HINT) && !now.includes(`> ${SUGGESTION}`));
    app.stdin.write(`${KEYS.tab}${KEYS.right}`);
    app.stdin.write(KEYS.escape);
    await untilFrame(app, (now) => rowsOf(now)[0]?.startsWith('out 0') !== true && inputLineOf(now, WIDE.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    app.unmount();
  });
});

describe('esc with a selection, the invitation line and the suggestion', () => {
  it('clears the selection first, then the invitation line, then the suggestion', async () => {
    const plan = await startPlan({ accounts: [] }, { initialPrompt: 'fix the test' });
    const backend = plan.backend as unknown as FakeBackend;
    const replies = answering(backend);
    const invitation = invitationLine({ profile: CHATGPT }, DEFAULT_KEY_TABLE);
    await untilFrame(plan.app, () => backend.started.length === 1);
    backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'Fixed it.' }));
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView({ id: 'run-1', ordinal: 1 }));
    (await untilAsked(replies, 1)).resolve(SUGGESTION);
    const ready = await untilFrame(plan.app, (now) => inputLineOf(now, WIDE_TEST_SCREEN.columns) === `> ${SUGGESTION}` && now.includes(invitation));
    const rows = ready.split('\n');
    const row = rows.findIndex((candidate) => candidate.includes('Fixed it.'));
    const col = (rows[row] ?? '').indexOf('Fixed') + 1;
    plan.terminal.emit(mouse('press', col, row + 1));
    plan.terminal.emit(mouse('move', col + 4, row + 1));
    plan.terminal.emit(mouse('release', col + 4, row + 1));
    await untilFrame(plan.app, (now) => now.includes('Copied 5 characters'));
    plan.app.stdin.write(KEYS.escape);
    await untilFrame(plan.app, (now) => !now.includes('Copied 5 characters') && now.includes(invitation) && inputLineOf(now, WIDE_TEST_SCREEN.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    plan.app.stdin.write(KEYS.escape);
    await untilFrame(plan.app, (now) => !now.includes(invitation) && inputLineOf(now, WIDE_TEST_SCREEN.columns) === `> ${SUGGESTION}` && now.includes(HINT));
    plan.app.stdin.write(KEYS.escape);
    await untilFrame(plan.app, (now) => inputLineOf(now, WIDE_TEST_SCREEN.columns) === EMPTY && !now.includes(HINT));
    plan.app.unmount();
  });
});

describe('the accept hint row (1C)', () => {
  const ROWS = WIDE.rows;

  const ghosted = async () => {
    const run = await started();
    await endTurn(run.backend, run.app);
    const before = await untilFrame(run.app, (shown) => !shown.includes(WORKING) && inputLineOf(shown, WIDE.columns) === EMPTY && FOOTER_ROW.test(lastRowOf(shown)) && infoRowShowsMode(shown, 'manual'));
    (await untilAsked(run.replies, 1)).resolve(SUGGESTION);
    const now = await untilFrame(run.app, (shown) => inputLineOf(shown, WIDE.columns) === `> ${SUGGESTION}` && shown.includes(HINT));
    return { ...run, before, now };
  };

  const expectHintRow = (before: string, now: string): void => {
    const rows = rowsOf(now);
    expect(rows).toHaveLength(ROWS);
    expect(lastRowOf(now)).toBe(HINT);
    expect(rows.at(-2)).toMatch(FOOTER_ROW);
    expect(rows.at(-2)).not.toContain('accept suggestion');
    expect(rows.filter((row) => row.includes('accept suggestion'))).toEqual([HINT]);
    expect(boxTopOf(now)).toBe(boxTopOf(before) - 1);
  };

  const expectNoHintRow = (before: string, now: string): void => {
    expect(rowsOf(now)).toHaveLength(ROWS);
    expect(now).not.toContain('accept suggestion');
    expect(lastRowOf(now)).toMatch(FOOTER_ROW);
    expect(boxTopOf(now)).toBe(boxTopOf(before));
  };

  it('is the last row of the screen, below the footer, while the ghost is shown, and the input box sits one row higher', async () => {
    const { app, before, now } = await ghosted();
    expect(lastRowOf(before)).toMatch(FOOTER_ROW);
    expect(infoRowShowsMode(before, 'manual')).toBe(true);
    expectHintRow(before, now);
    app.unmount();
  });

  it.each<[string, string, string]>([
    ['tab', KEYS.tab, `> ${SUGGESTION}`],
    ['right', KEYS.right, `> ${SUGGESTION}`],
    ['a letter that does not match the suggestion', 'x', '> x'],
    ['esc', KEYS.escape, EMPTY],
  ])('is gone after %s and the input box is back where it was', async (_case, keys, input) => {
    const { app, before, now } = await ghosted();
    expectHintRow(before, now);
    app.stdin.write(keys);
    const after = await untilFrame(app, (shown) => inputLineOf(shown, WIDE.columns) === input && !shown.includes(HINT));
    expectNoHintRow(before, after);
    app.unmount();
  });

  it('comes back with the ghost after a mismatching letter is deleted', async () => {
    const { app, before, now } = await ghosted();
    expectHintRow(before, now);
    app.stdin.write('x');
    await untilFrame(app, (shown) => inputLineOf(shown, WIDE.columns) === '> x' && !shown.includes(HINT));
    app.stdin.write(KEYS.backspace);
    const back = await untilFrame(app, (shown) => inputLineOf(shown, WIDE.columns) === `> ${SUGGESTION}` && shown.includes(HINT));
    expectHintRow(before, back);
    app.unmount();
  });

  it('is not drawn in plan mode, where no ghost is drawn, and is back when plan is left', async () => {
    const { app, before, now } = await ghosted();
    expectHintRow(before, now);
    app.stdin.write(KEYS.shiftTab);
    await untilFrame(app, (shown) => infoRowShowsMode(shown, 'acceptEdits') && hintRowShown(shown));
    app.stdin.write(KEYS.shiftTab);
    const plan = await untilFrame(app, (shown) => shown.includes('mode: plan') && inputLineOf(shown, WIDE.columns) === EMPTY);
    expect(plan).not.toContain('accept suggestion');
    expect(lastRowOf(plan)).toMatch(FOOTER_ROW);
    expect(infoRowShowsMode(plan, 'plan')).toBe(true);
    expect(boxTopOf(plan)).toBe(boxTopOf(before));
    app.stdin.write(KEYS.shiftTab);
    const auto = await untilFrame(app, (shown) => infoRowShowsMode(shown, 'auto') && inputLineOf(shown, WIDE.columns) === `> ${SUGGESTION}` && hintRowShown(shown));
    expect(boxTopOf(auto)).toBe(boxTopOf(before) - 1);
    app.unmount();
  });

  it('is not drawn while a run is active', async () => {
    const { app, backend, before, now } = await ghosted();
    expectHintRow(before, now);
    await runStarted(backend, app, 'something else');
    const running = await untilFrame(app, (shown) => shown.includes(WORKING) && inputLineOf(shown, WIDE.columns) === EMPTY);
    expect(running).not.toContain('accept suggestion');
    expect(lastRowOf(running)).not.toBe(HINT);
    app.unmount();
  });

  it('is not drawn while an overlay is open, and is back when it closes', async () => {
    const place = freshPlace();
    const { app, backend, replies } = await started({}, WIDE, { settingsPlace: { home: place.home, projectDir: place.project } });
    await endTurn(backend, app);
    const before = await untilFrame(app, (shown) => !shown.includes(WORKING) && inputLineOf(shown, WIDE.columns) === EMPTY && FOOTER_ROW.test(lastRowOf(shown)) && infoRowShowsMode(shown, 'manual'));
    (await untilAsked(replies, 1)).resolve(SUGGESTION);
    expectHintRow(before, await untilFrame(app, (shown) => inputLineOf(shown, WIDE.columns) === `> ${SUGGESTION}` && shown.includes(HINT)));
    app.stdin.write('/config');
    await untilLine(app, '> /config');
    app.stdin.write(KEYS.enter);
    const overlay = await untilFrame(app, (shown) => shown.includes(SETTINGS_TITLE));
    expect(overlay).not.toContain('accept suggestion');
    expect(lastRowOf(overlay)).not.toBe(HINT);
    app.stdin.write(KEYS.escape);
    expectHintRow(before, await untilFrame(app, (shown) => !shown.includes(SETTINGS_TITLE) && inputLineOf(shown, WIDE.columns) === `> ${SUGGESTION}` && hintRowShown(shown)));
    app.unmount();
  });
});
