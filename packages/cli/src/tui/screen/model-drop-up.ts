import { isServerListable } from '@momonga/config';
import type { ResolvedConnection } from '@momonga/config';
import { GENERIC_SERVER_KIND, SERVER_ADAPTER_LABELS, SERVER_KINDS, canonOf, withDefaultTag } from '@momonga/protocol';
import type {
  AgentAccountView,
  AgentProfileView,
  DetectedLocalServer,
  DetectedModel,
  MomongaModelEntry,
  PlanAccountView,
  PlanAccountsResponse,
  PlanModelsResponse,
  PlanProfileView,
  RequestProfileView,
  ServerKindAdapter,
} from '@momonga/protocol';
import { addressesOf, kindOf, listsModelsWithKey } from '../../commands/models.ts';
import type { GivenKey, ModelsEdit, ServiceModel } from '../../commands/models.ts';
import { accountStateWord } from '../../plan/accounts.ts';
import { foundDisplays, managedRowOf, unusedBuiltIns } from '../models/add.ts';
import { NOT_ON_SERVER_WORD } from '../models/model-list.ts';
import { planServesAccount } from '../models/plan-account.ts';
import { ADD_TITLE, PROGRAM_ROW, SEARCH_ROW, SERVICE_ROW, SIGN_IN_SUBSCRIPTION_ROW, TYPE_ADDRESS_ROW } from '../models/texts.ts';
import type { DropUpItem } from './drop-up.tsx';

export const LOADING_MODELS_LABEL = 'Loading…';
export const NO_MODELS_LABEL = 'No models';
export const ADD_MODEL_PROVIDER_ID = '__add_model__';

export type ModelDropUpAction =
  | { readonly kind: 'configured'; readonly modelId: string }
  | { readonly kind: 'plan-catalog'; readonly profile: string; readonly account: string; readonly slug: string }
  | { readonly kind: 'acp-model'; readonly profile: string; readonly modelId: string }
  | { readonly kind: 'detected-local'; readonly server: DetectedLocalServer; readonly model: DetectedModel; readonly display: string }
  | { readonly kind: 'service-model'; readonly connection: ResolvedConnection; readonly model: ServiceModel }
  | { readonly kind: 'add-sign-in' }
  | { readonly kind: 'add-search' }
  | { readonly kind: 'add-address' }
  | { readonly kind: 'add-service' }
  | { readonly kind: 'add-program' }
  | { readonly kind: 'add-built-in'; readonly serverId: string };

export type ModelDropUpModelItem = DropUpItem & { readonly action?: ModelDropUpAction };

export type ModelDropUpProviderSource =
  | { readonly kind: 'add-model' }
  | { readonly kind: 'plan-request'; readonly profile: RequestProfileView; readonly account: PlanAccountView }
  | { readonly kind: 'plan-acp'; readonly profile: AgentProfileView; readonly listed: PlanAccountsResponse }
  | { readonly kind: 'local-detected'; readonly server: DetectedLocalServer; readonly provider: string }
  | { readonly kind: 'service-key'; readonly connection: ResolvedConnection; readonly adapter: ServerKindAdapter; readonly key: GivenKey }
  | { readonly kind: 'configured-only'; readonly provider: string };

export type ModelDropUpProvider = {
  readonly id: string;
  readonly label: string;
  readonly active: boolean;
  readonly mark?: string;
  readonly disabled?: boolean;
  readonly status: 'ready' | 'loading' | 'error';
  readonly models: readonly ModelDropUpModelItem[];
  readonly source: ModelDropUpProviderSource;
};

export type BuildModelDropUpInput = {
  readonly entries: readonly MomongaModelEntry[];
  readonly current: string | undefined;
  readonly shownModel: (id: string) => string;
  readonly listed: PlanAccountsResponse;
  readonly edit: ModelsEdit | undefined;
  readonly detectedServers: readonly DetectedLocalServer[];
};

