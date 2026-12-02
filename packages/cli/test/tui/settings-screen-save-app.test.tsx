import fs from 'node:fs';
import { ConfigError, TUI_THEMES } from '@momonga/config';
import { DEFAULT_LOCK_TIMEOUT_MS, LockWaitTimeoutError } from '@momonga/foundation';
import { describe, expect, it, vi } from 'vitest';
import type { ExternalEditorPort } from '../../src/tui/external-editor.ts';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { hold, inputLineOf, screenHead } from './keys-shown-screen.tsx';
import type { AtRealTiming } from './keys-shown-screen.tsx';
import { freshPlace, localFileOf, stored, writeSettings } from './settings-harness.tsx';
import type { Place } from './settings-harness.tsx';
import {
  ADVANCED_LABELS,
  APPLIES_NEXT_SESSION_TEXT,
  BUBBLEWRAP_UNUSABLE,
  CHAT_FOOTER,
  LIST_HINT,
  MXC_UNUSABLE,
  SANDBOX_QUESTION,
  TITLE_ROW,
  begin,
  chatShown,
  realTuiPort,
  descriptionAreaOf,
  descriptionOf,
  isSelected,
  linesOf,
  openSettings,
  rowShows,
  rowValueOf,
  searchBoxOf,
  selectedLine,
  settingsOpen,
  toLast,
} from './settings-screen-harness.tsx';

const SETTINGS_TEST_COLUMNS = 120;

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const DISK_FULL = 'the disk is full';

const failingOnce = (driver: AtRealTiming): { release(): void; calls(): number } => {
  const backend = driver.backend as unknown as { editSettings: (...given: unknown[]) => Promise<unknown> };
  const original = backend.editSettings;
  const gate = Promise.withResolvers<void>();
  let calls = 0;
  backend.editSettings = async (...given: unknown[]) => {
    calls += 1;
    if (calls > 1) return original.apply(backend, given);
    await gate.promise;
    throw new ConfigError(DISK_FULL);
  };
  return { release: () => gate.resolve(), calls: () => calls };
};

const noticeOf = (frame: string): string => {
  const lines = linesOf(frame);
  const box = lines.findIndex((line) => line.trimStart().startsWith('╭'));
  return lines.slice(1, box < 0 ? 2 : box).map((line) => line.trim()).filter((line) => line !== '').join(' ');
};

const oneLineNoticeOf = (frame: string): string => {
  const lines = linesOf(frame);
  expect(lines[0]?.trim()).toBe(TITLE_ROW);
  expect(lines.findIndex((line) => line.trimStart().startsWith('╭'))).toBe(2);
  return (lines[1] ?? '').trim();
};

const squashed = (text: string): string => text.replace(/\s+/g, '');

const failingWith = (driver: AtRealTiming, error: Error): { release(): void; calls(): number } => {
  const backend = driver.backend as unknown as { editSettings: (...given: unknown[]) => Promise<unknown> };
  const original = backend.editSettings;
  const gate = Promise.withResolvers<void>();
  let calls = 0;
  backend.editSettings = async (...given: unknown[]) => {
    calls += 1;
    if (calls > 1) return original.apply(backend, given);
    await gate.promise;
    throw error;
  };
  return { release: () => gate.resolve(), calls: () => calls };
};

const lockRanOut = (place: Place): LockWaitTimeoutError => new LockWaitTimeoutError(place.userFile, DEFAULT_LOCK_TIMEOUT_MS, String(process.pid));

const failingTuiPort = async (place: Place, error: Error): Promise<{ port: TuiSettingsPort; release(): void; calls(): number }> => {
  const real = await realTuiPort(place);
  const gate = Promise.withResolvers<void>();
  let calls = 0;
  const port: TuiSettingsPort = {
    initial: real.initial,
    save: async () => {
      calls += 1;
      await gate.promise;
      throw error;
    },
  };
  return { port, release: () => gate.resolve(), calls: () => calls };
};

const onAdvanced = async (driver: AtRealTiming, label: string): Promise<string> => {
  await openSettings(driver);
  await driver.step(KEYS.up, (frame) => frame.includes('←/→ to switch tabs'));
  await driver.step(KEYS.right, (frame) => frame.includes('Open the settings file'));
  await driver.step(KEYS.down, isSelected('Open the settings file'));
  return driver.step(KEYS.down.repeat(ADVANCED_LABELS.indexOf(label)), isSelected(label));
};

const PERMISSIONS_ROW = 'Start mode, rules and directories';
const START_MODE_SAVED = 'applies from the next session';
const SAVING_INDICATOR = 'saving the setting';

const toStartModeChooser = async (driver: AtRealTiming): Promise<void> => {
  await driver.step(KEYS.enter, (frame) => /› (1\. )?Start mode {2}/.test(frame));
  await driver.step(KEYS.enter, (frame) => frame.includes('Start mode') && /› (\d+\. )?manual/.test(frame));
  await driver.step(KEYS.down, (frame) => !/› (\d+\. )?manual/.test(frame));
};

const onUpdates = async (driver: AtRealTiming): Promise<string> => {
  await openSettings(driver);
  return toLast(driver, 'Automatic updates');
};

const sandboxRow = async (driver: AtRealTiming): Promise<string> => {
  await openSettings(driver);
  return driver.step(KEYS.end + KEYS.up, isSelected('Sandbox'));
};

