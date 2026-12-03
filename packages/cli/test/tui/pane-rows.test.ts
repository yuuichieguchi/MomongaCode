import { describe, expect, it } from 'vitest';
import type { CellColour, EmulatorCell, EmulatorLine } from '@momonga/terminal';
import { TERMINAL_FORBIDDEN_RANGES } from '@momonga/protocol';
import { borderRowOf, cellTextOf, paneRunsOf } from '../../src/tui/screen/pane-rows.ts';
import { displayWidth, inertText } from '../../src/tui/screen/wrap.ts';
import { styleOfToken } from '../../src/tui/screen/theme.ts';
import type { Appearance } from '../../src/tui/screen/theme.ts';
import { reportedBackground } from '../../src/tui/screen/surface.ts';

const PLAIN: EmulatorCell = { chars: '', width: 1, fg: { mode: 'default' }, bg: { mode: 'default' }, bold: false, dim: false, italic: false, underline: false, strikethrough: false, inverse: false, invisible: false, blink: false, overline: false, link: undefined };

const cell = (chars: string, part: Partial<EmulatorCell> = {}): EmulatorCell => ({ ...PLAIN, chars, ...part });

const lineOf = (cells: readonly EmulatorCell[], wrapped = false): EmulatorLine => ({ wrapped, cells });

const TRUECOLOR: Appearance = { background: 'dark', level: 3, noColor: false };
const NO_COLOR: Appearance = { background: 'dark', level: 3, noColor: true };
const reportedDark = reportedBackground('rgb:1010/1111/1414');
if (reportedDark === undefined) throw new Error('the reply was not read');
const FILLED: Appearance = { background: 'dark', level: 3, noColor: false, surface: reportedDark };

const red: CellColour = { mode: 'palette', index: 1 };

describe('cellTextOf (U10)', () => {
  const RANGE = /\\u([0-9a-f]{4})(?:-\\u([0-9a-f]{4}))?/giu;
  const ranges = [...TERMINAL_FORBIDDEN_RANGES.matchAll(RANGE)].map((match) => {
    const first = Number.parseInt(match[1] ?? '', 16);
    return [first, match[2] === undefined ? first : Number.parseInt(match[2], 16)] as const;
  });
  const ends = [...new Set(ranges.flatMap(([first, last]) => [first, last]))];
  const forbidden = (code: number): boolean => ranges.some(([first, last]) => code >= first && code <= last);

  it('reads every range of the forbidden set from the protocol package, which leaves out tab and line feed', () => {
    expect(TERMINAL_FORBIDDEN_RANGES.replace(RANGE, '')).toBe('');
    expect(ranges.length).toBeGreaterThan(0);
    expect(forbidden(0x09)).toBe(false);
    expect(forbidden(0x0a)).toBe(false);
  });

  it('draws a cell holding either end of every range of the forbidden set as the replacement character', () => {
    for (const code of ends) {
      expect(cellTextOf(cell(String.fromCodePoint(code))), code.toString(16)).toBe('\uFFFD');
      expect(cellTextOf(cell(`e${String.fromCodePoint(code)}`)), code.toString(16)).toBe('\uFFFD');
    }
  });

  it.each([0x200b, 0x200d, 0xfeff, 0x0020, 0x00a0, 0x0300, 0x061b, 0x2065])('draws a cell holding U+%s, outside the set, as it is', (code) => {
    expect(forbidden(code)).toBe(false);
    expect(cellTextOf(cell(String.fromCodePoint(code)))).toBe(String.fromCodePoint(code));
  });

  it('draws an empty cell and an invisible cell as a space, and a continuation cell as nothing', () => {
    expect(cellTextOf(cell(''))).toBe(' ');
    expect(cellTextOf(cell('x', { invisible: true }))).toBe(' ');
    expect(cellTextOf(cell('', { width: 0 }))).toBe('');
    expect(cellTextOf(cell('中', { width: 2 }))).toBe('中');
  });
});

