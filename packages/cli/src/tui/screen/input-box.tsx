import { Box, Text, useCursor } from 'ink';
import { escapeTerminalLine } from '@momonga/protocol';
import { characterEndAfter } from '../editor.ts';
import type { EditorState } from '../editor.ts';
import type { KeyTable } from '../keys/table.ts';
import { CARD_TEXT_LEFT, cardInnerWidth } from './card.tsx';
import { INPUT_BOX_FRAME_ROWS, INPUT_CARD_INFO_ROWS } from './constants.ts';
import { Control } from './control.tsx';
import { infoRow } from './footer.tsx';
import type { FooterFacts } from './footer.tsx';
import { borderOf, fillOf, styleOf } from './theme.ts';
import { cutToWidth, displayWidth, inertText, isPrintableAscii, segmentsOf } from './wrap.ts';

const FIRST_PREFIX = '> ';
const REST_PREFIX = '  ';
const CURSOR_COLUMNS = 1;

export type InputRow = { start: number; end: number; text: string; drawn: string };

export type InputLayout = { rows: readonly InputRow[]; caretRow: number; caretCol: number };

export const textColumns = (columns: number): number => Math.max(1, cardInnerWidth(columns) - FIRST_PREFIX.length - CURSOR_COLUMNS);

type DrawnCell = { index: number; drawn: string; width: number };

const drawnCellsOf = (line: string): DrawnCell[] =>
  segmentsOf(line).map(({ segment, index }) => {
    const drawn = inertText(segment);
    return { index, drawn, width: displayWidth(drawn) };
  });

const rowsOfLine = (line: string, offset: number, width: number): InputRow[] => {
  if (isPrintableAscii(line)) {
    if (line.length === 0) return [{ start: offset, end: offset, text: '', drawn: '' }];
    const rows: InputRow[] = [];
    for (let start = 0; start < line.length; start += width) {
      const end = Math.min(line.length, start + width);
      const part = line.slice(start, end);
      rows.push({ start: offset + start, end: offset + end, text: part, drawn: part });
    }
    return rows;
  }
  const rows: InputRow[] = [];
  let start = 0;
  let used = 0;
  let drawn = '';
  for (const cell of drawnCellsOf(line)) {
    if (used + cell.width > width && cell.index > start) {
      rows.push({ start: offset + start, end: offset + cell.index, text: line.slice(start, cell.index), drawn });
      start = cell.index;
      used = 0;
      drawn = '';
    }
    used += cell.width;
    drawn += cell.drawn;
  }
  rows.push({ start: offset + start, end: offset + line.length, text: line.slice(start), drawn });
  return rows;
};

export const layoutInput = (text: string, cursor: number, columns: number): InputLayout => {
  const width = textColumns(columns);
  const rows: InputRow[] = [];
  let offset = 0;
  for (const line of text.split('\n')) {
    rows.push(...rowsOfLine(line, offset, width));
    offset += line.length + 1;
  }
  const caretRow = rows.findLastIndex((row) => row.start <= cursor && cursor <= row.end);
  const row = rows[caretRow];
  if (row === undefined) return { rows, caretRow, caretCol: 0 };
  const slice = text.slice(row.start, cursor);
  return { rows, caretRow, caretCol: isPrintableAscii(slice) ? slice.length : displayWidth(inertText(slice)) };
};

export const inputRowsOf = (editor: EditorState, columns: number): number => layoutInput(editor.text, editor.cursor, columns).rows.length;

export const inputContentRows = (inputRows: number): number => Math.max(1, inputRows - INPUT_CARD_INFO_ROWS);

const windowTopOf = (layout: InputLayout, visible: number): number => Math.max(0, layout.caretRow - visible + 1);

