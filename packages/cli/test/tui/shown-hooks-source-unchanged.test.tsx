import { describe, expect, it, vi } from 'vitest';
import { HOOKS_TITLE } from '../../src/tui/commands/hooks.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { command, freshPlace, press, startAt, writeSettings } from './settings-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

describe('/hooks rows of settings files, unchanged (design 2.4)', () => {
  it('a row of the user settings names its layer and Enter offers Edit and Remove', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done', timeout: 5 }] }] } });
    const started = await startAt(place);
    const list = await command(started, '/hooks', HOOKS_TITLE);
    expect(list).toContain('› 1. Stop  *  say done  timeout 5 s  user');
    const actions = await press(started, KEYS.enter, '1. Edit');
    expect(actions).toContain('2. Remove');
    started.app.unmount();
  });

  it('the delete key on a row of the project settings asks before removing', async () => {
    const place = freshPlace();
    writeSettings(place.projectFile, { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done', timeout: 5 }] }] } });
    const started = await startAt(place);
    await command(started, '/hooks', HOOKS_TITLE);
    await press(started, KEYS.delete, (frame) => frame.includes('Remove') && frame.includes('say done') && frame.includes('› 1. No'));
    started.app.unmount();
  });
});
