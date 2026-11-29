import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { HOOKS_TITLE } from '../../src/tui/commands/hooks.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame } from '../ink-helpers.ts';
import { integrationHooksFile, readOnlyHookText } from '../shown-fixtures.ts';
import { command, freshPlace, press, startAt, unwrapped, writeSettings } from './settings-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const FILE_HOOKS = { hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'host start', timeout: 5 }] }] } };

const placed = () => {
  const place = freshPlace();
  const file = integrationHooksFile(place.home, 'host');
  writeSettings(file, FILE_HOOKS);
  return { place, file, before: fs.readFileSync(file, 'utf8') };
};

describe('/hooks shows the hooks of ~/.momonga/hooks files with their source, read only (design 2.4, plan C4 row 1, D18)', () => {
  it('names the absolute path of the file on the row of a hook from that file', async () => {
    const { place, file } = placed();
    const started = await startAt(place);
    const list = await command(started, '/hooks', HOOKS_TITLE);
    expect(list).toContain('SessionStart  startup  host start  timeout 5 s');
    expect(unwrapped(list)).toContain(file);
    started.app.unmount();
  });

  it('shows the read-only text on Enter and changes nothing', async () => {
    const { place, file, before } = placed();
    const started = await startAt(place);
    await command(started, '/hooks', HOOKS_TITLE);
    await press(started, KEYS.enter, readOnlyHookText(file));
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(fs.existsSync(place.userFile)).toBe(false);
    started.app.unmount();
  });

  it('shows the read-only text on the delete key, asks nothing and changes nothing', async () => {
    const { place, file, before } = placed();
    const started = await startAt(place);
    await command(started, '/hooks', HOOKS_TITLE);
    const shown = await press(started, KEYS.delete, readOnlyHookText(file));
    expect(shown).not.toContain('› 1. No');
    await untilFrame(started.app, HOOKS_TITLE);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    started.app.unmount();
  });
});