describe('a row with a fixed set of values (cases 3 to 6)', () => {
  it('turns an on/off row over with → only once the save has ended, and back with Enter (case 3, case 20)', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onUpdates(driver);
    expect(rowValueOf(driver.frameNow(), 'Automatic updates')).toBe('on');
    const saving = hold(driver.backend, 'editSettings');
    const marked = driver.mark();
    driver.app.stdin.write(KEYS.right);
    await driver.pause(300);
    expect(saving.calls()).toBe(1);
    expect(rowValueOf(driver.frameNow(), 'Automatic updates')).toBe('on');
    for (const frame of marked()) {
      expect(frame).not.toContain('saving');
      expect(frame).not.toContain('Saving');
    }
    saving.release();
    await driver.untilShown(rowShows('Automatic updates', 'off'));
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    await driver.step(KEYS.enter, rowShows('Automatic updates', 'on'));
    expect(stored(place.userFile)).toEqual({ autoUpdates: true });
    await driver.step(KEYS.left, rowShows('Automatic updates', 'off'));
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    driver.app.unmount();
  });

  it('goes round a choice row with → from the last value to the first, and with ← the other way (case 4)', async () => {
    const place = freshPlace();
    const driver = await begin(place, { live: true });
    await openSettings(driver);
    await driver.step(KEYS.down.repeat(2), isSelected('Notify when a run ends or needs you'));
    const notify = 'Notify when a run ends or needs you';
    await driver.step(KEYS.right, rowShows(notify, 'bell'));
    expect(stored(place.userFile)).toEqual({ tui: { notify: 'bell' } });
    await driver.step(KEYS.right, rowShows(notify, 'off'));
    await driver.step(KEYS.right, rowShows(notify, 'auto'));
    await driver.step(KEYS.left, rowShows(notify, 'off'));
    await driver.step(KEYS.left, rowShows(notify, 'bell'));
    expect(stored(place.userFile)).toEqual({ tui: { notify: 'bell' } });
    driver.app.unmount();
  });

  for (const [name, key] of [['→', KEYS.right], ['←', KEYS.left], ['Enter', KEYS.enter]] as const) {
    it(`skips bubblewrap and mxc on macOS and asks before none with ${name}; No keeps seatbelt, Yes saves none (cases 5 and 6)`, async () => {
      const place = freshPlace();
      writeSettings(place.userFile, { sandbox: 'seatbelt' });
      const driver = await begin(place);
      const frame = await sandboxRow(driver);
      expect(rowValueOf(frame, 'Sandbox')).toBe('seatbelt');
      expect(descriptionAreaOf(frame)).toBe(`${descriptionOf('Sandbox')} ${BUBBLEWRAP_UNUSABLE} ${MXC_UNUSABLE}`);
      const question = await driver.step(key, SANDBOX_QUESTION);
      expect(question).toMatch(/› (1\. )?No/);
      expect(question).toContain('Yes');
      expect(question).toContain(TITLE_ROW);
      expect(question).not.toContain('bubblewrap  ');
      await driver.step(KEYS.enter, (shown) => !shown.includes(SANDBOX_QUESTION) && shown.includes(LIST_HINT));
      expect(rowValueOf(driver.frameNow(), 'Sandbox')).toBe('seatbelt');
      expect(stored(place.userFile)).toEqual({ sandbox: 'seatbelt' });
      await driver.step(key, SANDBOX_QUESTION);
      await driver.step(KEYS.escape, (shown) => !shown.includes(SANDBOX_QUESTION) && shown.includes(LIST_HINT));
      expect(stored(place.userFile)).toEqual({ sandbox: 'seatbelt' });
      await driver.step(key, SANDBOX_QUESTION);
      await driver.step(KEYS.down, (frame) => /› (2\. )?Yes/.test(frame));
      await driver.step(KEYS.enter, rowShows('Sandbox', 'none'));
      expect(stored(place.userFile)).toEqual({ sandbox: 'none' });
      driver.app.unmount();
    });
  }

  it('shows an unusable current Sandbox value as it is, says why, and steps to the next usable kind (case 46)', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { sandbox: 'bubblewrap' });
    const driver = await begin(place);
    const frame = await sandboxRow(driver);
    expect(rowValueOf(frame, 'Sandbox')).toBe('bubblewrap');
    expect(descriptionAreaOf(frame)).toContain(BUBBLEWRAP_UNUSABLE);
    await driver.step(KEYS.left, rowShows('Sandbox', 'seatbelt'));
    expect(stored(place.userFile)).toEqual({ sandbox: 'seatbelt' });
    driver.app.unmount();
  });

  it('asks before none from an unusable bubblewrap with →, skipping mxc (case 46)', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { sandbox: 'bubblewrap' });
    const driver = await begin(place);
    await sandboxRow(driver);
    await driver.step(KEYS.right, SANDBOX_QUESTION);
    driver.app.unmount();
  });

  it('on Linux with bwrap usable and seatbelt not, → from bubblewrap asks before none and the description names seatbelt and mxc (case 46)', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { sandbox: 'bubblewrap' });
    const driver = await begin(place, {
      options: {
        sandboxUsability: {
          seatbelt: { usable: false, reason: 'sandbox-exec is not available at /usr/bin/sandbox-exec; the sandbox launchers looked for are /usr/bin/sandbox-exec (seatbelt) and /usr/bin/bwrap (bubblewrap)' },
          bubblewrap: { usable: true },
        },
      },
    });
    const frame = await sandboxRow(driver);
    expect(descriptionAreaOf(frame)).toBe(`${descriptionOf('Sandbox')} seatbelt cannot be used here: sandbox-exec is not available at /usr/bin/sandbox-exec; the sandbox launchers looked for are /usr/bin/sandbox-exec (seatbelt) and /usr/bin/bwrap (bubblewrap) ${MXC_UNUSABLE}`);
    expect(frame).not.toContain('bubblewrap cannot be used here');
    await driver.step(KEYS.left, SANDBOX_QUESTION);
    driver.app.unmount();
  });
});

describe('rows that open a screen (cases 7 and 8)', () => {
  it('opens today’s input box at the bottom for a number row with the settings screen above, and comes back with the search and the selection (case 7)', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await openSettings(driver);
    await driver.step('Forget after', (frame) => searchBoxOf(frame).startsWith('Forget after'));
    const asked = await driver.step(KEYS.enter, 'a whole number from 1');
    expect(asked).toContain(TITLE_ROW);
    const lines = linesOf(asked);
    expect(lines.findIndex((line) => line.includes(TITLE_ROW))).toBeLessThan(lines.findIndex((line) => line.includes('a whole number from 1')));
    const back = await driver.step(KEYS.escape, (frame) => !frame.includes('a whole number from 1') && frame.includes(LIST_HINT.replace('esc: close', 'esc: clear the search')));
    expect(searchBoxOf(back).startsWith('Forget after')).toBe(true);
    expect(isSelected('Forget after (days)')(back)).toBe(true);
    expect(fs.existsSync(place.userFile)).toBe(false);
    driver.app.unmount();
  });

  it('opens a list editor and comes back to the same row and scroll of the Advanced tab (case 8)', async () => {
    const driver = await begin(freshPlace(), { screen: { columns: 120, rows: 30 } });
    await openSettings(driver);
    await driver.step(KEYS.up, (frame) => frame.includes('←/→ to switch tabs'));
    await driver.step(KEYS.right, (frame) => frame.includes('Open the settings file'));
    await driver.step(KEYS.down, isSelected('Open the settings file'));
    const at = await driver.step(KEYS.down.repeat(ADVANCED_LABELS.indexOf('Verification commands')), isSelected('Verification commands'));
    const listedBefore = linesOf(at).filter((line) => line.startsWith('  ') || line.startsWith('› '));
    await driver.step(KEYS.enter, 'Verification commands (user)');
    const back = await driver.step(KEYS.escape, (frame) => !frame.includes('Verification commands (user)') && frame.includes(LIST_HINT));
    expect(isSelected('Verification commands')(back)).toBe(true);
    expect(linesOf(back).filter((line) => line.startsWith('  ') || line.startsWith('› '))).toEqual(listedBefore);
    driver.app.unmount();
  });
});

