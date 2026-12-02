import fs from 'node:fs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { runView } from '../fake-backend.ts';
import type { FakeBackend } from '../fake-backend.ts';
import { FRAME_BOUND_MS, KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { frame as runFrame } from '../tui-harness.tsx';
import { pollUntil } from '@momonga/testkit';
import { createTerminalScreen } from '@momonga/testkit/terminal-screen';
import type { TerminalScreen } from '@momonga/testkit/terminal-screen';
import { KEPT_DRAFT_LABEL } from '../../src/tui/screen/input-box.tsx';
import { CLEAR_SCREEN_AND_HISTORY } from '../../src/tui/screen/constants.ts';
import type { TuiMovePort, TuiSurface } from '../../src/tui/handover.ts';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import { startOnModedTerminal } from './terminal-app.tsx';
import type { ModedTerminalApp } from './terminal-app.tsx';
import { hold, inputLineOf } from './keys-shown-screen.tsx';
import type { AtRealTiming, Held } from './keys-shown-screen.tsx';
import { columnOf } from './screen-fakes.ts';
import { freshPlace, localFileOf, stored, writeSettings } from './settings-harness.tsx';
import { ADVANCED_LABELS, CHAT_FOOTER, LIST_HINT, TITLE_ROW, begin, chatShown, isSelected, linesOf, listedLabels, openSettings, realTuiPort, rowShows, rowValueOf, settingsOpen, toLast } from './settings-screen-harness.tsx';

const SETTINGS_TEST_COLUMNS = 120;
const SCROLLBACK_COLUMNS = 100;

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

const ALT_ENTER = `${ESC}[?1049h`;
const ALT_LEAVE = `${ESC}[?1049l`;
const MOUSE_ENTER = `${ESC}[?1000;1002;1003;1006h`;
const KITTY_ESCAPE = `${ESC}[27u`;
const QUESTION = 'what is the answer';
const ANSWER = 'The answer is forty-two.';
const SETTINGS_ROW = 'Automatic updates';

const onTerminal = (shown: readonly string[], text: string): boolean => shown.some((line) => line.includes(text));
const closedOnTerminal = (shown: readonly string[]): boolean => !onTerminal(shown, TITLE_ROW) && (onTerminal(shown, CHAT_FOOTER) || onTerminal(shown, 'mode: manual'));
const selectedOnTerminal = (label: string) => (shown: readonly string[]): boolean => shown.some((line) => line.replace(/^[│\s]*/, '').startsWith(`› ${label}`));

const withChat = async (place: ReturnType<typeof freshPlace>, screen: 'scrollback' | 'fullscreen', tuiSettings?: TuiSettingsPort, size: { columns: number; rows: number } = { columns: 100, rows: 30 }): Promise<ModedTerminalApp> => {
  const app = await startOnModedTerminal({ ...size, screen }, { settingsPlace: { home: place.home, projectDir: place.project } }, tuiSettings === undefined ? undefined : { tuiSettings });
  onTestFinished(() => app.close());
  await app.settled();
  await app.type(QUESTION, (shown) => onTerminal(shown, QUESTION), 'the question is typed');
  await app.type(KEYS.enter, () => true, 'the question is sent');
  await pollUntil(async () => app.backend.followed.length === 1, { description: 'the run is followed', boundMs: FRAME_BOUND_MS });
  app.backend.emit(runFrame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: ANSWER }));
  app.backend.finish(runView());
  await app.type('', (shown) => onTerminal(shown, ANSWER), 'the answer is shown');
  await app.settled();
  return app;
};

const openOnTerminal = async (app: ModedTerminalApp, quiet = true): Promise<void> => {
  await app.type('/config', (shown) => onTerminal(shown, '/config'), 'the command is typed');
  await app.type(KEYS.enter, (shown) => onTerminal(shown, TITLE_ROW) && onTerminal(shown, LIST_HINT), 'the settings screen opened');
  if (quiet) await app.settled();
};

const expectAltBeforeSettings = (written: string): void => {
  const settingsAt = written.indexOf(SETTINGS_ROW);
  expect(settingsAt).toBeGreaterThanOrEqual(0);
  const enterAt = written.indexOf(ALT_ENTER);
  expect(enterAt).toBeGreaterThanOrEqual(0);
  expect(enterAt).toBeLessThan(settingsAt);
};

const expectRestored = (app: ModedTerminalApp, from: number, before: readonly string[], lines: number): void => {
  const written = app.bytes().slice(from);
  const leaveAt = written.lastIndexOf(ALT_LEAVE);
  expect(leaveAt).toBeGreaterThan(written.lastIndexOf(SETTINGS_ROW));
  expect(app.screen()).toEqual(before);
  expect(app.everyLine().filter((line) => line.includes(TITLE_ROW) || line.includes(SETTINGS_ROW) || line.includes(LIST_HINT))).toEqual([]);
  expect(app.everyLine().length).toBe(lines);
};

const HOME_CURSOR = `${ESC}[H`;

const replay = async (bytes: string): Promise<TerminalScreen> => {
  const screen = createTerminalScreen({ columns: 100, rows: 30 });
  await screen.write(bytes);
  return screen;
};

const indexesOf = (text: string, part: string, from: number): number[] => {
  const found: number[] = [];
  for (let at = text.indexOf(part, from); at >= 0; at = text.indexOf(part, at + 1)) found.push(at);
  return found;
};

const isLiveOrSettingsRow = (line: string): boolean => line.includes('Ask anything') || line.includes('/config') || line.includes(CHAT_FOOTER) || line.includes(TITLE_ROW) || line.includes(SETTINGS_ROW) || line.includes(LIST_HINT);

const expectSwitchesInOrder = async (bytes: string, from: number): Promise<void> => {
  const enters = indexesOf(bytes, ALT_ENTER, from);
  const leaves = indexesOf(bytes, ALT_LEAVE, from);
  expect(enters.length).toBeGreaterThan(0);
  expect(leaves.length).toBe(enters.length);
  for (const enterAt of enters) {
    const shown = await replay(bytes.slice(0, enterAt));
    const lines = shown.everyLine();
    shown.dispose();
    expect(lines.filter(isLiveOrSettingsRow)).toEqual([]);
  }
  for (const leaveAt of leaves) {
    const nextEnter = enters.find((at) => at > leaveAt) ?? bytes.length;
    const after = bytes.slice(leaveAt, nextEnter);
    expect([TITLE_ROW, SETTINGS_ROW, LIST_HINT, HOME_CURSOR].filter((text) => after.includes(text))).toEqual([]);
  }
};

