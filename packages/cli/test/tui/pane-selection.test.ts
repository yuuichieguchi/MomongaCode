import { describe, expect, it } from 'vitest';
import type { Emulator, EmulatorCell, EmulatorLine } from '@momonga/terminal';
import { paneLineSelection, paneSelectedRange, selectionAfterTrim, paneSelectionText, paneWordSelection, samePanePoint } from '../../src/tui/screen/pane-selection.ts';
import type { PaneSelection } from '../../src/tui/screen/pane-selection.ts';
import { createClickCounter } from '../../src/tui/screen/selection.ts';
import { DOUBLE_CLICK_MS } from '../../src/tui/screen/constants.ts';

const COLS = 10;

const PLAIN: EmulatorCell = { chars: '', width: 1, fg: { mode: 'default' }, bg: { mode: 'default' }, bold: false, dim: false, italic: false, underline: false, strikethrough: false, inverse: false, invisible: false, blink: false, overline: false, link: undefined };

const rowOf = (text: string, wrapped = false): EmulatorLine => {
  const cells: EmulatorCell[] = [];
  for (const character of text) {
    const wide = /[\u4e00-\u9fff]/u.test(character);
    cells.push({ ...PLAIN, chars: character === ' ' ? '' : character, width: wide ? 2 : 1 });
    if (wide) cells.push({ ...PLAIN, width: 0 });
  }
  while (cells.length < COLS) cells.push(PLAIN);
  return { wrapped, cells };
};

const screenOf = (rows: readonly EmulatorLine[]): Pick<Emulator, 'line' | 'lineCount'> => ({ line: (index) => rows[index], lineCount: () => rows.length });

const SCREEN = screenOf([rowOf('history 1'), rowOf('hello worl'), rowOf('d again', true), rowOf('trail   '), rowOf('中文 text'), rowOf('')]);

const selection = (anchor: [number, number], head: [number, number]): PaneSelection => ({ anchor: { line: anchor[0], col: anchor[1] }, head: { line: head[0], col: head[1] } });

describe('the selection of the pane: cell-anchored, by absolute buffer line', () => {
  it('gives the selected columns of each line, inclusive, in either direction', () => {
    const forward = selection([1, 3], [3, 2]);
    const backward = selection([3, 2], [1, 3]);
    for (const chosen of [forward, backward]) {
      expect(paneSelectedRange(chosen, 0, COLS)).toBeUndefined();
      expect(paneSelectedRange(chosen, 1, COLS)).toEqual([3, COLS - 1]);
      expect(paneSelectedRange(chosen, 2, COLS)).toEqual([0, COLS - 1]);
      expect(paneSelectedRange(chosen, 3, COLS)).toEqual([0, 2]);
      expect(paneSelectedRange(chosen, 4, COLS)).toBeUndefined();
    }
    expect(paneSelectedRange(selection([2, 6], [2, 1]), 2, COLS)).toEqual([1, 6]);
  });

  it('joins a soft-wrapped line with no newline and hard lines with one, and trims trailing spaces of a line', () => {
    expect(paneSelectionText(SCREEN, selection([1, 0], [3, COLS - 1]), 1000)).toEqual({ complete: true, text: 'hello world again\ntrail', bytes: 23 });
  });

  it('copies history lines and part of a line', () => {
    expect(paneSelectionText(SCREEN, selection([0, 0], [1, 4]), 1000)).toEqual({ complete: true, text: 'history 1\nhello', bytes: 15 });
    expect(paneSelectionText(SCREEN, selection([3, 2], [3, 0]), 1000)).toEqual({ complete: true, text: 'tra', bytes: 3 });
  });

  it('keeps the spaces inside a selection that does not reach the end of its line', () => {
    expect(paneSelectionText(SCREEN, selection([3, 0], [3, 6]), 1000)).toEqual({ complete: true, text: 'trail  ', bytes: 7 });
  });

  it('copies a wide character once', () => {
    expect(paneSelectionText(SCREEN, selection([4, 0], [4, 3]), 1000)).toEqual({ complete: true, text: '中文', bytes: 6 });
  });

  it('stops before the line that passes maxBytes and says the text is not complete', () => {
    expect(paneSelectionText(SCREEN, selection([0, 0], [3, COLS - 1]), 12)).toEqual({ complete: false, text: 'history 1', bytes: 20 });
  });

  it('selects the word under a cell by Intl.Segmenter word granularity', () => {
    expect(paneWordSelection(SCREEN, { line: 1, col: 1 })).toEqual(selection([1, 0], [1, 4]));
    expect(paneWordSelection(SCREEN, { line: 1, col: 7 })).toEqual(selection([1, 6], [1, 9]));
    expect(paneWordSelection(SCREEN, { line: 4, col: 1 })).toEqual(paneWordSelection(SCREEN, { line: 4, col: 0 }));
    expect(paneWordSelection(SCREEN, { line: 4, col: 6 })).toEqual(selection([4, 5], [4, 8]));
  });

  it('selects the logical line over soft-wrapped lines', () => {
    expect(paneLineSelection(SCREEN, { line: 2, col: 3 })).toEqual(selection([1, 0], [2, COLS - 1]));
    expect(paneLineSelection(SCREEN, { line: 1, col: 3 })).toEqual(selection([1, 0], [2, COLS - 1]));
    expect(paneLineSelection(SCREEN, { line: 3, col: 0 })).toEqual(selection([3, 0], [3, COLS - 1]));
  });

  it('counts clicks on one cell with the click counter of the transcript', () => {
    let now = 0;
    const count = createClickCounter(() => now, samePanePoint);
    expect(count({ line: 3, col: 1 })).toBe(1);
    now += DOUBLE_CLICK_MS;
    expect(count({ line: 3, col: 1 })).toBe(2);
    now += 1;
    expect(count({ line: 3, col: 1 })).toBe(3);
    now += 1;
    expect(count({ line: 4, col: 1 })).toBe(1);
  });
});

describe('selectionAfterTrim: xterm.js 5.5.0 SelectionModel.handleTrim', () => {
  it('lowers the lines of both ends by the lines dropped, columns unchanged', () => {
    expect(selectionAfterTrim(selection([5, 3], [7, 2]), 2)).toEqual(selection([3, 3], [5, 2]));
  });

  it('sets the anchor to line 0 with its column when only the anchor left the buffer', () => {
    expect(selectionAfterTrim(selection([1, 4], [6, 2]), 3)).toEqual(selection([0, 4], [3, 2]));
  });

  it('clears the selection when the head left the buffer, also when the anchor is still in it', () => {
    expect(selectionAfterTrim(selection([1, 4], [2, 2]), 3)).toBeUndefined();
    expect(selectionAfterTrim(selection([9, 4], [2, 2]), 3)).toBeUndefined();
  });

  it('keeps a head on line 0', () => {
    expect(selectionAfterTrim(selection([0, 1], [3, 2]), 3)).toEqual(selection([0, 1], [0, 2]));
  });

  it('changes nothing for 0 lines', () => {
    const kept = selection([2, 1], [4, 5]);
    expect(selectionAfterTrim(kept, 0)).toEqual(kept);
  });

  it('treats a selection in progress, whose head is before its anchor, the same way', () => {
    expect(selectionAfterTrim(selection([8, 0], [4, 6]), 2)).toEqual(selection([6, 0], [2, 6]));
    expect(selectionAfterTrim(selection([4, 6], [1, 0]), 2)).toBeUndefined();
  });
});