const normalizeAddress = (address: string): string => address.replace(/\/+$/, '');

const shortCompanyName = (pickerLabel: string): string => pickerLabel.split(' (')[0]?.trim() || pickerLabel;

const localServerBaseLabel = (server: DetectedLocalServer): string => {
  const kind = SERVER_KINDS.find((candidate) => candidate.kind === server.kind);
  if (kind !== undefined && kind.kind !== GENERIC_SERVER_KIND) return kind.label;
  return server.provider;
};

const connectionBaseLabel = (provider: string, connection: ResolvedConnection | undefined): string => {
  const matched = SERVER_KINDS.find(
    (kind) => kind.kind !== GENERIC_SERVER_KIND && (kind.kind === provider || (kind.impliedByAdapter !== undefined && kind.impliedByAdapter === connection?.adapter && provider === kind.kind)),
  );
  if (matched !== undefined) return matched.label;
  if (connection?.adapter === 'ollama') {
    const ollama = SERVER_KINDS.find((kind) => kind.kind === 'ollama');
    if (ollama !== undefined) return ollama.label;
  }
  return provider;
};

const apiKeyLabel = (connection: ResolvedConnection): string => `${connectionBaseLabel(connection.provider, connection)} (API)`;

const isServerKindAdapter = (adapter: ResolvedConnection['adapter']): adapter is ServerKindAdapter => Object.hasOwn(SERVER_ADAPTER_LABELS, adapter);

const givenKeyForConnection = (connection: ResolvedConnection): GivenKey | undefined => {
  if (connection.apiKeyEnv !== undefined) return { kind: 'env', name: connection.apiKeyEnv };
  if (connection.apiKeySecret !== undefined) return { kind: 'secret', name: connection.apiKeySecret };
  return undefined;
};

const loadingModelsList = (): readonly ModelDropUpModelItem[] => [{ id: '__loading__', label: LOADING_MODELS_LABEL, active: false, disabled: true, truncate: 'end' }];

const emptyModelsList = (): readonly ModelDropUpModelItem[] => [{ id: '__empty__', label: NO_MODELS_LABEL, active: false, disabled: true, truncate: 'end' }];

const configuredItemOf = (entry: MomongaModelEntry, current: string | undefined, shownModel: (id: string) => string): ModelDropUpModelItem => ({
  id: entry.id,
  label: shownModel(entry.id),
  active: entry.id === current,
  action: { kind: 'configured', modelId: entry.id },
});

const entryMatchesLocalModel = (entry: MomongaModelEntry, modelId: string, defaultTag: string | undefined): boolean => {
  const tagged = withDefaultTag(modelId, defaultTag);
  const upstream = entry.chain[0]?.upstream;
  return entry.id === canonOf(entry.provider, tagged) || (upstream !== undefined && withDefaultTag(upstream, defaultTag) === tagged);
};

const localServerModels = (
  server: DetectedLocalServer,
  ownedEntries: readonly MomongaModelEntry[],
  current: string | undefined,
  shownModel: (id: string) => string,
  edit: ModelsEdit | undefined,
): ModelDropUpModelItem[] => {
  const { defaultTag } = kindOf(server);
  const displays = foundDisplays(edit, server);
  const matchedEntryIds = new Set<string>();
  const items: ModelDropUpModelItem[] = [];

  for (const [index, model] of server.models.entries()) {
    const matched = ownedEntries.find((entry) => entryMatchesLocalModel(entry, model.id, defaultTag));
    if (matched !== undefined) {
      matchedEntryIds.add(matched.id);
      items.push(configuredItemOf(matched, current, shownModel));
    } else {
      const display = displays[index] ?? model.id;
      items.push({
        id: `local:${server.provider}:${model.id}`,
        label: display,
        active: false,
        action: { kind: 'detected-local', server, model, display },
      });
    }
  }

  const currentEntry = current === undefined ? undefined : ownedEntries.find((entry) => entry.id === current);
  if (currentEntry !== undefined && !matchedEntryIds.has(currentEntry.id)) {
    items.unshift({
      id: currentEntry.id,
      label: `${shownModel(currentEntry.id)} (${NOT_ON_SERVER_WORD})`,
      active: true,
      disabled: true,
    });
  }

  return items.length === 0 ? [...emptyModelsList()] : items;
};

