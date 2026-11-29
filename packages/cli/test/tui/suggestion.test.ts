import { describe, expect, it } from 'vitest';
import { PERMISSION_MODES } from '@momonga/protocol';
import { forEachSeed, seedsFrom } from '@momonga/testkit';
import { emptyEditor, insertText } from '../../src/tui/editor.ts';
import type { EditorState } from '../../src/tui/editor.ts';
import { ghostCells } from '../../src/tui/screen/input-box.tsx';
import { displayWidth, inertText, segmentsOf } from '../../src/tui/screen/wrap.ts';
import { acceptOf, ghostOf, suggestionAskOf } from '../../src/tui/suggestion.ts';
import type { SuggestionAskFacts } from '../../src/tui/suggestion.ts';

const editorWith = (text: string, cursor = text.length): EditorState => ({ ...insertText(emptyEditor(), text), cursor });

const PIECES = ['r', 'run', ' ', 'the', 'テスト', '実行', '👍', 'é', 'é', '中文', 'x'];

describe('ghostOf', () => {
  it.each([
    ['run the tests', '', 0, 'run the tests'],
    ['run the tests', 'run', 3, ' the tests'],
    ['run the tests', 'run the test', 12, 's'],
    ['テストを実行して', '', 0, 'テストを実行して'],
    ['テストを実行して', 'テスト', 3, 'を実行して'],
    ['👍 ship it', '👍', 2, ' ship it'],
  ])('shows the remainder of %j after %j with the caret at %i: %j', (suggestion, text, cursor, remainder) => {
    expect(ghostOf(suggestion, text, cursor)).toBe(remainder);
  });

  it.each([
    ['run the tests', 'run the tests', 13, 'the text is the whole suggestion'],
    ['run the tests', 'rum', 3, 'the text does not match the start'],
    ['run the tests', 'Run', 3, 'the case differs'],
    ['run the tests', 'run', 2, 'the caret is not at the end'],
    ['run the tests', 'run', 0, 'the caret is at the start of a non-empty text'],
    ['run the tests', 'run the tests now', 17, 'the text is longer than the suggestion'],
    ['テストを実行して', 'テストお', 4, 'a Japanese text that differs'],
    ['', '', 0, 'the suggestion is empty'],
  ])('shows nothing for %j after %j with the caret at %i (%s)', (suggestion, text, cursor) => {
    expect(ghostOf(suggestion, text, cursor)).toBeUndefined();
  });

  it('shows the remainder exactly when the caret is at the end, the text starts the suggestion and something is left', async () => {
    await forEachSeed('ghostOf rule', seedsFrom(1, 300), (generator) => {
      const suggestion = Array.from({ length: generator.below(6) }, () => generator.pick(PIECES)).join('');
      const typed = generator.next() < 0.6 ? suggestion.slice(0, generator.below(suggestion.length + 1)) : Array.from({ length: generator.below(4) }, () => generator.pick(PIECES)).join('');
      const cursor = generator.next() < 0.7 ? typed.length : generator.below(typed.length + 1);
      const expected = cursor === typed.length && suggestion.startsWith(typed) && suggestion.length > typed.length ? suggestion.slice(typed.length) : undefined;
      expect(ghostOf(suggestion, typed, cursor)).toBe(expected);
      const ghost = ghostOf(suggestion, typed, cursor);
      if (ghost !== undefined) expect(typed + ghost).toBe(suggestion);
    });
  });
});

describe('acceptOf', () => {
  it('appends the remainder to an empty input and puts the caret at the end', () => {
    const accepted = acceptOf(emptyEditor(), 'run the tests');
    expect(accepted.text).toBe('run the tests');
    expect(accepted.cursor).toBe('run the tests'.length);
  });

  it('keeps what was typed and appends only the remainder', () => {
    const accepted = acceptOf(editorWith('run'), ' the tests');
    expect(accepted.text).toBe('run the tests');
    expect(accepted.cursor).toBe(13);
  });

  it('keeps a Japanese text that was typed', () => {
    const accepted = acceptOf(editorWith('テスト'), 'を実行して');
    expect(accepted.text).toBe('テストを実行して');
    expect(accepted.cursor).toBe('テストを実行して'.length);
  });

  it('never replaces the typed text, for any typed text and remainder', async () => {
    await forEachSeed('acceptOf keeps the typed text', seedsFrom(1, 300), (generator) => {
      const typed = Array.from({ length: generator.below(5) }, () => generator.pick(PIECES)).join('');
      const remainder = Array.from({ length: 1 + generator.below(5) }, () => generator.pick(PIECES)).join('');
      const editor = editorWith(typed);
      const accepted = acceptOf(editor, remainder);
      expect(accepted.text).toBe(editor.text + remainder);
      expect(accepted.text.startsWith(editor.text)).toBe(true);
      expect(accepted.cursor).toBe(accepted.text.length);
    });
  });
});

