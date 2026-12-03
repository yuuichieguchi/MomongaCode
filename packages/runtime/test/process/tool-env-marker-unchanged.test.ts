import { PLAN_PROFILES } from '@momonga/config';
import { describe, expect, it } from 'vitest';
import * as runtime from '@momonga/runtime';
import { testKernelLock } from '@momonga/testkit';
import { makeCache, makeRuntimeFixture, writeProjectSettings, writeUserSettings } from './helpers.ts';

const compositionOf = async (user: unknown, project: unknown): Promise<{ composition: runtime.SettingsComposition; cwd: string }> => {
  const f = await makeRuntimeFixture();
  writeUserSettings(f.temp.home, user);
  writeProjectSettings(f.temp.project, project);
  await f.store.trust.setAsked(f.temp.project, 'trusted', new AbortController().signal);
  const composition = runtime.createSettingsComposition({ planProfiles: PLAN_PROFILES, lock: testKernelLock(), home: f.temp.home, platform: process.platform, cache: makeCache(f.temp.home), store: f.store });
  return { composition, cwd: f.temp.project };
};

const withoutMarker = (env: Readonly<Record<string, string>>): Record<string, string> => Object.fromEntries(Object.entries(env).filter(([name]) => name !== 'MOMONGACODE'));

describe('everything else in the tool environment is main (design §9.2, C5 row 1)', () => {
  it('holds the session environment over which the user and allowlisted project env sit, credentials stripped, and nothing more', async () => {
    const { composition, cwd } = await compositionOf({ env: { FOO: '1', LANG: 'settings' } }, { env: { NODE_ENV: 'test', SNEAKY: 'x' } });
    const env = await composition.envFor({ cwd, env: { PATH: '/usr/bin', LANG: 'C', GITHUB_TOKEN: 'fake-token-for-tests' } }, new AbortController().signal);
    expect(withoutMarker(env)).toEqual({ PATH: '/usr/bin', LANG: 'settings', FOO: '1', NODE_ENV: 'test' });
  });

  it('leaves the environment the references of MCP servers read without the marker', async () => {
    const { composition, cwd } = await compositionOf({ env: { MCP_PORT: '9000' } }, {});
    const session = { cwd, env: { PATH: '/usr/bin' } };
    const referenceEnv = await composition.referenceEnvFor(session, await composition.userSnapshot(new AbortController().signal), new AbortController().signal);
    expect(referenceEnv).toEqual({ PATH: '/usr/bin', MCP_PORT: '9000' });
  });
});
