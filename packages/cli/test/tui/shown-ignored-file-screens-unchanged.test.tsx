import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { HOOKS_TITLE } from '../../src/tui/commands/hooks.ts';
import { SETTINGS_TITLE } from '../../src/tui/settings-screen.tsx';
import { TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { integrationHooksFile } from '../shown-fixtures.ts';
import { command, freshPlace, startAt, writeSettings } from './settings-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const withIgnoredHooksFile = () => {
  const place = freshPlace();
  const file = integrationHooksFile(place.home, 'bad');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, '{', { mode: 0o600 });
  writeSettings(place.userFile, { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done', timeout: 5 }] }] } });
  return place;
};

describe('screens where main shows no settings warning still work with an ignored hooks file, and show no warning line (design 2.4)', () => {
  it('/hooks lists the other hooks', async () => {
    const started = await startAt(withIgnoredHooksFile());
    const list = await command(started, '/hooks', HOOKS_TITLE);
    expect(list).toContain('Stop  *  say done  timeout 5 s  user');
    expect(list).not.toContain('Ignored ');
    started.app.unmount();
  });

  it('/config opens its list', async () => {
    const started = await startAt(withIgnoredHooksFile());
    const shown = await command(started, '/config', SETTINGS_TITLE);
    expect(shown).not.toContain('Ignored ');
    started.app.unmount();
  });
});