describe('Save to: (cases 9 to 11)', () => {
  it('asks Save to: with the project file chosen for a row whose value comes from it; Esc changes nothing (case 9)', async () => {
    const place = freshPlace();
    writeSettings(place.projectFile, { context: { loopGuidance: true } });
    const driver = await begin(place);
    await openSettings(driver);
    const found = await driver.step('Loop guidance', (frame) => searchBoxOf(frame).startsWith('Loop guidance'));
    expect(rowValueOf(found, 'Loop guidance')).toBe('on (project file)');
    const target = await driver.step(KEYS.right, 'Save to:');
    expect(target).toMatch(/› (2\. )?project/);
    expect(target).toContain('user');
    expect(target).toContain('local');
    await driver.step(KEYS.escape, (frame) => !frame.includes('Save to:'));
    expect(rowValueOf(driver.frameNow(), 'Loop guidance')).toBe('on (project file)');
    expect(stored(place.projectFile)).toEqual({ context: { loopGuidance: true } });
    await driver.step(KEYS.right, 'Save to:');
    await driver.step(KEYS.enter, rowShows('Loop guidance', 'off (project file)'));
    expect(stored(place.projectFile)).toEqual({ context: { loopGuidance: false } });
    expect(fs.existsSync(place.userFile)).toBe(false);
    await driver.step(KEYS.enter, 'Save to:');
    driver.app.unmount();
  });

  it('keeps the value in effect with its note after a save to user that the local file overrides, and says so on the notice line (case 10)', async () => {
    const place = freshPlace();
    writeSettings(localFileOf(place), { context: { cachePrefix: true } });
    const driver = await begin(place);
    await openSettings(driver);
    await driver.step('Cache prefix', (frame) => searchBoxOf(frame).startsWith('Cache prefix'));
    await driver.step(KEYS.enter, (frame) => /› (3\. )?local/.test(frame));
    await driver.step(KEYS.up.repeat(2), (frame) => /› (1\. )?user/.test(frame));
    const frame = await driver.step(KEYS.enter, (shown) => shown.includes('Saved to user.') && !shown.includes('Save to:'));
    expect(noticeOf(frame).replaceAll(' ', '')).toBe(`Saved to user. local sets it in ${localFileOf(place)}, so the value in effect is still on.`.replaceAll(' ', ''));
    expect(rowValueOf(frame, 'Cache prefix')).toBe('on (local file)');
    expect(stored(place.userFile)).toEqual({ context: { cachePrefix: false } });
    driver.app.unmount();
  });

  it('writes a theme change to the user file without asking, keeps the local theme on the row and shows the override on the notice line (case 11)', async () => {
    const place = freshPlace();
    writeSettings(localFileOf(place), { tui: { theme: 'dark' } });
    const driver = await begin(place, { live: true });
    const opened = await openSettings(driver);
    expect(rowValueOf(opened, 'Theme')).toBe('dark (local file)');
    await driver.step(KEYS.down, isSelected('Theme'));
    const frame = await driver.step(KEYS.right, (shown) => shown.includes('Saved to user.'));
    expect(frame).not.toContain('Save to:');
    const next = TUI_THEMES[(TUI_THEMES.indexOf('dark') + 1) % TUI_THEMES.length];
    expect(stored(place.userFile)).toEqual({ tui: { theme: next } });
    expect(noticeOf(frame).replaceAll(' ', '')).toBe(`Saved to user. local sets it in ${localFileOf(place)}, so the value in effect is still dark.`.replaceAll(' ', ''));
    expect(rowValueOf(frame, 'Theme')).toBe('dark (local file)');
    driver.app.unmount();
  });
});

describe('input while a save runs (cases 12 to 19)', () => {
  it('acts on nothing while the save runs and then on every kept key in order (case 12)', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    const before = await onUpdates(driver);
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    await driver.pause(50);
    driver.app.stdin.write(KEYS.up);
    driver.app.stdin.write(KEYS.up);
    driver.app.stdin.write('mo');
    await driver.pause(300);
    expect(driver.frameNow()).toBe(before);
    saving.release();
    const after = await driver.untilShown((frame) => searchBoxOf(frame).startsWith('mo'));
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    expect(saving.calls()).toBe(1);
    expect(after).toContain('mo');
    driver.app.unmount();
  });

  it('moves after the save in the order the keys came', async () => {
    const driver = await begin(freshPlace());
    await onUpdates(driver);
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    await driver.pause(50);
    driver.app.stdin.write(KEYS.up);
    driver.app.stdin.write(KEYS.up);
    await driver.pause(300);
    expect(isSelected('Automatic updates')(driver.frameNow())).toBe(true);
    saving.release();
    await driver.untilShown(isSelected('Reasoning effort of a model with none saved'));
    expect(rowValueOf(driver.frameNow(), 'Automatic updates')).toBe('off');
    driver.app.unmount();
  });

  it('closes on an Esc kept during the save only after the save ends, and puts nothing in the chat (cases 13, 18, 19, 23)', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onUpdates(driver);
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    await driver.pause(50);
    driver.app.stdin.write(KEYS.escape);
    await driver.pause(300);
    expect(settingsOpen(driver.frameNow())).toBe(true);
    saving.release();
    const closed = await driver.untilShown(chatShown);
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    expect(closed).not.toContain('Automatic updates');
    expect(closed).not.toContain('autoUpdates');
    expect(closed).not.toContain('applies');
    expect(saving.calls()).toBe(1);
    driver.app.unmount();
  });

  it('closes at once on a kept Esc when the save fails, and the reason goes nowhere: not into the chat (case 14)', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onUpdates(driver);
    const failing = failingOnce(driver);
    driver.app.stdin.write(KEYS.right);
    await driver.pause(50);
    driver.app.stdin.write(KEYS.escape);
    await driver.pause(300);
    expect(settingsOpen(driver.frameNow())).toBe(true);
    failing.release();
    await driver.untilShown(chatShown);
    await driver.settled();
    expect(driver.frameNow()).not.toContain(DISK_FULL);
    expect(fs.existsSync(place.userFile)).toBe(false);
    await openSettings(driver);
    expect(oneLineNoticeOf(driver.frameNow())).toBe('');
    expect(driver.frameNow()).not.toContain(DISK_FULL);
    driver.app.unmount();
  });

  it('after → Esc a typed quickly during a save, closes after the save and leaves a in the input box (case 15)', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onUpdates(driver);
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    driver.app.stdin.write(KEYS.escape);
    driver.app.stdin.write('a');
    await driver.pause(300);
    expect(settingsOpen(driver.frameNow())).toBe(true);
    saving.release();
    await driver.untilShown((frame) => chatShown(frame) && inputLineOf(frame, SETTINGS_TEST_COLUMNS).trimEnd() === 'a');
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    driver.app.unmount();
  });

  it('keeps the old value on a failed save with the screen open, shows the reason until the next save ends (case 16)', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onUpdates(driver);
    const failing = failingOnce(driver);
    driver.app.stdin.write(KEYS.right);
    await driver.pause(100);
    failing.release();
    const failed = await driver.untilShown((frame) => frame.includes(DISK_FULL));
    expect(oneLineNoticeOf(failed)).toBe(DISK_FULL);
    expect(rowValueOf(failed, 'Automatic updates')).toBe('on');
    expect(fs.existsSync(place.userFile)).toBe(false);
    await driver.step(KEYS.up, isSelected('Sandbox'));
    expect(driver.frameNow()).toContain(DISK_FULL);
    await driver.step(KEYS.down, isSelected('Automatic updates'));
    const saved = await driver.step(KEYS.right, rowShows('Automatic updates', 'off'));
    expect(saved).not.toContain(DISK_FULL);
    expect(oneLineNoticeOf(saved)).toBe('');
    driver.app.unmount();
  });

  it('closes on a Ctrl+C kept during a save only after the save ends (case 41)', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onUpdates(driver);
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    await driver.pause(50);
    driver.app.stdin.write(KEYS.ctrlC);
    await driver.pause(300);
    expect(settingsOpen(driver.frameNow())).toBe(true);
    saving.release();
    await driver.untilShown(chatShown);
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    driver.app.unmount();
  });

  it('closes with Ctrl+C even when the search has text (case 41)', async () => {
    const driver = await begin(freshPlace());
    await openSettings(driver);
    await driver.step('mo', (frame) => searchBoxOf(frame).startsWith('mo'));
    driver.app.stdin.write(KEYS.ctrlC);
    const closed = await driver.untilShown(chatShown);
    expect(inputLineOf(closed, SETTINGS_TEST_COLUMNS).trimEnd()).toBe('Ask anything');
    driver.app.unmount();
  });

  it('a kept → that opens the No/Yes question gets the next kept key: Enter answers No (R4.3)', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { sandbox: 'seatbelt', autoUpdates: true });
    const driver = await begin(place);
    await onUpdates(driver);
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    await driver.pause(50);
    driver.app.stdin.write(KEYS.up);
    driver.app.stdin.write(KEYS.right);
    driver.app.stdin.write(KEYS.enter);
    await driver.pause(300);
    saving.release();
    await driver.untilShown((frame) => isSelected('Sandbox')(frame) && !frame.includes(SANDBOX_QUESTION) && rowValueOf(frame, 'Automatic updates') === 'off');
    expect(rowValueOf(driver.frameNow(), 'Sandbox')).toBe('seatbelt');
    expect(stored(place.userFile)).toEqual({ sandbox: 'seatbelt', autoUpdates: false });
    driver.app.unmount();
  });
});