const keptBehindSave = async (place: ReturnType<typeof freshPlace>): Promise<AtRealTiming & { saving: Held }> => {
  const driver = await begin(place);
  await working(driver);
  await openSettings(driver);
  await toLast(driver, 'Automatic updates');
  ask(driver.backend);
  await driver.pause(100);
  const saving = hold(driver.backend, 'editSettings');
  driver.app.stdin.write(KEYS.right);
  await driver.until(() => saving.calls() === 1, 'the step save started');
  return { ...driver, saving };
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
    const driver = await begin(freshPlace(), { screen: { screen: 'scrollback', columns: SCROLLBACK_COLUMNS, rows: 30 } });
    const frame = await openSettings(driver);
    const lines = frame.split('\n');
    expect(lines.length).toBe(30);
    expect(linesOf(frame)[0]?.trim()).toBe(TITLE_ROW);
    expect(linesOf(frame).filter((line) => line.trim() !== '').at(-1)?.trim()).toBe(LIST_HINT);
    expect(frame).not.toContain(CHAT_FOOTER);
    const closed = await driver.step(KEYS.escape, chatShown);
    expect(inputLineOf(closed, SCROLLBACK_COLUMNS, 'scrollback').trimEnd()).toBe('Ask anything');
    driver.app.unmount();
  });

  it('R1.1: opening /config in scrollback mode enters the alternate screen before any settings row is written, and closing leaves it and shows the terminal row for row as it was, three times over', async () => {
    const place = freshPlace();
    const app = await withChat(place, 'scrollback');
    const before = app.screen();
    const lines = app.everyLine().length;
    expect(before.some((line) => line.includes(ANSWER))).toBe(true);
    for (let round = 0; round < 3; round += 1) {
      const from = app.bytes().length;
      await openOnTerminal(app);
      expectAltBeforeSettings(app.bytes().slice(from));
      await app.type(KITTY_ESCAPE, closedOnTerminal, 'the settings screen closed');
      await app.settled();
      expectRestored(app, from, before, lines);
    }
  });

  it('R1.1: closing /config in scrollback mode after a number row\'s input box was opened and closed shows the terminal as it was', async () => {
    const place = freshPlace();
    const app = await withChat(place, 'scrollback');
    const before = app.screen();
    const lines = app.everyLine().length;
    const from = app.bytes().length;
    await openOnTerminal(app);
    await app.type(KEYS.up, (shown) => shown.some((line) => line.includes('←/→ to switch tabs')), 'the tabs are focused');
    await app.type(KEYS.right, (shown) => shown.some((line) => line.includes('Open the settings file')), 'the Advanced tab is shown');
    await app.type(KEYS.down, selectedOnTerminal('Open the settings file'), 'the first row is selected');
    await app.type(KEYS.down.repeat(ADVANCED_LABELS.indexOf('Forget after (days)')), selectedOnTerminal('Forget after (days)'), 'the number row is selected');
    await app.type(KEYS.enter, (shown) => shown.some((line) => line.includes('a whole number from 1')), 'the input box opened');
    await app.type(KITTY_ESCAPE, (shown) => !shown.some((line) => line.includes('a whole number from 1')) && shown.some((line) => line.includes(LIST_HINT)), 'the input box closed');
    await app.settled();
    await app.type(KITTY_ESCAPE, closedOnTerminal, 'the settings screen closed');
    await app.settled();
    expectAltBeforeSettings(app.bytes().slice(from));
    expectRestored(app, from, before, lines);
  });

  it('R1.1: closing /config in scrollback mode by an Esc kept behind a save shows the terminal as it was', async () => {
    const place = freshPlace();
    const app = await withChat(place, 'scrollback');
    const before = app.screen();
    const lines = app.everyLine().length;
    const from = app.bytes().length;
    await openOnTerminal(app);
    await app.type(KEYS.end, selectedOnTerminal('Automatic updates'), 'the last row is selected');
    await app.settled();
    const saving = hold(app.backend, 'editSettings');
    await app.type(KEYS.right, () => true, 'the step is pressed');
    await pollUntil(async () => saving.calls() === 1, { description: 'the step save started', boundMs: FRAME_BOUND_MS });
    await app.type(KITTY_ESCAPE, () => true, 'the Esc is pressed');
    saving.release();
    await app.type('', closedOnTerminal, 'the kept Esc closed the settings screen');
    await app.settled();
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    expectAltBeforeSettings(app.bytes().slice(from));
    expectRestored(app, from, before, lines);
  });

  it('R1.1: screen-reader display, which runs in scrollback mode, shows the terminal as it was when /config closes', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { tui: { screenReader: true } });
    const app = await withChat(place, 'scrollback', await realTuiPort(place));
    const before = app.screen();
    const lines = app.everyLine().length;
    const from = app.bytes().length;
    await openOnTerminal(app);
    expectAltBeforeSettings(app.bytes().slice(from));
    await app.type(KITTY_ESCAPE, closedOnTerminal, 'the settings screen closed');
    await app.settled();
    expectRestored(app, from, before, lines);
  });

  it('R1.1, case 38: a run\'s rows that settle while /config is open in scrollback mode are in the normal screen after it closes, each once and in order, under the rows shown before', async () => {
    const place = freshPlace();
    const app = await startOnModedTerminal({ columns: 100, rows: 30, screen: 'scrollback' }, { settingsPlace: { home: place.home, projectDir: place.project } });
    onTestFinished(() => app.close());
    await app.settled();
    await app.type(QUESTION, (shown) => onTerminal(shown, QUESTION), 'the question is typed');
    await app.type(KEYS.enter, () => true, 'the question is sent');
    await pollUntil(async () => app.backend.followed.length === 1, { description: 'the run is followed', boundMs: FRAME_BOUND_MS });
    const parts = ['first part of the answer', 'second part of the answer', 'third part of the answer'];
    app.backend.emit(runFrame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: parts[0] }));
    await app.type('', (shown) => onTerminal(shown, parts[0] ?? ''), 'the first part is shown');
    const from = app.bytes().length;
    await openOnTerminal(app, false);
    app.backend.emit(runFrame({ type: 'agent.message.delta', attempt: 0, itemId: 'm2', text: parts[1] }));
    await app.type('', () => true, 'the second part was given');
    app.backend.emit(runFrame({ type: 'agent.message.delta', attempt: 0, itemId: 'm3', text: parts[2] }));
    app.backend.finish(runView());
    await app.settled();
    await app.type(KITTY_ESCAPE, (shown) => closedOnTerminal(shown) && onTerminal(shown, parts[2] ?? ''), 'the settings screen closed');
    await app.settled();
    const written = app.bytes().slice(from);
    const enterAt = written.indexOf(ALT_ENTER);
    const leaveAt = written.lastIndexOf(ALT_LEAVE);
    expect(enterAt).toBeGreaterThanOrEqual(0);
    expect(leaveAt).toBeGreaterThan(enterAt);
    for (const part of parts.slice(1)) {
      const between = written.slice(enterAt, leaveAt);
      expect(between.includes(part)).toBe(false);
      expect(written.indexOf(part, leaveAt)).toBeGreaterThan(leaveAt);
    }
    const buffer = app.everyLine();
    const rows = [QUESTION, ...parts].map((text) => buffer.flatMap((line, index) => (line.includes(text) ? [index] : [])));
    expect(rows.map((found) => found.length)).toEqual([1, 1, 1, 1]);
    const order = rows.map((found) => found[0] ?? -1);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    expect(buffer.filter((line) => line.includes(TITLE_ROW) || line.includes(SETTINGS_ROW) || line.includes(LIST_HINT))).toEqual([]);
    const after = buffer.slice((order.at(-1) ?? 0) + 1).find((line) => line.trim() !== '') ?? '';
    expect(after).toMatch(/^\s*(╭|│ >|> |>$|\s*▭ )/);
  });

  it('R1.1 at real timing: with no run, /config, Enter and Esc sent at once erase the live rows before the switch, write nothing of the settings screen after it, and leave the terminal as before', async () => {
    const place = freshPlace();
    const app = await withChat(place, 'scrollback');
    const before = app.everyLine();
    const beforeScreen = app.screen();
    const from = app.bytes().length;
    await app.type(`/config${KEYS.enter}`, (shown) => onTerminal(shown, TITLE_ROW) || app.bytes().slice(from).includes(ALT_ENTER), 'the settings screen is asked for');
    await app.type(KITTY_ESCAPE, closedOnTerminal, 'the settings screen closed');
    await app.settled();
    const written = app.bytes();
    await expectSwitchesInOrder(written, from);
    const replayed = await replay(written);
    expect(replayed.everyLine()).toEqual(before);
    expect(replayed.text()).toEqual(beforeScreen);
    replayed.dispose();
  });

  it('R1.1 at real timing: while a run streams parts back to back, /config with Enter at once and an Esc during the stream erase the live rows before each switch and write no settings row after the leave', async () => {
    const place = freshPlace();
    const app = await startOnModedTerminal({ columns: 100, rows: 30, screen: 'scrollback' }, { settingsPlace: { home: place.home, projectDir: place.project } });
    onTestFinished(() => app.close());
    await app.settled();
    await app.type(QUESTION, (shown) => onTerminal(shown, QUESTION), 'the question is typed');
    await app.type(KEYS.enter, () => true, 'the question is sent');
    await pollUntil(async () => app.backend.followed.length === 1, { description: 'the run is followed', boundMs: FRAME_BOUND_MS });
    const part = (index: number): string => `streamed part ${String(index).padStart(2, '0')}`;
    let sent = 0;
    const stream = async (count: number): Promise<void> => {
      for (let index = 0; index < count; index += 1) {
        app.backend.emit(runFrame({ type: 'agent.message.delta', attempt: 0, itemId: `m${sent}`, text: part(sent) }));
        sent += 1;
        await app.type('', () => true, 'a part was written');
      }
    };
    await stream(3);
    await app.type('', (shown) => onTerminal(shown, part(2)), 'the first parts are shown');
    const from = app.bytes().length;
    const opening = stream(20);
    await app.type(`/config${KEYS.enter}`, () => true, 'the settings screen is asked for');
    await opening;
    await app.type('', (shown) => onTerminal(shown, TITLE_ROW), 'the settings screen opened');
    const closing = stream(20);
    await app.type(KITTY_ESCAPE, () => true, 'the Esc is pressed');
    await closing;
    app.backend.finish(runView());
    await app.type('', (shown) => closedOnTerminal(shown) && onTerminal(shown, part(sent - 1)), 'the settings screen closed after the stream');
    await app.settled();
    await expectSwitchesInOrder(app.bytes(), from);
    const buffer = app.everyLine();
    const found = Array.from({ length: sent }, (_, index) => buffer.flatMap((line, at) => (line.includes(part(index)) ? [at] : [])));
    expect(found.map((rows) => rows.length)).toEqual(Array.from({ length: sent }, () => 1));
    const order = found.map((rows) => rows[0] ?? -1);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    expect(buffer.filter((line) => line.includes(TITLE_ROW) || line.includes(SETTINGS_ROW) || line.includes(LIST_HINT))).toEqual([]);
  });

  const lentWhileOpen = async (foreign: readonly string[]) => {
    const place = freshPlace();
    const app = await withChat(place, 'scrollback');
    const before = app.everyLine();
    const beforeScreen = app.screen();
    await openOnTerminal(app);
    const lent = app.lend(foreign.map((line) => `${line}\r\n`).join(''));
    await app.settled();
    const whileLent = lent.writtenWhileLent();
    const back = app.bytes().length;
    await lent.giveBack();
    const redrawnScreen = await app.type('', (shown) => onTerminal(shown, TITLE_ROW) && onTerminal(shown, LIST_HINT), 'the settings screen is drawn again');
    await app.settled();
    const redrawn = app.bytes().slice(back);
    const enabledAfterReturn = app.modes().at(-1) ?? [];
    await app.type(KITTY_ESCAPE, closedOnTerminal, 'the settings screen closed');
    await app.settled();
    return { app, before, beforeScreen, whileLent, redrawn, redrawnScreen, enabledAfterReturn };
  };

  const expectLentAndBack = (given: Awaited<ReturnType<typeof lentWhileOpen>>): void => {
    expect(given.whileLent).toBe('');
    expect(given.enabledAfterReturn).toContain('alt-screen');
    expect(onTerminal(given.redrawnScreen, TITLE_ROW)).toBe(true);
    expect(given.redrawn.includes(ALT_LEAVE)).toBe(false);
  };

  const lentWithoutSettings = async (foreign: readonly string[]): Promise<ModedTerminalApp> => {
    const app = await withChat(freshPlace(), 'scrollback');
    const lent = app.lend(foreign.map((line) => `${line}\r\n`).join(''));
    await app.settled();
    await lent.giveBack();
    await app.type('', closedOnTerminal, 'the chat is drawn again');
    await app.settled();
    return app;
  };

  const expectAsWithoutSettings = async (given: Awaited<ReturnType<typeof lentWhileOpen>>, foreign: readonly string[]): Promise<void> => {
    const control = await lentWithoutSettings(foreign);
    const after = given.app.everyLine();
    expect(foreign.map((line) => control.everyLine().filter((shown) => shown.includes(line)).length)).toEqual(foreign.map(() => 1));
    expect(foreign.map((line) => after.filter((shown) => shown.includes(line)).length)).toEqual(foreign.map(() => 1));
    expect(after).toEqual(control.everyLine());
    expect(given.app.screen()).toEqual(control.screen());
  };

  it('R1.1: when the terminal is lent to a program while /config is open in scrollback mode, the product writes nothing until it is back, then draws the settings screen again in the alternate screen, and Esc leaves the terminal as before', async () => {
    const given = await lentWhileOpen([]);
    expectLentAndBack(given);
    expect(given.app.everyLine()).toEqual(given.before);
    expect(given.app.screen()).toEqual(given.beforeScreen);
  });

  it('R1.1: lines a lent program printed in the normal screen while /config was open end up, after the close, exactly as the same lend leaves them with /config never opened', async () => {
    const foreign = ['waiting for the editor', 'the editor closed'];
    const given = await lentWhileOpen(foreign);
    expectLentAndBack(given);
    await expectAsWithoutSettings(given, foreign);
  });

  it('R1.1: in fullscreen mode opening and closing /config writes no alternate-screen enter or leave, the terminal staying in it', async () => {
    const place = freshPlace();
    const app = await withChat(place, 'fullscreen');
    const from = app.bytes().length;
    const modesFrom = app.modes().length;
    await openOnTerminal(app);
    await app.type(KITTY_ESCAPE, closedOnTerminal, 'the settings screen closed');
    await app.settled();
    const written = app.bytes().slice(from);
    expect(written.includes(ALT_ENTER)).toBe(false);
    expect(written.includes(ALT_LEAVE)).toBe(false);
    expect(app.modes().slice(modesFrom).every((enabled) => enabled.includes('alt-screen'))).toBe(true);
  });

  it('case 36: scrollback mode enters no mouse mode while /config is open', async () => {
    const place = freshPlace();
    const app = await withChat(place, 'scrollback');
    const from = app.bytes().length;
    const modesFrom = app.modes().length;
    await openOnTerminal(app);
    await app.type(KITTY_ESCAPE, closedOnTerminal, 'the settings screen closed');
    await app.settled();
    expect(app.bytes().slice(from).includes(MOUSE_ENTER)).toBe(false);
    expect(app.modes().slice(modesFrom).some((enabled) => enabled.includes('mouse'))).toBe(false);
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

describe('no update handover while the settings screen is open', () => {
  const moving = () => {
    const surfaces: TuiSurface[] = [];
    const port: TuiMovePort = {
      attach: (surface) => {
        surfaces.push(surface);
        return () => undefined;
      },
      check: () => undefined,
      probe: () => undefined,
    };
    const surface = (): TuiSurface => {
      const found = surfaces.at(-1);
      if (found === undefined) throw new Error('the app attached no surface');
      return found;
    };
    return { port, surface };
  };

  it('is not quiet in scrollback mode at any write from the Enter of /config until the alternate screen is left after Esc, and is quiet once the chat is drawn again', async () => {
    const move = moving();
    const place = freshPlace();
    const recorded: { text: string; quiet: boolean }[] = [];
    let recording = false;
    const app = await startOnModedTerminal(
      { columns: 100, rows: 30, screen: 'scrollback' },
      { settingsPlace: { home: place.home, projectDir: place.project } },
      { move: move.port, onWrite: (text) => void (recording && recorded.push({ text, quiet: move.surface().quiet('live') })) },
    );
    onTestFinished(() => app.close());
    await app.settled();
    expect(move.surface().quiet('live')).toBe(true);
    await app.type('/config', (shown) => onTerminal(shown, '/config'), 'the command is typed');
    await app.settled();
    recording = true;
    await app.type(KEYS.enter, (shown) => onTerminal(shown, TITLE_ROW) && onTerminal(shown, LIST_HINT), 'the settings screen opened');
    await app.settled();
    const escAt = recorded.length;
    await app.type(KITTY_ESCAPE, closedOnTerminal, 'the settings screen closed');
    await app.settled();
    recording = false;
    const leaveAt = recorded.findIndex((written, index) => index >= escAt && written.text.includes(ALT_LEAVE));
    expect(recorded.length).toBeGreaterThan(0);
    expect(leaveAt).toBeGreaterThanOrEqual(0);
    expect(recorded.slice(0, leaveAt).flatMap((written, index) => (written.quiet ? [index] : []))).toEqual([]);
    expect(move.surface().quiet('live')).toBe(true);
  });

  for (const screen of ['fullscreen', 'scrollback'] as const) {
    it(`is not quiet with /config open and nothing else on screen in ${screen} mode, and is quiet again after Esc`, async () => {
      const move = moving();
      const driver = await begin(freshPlace(), { extra: { move: move.port }, screen: { screen, columns: 100, rows: 30 } });
      expect(move.surface().quiet('live')).toBe(true);
      await openSettings(driver);
      expect(move.surface().quiet('live')).toBe(false);
      await driver.step(KEYS.escape, chatShown);
      expect(move.surface().quiet('live')).toBe(true);
      driver.app.unmount();
    });
  }
});

describe('a question that waited behind /config in scrollback mode (cases 39 and 15, R4.3, R4.2)', () => {
  const polls = async (count: number): Promise<void> => {
    let seen = 0;
    await pollUntil(
      async () => {
        seen += 1;
        return seen >= count;
      },
      { description: `${count} polls`, boundMs: FRAME_BOUND_MS },
    );
  };

  const workingOnTerminal = async (): Promise<ModedTerminalApp> => {
    const place = freshPlace();
    const app = await startOnModedTerminal({ columns: 100, rows: 30, screen: 'scrollback' }, { settingsPlace: { home: place.home, projectDir: place.project } });
    onTestFinished(() => app.close());
    await app.settled();
    await app.type(QUESTION, (shown) => onTerminal(shown, QUESTION), 'the question is typed');
    await app.type(KEYS.enter, () => true, 'the question is sent');
    await pollUntil(async () => app.backend.followed.length === 1, { description: 'the run is followed', boundMs: FRAME_BOUND_MS });
    app.backend.emit(runFrame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: ANSWER }));
    await app.type('', (shown) => onTerminal(shown, ANSWER), 'the answer is shown');
    return app;
  };

  const questionDrawn = (shown: readonly string[]): boolean => onTerminal(shown, APPROVAL) && !onTerminal(shown, TITLE_ROW);

  const waitingBehindSettings = async (): Promise<ModedTerminalApp> => {
    const app = await workingOnTerminal();
    await openOnTerminal(app, false);
    ask(app.backend);
    await polls(20);
    expect(onTerminal(app.screen(), APPROVAL)).toBe(false);
    expect(onTerminal(app.screen(), TITLE_ROW)).toBe(true);
    return app;
  };

  const keptBehindSaveOnTerminal = async (): Promise<{ app: ModedTerminalApp; saving: Held }> => {
    const app = await workingOnTerminal();
    await openOnTerminal(app, false);
    await app.type(KEYS.end, selectedOnTerminal('Automatic updates'), 'the last row is selected');
    ask(app.backend);
    await polls(20);
    const saving = hold(app.backend, 'editSettings');
    await app.type(KEYS.right, () => true, 'the step is pressed');
    await pollUntil(async () => saving.calls() === 1, { description: 'the step save started', boundMs: FRAME_BOUND_MS });
    return { app, saving };
  };

  const keptDraftRows = (shown: readonly string[]): string[] => shown.map((line) => line.replace(/^[│\s]*/, '').trimEnd()).filter((line) => line.includes(KEPT_DRAFT_LABEL));

  it('case 39 in scrollback mode: the question is not drawn while /config is open, is written only after the alternate screen is left, stands under the chat in the normal screen, and a 1 pressed then answers it', async () => {
    const app = await waitingBehindSettings();
    const from = app.bytes().length;
    await app.type(KITTY_ESCAPE, questionDrawn, 'the question is drawn after the close');
    const written = app.bytes().slice(from);
    const leaveAt = written.indexOf(ALT_LEAVE);
    expect(leaveAt).toBeGreaterThanOrEqual(0);
    expect(written.slice(0, leaveAt).includes('Permission requested')).toBe(false);
    expect(written.indexOf('Permission requested', leaveAt)).toBeGreaterThan(leaveAt);
    const buffer = app.everyLine();
    expect([QUESTION, ANSWER].map((text) => buffer.filter((line) => line.includes(text)).length)).toEqual([1, 1]);
    expect(buffer.findIndex((line) => line.includes('Permission requested'))).toBeGreaterThan(buffer.findIndex((line) => line.includes(ANSWER)));
    expect(buffer.filter((line) => [TITLE_ROW, SETTINGS_ROW, 'Search settings', '↑/↓ to move'].some((text) => line.includes(text)))).toEqual([]);
    expect(approvals(app.backend)).toEqual([]);
    await app.type('1', () => approvals(app.backend).length > 0, 'the 1 answered the question');
    expect(approvals(app.backend)).toEqual(['approve:ap1:o1']);
  });

  it('R4.3 in scrollback mode: a 1 kept behind a held save and a kept Esc does not answer the question, goes to the chat draft, and a 1 pressed then answers it', async () => {
    const { app, saving } = await keptBehindSaveOnTerminal();
    await app.type(`${KITTY_ESCAPE}1`, () => true, 'Esc and 1 are pressed during the save');
    await polls(20);
    expect(approvals(app.backend)).toEqual([]);
    saving.release();
    await app.type('', (shown) => keptDraftRows(shown).length > 0 || approvals(app.backend).length > 0, 'the kept inputs were handed over');
    await polls(20);
    expect(approvals(app.backend)).toEqual([]);
    expect(questionDrawn(app.screen())).toBe(true);
    expect(keptDraftRows(app.screen())).toEqual([`${KEPT_DRAFT_LABEL}1`]);
    await app.type('1', () => approvals(app.backend).length > 0, 'the fresh 1 answered the question');
    expect(approvals(app.backend)).toEqual(['approve:ap1:o1']);
  });

  it('R4.3 in scrollback mode: an Enter kept behind a held save and a kept Esc does not answer the question and puts nothing in the draft', async () => {
    const { app, saving } = await keptBehindSaveOnTerminal();
    await app.type(`${KITTY_ESCAPE}${KEYS.enter}`, () => true, 'Esc and Enter are pressed during the save');
    await polls(20);
    saving.release();
    await app.type('', (shown) => questionDrawn(shown) || approvals(app.backend).length > 0, 'the screen closed');
    await polls(40);
    expect(approvals(app.backend)).toEqual([]);
    expect(questionDrawn(app.screen())).toBe(true);
    expect(keptDraftRows(app.screen())).toEqual([]);
  });

  it('R4.2 in scrollback mode: a 1 written right after the Esc, before the question is drawn, does not answer it and goes to the chat draft', async () => {
    const app = await waitingBehindSettings();
    await app.type(`${KITTY_ESCAPE}1`, (shown) => questionDrawn(shown) || approvals(app.backend).length > 0, 'the question is drawn');
    await polls(40);
    expect(approvals(app.backend)).toEqual([]);
    expect(keptDraftRows(app.screen())).toEqual([`${KEPT_DRAFT_LABEL}1`]);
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

  it('R4.3, R4.2 "Closed, inputs still kept": a 1 kept behind a save and a kept Esc does not answer the waiting question, it goes to the chat draft, and a 1 pressed on the drawn question answers it', async () => {
    const place = freshPlace();
    const driver = await keptBehindSave(place);
    driver.app.stdin.write(KEYS.escape);
    driver.app.stdin.write('1');
    await driver.pause(300);
    expect(approvals(driver.backend)).toEqual([]);
    driver.saving.release();
    await driver.until((frame) => frame.includes(`${KEPT_DRAFT_LABEL}1`) || approvals(driver.backend).length > 0, 'the kept inputs were handed over');
    await driver.settled();
    const shown = driver.frameNow();
    expect(approvals(driver.backend)).toEqual([]);
    expect(settingsOpen(shown)).toBe(false);
    expect(shown).toContain(APPROVAL);
    expect(shown).toContain(`${KEPT_DRAFT_LABEL}1`);
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    driver.app.stdin.write('1');
    await driver.until(() => approvals(driver.backend).length > 0, 'the fresh 1 answered the question');
    expect(approvals(driver.backend)).toEqual(['approve:ap1:o1']);
    driver.app.unmount();
  });

  it('R4.3, R4.2 "Closed, inputs still kept": an Enter kept behind a save and a kept Esc does not answer the waiting question and puts nothing in the draft, and an Enter pressed on the drawn question answers it', async () => {
    const place = freshPlace();
    const driver = await keptBehindSave(place);
    driver.app.stdin.write(KEYS.escape);
    driver.app.stdin.write(KEYS.enter);
    await driver.pause(300);
    driver.saving.release();
    await driver.until((frame) => (!settingsOpen(frame) && frame.includes(APPROVAL)) || approvals(driver.backend).length > 0, 'the screen closed');
    await driver.settled();
    await driver.pause(300);
    const shown = driver.frameNow();
    expect(approvals(driver.backend)).toEqual([]);
    expect(shown).toContain(APPROVAL);
    expect(shown).not.toContain(KEPT_DRAFT_LABEL);
    driver.app.stdin.write(KEYS.enter);
    await driver.until(() => approvals(driver.backend).length > 0, 'the fresh Enter answered the question');
    expect(approvals(driver.backend)).toEqual(['approve:ap1:o1']);
    driver.app.unmount();
  });

  it('R4.3, R4.2 "Closed, inputs still kept": a paste kept behind a save and a kept Esc goes to the chat draft and does not answer the waiting question', async () => {
    const place = freshPlace();
    const driver = await keptBehindSave(place);
    driver.app.stdin.write(KEYS.escape);
    driver.app.stdin.write(`${ESC}[200~yes${ESC}[201~`);
    await driver.pause(300);
    driver.saving.release();
    await driver.until((frame) => (!settingsOpen(frame) && frame.includes(APPROVAL)) || approvals(driver.backend).length > 0, 'the screen closed');
    await driver.settled();
    await driver.pause(300);
    const shown = driver.frameNow();
    expect(approvals(driver.backend)).toEqual([]);
    expect(shown).toContain(APPROVAL);
    expect(linesOf(columnOf(shown, SETTINGS_TEST_COLUMNS).join('\n')).map((line) => line.trim()).filter((line) => line.includes(KEPT_DRAFT_LABEL))).toEqual([`${KEPT_DRAFT_LABEL}yes`]);
    driver.app.unmount();
  });

  it('R4.2 "unless a screen the product raised is showing": a 1 pressed on the drawn question answers it at once while typed characters kept behind a save are still being handed over', async () => {
    const place = freshPlace();
    const driver = await keptBehindSave(place);
    const typed = 'abcdefghijkl';
    driver.app.stdin.write(KEYS.escape);
    for (const character of typed) driver.app.stdin.write(character);
    await driver.pause(300);
    const since = driver.mark();
    driver.saving.release();
    await driver.until((frame) => (!settingsOpen(frame) && frame.includes(APPROVAL)) || approvals(driver.backend).length > 0, 'the question is drawn');
    driver.app.stdin.write('1');
    await driver.until(() => approvals(driver.backend).length > 0, 'the fresh 1 answered the question');
    const answeredAt = since().findIndex((frame) => !settingsOpen(frame) && !frame.includes(APPROVAL));
    const beforeAnswer = answeredAt < 0 ? since() : since().slice(0, answeredAt);
    expect(approvals(driver.backend)).toEqual(['approve:ap1:o1']);
    expect(beforeAnswer.some((frame) => frame.includes(`${KEPT_DRAFT_LABEL}${typed}`))).toBe(false);
    driver.backend.emit(runFrame({ type: 'tool.permission.resolved', approvalId: 'ap1', optionId: 'o1' }));
    await driver.untilShown((frame) => !frame.includes(APPROVAL));
    await driver.settled();
    await driver.pause(300);
    expect(linesOf(columnOf(driver.frameNow(), SETTINGS_TEST_COLUMNS).join('\n')).map((line) => line.trim()).filter((line) => line.includes(typed))).toEqual([typed]);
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
    driver.app.stdin.write('3');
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
    driver.app.stdin.write('3');
    await driver.untilShown((frame) => !LIMIT_LIST(frame));
    expect(LIMIT_LIST(driver.frameNow())).toBe(false);
    expect(settingsOpen(driver.frameNow())).toBe(true);
    expect(rowValueOf(driver.frameNow(), 'Automatic updates')).toBe('on');
    saving.release();
    await driver.untilShown(rowShows('Automatic updates', 'off'));
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    driver.app.unmount();
  });

  const limitRow = (frame: string): string => linesOf(frame).find((line) => /^\s*› /.test(line) && (line.includes('Manage usage') || line.includes('Dismiss') || /\d\./.test(line))) ?? '';

  const raisedOverKept = async (place: ReturnType<typeof freshPlace>, kept: string): Promise<{ driver: AtRealTiming; saving: Held; before: string }> => {
    const driver = await begin(place);
    await working(driver);
    await openSettings(driver);
    await toLast(driver, 'Automatic updates');
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    await driver.until(() => saving.calls() === 1, 'the step save started');
    driver.app.stdin.write(kept);
    await driver.pause(50);
    driver.backend.finish(USAGE_LIMIT);
    const raised = await driver.untilShown(LIMIT_LIST);
    await driver.settled();
    const before = limitRow(raised);
    expect(before).not.toBe('');
    await driver.pause(300);
    expect(LIMIT_LIST(driver.frameNow())).toBe(true);
    expect(limitRow(driver.frameNow())).toBe(before);
    expect(isSelected('Automatic updates')(driver.frameNow())).toBe(true);
    expect(rowValueOf(driver.frameNow(), 'Automatic updates')).toBe('on');
    return { driver, saving, before };
  };

  it('R4.3, R4.2 "A screen the product raised is showing": a ↓ kept behind a held save does not move the raised usage-limit list once the save ends, and a ↓ pressed then does', async () => {
    const place = freshPlace();
    const { driver, saving, before } = await raisedOverKept(place, KEYS.down);
    saving.release();
    await driver.until(() => fs.existsSync(place.userFile), 'the step save is written');
    await driver.settled();
    await driver.pause(300);
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    expect(LIMIT_LIST(driver.frameNow())).toBe(true);
    expect(limitRow(driver.frameNow())).toBe(before);
    driver.app.stdin.write(KEYS.down);
    const moved = await driver.until((frame) => limitRow(frame) !== before, 'the fresh ↓ moved the list');
    expect(LIMIT_LIST(moved)).toBe(true);
    expect(limitRow(moved)).not.toBe('');
    driver.app.stdin.write('3');
    await driver.untilShown((frame) => !LIMIT_LIST(frame) && settingsOpen(frame) && frame.includes(LIST_HINT));
    await driver.settled();
    expect(isSelected('Automatic updates')(driver.frameNow())).toBe(true);
    driver.app.unmount();
  });

  it('R4.3, R4.2 "A screen the product raised is showing": an Enter kept behind a held save does not answer the raised usage-limit list once the save ends', async () => {
    const place = freshPlace();
    const { driver, saving, before } = await raisedOverKept(place, KEYS.enter);
    saving.release();
    await driver.until(() => fs.existsSync(place.userFile), 'the step save is written');
    await driver.settled();
    await driver.pause(300);
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    expect(LIMIT_LIST(driver.frameNow())).toBe(true);
    expect(limitRow(driver.frameNow())).toBe(before);
    expect(driver.backend.openedUrls).toEqual([]);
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
    driver.app.stdin.write('3');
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
    expect(inputLineOf(after, SETTINGS_TEST_COLUMNS).trimEnd()).toBe('Ask anything');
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

describe('a resize of the terminal while /config is open (case 43, R1.1)', () => {
  type Size = { readonly columns: number; readonly rows: number };
  type Setup = 'list' | 'searched' | 'sub';
  const START: Size = { columns: 80, rows: 30 };
  const ERASE_UP = `${ESC}[2K${ESC}[1A`;
  const SEARCH_TEXT = 'auto';
  const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, 'g');

  const settingsDrawn = (shown: readonly string[]): boolean => onTerminal(shown, TITLE_ROW) && onTerminal(shown, 'Search settings') && onTerminal(shown, '↑/↓ to move');

  const selectedRowOf = (shown: readonly string[]): string => shown.find((line) => /^[│\s]*› /.test(line)) ?? '';

  const intoState = async (app: ModedTerminalApp, setup: Setup): Promise<void> => {
    if (setup === 'searched') {
      await app.type(SEARCH_TEXT, (shown) => shown.some((line) => line.includes(`│ ${SEARCH_TEXT}`)), 'the search holds text');
      await app.settled();
      const first = selectedRowOf(app.screen());
      await app.type(KEYS.down, (shown) => selectedRowOf(shown) !== '' && selectedRowOf(shown) !== first, 'a row other than the first is selected');
      await app.settled();
    }
    if (setup === 'sub') {
      await app.type(KEYS.up, (shown) => onTerminal(shown, '←/→ to switch tabs'), 'the tabs are focused');
      await app.type(KEYS.right, (shown) => onTerminal(shown, 'Open the settings file'), 'the Advanced tab is shown');
      await app.type(KEYS.down, selectedOnTerminal('Open the settings file'), 'the first row is selected');
      await app.type(KEYS.down.repeat(ADVANCED_LABELS.indexOf('Forget after (days)')), selectedOnTerminal('Forget after (days)'), 'the number row is selected');
      await app.type(KEYS.enter, (shown) => onTerminal(shown, 'a whole number from 1'), 'the input box opened');
      await app.settled();
    }
  };

  const openAt = async (screen: 'fullscreen' | 'scrollback', size: Size, setup: Setup): Promise<ModedTerminalApp> => {
    const app = await withChat(freshPlace(), screen, undefined, size);
    await app.type('/config', (shown) => onTerminal(shown, '/config'), 'the command is typed');
    await app.type(KEYS.enter, settingsDrawn, 'the settings screen opened');
    await app.settled();
    await intoState(app, setup);
    return app;
  };

  const rowsDiffering = (actual: readonly string[], expected: readonly string[]): string => {
    const length = Math.max(actual.length, expected.length);
    const differing = Array.from({ length }, (_, row) => row).filter((row) => actual[row] !== expected[row]);
    if (differing.length === 0) return 'none';
    return differing.map((row) => `row ${row + 1}: ${JSON.stringify(actual[row])} where the control shows ${JSON.stringify(expected[row])}`).join('\n');
  };

  const resizeThrough = async (app: ModedTerminalApp, sizes: readonly Size[]): Promise<void> => {
    for (const size of sizes) {
      await app.resize(size.columns, size.rows);
      await app.settled();
    }
  };

  const expectNothingOutsideSpans = (bytes: string, from: number): void => {
    const enters = indexesOf(bytes, ALT_ENTER, 0);
    const leaves = indexesOf(bytes, ALT_LEAVE, 0);
    expect(enters.filter((at) => at < from).length).toBe(1);
    const outside = leaves.filter((leaveAt) => leaveAt >= from).map((leaveAt) => bytes.slice(leaveAt, enters.find((at) => at > leaveAt) ?? bytes.length));
    expect(outside.flatMap((part) => [TITLE_ROW, SETTINGS_ROW, LIST_HINT, 'Search settings', HOME_CURSOR].filter((text) => part.replaceAll(CLEAR_SCREEN_AND_HISTORY, '').includes(text)))).toEqual([]);
  };

  const sequences: readonly { readonly name: string; readonly sizes: readonly Size[] }[] = [
    { name: 'a width shrink 80×30 → 60×30', sizes: [{ columns: 60, rows: 30 }] },
    { name: 'a width shrink and grow back 80×30 → 60×30 → 80×30', sizes: [{ columns: 60, rows: 30 }, { columns: 80, rows: 30 }] },
    { name: 'a width and height change 80×30 → 100×24 → 80×30', sizes: [{ columns: 100, rows: 24 }, { columns: 80, rows: 30 }] },
    { name: 'a height-only change 80×30 → 80×20 → 80×30', sizes: [{ columns: 80, rows: 20 }, { columns: 80, rows: 30 }] },
  ];

  it('the harness resize behaves as the real terminal: a width decrease erases up, draws a frame of the old width, then patches it from a cursor-up', async () => {
    const app = await openAt('fullscreen', START, 'list');
    const from = app.bytes().length;
    await app.resize(60, 30);
    await app.settled();
    const written = app.bytes().slice(from);
    const eraseRun = written.match(new RegExp(`(?:${ERASE_UP.replaceAll('[', '\\[')})+`))?.[0] ?? '';
    expect(eraseRun.length / ERASE_UP.length).toBeGreaterThanOrEqual(START.rows - 1);
    const afterErase = written.slice(written.indexOf(eraseRun) + eraseRun.length);
    expect(afterErase.split('\n').some((line) => line.replace(ANSI, '').replace(/\s+$/, '').length > 60)).toBe(true);
    expect(/\u001b\[\d*A/.test(afterErase)).toBe(true);
  });

  for (const screen of ['fullscreen', 'scrollback'] as const) {
    for (const sequence of sequences) {
      it(`${sequence.name} in ${screen} mode leaves the settings screen as a session started at that size shows it`, async () => {
        const app = await openAt(screen, START, 'list');
        const from = app.bytes().length;
        await resizeThrough(app, sequence.sizes);
        const target = sequence.sizes.at(-1) ?? START;
        const control = await openAt(screen, target, 'list');
        expect(rowsDiffering(app.screen(), control.screen())).toBe('none');
        if (screen === 'scrollback') expectNothingOutsideSpans(app.bytes(), from);
      });
    }

    for (const setup of ['sub', 'searched'] as const) {
      it(`80×30 → 100×24 → 80×30 in ${screen} mode with ${setup === 'sub' ? "a number row's input box open" : 'text in the search and a row other than the first selected'} leaves the screen as a session started at that size shows it`, async () => {
        const app = await openAt(screen, START, setup);
        const from = app.bytes().length;
        await resizeThrough(app, [{ columns: 100, rows: 24 }, { columns: 80, rows: 30 }]);
        const control = await openAt(screen, START, setup);
        expect(rowsDiffering(app.screen(), control.screen())).toBe('none');
        if (screen === 'scrollback') expectNothingOutsideSpans(app.bytes(), from);
      });
    }
  }

  it('a width shrink followed at once by Esc in fullscreen mode leaves the chat as a session started at that size shows it', async () => {
    const app = await openAt('fullscreen', START, 'list');
    await app.resize(60, 30);
    await app.type(KITTY_ESCAPE, closedOnTerminal, 'the settings screen closed');
    await app.settled();
    const control = await withChat(freshPlace(), 'fullscreen', undefined, { columns: 60, rows: 30 });
    expect(rowsDiffering(app.screen(), control.screen())).toBe('none');
  });

  it('a width shrink followed at once by Esc in scrollback mode leaves no settings row in the terminal and the chat rows each once', async () => {
    const app = await openAt('scrollback', START, 'list');
    const from = app.bytes().length;
    await app.resize(60, 30);
    await app.type(KITTY_ESCAPE, closedOnTerminal, 'the settings screen closed');
    await app.settled();
    const buffer = app.everyLine();
    expect(buffer.filter((line) => [TITLE_ROW, SETTINGS_ROW, 'Search settings', 'Output style', '↑/↓ to move'].some((text) => line.includes(text)))).toEqual([]);
    expect([QUESTION, ANSWER].map((text) => buffer.filter((line) => line.includes(text)).length)).toEqual([1, 1]);
    expectNothingOutsideSpans(app.bytes(), from);
  });

  it('a width shrink while the terminal is lent writes nothing, leaves no error note, and after the return shows the settings screen as a session started at that size', async () => {
    const app = await openAt('scrollback', START, 'list');
    const from = app.bytes().length;
    const lent = app.lend('');
    await app.resize(60, 30);
    await app.settled();
    expect(lent.writtenWhileLent()).toBe('');
    await lent.giveBack();
    await app.type('', settingsDrawn, 'the settings screen is drawn again');
    await app.settled();
    const control = await openAt('scrollback', { columns: 60, rows: 30 }, 'list');
    expect(rowsDiffering(app.screen(), control.screen())).toBe('none');
    expectNothingOutsideSpans(app.bytes(), from);
    await app.type(KITTY_ESCAPE, closedOnTerminal, 'the settings screen closed');
    await app.settled();
    expect(app.everyLine().filter((line) => /error|failed/i.test(line))).toEqual([]);
  });
});
