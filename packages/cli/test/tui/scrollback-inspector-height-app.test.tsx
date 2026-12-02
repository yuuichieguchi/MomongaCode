import { describe, expect, it, vi } from 'vitest';
import { panelRowsCap, scrollbackRows } from '../../src/tui/screen/layout.ts';
import type { RowRequests } from '../../src/tui/screen/layout.ts';
import { MIN_ROWS } from '../../src/tui/terminal/constants.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { ask, begin, firstViolations, streamRows } from './scrollback-live-region-support.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 4 });

const COLUMNS = 60;
const TALL_ROWS = 60;
const PROMPT_ROW = /^│ Ask anything +│$/;
const EMPTY_PROMPT = /^│ Ask anything +│$/;
const BANNER = 'MomongaCode v';
const TITLE = 'AGENT INSPECTOR';
const KEY_LINE = '[esc] Close';
const FOOTER_FIRST = 'tokens: 0 · context: 0%';
const SUBAGENT_HEAD = '● main';
const NO_REQUESTS: RowRequests = { header: 0, waiting: 0, inputRows: 0, invitation: 0, menu: 0, subagents: 0, footerSecond: 0, suggestionHint: 0, lines: 0, panel: undefined, chips: 0, spacer: 0 };

type Opened = { screen: string[]; top: number; inspector: string[]; violations: string[] };

const inspectorBox = (screen: readonly string[]): { top: number; lines: string[] } => {
  for (let index = 0; index < screen.length; index += 1) {
    if (!(screen[index] ?? '').startsWith('╭')) continue;
    const lines = [screen[index] ?? ''];
    for (let below = index + 1; below < screen.length; below += 1) {
      const line = screen[below] ?? '';
      if (line.startsWith('│')) lines.push(line);
      else {
        if (line.startsWith('╰')) lines.push(line);
        break;
      }
    }
    if (!lines.some((line) => PROMPT_ROW.test(line) || line.includes(BANNER))) return { top: index, lines };
  }
  return { top: -1, lines: [] };
};

const openedAt = async (rows: number): Promise<Opened> => {
  const { app, watched } = await begin({ size: { columns: COLUMNS, rows } });
  await ask(app, 'tell me');
  await streamRows(app, 'm1', 'answer', 1, 2, 'buffer');
  for (const index of [1, 2, 3]) app.backend.following().onChildStarted('helper', `child-${index}`, 0, 'scripted-model', undefined);
  await app.type('', () => true, 'the subagents are given');
  await app.type(KEYS.ctrlX, () => true, 'the chord starts');
  await app.type('i', (lines) => !lines.some((line) => EMPTY_PROMPT.test(line)), 'the inspector takes the input box place');
  const screen = await app.type('', () => true, 'the inspector is drawn');
  const box = inspectorBox(screen);
  return { screen, top: box.top, inspector: box.lines, violations: firstViolations(watched) };
};

const opening = async (rows: number) => {
  const whole = (await openedAt(TALL_ROWS)).inspector;
  expect([whole[1]?.includes(TITLE), whole.at(-2)?.includes(KEY_LINE), whole.at(-1)?.startsWith('╰')]).toEqual([true, true, true]);
  const place = scrollbackRows(rows, NO_REQUESTS, panelRowsCap(rows - 1)).input;
  const shownRows = Math.min(whole.length, place);
  const opened = await openedAt(rows);
  return { whole, place, shownRows, opened, dump: `screen at ${rows} rows (place ${place}):\n${opened.screen.join('\n')}` };
};

describe('the inspector in scrollback mode is drawn in the input box place, cut to the rows of its place (S1, S4), with the subagent rows and the second footer row present', () => {
  it.each([8, 16, 24, 30])('at %i rows, a place taller than its frame, it shows its first rows in order', async (rows) => {
    const { whole, shownRows, opened, dump } = await opening(rows);
    expect(opened.inspector, dump).toEqual(whole.slice(0, shownRows));
    expect(opened.screen[opened.top + shownRows] ?? '', dump).toContain(FOOTER_FIRST);
    expect(opened.screen.slice(0, opened.top + shownRows).some((line) => line.includes(SUBAGENT_HEAD)), dump).toBe(false);
    if (rows >= 16) expect(opened.screen.slice(opened.top + shownRows).some((line) => line.includes(SUBAGENT_HEAD)), dump).toBe(true);
    expect(opened.screen.at(-1), dump).toBe('');
    expect(opened.violations).toEqual([]);
  });

  it.each([MIN_ROWS, MIN_ROWS + 1])('at %i rows, a place not taller than its frame, it takes exactly its place from its top border with the footer right below', async (rows) => {
    const { shownRows, opened, dump } = await opening(rows);
    expect(shownRows, dump).toBe(rows - 5);
    expect(opened.inspector.length, dump).toBe(shownRows);
    expect(opened.inspector[0]?.startsWith('╭'), dump).toBe(true);
    expect(opened.screen[opened.top + shownRows] ?? '', dump).toContain(FOOTER_FIRST);
    expect(opened.screen.at(-1), dump).toBe('');
    expect(opened.violations).toEqual([]);
  });
});
