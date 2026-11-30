import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runView } from '../fake-backend.ts';
import type { FakeBackend } from '../fake-backend.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { frame as runFrame } from '../tui-harness.tsx';
import { hold, inputLineOf } from './keys-shown-screen.tsx';
import type { AtRealTiming } from './keys-shown-screen.tsx';
import { freshPlace, localFileOf, stored, writeSettings } from './settings-harness.tsx';
import { ADVANCED_LABELS, CHAT_FOOTER, LIST_HINT, TITLE_ROW, begin, chatShown, isSelected, linesOf, listedLabels, openSettings, rowShows, rowValueOf, settingsOpen, toLast } from './settings-screen-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const ESC = '\u001b';
const click = (col: number, row: number): string => `${ESC}[<0;${col};${row}M${ESC}[<0;${col};${row}m`;
const hover = (col: number, row: number): string => `${ESC}[<35;${col};${row}M`;
const wheelDown =(col: number, row: number): string => `${ESC}[<65;${col};${row}M`;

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

describe('hovering while an action is under way (R4.2)', () => {
  it('R4.2 "Hovering does nothing": a pointer over another row while the settings are read again after its input box closed does not move the selection', async () => {
    const driver = await begin(freshPlace());
    await openSettings(driver);
    await driver.step(KEYS.up, (shown) => shown.includes('←/→ to switch tabs'));
    await driver.step(KEYS.right, (shown) => shown.includes('Open the settings file'));
    await driver.step(KEYS.down, isSelected('Open the settings file'));
    const frame = await driver.step(KEYS.down.repeat(ADVANCED_LABELS.indexOf('Forget after (days)')), isSelected('Forget after (days)'));
    const row = rowAt(frame, '  Reflection  ');
    expect(row).toBeGreaterThan(0);
    await driver.step(KEYS.enter, 'a whole number from 1');
    const reading = hold(driver.backend, 'settings');
    driver.app.stdin.write(KEYS.escape);
    await driver.pause(300);
    expect(reading.calls()).toBe(1);
    expect(driver.frameNow()).not.toContain('a whole number from 1');
    expect(isSelected('Forget after (days)')(driver.frameNow())).toBe(true);
    driver.app.stdin.write(hover(10, row + 1));
    await driver.pause(300);
    expect(isSelected('Forget after (days)')(driver.frameNow())).toBe(true);
    reading.release();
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

  it('R4.2, R10, case 40: the usage-limit list raised while a step save is held open takes its keys at once, not after the save', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await working(driver);
    await openSettings(driver);
    await toLast(driver, 'Automatic updates');
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    await driver.pause(50);
    expect(saving.calls()).toBe(1);
    driver.backend.finish(USAGE_LIMIT);
    await driver.untilShown(LIMIT_LIST);
    await driver.settled();
    driver.app.stdin.write('2');
    await driver.untilShown((frame) => !LIMIT_LIST(frame));
    expect(LIMIT_LIST(driver.frameNow())).toBe(false);
    expect(settingsOpen(driver.frameNow())).toBe(true);
    expect(rowValueOf(driver.frameNow(), 'Automatic updates')).toBe('on');
    saving.release();
    await driver.untilShown(rowShows('Automatic updates', 'off'));
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    driver.app.unmount();
  });

  it('R4.2, R4.3: a ↓ kept behind a held save stays kept while the usage-limit list is raised, and goes to that list once the save ends', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await working(driver);
    await openSettings(driver);
    await toLast(driver, 'Automatic updates');
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    await driver.pause(50);
    expect(saving.calls()).toBe(1);
    driver.app.stdin.write(KEYS.down);
    await driver.pause(50);
    driver.backend.finish(USAGE_LIMIT);
    const raised = await driver.untilShown(LIMIT_LIST);
    await driver.settled();
    const limitRow = (frame: string): string => linesOf(frame).find((line) => /^\s*› /.test(line) && (line.includes('Manage usage') || line.includes('Dismiss') || /\d\./.test(line))) ?? '';
    const before = limitRow(raised);
    expect(before).not.toBe('');
    await driver.pause(300);
    expect(LIMIT_LIST(driver.frameNow())).toBe(true);
    expect(limitRow(driver.frameNow())).toBe(before);
    expect(isSelected('Automatic updates')(driver.frameNow())).toBe(true);
    expect(rowValueOf(driver.frameNow(), 'Automatic updates')).toBe('on');
    saving.release();
    await driver.until(() => fs.existsSync(place.userFile), 'the step save is written');
    await driver.until((frame) => limitRow(frame) !== before, 'the kept ↓ reached the raised list');
    const after = driver.frameNow();
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    expect(LIMIT_LIST(after)).toBe(true);
    expect(limitRow(after)).not.toBe(before);
    expect(limitRow(after)).not.toBe('');
    driver.app.unmount();
  });

  it('section 4.3 Order, R4.2: with a ↓ kept behind a held save, a key the raised usage-limit list acts on acts at once', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await working(driver);
    await openSettings(driver);
    await toLast(driver, 'Automatic updates');
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    await driver.until(() => saving.calls() === 1, 'the step save started');
    driver.app.stdin.write(KEYS.down);
    driver.backend.finish(USAGE_LIMIT);
    await driver.untilShown(LIMIT_LIST);
    await driver.settled();
    driver.app.stdin.write('2');
    await driver.untilShown((frame) => !LIMIT_LIST(frame));
    expect(saving.calls()).toBe(1);
    expect(isSelected('Automatic updates')(driver.frameNow())).toBe(true);
    saving.release();
    await driver.untilShown((frame) => rowShows('Automatic updates', 'off')(frame) && isSelected('Output style')(frame));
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

describe('a kept click is the row it pointed at (section 4.3)', () => {
  const noticeRows = (frame: string): number => linesOf(frame).findIndex((line) => line.trimStart().startsWith('╭')) - 1;

  const withWrappedNotice = async (place: ReturnType<typeof freshPlace>) => {
    writeSettings(localFileOf(place), { context: { cachePrefix: true } });
    const driver = await begin(place, { screen: { columns: 80, rows: 40 } });
    await openSettings(driver);
    await driver.step(KEYS.up, (shown) => shown.includes('←/→ to switch tabs'));
    await driver.step(KEYS.right, (shown) => shown.includes('Open the settings file'));
    await driver.step(KEYS.down, isSelected('Open the settings file'));
    await driver.step(KEYS.down.repeat(ADVANCED_LABELS.indexOf('Cache prefix')), isSelected('Cache prefix'));
    await driver.step(KEYS.enter, (shown) => /› (3\. )?local/.test(shown));
    await driver.step(KEYS.up.repeat(2), (shown) => /› (1\. )?user/.test(shown));
    await driver.step(KEYS.enter, (shown) => shown.includes('Saved to user.') && !shown.includes('Save to:'));
    await driver.step(KEYS.home + KEYS.up, (shown) => shown.includes('←/→ to switch tabs'));
    await driver.step(KEYS.left, (shown) => shown.includes('Copy on select'));
    await driver.step(KEYS.down, isSelected('Output style'));
    const noticed = await toLast(driver, 'Automatic updates');
    expect(noticed).toContain('Saved to user.');
    return { driver, noticed };
  };

  it('section 4.3: a click on Copy on select during a save that shrinks the notice acts on Copy on select, not on the row that moved under the pointer', async () => {
    const place = freshPlace();
    const { driver, noticed } = await withWrappedNotice(place);
    expect(noticeRows(noticed)).toBeGreaterThanOrEqual(2);
    const row = rowAt(driver.frameNow(), 'Copy on select');
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    await driver.until(() => saving.calls() === 1, 'the step save started');
    driver.app.stdin.write(click(6, row + 1));
    await driver.settled();
    expect(isSelected('Automatic updates')(driver.frameNow())).toBe(true);
    saving.release();
    await driver.until((frame) => rowValueOf(frame, 'Automatic updates') === 'off', 'the step save ended');
    await driver.settled();
    await driver.until((frame) => saving.calls() === 2 && JSON.stringify(stored(place.userFile)).includes('"tui"') && rowValueOf(frame, 'Copy on select') === 'off', 'the kept click saved Copy on select and the row shows it');
    await driver.settled();
    const after = driver.frameNow();
    expect(saving.calls()).toBe(2);
    expect(stored(place.userFile)).toEqual({ context: { cachePrefix: false }, autoUpdates: false, tui: { copyOnSelect: false } });
    expect(isSelected('Copy on select')(after)).toBe(true);
    expect(rowValueOf(after, 'Copy on select')).toBe('off');
    expect(noticeRows(after)).toBeLessThan(noticeRows(noticed));
    expect(rowValueOf(after, 'Attach @files when sending')).toBe('on');
    expect(stored(place.userFile)).toEqual({ context: { cachePrefix: false }, autoUpdates: false, tui: { copyOnSelect: false } });
    driver.app.unmount();
  });

  it('section 4.3: a click kept behind a kept Esc does nothing after the screen closed', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    const frame = await openSettings(driver);
    const row = rowAt(frame, 'Copy on select');
    await toLast(driver, 'Automatic updates');
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    await driver.until(() => saving.calls() === 1, 'the step save started');
    driver.app.stdin.write(KEYS.escape);
    driver.app.stdin.write(click(6, row + 1));
    await driver.settled();
    saving.release();
    await driver.untilShown(chatShown);
    await driver.settled();
    const after = driver.frameNow();
    expect(inputLineOf(after).trimEnd()).toBe('>');
    expect(after).not.toContain('Copy on select');
    expect(driver.backend.started).toEqual([]);
    expect(saving.calls()).toBe(1);
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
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
