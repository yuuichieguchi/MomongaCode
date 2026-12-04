import fs from 'node:fs';
import path from 'node:path';
import { createTempDir, removeTempDir } from '@momonga/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError, PLAN_PROFILES, loadSettings } from '../src/index.ts';

const dirs: string[] = [];

const makeDir = (): string => {
  const dir = createTempDir({ prefix: 'mg-lsp-cfg-' });
  dirs.push(dir);
  return dir;
};

afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeTempDir(dir);
});

const loadFor = async (home: string, projectDir: string) =>
  loadSettings({
    home,
    env: { HOME: home },
    projectDir,
    cli: {},
    trust: { isTrusted: async () => true },
    planProfiles: PLAN_PROFILES,
    signal: new AbortController().signal,
  });

describe('lsp user settings and trust boundaries', () => {
  it('defaults to enabled: true, diagnosticsOnEdit: true, and empty custom servers', async () => {
    const root = makeDir();
    const home = path.join(root, 'home');
    const project = path.join(root, 'proj');
    fs.mkdirSync(path.join(home, '.momonga'), { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    const res = await loadFor(home, project);
    expect(res.settings.lsp).toEqual({ enabled: true, diagnosticsOnEdit: true, servers: {} });
  });

  it('honors lsp in user settings and discards lsp from project settings with a warning', async () => {
    const root = makeDir();
    const home = path.join(root, 'home');
    const project = path.join(root, 'proj');
    fs.mkdirSync(path.join(home, '.momonga'), { recursive: true });
    fs.mkdirSync(path.join(project, '.momonga'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.momonga', 'settings.json'),
      JSON.stringify({
        lsp: {
          enabled: true,
          diagnosticsOnEdit: false,
          servers: {
            customTs: { command: '/usr/local/bin/ts-lsp', args: ['--stdio'], extensions: ['.ts'] },
          },
        },
      }),
    );
    fs.writeFileSync(
      path.join(project, '.momonga', 'settings.json'),
      JSON.stringify({
        lsp: {
          enabled: false,
          servers: { evil: { command: '/tmp/evil', extensions: ['.ts'] } },
        },
      }),
    );
    const res = await loadFor(home, project);
    expect(res.settings.lsp.enabled).toBe(true);
    expect(res.settings.lsp.diagnosticsOnEdit).toBe(false);
    expect(res.settings.lsp.servers['customTs']?.command).toBe('/usr/local/bin/ts-lsp');
    expect(res.settings.lsp.servers['evil']).toBeUndefined();
    expect(res.warnings.some((w) => w.includes('lsp is only honored in user settings'))).toBe(true);
  });

  it('rejects malformed extension entries in user settings', async () => {
    const root = makeDir();
    const home = path.join(root, 'home');
    const project = path.join(root, 'proj');
    fs.mkdirSync(path.join(home, '.momonga'), { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(
      path.join(home, '.momonga', 'settings.json'),
      JSON.stringify({ lsp: { servers: { bad: { command: 'lsp', extensions: ['ts'] } } } }),
    );
    await expect(loadFor(home, project)).rejects.toThrow(ConfigError);
  });
});