describe('the notice line (cases 21 to 25)', () => {
  it('says nothing for a change that applies now (case 21)', async () => {
    const driver = await begin(freshPlace());
    await openSettings(driver);
    await driver.step('Automatic compaction', (frame) => searchBoxOf(frame).startsWith('Automatic compaction'));
    const frame = await driver.step(KEYS.right, rowShows('Automatic compaction', 'off'));
    expect(oneLineNoticeOf(frame)).toBe('');
    expect(frame).not.toContain('applies now');
    driver.app.unmount();
  });

  for (const label of ['Screen mode at start', 'Mouse', 'Copy on select', 'Attach @files when sending']) {
    it(`says applies from the next session for ${label} (case 22)`, async () => {
      const driver = await begin(freshPlace(), { live: true });
      await openSettings(driver);
      await driver.step(label, (frame) => searchBoxOf(frame).startsWith(label));
      const frame = await driver.step(KEYS.right, (shown) => shown.includes(APPLIES_NEXT_SESSION_TEXT));
      expect(oneLineNoticeOf(frame)).toBe(APPLIES_NEXT_SESSION_TEXT);
      driver.app.unmount();
    });
  }

  it('drops the notice when the screen closes', async () => {
    const driver = await begin(freshPlace(), { live: true });
    await openSettings(driver);
    await driver.step('Mouse', (frame) => searchBoxOf(frame).startsWith('Mouse'));
    await driver.step(KEYS.right, APPLIES_NEXT_SESSION_TEXT);
    await driver.step(KEYS.escape, (frame) => searchBoxOf(frame).trim() === 'Search settings…');
    const closed = await driver.step(KEYS.escape, chatShown);
    expect(closed).not.toContain(APPLIES_NEXT_SESSION_TEXT);
    const reopened = await openSettings(driver);
    expect(oneLineNoticeOf(reopened)).toBe('');
    driver.app.unmount();
  });

  it('shows what /style says on the notice line when it was opened from /config, and nothing in the chat (case 24)', async () => {
    const driver = await begin(freshPlace());
    await openSettings(driver);
    await driver.step(KEYS.enter, 'concise');
    await driver.step(KEYS.down, (frame) => /› (\d+\. )?concise/.test(frame));
    const back = await driver.step(KEYS.enter, (frame) => settingsOpen(frame) && frame.includes(LIST_HINT) && frame.includes('style: concise; saved'));
    expect(oneLineNoticeOf(back)).toBe('style: concise; saved');
    const closed = await driver.step(KEYS.escape, chatShown);
    expect(closed).not.toContain('style: concise');
    driver.app.unmount();
  });

  it('says Set $VISUAL or $EDITOR to open <file> on the notice line when no editor is set (case 25)', async () => {
    const place = freshPlace();
    const opened: string[] = [];
    const externalEditor: ExternalEditorPort = {
      edit: () => Promise.reject(new Error('no draft is edited in this test')),
      open: async (file) => {
        opened.push(file);
        return { kind: 'unset' };
      },
    };
    const driver = await begin(place, { extra: { externalEditor } });
    await openSettings(driver);
    await driver.step('Open the settings file', (frame) => searchBoxOf(frame).startsWith('Open the settings file'));
    const chooser = await driver.step(KEYS.enter, 'Open which file in $EDITOR?');
    expect(chooser).toContain(TITLE_ROW);
    const back = await driver.step(KEYS.enter, (frame) => frame.includes('Set $VISUAL or $EDITOR to open'));
    expect(opened).toEqual([place.userFile]);
    expect(noticeOf(back).replaceAll(' ', '')).toBe(`Set $VISUAL or $EDITOR to open ${place.userFile}`.replaceAll(' ', ''));
    const closed = await driver.step(KEYS.escape, (frame) => searchBoxOf(frame).trim() === 'Search settings…');
    expect(settingsOpen(closed)).toBe(true);
    const chat = await driver.step(KEYS.escape, chatShown);
    expect(chat).not.toContain('Set $VISUAL or $EDITOR');
    driver.app.unmount();
  });
});

describe('the Sandbox checks when the screen opens (case 48)', () => {
  it('asks the backend once per kind and keeps every key until the checks end', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    const checks = hold(driver.backend, 'sandboxUsability' as keyof typeof driver.backend);
    await driver.submit('/config');
    await driver.untilShown(settingsOpen);
    driver.app.stdin.write('mo');
    driver.app.stdin.write(KEYS.escape);
    driver.app.stdin.write('x');
    await driver.pause(300);
    expect(settingsOpen(driver.frameNow())).toBe(true);
    expect(searchBoxOf(driver.frameNow()).trim()).toBe('Search settings…');
    checks.release();
    await driver.untilShown((frame) => searchBoxOf(frame).startsWith('x'));
    expect(driver.backend.calls.filter((call) => call.startsWith('sandbox-usability:')).sort()).toEqual(['sandbox-usability:bubblewrap', 'sandbox-usability:mxc', 'sandbox-usability:none', 'sandbox-usability:seatbelt']);
    driver.app.unmount();
  });
});

describe('a settings file changed by hand while the screen is open (case 42)', () => {
  it('shows the change after the next save ends, and at once when the screen opens again', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onUpdates(driver);
    writeSettings(place.projectFile, { context: { loopGuidance: false } });
    await driver.step('Loop guidance', (frame) => searchBoxOf(frame).startsWith('Loop guidance'));
    expect(rowValueOf(driver.frameNow(), 'Loop guidance')).toBe('on');
    await driver.step(KEYS.escape, (frame) => searchBoxOf(frame).trim() === 'Search settings…');
    await driver.step(KEYS.end, isSelected('Automatic updates'));
    await driver.step(KEYS.right, rowShows('Automatic updates', 'off'));
    await driver.step('Loop guidance', (frame) => rowValueOf(frame, 'Loop guidance') === 'off (project file)');
    writeSettings(place.projectFile, {});
    await driver.step(KEYS.escape, (frame) => searchBoxOf(frame).trim() === 'Search settings…');
    await driver.step(KEYS.escape, chatShown);
    await openSettings(driver);
    await driver.step('Loop guidance', (frame) => rowValueOf(frame, 'Loop guidance') === 'on');
    driver.app.unmount();
  });
});

