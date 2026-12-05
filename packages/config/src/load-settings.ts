import type { PlanProfiles } from './models.ts';
import { approvalDigest, defaultComputerUseSettings } from './settings.ts';
import path from 'node:path';
import type { HooksSettings, PermissionMode, ResolvedSecuritySettings, SkillPolicySpec, VigilTraceCondition } from '@momonga/protocol';
import { DEFAULT_SANDBOX_NETWORK, DEFAULT_STOP_VALUES, STARTUP_TIMEOUT_MS, answeredLater, askedPaths } from '@momonga/foundation';
import type { FileSystem, LayoutEnvironment, PathAsking } from '@momonga/foundation';
import { askerOf } from './asker.ts';
import { acceptedCheckOf } from './declared-checks.ts';
import { hookGroupApprovalDigestOf } from './approval-digest.ts';
import type { Asker } from './asker.ts';
import type { SandboxNetworkSetting, StopValues } from '@momonga/foundation';

export type GatewayStopValues = Pick<StopValues, 'closeGraceMs' | 'managedServerStopGraceMs'>;
import { ConfigError, rethrowIfTransient, toConfigError } from './config-error.ts';
import {
  DEFAULT_UPDATE_STALL_TIMEOUT_MS,
  defaultContextSettings,
  defaultMemorySettings,
  defaultSessionsSettings,
  defaultToolsSettings,
  defaultVerificationSettings,
  mergeContextSettings,
  mergeMemorySettings,
  mergeSessionsSettings,
  mergeToolsSettings,
  mergeVerificationSettings,
  withCompletionConditions,
} from './context-settings.ts';
import { defaultSecuritySettings, mergeSecuritySettings, mergeSkillPolicies, unionTraceConditions } from './security-settings.ts';
import type { ResolvedContextSettings, ResolvedMemorySettings, ResolvedSessionsSettings, ResolvedToolsSettings, ResolvedVerificationSettings } from './context-settings.ts';
import { defaultOutputSettings, mergeOutputSettings } from './output-settings.ts';
import type { ResolvedOutputSettings } from './output-settings.ts';
import { keyStoreOf, layoutOf } from './layout.ts';
import { loadLayers, normalizeHooks } from './layers.ts';
import type { HookGroupSources, KeptLayers, Layer, TrustOracle, UserLayer } from './layers.ts';
import { READ_ALL_INTEGRATION_FILES } from './integration-files.ts';
import { admittedHookItems, cliUserOnlyHookMessage, userOnlyHookKeyOf } from './integration-rules.ts';
import { EDIT_TOOLS, NEGATION_PREFIX, NETWORK_RULE_SUBJECT, checkRuleText, isPathTool, parseRule, RuleParseError } from './rule.ts';
import type { PermissionRule, RuleEffect, RuleOrigin } from './rule.ts';
import { escapePointerSegment } from './json-file.ts';
import { assertSettings } from './settings.ts';
import { DEFAULT_AUTO_UPDATES, DEFAULT_PLAINTEXT_TOKEN_FILES, defaultSandboxSetting, defaultTuiSettings } from './setting-defaults.ts';
import type { HookGroups, McpServerApproval, ProjectApprovalsSettings, ProjectChecksSettings, RetentionSettings, AutoModeSettings, CredentialsSettings, McpSettings, RuntimeSettings, McpServerConfig, NetworkSettings, PriceEntrySettings, ResolvedComputerUseSettings, ResolvedLspSettings, ResolvedSandboxUnixSockets, ResolvedTuiSettings, ResolvedWebSearchSettings, SandboxSetting, Settings, TelemetrySettings, CeilingsSettings, ForgeInstanceSettings, LimitsSettings, MandateProfileSettings, IssuesSettings, OperationsSettings } from './settings.ts';
import { DEFAULT_WEB_SEARCH_PROVIDER } from './settings-schema.ts';
import type { ResolvedModels } from './models.ts';


export type ResolvedPermissions = {
  defaultMode?: PermissionMode;
  defaultModeOrigin?: RuleOrigin;
  allow: string[];
  ask: string[];
  deny: string[];
  additionalDirectories: string[];
};

