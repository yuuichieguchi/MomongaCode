import { describe, expect, it } from 'vitest';
import { applyAction, applyKeyEvent, clearSelection, cutSelection, emptyEditor, enterOf, hasSelection, insertPaste, insertSpan, insertText, lineRangeAt, placeCaret, selectAll, selectRange, selectedText, selectionOf, wordRangeAt } from '../src/tui/editor.ts';
import type { EditorAction, EditorState } from '../src/tui/editor.ts';
import { DEFAULT_KEY_TABLE } from '../src/tui/keys/table.ts';
import type { KeyEvent } from '../src/tui/terminal/events.ts';

const typed = (text: string): EditorState => insertText(emptyEditor(), text);

const act = (state: EditorState, ...actions: EditorAction[]): EditorState => actions.reduce(applyAction, state);

const five = 'a\nb\nc\nd\ne';
const LABEL = '[Pasted text #1 +5 lines]';

const plain = { ctrl: false, alt: false, shift: false, super: false, hyper: false, meta: false };
const text = (value: string): KeyEvent => ({ type: 'key', text: value, ...plain });

describe('the selection of the input', () => {
  it('has none in an empty editor and covers everything after select all', () => {
    expect(hasSelection(selectAll(emptyEditor()))).toBe(false);
    const state = selectAll(typed('hello world'));
    expect(selectionOf(state)).toEqual({ start: 0, end: 11 });
    expect(selectedText(state)).toBe('hello world');
  });

  it('orders the ends whichever way the selection was made', () => {
    const state = selectRange(typed('hello world'), 8, 2);
    expect(selectionOf(state)).toEqual({ start: 2, end: 8 });
    expect(state.cursor).toBe(2);
    expect(selectedText(state)).toBe('llo wo');
  });

  it('is cleared by moving the caret, and by clearSelection', () => {
    const selected = selectAll(typed('abc'));
    expect(hasSelection(placeCaret(selected, 1))).toBe(false);
    expect(hasSelection(clearSelection(selected))).toBe(false);
    expect(clearSelection(typed('abc'))).toEqual(typed('abc'));
  });

  it('extends a character, a word, a line end and a line start at a time', () => {
    const word = typed('hello world');
    expect(selectionOf(act(word, 'editor.selectLeft'))).toEqual({ start: 10, end: 11 });
    expect(selectionOf(act(word, 'editor.selectLeft', 'editor.selectLeft', 'editor.selectRight'))).toEqual({ start: 10, end: 11 });
    expect(selectionOf(act(word, 'editor.selectWordLeft'))).toEqual({ start: 6, end: 11 });
    expect(selectionOf(act(placeCaret(word, 0), 'editor.selectWordRight'))).toEqual({ start: 0, end: 5 });
    const lines = typed('ab\ncd');
    expect(selectionOf(act(lines, 'editor.selectLineStart'))).toEqual({ start: 3, end: 5 });
    expect(selectionOf(act(placeCaret(lines, 3), 'editor.selectLineEnd'))).toEqual({ start: 3, end: 5 });
  });

  it('extends a line up and down, and to the ends of the text on the first and the last line', () => {
    const lines = placeCaret(typed('ab\ncd'), 1);
    expect(selectionOf(act(lines, 'editor.selectDown'))).toEqual({ start: 1, end: 4 });
    expect(selectionOf(act(placeCaret(lines, 4), 'editor.selectUp'))).toEqual({ start: 1, end: 4 });
    expect(selectionOf(act(lines, 'editor.selectUp'))).toEqual({ start: 0, end: 1 });
    expect(selectionOf(act(placeCaret(lines, 4), 'editor.selectDown'))).toEqual({ start: 4, end: 5 });
  });

  it('selects everything with the select-all action', () => {
    expect(selectionOf(act(typed('abc'), 'editor.selectAll'))).toEqual({ start: 0, end: 3 });
  });
});