describe('the chat is not drawn while the screen is open', () => {
  it('has no footer while open and the input box comes back on close', async () => {
    const driver = await begin(freshPlace());
    const open = await openSettings(driver);
    expect(open).not.toContain(CHAT_FOOTER);
    const closed = await driver.step(KEYS.escape, chatShown);
    expect(inputLineOf(closed, SETTINGS_TEST_COLUMNS).trimEnd()).toBe('Ask anything');
    expect(selectedLine(closed)).toBe('');
    driver.app.unmount();
  });
});

describe('a kept Enter that opens a screen gives the next kept keys to that screen (R4.2, R4.3)', () => {
  it('R4.2, R4.3: ↓ Enter 6 4 Enter kept behind a step save open the input box of Reflection token limit, type 64 into it and confirm it with one more save', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onAdvanced(driver, 'Reflection');
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    await driver.pause(50);
    expect(saving.calls()).toBe(1);
    driver.app.stdin.write(KEYS.down);
    driver.app.stdin.write(KEYS.enter);
    driver.app.stdin.write('6');
    driver.app.stdin.write('4');
    driver.app.stdin.write(KEYS.enter);
    await driver.pause(300);
    expect(isSelected('Reflection')(driver.frameNow())).toBe(true);
    const since = driver.mark();
    saving.release();
    await driver.until((frame) => saving.calls() === 2 && fs.existsSync(place.userFile) && rowValueOf(frame, 'Reflection token limit') === '64 ›', 'the kept keys saved 64 and the row shows it');
    const after = driver.frameNow();
    expect(since().some((frame) => inputLineOf(frame, SETTINGS_TEST_COLUMNS).trimEnd() === '> 64')).toBe(true);
    expect(searchBoxOf(after).trim()).toBe('Search settings…');
    expect(after).not.toContain('a whole number from 1');
    expect(isSelected('Reflection token limit')(after)).toBe(true);
    expect(rowValueOf(after, 'Reflection token limit')).toBe('64 ›');
    expect(saving.calls()).toBe(2);
    expect(stored(place.userFile)).toEqual({ memory: { reflection: { enabled: false, maxTokens: 64 } } });
    driver.app.unmount();
  });

  it('R4.2, R4.3: ↑ ↑ Enter Enter kept behind a step save open the list editor of Verification commands and its Add field', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onAdvanced(driver, 'Require a completion condition');
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    await driver.pause(50);
    expect(saving.calls()).toBe(1);
    driver.app.stdin.write(KEYS.up);
    driver.app.stdin.write(KEYS.up);
    driver.app.stdin.write(KEYS.enter);
    driver.app.stdin.write(KEYS.enter);
    await driver.pause(300);
    expect(isSelected('Require a completion condition')(driver.frameNow())).toBe(true);
    saving.release();
    await driver.until((frame) => screenHead(frame, SETTINGS_TEST_COLUMNS) === 'Verification commands / >', 'the kept Enters opened the list editor and its Add field');
    await driver.settled();
    const after = driver.frameNow();
    expect(screenHead(after, SETTINGS_TEST_COLUMNS)).toBe('Verification commands / >');
    expect(searchBoxOf(after).trim()).toBe('Search settings…');
    expect(isSelected('Verification commands')(after)).toBe(true);
    expect(saving.calls()).toBe(1);
    driver.app.unmount();
  });
});

describe('no input is dropped while an action is under way with no other screen up (R4.2)', () => {
  it('R4.2: an Esc pressed while the settings are read again after an input box closed closes the screen once the read ends', async () => {
    const driver = await begin(freshPlace());
    await onAdvanced(driver, 'Forget after (days)');
    await driver.step(KEYS.enter, 'a whole number from 1');
    const reading = hold(driver.backend, 'settings');
    driver.app.stdin.write(KEYS.escape);
    await driver.pause(300);
    expect(reading.calls()).toBe(1);
    expect(driver.frameNow()).not.toContain('a whole number from 1');
    driver.app.stdin.write(KEYS.escape);
    await driver.pause(300);
    expect(settingsOpen(driver.frameNow())).toBe(true);
    reading.release();
    await driver.untilShown(chatShown);
    expect(chatShown(driver.frameNow())).toBe(true);
    driver.app.unmount();
  });

  it('R4.2, R10: a digit in the same write as the Enter that opens the input box of a number row is dropped: not in the input box, not in the search box, nothing saved', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onAdvanced(driver, 'Forget after (days)');
    const saving = hold(driver.backend, 'editSettings');
    driver.oneWrite(`${KEYS.enter}7`);
    await driver.untilShown('a whole number from 1');
    await driver.settled();
    const after = driver.frameNow();
    expect(searchBoxOf(after).trim()).toBe('Search settings…');
    expect(inputLineOf(after, SETTINGS_TEST_COLUMNS).trimEnd()).toBe('> 90');
    expect(saving.calls()).toBe(0);
    expect(fs.existsSync(place.userFile)).toBe(false);
    saving.release();
    driver.app.unmount();
  });

  it('R4.2, R10: ↓ and Enter in the same write as the Enter that opens a list editor are dropped: the editor is open on its first row, the settings selection has not moved, no second screen opened', async () => {
    const driver = await begin(freshPlace());
    await onAdvanced(driver, 'Verification commands');
    driver.oneWrite(`${KEYS.enter}${KEYS.down}${KEYS.enter}`);
    await driver.untilShown('Verification commands (user)');
    await driver.settled();
    const after = driver.frameNow();
    expect(screenHead(after, SETTINGS_TEST_COLUMNS)).toBe('Verification commands (user) / › 1. Add');
    expect(isSelected('Verification commands')(after)).toBe(true);
    expect(after).not.toContain('Verification manifests (user)');
    expect(searchBoxOf(after).trim()).toBe('Search settings…');
    driver.app.unmount();
  });
});