export type ResolvedSettings = {
  permissions: ResolvedPermissions;
  env: Record<string, string>;
  credentials: Required<CredentialsSettings>;
  hooks: HooksSettings;
  hookGroupSources: HookGroupSources;
  pendingHooks: PendingHookGroup[];
  autoMode?: AutoModeSettings;
  enabledMcpjsonServers: McpServerApproval[];
  disabledMcpjsonServers: string[];
  enableAllProjectMcpServers?: boolean;
  mcpServers: Record<string, McpServerConfig>;
  mcp: McpSettings;
  models: ResolvedModels;
  autoUpdates: boolean;
  update: { stallTimeoutMs: number };
  daemon: { startupStallMs: number };
  tui: ResolvedTuiSettings;
  gateway: GatewayStopValues;
  runtime: RuntimeSettings;
  sandbox: SandboxSetting;
  sandboxWritten: boolean;
  sandboxNetwork: SandboxNetworkSetting;
  sandboxUnixSockets: ResolvedSandboxUnixSockets;
  telemetry?: TelemetrySettings;
  retention?: RetentionSettings;
  projectChecks?: ProjectChecksSettings;
  projectApprovals?: ProjectApprovalsSettings;
  network?: NetworkSettings;
  pricing?: PriceEntrySettings[];
  limits?: LimitsSettings;
  ceilings?: CeilingsSettings;
  mandates?: Record<string, MandateProfileSettings>;
  issues?: IssuesSettings;
  forges?: ForgeInstanceSettings[];
  operations?: OperationsSettings;
  memory: ResolvedMemorySettings;
  verification: ResolvedVerificationSettings;
  context: ResolvedContextSettings;
  tools: ResolvedToolsSettings;
  output: ResolvedOutputSettings;
  security: ResolvedSecuritySettings;
  skillPolicies: Record<string, SkillPolicySpec>;
  tracePolicies: VigilTraceCondition[];
  sessions: ResolvedSessionsSettings;
  webSearch: ResolvedWebSearchSettings;
  lsp: ResolvedLspSettings;
  computerUse: ResolvedComputerUseSettings;
};

export type PendingHookGroup = { event: keyof HooksSettings; group: HookGroups[number]; digest: string; source: string };

export type LoadSettingsOptions = {
  home: string;
  env: LayoutEnvironment;
  projectDir: string;
  cli: Settings;
  trust: TrustOracle;
  signal: AbortSignal;
  user?: UserLayer;
  kept?: KeptLayers;
  files?: FileSystem;
  planProfiles: PlanProfiles;
};

export type LoadSettingsResult = {
  settings: ResolvedSettings;
  rules: PermissionRule[];
  warnings: string[];
  files: string[];
};

const EFFECTS: readonly RuleEffect[] = ['allow', 'ask', 'deny'];

const sameToolFamily = (left: string, right: string): boolean => left === right || (EDIT_TOOLS.has(left) && EDIT_TOOLS.has(right));

const isNegation = (rule: PermissionRule): boolean => isPathTool(rule.tool) && rule.specifier?.startsWith(NEGATION_PREFIX) === true;

const isRelativeForm = (specifier: string): boolean => !specifier.startsWith('/') && !specifier.startsWith('~');

type ListedRule = { rule: PermissionRule; pointer: string };

const RULE_IGNORED = 'the rule is ignored';

const unreadableRule = (effect: RuleEffect, source: string, pointer: string, error: RuleParseError, warnings: string[]): void => {
  const problem = `${source}: invalid settings at ${pointer}: ${error.message}`;
  if (effect !== 'allow') throw new ConfigError(problem, { cause: error });
  warnings.push(`${problem}; ${RULE_IGNORED}`);
};

