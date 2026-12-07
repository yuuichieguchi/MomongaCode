import { describe, expect, it } from 'vitest';
import { extractSelection } from '../../src/tui/screen/selection.ts';
import type { Selection } from '../../src/tui/screen/selection.ts';
import { createTranscriptStore } from '../../src/tui/screen/store.ts';
import type { ViewSource } from '../../src/tui/screen/viewport.ts';
import type { FillName } from '../../src/tui/screen/theme.ts';
import type { Row } from '../../src/tui/screen/wrap.ts';
import { appendEntry } from '../../src/tui/transcript.ts';

const CAP = 1024 * 1024;

const edge = (from: number, to: number, surface: FillName): Row => ({ text: '', spans: [], wrapped: false, prefixCols: 0, kind: 'edge', fills: [{ surface, from, to }] });

const filled = (gutter: string, text: string, from: number, to: number, surface: FillName, wrapped = false): Row => ({ text: `${gutter}${text}`, spans: [], wrapped, prefixCols: gutter.length, fills: [{ surface, from, to }] });

const sourceOfRows = (entries: readonly (readonly Row[])[]) => {
  const store = createTranscriptStore();
  for (let index = 0; index < entries.length; index += 1) appendEntry(store, { kind: 'user', text: `entry ${index}` });
  const rowsById = new Map(entries.map((rows, index) => [store.at(index).id, rows as readonly Row[]]));
  const source: ViewSource = {
    count: () => store.count(),
    at: (index) => store.at(index),
    indexOfId: (id) => store.indexOfId(id),
    rowsOf: (entry) => rowsById.get(entry.id) ?? [],
    parsed: () => true,
    finalRows: (entry) => (rowsById.get(entry.id) ?? []).length,
    parseOf: () => undefined,
  };
  return { store, source };
};

const all = (store: ReturnType<typeof createTranscriptStore>, lastEntry: number): Selection => ({ anchor: { entryId: store.at(0).id, rowIndex: 0, col: 0 }, head: { entryId: store.at(lastEntry).id, rowIndex: 99, col: 999 } });

const BUBBLE_GUTTER = ' '.repeat(87);

describe('selection and copy over filled surfaces', () => {
  it('copies the text of a bubble without its edge rows, its gutter or its fill padding', () => {
    const { store, source } = sourceOfRows([[edge(85, 100, 'surface.user'), filled(BUBBLE_GUTTER, 'hello there', 85, 100, 'surface.user'), filled(BUBBLE_GUTTER, 'second', 85, 100, 'surface.user'), edge(85, 100, 'surface.user')]]);
    expect(extractSelection(source, all(store, 0), CAP)).toEqual({ text: 'hello there\nsecond', bytes: 18, complete: true });
  });

  it('copies two bubbles in a row as two lines, with no blank line for the edges between them', () => {
    const bubble = (text: string) => [edge(85, 100, 'surface.user'), filled(BUBBLE_GUTTER, text, 85, 100, 'surface.user'), edge(85, 100, 'surface.user')];
    const { store, source } = sourceOfRows([bubble('first'), bubble('second')]);
    expect(extractSelection(source, all(store, 1), CAP).text).toBe('first\nsecond');
  });

  it('starts a selection anchored on an edge row at the first text row', () => {
    const { store, source } = sourceOfRows([
      [edge(85, 100, 'surface.user'), filled(BUBBLE_GUTTER, 'hello', 85, 100, 'surface.user'), edge(85, 100, 'surface.user')],
      [{ text: 'Read file.ts', spans: [], wrapped: false, prefixCols: 0 }],
    ]);
    const selection: Selection = { anchor: { entryId: store.at(0).id, rowIndex: 2, col: 90 }, head: { entryId: store.at(1).id, rowIndex: 0, col: 999 } };
    expect(extractSelection(source, selection, CAP).text).toBe('Read file.ts');
  });

  it('joins the soft-wrapped rows of a bubble and leaves the tool tree prefix out', () => {
    const { store, source } = sourceOfRows([
      [edge(80, 100, 'surface.user'), filled(BUBBLE_GUTTER, 'alpha beta ', 80, 100, 'surface.user'), filled(BUBBLE_GUTTER, 'gamma', 80, 100, 'surface.user', true), edge(80, 100, 'surface.user')],
      [{ text: '✓ Bash ls', spans: [], wrapped: false, prefixCols: 0 }, { text: '  ⎿ a.txt', spans: [], wrapped: false, prefixCols: 4 }, { text: '    b.txt', spans: [], wrapped: false, prefixCols: 4 }],
    ]);
    expect(extractSelection(source, all(store, 1), CAP).text).toBe('alpha beta gamma\n✓ Bash ls\na.txt\nb.txt');
  });

  it('copies a diff row drawn with only its diff fill starting after the tree prefix, without the tree prefix', () => {
    const diffRow: Row = { text: '    10 +changed10', spans: [[4, 17, 'diff.added']], wrapped: false, prefixCols: 4, fills: [{ surface: 'fill.added', from: 4, to: 100 }] };
    const { store, source } = sourceOfRows([[{ text: '  ⎿ • Edited src/a.ts (+1 -1)', spans: [[0, 4, 'dim']], wrapped: false, prefixCols: 4 }, diffRow]]);
    expect(extractSelection(source, all(store, 0), CAP).text).toBe('• Edited src/a.ts (+1 -1)\n10 +changed10');
    expect(diffRow.fills).toEqual([{ surface: 'fill.added', from: 4, to: 100 }]);
  });
});