describe('every failure of a save leaves the screen open with the old value and the reason on the notice line (R4.7, cases 16, 17)', () => {
  const THEME_REFUSED = 'the theme could not be written';

  for (const [label, steps, old] of [['Theme', 1, 'auto'], ['Notify when a run ends or needs you', 2, 'auto']] as const) {
    it(`R4.7, case 16: ${label}, written without Save to:, keeps its old value when the store fails with an ordinary Error`, async () => {
      const place = freshPlace();
      const failing = await failingTuiPort(place, new Error(THEME_REFUSED));
      const driver = await begin(place, { extra: { tuiSettings: failing.port } });
      await openSettings(driver);
      await driver.step(KEYS.down.repeat(steps), isSelected(label));
      expect(rowValueOf(driver.frameNow(), label)).toBe(old);
      driver.app.stdin.write(KEYS.right);
      await driver.pause(100);
      expect(failing.calls()).toBe(1);
      failing.release();
      await driver.until((frame) => chatShown(frame) || noticeOf(frame).includes(THEME_REFUSED), 'the failed save ended');
      const after = driver.frameNow();
      expect(settingsOpen(after)).toBe(true);
      expect(rowValueOf(after, label)).toBe(old);
      expect(oneLineNoticeOf(after)).toBe(THEME_REFUSED);
      const closed = await driver.step(KEYS.escape, chatShown);
      expect(closed).not.toContain(THEME_REFUSED);
      driver.app.unmount();
    });
  }

  it('R4.7, R4.8, case 17: a step save whose wait for the settings lock runs out keeps the old value and shows the lock’s sentence', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onUpdates(driver);
    const timedOut = lockRanOut(place);
    const failing = failingWith(driver, timedOut);
    driver.app.stdin.write(KEYS.right);
    await driver.pause(100);
    expect(failing.calls()).toBe(1);
    failing.release();
    await driver.until((frame) => chatShown(frame) || squashed(noticeOf(frame)).includes(squashed(timedOut.message)), 'the failed save ended');
    const after = driver.frameNow();
    expect(settingsOpen(after)).toBe(true);
    expect(rowValueOf(after, 'Automatic updates')).toBe('on');
    expect(squashed(noticeOf(after))).toBe(squashed(timedOut.message));
    expect(fs.existsSync(place.userFile)).toBe(false);
    const closed = await driver.step(KEYS.escape, chatShown);
    expect(closed).not.toContain('timed out after');
    driver.app.unmount();
  });

  it('R4.7, R4.8, case 17: a number confirmed in its input box whose wait for the settings lock runs out keeps the old value and shows the lock’s sentence', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onAdvanced(driver, 'Forget after (days)');
    await driver.step(KEYS.enter, (frame) => inputLineOf(frame, SETTINGS_TEST_COLUMNS).trimEnd() === '> 90');
    await driver.step(`${KEYS.backspace}${KEYS.backspace}30`, (frame) => inputLineOf(frame, SETTINGS_TEST_COLUMNS).trimEnd() === '> 30');
    const timedOut = lockRanOut(place);
    const failing = failingWith(driver, timedOut);
    driver.app.stdin.write(KEYS.enter);
    await driver.pause(100);
    expect(failing.calls()).toBe(1);
    failing.release();
    await driver.until((frame) => chatShown(frame) || squashed(noticeOf(frame)).includes(squashed(timedOut.message)), 'the failed save ended');
    const after = driver.frameNow();
    expect(settingsOpen(after)).toBe(true);
    expect(rowValueOf(after, 'Forget after (days)')).toBe('90 ›');
    expect(squashed(noticeOf(after))).toContain(squashed(timedOut.message));
    expect(fs.existsSync(place.userFile)).toBe(false);
    driver.app.unmount();
  });

  it('R4.7, case 14: an Esc kept during a save that fails on the lock closes the screen at once after the failure, and nothing goes to the chat', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onUpdates(driver);
    const failing = failingWith(driver, lockRanOut(place));
    driver.app.stdin.write(KEYS.right);
    await driver.pause(50);
    driver.app.stdin.write(KEYS.escape);
    await driver.pause(300);
    expect(settingsOpen(driver.frameNow())).toBe(true);
    failing.release();
    await driver.untilShown(chatShown);
    await driver.settled();
    const after = driver.frameNow();
    expect(chatShown(after)).toBe(true);
    expect(after).not.toContain('timed out after');
    expect(inputLineOf(after, SETTINGS_TEST_COLUMNS).trimEnd()).toBe('Ask anything');
    driver.app.unmount();
  });

  it('R4.7, case 14: an Esc kept during a Theme save that fails with an ordinary Error closes the screen at once, and nothing goes to the chat', async () => {
    const place = freshPlace();
    const failing = await failingTuiPort(place, new Error(THEME_REFUSED));
    const driver = await begin(place, { extra: { tuiSettings: failing.port } });
    await openSettings(driver);
    await driver.step(KEYS.down, isSelected('Theme'));
    driver.app.stdin.write(KEYS.right);
    await driver.pause(50);
    driver.app.stdin.write(KEYS.escape);
    await driver.pause(300);
    expect(settingsOpen(driver.frameNow())).toBe(true);
    failing.release();
    await driver.untilShown(chatShown);
    await driver.settled();
    const after = driver.frameNow();
    expect(chatShown(after)).toBe(true);
    expect(after).not.toContain(THEME_REFUSED);
    driver.app.unmount();
  });
});

describe('the rows are read again when a save made inside an opened screen ends, while that screen is still up (R4.6, R8.1)', () => {
  it('R4.6: an entry added in the list editor of Verification commands shows on its row above the editor before the editor closes', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onAdvanced(driver, 'Verification commands');
    expect(rowValueOf(driver.frameNow(), 'Verification commands')).toBe('not set ›');
    await driver.step(KEYS.enter, 'Verification commands (user)');
    await driver.step(KEYS.enter, (frame) => screenHead(frame, SETTINGS_TEST_COLUMNS) === 'Verification commands / >');
    await driver.step('npm test', (frame) => inputLineOf(frame, SETTINGS_TEST_COLUMNS).trimEnd() === '> npm test');
    await driver.step(KEYS.enter, (frame) => screenHead(frame, SETTINGS_TEST_COLUMNS).startsWith('Verification commands (user)') && frame.includes('npm test'));
    await driver.until(() => fs.existsSync(place.userFile) && JSON.stringify(stored(place.userFile)).includes('npm test'), 'the entry is written');
    await driver.settled();
    const after = driver.frameNow();
    expect(stored(place.userFile)).toEqual({ verification: { commands: ['npm test'] } });
    expect(screenHead(after, SETTINGS_TEST_COLUMNS).startsWith('Verification commands (user)')).toBe(true);
    expect(rowValueOf(after, 'Verification commands')).toBe('npm test ›');
    driver.app.unmount();
  });

  it('R4.6, R11: a start mode saved in /permissions opened from /config reads the rows again while /permissions is still up', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await openSettings(driver);
    await driver.step(KEYS.down.repeat(11), isSelected(PERMISSIONS_ROW));
    await toStartModeChooser(driver);
    writeSettings(place.userFile, { autoUpdates: false });
    await driver.step(KEYS.enter, 'Save to:');
    await driver.step(KEYS.enter, (frame) => frame.includes(START_MODE_SAVED) && /› (1\. )?Start mode {2}/.test(frame));
    await driver.until(() => JSON.stringify(stored(place.userFile)).includes('defaultMode'), 'the start mode is written');
    await driver.settled();
    const after = driver.frameNow();
    expect(/› (1\. )?Start mode {2}/.test(after)).toBe(true);
    expect(rowValueOf(after, 'Automatic updates')).toBe('off');
    driver.app.unmount();
  });
});

