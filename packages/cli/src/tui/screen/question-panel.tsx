import { useContext } from 'react';
import { Box, Text } from 'ink';
import type { EditorState } from '../editor.ts';
import type { KeyTable } from '../keys/table.ts';
import { OTHER_OPTION_LABEL, currentQuestion, otherRowIndex, questionRowCount } from '../question-flow.ts';
import type { QuestionFlowState } from '../question-flow.ts';
import { SENDING_TEXT, SELECTED_MARKER, joinHint } from '../select.tsx';
import { currentA11y } from './a11y.ts';
import { EditorView, editorViewRows } from './input-box.tsx';
import { OnSurface } from './on-surface.ts';
import { waitingCounter } from './prompt-panel.tsx';
import { borderOf, selectionOver, styleOf } from './theme.ts';
import { displayWidth, inertText, wrapText } from './wrap.ts';

const BORDER_ROWS = 2;
const BORDER_COLUMNS = 4;

export const questionHint = (
  multiSelect: boolean,
  mode: QuestionFlowState['mode'],
  rowCount: number,
  keys: KeyTable,
): string => {
  const move = [keys.keyHint('select.up'), keys.keyHint('select.down')].filter((k) => k !== '').join('/');
  const decide = keys.keyHint('select.decide');
  const esc = keys.keyHint('select.escape');
  const interrupt = keys.keyHint('select.interrupt');
  if (mode === 'other') {
    return joinHint([
      ...(decide === '' ? [] : [`${decide} to confirm`]),
      ...(esc === '' ? [] : [`${esc}: back`]),
      ...(interrupt === '' ? [] : [`${interrupt}: cancel the run`]),
    ]);
  }
  const digits = rowCount > 1 ? `1-${rowCount}` : '1';
  if (multiSelect) {
    return joinHint([
      `space or ${digits} to toggle`,
      ...(decide === '' ? [] : [`${decide} to confirm`]),
      ...(move === '' ? [] : [`${move} to move`]),
      ...(esc === '' ? [] : [`${esc}: cancel`]),
      ...(interrupt === '' ? [] : [`${interrupt}: cancel the run`]),
    ]);
  }
  const choose = `${digits}${decide === '' ? '' : ` or ${decide}`} to choose`;
  return joinHint([
    choose,
    ...(move === '' ? [] : [`${move} to move`]),
    ...(esc === '' ? [] : [`${esc}: cancel`]),
    ...(interrupt === '' ? [] : [`${interrupt}: cancel the run`]),
  ]);
};

type OptionBlock = {
  readonly index: number;
  readonly selected: boolean;
  readonly labelLines: readonly string[];
  readonly descriptionLines: readonly string[];
  readonly topRow: number;
  readonly bottomRow: number;
};

type QuestionPanelLayout = {
  readonly headerLines: readonly string[];
  readonly questionLines: readonly string[];
  readonly selectedLines: readonly string[];
  readonly optionBlocks: readonly OptionBlock[];
  readonly errorLines: readonly string[];
  readonly footerLines: readonly string[];
  readonly boxRows: number;
};

const wrapLines = (text: string, width: number, first = '', rest = ''): string[] =>
  wrapText(text, width, { first, rest, links: false }).map((row) => row.text);

export const layoutQuestionPanel = ({
  state,
  columns,
  waiting,
  keys,
  submitted,
  screenReader,
}: {
  state: QuestionFlowState;
  columns: number;
  waiting: number;
  keys: KeyTable;
  submitted: boolean;
  screenReader: boolean;
}): QuestionPanelLayout => {
  const q = currentQuestion(state);
  const inner = Math.max(1, columns - (screenReader ? 0 : BORDER_COLUMNS));
  const rowCount = questionRowCount(q);
  const otherIdx = otherRowIndex(q);

  const counter = state.questions.length > 1 ? ` (${state.index + 1}/${state.questions.length})` : '';
  const headerLines = wrapLines(inertText(`${q.meta.header}${counter}${waitingCounter(waiting)}`), inner);
  const questionLines = wrapLines(inertText(q.question), inner);

  const otherLabel = q.meta.otherLabel ?? OTHER_OPTION_LABEL;
  const labelOf = (index: number): string => {
    if (index < otherIdx) return q.meta.options[index]!.label;
    return q.meta.multiSelect && state.checked.includes(otherIdx) && state.otherText.trim() !== ''
      ? `${otherLabel}: ${state.otherText.trim()}`
      : otherLabel;
  };

  const selectedLabel = labelOf(state.cursor);
  const selectedLines = screenReader ? wrapLines(inertText(`selected: ${selectedLabel}`), inner) : [];

  let rowOffset = (screenReader ? 0 : 1) + headerLines.length + questionLines.length + selectedLines.length;
  const optionBlocks: OptionBlock[] = [];

  for (let index = 0; index < rowCount; index += 1) {
    const selected = index === state.cursor;
    const isChecked = state.checked.includes(index);
    const pointer = screenReader ? '' : `${selected ? SELECTED_MARKER : ' '} `;
    const checkbox = q.meta.multiSelect ? `${isChecked ? '[x]' : '[ ]'} ` : '';
    const prefix = `${pointer}${checkbox}${index + 1}. `;
    const prefixCols = displayWidth(prefix);
    const labelText = inertText(labelOf(index));
    const restIndent = prefixCols < inner ? ' '.repeat(prefixCols) : '';
    const labelFirst = prefixCols < inner ? prefix : '';
    const labelLines =
      labelFirst === ''
        ? wrapLines(`${prefix}${labelText}`, inner)
        : wrapLines(labelText, inner, labelFirst, restIndent);

    const descRaw = index < otherIdx ? q.meta.options[index]!.description : undefined;
    const descIndentCols = Math.min(prefixCols + 2, Math.max(0, inner - 1));
    const descIndent = ' '.repeat(descIndentCols);
    const descriptionLines =
      descRaw === undefined ? [] : wrapLines(inertText(descRaw), inner, descIndent, descIndent);

    const topRow = rowOffset;
    const blockHeight = labelLines.length + descriptionLines.length;
    rowOffset += blockHeight;
    optionBlocks.push({
      index,
      selected,
      labelLines,
      descriptionLines,
      topRow,
      bottomRow: rowOffset - 1,
    });
  }

  const errorLines = state.error === undefined ? [] : wrapLines(inertText(state.error), inner);
  const footerText = submitted ? SENDING_TEXT : questionHint(q.meta.multiSelect, state.mode, rowCount, keys);
  const footerLines = wrapLines(inertText(footerText), inner);

  const contentRows =
    headerLines.length +
    questionLines.length +
    selectedLines.length +
    optionBlocks.reduce((sum, block) => sum + block.labelLines.length + block.descriptionLines.length, 0) +
    errorLines.length +
    footerLines.length;
  const boxRows = (screenReader ? 0 : BORDER_ROWS) + contentRows;

  return { headerLines, questionLines, selectedLines, optionBlocks, errorLines, footerLines, boxRows };
};