const attachNegations = (effect: RuleEffect, parsed: readonly ListedRule[], layer: Layer, warnings: string[]): PermissionRule[] => {
  const kept: PermissionRule[] = [];
  const mutableExceptions = new WeakMap<PermissionRule, string[]>();
  for (const { rule, pointer } of parsed) {
    if (!isNegation(rule)) {
      kept.push(rule);
      continue;
    }
    if (effect === 'allow') {
      unreadableRule(effect, layer.source, pointer, new RuleParseError(rule.text, 'negation_in_allow: a ! pattern is not allowed in an allow rule'), warnings);
      continue;
    }
    const pattern = (rule.specifier as string).slice(NEGATION_PREFIX.length);
    let attached = false;
    kept.forEach((earlier, index) => {
      if (!sameToolFamily(earlier.tool, rule.tool) || earlier.specifier === undefined || !isRelativeForm(earlier.specifier)) return;
      let list = mutableExceptions.get(earlier);
      if (list === undefined) {
        list = [...(earlier.exceptions ?? []), pattern];
        const cloned: PermissionRule = { ...earlier, exceptions: list };
        mutableExceptions.set(cloned, list);
        kept[index] = cloned;
      } else {
        list.push(pattern);
      }
      attached = true;
    });
    if (!attached) warnings.push(`${layer.source}: ${rule.text} carves nothing; ignored`);
  }
  return kept;
};

export const parseLayerRules = (layer: Layer, home: string, projectDir: string, warnings: string[]): PermissionRule[] =>
  EFFECTS.flatMap((effect) => {
    const parsed: ListedRule[] = [];
    for (const [index, text] of (layer.settings.permissions?.[effect] ?? []).entries()) {
      const pointer = `/permissions/${effect}/${index}`;
      let rule: PermissionRule;
      try {
        rule = parseRule(text, { effect, origin: layer.origin, source: layer.source, settingsRoot: layer.ruleRoot, home, cwd: projectDir });
      } catch (error) {
        if (!(error instanceof RuleParseError)) throw error;
        unreadableRule(effect, layer.source, pointer, error, warnings);
        continue;
      }
      if (rule.tool === NETWORK_RULE_SUBJECT && layer.origin !== 'user') {
        warnings.push(`${layer.source}: permissions.${effect} rule ${JSON.stringify(text)} is only honored in user settings; discarded`);
        continue;
      }
      parsed.push({ rule, pointer });
    }
    return attachNegations(effect, parsed, layer, warnings);
  });

const readableMandateRules = (texts: readonly string[], effect: RuleEffect, source: string, pointer: string, warnings: string[]): string[] =>
  texts.filter((text, index) => {
    try {
      checkRuleText(text);
      return true;
    } catch (error) {
      if (!(error instanceof RuleParseError)) throw error;
      unreadableRule(effect, source, `${pointer}/${index}`, error, warnings);
      return false;
    }
  });

const readableMandates = (mandates: Record<string, MandateProfileSettings>, source: string, warnings: string[]): Record<string, MandateProfileSettings> =>
  Object.fromEntries(
    Object.entries(mandates).map(([name, mandate]) => {
      const readable: MandateProfileSettings = { ...mandate };
      for (const effect of EFFECTS) {
        const texts = mandate[effect];
        if (texts !== undefined) readable[effect] = readableMandateRules(texts, effect, source, `/mandates/${escapePointerSegment(name)}/${effect}`, warnings);
      }
      return [name, readable];
    }),
  );

function* resolveDirectory(directory: string, layer: Layer, home: string, warnings: string[]): PathAsking<string | undefined> {
  const expanded = directory === '~' ? home : directory.startsWith('~/') ? path.join(home, directory.slice(2)) : directory;
  const resolved = yield* askedPaths.canonicalDirectory(path.resolve(layer.root, expanded));
  if (resolved.ok) return resolved.path;
  if (resolved.code !== 'missing') throw new ConfigError(`${layer.source}: additionalDirectories entry ${JSON.stringify(directory)} ${resolved.reason}`);
  warnings.push(`${layer.source}: additionalDirectories entry ${JSON.stringify(directory)} ${resolved.reason}; skipped`);
  return undefined;
}

function* ownedByProduct(entry: string, owned: readonly string[]): PathAsking<boolean> {
  for (const directory of owned) {
    if (yield* askedPaths.comparableContains(directory, entry)) return true;
  }
  return false;
}

