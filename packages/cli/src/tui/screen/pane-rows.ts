import type { EmulatorCell, EmulatorLine } from '@momonga/terminal';
import { escapeTerminalBlock } from '@momonga/protocol';
import { paneColourOf, styleOfToken } from './theme.ts';
import type { Appearance, TextStyle } from './theme.ts';
import { cutToWidth, displayWidth, inertText } from './wrap.ts';

export type PaneRun = { text: string; style: TextStyle };

const REPLACEMENT = '�';
const BLANK = ' ';
const LINE = '─';
const TITLE_GAP = ' ';
const TITLE_FRAME_COLUMNS = 4;
const WIDE = 2;

const holdsForbidden = (chars: string): boolean => escapeTerminalBlock(chars) !== chars;

export const cellTextOf = (cell: EmulatorCell): string => {
  if (cell.width === 0) return '';
  if (cell.invisible || cell.chars === '') return BLANK;
  return holdsForbidden(cell.chars) ? REPLACEMENT : cell.chars;
};

const cellStyleOf = (cell: EmulatorCell, appearance: Appearance): TextStyle => {
  const color = paneColourOf(cell.fg, appearance);
  const backgroundColor = paneColourOf(cell.bg, appearance);
  return {
    ...(color === undefined ? {} : { color }),
    ...(backgroundColor === undefined ? {} : { backgroundColor }),
    ...(cell.bold ? { bold: true } : {}),
    ...(cell.dim ? { dimColor: true } : {}),
    ...(cell.italic ? { italic: true } : {}),
    ...(cell.underline ? { underline: true } : {}),
    ...(cell.strikethrough ? { strikethrough: true } : {}),
    ...(cell.inverse ? { inverse: true } : {}),
  };
};

const STYLE_KEYS: readonly (keyof TextStyle)[] = ['color', 'backgroundColor', 'bold', 'dimColor', 'italic', 'underline', 'strikethrough', 'inverse'];

const sameStyle = (a: TextStyle, b: TextStyle): boolean => STYLE_KEYS.every((key) => a[key] === b[key]);

const isSelected = (col: number, selected: readonly [number, number] | undefined): boolean => selected !== undefined && col >= selected[0] && col <= selected[1];

export const paneRunsOf = (line: EmulatorLine | undefined, columns: number, appearance: Appearance, selected?: readonly [number, number]): PaneRun[] => {
  const runs: PaneRun[] = [];
  const selection = styleOfToken('selection', appearance);
  const add = (text: string, style: TextStyle): void => {
    const last = runs.at(-1);
    if (last !== undefined && sameStyle(last.style, style)) last.text += text;
    else runs.push({ text, style });
  };
  const cells = line?.cells ?? [];
  for (let col = 0; col < columns; col += 1) {
    const cell = cells[col];
    const own = cell === undefined ? {} : cellStyleOf(cell, appearance);
    const style = isSelected(col, selected) ? { ...own, ...selection } : own;
    if (cell === undefined) add(BLANK, style);
    else if (cell.width === WIDE && col + 1 >= columns) add(BLANK, style);
    else add(cellTextOf(cell), style);
  }
  return runs;
};

export const borderRowOf = (title: string, indicator: string | undefined, width: number): { left: string; right: string } => {
  const right = indicator ?? '';
  const leftWidth = Math.max(0, width - displayWidth(right));
  const shown = inertText(title);
  const titleWidth = leftWidth - TITLE_FRAME_COLUMNS;
  if (shown === '' || titleWidth < 1) return { left: LINE.repeat(leftWidth), right };
  const cut = cutToWidth(shown, titleWidth);
  const head = `${LINE}${TITLE_GAP}${cut}${TITLE_GAP}`;
  return { left: `${head}${LINE.repeat(leftWidth - displayWidth(head))}`, right };
};