/** Build unkeyed local server addresses that should be probed live when opening the model drop-up. */
export const unkeyedListableLocalAddresses = (edit: ModelsEdit | undefined): string[] => {
  if (edit === undefined) return [];
  return [...addressesOf(edit.resolved).entries()]
    .filter(([provider]) => {
      const connection = edit.resolved.connections.find((candidate) => candidate.provider === provider);
      return (
        connection !== undefined &&
        connection.plan === undefined &&
        connection.apiKeyEnv === undefined &&
        connection.apiKeySecret === undefined &&
        isServerListable(connection.adapter) &&
        SERVER_KINDS.some((kind) => kind.adapter === connection.adapter && kind.read !== undefined)
      );
    })
    .map(([, address]) => address);
};

const acpDropUpProvider = (
  profile: AgentProfileView,
  listed: PlanAccountsResponse,
  owned: readonly MomongaModelEntry[],
  current: string | undefined,
): ModelDropUpProvider => ({
  id: `acp:${profile.id}`,
  label: shortCompanyName(profile.messages.pickerLabel),
  active: current !== undefined && owned.some((entry) => entry.id === current),
  status: 'loading',
  models: loadingModelsList(),
  source: { kind: 'plan-acp', profile, listed },
});

const addModelDropUpItems = (listed: PlanAccountsResponse, edit: ModelsEdit | undefined): ModelDropUpModelItem[] => [
  ...(listed.profiles.length > 0 ? [{ id: 'add:sign-in', label: SIGN_IN_SUBSCRIPTION_ROW, active: false, action: { kind: 'add-sign-in' as const } }] : []),
  { id: 'add:search', label: SEARCH_ROW, active: false, action: { kind: 'add-search' } },
  { id: 'add:address', label: TYPE_ADDRESS_ROW, active: false, action: { kind: 'add-address' } },
  { id: 'add:service', label: SERVICE_ROW, active: false, action: { kind: 'add-service' } },
  { id: 'add:program', label: PROGRAM_ROW, active: false, action: { kind: 'add-program' } },
  ...(edit === undefined ? [] : unusedBuiltIns(edit)).map((serverId) => ({
    id: `add:built-in:${serverId}`,
    label: managedRowOf(serverId),
    active: false,
    action: { kind: 'add-built-in' as const, serverId },
  })),
];