function* enforceableUnixSockets({ source, allow }: { source: string; allow: string[] }, home: string, env: LayoutEnvironment, warnings: string[]): PathAsking<string[]> {
  if (allow.length === 0) return [];
  const owned = [layoutOf(home).root, keyStoreOf(home, env)];
  const enforceable: string[] = [];
  for (const entry of allow) {
    if (yield* ownedByProduct(entry, owned)) {
      warnings.push(`${source}: sandboxUnixSockets.allow entry ${JSON.stringify(entry)} is inside a directory momonga owns; its sockets are always denied; discarded`);
    } else {
      enforceable.push(entry);
    }
  }
  return enforceable;
}

export function* mergingLayers(layers: Layer[], models: ResolvedModels, home: string, projectDir: string, warnings: string[], env: LayoutEnvironment): PathAsking<ResolvedSettings> {
  let projectReal: string;
  try {
    projectReal = yield* askedPaths.realPath(projectDir);
  } catch (error) {
    rethrowIfTransient(error);
    throw toConfigError(error);
  }
  const merged: ResolvedSettings = {
    permissions: { allow: [], ask: [], deny: [], additionalDirectories: [] },
    env: {},
    credentials: { env: [], keep: [], valuePatterns: [], plaintextTokenFiles: DEFAULT_PLAINTEXT_TOKEN_FILES },
    hooks: {},
    hookGroupSources: {},
    pendingHooks: [],
    enabledMcpjsonServers: [],
    disabledMcpjsonServers: [],
    mcpServers: {},
    mcp: {},
    models,
    autoUpdates: DEFAULT_AUTO_UPDATES,
    update: { stallTimeoutMs: DEFAULT_UPDATE_STALL_TIMEOUT_MS },
    daemon: { startupStallMs: STARTUP_TIMEOUT_MS },
    tui: defaultTuiSettings(),
    gateway: { closeGraceMs: DEFAULT_STOP_VALUES.closeGraceMs, managedServerStopGraceMs: DEFAULT_STOP_VALUES.managedServerStopGraceMs },
    runtime: {},
    sandbox: defaultSandboxSetting(),
    sandboxWritten: false,
    sandboxNetwork: DEFAULT_SANDBOX_NETWORK,
    sandboxUnixSockets: { allow: [] },
    memory: defaultMemorySettings(),
    verification: defaultVerificationSettings(),
    context: defaultContextSettings(),
    tools: defaultToolsSettings(),
    output: defaultOutputSettings(),
    security: defaultSecuritySettings(),
    skillPolicies: {},
    tracePolicies: [],
    sessions: defaultSessionsSettings(),
    webSearch: { provider: DEFAULT_WEB_SEARCH_PROVIDER },
    lsp: { enabled: true, diagnosticsOnEdit: true, servers: {} },
    computerUse: defaultComputerUseSettings(),
  };
  let unixSockets: { source: string; allow: string[] } | undefined;
  let declaredCommands: string[] | undefined;
  const approvedHooks = new Set((layers.find((layer) => layer.origin === 'user')?.settings.projectApprovals?.[projectReal]?.hooks ?? []).map(approvalDigest));
  const isApprovedHookGroup = (event: keyof HooksSettings, group: HookGroups[number], source: string): boolean => {
    const digest = hookGroupApprovalDigestOf(event, group);
    if (approvedHooks.has(digest)) return true;
    merged.pendingHooks.push({ event, group, digest, source });
    warnings.push(`${source}: a ${event} hook group is not approved for this folder, or changed since it was approved; it does not run until it is approved`);
    return false;
  };
  for (const layer of layers) {
    const {
      permissions,
      env,
      credentials,
      hooks,
      autoMode,
      enabledMcpjsonServers,
      disabledMcpjsonServers,
      enableAllProjectMcpServers,
      mcpServers,
      mcp,
      autoUpdates,
      update,
      daemon,
      tui,
      gateway,
      runtime,
      sandbox,
      sandboxNetwork,
      sandboxUnixSockets,
      telemetry,
      retention,
      projectChecks,
      projectApprovals,
      network,
      pricing,
      limits,
      ceilings,
      mandates,
      issues,
      forges,
      operations,
      memory,
      verification,
      context,
      tools,
      output,
      security,
      skillPolicies,
      tracePolicies,
      sessions,
      webSearch,
      lsp,
      computerUse,
    } = layer.settings;
    merged.memory = mergeMemorySettings(merged.memory, memory);
    merged.verification = mergeVerificationSettings(merged.verification, verification);
    declaredCommands = verification?.commands ?? declaredCommands;
    merged.context = mergeContextSettings(merged.context, context);
    merged.tools = mergeToolsSettings(merged.tools, tools);
    merged.output = mergeOutputSettings(merged.output, output);
    merged.security = mergeSecuritySettings(merged.security, security);
    merged.sessions = mergeSessionsSettings(merged.sessions, sessions);
    merged.skillPolicies = mergeSkillPolicies(merged.skillPolicies, skillPolicies);
    if (tracePolicies !== undefined) {
      merged.tracePolicies = unionTraceConditions(merged.tracePolicies, tracePolicies) ?? [];
    }
    if (permissions?.defaultMode !== undefined) {
      merged.permissions.defaultMode = permissions.defaultMode;
      merged.permissions.defaultModeOrigin = layer.origin;
    }
    for (const effect of EFFECTS) merged.permissions[effect].push(...(permissions?.[effect] ?? []));
    for (const directory of permissions?.additionalDirectories ?? []) {
      const resolved = yield* resolveDirectory(directory, layer, home, warnings);
      if (resolved === undefined) continue;
      const repositoryControlled = layer.origin === 'project' || layer.origin === 'local';
      if (repositoryControlled && !(yield* askedPaths.comparableContains(projectReal, resolved))) {
        warnings.push(`${layer.source}: additionalDirectories entry ${JSON.stringify(directory)} is outside the project and only honored in user settings; discarded`);
      } else {
        merged.permissions.additionalDirectories.push(resolved);
      }
    }
    Object.assign(merged.env, env);
    merged.credentials.env.push(...(credentials?.env ?? []));
    merged.credentials.keep.push(...(credentials?.keep ?? []));
    merged.credentials.valuePatterns.push(...(credentials?.valuePatterns ?? []));
    if (credentials?.plaintextTokenFiles !== undefined) merged.credentials.plaintextTokenFiles = credentials.plaintextTokenFiles;
    for (const [event, groups] of Object.entries(hooks ?? {})) {
      const key = event as keyof HooksSettings;
      const sources = layer.hookGroupSources?.[key] ?? groups.map(() => layer.source);
      const admitted: HookGroups = [];
      const admittedSources: string[] = [];
      groups.forEach((group, index) => {
        const source = sources[index] as string;
        if (layer.origin === 'project' && !isApprovedHookGroup(key, group, source)) return;
        const kept = admittedHookItems(group, source, layer.origin === 'user', warnings);
        if (kept === undefined) return;
        admitted.push(kept);
        admittedSources.push(source);
      });
      if (admitted.length > 0) {
        merged.hooks[key] = [...(merged.hooks[key] ?? []), ...admitted];
        merged.hookGroupSources[key] = [...(merged.hookGroupSources[key] ?? []), ...admittedSources];
      }
    }
    if (autoMode !== undefined) merged.autoMode = autoMode;
    merged.enabledMcpjsonServers.push(...(enabledMcpjsonServers ?? []));
    merged.disabledMcpjsonServers.push(...(disabledMcpjsonServers ?? []));
    if (enableAllProjectMcpServers !== undefined) merged.enableAllProjectMcpServers = enableAllProjectMcpServers;
    Object.assign(merged.mcpServers, mcpServers);
    Object.assign(merged.mcp, mcp);
    if (autoUpdates !== undefined) merged.autoUpdates = autoUpdates;
    if (update !== undefined) merged.update = { ...merged.update, ...update };
    if (daemon !== undefined) merged.daemon = { ...merged.daemon, ...daemon };
    if (tui !== undefined) merged.tui = { ...merged.tui, ...tui };
    if (gateway !== undefined) merged.gateway = { ...merged.gateway, ...gateway };
    if (runtime !== undefined) merged.runtime = { ...merged.runtime, ...runtime };
    if (sandbox !== undefined) {
      merged.sandbox = sandbox;
      merged.sandboxWritten = true;
    }
    if (sandboxNetwork !== undefined) merged.sandboxNetwork = sandboxNetwork;
    if (sandboxUnixSockets !== undefined) unixSockets = { source: layer.source, allow: sandboxUnixSockets.allow ?? [] };
    if (telemetry !== undefined) merged.telemetry = telemetry;
    if (retention !== undefined) merged.retention = retention;
    if (projectChecks !== undefined) merged.projectChecks = projectChecks;
    if (projectApprovals !== undefined) merged.projectApprovals = projectApprovals;
    if (network !== undefined) merged.network = network;
    if (pricing !== undefined) merged.pricing = pricing;
    if (limits !== undefined) merged.limits = limits;
    if (ceilings !== undefined) merged.ceilings = ceilings;
    if (mandates !== undefined) merged.mandates = readableMandates(mandates, layer.source, warnings);
    if (issues !== undefined) merged.issues = issues;
    if (forges !== undefined) merged.forges = forges;
    if (operations !== undefined) merged.operations = operations;
    if (webSearch !== undefined) {
      const searxngUrl = webSearch.searxngUrl ?? merged.webSearch.searxngUrl;
      merged.webSearch = {
        provider: webSearch.provider ?? merged.webSearch.provider,
        ...(searxngUrl === undefined ? {} : { searxngUrl }),
      };
    }
    if (lsp !== undefined) {
      merged.lsp = {
        enabled: lsp.enabled ?? merged.lsp.enabled,
        diagnosticsOnEdit: lsp.diagnosticsOnEdit ?? merged.lsp.diagnosticsOnEdit,
        servers: { ...merged.lsp.servers, ...(lsp.servers ?? {}) },
      };
    }
    if (computerUse !== undefined) {
      merged.computerUse = {
        enabled: computerUse.enabled ?? merged.computerUse.enabled,
      };
    }
  }
  if (unixSockets !== undefined) merged.sandboxUnixSockets = { allow: yield* enforceableUnixSockets(unixSockets, home, env, warnings) };
  merged.verification = withCompletionConditions(merged.verification, declaredCommands, acceptedCheckOf(merged, projectReal));
  return merged;
}

