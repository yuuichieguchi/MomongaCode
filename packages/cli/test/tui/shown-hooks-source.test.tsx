import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { HOOKS_TITLE } from '../../src/tui/commands/hooks.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame } from '../ink-helpers.ts';
import { integrationHooksFile, readOnlyHookText } from '../shown-fixtures.ts';
import { columnOf } from './screen-fakes.ts';
import { startOnModedTerminal } from './terminal-app.tsx';
import { displayWidth } from '../../src/tui/screen/wrap.ts';
import { command, freshPlace, press, startAt, writeSettings } from './settings-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const FILE_HOOKS = { hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'host start', timeout: 5 }] }] } };

const placed = () => {
  const place = freshPlace();
  const file = integrationHooksFile(place.home, 'host');
  writeSettings(file, FILE_HOOKS);
  return { place, file, before: fs.readFileSync(file, 'utf8') };
};

describe('/hooks shows the hooks of ~/.momonga/hooks files with their source, read only (design 2.4, plan C4 row 1, D18)', () => {
  it('names the absolute path of the file on the row of a hook from that file, at 140 columns as at 100', async () => {
    const listedAt = async (columns: number) => {
      const { place, file } = placed();
      const app = await startOnModedTerminal({ columns, rows: 60, screen: 'fullscreen' }, { settingsPlace: { home: place.home, projectDir: place.project } });
      await app.type('/hooks', (lines) => lines.some((line) => line.includes('> /hooks')), 'the command is typed');
      const list = (await app.type('\r', (lines) => lines.some((line) => line.includes(HOOKS_TITLE)), 'the hooks are listed')).join('\n');
      app.close();
      const rows = columnOf(list, columns).map((row) => row.trimEnd().replaceAll(place.home, '<home>'));
      return { list, file, rows: rows.slice(rows.findIndex((row) => row.includes(HOOKS_TITLE))) };
    };
    const column = await listedAt(100);
    expect(column.list).toContain('SessionStart  startup  host start  timeout 5 s');
    const hookRow = column.list.split('\n').find((row) => row.includes('host start')) ?? '';
    const named = hookRow.slice(hookRow.indexOf('/')).replace(/[\s│]+$/, '');
    expect(named.length).toBeGreaterThan(1);
    expect(named.endsWith('…') ? column.file.startsWith(named.slice(0, -1)) : named === column.file).toBe(true);
    expect(column.rows.every((row) => displayWidth(row) <= 100)).toBe(true);
    expect((await listedAt(140)).rows).toEqual(column.rows);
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
