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

describe('the marker MOMONGACODE=1 in the tool environment (design §9.2, C5)', () => {
  it('is in the tool environment of a session with no settings', async () => {
    const { composition, cwd } = await compositionOf({}, {});
    const env = await composition.envFor({ cwd, env: { PATH: '/usr/bin' } }, new AbortController().signal);
    expect(env['MOMONGACODE']).toBe('1');
  });

  it('cannot be changed by the env setting of the user', async () => {
    const { composition, cwd } = await compositionOf({ env: { MOMONGACODE: '0' } }, {});
    const env = await composition.envFor({ cwd, env: { PATH: '/usr/bin' } }, new AbortController().signal);
    expect(env['MOMONGACODE']).toBe('1');
  });

  it('cannot be changed by a value the session environment carries', async () => {
    const { composition, cwd } = await compositionOf({}, {});
    const env = await composition.envFor({ cwd, env: { PATH: '/usr/bin', MOMONGACODE: 'outer' } }, new AbortController().signal);
    expect(env['MOMONGACODE']).toBe('1');
  });

  it('is the one entry added to an empty session environment', async () => {
    const { composition, cwd } = await compositionOf({}, {});
    const env = await composition.envFor({ cwd, env: {} }, new AbortController().signal);
    expect(env).toEqual({ MOMONGACODE: '1' });
  });
});
