import { describe, expect, it, vi } from 'vitest';
import { PROPERTY_TIMEOUT_MS } from '@momonga/testkit';
import { assistantTextRows } from '../../src/tui/screen/entry-rows.ts';
import { NO_FILE_LINKS } from '../../src/tui/screen/file-links.ts';
import { CODE_COPY_LABEL, MARKDOWN_UNIT_BYTES, NOTHING_SCANNED, START_OF_TEXT, extractCodeBlocks, markdownRowsWith, parseMarkdown } from '../../src/tui/screen/markdown.ts';
import { createRowCache, rowRenderersOf } from '../../src/tui/screen/row-cache.ts';
import { extractSelection } from '../../src/tui/screen/selection.ts';
import type { Selection } from '../../src/tui/screen/selection.ts';
import { createTranscriptStore } from '../../src/tui/screen/store.ts';
import type { ViewSource } from '../../src/tui/screen/viewport.ts';
import { displayWidth } from '../../src/tui/screen/wrap.ts';
import type { Row } from '../../src/tui/screen/wrap.ts';
import { appendEntry, foldEvent } from '../../src/tui/transcript.ts';
import { ROW_FACTS, eventOf, manualSchedule } from './screen-fakes.ts';

vi.setConfig({ testTimeout: PROPERTY_TIMEOUT_MS });