describe('ghostCells', () => {
  it.each([
    ['the tests', 80, 4, 'the tests'],
    ['the tests', 10, 4, 'the te'],
    ['the tests', 4, 4, ''],
    ['を実行して', 10, 4, 'を実行'],
    ['を実行して', 9, 4, 'を実'],
    ['👍👍👍', 7, 2, '👍👍'],
    ['aéb', 4, 2, 'aé'],
  ])('fits %j into a row of %i columns with the caret at column %i as %j', (remainder, columns, caretCol, cells) => {
    expect(ghostCells(remainder, columns, caretCol)).toBe(cells);
  });

  it('adds no mark when it cuts', () => {
    const cells = ghostCells('the tests are long', 10, 2);
    expect(cells).toBe('the test');
    expect(cells).not.toMatch(/[…→>]$/);
  });

  it('passes the remainder through inertText', () => {
    expect(ghostCells('a\tb', 80, 0)).toBe(inertText('a\tb'));
    expect(ghostCells('x\u001b[31my', 80, 0)).toBe(inertText('x\u001b[31my'));
    expect(ghostCells('x\u001b[31my', 80, 0)).not.toContain('\u001b');
  });

  it('is never wider than the cells left in the row and never cuts a grapheme', async () => {
    await forEachSeed('ghostCells width', seedsFrom(1, 300), (generator) => {
      const remainder = Array.from({ length: 1 + generator.below(8) }, () => generator.pick(PIECES)).join('');
      const columns = 1 + generator.below(30);
      const caretCol = generator.below(columns + 1);
      const cells = ghostCells(remainder, columns, caretCol);
      expect(displayWidth(cells)).toBeLessThanOrEqual(Math.max(0, columns - caretCol));
      const whole = segmentsOf(inertText(remainder)).map((piece) => piece.segment);
      const kept = segmentsOf(cells).map((piece) => piece.segment);
      expect(kept).toEqual(whole.slice(0, kept.length));
      const next = whole[kept.length];
      if (next !== undefined) expect(displayWidth(cells) + displayWidth(next)).toBeGreaterThan(columns - caretCol);
    });
  });
});

const ASKING: SuggestionAskFacts = {
  enabled: true,
  screenReader: false,
  runEnd: 'completed',
  compaction: false,
  draft: '',
  queued: 0,
  mode: 'manual',
};

describe('suggestionAskOf', () => {
  it('asks after a run that ended normally with the setting on and an empty draft', () => {
    expect(suggestionAskOf(ASKING)).toBe(true);
  });

  it.each(PERMISSION_MODES.filter((mode) => mode !== 'plan'))('asks in the mode %s', (mode) => {
    expect(suggestionAskOf({ ...ASKING, mode })).toBe(true);
  });

  it.each<[string, Partial<SuggestionAskFacts>]>([
    ['the setting is off', { enabled: false }],
    ['a screen reader is on', { screenReader: true }],
    ['the run failed', { runEnd: 'failed' }],
    ['the run was cancelled', { runEnd: 'cancelled' }],
    ['the run stopped', { runEnd: 'stopped' }],
    ['the run was a compaction', { compaction: true }],
    ['the draft is not empty', { draft: 'r' }],
    ['the draft is only a space', { draft: ' ' }],
    ['a message is queued', { queued: 1 }],
    ['the mode is plan', { mode: 'plan' }],
  ])('does not ask when %s', (_case, change) => {
    expect(suggestionAskOf({ ...ASKING, ...change })).toBe(false);
  });

  it('asks exactly when every fact allows it, over the whole table', () => {
    const runEnds = ['completed', 'failed', 'cancelled', 'stopped'] as const;
    for (const enabled of [true, false])
      for (const screenReader of [true, false])
        for (const runEnd of runEnds)
          for (const compaction of [true, false])
            for (const draft of ['', 'x'])
              for (const queued of [0, 2])
                for (const mode of PERMISSION_MODES) {
                  const facts: SuggestionAskFacts = { enabled, screenReader, runEnd, compaction, draft, queued, mode };
                  const expected = enabled && !screenReader && runEnd === 'completed' && !compaction && draft === '' && queued === 0 && mode !== 'plan';
                  expect(suggestionAskOf(facts), JSON.stringify(facts)).toBe(expected);
                }
  });
});
