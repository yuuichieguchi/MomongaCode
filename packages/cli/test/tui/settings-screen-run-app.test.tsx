import { describe, expect, it, vi } from 'vitest';
import { runView } from '../fake-backend.ts';
import type { FakeBackend } from '../fake-backend.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { frame as runFrame } from '../tui-harness.tsx';
import { hold, inputLineOf } from './keys-shown-screen.tsx';
import type { AtRealTiming } from './keys-shown-screen.tsx';
import { freshPlace, stored } from './settings-harness.tsx';
import { CHAT_FOOTER, LIST_HINT, TITLE_ROW, begin, chatShown, isSelected, linesOf, listedLabels, openSettings, rowShows, rowValueOf, settingsOpen, toLast } from './settings-screen-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const ESC = '\u001b';
const click = (col: number, row: number): string => `${ESC}[<0;${col};${row}M${ESC}[<0;${col};${row}m`;
const wheelDown = (col: number, row: number): string => `${ESC}[<65;${col};${row}M`;

const ALLOW = { optionId: 'o1', name: 'Allow once', kind: 'allow_once' };
const REJECT = { optionId: 'o3', name: 'Reject once', kind: 'reject_once' };
const APPROVAL = 'Permission requested: Write out.txt';
const USAGE_LIMIT = runView({ status: 'STOPPED', stopReason: 'usage_limit' as never, error: { code: 'plan_usage_limit', message: 'Manage usage', plan: { profile: 'chatgpt', account: 'chatgpt' } } as never });
const LIMIT_LIST = (frame: string): boolean => frame.includes('Manage usage') && frame.includes('Dismiss');

const approvals = (backend: FakeBackend): string[] => backend.calls.filter((call) => call.startsWith('approve:'));

const ask = (backend: FakeBackend): void => {
  backend.emit(runFrame({ type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'Write', kind: 'edit', title: 'Write out.txt', rawInput: { file_path: 'out.txt', content: 'x' } }));
  backend.emit(runFrame({ type: 'tool.permission.requested', approvalId: 'ap1', callId: 'c1', subjectDigest: 'd', reason: 'edits require approval', options: [ALLOW, REJECT], shown: { title: 'approval', input: {} } }));
};

const working = async (driver: AtRealTiming): Promise<void> => {
  await driver.submit('the long task');
  await driver.until(() => driver.backend.started.length === 1, 'the run started');
  await driver.settled();
};

const rowAt = (frame: string, label: string): number => frame.split('\n').findIndex((line) => line.includes(label));

describe('the mouse in fullscreen (case 35)', () => {
  it('selects a clicked row and acts on it as Enter', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    const frame = await openSettings(driver);
    const row = rowAt(frame, 'Automatic updates');
    driver.app.stdin.write(click(6, row + 1));
    await driver.untilShown((shown) => isSelected('Automatic updates')(shown) && rowValueOf(shown, 'Automatic updates') === 'off');
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    driver.app.unmount();
  });

  it('switches to the clicked tab', async () => {
    const driver = await begin(freshPlace());
    const frame = await openSettings(driver);
    const line = frame.split('\n')[0] ?? '';
    driver.app.stdin.write(click(line.indexOf('Advanced') + 2, 1));
    const advanced = await driver.untilShown((shown) => shown.includes('Open the settings file'));
    expect(listedLabels(advanced, ['Theme'])).toEqual([]);
    driver.app.unmount();
  });

  it('scrolls the list with the wheel', async () => {
    const driver = await begin(freshPlace(), { screen: { columns: 120, rows: 24 } });
    await openSettings(driver);
    await driver.step(KEYS.up, (shown) => shown.includes('←/→ to switch tabs'));
    const before = await driver.step(KEYS.right, (shown) => shown.includes('Open the settings file'));
    const row = rowAt(before, 'Open the settings file');
    driver.app.stdin.write(wheelDown(6, row + 2).repeat(5));
    const after = await driver.untilShown((shown) => !shown.includes('Open the settings file'));
    expect(settingsOpen(after)).toBe(true);
    driver.app.unmount();
  });
});