/** Group subscriptions, API-key services, responding local servers, and remaining configured providers for the two-pane model drop-up. */
export const buildModelDropUpProviders = ({ entries, current, shownModel, listed, edit, detectedServers }: BuildModelDropUpInput): ModelDropUpProvider[] => {
  const claimedEntries = new Set<string>();
  const connections = new Map((edit?.resolved.connections ?? []).map((connection) => [connection.provider, connection]));
  const configuredAddresses = edit === undefined ? new Map<string, string>() : addressesOf(edit.resolved);

  const providers: ModelDropUpProvider[] = [
    {
      id: ADD_MODEL_PROVIDER_ID,
      label: ADD_TITLE,
      mark: '+ ',
      active: false,
      status: 'ready',
      models: addModelDropUpItems(listed, edit),
      source: { kind: 'add-model' },
    },
  ];

  const accountCounts = new Map<string, number>();
  for (const account of listed.accounts) {
    accountCounts.set(account.profile, (accountCounts.get(account.profile) ?? 0) + 1);
  }

  // 1. Request-based subscriptions (OAuth / external CLI) in profile order
  for (const profile of listed.profiles) {
    if (profile.kind === 'acpAgent') continue;
    const accounts = listed.accounts.filter((account) => account.profile === profile.id);
    const multiAccount = (accountCounts.get(profile.id) ?? 0) > 1;
    const baseName = shortCompanyName(profile.messages.pickerLabel);

    for (const account of accounts) {
      const owned = entries.filter((entry) => {
        if (claimedEntries.has(entry.id)) return false;
        const plan = entry.chain[0]?.plan;
        return plan !== undefined && planServesAccount(plan, account);
      });
      if (profile.kind === 'externalCli' && account.state === 'needs_sign_in' && owned.length === 0) continue;
      for (const entry of owned) claimedEntries.add(entry.id);

      const disabled = account.state !== 'active' || account.paused !== undefined;
      const parts = [baseName];
      if (multiAccount) parts.push(`(${account.label})`);
      if (disabled) parts.push(`(${accountStateWord(account)})`);

      providers.push({
        id: `plan:${profile.id}:${account.label}`,
        label: parts.join(' '),
        active: current !== undefined && owned.some((entry) => entry.id === current),
        ...(disabled ? { disabled: true } : {}),
        status: disabled ? 'ready' : 'loading',
        models: disabled ? [] : loadingModelsList(),
        source: { kind: 'plan-request', profile, account },
      });
    }
  }

  // 2. ACP agent subscriptions (connected, listed in accounts, or configured in entries)
  for (const profile of listed.profiles) {
    if (profile.kind !== 'acpAgent') continue;
    const owned = entries.filter((entry) => !claimedEntries.has(entry.id) && entry.chain[0]?.plan?.profile === profile.id);
    const hasAccount = listed.accounts.some((account) => account.profile === profile.id);
    if (!profile.connected && !hasAccount && owned.length === 0) continue;
    for (const entry of owned) claimedEntries.add(entry.id);

    providers.push(acpDropUpProvider(profile, listed, owned, current));
  }

  // 3. Configured API-key connections
  for (const connection of edit?.resolved.connections ?? []) {
    const key = givenKeyForConnection(connection);
    if (key === undefined) continue;
    const owned = entries.filter((entry) => !claimedEntries.has(entry.id) && entry.provider === connection.provider);
    for (const entry of owned) claimedEntries.add(entry.id);

    const listableAdapter = isServerKindAdapter(connection.adapter) && listsModelsWithKey(connection.adapter) ? connection.adapter : undefined;
    const canList = connection.baseUrl !== undefined && listableAdapter !== undefined;
    providers.push({
      id: `api:${connection.provider}`,
      label: apiKeyLabel(connection),
      active: current !== undefined && owned.some((entry) => entry.id === current),
      status: canList ? 'loading' : 'ready',
      models: canList ? loadingModelsList() : owned.length === 0 ? emptyModelsList() : owned.map((entry) => configuredItemOf(entry, current, shownModel)),
      source: canList ? { kind: 'service-key', connection, adapter: listableAdapter, key } : { kind: 'configured-only', provider: connection.provider },
    });
  }

  // 4. Responding local servers (disambiguating duplicate base labels by address)
  const addressToProvider = new Map<string, string>();
  for (const [provider, addr] of configuredAddresses.entries()) {
    addressToProvider.set(normalizeAddress(addr), provider);
  }
  const localClaimCandidates = detectedServers.map((server) => {
    const serverNorm = normalizeAddress(server.address);
    const configuredProvider = addressToProvider.get(serverNorm);
    const effectiveServer = configuredProvider === undefined ? server : { ...server, provider: configuredProvider };
    const owned = entries.filter((entry) => {
      if (claimedEntries.has(entry.id)) return false;
      const configuredAddress = configuredAddresses.get(entry.provider);
      if (configuredAddress !== undefined) return normalizeAddress(configuredAddress) === serverNorm;
      return !connections.has(entry.provider) && entry.provider === effectiveServer.provider;
    });
    return { server: effectiveServer, owned };
  });

  const visibleLocalServers = localClaimCandidates.filter(({ server, owned }) => server.models.length > 0 || owned.length > 0);
  const localLabelCounts = new Map<string, number>();
  for (const { server } of visibleLocalServers) {
    const base = localServerBaseLabel(server);
    localLabelCounts.set(base, (localLabelCounts.get(base) ?? 0) + 1);
  }

  for (const { server, owned } of visibleLocalServers) {
    for (const entry of owned) claimedEntries.add(entry.id);
    const base = localServerBaseLabel(server);
    const label = (localLabelCounts.get(base) ?? 0) > 1 ? `${base} (${server.address})` : base;
    providers.push({
      id: `local:${server.kind}:${server.address}`,
      label,
      active: current !== undefined && owned.some((entry) => entry.id === current),
      status: 'ready',
      models: localServerModels(server, owned, current, shownModel, edit),
      source: { kind: 'local-detected', server, provider: server.provider },
    });
  }

  // 5. Remaining configured providers (unreachable local servers, managed servers, custom/scripted)
  const remainingProviderNames: string[] = [];
  for (const entry of entries) {
    if (!claimedEntries.has(entry.id) && !remainingProviderNames.includes(entry.provider)) remainingProviderNames.push(entry.provider);
  }
  for (const connection of edit?.resolved.connections ?? []) {
    if (connection.plan !== undefined || givenKeyForConnection(connection) !== undefined) continue;
    const addr = connection.baseUrl === undefined ? undefined : normalizeAddress(connection.baseUrl);
    const matchesDetected = addr !== undefined && visibleLocalServers.some(({ server }) => normalizeAddress(server.address) === addr);
    if (!matchesDetected && !remainingProviderNames.includes(connection.provider)) {
      const hasUnclaimedEntries = entries.some((entry) => !claimedEntries.has(entry.id) && entry.provider === connection.provider);
      if (hasUnclaimedEntries) remainingProviderNames.push(connection.provider);
    }
  }

  for (const provider of remainingProviderNames) {
    const owned = entries.filter((entry) => !claimedEntries.has(entry.id) && entry.provider === provider);
    for (const entry of owned) claimedEntries.add(entry.id);
    const connection = connections.get(provider);
    providers.push({
      id: `configured:${provider}`,
      label: connectionBaseLabel(provider, connection),
      active: current !== undefined && owned.some((entry) => entry.id === current),
      status: 'ready',
      models: owned.length === 0 ? emptyModelsList() : owned.map((entry) => configuredItemOf(entry, current, shownModel)),
      source: { kind: 'configured-only', provider },
    });
  }

  return providers;
};

