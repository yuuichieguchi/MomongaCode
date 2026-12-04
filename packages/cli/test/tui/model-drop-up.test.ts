import { describe, expect, it } from 'vitest';
import type { AgentAccountView, AgentProfileView, DetectedLocalServer, PlanAccountsResponse, PlanModelsResponse, RequestProfileView } from '@momonga/protocol';
import type { ModelsEdit } from '../../src/commands/models.ts';
import {
  LOADING_MODELS_LABEL,
  NO_MODELS_LABEL,
  allConfiguredMissingFromServer,
  applyAcpAccountRow,
  applyPlanCatalog,
  applyProviderError,
  applyServiceModels,
  buildModelDropUpProviders,
  entriesOwnedByProvider,
  unkeyedListableLocalAddresses,
} from '../../src/tui/screen/model-drop-up.ts';
import { cascadingDropUpHitAt, cascadingDropUpPlacement } from '../../src/tui/screen/drop-up.tsx';
import { capabilitiesOf, listedEntryOf } from '../fake-backend.ts';
import { CHATGPT, account } from '../fake-plan-gateway.tsx';

const CLAUDE_PROFILE: RequestProfileView = {
  ...CHATGPT,
  id: 'claude-code',
  kind: 'externalCli',
  loginLabel: 'Use Claude Code',
  externalCli: { command: 'claude', loginCommand: 'claude', installHint: 'install claude' },
  messages: { ...CHATGPT.messages, pickerLabel: 'Anthropic (Claude Code subscription)', identityLabel: 'Claude Code' },
};

const GROK_PROFILE: RequestProfileView = {
  ...CHATGPT,
  id: 'grok',
  kind: 'oauth',
  loginLabel: 'Continue with Grok',
  messages: { ...CHATGPT.messages, pickerLabel: 'xAI (Grok subscription)', identityLabel: 'Grok' },
};

const ACP_PROFILE: AgentProfileView = {
  id: 'antigravity',
  kind: 'acpAgent',
  connected: true,
  loginLabel: 'Use Google Antigravity',
  messages: {
    pickerLabel: 'Google (Antigravity subscription)',
    description: 'desc',
    planInUseLabel: 'Using Google Antigravity plan',
    signInRequiredMessage: 'Not signed in',
    inviteTitle: 'Use Google Antigravity',
  },
};

const makeEdit = (connections: ModelsEdit['resolved']['connections']): ModelsEdit =>
  ({
    document: {},
    resolved: {
      connections,
      models: new Map(),
      views: [],
      chains: new Map(),
      start: undefined,
      efforts: new Map(),
      modes: new Map(),
      fallback: [],
      roles: {},
    },
    ports: { kinds: [] },
  }) as unknown as ModelsEdit;

const planEntry = (id: string, profile: string, accountLabel: string, upstream: string) => {
  const base = listedEntryOf(id, capabilitiesOf());
  return {
    ...base,
    provider: profile,
    ownName: upstream,
    billing: 'plan' as const,
    chain: [{ ...base.chain[0]!, model: id, provider: profile, upstream, billing: 'plan' as const, plan: { profile, account: accountLabel } }],
  };
};

