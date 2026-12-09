import { PLAN_PROFILES } from '@momonga/config';
import { describe, expect, it } from 'vitest';
import { DEFAULT_BASH_DRAIN_IDLE_MS, loadSettings, loadUserSettings } from '@momonga/config';
import { MAX_BUDGET_COUNT } from '@momonga/protocol';
import { connectionOf, makeTree, modelOf, projectSettingsPath, trusting, userSettingsPath, writeJson } from './helpers.ts';

const resolvedWith = async (settings: Record<string, unknown>) => {
  const tree = makeTree();
  writeJson(userSettingsPath(tree), settings);
  return (await loadUserSettings({ planProfiles: PLAN_PROFILES, env: process.env, home: tree.home, signal: new AbortController().signal })).settings;
};

const rejectedWith = async (settings: Record<string, unknown>, fragment: string | RegExp): Promise<void> => {
  const tree = makeTree();
  writeJson(userSettingsPath(tree), settings);
  await expect(loadUserSettings({ planProfiles: PLAN_PROFILES, env: process.env, home: tree.home, signal: new AbortController().signal })).rejects.toThrow(fragment);
};

const DEFAULT_CONTEXT = { adaptiveBudget: true, autoCompact: true, compactAt: 70, cachePrefix: true, outputFormatters: ['log', 'json', 'grep', 'test', 'identicalOutput'], loopGuidance: true, observedCapacity: true, unboundedOutputReserve: true };

const ON_TOOLS = { deferral: true, conciseDescriptions: true, ripgrep: 'bundled', bash: { defaultTimeoutMs: 120_000, maxTimeoutMs: 600_000, onTimeout: 'background', backgroundTimeoutMs: 1_800_000, maxBackgroundTimeoutMs: 7_200_000, drainIdleMs: DEFAULT_BASH_DRAIN_IDLE_MS }, search: { timeoutMs: 60_000 }, operations: { timeoutMs: 120_000 } };

describe('token settings defaults', () => {
  it('turns every context policy of the token design on', async () => {
    expect((await resolvedWith({})).context).toEqual(DEFAULT_CONTEXT);
  });

  it('turns tool deferral and concise descriptions on, and selects the bundled ripgrep', async () => {
    expect((await resolvedWith({})).tools).toEqual(ON_TOOLS);
  });

  it('turns reflection and repository facts on', async () => {
    expect((await resolvedWith({})).memory).toEqual({ reflection: { enabled: true }, forgetAfterDays: 90, repositoryFacts: true, autoReview: false });
  });
});

describe('token settings values', () => {
  it('resolves every key the user sets', async () => {
    const settings = await resolvedWith({
      context: { cachePrefix: true, outputFormatters: ['log', 'json', 'grep', 'test', 'identicalOutput'], loopGuidance: true, observedCapacity: true, unboundedOutputReserve: true },
      tools: { deferral: true, conciseDescriptions: true },
      memory: { repositoryFacts: true },
    });
    expect(settings.context).toEqual({
      adaptiveBudget: true,
      autoCompact: true,
      compactAt: 70,
      cachePrefix: true,
      outputFormatters: ['log', 'json', 'grep', 'test', 'identicalOutput'],
      loopGuidance: true,
      observedCapacity: true,
      unboundedOutputReserve: true,
    });
    expect(settings.tools).toEqual(ON_TOOLS);
    expect(settings.memory).toEqual({ reflection: { enabled: true }, forgetAfterDays: 90, repositoryFacts: true, autoReview: false });
  });

  it('lets a later layer win each key and keeps the keys it does not set', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { context: { cachePrefix: true, outputFormatters: ['log'] }, tools: { deferral: true } });
    writeJson(projectSettingsPath(tree), { context: { outputFormatters: ['json'] }, tools: { conciseDescriptions: true } });
    const { settings } = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    expect(settings.context).toEqual({ ...DEFAULT_CONTEXT, outputFormatters: ['json'] });
    expect(settings.tools).toEqual(ON_TOOLS);
  });

  it.each([
    [{ context: { cachePrefix: 'yes' } }, /cachePrefix/],
    [{ context: { outputFormatters: ['markdown'] } }, /outputFormatters/],
    [{ context: { loopGuidance: 1 } }, /loopGuidance/],
    [{ context: { observedCapacity: 'on' } }, /observedCapacity/],
    [{ context: { unboundedOutputReserve: 'on' } }, /unboundedOutputReserve/],
    [{ tools: { deferral: 'on' } }, /deferral/],
    [{ tools: { lazy: true } }, /lazy/],
    [{ memory: { repositoryFacts: 'on' } }, /repositoryFacts/],
  ])('refuses %j', async (settings, fragment) => {
    await rejectedWith(settings, fragment);
  });
});

const anthropicTarget = (capabilities: Record<string, unknown>) => ({
  adapter: 'anthropic',
  model: 'claude-fake',
  baseUrl: 'https://api.anthropic.com',
  apiKeySecret: 'anthropic-main',
  capabilities,
});

const openResponsesTarget = {
  adapter: 'open-responses',
  provider: 'fake',
  model: 'llama-fake',
  baseUrl: 'http://127.0.0.1:11434/v1',
  capabilities: { contextWindow: 200000, maxOutputTokens: 8192 },
};

const chatCompletionsTarget = {
  adapter: 'chat-completions',
  provider: 'fake',
  model: 'llama-fake',
  baseUrl: 'http://127.0.0.1:11434/v1',
  capabilities: { contextWindow: 200000, maxOutputTokens: 8192 },
};

describe('the promptCache capability of a target', () => {
  it('declares four breakpoints for an Anthropic target', async () => {
    const settings = await resolvedWith({ models: { connections: [connectionOf('claude', anthropicTarget({ contextWindow: 200000, maxOutputTokens: 8192 }))] } });
    expect(modelOf(settings, 'claude')).toMatchObject({ capabilities: { promptCache: { kind: 'breakpoints', maxBreakpoints: 4 } } });
  });

  it('declares nothing for an open-responses or a chat-completions target, so nothing is sent', async () => {
    const settings = await resolvedWith({ models: { connections: [connectionOf('or', openResponsesTarget), connectionOf('cc', chatCompletionsTarget)] } });
    expect(modelOf(settings, 'or')).toHaveProperty('capabilities');
    expect(modelOf(settings, 'or')).not.toHaveProperty('capabilities.promptCache');
    expect(modelOf(settings, 'cc')).toHaveProperty('capabilities');
    expect(modelOf(settings, 'cc')).not.toHaveProperty('capabilities.promptCache');
  });
});

describe('the exactness domain of contextWindow', () => {
  it('is 2^33', () => {
    expect(MAX_BUDGET_COUNT).toBe(8_589_934_592);
  });

  it('accepts a context window of exactly 2^33', async () => {
    const settings = await resolvedWith({ models: { connections: [connectionOf('claude', anthropicTarget({ contextWindow: MAX_BUDGET_COUNT, maxOutputTokens: 8192 }))] } });
    expect(modelOf(settings, 'claude')).toMatchObject({ capabilities: { contextWindow: MAX_BUDGET_COUNT } });
  });

  it('refuses a context window above 2^33', async () => {
    await rejectedWith({ models: { connections: [connectionOf('claude', anthropicTarget({ contextWindow: MAX_BUDGET_COUNT + 1, maxOutputTokens: 8192 }))] } }, /contextWindow/);
  });
});
