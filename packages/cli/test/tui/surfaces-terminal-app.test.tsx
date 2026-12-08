import { describe, expect, it, vi } from 'vitest';
import { TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { DARK_REPLY, SURFACE_PAINT, TRUECOLOR } from './surface-harness.tsx';
import { startOnModedTerminal } from './terminal-app.tsx';
import type { ModedTerminalApp } from './terminal-app.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

vi.hoisted(() => {
  process.env['FORCE_COLOR'] = '3';
});

const ESC = '\u001b';
const click = (column: number, row: number): string => `${ESC}[<0;${column + 1};${row + 1}M${ESC}[<0;${column + 1};${row + 1}m`;
const press = (column: number, row: number): string => `${ESC}[<0;${column + 1};${row + 1}M`;
const moveTo = (column: number, row: number): string => `${ESC}[<32;${column + 1};${row + 1}M`;
const release = (column: number, row: number): string => `${ESC}[<0;${column + 1};${row + 1}m`;
const rowOf = (lines: readonly string[], text: string): number => lines.findIndex((line) => line.includes(text));

const sendMark = (lines: readonly string[]): { row: number; column: number } => {
  const row = lines.findIndex((line) => line.includes('◇ manual') && line.includes('↑'));
  return { row, column: lines[row]?.lastIndexOf('↑') ?? -1 };
};

const typeDraft = (app: ModedTerminalApp, text: string): Promise<string[]> => app.type(text, (lines) => lines.some((line) => line.includes(text) && !line.includes('Ask anything')), `the draft ${text} is shown`);

describe('the conversation column in fullscreen', () => {
  it('stands 96 columns wide in the main pane of a 140-column screen beside the 30-column sidebar', async () => {
    const app = await startOnModedTerminal({ columns: 140, rows: 30, screen: 'fullscreen' }, {});
    const lines = await typeDraft(app, 'abc');
    const draft = rowOf(lines, 'abc');
    const top = lines[draft - 1] ?? '';
    expect(lines[draft]?.startsWith(`${' '.repeat(29)}│${' '.repeat(7)}│`)).toBe(true);
    expect(top.indexOf('╭')).toBe(37);
    expect(top.indexOf('╮')).toBe(132);
    expect(lines[rowOf(lines, 'tokens: 0')]?.indexOf('tokens: 0')).toBe(37);
    expect(lines[draft]?.indexOf('abc')).toBe(39);
    app.close();
  });

  it('fills the card inside the centred column on a dark reply', async () => {
    const app = await startOnModedTerminal({ columns: 140, rows: 30, screen: 'fullscreen' }, {}, { backgroundColor: DARK_REPLY, colour: TRUECOLOR });
    await app.settled();
    expect(app.screen().some((line) => /^ {37}▗▄{94}▖$/.test(line))).toBe(true);
    expect(app.bytes()).toContain(SURFACE_PAINT.input);
    app.close();
  });

  it('sends the draft on a click on the send mark of the centred card, as enter does', async () => {
    const app = await startOnModedTerminal({ columns: 140, rows: 30, screen: 'fullscreen' }, {});
    const lines = await typeDraft(app, 'hello');
    const mark = sendMark(lines);
    expect(mark.column).toBeGreaterThanOrEqual(37);
    expect(mark.column).toBeLessThan(133);
    expect(app.backend.started).toEqual([]);
    await app.type(click(mark.column, mark.row), () => true, 'the send mark is clicked');
    await vi.waitFor(() => expect(app.backend.started.map((run) => run.text)).toEqual(['hello']));
    app.close();
  });
});

describe('hit tests in the centred column', () => {
  it('copies the words under a drag across the transcript of the centred column', async () => {
    const app = await startOnModedTerminal({ columns: 140, rows: 30, screen: 'fullscreen' }, {});
    await typeDraft(app, 'alpha beta gamma');
    await app.type('\r', () => true, 'the draft is sent');
    await app.backend.called('openSession');
    const lines = await app.type('', (shown) => shown.some((line, index) => index >= 1 && line.slice(37).includes('alpha beta gamma')) && !shown.some((line) => line.includes('│ alpha beta gamma')), 'the message is in the transcript');
    const row = lines.findIndex((line, index) => index >= 1 && line.slice(37).includes('alpha beta gamma'));
    const start = lines[row]?.indexOf('alpha', 37) ?? -1;
    expect(start).toBeGreaterThanOrEqual(37);
    await app.type(`${press(start, row)}${moveTo(start + 4, row)}${release(start + 4, row)}`, () => true, 'the word is dragged over');
    await app.backend.called('copy:alpha');
    app.close();
  });
});

describe('the send mark', () => {
  it('steers the running run with the draft on a click, as enter does while a run works', async () => {
    const app = await startOnModedTerminal({ columns: 80, rows: 24, screen: 'fullscreen' }, {});
    await typeDraft(app, 'go');
    await app.type('\r', () => true, 'the draft is sent');
    await app.backend.called('openSession');
    const lines = await typeDraft(app, 'also');
    const mark = sendMark(lines);
    expect(mark.row).toBeGreaterThanOrEqual(0);
    expect(app.backend.started.map((run) => run.text)).toEqual(['go']);
    await app.type(click(mark.column, mark.row), (shown) => shown.some((line) => line.includes('steer   also')), 'the draft steers the run');
    expect(app.backend.started.map((run) => run.text)).toEqual(['go']);
    expect(app.screen().some((line) => line.includes('│ also'))).toBe(false);
    app.close();
  });

  it('sends the draft on a click at 80 columns, as enter does', async () => {
    const app = await startOnModedTerminal({ columns: 80, rows: 24, screen: 'fullscreen' }, {});
    const lines = await typeDraft(app, 'hello');
    const mark = sendMark(lines);
    expect(mark.row).toBeGreaterThanOrEqual(0);
    expect(app.backend.started).toEqual([]);
    await app.type(click(mark.column, mark.row), () => true, 'the send mark is clicked');
    await vi.waitFor(() => expect(app.backend.started.map((run) => run.text)).toEqual(['hello']));
    app.close();
  });
});

describe('the column in scrollback', () => {
  it('stays the whole width of a 140-column screen and still fills the card on a dark reply', async () => {
    const app = await startOnModedTerminal({ columns: 140, rows: 30, screen: 'scrollback' }, {}, { backgroundColor: DARK_REPLY, colour: TRUECOLOR });
    await app.settled();
    const lines = app.screen();
    expect(lines.some((line) => /^▗▄{138}▖$/.test(line))).toBe(true);
    expect(lines[rowOf(lines, 'tokens: 0')]?.indexOf('tokens: 0')).toBe(0);
    expect(app.bytes()).toContain(SURFACE_PAINT.input);
    app.close();
  });
});
