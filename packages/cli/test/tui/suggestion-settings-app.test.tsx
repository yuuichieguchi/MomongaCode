import { PLAN_PROFILES } from '@momonga/config';
import fs from 'node:fs';
import { loadUserSettings, writeTuiSetting } from '@momonga/config';
import { testKernelLock } from '@momonga/testkit';
import { describe, expect, it, vi } from 'vitest';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame } from '../ink-helpers.ts';
import { command, freshPlace, press, startAt, stored } from './settings-harness.tsx';
import type { Place, Started } from './settings-harness.tsx';
import { SEARCH_PLACEHOLDER, rowValueOf, searchBoxOf } from './settings-screen-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const realPort = async (place: Place): Promise<TuiSettingsPort> => ({
  initial: (await loadUserSettings({ planProfiles: PLAN_PROFILES, env: process.env, home: place.home, signal: new AbortController().signal })).settings.tui,
  save: (name, value, signal) => writeTuiSetting(place.home, place.userFile, name, value, { lock: testKernelLock(), signal }),
});

const open = (started: Started): Promise<string> => command(started, '/config', SEARCH_PLACEHOLDER);

const searched = (started: Started, text: string): Promise<string> => press(started, text, (frame) => searchBoxOf(frame).startsWith(text));

describe('the prompt suggestions setting in the terminal UI', () => {
  it('has the row Prompt suggestions, on by default, on the General tab of the settings screen', async () => {
    const place = freshPlace();
    const started = await startAt(place, {}, await realPort(place));
    const frame = await open(started);
    expect(rowValueOf(frame, 'Prompt suggestions')).toBe('on');
    started.app.unmount();
  });

  it('is switched off with → on the row, stored in the user file, with no notice, and on again with Enter', async () => {
    const place = freshPlace();
    const started = await startAt(place, {}, await realPort(place));
    await open(started);
    await searched(started, 'Prompt suggestions');
    const off = await press(started, KEYS.right, (frame) => rowValueOf(frame, 'Prompt suggestions') === 'off');
    expect(stored(place.userFile)).toEqual({ tui: { promptSuggestions: false } });
    expect(off).not.toContain('applies');
    await press(started, KEYS.enter, (frame) => rowValueOf(frame, 'Prompt suggestions') === 'on');
    expect(stored(place.userFile)).toEqual({ tui: { promptSuggestions: true } });
    started.app.unmount();
  });

  it('/config suggestions off opens the settings screen and changes nothing', async () => {
    const place = freshPlace();
    const started = await startAt(place, {}, await realPort(place));
    const frame = await command(started, '/config suggestions off', SEARCH_PLACEHOLDER);
    expect(rowValueOf(frame, 'Prompt suggestions')).toBe('on');
    expect(fs.existsSync(place.userFile)).toBe(false);
    await press(started, KEYS.escape, '◇ manual');
    await untilFrame(started.app, (shown) => !shown.includes('suggestions: off'));
    started.app.unmount();
  });
});
