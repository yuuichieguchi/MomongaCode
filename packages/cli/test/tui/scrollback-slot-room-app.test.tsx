import { describe, expect, it, vi } from 'vitest';
import { panelRowsCap } from '../../src/tui/screen/layout.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import type { ModedTerminalApp } from './terminal-app.tsx';
import { KITTY_ESCAPE, ask, begin, countsOf, emit, firstViolations, labels, shown, streamRows } from './scrollback-live-region-support.tsx';
import type { Watched } from './scrollback-live-region-support.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 4 });

const COLUMNS = 60;
const CTRL_O = '\u000f';
const TOOL_HINT = 'esc to return';
const WAITING = 'esc to cancel';
const FOOTER_FIRST = /^tokens: \d+ · context: /;
const FOOTER_SECOND = /^enter: steer/;
const SUBAGENT_ROW = /^(?:● main|\s+helper|and \d+ more)/;
const EMPTY_PROMPT = /^│ Ask anything +│$/;
const PROMPT_ROW = /^│ Ask anything +│$/;
const BANNER = 'MomongaCode v';
const TITLE = 'AGENT INSPECTOR';
const KEY_LINE = '[esc] Close';
const TAB_KEYS = ['1', '2', '3', '4', '5'] as const;
const TAB_NAMES = ['Overview', 'Context', 'Memory', 'Usage', 'Execution'] as const;

const isRegionRow = (line: string): boolean => line.includes(WAITING) || FOOTER_FIRST.test(line) || FOOTER_SECOND.test(line) || SUBAGENT_ROW.test(line);

const regionRows = (screen: readonly string[]): string[] => screen.filter(isRegionRow).map((line) => (line.includes(WAITING) ? WAITING : line.replace(/\d+s$/, 'Ns')));

const outputLines = (count: number): string => Array.from({ length: count }, (_, index) => `out ${index}`).join('\n');

const dumpOf = (title: string, screen: readonly string[]): string => `${title}:\n${screen.map((line, index) => `${String(index).padStart(2)}|${line}`).join('\n')}`;

type Prepared = { app: ModedTerminalApp; watched: Watched; before: string[] };

const prepared = async (rows: number, subagents: number, toolOutputLines: number | undefined): Promise<Prepared> => {
  const { app, watched } = await begin({ size: { columns: COLUMNS, rows } });
  await ask(app, 'tell me');
  await streamRows(app, 'm1', 'answer', 1, 2);
  if (toolOutputLines !== undefined) {
    await emit(app, { type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'Bash', kind: 'execute', title: 'Bash seq', rawInput: { command: 'seq' } });
    await emit(app, { type: 'tool.completed', callId: 'c1', status: 'completed', output: outputLines(toolOutputLines) });
    await shown(app, `out ${toolOutputLines - 1}`);
    await emit(app, { type: 'agent.message.delta', attempt: 0, itemId: 'm2', text: 'after the tool' });
  }
  for (let index = 1; index <= subagents; index += 1) app.backend.following().onChildStarted('helper', `child-${index}`, 0, 'scripted-model', undefined);
  const before = await app.type(
    '',
    (lines) => lines.some((line) => line.includes(WAITING)) && lines.some((line) => FOOTER_SECOND.test(line)) && lines.some((line) => line.startsWith('● main')),
    'the waiting row, both footer rows and the subagent rows are drawn',
  );
  return { app, watched, before };
};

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

const openInspector = async (app: ModedTerminalApp): Promise<string[]> => {
  await app.type(KEYS.ctrlX, () => true, 'the chord starts');
  return app.type('i', (lines) => !lines.some((line) => EMPTY_PROMPT.test(line)) && lines.some((line) => line.includes(TITLE)), 'the inspector takes the input box place');
};

const onTab = (app: ModedTerminalApp, tab: number): Promise<string[]> =>
  app.type(TAB_KEYS[tab] ?? '1', (lines) => lines.some((line) => line.includes(`[${tab + 1}:${TAB_NAMES[tab] ?? ''}]`)), `the ${TAB_NAMES[tab] ?? ''} tab is shown`);

