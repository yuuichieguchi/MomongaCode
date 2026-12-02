import type { Emulator, EmulatorCell, EmulatorLine } from '@momonga/terminal';

export type PanePoint = { line: number; col: number };

export type PaneSelection = { anchor: PanePoint; head: PanePoint };

const precedes = (a: PanePoint, b: PanePoint): boolean => (a.line !== b.line ? a.line < b.line : a.col <= b.col);

const ordered = ({ anchor, head }: PaneSelection): [PanePoint, PanePoint] => (precedes(anchor, head) ? [anchor, head] : [head, anchor]);

export const samePanePoint = (a: PanePoint, b: PanePoint): boolean => a.line === b.line && a.col === b.col;

export const paneSelectedRange = (selection: PaneSelection, line: number, columns: number): [number, number] | undefined => {
  const [start, end] = ordered(selection);
  if (line < start.line || line > end.line) return undefined;
  return [line === start.line ? start.col : 0, line === end.line ? end.col : columns - 1];
};

const EMPTY_CELL_TEXT = ' ';
const TRAILING_SPACES = / +$/;

type Piece = { col: number; last: number; start: number; text: string };

const pieceTextOf = (cell: EmulatorCell): string => (cell.chars === '' ? EMPTY_CELL_TEXT : cell.chars);

const piecesOf = (line: EmulatorLine): Piece[] => {
  const pieces: Piece[] = [];
  let start = 0;
  line.cells.forEach((cell, col) => {
    if (cell.width === 0) return;
    const text = pieceTextOf(cell);
    pieces.push({ col, last: col + cell.width - 1, start, text });
    start += text.length;
  });
  return pieces;
};

const textBetween = (pieces: readonly Piece[], from: number, to: number): string =>
  pieces
    .filter((piece) => piece.last >= from && piece.col <= to)
    .map((piece) => piece.text)
    .join('');

const lineOf = (emulator: Pick<Emulator, 'line'>, index: number): EmulatorLine => {
  const line = emulator.line(index);
  if (line === undefined) throw new Error(`the pane has no line ${index}`);
  return line;
};

export const paneSelectionText = (emulator: Pick<Emulator, 'line' | 'lineCount'>, selection: PaneSelection, maxBytes: number): { complete: boolean; text: string; bytes: number } => {
  const [start, end] = ordered(selection);
  const last = Math.min(end.line, emulator.lineCount() - 1);
  const parts: string[] = [];
  let bytes = 0;
  for (let index = start.line; index <= last; index += 1) {
    const line = lineOf(emulator, index);
    const from = index === start.line ? start.col : 0;
    const lastCol = line.cells.length - 1;
    const to = index === end.line ? end.col : lastCol;
    const endsLine = emulator.line(index + 1)?.wrapped !== true;
    const piece = textBetween(piecesOf(line), from, to);
    const kept = endsLine && to >= lastCol ? piece.replace(TRAILING_SPACES, '') : piece;
    const part = `${parts.length === 0 || line.wrapped ? '' : '\n'}${kept}`;
    bytes += Buffer.byteLength(part, 'utf8');
    if (bytes > maxBytes) return { complete: false, text: parts.join(''), bytes };
    parts.push(part);
  }
  return { complete: true, text: parts.join(''), bytes };
};

const words = new Intl.Segmenter(undefined, { granularity: 'word' });

export const paneWordSelection = (emulator: Pick<Emulator, 'line'>, point: PanePoint): PaneSelection => {
  const pieces = piecesOf(lineOf(emulator, point.line));
  const under = pieces.find((piece) => point.col >= piece.col && point.col <= piece.last);
  if (under === undefined) return { anchor: point, head: point };
  const text = pieces.map((piece) => piece.text).join('');
  for (const { segment, index } of words.segment(text)) {
    if (under.start < index || under.start >= index + segment.length) continue;
    const inWord = pieces.filter((piece) => piece.start >= index && piece.start < index + segment.length);
    const first = inWord[0];
    const final = inWord.at(-1);
    if (first === undefined || final === undefined) throw new Error('a word holds no cell of the pane');
    return { anchor: { line: point.line, col: first.col }, head: { line: point.line, col: final.last } };
  }
  return { anchor: point, head: point };
};

export const paneLineSelection = (emulator: Pick<Emulator, 'line'>, point: PanePoint): PaneSelection => {
  let first = point.line;
  while (first > 0 && lineOf(emulator, first).wrapped) first -= 1;
  let last = point.line;
  while (emulator.line(last + 1)?.wrapped === true) last += 1;
  return { anchor: { line: first, col: 0 }, head: { line: last, col: lineOf(emulator, last).cells.length - 1 } };
};

export const selectionAfterTrim = (selection: PaneSelection, lines: number): PaneSelection | undefined => {
  const head = { ...selection.head, line: selection.head.line - lines };
  if (head.line < 0) return undefined;
  const anchorLine = selection.anchor.line - lines;
  return { anchor: { ...selection.anchor, line: anchorLine < 0 ? 0 : anchorLine }, head };
};
