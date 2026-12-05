import { Box, Text, useCursor } from 'ink';
import { escapeTerminalLine } from '@momonga/protocol';
import { characterEndAfter, selectionOf } from '../editor.ts';
import type { EditorState, TextSelection } from '../editor.ts';
import { CARD_TEXT_LEFT, cardInnerWidth } from './card.tsx';
import { INPUT_BOX_FRAME_ROWS } from './constants.ts';
import { Control } from './control.tsx';
import { cardModelForms, fit } from './footer.tsx';
import type { FooterFacts } from './footer.tsx';
import { borderOf, fillOf, selectionOver, styleOf } from './theme.ts';
import type { StyleToken } from './tokens.ts';
import { cutToWidth, displayWidth, inertText, isPrintableAscii, segmentsOf } from './wrap.ts';

const FIRST_PREFIX = '> ';
const REST_PREFIX = '  ';
const CURSOR_COLUMNS = 1;
export const ASK_ANYTHING_PLACEHOLDER = 'Ask anything';

export type InputRow = { start: number; end: number; text: string; drawn: string };

export type InputLayout = { rows: readonly InputRow[]; caretRow: number; caretCol: number };

export const prefixWidthOf = (mark: string): number => (mark === '' ? 0 : mark.length + 1);

export const textColumns = (columns: number, prefixWidth = 0): number => Math.max(1, cardInnerWidth(columns) - prefixWidth - CURSOR_COLUMNS);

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

