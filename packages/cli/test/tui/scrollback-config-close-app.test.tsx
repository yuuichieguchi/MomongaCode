import { describe, expect, it, vi } from 'vitest';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import type { ModedTerminalApp } from './terminal-app.tsx';
import { freshPlace } from './settings-harness.tsx';
import { TITLE_ROW, realTuiPort } from './settings-screen-harness.tsx';
import { KITTY_ESCAPE, ask, begin, clearsIn, delta, expectOnceInOrder, finish, labels, onScreen, streamRows } from './scrollback-live-region-support.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const QUESTION = 'tell me';
const SUSPENDED = 'already suspended';

const escapeRow = (row: string): string => row.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const toggleInSettings = async (app: ModedTerminalApp, row: string): Promise<void> => {
  await app.type('/config', (lines) => onScreen(lines, '/config'), 'the command is typed');
  await app.type(KEYS.enter, (lines) => onScreen(lines, TITLE_ROW), 'the settings screen opened');
  await app.settled();
  await app.type(row, (lines) => onScreen(lines, row), 'the search finds the row');
  const selected = new RegExp(`› ${escapeRow(row)}`);
  await app.type(KEYS.down, (lines) => lines.some((line) => selected.test(line)), 'the row is selected');
  const valueRow = new RegExp(`${escapeRow(row)}\\s{2,}(on|off)$`);
  const valueOf = (lines: readonly string[]): string => lines.map((line) => valueRow.exec(line)?.[1]).find((value) => value !== undefined) ?? '';
  const before = valueOf(app.screen());
  await app.type(before === 'on' ? KEYS.left : KEYS.right, (lines) => valueOf(lines) !== '' && valueOf(lines) !== before, 'the value changed');
  await app.settled();
  await app.type(KITTY_ESCAPE, () => true, 'the search is cleared');
  await app.type(KITTY_ESCAPE, (lines) => !onScreen(lines, TITLE_ROW), 'the settings screen closed');
  await app.settled();
};

describe('a display setting changed in /config while a long answer streams with rows already in the history (case 27, as seen in the real program)', () => {
  it.each(['Reduced motion', 'Screen-reader display'])('after %s is changed and /config closes, the conversation is printed again once, no suspension error is written, and the answer streams on and finishes', async (row) => {
    const place = freshPlace();
    const { app } = await begin({ place, size: { columns: 60, rows: 20 }, ports: { tuiSettings: await realTuiPort(place) } });
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 10);
    await delta(app, 'm1', 'answer row 11 open');
    const from = app.bytes().length;
    await toggleInSettings(app, row);
    const closedAt = app.bytes().length;
    await streamRows(app, 'm1', 'answer', 12, 13);
    await finish(app);
    await app.settled();
    const dump = `buffer:\n${app.everyLine().map((line, index) => `${String(index).padStart(3)}|${line}`).join('\n')}`;
    expect.soft(app.everyLine().filter((line) => line.includes(SUSPENDED)), dump).toEqual([]);
    expect.soft(app.bytes().slice(from).includes(SUSPENDED), dump).toBe(false);
    expect.soft(clearsIn(app, from), dump).toHaveLength(1);
    expect.soft(clearsIn(app, closedAt).length + clearsIn(app, from, closedAt).length, dump).toBe(1);
    expectOnceInOrder(app.everyLine(), [`> ${QUESTION}`, ...labels('answer', 1, 10), 'answer row 11 open', ...labels('answer', 12, 13)]);
    expect.soft(app.backend.followed.length, dump).toBe(1);
    expect.soft(onScreen(app.screen(), 'esc to cancel'), dump).toBe(false);
  });
});