describe('replacing the selection', () => {
  it('replaces it with typed text, and one undo brings the text back', () => {
    const selected = act(typed('hello world'), 'editor.selectWordLeft');
    const replaced = insertText(selected, 'there');
    expect(replaced.text).toBe('hello there');
    expect(replaced.cursor).toBe(11);
    expect(hasSelection(replaced)).toBe(false);
    expect(act(replaced, 'editor.undo').text).toBe('hello world');
  });

  it('keeps typing after a replacement as one undo step', () => {
    const replaced = insertText(insertText(act(typed('hello world'), 'editor.selectWordLeft'), 'a'), 'b');
    expect(replaced.text).toBe('hello ab');
    expect(act(replaced, 'editor.undo').text).toBe('hello world');
  });

  it('replaces a selection with a short paste, an image span, or a newline, and one undo brings it back', () => {
    const allReplaced = insertPaste(selectAll(typed('hello')), 'xy');
    expect(allReplaced.text).toBe('xy');
    expect(allReplaced.cursor).toBe(2);
    expect(hasSelection(allReplaced)).toBe(false);
    expect(act(allReplaced, 'editor.undo').text).toBe('hello');
    const shifted = insertPaste(act(typed('hello world'), 'editor.selectLeft', 'editor.selectLeft', 'editor.selectLeft'), '123');
    expect(shifted.text).toBe('hello wo123');
    expect(shifted.cursor).toBe(11);
    const headReplaced = insertPaste(selectRange(typed('hello world'), 0, 5), 'hi');
    expect(headReplaced.text).toBe('hi world');
    expect(headReplaced.cursor).toBe(2);
    for (const selected of [selectRange(typed('hello world'), 0, 5), selectRange(typed('hello world'), 5, 0)]) {
      const withImage = insertSpan(selected, '[Image #1]');
      expect(withImage.text).toBe('[Image #1] world');
      expect(withImage.pastes).toEqual([{ start: 0, label: '[Image #1]', text: '[Image #1]' }]);
      expect(withImage.cursor).toBe('[Image #1]'.length);
      expect(hasSelection(withImage)).toBe(false);
    }
    const baseWithSpan = typed('see ');
    const spanAdded = insertSpan(baseWithSpan, '[Image #1]');
    const replacedSpan = insertSpan(selectAll(spanAdded), '[Image #2]');
    expect(replacedSpan.text).toBe('[Image #2]');
    expect(replacedSpan.pastes).toEqual([{ start: 0, label: '[Image #2]', text: '[Image #2]' }]);
    expect(act(act(typed('abcd'), 'editor.selectLeft', 'editor.selectLeft'), 'prompt.newline').text).toBe('ab\n');
  });

  it('replaces a selection with a collapsed paste whichever way it was made, and puts the span where the selection began', () => {
    const base = typed('abc def');
    for (const selected of [selectRange(base, 4, 7), selectRange(base, 7, 4)]) {
      const after = insertPaste(selected, five);
      expect(after.text).toBe(`abc ${LABEL}`);
      expect(after.pastes).toEqual([{ start: 4, label: LABEL, text: five }]);
      expect(after.cursor).toBe(4 + LABEL.length);
      expect(hasSelection(after)).toBe(false);
      expect(act(after, 'editor.undo').text).toBe('abc def');
    }
  });

  it('keeps the spans before the selection and drops the ones inside it', () => {
    const first = insertPaste(typed('x '), five);
    const withTail = insertText(first, ' tail');
    const dropped = insertText(selectRange(withTail, 0, withTail.text.length), 'z');
    expect(dropped.text).toBe('z');
    expect(dropped.pastes).toEqual([]);
    const kept = insertText(selectRange(withTail, first.text.length, withTail.text.length), '!');
    expect(kept.text).toBe(`x ${LABEL}!`);
    expect(kept.pastes).toEqual([{ start: 2, label: LABEL, text: five }]);
  });

  it('replaces it with the text last deleted', () => {
    const state = { ...typed('xyz'), killed: 'K' };
    expect(act(selectAll(state), 'editor.yank').text).toBe('K');
  });

  it('is deleted by Backspace and by Delete', () => {
    const selected = act(typed('hello world'), 'editor.selectWordLeft');
    expect(act(selected, 'editor.deleteBefore').text).toBe('hello ');
    expect(act(selected, 'editor.deleteAfter').text).toBe('hello ');
  });

  it('is replaced by a typed key through the key table', () => {
    const outcome = applyKeyEvent(act(typed('hello world'), 'editor.selectWordLeft'), text('x'), DEFAULT_KEY_TABLE);
    expect(outcome.state.text).toBe('hello x');
  });

  it('collapses to its start on left and to its end on right, and its start or end on up and down', () => {
    const selected = selectRange(typed('ab\ncdef'), 4, 6);
    expect(act(selected, 'editor.left').cursor).toBe(4);
    expect(hasSelection(act(selected, 'editor.left'))).toBe(false);
    expect(act(selected, 'editor.right').cursor).toBe(6);
    expect(act(selected, 'editor.up').cursor).toBe(1);
    expect(act(selectRange(typed('abcd\nef'), 1, 3), 'editor.down').cursor).toBe(7);
  });

  it('is submitted with the line continuation inside it instead of making a new line', () => {
    const state = selectRange(typed('ab\\'), 0, 3);
    expect(enterOf(state).kind).toBe('submit');
    expect(enterOf(placeCaret(typed('ab\\'), 3)).kind).toBe('newline');
  });
});