export const questionPanelRows = ({
  state,
  editor,
  columns,
  waiting,
  keys,
  submitted,
  screenReader = currentA11y().screenReader,
}: {
  state: QuestionFlowState;
  editor: EditorState;
  columns: number;
  waiting: number;
  keys: KeyTable;
  submitted: boolean;
  screenReader?: boolean;
}): number => {
  const layout = layoutQuestionPanel({ state, columns, waiting, keys, submitted, screenReader });
  return layout.boxRows + (state.mode === 'other' ? editorViewRows(editor, columns, undefined, false, !screenReader) : 0);
};

export const questionRowAt = ({
  state,
  columns,
  waiting,
  keys,
  submitted,
  row,
  screenReader = currentA11y().screenReader,
}: {
  state: QuestionFlowState;
  columns: number;
  waiting: number;
  keys: KeyTable;
  submitted: boolean;
  row: number;
  screenReader?: boolean;
}): number | undefined => {
  if (state.mode !== 'choose') return undefined;
  const layout = layoutQuestionPanel({ state, columns, waiting, keys, submitted, screenReader });
  return layout.optionBlocks.find((block) => row >= block.topRow && row <= block.bottomRow)?.index;
};

export function UserQuestionPanel({
  state,
  editor,
  columns,
  waiting,
  keys,
  submitted,
}: {
  state: QuestionFlowState;
  editor: EditorState;
  columns: number;
  waiting: number;
  keys: KeyTable;
  submitted: boolean;
}) {
  const { screenReader } = currentA11y();
  const surface = useContext(OnSurface);
  const layout = layoutQuestionPanel({ state, columns, waiting, keys, submitted, screenReader });
  return (
    <Box flexDirection="column">
      <Box flexDirection="column" {...(screenReader ? {} : { borderStyle: 'round' as const, ...borderOf('border'), paddingX: 1 })}>
        {layout.headerLines.map((line, i) => (
          <Text key={`h-${i}`} bold wrap="truncate">
            {line === '' ? ' ' : line}
          </Text>
        ))}
        {layout.questionLines.map((line, i) => (
          <Text key={`q-${i}`} wrap="truncate">
            {line === '' ? ' ' : line}
          </Text>
        ))}
        {layout.selectedLines.map((line, i) => (
          <Text key={`s-${i}`} wrap="truncate">
            {line === '' ? ' ' : line}
          </Text>
        ))}
        {layout.optionBlocks.map((block) => {
          const highlight = block.selected && !screenReader ? selectionOver(surface) : {};
          return (
            <Box key={`o-${block.index}`} flexDirection="column">
              {block.labelLines.map((line, i) => (
                <Text key={`ol-${i}`} wrap="truncate" {...highlight}>
                  {line === '' ? ' ' : line}
                </Text>
              ))}
              {block.descriptionLines.map((line, i) => (
                <Text key={`od-${i}`} dimColor wrap="truncate">
                  {line === '' ? ' ' : line}
                </Text>
              ))}
            </Box>
          );
        })}
        {layout.errorLines.map((line, i) => (
          <Text key={`e-${i}`} wrap="truncate" {...styleOf(['error'])}>
            {line === '' ? ' ' : line}
          </Text>
        ))}
        {layout.footerLines.map((line, i) => (
          <Text key={`f-${i}`} dimColor wrap="truncate">
            {line === '' ? ' ' : line}
          </Text>
        ))}
      </Box>
      {state.mode === 'other' ? (
        <EditorView editor={editor} columns={columns} rows={undefined} hidden={false} framed={!screenReader} />
      ) : null}
    </Box>
  );
}