export const entriesOwnedByProvider = (provider: ModelDropUpProvider, entries: readonly MomongaModelEntry[], edit: ModelsEdit | undefined): MomongaModelEntry[] => {
  switch (provider.source.kind) {
    case 'add-model':
      return [];
    case 'plan-request': {
      const { account } = provider.source;
      return entries.filter((entry) => {
        const plan = entry.chain[0]?.plan;
        return plan !== undefined && planServesAccount(plan, account);
      });
    }
    case 'plan-acp': {
      const { profile } = provider.source;
      return entries.filter((entry) => entry.chain[0]?.plan?.profile === profile.id);
    }
    case 'service-key': {
      const { connection } = provider.source;
      return entries.filter((entry) => entry.provider === connection.provider);
    }
    case 'local-detected': {
      const { server } = provider.source;
      const serverNorm = normalizeAddress(server.address);
      const connections = new Map((edit?.resolved.connections ?? []).map((connection) => [connection.provider, connection]));
      const configuredAddresses = edit === undefined ? new Map<string, string>() : addressesOf(edit.resolved);
      return entries.filter((entry) => {
        const addr = configuredAddresses.get(entry.provider);
        if (addr !== undefined) return normalizeAddress(addr) === serverNorm;
        return !connections.has(entry.provider) && entry.provider === server.provider;
      });
    }
    case 'configured-only': {
      const { provider: name } = provider.source;
      return entries.filter((entry) => entry.provider === name);
    }
  }
};

