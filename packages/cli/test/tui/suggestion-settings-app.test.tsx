import { loadUserSettings, writeTuiSetting } from '@momonga/config';
import { testKernelLock } from '@momonga/testkit';
import { describe, expect, it, vi } from 'vitest';
import { APPLIES_NOW, SETTINGS_TITLE } from '../../src/tui/settings-screen.tsx';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame, untilOutput } from '../ink-helpers.ts';
import { command, freshPlace, press, startAt, stored } from './settings-harness.tsx';
import type { Place, Started } from './settings-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const realPort = async (place: Place): Promise<TuiSettingsPort> => ({
  initial: (await loadUserSettings({ env: process.env, home: place.home, signal: new AbortController().signal })).settings.tui,
  save: (name, value, signal) => writeTuiSetting(place.home, place.userFile, name, value, { lock: testKernelLock(), signal }),
});

const open = (started: Started): Promise<string> => command(started, '/config', SETTINGS_TITLE);

describe('the prompt suggestions setting in the terminal UI', () => {
  it('has the row Prompt suggestions, on by default, on the settings screen', async () => {
    const place = freshPlace();
    const started = await startAt(place, {}, await realPort(place));
    await open(started);
    const frame = await untilFrame(started.app, 'type to filter · esc: go back');
    expect(frame).toContain('Prompt suggestions  on  default');
    started.app.unmount();
  });

  it('is switched off through the row and stored in the user file', async () => {
    const place = freshPlace();
    const started = await startAt(place, {}, await realPort(place));
    await open(started);
    await press(started, 'Prompt suggestions', 'filter: Prompt suggestions');
    await press(started, KEYS.enter, `Prompt suggestions  off  user  ${APPLIES_NOW}`);
    expect(stored(place.userFile)).toEqual({ tui: { promptSuggestions: false } });
    started.app.unmount();
  });

  it('/config suggestions off stores the setting, and /config suggestions shows it', async () => {
    const place = freshPlace();
    const started = await startAt(place, {}, await realPort(place));
    await command(started, '/config suggestions off', '> /config suggestions off');
    await untilOutput(started.app, 'suggestions: off');
    expect(stored(place.userFile)).toEqual({ tui: { promptSuggestions: false } });
    await command(started, '/config suggestions', '> /config suggestions');
    await untilFrame(started.app, (frame) => frame.split('suggestions: off').length - 1 === 2);
    await command(started, '/config suggestions on', '> /config suggestions on');
    await untilOutput(started.app, 'suggestions: on');
    expect(stored(place.userFile)).toEqual({ tui: { promptSuggestions: true } });
    started.app.unmount();
  });
});