describe('a save that has nothing to say clears the notice (R5.4)', () => {
  it('R5.4: the Mouse notice is gone after a start mode saved in /permissions opened from /config', async () => {
    const driver = await begin(freshPlace(), { live: true });
    await openSettings(driver);
    await driver.step(KEYS.down.repeat(6), isSelected('Mouse'));
    const noticed = await driver.step(KEYS.right, APPLIES_NEXT_SESSION_TEXT);
    expect(oneLineNoticeOf(noticed)).toBe(APPLIES_NEXT_SESSION_TEXT);
    await driver.step(KEYS.down.repeat(5), isSelected(PERMISSIONS_ROW));
    await toStartModeChooser(driver);
    await driver.step(KEYS.enter, 'Save to:');
    await driver.step(KEYS.enter, (frame) => /› (1\. )?Start mode {2}/.test(frame) && frame.includes(`${START_MODE_SAVED}`) && !frame.includes('Save to:'));
    const back = await driver.step(KEYS.escape, (frame) => settingsOpen(frame) && frame.includes(LIST_HINT));
    expect(oneLineNoticeOf(back)).toBe('');
    driver.app.unmount();
  });
});

describe('link screens keep their own behaviour during their saves (R4.10, R1.7)', () => {
  const heldStartModeSave = async (driver: AtRealTiming): Promise<{ during: string; afterEsc: string; release(): void }> => {
    await driver.step(KEYS.enter, 'Save to:');
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.enter);
    await driver.pause(300);
    expect(saving.calls()).toBe(1);
    const during = driver.frameNow();
    driver.app.stdin.write(KEYS.escape);
    await driver.pause(300);
    return { during, afterEsc: driver.frameNow(), release: saving.release };
  };

  it('R4.10: a held start mode save in /permissions shows the same indicator and Esc does the same from /config as from /permissions itself', async () => {
    const own = await begin(freshPlace());
    await own.submit('/permissions');
    await own.untilShown((frame) => /› (1\. )?Start mode {2}/.test(frame));
    await own.settled();
    await own.step(KEYS.enter, (frame) => /› (\d+\. )?manual/.test(frame));
    await own.step(KEYS.down, (frame) => !/› (\d+\. )?manual/.test(frame));
    const alone = await heldStartModeSave(own);
    alone.release();
    own.app.unmount();
    expect(alone.during).toContain(SAVING_INDICATOR);

    const linked = await begin(freshPlace());
    await openSettings(linked);
    await linked.step(KEYS.down.repeat(11), isSelected(PERMISSIONS_ROW));
    await toStartModeChooser(linked);
    const fromConfig = await heldStartModeSave(linked);
    expect(fromConfig.during).toContain(SAVING_INDICATOR);
    expect(fromConfig.afterEsc.includes(SAVING_INDICATOR)).toBe(alone.afterEsc.includes(SAVING_INDICATOR));
    expect(/› (1\. )?Start mode {2}/.test(fromConfig.afterEsc)).toBe(/› (1\. )?Start mode {2}/.test(alone.afterEsc));
    fromConfig.release();
    linked.app.unmount();
  });
});

describe('a save closes the answered screen first (section 4.3, R4.2)', () => {
  it('section 4.3, R4.2: the input box of Forget after (days) is gone while its save runs; ↓ and Esc pressed then are kept and act after the save', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onAdvanced(driver, 'Forget after (days)');
    await driver.step(KEYS.enter, (frame) => inputLineOf(frame, SETTINGS_TEST_COLUMNS).trimEnd() === '> 90');
    await driver.step(`${KEYS.backspace}${KEYS.backspace}30`, (frame) => inputLineOf(frame, SETTINGS_TEST_COLUMNS).trimEnd() === '> 30');
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.enter);
    await driver.until(() => saving.calls() === 1, 'the save started');
    await driver.settled();
    const during = driver.frameNow();
    expect(during).not.toContain('a whole number from 1');
    expect(linesOf(during).some((line) => line.trim() === '> 30')).toBe(false);
    expect(settingsOpen(during)).toBe(true);
    expect(rowValueOf(during, 'Forget after (days)')).toBe('90 ›');
    driver.app.stdin.write(KEYS.down);
    await driver.settled();
    expect(isSelected('Forget after (days)')(driver.frameNow())).toBe(true);
    driver.app.stdin.write(KEYS.escape);
    await driver.settled();
    expect(settingsOpen(driver.frameNow())).toBe(true);
    const since = driver.mark();
    saving.release();
    await driver.untilShown(chatShown);
    await driver.settled();
    const frames = since();
    const shownNew = frames.findIndex((frame) => rowValueOf(frame, 'Forget after (days)') === '30 ›');
    const moved = frames.findIndex((frame) => isSelected('Repository facts')(frame));
    expect(shownNew).toBeGreaterThanOrEqual(0);
    expect(moved).toBeGreaterThanOrEqual(shownNew);
    expect(stored(place.userFile)).toEqual({ memory: { forgetAfterDays: 30 } });
    expect(driver.frameNow()).not.toContain('Forget after');
    driver.app.unmount();
  });

  it('section 4.3, R4.2: the No/Yes question of Sandbox is gone while the save Yes started runs', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { sandbox: 'seatbelt' });
    const driver = await begin(place);
    await sandboxRow(driver);
    await driver.step(KEYS.right, SANDBOX_QUESTION);
    await driver.step(KEYS.down, (frame) => /› (2\. )?Yes/.test(frame));
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.enter);
    await driver.until(() => saving.calls() === 1, 'the save started');
    await driver.settled();
    const during = driver.frameNow();
    expect(during).not.toContain(SANDBOX_QUESTION);
    expect(settingsOpen(during)).toBe(true);
    expect(rowValueOf(during, 'Sandbox')).toBe('seatbelt');
    saving.release();
    await driver.untilShown(rowShows('Sandbox', 'none'));
    driver.app.unmount();
  });

  it('section 4.3, R4.2: Save to: is gone while the save it chose runs', async () => {
    const place = freshPlace();
    writeSettings(localFileOf(place), { context: { cachePrefix: true } });
    const driver = await begin(place);
    await openSettings(driver);
    await driver.step('Cache prefix', (frame) => searchBoxOf(frame).startsWith('Cache prefix'));
    await driver.step(KEYS.enter, (frame) => /› (3\. )?local/.test(frame));
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.enter);
    await driver.until(() => saving.calls() === 1, 'the save started');
    await driver.settled();
    const during = driver.frameNow();
    expect(during).not.toContain('Save to:');
    expect(settingsOpen(during)).toBe(true);
    expect(rowValueOf(during, 'Cache prefix')).toBe('on (local file)');
    saving.release();
    await driver.untilShown(rowShows('Cache prefix', 'off (local file)'));
    driver.app.unmount();
  });
});

describe('a key pressed on the screen that is then answered acts on nothing (R4.2)', () => {
  it('R4.2: a ↓ in the same write as the Enter that confirms the input box of Forget after (days) does not move the selection', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onAdvanced(driver, 'Forget after (days)');
    await driver.step(KEYS.enter, (frame) => inputLineOf(frame, SETTINGS_TEST_COLUMNS).trimEnd() === '> 90');
    await driver.step(`${KEYS.backspace}${KEYS.backspace}30`, (frame) => inputLineOf(frame, SETTINGS_TEST_COLUMNS).trimEnd() === '> 30');
    driver.oneWrite(`${KEYS.enter}${KEYS.down}`);
    await driver.untilShown((frame) => rowValueOf(frame, 'Forget after (days)') === '30 ›' && !frame.includes('a whole number from 1'));
    await driver.settled();
    const after = driver.frameNow();
    expect(isSelected('Forget after (days)')(after)).toBe(true);
    expect(searchBoxOf(after).trim()).toBe('Search settings…');
    expect(stored(place.userFile)).toEqual({ memory: { forgetAfterDays: 30 } });
    driver.app.unmount();
  });
});