const matchCatalogEntry = (slug: string, owned: readonly MomongaModelEntry[]): MomongaModelEntry | undefined =>
  owned.find((entry) => entry.chain[0]?.upstream === slug || entry.id === canonOf(entry.provider, slug));

export const applyPlanCatalog = (
  provider: ModelDropUpProvider,
  catalog: PlanModelsResponse,
  ownedEntries: readonly MomongaModelEntry[],
  current: string | undefined,
  shownModel: (id: string) => string,
): ModelDropUpProvider => {
  if (provider.source.kind !== 'plan-request') return provider;
  const { profile, account } = provider.source;
  const matchedIds = new Set<string>();
  const items: ModelDropUpModelItem[] = [];

  for (const entry of catalog.models) {
    const matched = matchCatalogEntry(entry.slug, ownedEntries);
    if (matched !== undefined) matchedIds.add(matched.id);

    if (!entry.usable) {
      items.push({
        id: `unusable:${profile.id}:${account.label}:${entry.slug}`,
        label: `${entry.slug} (${entry.reason})`,
        active: matched?.id === current,
        disabled: true,
      });
      continue;
    }

    if (matched !== undefined) {
      items.push(configuredItemOf(matched, current, shownModel));
    } else {
      items.push({
        id: `plan:${profile.id}:${account.label}:${entry.slug}`,
        label: entry.slug,
        active: false,
        action: { kind: 'plan-catalog', profile: profile.id, account: account.label, slug: entry.slug },
      });
    }
  }

  for (const entry of ownedEntries) {
    if (!matchedIds.has(entry.id)) items.push(configuredItemOf(entry, current, shownModel));
  }

  return {
    ...provider,
    status: 'ready',
    models: items.length === 0 ? emptyModelsList() : items,
  };
};

export const applyAcpAccountRow = (
  provider: ModelDropUpProvider,
  row: AgentAccountView,
  ownedEntries: readonly MomongaModelEntry[],
  current: string | undefined,
  shownModel: (id: string) => string,
): ModelDropUpProvider => {
  if (provider.source.kind !== 'plan-acp') return provider;
  const { profile } = provider.source;
  if (row.state === 'needs_sign_in') {
    const configured = ownedEntries.map((entry) => configuredItemOf(entry, current, shownModel));
    return {
      ...provider,
      status: 'error',
      models: [{ id: '__error__', label: row.cause, active: false, disabled: true, truncate: 'end' }, ...configured],
    };
  }

  const matchedIds = new Set<string>();
  const items: ModelDropUpModelItem[] = [];
  for (const model of row.models) {
    const matched = matchCatalogEntry(model.id, ownedEntries);
    if (matched !== undefined) {
      matchedIds.add(matched.id);
      items.push(configuredItemOf(matched, current, shownModel));
    } else {
      items.push({
        id: `acp:${profile.id}:${model.id}`,
        label: model.name || model.id,
        active: false,
        action: { kind: 'acp-model', profile: profile.id, modelId: model.id },
      });
    }
  }

  for (const entry of ownedEntries) {
    if (!matchedIds.has(entry.id)) items.push(configuredItemOf(entry, current, shownModel));
  }

  return {
    ...provider,
    status: 'ready',
    models: items.length === 0 ? emptyModelsList() : items,
  };
};