export const inputOffsetAt = (editor: EditorState, columns: number, visible: number, textRow: number, column: number): number | undefined => {
  if (textRow >= visible) return undefined;
  const layout = layoutInput(editor.text, editor.cursor, columns);
  const row = layout.rows[windowTopOf(layout, visible) + textRow];
  if (row === undefined) return undefined;
  const wanted = column - 1 - CARD_TEXT_LEFT - FIRST_PREFIX.length;
  if (isPrintableAscii(row.text)) {
    if (row.text.length === 0) return row.end;
    const idx = Math.max(0, Math.floor(wanted));
    return idx < row.text.length ? row.start + idx : row.end;
  }
  let cells = 0;
  for (const { index, width } of drawnCellsOf(row.text)) {
    if (cells + width > wanted) return row.start + index;
    cells += width;
  }
  return row.end;
};

const HIDDEN_MARK = '•';

const caretPlace = (text: string, cursor: number, hidden: boolean): { text: string; cursor: number } => {
  if (!hidden) return { text, cursor };
  const marks = (part: string): string => HIDDEN_MARK.repeat(segmentsOf(part).length);
  return { text: marks(text), cursor: marks(text.slice(0, cursor)).length };
};

export type EditorViewProps = { editor: EditorState; columns: number; rows: number | undefined; hidden: boolean; framed: boolean };

export const editorViewRows = (editor: EditorState, columns: number, rows: number | undefined, hidden: boolean, framed: boolean): number => {
  const shown = caretPlace(editor.text, editor.cursor, hidden);
  const layout = layoutInput(shown.text, shown.cursor, columns);
  const visible = rows ?? layout.rows.length;
  const first = windowTopOf(layout, visible);
  const drawn = Math.min(visible, Math.max(0, layout.rows.length - first));
  return drawn + (framed ? INPUT_BOX_FRAME_ROWS : 0);
};

export function EditorView({ editor, columns, rows, hidden, framed }: EditorViewProps) {
  const shown = caretPlace(editor.text, editor.cursor, hidden);
  const layout = layoutInput(shown.text, shown.cursor, columns);
  const visible = rows ?? layout.rows.length;
  const first = windowTopOf(layout, visible);
  return (
    <Box flexDirection="column" {...(framed ? { borderStyle: 'round' as const, ...borderOf('border'), paddingX: 1 } : {})}>
      {layout.rows.slice(first, first + visible).map((row, offset) => {
        const index = first + offset;
        const prefix = index === 0 ? FIRST_PREFIX : REST_PREFIX;
        if (index !== layout.caretRow) return <Text key={index}>{`${prefix}${row.drawn}`}</Text>;
        const caret = shown.cursor - row.start;
        const atCaret = row.text.slice(caret, characterEndAfter(row.text, caret));
        return (
          <Text key={index}>
            {prefix}
            {inertText(row.text.slice(0, caret))}
            <Text inverse>{atCaret === '' ? ' ' : inertText(atCaret)}</Text>
            {inertText(row.text.slice(caret + atCaret.length))}
          </Text>
        );
      })}
    </Box>
  );
}

export const CHAT_MARK = '>';

export const ghostCells = (remainder: string, columns: number, caretCol: number): string => {
  const room = columns - caretCol;
  let used = 0;
  let cells = '';
  for (const { segment, width } of segmentsOf(inertText(remainder))) {
    if (used + width > room) break;
    used += width;
    cells += segment;
  }
  return cells;
};

export const SEND_MARK = '↑';

const SEND_MARK_GAP = 1;

const sendMarkColumn = (columns: number): number => CARD_TEXT_LEFT + cardInnerWidth(columns) - displayWidth(SEND_MARK) + 1;

export const onSendMark = (columns: number, textRows: number, inputRow: number, column: number): boolean => inputRow === textRows && column === sendMarkColumn(columns);

export const infoText = (facts: FooterFacts, columns: number, keys: KeyTable): string => {
  const room = cardInnerWidth(columns) - SEND_MARK_GAP - displayWidth(SEND_MARK);
  const fitted = infoRow(facts, Math.max(0, room), keys);
  return `${fitted}${' '.repeat(Math.max(0, room - displayWidth(fitted)))}${' '.repeat(SEND_MARK_GAP)}`;
};

export type InfoRowProps = { facts: FooterFacts | undefined; columns: number; keys: KeyTable; sendLit: boolean };

