import { describe, expect, it, vi } from 'vitest';
import { PLAN_PROFILES, readSettingsSnapshot } from '@momonga/config';
import { effectiveTuiOf } from '../../src/tui/live-tui-settings.ts';
import { TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { frame, runStarted, start } from '../tui-harness.tsx';
import { freshPlace, localFileOf, writeSettings } from './settings-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const callEvent = (callId: string, name: string): Record<string, unknown> => ({ type: 'tool.call', callId, providerCallId: `p-${callId}`, name, kind: 'other', title: name, rawInput: {} });

const completedEvent = (callId: string, extra: Record<string, unknown>): Record<string, unknown> => ({ type: 'tool.completed', callId, status: 'completed', output: 'ok', ...extra });

describe('a live SettingsManage change reaches the running screen', () => {
  it('reloads the display settings after a saved SettingsManage call, and after nothing else', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { tui: { theme: 'dark' } });
    const { app, backend } = await start({ settingsPlace: { home: place.home, projectDir: place.project } });
    await runStarted(backend, app, 'go');
    const original = backend.settings;
    const settings = vi.fn(original);
    backend.settings = settings;
    const emitAll = (events: Record<string, unknown>[]): void => {
      for (const event of events) backend.emit(frame(event));
    };
    const write = (callId: string): Record<string, unknown>[] => [callEvent(callId, 'SettingsManage'), completedEvent(callId, { mutated: true })];
    emitAll([
      callEvent('c-read', 'SettingsManage'),
      completedEvent('c-read', {}),
      callEvent('c-other', 'Bash'),
      completedEvent('c-other', { mutated: true }),
      callEvent('c-failed', 'SettingsManage'),
      { type: 'tool.completed', callId: 'c-failed', status: 'failed', output: 'refused', mutated: true },
      ...write('c-first'),
    ]);
    await vi.waitFor(() => expect(settings).toHaveBeenCalledTimes(1));
    emitAll([completedEvent('c-first', { mutated: true }), ...write('c-second')]);
    await vi.waitFor(() => expect(settings).toHaveBeenCalledTimes(2));
    app.unmount();
  });
});

describe('effectiveTuiOf', () => {
  it('takes the value of the layer that wins and the default for the rest', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { tui: { theme: 'dark', sidebar: false, notify: 'bell' } });
    writeSettings(localFileOf(place), { tui: { theme: 'light' } });
    const snapshot = await readSettingsSnapshot({ home: place.home, projectDir: place.project, planProfiles: PLAN_PROFILES, env: process.env, trusted: true, signal: new AbortController().signal });
    expect(effectiveTuiOf(snapshot)).toMatchObject({ theme: 'light', sidebar: false, notify: 'bell', mouse: true, promptSuggestions: true });
  });

  it('ignores a value of the wrong kind', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { tui: { theme: 'solarized', sidebar: 'yes' } });
    const snapshot = await readSettingsSnapshot({ home: place.home, projectDir: place.project, planProfiles: PLAN_PROFILES, env: process.env, trusted: true, signal: new AbortController().signal });
    expect(effectiveTuiOf(snapshot)).toMatchObject({ theme: 'auto', sidebar: true });
  });
});