export const applyServiceModels = (
  provider: ModelDropUpProvider,
  listedModels: readonly ServiceModel[],
  ownedEntries: readonly MomongaModelEntry[],
  current: string | undefined,
  shownModel: (id: string) => string,
): ModelDropUpProvider => {
  if (provider.source.kind !== 'service-key') return provider;
  const { connection } = provider.source;
  const matchedIds = new Set<string>();
  const items: ModelDropUpModelItem[] = [];

  for (const model of listedModels) {
    const matched = matchCatalogEntry(model.id, ownedEntries);
    if (matched !== undefined) {
      matchedIds.add(matched.id);
      items.push(configuredItemOf(matched, current, shownModel));
    } else {
      items.push({
        id: `api:${connection.provider}:${model.id}`,
        label: model.id,
        active: false,
        action: { kind: 'service-model', connection, model },
      });
    }
  }

  for (const entry of ownedEntries) {
    if (!matchedIds.has(entry.id)) items.push(configuredItemOf(entry, current, shownModel));
  }

  return {
    ...provider,
    status: 'ready',
    models: items.length === 0 ? emptyModelsList() : items,
  };
};

export const insertAcpDropUpProvider = (
  providers: readonly ModelDropUpProvider[],
  profile: AgentProfileView,
  listed: PlanAccountsResponse,
  row: AgentAccountView,
  entries: readonly MomongaModelEntry[],
  current: string | undefined,
  shownModel: (id: string) => string,
): ModelDropUpProvider[] => {
  if (row.state !== 'active') return [...providers];
  const providerId = `acp:${profile.id}`;
  if (providers.some((candidate) => candidate.id === providerId)) return [...providers];
  const owned = entries.filter((entry) => entry.chain[0]?.plan?.profile === profile.id);
  const populated = applyAcpAccountRow(acpDropUpProvider(profile, listed, owned, current), row, owned, current, shownModel);
  const insertAt = providers.findIndex(
    (candidate) => candidate.source.kind !== 'add-model' && candidate.source.kind !== 'plan-request' && candidate.source.kind !== 'plan-acp',
  );
  const next = [...providers];
  if (insertAt < 0) next.push(populated);
  else next.splice(insertAt, 0, populated);
  return next;
};

export const applyProviderError = (
  provider: ModelDropUpProvider,
  message: string,
  ownedEntries: readonly MomongaModelEntry[],
  current: string | undefined,
  shownModel: (id: string) => string,
): ModelDropUpProvider => {
  const configured = ownedEntries.map((entry) => configuredItemOf(entry, current, shownModel));
  return {
    ...provider,
    status: 'error',
    models: [{ id: '__error__', label: message, active: false, disabled: true, truncate: 'end' }, ...configured],
  };
};

export const allConfiguredMissingFromServer = (providers: readonly ModelDropUpProvider[], entries: readonly MomongaModelEntry[]): boolean => {
  if (entries.length === 0) return false;
  if (providers.some((provider) => provider.status === 'loading')) return false;
  const hasEnabledAction = providers.some(
    (provider) =>
      provider.source.kind !== 'add-model' &&
      provider.disabled !== true &&
      provider.models.some((item) => item.disabled !== true && item.action !== undefined),
  );
  if (hasEnabledAction) return false;
  return providers.some((provider) => provider.models.some((item) => item.label.includes(`(${NOT_ON_SERVER_WORD})`)));
};

export const hasModelProviders = (providers: readonly ModelDropUpProvider[]): boolean =>
  providers.some((provider) => provider.source.kind !== 'add-model');

export const initialModelDropUpProviderIndex = (
  providers: readonly ModelDropUpProvider[],
  entries: readonly MomongaModelEntry[],
): number => {
  if (allConfiguredMissingFromServer(providers, entries)) {
    const addIndex = providers.findIndex((provider) => provider.source.kind === 'add-model');
    if (addIndex >= 0) return addIndex;
  }
  const activeReal = providers.findIndex((provider) => provider.source.kind !== 'add-model' && provider.active && provider.disabled !== true);
  if (activeReal >= 0) return activeReal;
  const firstReal = providers.findIndex((provider) => provider.source.kind !== 'add-model' && provider.disabled !== true);
  if (firstReal >= 0) return firstReal;
  const firstEnabled = providers.findIndex((provider) => provider.disabled !== true);
  return firstEnabled >= 0 ? firstEnabled : 0;
};