export const layoutInput = (text: string, cursor: number, columns: number, prefixWidth = 0): InputLayout => {
  const width = textColumns(columns, prefixWidth);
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

export const inputRowsOf = (editor: EditorState, columns: number, prefixWidth = 0): number => layoutInput(editor.text, editor.cursor, columns, prefixWidth).rows.length;

const windowTopOf = (layout: InputLayout, visible: number): number => Math.max(0, layout.caretRow - visible + 1);

const offsetInRow = (row: InputRow, column: number, prefixWidth: number): number => {
  const wanted = column - 1 - CARD_TEXT_LEFT - prefixWidth;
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

export const inputOffsetAt = (editor: EditorState, columns: number, visible: number, textRow: number, column: number, prefixWidth = 0): number | undefined => {
  if (textRow >= visible) return undefined;
  const layout = layoutInput(editor.text, editor.cursor, columns, prefixWidth);
  const row = layout.rows[windowTopOf(layout, visible) + textRow];
  return row === undefined ? undefined : offsetInRow(row, column, prefixWidth);
};

export const inputDragOffsetAt = (editor: EditorState, columns: number, visible: number, textRow: number, column: number, prefixWidth = 0): number => {
  const layout = layoutInput(editor.text, editor.cursor, columns, prefixWidth);
  const top = windowTopOf(layout, visible);
  if (textRow < 0) return layout.rows[top]?.start ?? 0;
  const row = layout.rows[top + textRow];
  if (textRow >= visible || row === undefined) return layout.rows[Math.min(layout.rows.length - 1, top + visible - 1)]?.end ?? editor.text.length;
  return offsetInRow(row, column, prefixWidth);
};

const HIDDEN_MARK = '•';

const caretPlace = (text: string, cursor: number, hidden: boolean): { text: string; cursor: number } => {
  if (!hidden) return { text, cursor };
  const marks = (part: string): string => HIDDEN_MARK.repeat(segmentsOf(part).length);
  return { text: marks(text), cursor: marks(text.slice(0, cursor)).length };
};

const shownSelection = (editor: EditorState, hidden: boolean): TextSelection | undefined => {
  const selection = selectionOf(editor);
  if (selection === undefined || !hidden) return selection;
  const marks = (part: string): number => segmentsOf(part).length;
  return { start: marks(editor.text.slice(0, selection.start)), end: marks(editor.text.slice(0, selection.end)) };
};

const selectedColumnsOf = (row: InputRow, selection: TextSelection | undefined): readonly [number, number] | undefined => {
  if (selection === undefined) return undefined;
  const from = Math.max(row.start, selection.start) - row.start;
  const to = Math.min(row.end, selection.end) - row.start;
  return to > from ? [from, to] : undefined;
};

const crossesLineBreak = (row: InputRow, selection: TextSelection | undefined): boolean => selection !== undefined && row.text === '' && selection.start <= row.start && row.end < selection.end;

type Part = { text: string; selected: boolean; caret: boolean };

const partsOf = (text: string, selected: readonly [number, number] | undefined, caret: readonly [number, number] | undefined): Part[] => {
  const cuts = [...new Set([0, text.length, ...(selected ?? []), ...(caret ?? [])].map((cut) => Math.max(0, Math.min(cut, text.length))))].sort((left, right) => left - right);
  const parts: Part[] = [];
  for (let index = 0; index + 1 < cuts.length; index += 1) {
    const from = cuts[index] ?? 0;
    const to = cuts[index + 1] ?? from;
    parts.push({
      text: text.slice(from, to),
      selected: selected !== undefined && from >= selected[0] && to <= selected[1],
      caret: caret !== undefined && from >= caret[0] && to <= caret[1],
    });
  }
  return parts;
};

export type EditorViewProps = { editor: EditorState; columns: number; rows: number | undefined; hidden: boolean; framed: boolean };

export const editorViewRows = (editor: EditorState, columns: number, rows: number | undefined, hidden: boolean, framed: boolean): number => {
  const shown = caretPlace(editor.text, editor.cursor, hidden);
  const layout = layoutInput(shown.text, shown.cursor, columns, FIRST_PREFIX.length);
  const visible = rows ?? layout.rows.length;
  const first = windowTopOf(layout, visible);
  const drawn = Math.min(visible, Math.max(0, layout.rows.length - first));
  return drawn + (framed ? INPUT_BOX_FRAME_ROWS : 0);
};

export function EditorView({ editor, columns, rows, hidden, framed }: EditorViewProps) {
  const shown = caretPlace(editor.text, editor.cursor, hidden);
  const layout = layoutInput(shown.text, shown.cursor, columns, FIRST_PREFIX.length);
  const visible = rows ?? layout.rows.length;
  const first = windowTopOf(layout, visible);
  const selection = shownSelection(editor, hidden);
  return (
    <Box flexDirection="column" {...(framed ? { borderStyle: 'round' as const, ...borderOf('border'), paddingX: 1 } : {})}>
      {layout.rows.slice(first, first + visible).map((row, offset) => {
        const index = first + offset;
        const prefix = index === 0 ? FIRST_PREFIX : REST_PREFIX;
        const selected = selectedColumnsOf(row, selection);
        const emptySelected = crossesLineBreak(row, selection);
        const isCaretRow = index === layout.caretRow;
        if (selected === undefined && !emptySelected) {
          if (!isCaretRow) return <Text key={index}>{`${prefix}${row.drawn}`}</Text>;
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
        }
        const caret = shown.cursor - row.start;
        const atCaret = isCaretRow ? row.text.slice(caret, characterEndAfter(row.text, caret)) : '';
        const parts = partsOf(row.text, selected, isCaretRow && atCaret !== '' ? [caret, caret + atCaret.length] : undefined);
        return (
          <Text key={index}>
            {prefix}
            {parts.map((part, partIndex) => (
              <Text key={partIndex} {...(part.caret ? { inverse: true } : part.selected ? selectionOver(undefined) : {})}>
                {inertText(part.text)}
              </Text>
            ))}
            {isCaretRow && atCaret === '' ? <Text inverse> </Text> : emptySelected ? <Text {...selectionOver(undefined)}> </Text> : null}
          </Text>
        );
      })}
    </Box>
  );
}

export const CHAT_MARK = '>';
export const PLAIN_MARK = '';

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

export const ATTACH_MARK = '+';
export const SEND_MARK = ' ↑ ';
const MODE_PREFIX = '◇ ';
const CONTROL_GAP = '  ';

export type InfoControl = 'attach' | 'mode' | 'model' | 'effort' | 'send';

export type InfoSpan = { readonly label: string; readonly from: number; readonly to: number };

export type InfoLayout = {
  readonly attach: InfoSpan | undefined;
  readonly modeGap: number;
  readonly mode: InfoSpan | undefined;
  readonly modelText: string;
  readonly model: InfoSpan | undefined;
  readonly effortGap: number;
  readonly effort: InfoSpan | undefined;
  readonly middleGap: number;
  readonly sendGap: number;
  readonly send: InfoSpan;
};

const modePillLabel = (text: string, filled: boolean): string => (filled ? ` ${text} ` : text);

export const infoLayout = (facts: FooterFacts, columns: number, filled: boolean): InfoLayout => {
  const room = cardInnerWidth(columns);
  const sendWidth = displayWidth(SEND_MARK);
  const leftStart = 1 + CARD_TEXT_LEFT;
  const send: InfoSpan = { label: SEND_MARK, from: leftStart + Math.max(0, room - sendWidth), to: leftStart + Math.max(0, room - sendWidth) + sendWidth };
  const beforeSend = Math.max(0, room - sendWidth);
  const modeForms = facts.mode === undefined ? [] : [modePillLabel(`${MODE_PREFIX}${facts.mode}`, filled), modePillLabel(facts.mode, filled)];
  const attachWidth = displayWidth(ATTACH_MARK);
  let attach: InfoSpan | undefined;
  let mode: InfoSpan | undefined;
  let modeGap = 0;
  let usedLeft = 0;
  if (modeForms.length === 0 && attachWidth + 1 <= beforeSend) {
    attach = { label: ATTACH_MARK, from: leftStart, to: leftStart + attachWidth };
    usedLeft = attachWidth;
  }
  for (const candidate of modeForms) {
    const candidateWidth = displayWidth(candidate);
    if (attachWidth + CONTROL_GAP.length + candidateWidth + 1 <= beforeSend) {
      attach = { label: ATTACH_MARK, from: leftStart, to: leftStart + attachWidth };
      modeGap = CONTROL_GAP.length;
      mode = { label: candidate, from: leftStart + attachWidth + modeGap, to: leftStart + attachWidth + modeGap + candidateWidth };
      usedLeft = attachWidth + modeGap + candidateWidth;
      break;
    }
  }
  if (mode === undefined) {
    for (const candidate of modeForms) {
      const candidateWidth = displayWidth(candidate);
      if (candidateWidth + 1 <= beforeSend) {
        mode = { label: candidate, from: leftStart, to: leftStart + candidateWidth };
        usedLeft = candidateWidth;
        break;
      }
    }
  }
  const modelMax = Math.max(0, beforeSend - usedLeft - (usedLeft > 0 ? 1 : 0) - CONTROL_GAP.length);
  const modelText = facts.model === undefined || modelMax < 2 ? '' : fit([{ side: 'right', forms: cardModelForms(facts.model) }], modelMax);
  const sendGap = modelText === '' ? Math.max(0, beforeSend - usedLeft) : CONTROL_GAP.length;
  const middleGap = modelText === '' ? 0 : Math.max(1, beforeSend - usedLeft - displayWidth(modelText) - sendGap);
  const modelStart = leftStart + usedLeft + middleGap;
  let model: InfoSpan | undefined;
  let effortGap = 0;
  let effort: InfoSpan | undefined;
  if (modelText !== '') {
    const effortLabel = facts.model?.effort?.replace(/^effort:\s*/, '');
    if (facts.model !== undefined && effortLabel !== undefined && modelText === `${facts.model.name}${CONTROL_GAP}${effortLabel}`) {
      const modelWidth = displayWidth(facts.model.name);
      const effortWidth = displayWidth(effortLabel);
      model = { label: facts.model.name, from: modelStart, to: modelStart + modelWidth };
      effortGap = CONTROL_GAP.length;
      effort = { label: effortLabel, from: modelStart + modelWidth + effortGap, to: modelStart + modelWidth + effortGap + effortWidth };
    } else {
      model = { label: modelText, from: modelStart, to: modelStart + displayWidth(modelText) };
    }
  }
  return { attach, modeGap, mode, modelText, model, effortGap, effort, middleGap, sendGap, send };
};

export const infoControlAt = (facts: FooterFacts | undefined, columns: number, filled: boolean, col: number): InfoControl | undefined => {
  if (facts === undefined) return undefined;
  const layout = infoLayout(facts, columns, filled);
  if (layout.attach !== undefined && col >= layout.attach.from && col < layout.attach.to) return 'attach';
  if (layout.mode !== undefined && col >= layout.mode.from && col < layout.mode.to) return 'mode';
  if (layout.model !== undefined && col >= layout.model.from && col < layout.model.to) return 'model';
  if (layout.effort !== undefined && col >= layout.effort.from && col < layout.effort.to) return 'effort';
  if (col >= layout.send.from && col < layout.send.to) return 'send';
  return undefined;
};

export type InfoRowProps = { facts: FooterFacts | undefined; columns: number; filled: boolean; lit: InfoControl | undefined };

const MODE_TOKENS: Readonly<Record<string, StyleToken>> = {
  acceptEdits: 'accent',
  plan: 'success',
  auto: 'warning',
  bypassPermissions: 'error',
};

export const modeTokenOf = (mode: string): StyleToken => MODE_TOKENS[mode] ?? 'dim';

export function InfoRow({ facts, columns, filled, lit }: InfoRowProps) {
  if (facts === undefined) return <Text> </Text>;
  const layout = infoLayout(facts, columns, filled);
  const chipFill = filled ? fillOf('surface.chip') : undefined;
  const modeStyle = lit === 'mode' ? selectionOver(filled ? 'surface.chip' : undefined) : chipFill === undefined ? {} : { backgroundColor: chipFill };
  return (
    <Text wrap="truncate">
      {layout.attach === undefined ? null : (
        <Text {...(lit === 'attach' ? selectionOver('surface.input') : { dimColor: true })}>
          {layout.attach.label}
        </Text>
      )}
      {layout.modeGap > 0 ? ' '.repeat(layout.modeGap) : null}
      {layout.mode === undefined || facts.mode === undefined ? null : (
        <Text {...styleOf([modeTokenOf(facts.mode)])} {...modeStyle}>
          {layout.mode.label}
        </Text>
      )}
      {layout.middleGap > 0 ? ' '.repeat(layout.middleGap) : null}
      {layout.model === undefined ? null : (
        <Text {...(lit === 'model' ? selectionOver('surface.input') : { dimColor: true })}>
          {layout.model.label}
        </Text>
      )}
      {layout.effortGap > 0 ? ' '.repeat(layout.effortGap) : null}
      {layout.effort === undefined ? null : (
        <Text {...(lit === 'effort' ? selectionOver('surface.input') : { dimColor: true })}>
          {layout.effort.label}
        </Text>
      )}
      {layout.sendGap > 0 ? ' '.repeat(layout.sendGap) : null}
      <Control label={layout.send.label} lit={lit === 'send'} variant="accent" />
    </Text>
  );
}

export type CardTextProps = { editor: EditorState; columns: number; left: number; top: number; rows: number | undefined; mark: string; inactiveHint?: string | undefined; ghost?: string | undefined; caret?: boolean };

export function CardText({ editor, columns, left, top, rows, mark, inactiveHint, ghost, caret = true }: CardTextProps) {
  const { setCursorPosition } = useCursor();
  const prefixWidth = prefixWidthOf(mark);
  const firstPrefix = mark === '' ? '' : `${mark} `;
  const restPrefix = mark === '' ? '' : REST_PREFIX;
  const layout = layoutInput(editor.text, editor.cursor, columns, prefixWidth);
  const visible = rows ?? layout.rows.length;
  const first = windowTopOf(layout, visible);
  const inactive = inactiveHint !== undefined;
  const selection = inactive ? undefined : selectionOf(editor);
  setCursorPosition(inactive || !caret ? undefined : { x: left + CARD_TEXT_LEFT + prefixWidth + layout.caretCol, y: top + layout.caretRow - first });
  if (inactive && editor.text === '') {
    return (
      <Text {...styleOf(['dim'])} wrap="truncate">
        {`${firstPrefix}${inactiveHint}`}
      </Text>
    );
  }
  if (!inactive && editor.text === '' && ghost === undefined && mark === '') {
    return (
      <Text {...styleOf(['dim'])} wrap="truncate">
        {cutToWidth(ASK_ANYTHING_PLACEHOLDER, cardInnerWidth(columns))}
      </Text>
    );
  }
  return layout.rows.slice(first, first + visible).map((row, index) => {
    const selected = selectedColumnsOf(row, selection);
    const emptySelected = crossesLineBreak(row, selection);
    const body =
      selected === undefined && !emptySelected ? (
        row.drawn
      ) : (
        <>
          {partsOf(row.text, selected, undefined).map((part, partIndex) => (
            <Text key={partIndex} {...(part.selected ? selectionOver('surface.input') : {})}>
              {inertText(part.text)}
            </Text>
          ))}
          {emptySelected ? <Text {...selectionOver('surface.input')}> </Text> : null}
        </>
      );
    return (
      <Text key={first + index} {...(inactive ? styleOf(['dim']) : {})} wrap="truncate">
        {first + index === 0 ? firstPrefix : restPrefix}
        {body}
        {ghost === undefined || selection !== undefined || first + index !== layout.caretRow ? null : <Text {...styleOf(['dim'])}>{ghostCells(ghost, textColumns(columns, prefixWidth), layout.caretCol)}</Text>}
      </Text>
    );
  });
}

const CHIP_PADDING = ' ';
const CHIP_GAP = ' ';
const CHIP_OUTER_INDENT = ' ';
const OUTLINED_CHIP_SEPARATOR = ' · ';
const FOLDER_CHIP_PREFIX = '▭ ';
const BRANCH_CHIP_PREFIX = '⑂ ';

export const branchChipText = (branch: string): string => `${BRANCH_CHIP_PREFIX}${branch}`;

export const folderChipText = (folder: string): string => `${FOLDER_CHIP_PREFIX}${folder}`;

const chipsWidth = (chips: readonly string[], filled: boolean): number =>
  filled ? chips.reduce((total, chip) => total + displayWidth(chip) + 2 * CHIP_PADDING.length, 0) + CHIP_GAP.length * Math.max(0, chips.length - 1) : displayWidth(chips.join(OUTLINED_CHIP_SEPARATOR));

export const chipTexts = (folder: string, branch: string | undefined, columns: number, filled: boolean): string[] => {
  const room = Math.max(1, columns - CHIP_OUTER_INDENT.length - 1);
  const folderLabel = folderChipText(folder);
  const all = [folderLabel, ...(branch === undefined ? [] : [branchChipText(branch)])];
  if (chipsWidth(all, filled) <= room) return all;
  return [cutToWidth(folderLabel, Math.max(1, room - (filled ? 2 * CHIP_PADDING.length : 0)))];
};

export type ChipsRowProps = { folder: string; branch: string | undefined; columns: number; filled: boolean };

export function ChipsRow({ folder, branch, columns, filled }: ChipsRowProps) {
  const chips = chipTexts(escapeTerminalLine(folder), branch === undefined ? undefined : escapeTerminalLine(branch), columns, filled);
  const fill = filled ? fillOf('surface.chip') : undefined;
  if (fill === undefined) {
    return (
      <Text dimColor wrap="truncate">
        {`${CHIP_OUTER_INDENT}${chips.join(OUTLINED_CHIP_SEPARATOR)}`}
      </Text>
    );
  }
  return (
    <Text dimColor wrap="truncate">
      {CHIP_OUTER_INDENT}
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
