import type { HookCommand, HooksSettings } from '@momonga/protocol';
import type { HookGroups, McpServerConfig, Settings } from './settings.ts';

export const INTEGRATION_FILE_SUFFIX = '.json';

const HIDDEN_PREFIX = '.';

const nameOf = (entry: string): Buffer => Buffer.from(entry.slice(0, -INTEGRATION_FILE_SUFFIX.length), 'utf8');

const byteOrderOfNames = (left: string, right: string): number => Buffer.compare(nameOf(left), nameOf(right));

export const integrationFileNames = (entries: readonly string[]): string[] =>
  entries.filter((entry) => !entry.startsWith(HIDDEN_PREFIX) && entry.endsWith(INTEGRATION_FILE_SUFFIX)).sort(byteOrderOfNames);

export const USER_LAYER_HOOK_KEYS = ['hosts', 'keepEnv', 'asyncRewake'] as const;

export type UserLayerHookKey = (typeof USER_LAYER_HOOK_KEYS)[number];

export const userOnlyHookKeyOf = (hook: HookCommand): UserLayerHookKey | undefined => USER_LAYER_HOOK_KEYS.find((key) => hook[key] !== undefined);

export const userOnlyHookWarning = (command: string, file: string, key: UserLayerHookKey): string =>
  `Hook "${command}" in ${file} was skipped: "${key}" is allowed only in user settings and ~/.momonga/hooks.`;

export const asyncTogetherWarning = (command: string, file: string): string => `Hook "${command}" in ${file} was skipped: "async" and "asyncRewake" cannot be used together.`;

export const cliUserOnlyHookMessage = (key: UserLayerHookKey): string => `cli: hook "${key}" is only honored in user settings`;

export type HookItemVerdict = { kind: 'kept' } | { kind: 'skipped'; warning: string };

export const hookItemVerdict = (hook: HookCommand, file: string, userLayer: boolean): HookItemVerdict => {
  const userOnly = userLayer ? undefined : userOnlyHookKeyOf(hook);
  if (userOnly !== undefined) return { kind: 'skipped', warning: userOnlyHookWarning(hook.command, file, userOnly) };
  if (hook.async !== undefined && hook.asyncRewake !== undefined) return { kind: 'skipped', warning: asyncTogetherWarning(hook.command, file) };
  return { kind: 'kept' };
};

export const admittedHookItems = (group: HookGroups[number], source: string, userLayer: boolean, warnings: string[]): HookGroups[number] | undefined => {
  const hooks = group.hooks.filter((hook) => {
    const verdict = hookItemVerdict(hook, source, userLayer);
    if (verdict.kind === 'skipped') warnings.push(verdict.warning);
    return verdict.kind === 'kept';
  });
  if (hooks.length === group.hooks.length) return group;
  return hooks.length === 0 ? undefined : { ...group, hooks };
};

export const honouredUserHooksOf = (hooks: HooksSettings, source: string): HooksSettings => {
  const honoured: HooksSettings = {};
  for (const [event, groups] of Object.entries(hooks) as Array<[keyof HooksSettings, HookGroups]>) {
    const admitted = groups.flatMap((group) => admittedHookItems(group, source, true, []) ?? []);
    if (admitted.length > 0) honoured[event] = admitted;
  }
  return honoured;
};

export const USER_LAYER_SERVER_KEYS = ['headersHelper', 'keepEnv', 'hosts'] as const;

export type UserLayerServerKey = (typeof USER_LAYER_SERVER_KEYS)[number];

export const userOnlyServerKeyOf = (config: McpServerConfig): UserLayerServerKey | undefined =>
  'url' in config ? USER_LAYER_SERVER_KEYS.find((key) => config[key] !== undefined) : undefined;

export const userOnlyServerText = (key: string): string => `${key} is only honored in user settings`;

export type ServerSource = { source: string; servers: Readonly<Record<string, McpServerConfig>> };

export type SourcedServer = { name: string; source: string; config: McpServerConfig };

export const nameCollisionWarning = (name: string, later: string, first: string): string => `MCP server "${name}" in ${later} was skipped: the name is already defined in ${first}.`;

export const firstDefinitions = (sources: readonly ServerSource[]): { servers: SourcedServer[]; warnings: string[] } => {
  const firstSource = new Map<string, string>();
  const servers: SourcedServer[] = [];
  const warnings: string[] = [];
  for (const { source, servers: defined } of sources) {
    for (const [name, config] of Object.entries(defined)) {
      const first = firstSource.get(name);
      if (first !== undefined) {
        warnings.push(nameCollisionWarning(name, source, first));
        continue;
      }
      firstSource.set(name, source);
      servers.push({ name, source, config });
    }
  }
  return { servers, warnings };
};

export const declaredNamesOfServer = (config: McpServerConfig): readonly string[] => ('url' in config ? (config.keepEnv ?? []) : []);

type Environment = Readonly<Record<string, string | undefined>>;

export const expansionEnvironmentOf = (declared: readonly string[], referenceEnv: Environment, clientValues: Environment): Record<string, string | undefined> => {
  const names = new Set(declared);
  const inherited = Object.entries(referenceEnv).filter(([name]) => !names.has(name));
  const declaredValues = [...names].filter((name) => Object.hasOwn(clientValues, name)).map((name) => [name, clientValues[name]] as const);
  return Object.fromEntries([...inherited, ...declaredValues]);
};

export const declaredEnvNamesOf = ({ layer }: { readonly layer: { readonly settings: Pick<Settings, 'hooks' | 'mcpServers'> } | undefined }): ReadonlySet<string> => {
  const names = new Set<string>();
  for (const groups of Object.values(layer?.settings.hooks ?? {})) {
    for (const hook of groups.flatMap((group) => group.hooks)) {
      if (hookItemVerdict(hook, '', true).kind === 'kept') for (const name of hook.keepEnv ?? []) names.add(name);
    }
  }
  for (const config of Object.values(layer?.settings.mcpServers ?? {})) {
    for (const name of declaredNamesOfServer(config)) names.add(name);
  }
  return names;
};
