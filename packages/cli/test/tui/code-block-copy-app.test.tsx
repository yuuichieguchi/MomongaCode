import { describe, expect, it, vi } from 'vitest';
import { SCRIPTED_MODEL } from '@momonga/testkit';
import { COPY_FULL_RESPONSE_LABEL, COPY_PICKER_TITLE } from '../../src/tui/commands/copy.ts';
import { CODE_COPY_LABEL } from '../../src/tui/screen/markdown.ts';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import type { ScreenMode } from '../../src/tui/terminal/modes.ts';
import { runView } from '../fake-backend.ts';
import type { FakeBackendOptions } from '../fake-backend.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { frame } from '../tui-harness.tsx';
import { DARK_REPLY, LIGHT_REPLY, TRUECOLOR, background } from './surface-harness.tsx';
import { startOnModedTerminal } from './terminal-app.tsx';
import type { ModedTerminalApp } from './terminal-app.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

vi.hoisted(() => {
  process.env['FORCE_COLOR'] = '3';
});

const ESC = '\u001b';
const KITTY_ESCAPE = `${ESC}[27u`;
const CARD_ON_DARK = background(41, 41, 41);
const CARD_ON_LIGHT = background(245, 245, 245);
const SELECTION_ON_CARD_DARK = background(67, 82, 89);

const at = (button: number, column: number, row: number, end: 'M' | 'm'): string => `${ESC}[<${button};${column + 1};${row + 1}${end}`;
const click = (column: number, row: number): string => `${at(0, column, row, 'M')}${at(0, column, row, 'm')}`;
const hover = (column: number, row: number): string => at(35, column, row, 'M');
const drag = (fromCol: number, fromRow: number, toCol: number, toRow: number): string => `${at(0, fromCol, fromRow, 'M')}${at(32, toCol, toRow, 'M')}${at(0, toCol, toRow, 'm')}`;

const settingsOf = (overrides: Partial<TuiSettingsPort['initial']> = {}): TuiSettingsPort => ({
  initial: {
    theme: 'auto',
    notify: 'off',
    screenReader: false,
    reducedMotion: false,
    screen: 'fullscreen',
    mouse: true,
    copyOnSelect: true,
    attachFileMentions: true,
    promptSuggestions: true,
    sidebar: false,
    ...overrides,
  },
  save: async () => undefined,
});

const startApp = async ({
  screen = 'fullscreen',
  backgroundColor,
  tuiSettings = settingsOf({ screen }),
  backend = {},
}: {
  screen?: ScreenMode;
  backgroundColor?: string;
  tuiSettings?: TuiSettingsPort;
  backend?: FakeBackendOptions;
} = {}): Promise<ModedTerminalApp> =>
  startOnModedTerminal(
    { columns: 100, rows: 30, screen },
    backend,
    {
      tuiSettings,
      ...(backgroundColor === undefined ? {} : { backgroundColor, colour: TRUECOLOR }),
    },
  );

const askAndAnswer = async (app: ModedTerminalApp, text: string, waitForText: string): Promise<string[]> => {
  await app.type('go', (lines) => lines.some((line) => line.includes('go') && !line.includes('Ask anything')), 'draft typed');
  await app.type('\r', () => true, 'sent');
  await vi.waitFor(() => expect(app.backend.started.length).toBeGreaterThan(0));
  app.backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text }));
  app.backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
  app.backend.finish(runView());
  return app.type('', (lines) => lines.some((line) => line.includes(waitForText)) && lines.some((line) => line.includes('◇ manual') || line.includes('mode: manual')), 'answer settled');
};