describe('scrollback mode (cases 36 and 37)', () => {
  it('draws the screen at the full terminal height with the title on the first row (case 37; stray lines after closing are left to the real-program check)', async () => {
    const driver = await begin(freshPlace(), { screen: { screen: 'scrollback', columns: 100, rows: 30 } });
    const frame = await openSettings(driver);
    const lines = frame.split('\n');
    expect(lines.length).toBe(30);
    expect(linesOf(frame)[0]?.trim()).toBe(TITLE_ROW);
    expect(linesOf(frame).filter((line) => line.trim() !== '').at(-1)?.trim()).toBe(LIST_HINT);
    expect(frame).not.toContain(CHAT_FOOTER);
    const closed = await driver.step(KEYS.escape, chatShown);
    expect(inputLineOf(closed).trimEnd()).toBe('>');
    driver.app.unmount();
  });

  it('takes no mouse click (case 36)', async () => {
    const place = freshPlace();
    const driver = await begin(place, { screen: { screen: 'scrollback', columns: 100, rows: 30 } });
    const frame = await openSettings(driver);
    const row = rowAt(frame, 'Automatic updates');
    driver.app.stdin.write(click(6, row + 1));
    await driver.settled();
    await driver.pause(200);
    expect(rowValueOf(driver.frameNow(), 'Automatic updates')).toBe('on');
    expect(isSelected('Output style')(driver.frameNow())).toBe(true);
    driver.app.unmount();
  });
});

describe('while a run works (cases 38 to 41)', () => {
  it('opens during a run and draws none of the run until it closes (case 38)', async () => {
    const driver = await begin(freshPlace());
    await working(driver);
    const frame = await openSettings(driver);
    expect(frame).not.toContain('the long task');
    const closed = await driver.step(KEYS.escape, chatShown);
    expect(closed).toContain('the long task');
    driver.app.unmount();
  });

  it('keeps a permission question undrawn while open and draws it with the keys in the render that closes the screen (case 39)', async () => {
    const driver = await begin(freshPlace());
    await working(driver);
    await openSettings(driver);
    ask(driver.backend);
    await driver.pause(300);
    expect(driver.frameNow()).not.toContain(APPROVAL);
    expect(driver.frameNow()).not.toContain('Allow once');
    expect(settingsOpen(driver.frameNow())).toBe(true);
    const marked = driver.mark();
    driver.app.stdin.write(KEYS.escape);
    await driver.untilShown(APPROVAL);
    const first = marked().find((frame) => !settingsOpen(frame));
    expect(first).toContain(APPROVAL);
    await driver.settled();
    driver.app.stdin.write('1');
    await driver.until(() => approvals(driver.backend).includes('approve:ap1:o1'), 'the question took the key');
    driver.app.unmount();
  });

  it('gives a key kept behind a save to the waiting question after a kept Esc closes the screen (case 15, R4.3)', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await working(driver);
    await openSettings(driver);
    await toLast(driver, 'Automatic updates');
    ask(driver.backend);
    await driver.pause(100);
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    driver.app.stdin.write(KEYS.escape);
    driver.app.stdin.write('1');
    await driver.pause(300);
    expect(approvals(driver.backend)).toEqual([]);
    saving.release();
    await driver.until(() => approvals(driver.backend).includes('approve:ap1:o1'), 'the kept key answered the question');
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    driver.app.unmount();
  });

  it('draws the usage-limit list above the screen with the keys, and the screen is back once it is answered (case 40)', async () => {
    const driver = await begin(freshPlace());
    await working(driver);
    await openSettings(driver);
    await toLast(driver, 'Automatic updates');
    driver.backend.finish(USAGE_LIMIT);
    await driver.untilShown(LIMIT_LIST);
    await driver.settled();
    driver.app.stdin.write('2');
    await driver.untilShown((frame) => !LIMIT_LIST(frame) && settingsOpen(frame) && frame.includes(LIST_HINT));
    expect(isSelected('Automatic updates')(driver.frameNow())).toBe(true);
    expect(rowValueOf(driver.frameNow(), 'Automatic updates')).toBe('on');
    driver.app.unmount();
  });

  it('closes with Ctrl+C during a run and does not cancel the run (case 41)', async () => {
    const driver = await begin(freshPlace());
    await working(driver);
    await openSettings(driver);
    driver.app.stdin.write(KEYS.ctrlC);
    await driver.untilShown(chatShown);
    await driver.settled();
    expect(driver.backend.calls.filter((call) => call.startsWith('cancel:'))).toEqual([]);
    driver.app.unmount();
  });
});

describe('a save through the click', () => {
  it('is held like a key: a second click during the save waits for it', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    const frame = await openSettings(driver);
    const row = rowAt(frame, 'Automatic updates');
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(click(6, row + 1));
    await driver.pause(50);
    driver.app.stdin.write(click(6, row + 1));
    await driver.pause(300);
    expect(saving.calls()).toBe(1);
    const since = driver.mark();
    saving.release();
    await driver.until((shown) => saving.calls() === 2 && since().some(rowShows('Automatic updates', 'off')) && rowShows('Automatic updates', 'on')(shown), 'the second click saved after the first');
    await driver.settled();
    expect(saving.calls()).toBe(2);
    expect(rowValueOf(driver.frameNow(), 'Automatic updates')).toBe('on');
    expect(stored(place.userFile)).toEqual({ autoUpdates: true });
    driver.app.unmount();
  });
});
