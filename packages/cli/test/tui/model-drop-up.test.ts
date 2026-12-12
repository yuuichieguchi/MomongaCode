import { describe, expect, it } from 'vitest';
import type { AgentAccountView, AgentProfileView, DetectedLocalServer, PlanAccountsResponse, PlanModelsResponse, RequestProfileView } from '@momonga/protocol';
import type { ModelsEdit } from '../../src/commands/models.ts';
import {
  ADD_MODEL_PROVIDER_ID,
  LOADING_MODELS_LABEL,
  NO_MODELS_LABEL,
  allConfiguredMissingFromServer,
  applyAcpAccountRow,
  applyPlanCatalog,
  applyProviderError,
  applyServiceModels,
  buildModelDropUpProviders,
  entriesOwnedByProvider,
  hasModelProviders,
  initialModelDropUpProviderIndex,
  insertAcpDropUpProvider,
  unkeyedListableLocalAddresses,
} from '../../src/tui/screen/model-drop-up.ts';
import {
  ADD_TITLE,
  PROGRAM_ROW,
  SEARCH_ROW,
  SERVICE_ROW,
  SIGN_IN_SUBSCRIPTION_ROW,
  TYPE_ADDRESS_ROW,
  builtInServerRow,
} from '../../src/tui/models/texts.ts';
import {
  cascadingDropUpHitAt,
  cascadingDropUpPlacement,
  cascadingDropUpTooltipPlacement,
  dropUpTooltipPlacement,
  infoModelTooltipPlacement,
} from '../../src/tui/screen/drop-up.tsx';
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

    expect(providers.map((provider) => ({ id: provider.id, label: provider.label, mark: provider.mark, active: provider.active, disabled: provider.disabled, status: provider.status }))).toEqual([
      { id: ADD_MODEL_PROVIDER_ID, label: ADD_TITLE, mark: '+ ', active: false, disabled: undefined, status: 'ready' },
      { id: 'plan:chatgpt:work', label: 'OpenAI (work)', mark: undefined, active: false, disabled: undefined, status: 'loading' },
      { id: 'plan:chatgpt:personal', label: 'OpenAI (personal) (paused by limit)', mark: undefined, active: false, disabled: true, status: 'ready' },
      { id: 'plan:claude-code:claude-code', label: 'Anthropic', mark: undefined, active: false, disabled: undefined, status: 'loading' },
      { id: 'plan:grok:grok', label: 'xAI (sign-in required)', mark: undefined, active: false, disabled: true, status: 'ready' },
      { id: 'acp:antigravity', label: 'Google', mark: undefined, active: false, disabled: undefined, status: 'loading' },
      { id: 'api:gemini', label: 'Gemini (API)', mark: undefined, active: false, disabled: undefined, status: 'loading' },
      { id: 'api:openai-api', label: 'openai-api (API)', mark: undefined, active: false, disabled: undefined, status: 'ready' },
      { id: 'local:ollama:http://127.0.0.1:11434', label: 'Ollama (http://127.0.0.1:11434)', mark: undefined, active: true, disabled: undefined, status: 'ready' },
      { id: 'local:ollama:http://127.0.0.1:11435', label: 'Ollama (http://127.0.0.1:11435)', mark: undefined, active: false, disabled: undefined, status: 'ready' },
      { id: 'configured:scripted', label: 'scripted', mark: undefined, active: false, disabled: undefined, status: 'ready' },
    ]);

    expect(providers[0]?.models.map((item) => item.label)).toEqual([
      SIGN_IN_SUBSCRIPTION_ROW,
      SEARCH_ROW,
      TYPE_ADDRESS_ROW,
      SERVICE_ROW,
      PROGRAM_ROW,
      builtInServerRow('the Apple on-device model'),
    ]);
    expect(providers[1]?.models.map((item) => item.label)).toEqual([LOADING_MODELS_LABEL]);
    expect(providers[7]?.models.map((item) => item.label)).toEqual([NO_MODELS_LABEL]);
    expect(providers[8]?.models).toEqual([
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
      { id: '__error__', label: 'network down', active: false, disabled: true, truncate: 'end' },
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

    expect(providers.map((p) => p.label)).toEqual([ADD_TITLE, 'OpenAI', 'Ollama']);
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

  it('inserts an active unconfigured ACP agent provider after subscription rows and ignores signed-out or duplicate rows', () => {
    const unconnectedAcp: AgentProfileView = { ...ACP_PROFILE, connected: false };
    const listed: PlanAccountsResponse = {
      profiles: [CHATGPT, unconnectedAcp],
      accounts: [account({ profile: 'chatgpt', label: 'chatgpt', active: true, state: 'active' })],
    };
    const edit = makeEdit([{ provider: 'ollama', adapter: 'ollama', baseUrl: 'http://127.0.0.1:11434' }]);
    const ollamaServer: DetectedLocalServer = { kind: 'ollama', provider: 'ollama', address: 'http://127.0.0.1:11434', models: [{ id: 'qwen3.5:4b', tools: 'yes', contextWindow: 32768 }] };
    const baseProviders = buildModelDropUpProviders({
      entries: [listedEntryOf('ollama/qwen3.5:4b', capabilitiesOf())],
      current: 'ollama/qwen3.5:4b',
      shownModel: (id) => id,
      listed,
      edit,
      detectedServers: [ollamaServer],
    });
    expect(baseProviders.map((p) => p.id)).toEqual([ADD_MODEL_PROVIDER_ID, 'plan:chatgpt:chatgpt', 'local:ollama:http://127.0.0.1:11434']);

    const signedOutRow: AgentAccountView = {
      profile: 'antigravity',
      label: 'antigravity',
      active: true,
      pinnedBy: [],
      state: 'needs_sign_in',
      cause: 'Not signed in',
    };
    expect(insertAcpDropUpProvider(baseProviders, unconnectedAcp, listed, signedOutRow, [], 'ollama/qwen3.5:4b', (id) => id).map((p) => p.id)).toEqual([
      ADD_MODEL_PROVIDER_ID,
      'plan:chatgpt:chatgpt',
      'local:ollama:http://127.0.0.1:11434',
    ]);

    const activeRow: AgentAccountView = {
      profile: 'antigravity',
      label: 'antigravity',
      active: true,
      pinnedBy: [],
      state: 'active',
      models: [{ id: 'gemini-3-pro', name: 'Gemini 3 Pro' }],
      reported: [],
    };
    const inserted = insertAcpDropUpProvider(baseProviders, unconnectedAcp, listed, activeRow, [], 'ollama/qwen3.5:4b', (id) => id);
    expect(inserted.map((p) => p.id)).toEqual([ADD_MODEL_PROVIDER_ID, 'plan:chatgpt:chatgpt', 'acp:antigravity', 'local:ollama:http://127.0.0.1:11434']);
    expect(inserted[2]?.models.map((m) => m.label)).toEqual(['Gemini 3 Pro']);

    const duplicated = insertAcpDropUpProvider(inserted, unconnectedAcp, listed, activeRow, [], 'ollama/qwen3.5:4b', (id) => id);
    expect(duplicated.map((p) => p.id)).toEqual(inserted.map((p) => p.id));
  });

  it('omits subscription sign-in and configured built-ins from + Add a model when absent or already configured, and selects initial provider index appropriately', () => {
    const onlyAdd = buildModelDropUpProviders({
      entries: [],
      current: undefined,
      shownModel: (id) => id,
      listed: { profiles: [], accounts: [] },
      edit: makeEdit([{ provider: 'apple', adapter: 'managed', server: 'fm' }]),
      detectedServers: [],
    });
    expect(hasModelProviders(onlyAdd)).toBe(false);
    expect(onlyAdd.map((p) => p.id)).toEqual([ADD_MODEL_PROVIDER_ID]);
    expect(onlyAdd[0]?.models.map((item) => item.label)).toEqual([SEARCH_ROW, TYPE_ADDRESS_ROW, SERVICE_ROW, PROGRAM_ROW]);
    expect(initialModelDropUpProviderIndex(onlyAdd, [])).toBe(0);

    const server: DetectedLocalServer = { kind: 'ollama', provider: 'ollama', address: 'http://127.0.0.1:11434', models: [] };
    const entries = [listedEntryOf('ollama/a:latest', capabilitiesOf())];
    const missingProviders = buildModelDropUpProviders({
      entries,
      current: 'ollama/a:latest',
      shownModel: (id) => id,
      listed: { profiles: [], accounts: [] },
      edit: makeEdit([{ provider: 'ollama', adapter: 'ollama', baseUrl: 'http://127.0.0.1:11434' }]),
      detectedServers: [server],
    });
    expect(hasModelProviders(missingProviders)).toBe(true);
    expect(initialModelDropUpProviderIndex(missingProviders, entries)).toBe(0);

    const activeProviders = buildModelDropUpProviders({
      entries: [listedEntryOf('ollama/qwen3.5:4b', capabilitiesOf())],
      current: 'ollama/qwen3.5:4b',
      shownModel: (id) => id,
      listed: { profiles: [CHATGPT], accounts: [account({ profile: 'chatgpt', label: 'chatgpt', active: true, state: 'active' })] },
      edit: makeEdit([{ provider: 'ollama', adapter: 'ollama', baseUrl: 'http://127.0.0.1:11434' }]),
      detectedServers: [{ kind: 'ollama', provider: 'ollama', address: 'http://127.0.0.1:11434', models: [{ id: 'qwen3.5:4b', tools: 'yes', contextWindow: 32768 }] }],
    });
    expect(initialModelDropUpProviderIndex(activeProviders, [listedEntryOf('ollama/qwen3.5:4b', capabilitiesOf())])).toBe(2);

    const noActiveReal = buildModelDropUpProviders({
      entries: [],
      current: undefined,
      shownModel: (id) => id,
      listed: {
        profiles: [CHATGPT, GROK_PROFILE],
        accounts: [
          account({ profile: 'chatgpt', label: 'chatgpt', active: true, state: 'needs_sign_in' }),
          account({ profile: 'grok', label: 'grok', active: true, state: 'active' }),
        ],
      },
      edit: makeEdit([]),
      detectedServers: [],
    });
    expect(initialModelDropUpProviderIndex(noActiveReal, [])).toBe(2);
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

  it('places only providers directly above the model button initially, keeps providers stationary when models open to the right into terminal margin, and checks hits', () => {
    const anchor = { from: 68, to: 80 };
    const closed = cascadingDropUpPlacement(sampleProviders, 1, 0, 'providers', false, 90, 140, 25, anchor, 30, 10);
    expect(closed.mode).toBe('two-pane');
    if (closed.mode !== 'two-pane') throw new Error('expected two-pane');
    expect(closed.models).toBeUndefined();
    expect(closed.providers.colFrom).toBeLessThanOrEqual(anchor.from);
    expect(closed.providers.colTo).toBeLessThanOrEqual(anchor.to);
    expect(closed.providers.colFrom).toBeGreaterThanOrEqual(60);
    expect(closed.providers.rowTo).toBe(29);
    expect(closed.providers.totalRows).toBe(4);

    const opened = cascadingDropUpPlacement(sampleProviders, 1, 0, 'providers', true, 90, 140, 25, anchor, 30, 10);
    expect(opened.mode).toBe('two-pane');
    if (opened.mode !== 'two-pane' || opened.models === undefined) throw new Error('expected two-pane with models');
    expect(opened.providers).toEqual(closed.providers);
    expect(opened.models.colFrom).toBe(opened.providers.colTo);
    expect(opened.models.rowTo).toBe(29);
    expect(opened.models.totalRows).toBe(5);

    expect(cascadingDropUpHitAt(sampleProviders, 1, 0, 0, opened, 27, opened.providers.colFrom + 2)).toEqual({
      pane: 'providers',
      hit: { kind: 'item', index: 0 },
    });
    expect(cascadingDropUpHitAt(sampleProviders, 1, 0, 0, opened, 27, opened.models.colFrom + 2)).toEqual({
      pane: 'models',
      hit: { kind: 'item', index: 1 },
    });
    expect(cascadingDropUpHitAt(sampleProviders, 1, 0, 0, closed, 27, opened.models.colFrom + 2)).toBe('outside');
    expect(cascadingDropUpHitAt(sampleProviders, 1, 0, 0, opened, 25, opened.providers.colFrom + 2)).toBe('outside');
  });

  it('aligns the first model row horizontally with the selected provider row and clamps to available vertical bounds', () => {
    const threeProviders = [
      {
        id: 'p0',
        label: 'Ollama',
        active: true,
        status: 'ready' as const,
        models: [{ id: 'm0', label: 'ollama/qwen3.5:4b', active: true }],
        source: { kind: 'configured-only' as const, provider: 'ollama' },
      },
      {
        id: 'p1',
        label: 'LM Studio',
        active: false,
        status: 'ready' as const,
        models: [{ id: 'm1', label: 'lmstudio/mistral-7b', active: false }],
        source: { kind: 'configured-only' as const, provider: 'lmstudio' },
      },
      {
        id: 'p2',
        label: 'Anthropic',
        active: false,
        status: 'ready' as const,
        models: [
          { id: 'c1', label: 'claude-opus-4-6', active: false },
          { id: 'c2', label: 'claude-sonnet-4-6', active: false },
          { id: 'c3', label: 'claude-haiku-4-6', active: false },
        ],
        source: { kind: 'configured-only' as const, provider: 'anthropic' },
      },
    ];
    const anchor = { from: 68, to: 80 };

    // 1. Top provider (index 0): first model row aligns with provider row 0 (NOT bottom-aligned)
    const topPlaced = cascadingDropUpPlacement(threeProviders, 0, 0, 'providers', true, 90, 140, 25, anchor, 30, 10);
    expect(topPlaced.mode).toBe('two-pane');
    if (topPlaced.mode !== 'two-pane' || topPlaced.models === undefined) throw new Error('expected two-pane');
    expect(topPlaced.providers.rowFrom).toBe(25);
    expect(topPlaced.providers.rowTo).toBe(29);
    expect(topPlaced.models.rowFrom).toBe(25);
    expect(topPlaced.models.rowTo).toBe(27);
    expect(topPlaced.models.rowFrom + 1).toBe(topPlaced.providers.rowFrom + 1);

    // 2. Middle provider (index 1): first model row shifts down by 1 to match provider row 1
    const midPlaced = cascadingDropUpPlacement(threeProviders, 1, 0, 'providers', true, 90, 140, 25, anchor, 30, 10);
    expect(midPlaced.mode).toBe('two-pane');
    if (midPlaced.mode !== 'two-pane' || midPlaced.models === undefined) throw new Error('expected two-pane');
    expect(midPlaced.models.rowFrom).toBe(26);
    expect(midPlaced.models.rowTo).toBe(28);
    expect(midPlaced.models.rowFrom + 1).toBe(midPlaced.providers.rowFrom + 2);

    // 3. Bottom provider (index 2) with 3 models clamps rowTo to anchorRow - 1 (29) without covering info row
    const bottomPlaced = cascadingDropUpPlacement(threeProviders, 2, 0, 'providers', true, 90, 140, 25, anchor, 30, 10);
    expect(bottomPlaced.mode).toBe('two-pane');
    if (bottomPlaced.mode !== 'two-pane' || bottomPlaced.models === undefined) throw new Error('expected two-pane');
    expect(bottomPlaced.models.rowTo).toBe(29);
    expect(bottomPlaced.models.rowFrom).toBe(25);

    // 4. Scrolled provider list (maxRows = 4 -> visibleRows = 2, providerTop = 1, providerIndex = 2):
    // Row inside box: rowFrom+1 is "↑ 1 more", rowFrom+2 is index 1 (p1), wait: visibleRows = 2 with lead=1 only shows 1 item when scrolled -> check maxRows = 5 (visibleRows = 3):
    // spanAt(3, 1, 3) => lead=1 ("↑ 1 more"), visible items index 1 and 2; index 2 sits at providers.rowFrom + 3.
    const scrolledPlaced = cascadingDropUpPlacement(threeProviders, 2, 1, 'providers', true, 90, 140, 25, anchor, 30, 5);
    expect(scrolledPlaced.mode).toBe('two-pane');
    if (scrolledPlaced.mode !== 'two-pane' || scrolledPlaced.models === undefined) throw new Error('expected two-pane');
    // p2 sits at row 28, models (3 items, clamped to visibleRows=3 -> totalRows=5) clamps rowFrom..rowTo to 25..29
    expect(scrolledPlaced.models.rowTo).toBe(29);

    // And for 1-model item p1 at index 1 with providerTop=1, maxRows=5 -> p1 sits at providers.rowFrom + 1(border) + 1(more-up) = rowFrom + 2 = 27
    const scrolledMidPlaced = cascadingDropUpPlacement(threeProviders, 1, 1, 'providers', true, 90, 140, 25, anchor, 30, 5);
    expect(scrolledMidPlaced.mode).toBe('two-pane');
    if (scrolledMidPlaced.mode !== 'two-pane' || scrolledMidPlaced.models === undefined) throw new Error('expected two-pane');
    expect(scrolledMidPlaced.models.rowFrom + 1).toBe(scrolledMidPlaced.providers.rowFrom + 2);
  });

  it('falls back to single-pane drill-down on narrow terminals or when < 12 cols remain to the right of providers', () => {
    const narrowAnchor = { from: 12, to: 22 };
    const providerPlacement = cascadingDropUpPlacement(sampleProviders, 1, 0, 'providers', false, 28, 28, 0, narrowAnchor, 24, 8);
    expect(providerPlacement.mode).toBe('single-pane');
    if (providerPlacement.mode !== 'single-pane') throw new Error('expected single-pane');
    expect(providerPlacement.showing).toBe('providers');

    const modelsPlacement = cascadingDropUpPlacement(sampleProviders, 1, 0, 'models', true, 28, 28, 0, narrowAnchor, 24, 8);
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

    // Wide enough card, but model button sits near terminal right edge (< 12 cols to the right of providers)
    const crampedRight = cascadingDropUpPlacement(sampleProviders, 1, 0, 'models', true, 80, 80, 0, { from: 60, to: 72 }, 24, 8);
    expect(crampedRight.mode).toBe('single-pane');
    if (crampedRight.mode !== 'single-pane') throw new Error('expected single-pane');
    expect(crampedRight.showing).toBe('models');
  });
});

describe('drop-up tooltip placement and error row truncation', () => {
  it('marks error rows for end truncation', () => {
    const provider = {
      id: 'api:custom',
      label: 'custom (API)',
      active: false,
      status: 'loading' as const,
      models: [],
      source: { kind: 'configured-only' as const, provider: 'custom' },
    };
    const errored = applyProviderError(provider, 'Connection refused while listing models from server', [], undefined, (id) => id);
    expect(errored.models[0]?.truncate).toBe('end');
  });

  it('computes framed, borderless, hidden, wrapped, and horizontally clamped tooltip placements', () => {
    const framed = dropUpTooltipPlacement('srv-127.0.0.1-11435/qwen3.5:4b', 10, 15, 80);
    expect(framed).toEqual({
      left: 10,
      rowFrom: 12,
      rowTo: 14,
      boxWidth: 34,
      totalRows: 3,
      framed: true,
      lines: ['srv-127.0.0.1-11435/qwen3.5:4b'],
    });

    const borderless = dropUpTooltipPlacement('srv-127.0.0.1-11435/qwen3.5:4b', 5, 3, 80);
    expect(borderless?.framed).toBe(false);
    expect(borderless?.rowFrom).toBe(2);
    expect(borderless?.rowTo).toBe(2);

    expect(dropUpTooltipPlacement('srv-127.0.0.1-11435/qwen3.5:4b', 5, 1, 80)).toBeUndefined();

    const wrapped = dropUpTooltipPlacement('srv-127.0.0.1-11435/very-long-model-identifier-0123456789', 40, 12, 30);
    expect(wrapped).toBeDefined();
    expect(wrapped!.framed).toBe(true);
    expect(wrapped!.lines.length).toBeGreaterThan(1);
    expect(wrapped!.boxWidth).toBeLessThanOrEqual(30);
    expect(wrapped!.left).toBeLessThanOrEqual(30 - wrapped!.boxWidth);

    // Extremely narrow availableRows (framed, 1 text row above) truncates trailing overflow with …
    const tightRows = dropUpTooltipPlacement('aaaaaaaaaaaaaaaaaaaaaaaaaaaa', 0, 4, 15);
    expect(tightRows).toBeDefined();
    expect(tightRows!.lines).toHaveLength(1);
    expect(tightRows!.lines[0]).toMatch(/…$/);
  });

  it('shows cascading tooltip only for truncated rows and anchors above both panes', () => {
    const providers = [
      {
        id: 'p0',
        label: 'OpenAI',
        active: false,
        status: 'ready' as const,
        models: [{ id: 'm0', label: 'gpt-6-luna', active: false }],
        source: { kind: 'configured-only' as const, provider: 'openai' },
      },
      {
        id: 'p1',
        label: 'Anthropic',
        active: false,
        status: 'ready' as const,
        models: [{ id: 'm1', label: 'claude', active: false }],
        source: { kind: 'configured-only' as const, provider: 'anthropic' },
      },
      {
        id: 'p2',
        label: 'Ollama (http://127.0.0.1:11435)',
        active: true,
        status: 'ready' as const,
        models: [
          { id: 'm2', label: 'short-model', active: true },
          { id: 'm3', label: 'srv-127.0.0.1-11435/qwen3.5:4b', active: false },
          { id: 'm4', label: 'srv-127.0.0.1-11435/llama3.2:latest (not on server)', active: false, disabled: true },
        ],
        source: { kind: 'configured-only' as const, provider: 'ollama' },
      },
      {
        id: 'p3',
        label: 'Google',
        active: false,
        status: 'ready' as const,
        models: [{ id: 'm5', label: 'gemini', active: false }],
        source: { kind: 'configured-only' as const, provider: 'google' },
      },
      {
        id: 'p4',
        label: 'xAI',
        active: false,
        status: 'ready' as const,
        models: [{ id: 'm6', label: 'grok', active: false }],
        source: { kind: 'configured-only' as const, provider: 'xai' },
      },
    ];
    // Constrain terminal width so right pane clamps narrower than 'srv-127.0.0.1-11435/qwen3.5:4b'
    // providerIndex=2 aligns models lower than providers.rowFrom so providers.rowFrom < models.rowFrom
    const placement = cascadingDropUpPlacement(providers, 2, 0, 'models', true, 70, 70, 0, { from: 40, to: 52 }, 24, 10);
    expect(placement.mode).toBe('two-pane');
    if (placement.mode !== 'two-pane' || placement.models === undefined) throw new Error('expected two-pane');
    expect(placement.providers.rowFrom).toBeLessThan(placement.models.rowFrom);

    // Non-truncated row produces no tooltip
    expect(
      cascadingDropUpTooltipPlacement(providers, 2, 0, 0, 0, 'models', placement, { source: 'hover', pane: 'models', index: 0 }, 0, 70),
    ).toBeUndefined();

    // Truncated model row (even when disabled) anchors above Math.min(providers.rowFrom, models.rowFrom)
    const modelTip = cascadingDropUpTooltipPlacement(providers, 2, 0, 1, 0, 'models', placement, { source: 'hover', pane: 'models', index: 1 }, 0, 70);
    expect(modelTip).toBeDefined();
    expect(modelTip!.rowTo).toBe(placement.providers.rowFrom - 1);
    expect(modelTip!.lines.join('')).toContain('srv-127.0.0.1-11435/qwen3.5:4b');

    const disabledTip = cascadingDropUpTooltipPlacement(providers, 2, 0, 1, 0, 'models', placement, { source: 'hover', pane: 'models', index: 2 }, 0, 70);
    expect(disabledTip).toBeDefined();
    expect(disabledTip!.lines.join('')).toContain('not on server');

    // Keyboard source uses activePane selection
    const kbTip = cascadingDropUpTooltipPlacement(providers, 2, 0, 1, 0, 'models', placement, { source: 'keyboard' }, 0, 70);
    expect(kbTip?.lines.join('')).toContain('srv-127.0.0.1-11435/qwen3.5:4b');
  });

  it('right-aligns infoModelTooltipPlacement only when InfoRow model label is truncated', () => {
    expect(infoModelTooltipPlacement('ollama/qwen3.5:4b', 'ollama/qwen3.5:4b', 60, 24, 0, 80)).toBeUndefined();
    const tip = infoModelTooltipPlacement('srv-127.0.0.1-11435/qwen3.5:4b', 'srv-127.0.…qwen3.5:4b', 60, 24, 0, 80);
    expect(tip).toBeDefined();
    expect(tip!.rowTo).toBe(23);
    expect(tip!.left + tip!.boxWidth).toBe(59);
    expect(tip!.lines).toEqual(['srv-127.0.0.1-11435/qwen3.5:4b']);
  });

  it('labels detected Phollama servers as Phollama and disambiguates multiple Phollama instances by address', () => {
    const listed: PlanAccountsResponse = { profiles: [], accounts: [] };
    const phollamaA: DetectedLocalServer = {
      kind: 'phollama',
      provider: 'phollama',
      address: 'http://127.0.0.1:11435/v1',
      models: [{ id: 'qwen4:35b-a3b', tools: 'unknown', contextWindow: 32768, ceiling: 131072 }],
    };
    const phollamaB: DetectedLocalServer = {
      kind: 'phollama',
      provider: 'phollama-127.0.0.1-18080',
      address: 'http://127.0.0.1:18080/v1',
      models: [{ id: 'qwen3.5:4b', tools: 'unknown', contextWindow: 16384, ceiling: 32768 }],
    };

    const single = buildModelDropUpProviders({
      entries: [],
      current: undefined,
      shownModel: (id) => id,
      listed,
      edit: makeEdit([]),
      detectedServers: [phollamaA],
    });
    expect(single.find((p) => p.id === 'local:phollama:http://127.0.0.1:11435/v1')).toMatchObject({
      label: 'Phollama',
      models: [
        {
          id: 'local:phollama:qwen4:35b-a3b',
          label: 'phollama/qwen4:35b-a3b',
          action: { kind: 'detected-local', server: phollamaA, model: phollamaA.models[0], display: 'phollama/qwen4:35b-a3b' },
        },
      ],
    });

    const multiple = buildModelDropUpProviders({
      entries: [],
      current: undefined,
      shownModel: (id) => id,
      listed,
      edit: makeEdit([]),
      detectedServers: [phollamaA, phollamaB],
    });
    expect(multiple.filter((p) => p.id.startsWith('local:phollama:')).map((p) => p.label)).toEqual([
      'Phollama (http://127.0.0.1:11435/v1)',
      'Phollama (http://127.0.0.1:18080/v1)',
    ]);
  });
});
