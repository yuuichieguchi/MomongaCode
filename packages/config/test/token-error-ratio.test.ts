import { PLAN_PROFILES } from '@momonga/config';
import { describe, expect, it } from 'vitest';
import { loadSettings } from '@momonga/config';
import { connectionOf, makeTree, modelOf, trusting, userSettingsPath, writeJson } from './helpers.ts';

const targetWith = (capabilities: Record<string, unknown>) => ({
  connections: [
    connectionOf('remote', {
      adapter: 'chat-completions',
      model: 'gpt-x',
      baseUrl: 'https://api.example.com/v1',
      capabilities: { contextWindow: 4096, maxOutputTokens: 1024, ...capabilities },
    }),
  ],
});

const load = (models: Record<string, unknown>) => {
  const tree = makeTree();
  writeJson(userSettingsPath(tree), { models });
  return { tree, loading: loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) }) };
};

describe('capabilities.tokenErrorRatio in the settings', () => {
  it.for([0, 0.12, 1.5])('accepts %s and resolves it onto the target capabilities', async (ratio) => {
    const { loading } = load(targetWith({ tokenErrorRatio: ratio }));
    const { settings } = await loading;
    expect(modelOf(settings, 'remote')).toMatchObject({ capabilities: { tokenErrorRatio: ratio } });
  });

  it.for([-0.1, '0.3'])('rejects %s', async (ratio) => {
    const { tree, loading } = load(targetWith({ tokenErrorRatio: ratio }));
    await expect(loading).rejects.toThrow(userSettingsPath(tree));
  });

  it('leaves the field absent when the settings do not set it', async () => {
    const { loading } = load(targetWith({}));
    const { settings } = await loading;
    expect(modelOf(settings, 'remote')).not.toHaveProperty('capabilities.tokenErrorRatio');
    expect(modelOf(settings, 'remote')).toHaveProperty('capabilities.contextWindow', 4096);
  });
});