describe('paneRunsOf', () => {
  const textOf = (runs: ReturnType<typeof paneRunsOf>): string => runs.map((run) => run.text).join('');

  it('makes one run of consecutive cells with equal colours and attributes', () => {
    const runs = paneRunsOf(lineOf([cell('a', { fg: red }), cell('b', { fg: red }), cell('c'), cell('d', { bold: true }), cell('e', { bold: true })]), 5, TRUECOLOR);
    expect(runs).toEqual([
      { text: 'ab', style: { color: 'red' } },
      { text: 'c', style: {} },
      { text: 'de', style: { bold: true } },
    ]);
  });

  it('draws the background, and nothing of the colours with NO_COLOR while keeping the attributes', () => {
    const line = lineOf([cell('a', { fg: { mode: 'rgb', rgb: 0x102030 }, bg: { mode: 'palette', index: 200 }, bold: true, italic: true, underline: true, inverse: true })]);
    expect(paneRunsOf(line, 1, TRUECOLOR)).toEqual([{ text: 'a', style: { color: '#102030', backgroundColor: 'ansi256(200)', bold: true, italic: true, underline: true, inverse: true } }]);
    expect(paneRunsOf(line, 1, NO_COLOR)).toEqual([{ text: 'a', style: { bold: true, italic: true, underline: true, inverse: true } }]);
  });

  it('keeps dim and strikethrough, drops blink and overline (D15)', () => {
    expect(paneRunsOf(lineOf([cell('a', { dim: true, strikethrough: true, blink: true, overline: true })]), 1, TRUECOLOR)).toEqual([{ text: 'a', style: { dimColor: true, strikethrough: true } }]);
    expect(paneRunsOf(lineOf([cell('a', { blink: true }), cell('b', { overline: true }), cell('c')]), 3, TRUECOLOR)).toEqual([{ text: 'abc', style: {} }]);
  });

  it('draws an invisible cell as a space with its colours', () => {
    expect(paneRunsOf(lineOf([cell('s', { invisible: true, bg: red, fg: red })]), 1, TRUECOLOR)).toEqual([{ text: ' ', style: { color: 'red', backgroundColor: 'red' } }]);
  });

  it('draws a wide cell once and its continuation as nothing, keeping the width', () => {
    const runs = paneRunsOf(lineOf([cell('中', { width: 2 }), cell('', { width: 0 }), cell('x')]), 3, TRUECOLOR);
    expect(textOf(runs)).toBe('中x');
    expect(displayWidth(textOf(runs))).toBe(3);
  });

  it('draws empty cells as spaces and pads a short line to the columns', () => {
    expect(textOf(paneRunsOf(lineOf([cell('a'), cell(''), cell('b')]), 6, TRUECOLOR))).toBe('a b   ');
    expect(paneRunsOf(undefined, 4, TRUECOLOR)).toEqual([{ text: '    ', style: {} }]);
  });

  it('cuts a line longer than the columns, and a wide cell that would cross the edge is drawn as a space', () => {
    expect(textOf(paneRunsOf(lineOf([cell('a'), cell('b'), cell('c'), cell('d')]), 2, TRUECOLOR))).toBe('ab');
    const crossing = paneRunsOf(lineOf([cell('a'), cell('中', { width: 2 }), cell('', { width: 0 })]), 2, TRUECOLOR);
    expect(textOf(crossing)).toBe('a ');
    expect(displayWidth(textOf(crossing))).toBe(2);
  });

  it('replaces a forbidden control in a run with the replacement character', () => {
    expect(textOf(paneRunsOf(lineOf([cell('a'), cell('‮'), cell('b')]), 3, TRUECOLOR))).toBe('a�b');
  });

  it('gives the selected columns the selection style, inclusive, to the end of the row for an open end', () => {
    const line = lineOf([cell('a'), cell('b'), cell('c'), cell('d')]);
    const selection = styleOfToken('selection', TRUECOLOR);
    expect(selection).toEqual({ inverse: true });
    expect(paneRunsOf(line, 4, TRUECOLOR, [1, 2])).toEqual([
      { text: 'a', style: {} },
      { text: 'bc', style: { inverse: true } },
      { text: 'd', style: {} },
    ]);
    expect(paneRunsOf(line, 6, TRUECOLOR, [2, Number.POSITIVE_INFINITY])).toEqual([
      { text: 'ab', style: {} },
      { text: 'cd  ', style: { inverse: true } },
    ]);
  });

  it('gives the selected columns the selection fill of the surface when surfaces are filled', () => {
    const runs = paneRunsOf(lineOf([cell('a', { fg: red })]), 1, FILLED, [0, 0]);
    expect(runs).toEqual([{ text: 'a', style: { color: 'red', ...styleOfToken('selection', FILLED) } }]);
    expect(styleOfToken('selection', FILLED).backgroundColor).toBeDefined();
  });
});

describe('borderRowOf', () => {
  const whole = (row: { left: string; right: string }): string => `${row.left}${row.right}`;

  it('draws a plain line with no title (D5)', () => {
    expect(borderRowOf('', undefined, 12)).toEqual({ left: '─'.repeat(12), right: '' });
  });

  it('draws the title between line pieces, filled to the width', () => {
    const row = borderRowOf('vim', undefined, 12);
    expect(whole(row)).toBe('─ vim ──────');
    expect(displayWidth(whole(row))).toBe(12);
  });

  it('passes the title through inertText', () => {
    const row = borderRowOf('a\u001b[31mb‮', undefined, 60);
    expect(row.left.startsWith(`─ ${inertText('a\u001b[31mb‮')} ─`)).toBe(true);
    expect(displayWidth(whole(row))).toBe(60);
  });

  it('cuts a long title so that the line still ends with a line piece', () => {
    const row = borderRowOf('x'.repeat(40), undefined, 20);
    expect(whole(row)).toBe(`─ ${'x'.repeat(15)}… ─`);
    expect(displayWidth(whole(row))).toBe(20);
  });

  it('puts the indicator at the right end, with or without a title, cutting the title so that it fits', () => {
    const indicator = 'Approval waiting · ctrl+x t';
    expect(borderRowOf('', indicator, 40)).toEqual({ left: '─'.repeat(40 - indicator.length), right: indicator });
    const titled = borderRowOf('a-long-title-of-the-child', indicator, 40);
    expect(titled.right).toBe(indicator);
    expect(displayWidth(whole(titled))).toBe(40);
    expect(titled.left).toBe('─ a-long-t… ─');
    expect(borderRowOf('sh', indicator, 40).left).toBe(`─ sh ${'─'.repeat(8)}`);
  });

  it('draws no title when no column is left for it', () => {
    const indicator = 'Approval waiting · ctrl+x t';
    expect(borderRowOf('sh', indicator, indicator.length + 4)).toEqual({ left: '────', right: indicator });
  });
});