describe('model-drop-up provider discovery and catalog merging', () => {
  it('groups subscriptions (with multi-account and disabled states), API keys, detected local servers, and custom providers', () => {
    const listed: PlanAccountsResponse = {
      profiles: [CHATGPT, CLAUDE_PROFILE, GROK_PROFILE, ACP_PROFILE],
      accounts: [
        account({ profile: 'chatgpt', label: 'work', active: true, state: 'active' }),
        account({ profile: 'chatgpt', label: 'personal', active: false, state: 'active', paused: {} }),
        account({ profile: 'claude-code', label: 'claude-code', active: true, state: 'active' }),
        account({ profile: 'grok', label: 'grok', active: true, state: 'needs_sign_in' }),
      ],
    };

    const edit = makeEdit([
      { provider: 'chatgpt', adapter: 'open-responses', plan: { profile: 'chatgpt' } },
      { provider: 'gemini', adapter: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKeyEnv: 'GEMINI_API_KEY' },
      { provider: 'openai-api', adapter: 'chat-completions', baseUrl: 'https://api.openai.com/v1', apiKeySecret: 'openai-api-key' },
      { provider: 'ollama', adapter: 'ollama', baseUrl: 'http://127.0.0.1:11434' },
    ]);

    const ollamaA: DetectedLocalServer = {
      kind: 'ollama',
      provider: 'ollama',
      address: 'http://127.0.0.1:11434',
      models: [
        { id: 'qwen3.5:4b', tools: 'yes', contextWindow: 32768 },
        { id: 'llama3.2:latest', tools: 'yes', contextWindow: 131072 },
      ],
    };
    const ollamaB: DetectedLocalServer = {
      kind: 'ollama',
      provider: 'ollama-2',
      address: 'http://127.0.0.1:11435',
      models: [{ id: 'gemma3:4b', tools: 'yes', contextWindow: 8192 }],
    };
    const emptyUnconfigured: DetectedLocalServer = {
      kind: 'lmstudio',
      provider: 'lmstudio',
      address: 'http://127.0.0.1:1234/v1',
      models: [],
    };

    const entries = [
      planEntry('chatgpt/gpt-6-luna', 'chatgpt', 'work', 'gpt-6-luna'),
      { ...listedEntryOf('ollama/qwen3.5:4b', capabilitiesOf()), provider: 'ollama', ownName: 'qwen3.5:4b' },
      { ...listedEntryOf('scripted/alpha', capabilitiesOf()), provider: 'scripted', ownName: 'alpha' },
    ];

    expect(unkeyedListableLocalAddresses(edit)).toEqual(['http://127.0.0.1:11434']);

    const providers = buildModelDropUpProviders({
      entries,
      current: 'ollama/qwen3.5:4b',
      shownModel: (id) => id,
      listed,
      edit,
      detectedServers: [ollamaA, ollamaB, emptyUnconfigured],
    });

    expect(providers.map((provider) => ({ id: provider.id, label: provider.label, active: provider.active, disabled: provider.disabled, status: provider.status }))).toEqual([
      { id: 'plan:chatgpt:work', label: 'OpenAI (work)', active: false, disabled: undefined, status: 'loading' },
      { id: 'plan:chatgpt:personal', label: 'OpenAI (personal) (paused by limit)', active: false, disabled: true, status: 'ready' },
      { id: 'plan:claude-code:claude-code', label: 'Anthropic', active: false, disabled: undefined, status: 'loading' },
      { id: 'plan:grok:grok', label: 'xAI (sign-in required)', active: false, disabled: true, status: 'ready' },
      { id: 'acp:antigravity', label: 'Google', active: false, disabled: undefined, status: 'loading' },
      { id: 'api:gemini', label: 'Gemini (API)', active: false, disabled: undefined, status: 'loading' },
      { id: 'api:openai-api', label: 'openai-api (API)', active: false, disabled: undefined, status: 'ready' },
      { id: 'local:ollama:http://127.0.0.1:11434', label: 'Ollama (http://127.0.0.1:11434)', active: true, disabled: undefined, status: 'ready' },
      { id: 'local:ollama:http://127.0.0.1:11435', label: 'Ollama (http://127.0.0.1:11435)', active: false, disabled: undefined, status: 'ready' },
      { id: 'configured:scripted', label: 'scripted', active: false, disabled: undefined, status: 'ready' },
    ]);

    expect(providers[0]?.models.map((item) => item.label)).toEqual([LOADING_MODELS_LABEL]);
    expect(providers[6]?.models.map((item) => item.label)).toEqual([NO_MODELS_LABEL]);
    expect(providers[7]?.models).toEqual([
      { id: 'ollama/qwen3.5:4b', label: 'ollama/qwen3.5:4b', active: true, action: { kind: 'configured', modelId: 'ollama/qwen3.5:4b' } },
      {
        id: 'local:ollama:llama3.2:latest',
        label: 'ollama/llama3.2',
        active: false,
        action: { kind: 'detected-local', server: ollamaA, model: ollamaA.models[1]!, display: 'ollama/llama3.2' },
      },
    ]);
  });

  it('merges plan catalogs, ACP agent rows, service listings, and provider errors', () => {
    const listed: PlanAccountsResponse = {
      profiles: [CHATGPT, ACP_PROFILE],
      accounts: [account({ profile: 'chatgpt', label: 'chatgpt', active: true, state: 'active' })],
    };
    const configuredGpt = planEntry('chatgpt/gpt-6-luna', 'chatgpt', 'chatgpt', 'gpt-6-luna');
    const configuredFallback = planEntry('chatgpt/gpt-fallback', 'chatgpt', 'chatgpt', 'gpt-fallback');
    const configuredAcp = planEntry('antigravity/gemini-3-pro', 'antigravity', 'antigravity', 'gemini-3-pro');
    const edit = makeEdit([{ provider: 'gemini', adapter: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKeyEnv: 'GEMINI_API_KEY' }]);
    const configuredGemini = { ...listedEntryOf('gemini/gemini-2.5-pro', capabilitiesOf()), provider: 'gemini', ownName: 'gemini-2.5-pro' };
    const entries = [configuredGpt, configuredFallback, configuredAcp, configuredGemini];

    const providers = buildModelDropUpProviders({
      entries,
      current: 'chatgpt/gpt-6-luna',
      shownModel: (id) => id.replace(/^[^/]+\//, ''),
      listed,
      edit,
      detectedServers: [],
    });

    const planProvider = providers.find((p) => p.id === 'plan:chatgpt:chatgpt')!;
    const catalog: PlanModelsResponse = {
      readAt: '2026-12-04T00:00:00.000Z',
      models: [
        { slug: 'gpt-6-luna', displayName: 'GPT-6 Luna', usable: true, contextWindow: 200000, maxOutputTokens: 16384 },
        { slug: 'gpt-6-codex', displayName: 'GPT-6 Codex', usable: true, contextWindow: 200000, maxOutputTokens: 16384 },
        { slug: 'gpt-legacy', displayName: 'GPT Legacy', usable: false, reason: 'not available through the API' },
      ],
    };
    const mergedPlan = applyPlanCatalog(planProvider, catalog, entriesOwnedByProvider(planProvider, entries, edit), 'chatgpt/gpt-6-luna', (id) => id.replace(/^[^/]+\//, ''));
    expect(mergedPlan.status).toBe('ready');
    expect(mergedPlan.models).toEqual([
      { id: 'chatgpt/gpt-6-luna', label: 'gpt-6-luna', active: true, action: { kind: 'configured', modelId: 'chatgpt/gpt-6-luna' } },
      { id: 'plan:chatgpt:chatgpt:gpt-6-codex', label: 'gpt-6-codex', active: false, action: { kind: 'plan-catalog', profile: 'chatgpt', account: 'chatgpt', slug: 'gpt-6-codex' } },
      { id: 'unusable:chatgpt:chatgpt:gpt-legacy', label: 'gpt-legacy (not available through the API)', active: false, disabled: true },
      { id: 'chatgpt/gpt-fallback', label: 'gpt-fallback', active: false, action: { kind: 'configured', modelId: 'chatgpt/gpt-fallback' } },
    ]);

    const acpProvider = providers.find((p) => p.id === 'acp:antigravity')!;
    const activeRow: AgentAccountView = {
      profile: 'antigravity',
      label: 'antigravity',
      active: true,
      pinnedBy: [],
      state: 'active',
      models: [
        { id: 'gemini-3-pro', name: 'Gemini 3 Pro' },
        { id: 'claude-4-sonnet', name: 'Claude 4 Sonnet' },
      ],
      reported: [],
    };
    const mergedAcp = applyAcpAccountRow(acpProvider, activeRow, entriesOwnedByProvider(acpProvider, entries, edit), 'chatgpt/gpt-6-luna', (id) => id.replace(/^[^/]+\//, ''));
    expect(mergedAcp.models).toEqual([
      { id: 'antigravity/gemini-3-pro', label: 'gemini-3-pro', active: false, action: { kind: 'configured', modelId: 'antigravity/gemini-3-pro' } },
      { id: 'acp:antigravity:claude-4-sonnet', label: 'Claude 4 Sonnet', active: false, action: { kind: 'acp-model', profile: 'antigravity', modelId: 'claude-4-sonnet' } },
    ]);

    const erroredPlan = applyProviderError(planProvider, 'network down', [configuredGpt], 'chatgpt/gpt-6-luna', (id) => id.replace(/^[^/]+\//, ''));
    expect(erroredPlan.status).toBe('error');
    expect(erroredPlan.models).toEqual([
      { id: '__error__', label: 'network down', active: false, disabled: true },
      { id: 'chatgpt/gpt-6-luna', label: 'gpt-6-luna', active: true, action: { kind: 'configured', modelId: 'chatgpt/gpt-6-luna' } },
    ]);

    const apiProvider = providers.find((p) => p.id === 'api:gemini')!;
    const mergedApi = applyServiceModels(
      apiProvider,
      [
        { id: 'gemini-2.5-pro', contextWindow: 1000000, maxOutputTokens: 65536 },
        { id: 'gemini-2.5-flash', contextWindow: 1000000, maxOutputTokens: 65536 },
      ],
      entriesOwnedByProvider(apiProvider, entries, edit),
      'chatgpt/gpt-6-luna',
      (id) => id.replace(/^[^/]+\//, ''),
    );
    expect(mergedApi.models.map((item) => item.label)).toEqual(['gemini-2.5-pro', 'gemini-2.5-flash']);
  });

  it('reuses the configured provider name when a local server runs on a non-default port and hides unconfigured externalCli accounts that are not signed in', () => {
    const listed: PlanAccountsResponse = {
      profiles: [CHATGPT, CLAUDE_PROFILE],
      accounts: [
        account({ profile: 'chatgpt', label: 'chatgpt', active: true, state: 'active' }),
        account({ profile: 'claude-code', label: 'claude-code', active: true, state: 'needs_sign_in' }),
      ],
    };
    const edit = makeEdit([{ provider: 'ollama', adapter: 'ollama', baseUrl: 'http://127.0.0.1:62579' }]);
    const nonDefaultPortServer: DetectedLocalServer = {
      kind: 'ollama',
      provider: 'ollama-127.0.0.1-62579',
      address: 'http://127.0.0.1:62579',
      models: [
        { id: 'qwen3.5:4b', tools: 'yes', contextWindow: 32768 },
        { id: 'llama3.2:latest', tools: 'yes', contextWindow: 131072 },
      ],
    };
    const entries = [{ ...listedEntryOf('ollama/qwen3.5:4b', capabilitiesOf()), provider: 'ollama', ownName: 'qwen3.5:4b' }];

    const providers = buildModelDropUpProviders({
      entries,
      current: 'ollama/qwen3.5:4b',
      shownModel: (id) => id,
      listed,
      edit,
      detectedServers: [nonDefaultPortServer],
    });

    expect(providers.map((p) => p.label)).toEqual(['OpenAI', 'Ollama']);
    const ollama = providers.find((p) => p.label === 'Ollama')!;
    expect(ollama.models.map((m) => m.label)).toEqual(['ollama/qwen3.5:4b', 'ollama/llama3.2']);
    const unconfigured = ollama.models[1]!;
    expect(unconfigured.action).toMatchObject({
      kind: 'detected-local',
      server: { provider: 'ollama' },
      display: 'ollama/llama3.2',
    });
  });

  it('detects when all configured models are missing from responding servers', () => {
    const server: DetectedLocalServer = { kind: 'ollama', provider: 'ollama', address: 'http://127.0.0.1:11434', models: [] };
    const entries = [listedEntryOf('ollama/a:latest', capabilitiesOf())];
    const edit = makeEdit([{ provider: 'ollama', adapter: 'ollama', baseUrl: 'http://127.0.0.1:11434' }]);
    const providers = buildModelDropUpProviders({
      entries,
      current: 'ollama/a:latest',
      shownModel: (id) => id.replace(/:latest$/, ''),
      listed: { profiles: [], accounts: [] },
      edit,
      detectedServers: [server],
    });
    expect(allConfiguredMissingFromServer(providers, entries)).toBe(true);
  });
});

describe('cascadingDropUpPlacement and cascadingDropUpHitAt', () => {
  const sampleProviders = [
    {
      id: 'openai',
      label: 'OpenAI',
      active: false,
      status: 'ready' as const,
      models: [
        { id: 'gpt-6-luna', label: 'gpt-6-luna', active: false },
        { id: 'gpt-6-mini', label: 'gpt-6-mini', active: false },
      ],
      source: { kind: 'configured-only' as const, provider: 'openai' },
    },
    {
      id: 'anthropic',
      label: 'Anthropic',
      active: true,
      status: 'ready' as const,
      models: [
        { id: 'opus', label: 'opus-4.5', active: false },
        { id: 'sonnet', label: 'sonnet-4.5', active: true },
        { id: 'haiku', label: 'haiku-4.5', active: false },
      ],
      source: { kind: 'configured-only' as const, provider: 'anthropic' },
    },
  ];

  it('places left provider pane and right model pane side by side aligned to anchor', () => {
    const placement = cascadingDropUpPlacement(sampleProviders, 1, 'providers', 90, 76, 30, 10);
    expect(placement.mode).toBe('two-pane');
    if (placement.mode !== 'two-pane') throw new Error('expected two-pane');
    expect(placement.providers.colTo).toBe(placement.models.colFrom);
    expect(placement.models.colTo).toBe(76);
    expect(placement.providers.rowTo).toBe(29);
    expect(placement.models.rowTo).toBe(29);
    expect(placement.providers.totalRows).toBe(4);
    expect(placement.models.totalRows).toBe(5);

    expect(cascadingDropUpHitAt(sampleProviders, 1, 0, 0, placement, 27, placement.providers.colFrom + 2)).toEqual({
      pane: 'providers',
      hit: { kind: 'item', index: 0 },
    });
    expect(cascadingDropUpHitAt(sampleProviders, 1, 0, 0, placement, 27, placement.models.colFrom + 2)).toEqual({
      pane: 'models',
      hit: { kind: 'item', index: 1 },
    });
    expect(cascadingDropUpHitAt(sampleProviders, 1, 0, 0, placement, 25, placement.providers.colFrom + 2)).toBe('outside');
  });

  it('falls back to single-pane drill-down on narrow terminals with a back row', () => {
    const providerPlacement = cascadingDropUpPlacement(sampleProviders, 1, 'providers', 28, 22, 24, 8);
    expect(providerPlacement.mode).toBe('single-pane');
    if (providerPlacement.mode !== 'single-pane') throw new Error('expected single-pane');
    expect(providerPlacement.showing).toBe('providers');

    const modelsPlacement = cascadingDropUpPlacement(sampleProviders, 1, 'models', 28, 22, 24, 8);
    expect(modelsPlacement.mode).toBe('single-pane');
    if (modelsPlacement.mode !== 'single-pane') throw new Error('expected single-pane');
    expect(modelsPlacement.showing).toBe('models');
    expect(modelsPlacement.pane.totalRows).toBe(6);

    expect(cascadingDropUpHitAt(sampleProviders, 1, 0, 0, modelsPlacement, modelsPlacement.pane.rowFrom + 1, modelsPlacement.pane.colFrom + 2)).toEqual({
      pane: 'models',
      hit: 'back',
    });
    expect(cascadingDropUpHitAt(sampleProviders, 1, 0, 0, modelsPlacement, modelsPlacement.pane.rowFrom + 2, modelsPlacement.pane.colFrom + 2)).toEqual({
      pane: 'models',
      hit: { kind: 'item', index: 0 },
    });
  });
});