const CAP = 1024 * 1024;
const delta = (text: string) => eventOf({ type: 'agent.message.delta', attempt: 0, itemId: 'a', text });
const runEnded = eventOf({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' });

describe('extractCodeBlocks', () => {
  it('extracts fenced backtick and tilde blocks with and without languages, preserving tabs and normalizing CRLF', () => {
    const md = [
      'Before',
      '',
      '```bash title="run"',
      'echo "hello"',
      'npm test',
      '```',
      '',
      '~~~makefile',
      'all:\r',
      '\t@echo ok\r',
      '~~~',
      '',
      '    indented_only()',
    ].join('\n');
    expect(extractCodeBlocks(md)).toEqual([
      { language: 'bash', code: 'echo "hello"\nnpm test' },
      { language: 'makefile', code: 'all:\n\t@echo ok' },
    ]);
  });

  it('strips quote gutters, closes quote-terminated fences, skips empty blocks, and keeps unclosed settled blocks', () => {
    const md = [
      '> ```ts',
      '> const x = 1;',
      'After quote',
      '',
      '```ts',
      '```',
      '',
      '```',
      '```',
      '',
      '```sh',
      'ls -la',
    ].join('\n');
    expect(extractCodeBlocks(md)).toEqual([
      { language: 'ts', code: 'const x = 1;' },
      { language: 'sh', code: 'ls -la' },
    ]);
  });
});

describe('fenced code block background fill and [Copy] header', () => {
  it('adds rounded top/bottom edges, [Copy] header, and surface.card fill on fenced code blocks when enabled', () => {
    const rows = markdownRowsWith('```bash\nnpm run build\n```', 40, { tables: 'grid', files: NO_FILE_LINKS, filled: true, codeCopyButton: true });
    expect(rows).toHaveLength(4);
    const [topEdge, header, body, bottomEdge] = rows;
    expect(topEdge).toEqual({ text: '', spans: [], wrapped: false, prefixCols: 0, kind: 'edge', edge: 'top', fills: [{ surface: 'surface.card', from: 0, to: 40 }] });
    expect(header?.kind).toBe('label');
    expect(header?.text.endsWith(CODE_COPY_LABEL)).toBe(true);
    expect(header?.text.startsWith('  bash ')).toBe(true);
    expect(displayWidth(header?.text ?? '')).toBe(38);
    expect(header?.copyButton).toEqual({
      start: header?.text.indexOf(CODE_COPY_LABEL),
      end: (header?.text.indexOf(CODE_COPY_LABEL) ?? 0) + CODE_COPY_LABEL.length,
      text: 'npm run build',
    });
    expect(header?.fills).toEqual([{ surface: 'surface.card', from: 0, to: 40 }]);
    expect(body?.fills).toEqual([{ surface: 'surface.card', from: 0, to: 40 }]);
    expect(bottomEdge).toEqual({ text: '', spans: [], wrapped: false, prefixCols: 0, kind: 'edge', edge: 'bottom', fills: [{ surface: 'surface.card', from: 0, to: 40 }] });
  });

  it('adds rounded edges around filled blocks even when codeCopyButton is false and omits both when filled is false', () => {
    const filledNoBtn = markdownRowsWith('```\necho hi\n```', 30, { tables: 'grid', files: NO_FILE_LINKS, filled: true, codeCopyButton: false });
    expect(filledNoBtn).toHaveLength(3);
    expect(filledNoBtn[0]?.kind).toBe('edge');
    expect(filledNoBtn[0]?.edge).toBe('top');
    expect(filledNoBtn[1]?.text).toBe('  echo hi');
    expect(filledNoBtn[1]?.copyButton).toBeUndefined();
    expect(filledNoBtn[2]?.kind).toBe('edge');
    expect(filledNoBtn[2]?.edge).toBe('bottom');

    const withCopy = markdownRowsWith('```\necho 1\n```', 30, { tables: 'grid', files: NO_FILE_LINKS, filled: false, codeCopyButton: true });
    expect(withCopy).toHaveLength(2);
    expect(withCopy[0]?.kind).toBe('label');
    expect(withCopy[0]?.copyButton?.text).toBe('echo 1');
    expect(withCopy[0]?.fills).toBeUndefined();
    expect(withCopy[1]?.fills).toBeUndefined();

    const plain = markdownRowsWith('```\necho 1\n```', 30, { tables: 'grid', files: NO_FILE_LINKS, filled: false, codeCopyButton: false });
    expect(plain).toHaveLength(1);
    expect(plain[0]?.copyButton).toBeUndefined();
  });

  it('does not fill or add [Copy] to 4-space indented code blocks or orphan edges on empty anonymous blocks', () => {
    const rows = markdownRowsWith('```\n```\n\n    const indented = 1;', 40, { tables: 'grid', files: NO_FILE_LINKS, filled: true, codeCopyButton: true });
    expect(rows.some((row) => row.copyButton !== undefined)).toBe(false);
    expect(rows.some((row) => row.kind === 'edge')).toBe(false);
    const indented = rows.find((row) => row.text.includes('indented'));
    expect(indented?.fills).toBeUndefined();

    const labelledEmpty = markdownRowsWith('```ts\n```', 40, { tables: 'grid', files: NO_FILE_LINKS, filled: true, codeCopyButton: true });
    expect(labelledEmpty.map((row) => row.kind)).toEqual(['edge', 'label', 'edge']);
    expect(labelledEmpty[1]?.text).toBe('  ts');
    expect(labelledEmpty[1]?.copyButton).toBeUndefined();
  });

  it('shifts edges, fills, and copyButton after the quote gutter inside blockquotes and keeps trailing paragraph after quote-terminated fence', () => {
    const rows = markdownRowsWith('> ```ts\n> const a = 1;\nAfter quote', 40, { tables: 'grid', files: NO_FILE_LINKS, filled: true, codeCopyButton: true });
    const [topEdge, header, body, bottomEdge, after] = rows;
    expect(topEdge?.kind).toBe('edge');
    expect(topEdge?.edge).toBe('top');
    expect(topEdge?.text).toBe('│ ');
    expect(topEdge?.fills).toEqual([{ surface: 'surface.card', from: 2, to: 40 }]);
    expect(header?.text.startsWith('│   ts ')).toBe(true);
    expect(header?.copyButton).toBeDefined();
    expect(header?.text.slice(header.copyButton?.start, header.copyButton?.end)).toBe(CODE_COPY_LABEL);
    expect(header?.copyButton?.text).toBe('const a = 1;');
    expect(header?.fills).toEqual([{ surface: 'surface.card', from: 2, to: 40 }]);
    expect(body?.fills).toEqual([{ surface: 'surface.card', from: 2, to: 40 }]);
    expect(bottomEdge?.kind).toBe('edge');
    expect(bottomEdge?.edge).toBe('bottom');
    expect(bottomEdge?.text).toBe('│ ');
    expect(bottomEdge?.fills).toEqual([{ surface: 'surface.card', from: 2, to: 40 }]);
    expect(after?.text).toBe('After quote');
    expect(after?.fills).toBeUndefined();
  });

  it('truncates long language names at narrow widths, wraps body with right padding, hides [Copy] below width 6, and never exceeds width', () => {
    const narrow14 = markdownRowsWith('```typescript\nx\n```', 14, { tables: 'grid', files: NO_FILE_LINKS, filled: true, codeCopyButton: true });
    expect(narrow14[1]?.text).toBe('  ty… [Copy]');
    expect(displayWidth(narrow14[1]?.text ?? '')).toBeLessThanOrEqual(14);
    expect(narrow14[1]?.copyButton?.text).toBe('x');

    const wrapped = markdownRowsWith('```ts\nconst longVariableName = 123456;\n```', 20, { tables: 'grid', files: NO_FILE_LINKS, filled: true, codeCopyButton: true });
    for (const row of wrapped.slice(2, -1)) expect(displayWidth(row.text)).toBeLessThanOrEqual(18);

    const tight6 = markdownRowsWith('```ts\nx\n```', 6, { tables: 'grid', files: NO_FILE_LINKS, filled: true, codeCopyButton: true });
    expect(tight6[1]?.text).toBe('[Copy]');
    expect(tight6[1]?.copyButton).toEqual({ start: 0, end: 6, text: 'x' });

    const tooTight5 = markdownRowsWith('```ts\nx\n```', 5, { tables: 'grid', files: NO_FILE_LINKS, filled: true, codeCopyButton: true });
    expect(tooTight5[1]?.copyButton).toBeUndefined();
    for (const width of [4, 5, 6, 7, 8, 9, 10, 14]) {
      for (const row of markdownRowsWith('```typescript\nconsole.log(1)\n```', width, { tables: 'grid', files: NO_FILE_LINKS, filled: true, codeCopyButton: true })) {
        expect(displayWidth(row.text)).toBeLessThanOrEqual(width);
      }
    }
  });

  it('hides [Copy] while streaming an open fence and preserves finalRows monotonicity across every character split', () => {
    const facts = { ...ROW_FACTS, filled: true, codeCopyButton: true };
    const openParsed = parseMarkdown('```ts\nconst a = 1;\n', START_OF_TEXT, 40, {
      tables: 'grid',
      references: NOTHING_SCANNED.references,
      files: NO_FILE_LINKS,
      settled: false,
      unit: false,
      filled: true,
      codeCopyButton: true,
    });
    expect(openParsed.rows.some((row) => row.copyButton !== undefined)).toBe(false);

    const largeBody = Array.from({ length: Math.ceil((1.2 * MARKDOWN_UNIT_BYTES) / 14) }, () => 'const a = 1;').join('\n');
    const cases = [
      { name: 'fenced block', text: 'Before.\n\n```ts\nconst a = 1;\nconst b = "x";\n```\n\nafter\n', stride: 1 },
      { name: 'quoted fenced block', text: '> quoted\n> ```js\n> let x = 1;\n> ```\nAfter quote\n', stride: 1 },
      { name: 'multi-unit fenced block', text: `Intro.\n\n\`\`\`ts\n${largeBody}\n\`\`\`\n\nEnd.\n`, stride: 97 },
    ];
    for (const testCase of cases) {
      const store = createTranscriptStore();
      const turns = manualSchedule();
      const cache = createRowCache(rowRenderersOf(facts), turns.schedule, { keepsFinalRows: () => false });
      let committed: Row[] = [];
      for (let at = 0; at < testCase.text.length; at += testCase.stride) {
        foldEvent(store, delta(testCase.text.slice(at, at + testCase.stride)));
        for (const run of [() => {}, () => turns.turn()]) {
          run();
          const stored = store.at(0);
          const rows = cache.rowsOf(stored, 40);
          const final = cache.finalRows(stored, 40);
          expect(JSON.stringify(rows.slice(0, committed.length)), `${testCase.name} at ${at}`).toBe(JSON.stringify(committed));
          if (final > committed.length) committed = structuredClone(rows.slice(0, final));
        }
      }
      foldEvent(store, runEnded);
      turns.drain();
      const closed = cache.rowsOf(store.at(0), 40);
      expect(JSON.stringify(closed.slice(0, committed.length))).toBe(JSON.stringify(committed));
      expect(closed.some((row) => row.copyButton !== undefined)).toBe(true);
    }
  });

  it('excludes [Copy] header when selecting and copying text across a filled code block', () => {
    const facts = { ...ROW_FACTS, filled: true, codeCopyButton: true };
    const store = createTranscriptStore();
    appendEntry(store, { kind: 'assistant', itemId: 'a', text: '```bash\necho "12345678901234567890"\n```', open: false });
    const rows = assistantTextRows('```bash\necho "12345678901234567890"\n```', 18, facts, NO_FILE_LINKS);
    const source: ViewSource = {
      count: () => store.count(),
      at: (index) => store.at(index),
      indexOfId: (id) => store.indexOfId(id),
      rowsOf: () => rows,
      parsed: () => true,
      finalRows: () => rows.length,
      parseOf: () => undefined,
    };
    const selection: Selection = { anchor: { entryId: store.at(0).id, rowIndex: 0, col: 0 }, head: { entryId: store.at(0).id, rowIndex: rows.length - 1, col: 99 } };
    expect(extractSelection(source, selection, CAP).text).toBe('echo "12345678901234567890"');
  });
});
