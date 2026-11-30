import fs from 'node:fs';
import { ConfigError, TUI_THEMES } from '@momonga/config';
import { describe, expect, it, vi } from 'vitest';
import type { ExternalEditorPort } from '../../src/tui/external-editor.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { hold, inputLineOf } from './keys-shown-screen.tsx';
import type { AtRealTiming } from './keys-shown-screen.tsx';
import { freshPlace, localFileOf, stored, writeSettings } from './settings-harness.tsx';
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
    expect(noticeOf(driver.frameNow())).toBe('');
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
    await driver.untilShown((frame) => chatShown(frame) && inputLineOf(frame).trimEnd() === '> a');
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
    expect(noticeOf(failed)).toContain(DISK_FULL);
    expect(rowValueOf(failed, 'Automatic updates')).toBe('on');
    expect(fs.existsSync(place.userFile)).toBe(false);
    await driver.step(KEYS.up, isSelected('Sandbox'));
    expect(driver.frameNow()).toContain(DISK_FULL);
    await driver.step(KEYS.down, isSelected('Automatic updates'));
    const saved = await driver.step(KEYS.right, rowShows('Automatic updates', 'off'));
    expect(saved).not.toContain(DISK_FULL);
    expect(noticeOf(saved)).toBe('');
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
    expect(inputLineOf(closed).trimEnd()).toBe('>');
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
    expect(noticeOf(frame)).toBe('');
    expect(frame).not.toContain('applies now');
    driver.app.unmount();
  });

  for (const label of ['Screen mode at start', 'Mouse', 'Copy on select', 'Attach @files when sending']) {
    it(`says applies from the next session for ${label} (case 22)`, async () => {
      const driver = await begin(freshPlace(), { live: true });
      await openSettings(driver);
      await driver.step(label, (frame) => searchBoxOf(frame).startsWith(label));
      const frame = await driver.step(KEYS.right, (shown) => shown.includes(APPLIES_NEXT_SESSION_TEXT));
      expect(noticeOf(frame)).toBe(APPLIES_NEXT_SESSION_TEXT);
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
    expect(noticeOf(reopened)).toBe('');
    driver.app.unmount();
  });

  it('shows what /style says on the notice line when it was opened from /config, and nothing in the chat (case 24)', async () => {
    const driver = await begin(freshPlace());
    await openSettings(driver);
    await driver.step(KEYS.enter, 'concise');
    await driver.step(KEYS.down, (frame) => /› (\d+\. )?concise/.test(frame));
    const back = await driver.step(KEYS.enter, (frame) => settingsOpen(frame) && frame.includes(LIST_HINT) && frame.includes('style: concise; saved'));
    expect(noticeOf(back)).toBe('style: concise; saved');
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
    expect(inputLineOf(closed).trimEnd()).toBe('>');
    expect(selectedLine(closed)).toBe('');
    driver.app.unmount();
  });
});