type HostFiles = { readTextIfPresent(file: string): Promise<string | undefined> };
type HostWithFiles = { readonly files: HostFiles };

const heldModelsRead = (driver: AtRealTiming): { release(): void; calls(): number } => {
  const backend = driver.backend as unknown as { modelsHost: (...given: unknown[]) => HostWithFiles };
  const original = backend.modelsHost;
  const gate = Promise.withResolvers<void>();
  let calls = 0;
  backend.modelsHost = (...given: unknown[]) => {
    const host = original.apply(backend, given);
    const readTextIfPresent = async (file: string): Promise<string | undefined> => {
      calls += 1;
      await gate.promise;
      return host.files.readTextIfPresent(file);
    };
    return { ...host, files: { ...host.files, readTextIfPresent } };
  };
  return { release: () => gate.resolve(), calls: () => calls };
};

const heldEachEdit = (driver: AtRealTiming): { release(call: number): void; calls(): number } => {
  const backend = driver.backend as unknown as { editSettings: (...given: unknown[]) => Promise<unknown> };
  const original = backend.editSettings;
  const gates: PromiseWithResolvers<void>[] = [];
  const gateOf = (call: number): PromiseWithResolvers<void> => {
    while (gates.length < call) gates.push(Promise.withResolvers<void>());
    return gates[call - 1] as PromiseWithResolvers<void>;
  };
  let calls = 0;
  backend.editSettings = async (...given: unknown[]) => {
    calls += 1;
    await gateOf(calls).promise;
    return original.apply(backend, given);
  };
  return { release: (call) => gateOf(call).resolve(), calls: () => calls };
};

describe('an input pressed while an action is opening (R4.2 Opening row, section 4.3)', () => {
  it('R4.2 Opening → its save starts: a ↓ pressed while Auto review reads the settings acts once, after the save, on the row showing its new value', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { memory: { autoReview: true } });
    const driver = await begin(place);
    await onAdvanced(driver, 'Auto review');
    expect(rowValueOf(driver.frameNow(), 'Auto review')).toBe('on');
    const reading = heldModelsRead(driver);
    driver.app.stdin.write(KEYS.right);
    await driver.until(() => reading.calls() === 1, 'Auto review reads the settings');
    driver.app.stdin.write(KEYS.down);
    await driver.settled();
    const during = driver.frameNow();
    expect(isSelected('Auto review')(during)).toBe(true);
    expect(rowValueOf(during, 'Auto review')).toBe('on');
    expect(stored(place.userFile)).toEqual({ memory: { autoReview: true } });
    reading.release();
    await driver.until((frame) => rowValueOf(frame, 'Auto review') === 'off' && !isSelected('Auto review')(frame), 'the save ended and the kept ↓ acted');
    await driver.settled();
    const after = driver.frameNow();
    expect(stored(place.userFile)).toEqual({ memory: { autoReview: false } });
    expect(rowValueOf(after, 'Auto review')).toBe('off');
    expect(isSelected('Verification commands')(after)).toBe(true);
    driver.app.unmount();
  });

  it('R4.2 Opening → it ends without a screen and without a save (openEdit refuses a settings file that is not a JSON object): x pressed during the read reaches the chat once, nothing is saved', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { memory: { autoReview: true } });
    const driver = await begin(place);
    await onAdvanced(driver, 'Auto review');
    const reading = heldModelsRead(driver);
    driver.app.stdin.write(KEYS.right);
    await driver.until(() => reading.calls() === 1, 'Auto review reads the settings');
    fs.writeFileSync(place.userFile, '[]');
    driver.app.stdin.write('x');
    await driver.settled();
    expect(settingsOpen(driver.frameNow())).toBe(true);
    expect(isSelected('Auto review')(driver.frameNow())).toBe(true);
    reading.release();
    await driver.untilShown(chatShown);
    await driver.settled();
    expect(inputLineOf(driver.frameNow(), SETTINGS_TEST_COLUMNS).trimEnd()).toBe('x');
    expect(fs.readFileSync(place.userFile, 'utf8')).toBe('[]');
    driver.app.unmount();
  });

  it('R4.2 link row with its own wait, section 4.3 "A kept layer counts as not drawn yet": a ↓ kept behind /permissions’ own save moves its highlight once that save ends', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onUpdates(driver);
    const saving = heldEachEdit(driver);
    driver.app.stdin.write(KEYS.right);
    await driver.until(() => saving.calls() === 1, 'save 1 started');
    driver.app.stdin.write(KEYS.up.repeat(5));
    driver.app.stdin.write(KEYS.enter);
    driver.app.stdin.write(KEYS.enter);
    driver.app.stdin.write(KEYS.down);
    driver.app.stdin.write(KEYS.enter);
    driver.app.stdin.write(KEYS.enter);
    driver.app.stdin.write(KEYS.down);
    await driver.settled();
    expect(isSelected('Automatic updates')(driver.frameNow())).toBe(true);
    saving.release(1);
    await driver.until((frame) => saving.calls() === 2 && frame.includes(SAVING_INDICATOR), '/permissions started its own save and shows its wait');
    await driver.settled();
    expect(driver.frameNow()).toContain(SAVING_INDICATOR);
    saving.release(2);
    await driver.until((frame) => !frame.includes(SAVING_INDICATOR) && JSON.stringify(stored(place.userFile)).includes('defaultMode') && /› (\d+\. )?(Start mode|Allow rules) {2}/.test(frame), '/permissions shows its list again');
    await driver.settled();
    const after = driver.frameNow();
    expect(linesOf(after).map((line) => line.trim()).filter((line) => /^(› )?(\d+\. )?(Start mode|Allow rules) {2}/.test(line))).toEqual([expect.stringMatching(/^(1\. )?Start mode {2}/), expect.stringMatching(/^› (2\. )?Allow rules {2}0$/)]);
    expect(saving.calls()).toBe(2);
    driver.app.unmount();
  });
});

describe('order of inputs behind kept ones (R4.2, section 4.3 "Order")', () => {
  it('section 4.3 Order: c typed right after the save ends does not overtake the kept a and b', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await onUpdates(driver);
    const saving = hold(driver.backend, 'editSettings');
    driver.app.stdin.write(KEYS.right);
    await driver.until(() => saving.calls() === 1, 'the save started');
    driver.app.stdin.write(KEYS.escape);
    driver.app.stdin.write('ab');
    await driver.settled();
    expect(settingsOpen(driver.frameNow())).toBe(true);
    saving.release();
    driver.app.stdin.write('c');
    await driver.untilShown((frame) => chatShown(frame) && inputLineOf(frame, SETTINGS_TEST_COLUMNS).trimEnd().length >= 3);
    await driver.settled();
    expect(inputLineOf(driver.frameNow(), SETTINGS_TEST_COLUMNS).trimEnd()).toBe('abc');
    expect(stored(place.userFile)).toEqual({ autoUpdates: false });
    driver.app.unmount();
  });
});