describe('a view in the input box place in scrollback mode leaves the other regions the rows it does not draw (S4: allocated as for a panel of the rows it draws; S6)', () => {
  it('a tool view of a short output on a 30-row terminal is drawn whole, right above the waiting row, both footer rows and the subagent rows that were there before it opened', async () => {
    const { app, watched, before } = await prepared(30, 2, 6);
    const after = await app.type(CTRL_O, (lines) => lines.some((line) => line.includes(TOOL_HINT)), 'the tool view is open');
    const dump = `${dumpOf('before', before)}\n\n${dumpOf('after', after)}`;
    const hint = after.findIndex((line) => line.includes(TOOL_HINT));
    const outputAt = Array.from({ length: 6 }, (_, index) => after.findIndex((line, row) => row < hint && line === `out ${index}`));
    expect(outputAt.every((row, index) => row >= 0 && (index === 0 || row === (outputAt[index - 1] ?? -2) + 1)), dump).toBe(true);
    expect(regionRows(after), dump).toEqual(regionRows(before));
    expect(isRegionRow(after[hint + 1] ?? ''), dump).toBe(true);
    expect(after.at(-1), dump).toBe('');
    expect(firstViolations(watched)).toEqual([]);
  });

  it('a tool view of a long output on a 24-row terminal is cut to the panel limit, keeps the footer first row, and leaves no blank row between its rows and the regions below it', async () => {
    const rows = 24;
    const { app, watched } = await prepared(rows, 3, 60);
    const after = await app.type(CTRL_O, (lines) => lines.some((line) => line.includes(TOOL_HINT)), 'the tool view is open');
    const dump = dumpOf('after', after);
    const hint = after.findIndex((line) => line.includes(TOOL_HINT));
    const firstOutput = after.findIndex((line) => /^out \d+$/.test(line));
    const lastRegion = after.reduce((last, line, index) => (isRegionRow(line) ? index : last), -1);
    expect(firstOutput >= 0 && hint > firstOutput, dump).toBe(true);
    expect(hint - firstOutput + 1, dump).toBeLessThanOrEqual(panelRowsCap(rows - 1));
    expect(after.some((line) => FOOTER_FIRST.test(line)), dump).toBe(true);
    expect(after.slice(firstOutput, lastRegion + 1).filter((line) => line === ''), dump).toEqual([]);
    expect(after.at(-1), dump).toBe('');
    expect(firstViolations(watched)).toEqual([]);
  });

  it.each([30, 24])('the inspector at %i rows takes the panel limit: it is drawn whole with the footer first row right below it, the waiting row and the footer second row are not drawn, the subagents are folded to two rows, and every region row is back once it closes', async (rows) => {
    const reference = await prepared(60, 3, undefined);
    const whole = inspectorBox(await openInspector(reference.app)).lines;
    expect([whole[1]?.includes(TITLE), whole.at(-2)?.includes(KEY_LINE), whole.at(-1)?.startsWith('╰')]).toEqual([true, true, true]);
    const { app, watched, before } = await prepared(rows, 3, undefined);
    const after = await openInspector(app);
    const dump = `${dumpOf('before', before)}\n\n${dumpOf('after', after)}`;
    const box = inspectorBox(after);
    expect(box.lines, dump).toEqual(whole);
    const below = after.slice(box.top + box.lines.length);
    expect(FOOTER_FIRST.test(below[0] ?? ''), dump).toBe(true);
    expect(after.some((line) => line.includes(WAITING) || FOOTER_SECOND.test(line)), dump).toBe(false);
    expect(below.slice(1).filter((line) => SUBAGENT_ROW.test(line)), dump).toEqual(['● main', 'and 3 more']);
    expect(after.at(-1), dump).toBe('');
    expect(firstViolations(watched)).toEqual([]);
    const closed = await app.type(KITTY_ESCAPE, (lines) => !lines.some((line) => line.includes(TITLE)) && lines.some((line) => line.includes(WAITING)), 'the inspector is closed');
    const closedDump = `${dump}\n\n${dumpOf('closed', closed)}`;
    expect(regionRows(closed), closedDump).toEqual(regionRows(before));
    expect(countsOf(app.everyLine(), labels('answer', 1, 2)), closedDump).toEqual([1, 1]);
    expect(firstViolations(watched)).toEqual([]);
  });

  it.each([24, 30, 40])('the inspector on every tab at %i rows is never taller than rows − 1 and leaves the last row empty', async (rows) => {
    const { app, watched } = await prepared(rows, 3, undefined);
    await openInspector(app);
    for (let tab = 0; tab < TAB_KEYS.length; tab += 1) {
      const screen = await onTab(app, tab);
      expect(screen.at(-1), dumpOf(`${TAB_NAMES[tab] ?? ''} at ${rows} rows`, screen)).toBe('');
    }
    expect(firstViolations(watched)).toEqual([]);
  });
});