export const mergeLayers = (layers: Layer[], models: ResolvedModels, home: string, projectDir: string, warnings: string[], env: LayoutEnvironment, { signal, paths }: Asker): Promise<ResolvedSettings> =>
  answeredLater(mergingLayers(layers, models, home, projectDir, warnings, env), paths, signal);

export const loadSettings = async ({ home, env, projectDir, cli, trust, signal, user, kept, files, planProfiles }: LoadSettingsOptions): Promise<LoadSettingsResult> => {
  const asker = askerOf(signal, files);
  const loaded = await loadLayers({ home, projectDir, trust, asker, planProfiles, integration: READ_ALL_INTEGRATION_FILES, ...(user === undefined ? {} : { user }), ...(kept === undefined ? {} : { kept }) });
  let cliSettings: Settings;
  const cliWarnings: string[] = [];
  try {
    cliSettings = normalizeHooks(assertSettings(cli, 'cli', planProfiles), 'cli', cliWarnings);
  } catch (error) {
    rethrowIfTransient(error);
    throw toConfigError(error);
  }
  if (cliSettings.models !== undefined) throw new ConfigError('cli: models settings are only honored in user settings');
  for (const groups of Object.values(cliSettings.hooks ?? {})) {
    for (const hook of groups.flatMap((group) => group.hooks)) {
      const key = userOnlyHookKeyOf(hook);
      if (key !== undefined) throw new ConfigError(cliUserOnlyHookMessage(key));
    }
  }
  const layers: Layer[] = [...loaded.layers, { origin: 'cli', source: 'cli', root: projectDir, ruleRoot: projectDir, settings: cliSettings }];
  const warnings = [...loaded.warnings, ...cliWarnings];
  const rules = layers.flatMap((layer) => parseLayerRules(layer, home, projectDir, warnings));
  const settings = await mergeLayers(layers, loaded.models, home, projectDir, warnings, env, asker);
  return { settings, rules, warnings, files: loaded.files };
};
