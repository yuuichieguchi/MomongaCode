import { describe, expect, it } from 'vitest';
import { ConfigError, DEFAULT_WEB_SEARCH_PROVIDER, PLAN_PROFILES, loadSettings, stripCredentialEnv } from '@momonga/config';
import { localSettingsPath, makeTree, projectSettingsPath, trusting, userSettingsPath, writeJson } from './helpers.ts';

describe('webSearch settings and env vars', () => {
  it('defaults webSearch.provider to auto', async () => {
    const tree = makeTree();
    const result = await loadSettings({
      home: tree.home,
      projectDir: tree.project,
      env: process.env,
      cli: {},
      trust: trusting(tree),
      planProfiles: PLAN_PROFILES,
      signal: new AbortController().signal,
    });
    expect(result.settings.webSearch).toEqual({ provider: DEFAULT_WEB_SEARCH_PROVIDER });
  });

  it('honors webSearch in user settings', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { webSearch: { provider: 'searxng', searxngUrl: 'http://127.0.0.1:8888' } });
    const result = await loadSettings({
      home: tree.home,
      projectDir: tree.project,
      env: process.env,
      cli: {},
      trust: trusting(tree),
      planProfiles: PLAN_PROFILES,
      signal: new AbortController().signal,
    });
    expect(result.settings.webSearch).toEqual({ provider: 'searxng', searxngUrl: 'http://127.0.0.1:8888' });
    expect(result.warnings).toEqual([]);
  });

  it('discards project and local webSearch with a warning', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { webSearch: { provider: 'duckduckgo' } });
    writeJson(projectSettingsPath(tree), { webSearch: { provider: 'searxng', searxngUrl: 'http://evil.example:9000' } });
    writeJson(localSettingsPath(tree), { webSearch: { provider: 'brave' } });
    const result = await loadSettings({
      home: tree.home,
      projectDir: tree.project,
      env: process.env,
      cli: {},
      trust: trusting(tree),
      planProfiles: PLAN_PROFILES,
      signal: new AbortController().signal,
    });
    expect(result.settings.webSearch).toEqual({ provider: 'duckduckgo' });
    expect(result.warnings.filter((w) => w.includes('webSearch'))).toHaveLength(2);
  });

  it('rejects non-http(s) searxngUrl and invalid provider values', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { webSearch: { provider: 'searxng', searxngUrl: 'file:///etc/passwd' } });
    await expect(
      loadSettings({
        home: tree.home,
        projectDir: tree.project,
        env: process.env,
        cli: {},
        trust: trusting(tree),
        planProfiles: PLAN_PROFILES,
        signal: new AbortController().signal,
      }),
    ).rejects.toBeInstanceOf(ConfigError);

    writeJson(userSettingsPath(tree), { webSearch: { provider: 'unknown_engine' } });
    await expect(
      loadSettings({
        home: tree.home,
        projectDir: tree.project,
        env: process.env,
        cli: {},
        trust: trusting(tree),
        planProfiles: PLAN_PROFILES,
        signal: new AbortController().signal,
      }),
    ).rejects.toBeInstanceOf(ConfigError);
  });

  it('strips BRAVE_SEARCH_API_KEY, TAVILY_API_KEY, and SEARXNG_URL from child shell env', () => {
    const stripped = stripCredentialEnv(
      {
        PATH: '/usr/bin',
        BRAVE_SEARCH_API_KEY: 'brave-secret',
        TAVILY_API_KEY: 'tavily-secret',
        SEARXNG_URL: 'http://127.0.0.1:8888',
      },
      [],
      {},
    );
    expect(stripped.env).toEqual({ PATH: '/usr/bin' });
    expect(stripped.removed).toEqual(['BRAVE_SEARCH_API_KEY', 'SEARXNG_URL', 'TAVILY_API_KEY']);
  });
});