describe('the selected text and the cut', () => {
  it('expands a collapsed paste in the selected text and the cut', () => {
    const state = selectAll(insertPaste(typed('x '), five));
    expect(selectedText(state)).toBe(`x ${five}`);
    const cut = cutSelection(state);
    expect(cut.text).toBe(`x ${five}`);
    expect(cut.state.text).toBe('');
    expect(cut.state.pastes).toEqual([]);
    expect(cut.state.killed).toBe(`x ${five}`);
    expect(act(cut.state, 'editor.undo').text).toBe(`x ${LABEL}`);
  });

  it('cuts nothing without a selection', () => {
    const state = typed('abc');
    expect(cutSelection(state)).toEqual({ state, text: '' });
  });

  it('never splits a collapsed paste when the selection ends inside it', () => {
    const state = insertPaste(typed('x '), five);
    const inside = selectRange(state, 0, 10);
    expect(selectionOf(inside)).toEqual({ start: 0, end: 2 + LABEL.length });
    expect(hasSelection(selectRange(state, 5, 5))).toBe(false);
    expect(selectionOf(selectRange(state, 5, 30))).toEqual({ start: 2, end: state.text.length });
  });
});

describe('the word and the line under a click', () => {
  it('finds the word, the run of spaces, and the last word at the end of the text', () => {
    const state = typed('foo bar');
    expect(wordRangeAt(state, 5)).toEqual({ start: 4, end: 7 });
    expect(wordRangeAt(state, 3)).toEqual({ start: 3, end: 4 });
    expect(wordRangeAt(state, 7)).toEqual({ start: 4, end: 7 });
    expect(wordRangeAt(emptyEditor(), 0)).toEqual({ start: 0, end: 0 });
  });

  it('takes a whole collapsed paste for the word inside it', () => {
    const state = insertPaste(typed('x '), five);
    expect(wordRangeAt(state, 6)).toEqual({ start: 2, end: 2 + LABEL.length });
  });

  it('finds the line, without its line break', () => {
    const state = typed('ab\ncd');
    expect(lineRangeAt(state, 4)).toEqual({ start: 3, end: 5 });
    expect(lineRangeAt(state, 0)).toEqual({ start: 0, end: 2 });
    expect(lineRangeAt(state, 2)).toEqual({ start: 0, end: 2 });
  });
});