export function InfoRow({ facts, columns, keys, sendLit }: InfoRowProps) {
  if (facts === undefined) return <Text> </Text>;
  return (
    <Text wrap="truncate">
      <Text dimColor>{infoText(facts, columns, keys)}</Text>
      <Control label={SEND_MARK} lit={sendLit} />
    </Text>
  );
}

export type CardTextProps = { editor: EditorState; columns: number; left: number; top: number; rows: number | undefined; mark: string; inactiveHint?: string | undefined; ghost?: string | undefined };

export function CardText({ editor, columns, left, top, rows, mark, inactiveHint, ghost }: CardTextProps) {
  const { setCursorPosition } = useCursor();
  const layout = layoutInput(editor.text, editor.cursor, columns);
  const visible = rows ?? layout.rows.length;
  const first = windowTopOf(layout, visible);
  const inactive = inactiveHint !== undefined;
  setCursorPosition(inactive ? undefined : { x: left + CARD_TEXT_LEFT + FIRST_PREFIX.length + layout.caretCol, y: top + layout.caretRow - first });
  const placeholder = inactive && editor.text === '' ? `${mark} ${inactiveHint}` : undefined;
  return layout.rows.slice(first, first + visible).map((row, index) => (
    <Text key={first + index} {...(inactive ? styleOf(['dim']) : {})} wrap="truncate">
      {placeholder !== undefined && first + index === 0 ? placeholder : `${first + index === 0 ? `${mark} ` : REST_PREFIX}${row.drawn}`}
      {ghost === undefined || first + index !== layout.caretRow ? null : <Text {...styleOf(['dim'])}>{ghostCells(ghost, textColumns(columns), layout.caretCol)}</Text>}
    </Text>
  ));
}

const CHIP_PADDING = ' ';
const CHIP_GAP = ' ';
const OUTLINED_CHIP_SEPARATOR = ' · ';

export const branchChipText = (branch: string): string => `branch: ${branch}`;

const chipsWidth = (chips: readonly string[], filled: boolean): number =>
  filled ? chips.reduce((total, chip) => total + displayWidth(chip) + 2 * CHIP_PADDING.length, 0) + CHIP_GAP.length * Math.max(0, chips.length - 1) : displayWidth(chips.join(OUTLINED_CHIP_SEPARATOR));

export const chipTexts = (folder: string, branch: string | undefined, columns: number, filled: boolean): string[] => {
  const room = cardInnerWidth(columns);
  const all = [folder, ...(branch === undefined ? [] : [branchChipText(branch)])];
  if (chipsWidth(all, filled) <= room) return all;
  return [cutToWidth(folder, Math.max(1, room - (filled ? 2 * CHIP_PADDING.length : 0)))];
};

export type ChipsRowProps = { folder: string; branch: string | undefined; columns: number; filled: boolean };

export function ChipsRow({ folder, branch, columns, filled }: ChipsRowProps) {
  const chips = chipTexts(escapeTerminalLine(folder), branch === undefined ? undefined : escapeTerminalLine(branch), columns, filled);
  const fill = filled ? fillOf('surface.chip') : undefined;
  if (fill === undefined) {
    return (
      <Text dimColor wrap="truncate">
        {chips.join(OUTLINED_CHIP_SEPARATOR)}
      </Text>
    );
  }
  return (
    <Text dimColor wrap="truncate">
      {chips.map((chip, index) => (
        <Text key={index}>
          {index === 0 ? '' : CHIP_GAP}
          <Text backgroundColor={fill}>{`${CHIP_PADDING}${chip}${CHIP_PADDING}`}</Text>
        </Text>
      ))}
    </Text>
  );
}

export const KEPT_DRAFT_LABEL = 'your input, kept while this is open: ';

export const keptDraftLine = (text: string): string | undefined => {
  if (text === '') return undefined;
  const [first = ''] = text.split('\n');
  return `${KEPT_DRAFT_LABEL}${inertText(first)}${text.includes('\n') ? ' …' : ''}`;
};