describe('code block copy button and /copy picker in the real App', () => {
  it('renders rounded top/bottom edges and subtle surface.card background on dark and light terminals and highlights only [Copy] on hover', async () => {
    const dark = await startApp({ backgroundColor: DARK_REPLY });
    const darkLines = await askAndAnswer(dark, '```bash\necho hello\n```', CODE_COPY_LABEL);
    expect(dark.bytes()).toContain(CARD_ON_DARK);
    const headerRow = darkLines.findIndex((line) => line.includes('bash') && line.includes(CODE_COPY_LABEL));
    expect(headerRow).toBeGreaterThan(0);
    expect(darkLines[headerRow - 1]?.trim()).toMatch(/^▗▄+▖$/);
    expect(darkLines[headerRow + 2]?.trim()).toMatch(/^▝▀+▘$/);
    const btnCol = darkLines[headerRow]?.indexOf(CODE_COPY_LABEL) ?? -1;
    expect(btnCol).toBeGreaterThan(0);
    const mark = dark.bytes().length;
    await dark.type(hover(btnCol, headerRow), () => dark.bytes().slice(mark).includes(SELECTION_ON_CARD_DARK), 'hover lights [Copy] on dark surface.card');
    dark.close();

    const light = await startApp({ backgroundColor: LIGHT_REPLY });
    const lightLines = await askAndAnswer(light, '```bash\necho hello\n```', CODE_COPY_LABEL);
    expect(light.bytes()).toContain(CARD_ON_LIGHT);
    const lightHeader = lightLines.findIndex((line) => line.includes('bash') && line.includes(CODE_COPY_LABEL));
    expect(lightLines[lightHeader - 1]?.trim()).toMatch(/^▗▄+▖$/);
    expect(lightLines[lightHeader + 2]?.trim()).toMatch(/^▝▀+▘$/);
    light.close();

    const outlined = await startApp();
    const outlinedLines = await askAndAnswer(outlined, '```bash\necho hello\n```', CODE_COPY_LABEL);
    const outRow = outlinedLines.findIndex((line) => line.includes('bash') && line.includes(CODE_COPY_LABEL));
    expect(outlinedLines[outRow - 1]?.trim()).not.toMatch(/^▗▄+▖$/);
    expect(outlinedLines[outRow + 2]?.trim()).not.toMatch(/^▝▀+▘$/);
    const outLangCol = outlinedLines[outRow]?.indexOf('bash') ?? 0;
    const outBtnCol = outlinedLines[outRow]?.indexOf(CODE_COPY_LABEL) ?? 0;
    await outlined.type(hover(outBtnCol, outRow), () => outlined.inverseAt(outRow, outBtnCol), 'hover highlights [Copy] only');
    expect(outlined.inverseAt(outRow, outLangCol)).toBe(false);
    outlined.close();
  });

  it('renders quoted filled code blocks with quote gutter before rounded edges', async () => {
    const app = await startApp({ backgroundColor: DARK_REPLY });
    const lines = await askAndAnswer(app, '> ```ts\n> const a = 1;\n> ```', CODE_COPY_LABEL);
    const headerRow = lines.findIndex((line) => line.includes('ts') && line.includes(CODE_COPY_LABEL));
    expect(headerRow).toBeGreaterThan(0);
    expect(lines[headerRow - 1]?.trim()).toMatch(/^│ ▗▄+▖$/);
    expect(lines[headerRow + 2]?.trim()).toMatch(/^│ ▝▀+▘$/);
    app.close();
  });

  it('copies raw unwrapped code on single or rapid double click on [Copy] and excludes header when dragging', async () => {
    const app = await startApp({ backgroundColor: DARK_REPLY });
    const lines = await askAndAnswer(app, '```bash\nnpm run build\nnpm test\n```', CODE_COPY_LABEL);
    const headerRow = lines.findIndex((line) => line.includes('bash') && line.includes(CODE_COPY_LABEL));
    const btnCol = (lines[headerRow]?.indexOf(CODE_COPY_LABEL) ?? 0) + 1;

    await app.type(click(btnCol, headerRow), (shown) => shown.some((line) => line.includes('Copied 22 characters')), 'single click copies code');
    expect(app.backend.calls).toContain('copy:npm run build\nnpm test');

    await app.type(`${click(btnCol, headerRow)}${click(btnCol, headerRow)}`, () => app.backend.calls.filter((call) => call === 'copy:npm run build\nnpm test').length >= 3, 'rapid double click copies code without word-selecting [Copy]');

    const bodyRow1 = lines.findIndex((line) => line.includes('npm run build'));
    const bodyRow2 = lines.findIndex((line) => line.includes('npm test'));
    const startCol = lines[headerRow]?.indexOf('bash') ?? 0;
    const endCol = (lines[bodyRow2]?.indexOf('npm test') ?? 0) + 8;
    await app.type(drag(startCol, headerRow, endCol, bodyRow2), () => app.backend.calls.includes('copy:npm run build\nnpm test'), 'drag across header and body');
    expect(app.backend.calls.filter((call) => call.startsWith('copy:') && call.includes(CODE_COPY_LABEL))).toEqual([]);
    expect(bodyRow1).toBe(headerRow + 1);
    app.close();
  });

  it('shows failure and too-large toasts when clicking [Copy] fails', async () => {
    const failed = await startApp({ backend: { copyOutcome: { kind: 'failed', cause: 'no clipboard' } } });
    const failedLines = await askAndAnswer(failed, '```sh\nid\n```', CODE_COPY_LABEL);
    const failedRow = failedLines.findIndex((line) => line.includes(CODE_COPY_LABEL));
    const failedCol = (failedLines[failedRow]?.indexOf(CODE_COPY_LABEL) ?? 0) + 1;
    await failed.type(click(failedCol, failedRow), (shown) => shown.some((line) => line.includes('Could not copy: no clipboard')), 'shows copy failure toast');
    failed.close();

    const tooLarge = await startApp({ backend: { copyOutcome: { kind: 'too-large', bytes: 2048, through: 'terminal' } } });
    const largeLines = await askAndAnswer(tooLarge, '```sh\nid\n```', CODE_COPY_LABEL);
    const largeRow = largeLines.findIndex((line) => line.includes(CODE_COPY_LABEL));
    const largeCol = (largeLines[largeRow]?.indexOf(CODE_COPY_LABEL) ?? 0) + 1;
    await tooLarge.type(click(largeCol, largeRow), (shown) => shown.some((line) => line.includes('Too large to copy through the terminal (2048 bytes)')), 'shows too-large toast');
    tooLarge.close();
  });

  it('opens /copy picker, copies chosen code block on Enter, and cancels on Esc', async () => {
    const app = await startApp();
    await askAndAnswer(app, '```bash\necho first\n```\n\n```ts\nconst x = 1;\n```', CODE_COPY_LABEL);

    await app.type('/copy', (lines) => lines.some((line) => line.includes('/copy')), '/copy typed');
    await app.type('\r', (lines) => lines.some((line) => line.includes(COPY_PICKER_TITLE)) && lines.some((line) => line.includes(COPY_FULL_RESPONSE_LABEL)), 'picker opens');
    await app.type(KITTY_ESCAPE, (lines) => !lines.some((line) => line.includes(COPY_FULL_RESPONSE_LABEL)), 'Esc closes picker without copying');
    expect(app.backend.calls.filter((call) => call.startsWith('copy:'))).toEqual([]);

    await app.type('/copy', (lines) => lines.some((line) => line.includes('/copy')), '/copy typed again');
    await app.type('\r', (lines) => lines.some((line) => line.includes(COPY_FULL_RESPONSE_LABEL)), 'picker reopens');
    await app.type(`${KEYS.down}\r`, (lines) => lines.some((line) => line.includes('Copied 12 characters')), 'Enter copies second block');
    expect(app.backend.calls).toContain('copy:const x = 1;');
    app.close();
  });

  it('omits [Copy] in scrollback, when mouse is off, and for screen readers, while /copy picker still works', async () => {
    const scrollback = await startApp({ screen: 'scrollback', tuiSettings: settingsOf({ screen: 'scrollback' }) });
    await askAndAnswer(scrollback, '```bash\necho scrollback\n```', 'echo scrollback');
    await scrollback.settled();
    expect(scrollback.everyLine().some((line) => line.includes(CODE_COPY_LABEL))).toBe(false);
    await scrollback.type('/copy', (lines) => lines.some((line) => line.includes('/copy')), '/copy typed in scrollback');
    await scrollback.type('\r', (lines) => lines.some((line) => line.includes(COPY_FULL_RESPONSE_LABEL)), 'picker opens in scrollback');
    await scrollback.type('\r', () => scrollback.backend.calls.includes('copy:echo scrollback'), 'copies block in scrollback');
    scrollback.close();

    const mouseOff = await startApp({ tuiSettings: settingsOf({ mouse: false }) });
    const mouseOffLines = await askAndAnswer(mouseOff, '```bash\necho nomouse\n```', 'echo nomouse');
    expect(mouseOffLines.some((line) => line.includes(CODE_COPY_LABEL))).toBe(false);
    await mouseOff.type('/copy', (lines) => lines.some((line) => line.includes('/copy')), '/copy typed with mouse off');
    await mouseOff.type('\r', (lines) => lines.some((line) => line.includes(COPY_FULL_RESPONSE_LABEL)), 'picker opens with mouse off');
    await mouseOff.type('\r', () => mouseOff.backend.calls.includes('copy:echo nomouse'), 'copies block with mouse off');
    mouseOff.close();

    const reader = await startApp({ tuiSettings: settingsOf({ screenReader: true, screen: 'scrollback' }), screen: 'scrollback' });
    await askAndAnswer(reader, '```bash\necho reader\n```', 'echo reader');
    await reader.settled();
    expect(reader.everyLine().some((line) => line.includes(CODE_COPY_LABEL))).toBe(false);
    await reader.type('/copy', (lines) => lines.some((line) => line.includes('/copy')), '/copy typed for screen reader');
    await reader.type('\r', (lines) => lines.some((line) => line.includes(COPY_FULL_RESPONSE_LABEL)), 'picker opens for screen reader');
    await reader.type('\r', () => reader.backend.calls.includes('copy:echo reader'), 'copies block for screen reader');
    reader.close();
  });

  it('renders [Copy] and copies on click in a subagent transcript view too', async () => {
    const app = await startApp();
    await app.type('go', (lines) => lines.some((line) => line.includes('go') && !line.includes('Ask anything')), 'draft typed');
    await app.type('\r', () => true, 'sent');
    await vi.waitFor(() => expect(app.backend.started).toHaveLength(1));
    const follow = app.backend.following();
    follow.onChildStarted?.('reviewer', 'child-1', 0, SCRIPTED_MODEL, undefined);
    follow.onChildEvent?.(frame({ runId: 'child-1', type: 'agent.message.delta', attempt: 0, itemId: 'c1', text: '```sh\npwd\n```' }), 'reviewer');
    follow.onChildEvent?.(frame({ runId: 'child-1', type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }), 'reviewer');

    const listed = await app.type('', (lines) => lines.some((line) => line.includes('reviewer ·')), 'subagent listed');
    const agentRow = listed.findIndex((line) => line.includes('reviewer ·'));
    const agentCol = (listed[agentRow]?.indexOf('reviewer') ?? 0) + 1;
    const childLines = await app.type(click(agentCol, agentRow), (lines) => lines.some((line) => line.includes(CODE_COPY_LABEL)) && lines.some((line) => line.includes('pwd')), 'subagent view shows [Copy]');
    const headerRow = childLines.findIndex((line) => line.includes(CODE_COPY_LABEL));
    const btnCol = (childLines[headerRow]?.indexOf(CODE_COPY_LABEL) ?? 0) + 1;
    await app.type(click(btnCol, headerRow), (lines) => lines.some((line) => line.includes('Copied 3 characters')), 'clicking [Copy] in subagent view copies code');
    expect(app.backend.calls).toContain('copy:pwd');
    app.close();
  });
});
