import { describe, expect, it, vi } from 'vitest';
import { PROPERTY_TIMEOUT_MS } from '@momonga/testkit';
import { MARKDOWN_UNIT_BYTES } from '../../src/tui/screen/markdown.ts';
import { createRowCache } from '../../src/tui/screen/row-cache.ts';
import { createTranscriptStore } from '../../src/tui/screen/store.ts';
import type { Row } from '../../src/tui/screen/wrap.ts';
import { foldEvent } from '../../src/tui/transcript.ts';
import { eventOf, manualSchedule, ROW_RENDERERS } from './screen-fakes.ts';

vi.setConfig({ testTimeout: PROPERTY_TIMEOUT_MS });

const WIDTH = 40;
const LARGE_STRIDE = 61;

const delta = (text: string) => eventOf({ type: 'agent.message.delta', attempt: 0, itemId: 'a', text });
const runEnded = eventOf({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' });

const SECTION = ['## A heading', '', 'A paragraph with **strong** text.', 'its second line', '', '- item one', '- item two', '', '```ts', 'const a = 1;', '```', '', '| name | value |', '|------|-------|', '| a    | 1     |', '', '> quoted', ''].join('\n');

const LARGE = `${SECTION}\n`.repeat(Math.ceil((2.5 * MARKDOWN_UNIT_BYTES) / (SECTION.length + 1)));

type Fed = { name: string; text: string; stride: number; keepsFinalRows: boolean };

const CASES: readonly Fed[] = [
  { name: 'plain paragraphs', text: 'Alpha beta gamma delta.\nSecond line of it.\n\nAnother paragraph here that wraps past forty columns for sure.\n\nEnd.\n', stride: 1, keepsFinalRows: false },
  { name: 'a fenced code block', text: 'Before.\n\n```ts\nconst a = 1;\nconst b = "x";\n```\n\nafter\n', stride: 1, keepsFinalRows: false },
  { name: 'a fenced code block in a block quote', text: '> quoted\n> ```js\n> let x = 1;\n> let y = 2;\n> ```\n> tail\n\nout\n', stride: 1, keepsFinalRows: false },
  { name: 'a table', text: 'Intro.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nnext\n', stride: 1, keepsFinalRows: false },
  { name: 'CRLF line ends', text: 'one\r\ntwo\r\n\r\n```\r\ncode\r\n```\r\n\r\n- a\r\n- b\r\n\r\nend\r\n', stride: 1, keepsFinalRows: false },
  { name: 'a link reference definition at the end, keepsFinalRows true', text: 'See [x] now.\n\nmore [x].\n\n[x]: https://example.test/x\n', stride: 1, keepsFinalRows: true },
  { name: `a text over MARKDOWN_UNIT_BYTES whose units are deferred (every ${LARGE_STRIDE}th position)`, text: LARGE, stride: LARGE_STRIDE, keepsFinalRows: false },
];

const sameRows = (left: readonly Row[], right: readonly Row[]): boolean => JSON.stringify(left) === JSON.stringify(right);

describe('the rows counted final of an open answer never change afterwards (design section 4 item 4)', () => {
  it.each(CASES)('keeps the final rows of $name at every later split point and after the close', ({ text, stride, keepsFinalRows }) => {
    const store = createTranscriptStore();
    const turns = manualSchedule();
    const cache = createRowCache(ROW_RENDERERS, turns.schedule, { keepsFinalRows: () => keepsFinalRows });
    let committed: Row[] = [];
    let finalWhileOpen = 0;
    const changed: string[] = [];
    const look = (where: string): void => {
      const stored = store.at(0);
      const rows = cache.rowsOf(stored, WIDTH);
      const final = cache.finalRows(stored, WIDTH);
      if (!sameRows(rows.slice(0, committed.length), committed)) changed.push(`${where}: the first ${committed.length} rows changed`);
      if (final > committed.length) committed = structuredClone(rows.slice(0, final));
    };
    for (let at = 0; at < text.length; at += stride) {
      foldEvent(store, delta(text.slice(at, at + stride)));
      look(`after ${at + stride} characters`);
      turns.turn();
      look(`after ${at + stride} characters and a parse turn`);
      if (changed.length > 0) break;
    }
    finalWhileOpen = committed.length;
    foldEvent(store, runEnded);
    turns.drain();
    look('after the close');
    expect(changed).toEqual([]);
    expect(finalWhileOpen).toBeGreaterThan(0);
  });
});
