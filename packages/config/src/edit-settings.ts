import type { PlanProfiles } from './models.ts';
import path from 'node:path';
import { answeredLater, canonicalJson, isRecord, systemFileLockPorts } from '@momonga/foundation';
import type { FileLockPorts, KernelLockMechanism, LayoutEnvironment } from '@momonga/foundation';
import type { HooksSettings } from '@momonga/protocol';
import { askerOf } from './asker.ts';
import type { Asker } from './asker.ts';
import { editUserSettings } from './edit-user-settings.ts';
import { settingsWriterPorts } from './file-lock.ts';
import { appendPermissionRule } from './append-rule.ts';
import { ConfigError, rethrowIfTransient, toConfigError } from './config-error.ts';
import { readIntegrationFiles } from './integration-files.ts';
import { honouredUserHooksOf } from './integration-rules.ts';
import type { IntegrationSelection } from './integration-files.ts';
import { readJsonFile } from './json-file.ts';
import { honouredBelowUserTrust, repositoryLayerFrom, userSettingsFile } from './layers.ts';
import { mergingLayers, parseLayerRules } from './load-settings.ts';
import type { ResolvedSettings } from './load-settings.ts';
import { localSettingsFileForRoot, worktreeRootOf } from './local-settings.ts';
import { projectMcpServersFile } from './mcp-servers.ts';
import type { RuleEffect } from './rule.ts';
import { defaultUserSettings, userDocumentWarnings } from './user-settings.ts';

export type SettingsLayer = 'user' | 'project' | 'local';

export type SettingsPath = readonly string[];

export type SettingsOperation =
  | { readonly kind: 'set'; readonly path: SettingsPath; readonly value: unknown }
  | { readonly kind: 'unset'; readonly path: SettingsPath }
  | { readonly kind: 'update'; readonly path: SettingsPath; update(current: unknown): unknown }
  | { readonly kind: 'addRule'; readonly effect: RuleEffect; readonly rule: string };

export type SettingsPlace = { readonly home: string; readonly projectDir: string };

export type EditSettingsOptions = { planProfiles: PlanProfiles; env: LayoutEnvironment; lock: KernelLockMechanism; ports?: FileLockPorts; lockTimeoutMs?: number; trusted: boolean; signal: AbortSignal };

export type SettingsShadow = { readonly layer: SettingsLayer; readonly file: string };

export type EditSettingsResult = { readonly shadowedBy: SettingsShadow | undefined };

export type SettingsLayerView = { readonly layer: SettingsLayer; readonly file: string; readonly document: Readonly<Record<string, unknown>> };

export type SettingsSnapshot = {
  readonly layers: readonly SettingsLayerView[];
  readonly targets: readonly SettingsLayer[];
  readonly defaults: ResolvedSettings;
  readonly mcpFile: string | undefined;
  readonly hookFiles: readonly { readonly file: string; readonly hooks: HooksSettings }[];
};

type Located = { readonly file: string; readonly root: string };

const configError = async <T>(work: () => Promise<T>, { signal }: Asker): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    rethrowIfTransient(error);
    throw toConfigError(error);
  }
};

const isHome = ({ home, projectDir }: SettingsPlace): boolean => path.resolve(projectDir) === path.resolve(home);

const locate = async (place: SettingsPlace, layer: SettingsLayer, asker: Asker): Promise<Located> => {
  if (layer === 'user') return { file: userSettingsFile(place.home), root: place.home };
  if (isHome(place)) throw new ConfigError(`${place.projectDir} is the home directory; it has no ${layer} settings`);
  if (layer === 'project') return { file: path.join(place.projectDir, '.momonga', 'settings.json'), root: place.projectDir };
  const root = await worktreeRootOf(place.home, place.projectDir, asker);
  return { file: localSettingsFileForRoot(place.home, root), root };
};

const loaderWarnings = async (place: SettingsPlace, env: LayoutEnvironment, layer: SettingsLayer, located: Located, document: unknown, asker: Asker, planProfiles: PlanProfiles): Promise<string[]> => {
  if (layer === 'user') return userDocumentWarnings(place.home, env, document, asker, planProfiles);
  try {
    const warnings: string[] = [];
    const built = repositoryLayerFrom(document, located.file, layer, located.root, warnings, planProfiles);
    if (built === undefined) return warnings;
    parseLayerRules(built, place.home, place.projectDir, warnings);
    const { models } = await defaultUserSettings(place.home, env, asker, planProfiles);
    await answeredLater(mergingLayers([built], models, place.home, place.projectDir, warnings, env), asker.paths, asker.signal);
    return warnings;
  } catch (error) {
    if (asker.signal.aborted) throw asker.signal.reason;
    rethrowIfTransient(error);
    throw toConfigError(error);
  }
};

type WrittenLoad = { readonly loads: true; readonly warnings: readonly string[] } | { readonly loads: false };

const writtenLoadOf = async (place: SettingsPlace, env: LayoutEnvironment, layer: SettingsLayer, located: Located, document: unknown, asker: Asker, planProfiles: PlanProfiles): Promise<WrittenLoad> => {
  try {
    return { loads: true, warnings: await loaderWarnings(place, env, layer, located, document, asker, planProfiles) };
  } catch (error) {
    if (error instanceof ConfigError) return { loads: false };
    throw error;
  }
};

const discardedByLoader = (written: WrittenLoad, result: readonly string[]): string | undefined => (written.loads ? result.find((warning) => !written.warnings.includes(warning)) : undefined);

const parentOf = (document: Record<string, unknown>, file: string, keys: SettingsPath): Record<string, unknown> => {
  let current = document;
  keys.forEach((key, index) => {
    const next = current[key];
    if (next !== undefined && !isRecord(next)) throw new ConfigError(`${file}: "${keys.slice(0, index + 1).join('.')}" must be an object`);
    const child = next ?? {};
    current[key] = child;
    current = child;
  });
  return current;
};

const pruneEmpty = (document: Record<string, unknown>, keys: SettingsPath): void => {
  for (let depth = keys.length; depth > 0; depth -= 1) {
    const holder = keys.slice(0, depth - 1).reduce<Record<string, unknown>>((current, key) => current[key] as Record<string, unknown>, document);
    const key = keys[depth - 1] as string;
    const value = holder[key];
    if (!isRecord(value) || Object.keys(value).length > 0) return;
    delete holder[key];
  }
};

const place = (document: Record<string, unknown>, file: string, target: SettingsPath, update: (current: unknown) => unknown): void => {
  const leaf = target.at(-1);
  if (leaf === undefined) throw new ConfigError(`${file}: a setting needs a name`);
  const parents = target.slice(0, -1);
  const holder = parentOf(document, file, parents);
  const next = update(holder[leaf]);
  if (next === undefined) delete holder[leaf];
  else holder[leaf] = next;
  pruneEmpty(document, parents);
};

const withRule = (rule: string) => (current: unknown): unknown => {
  const rules = Array.isArray(current) ? (current as unknown[]) : [];
  return rules.includes(rule) ? rules : [...rules, rule];
};

const apply = (document: Record<string, unknown>, file: string, operation: SettingsOperation): void => {
  switch (operation.kind) {
    case 'set':
      return place(document, file, operation.path, () => operation.value);
    case 'unset':
      return place(document, file, operation.path, () => undefined);
    case 'update':
      return place(document, file, operation.path, (current) => operation.update(current));
    case 'addRule':
      return place(document, file, ['permissions', operation.effect], withRule(operation.rule));
  }
};

const pathOf = (operation: SettingsOperation): SettingsPath | undefined => (operation.kind === 'addRule' ? undefined : operation.path);

const leafAt = (document: Record<string, unknown>, keys: SettingsPath): unknown =>
  keys.reduce<unknown>((current, key) => (isRecord(current) ? current[key] : undefined), document);

const isLeafValue = (value: unknown): boolean => value !== undefined && !Array.isArray(value) && !isRecord(value);

const layersAbove = (place: SettingsPlace, layer: SettingsLayer, trusted: boolean): readonly SettingsLayer[] => {
  if (isHome(place)) return [];
  if (layer === 'user') return trusted ? ['local', 'project'] : ['local'];
  if (layer === 'project') return ['local'];
  return [];
};

export const honouredPartOf = (layer: SettingsLayer, document: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => (layer === 'user' ? document : honouredBelowUserTrust(document));

type ShadowLookup = { readonly shadow: SettingsShadow; readonly value: unknown };

const shadowLookup = async (place: SettingsPlace, layer: SettingsLayer, trusted: boolean, operation: SettingsOperation, asker: Asker): Promise<ShadowLookup | undefined> => {
  const keys = pathOf(operation);
  if (keys === undefined) return undefined;
  for (const above of layersAbove(place, layer, trusted)) {
    const { file } = await locate(place, above, asker);
    const value = leafAt(honouredPartOf(above, await documentOf(file, asker)), keys);
    if (isLeafValue(value)) return { shadow: { layer: above, file }, value };
  }
  return undefined;
};

const shadowOf = async (place: SettingsPlace, layer: SettingsLayer, trusted: boolean, operation: SettingsOperation, asker: Asker): Promise<SettingsShadow | undefined> =>
  (await shadowLookup(place, layer, trusted, operation, asker))?.shadow;

const checkedApply = async (settingsPlace: SettingsPlace, layer: SettingsLayer, located: Located, document: Record<string, unknown>, operation: SettingsOperation, asker: Asker, options: Pick<EditSettingsOptions, 'env' | 'planProfiles'>): Promise<boolean> => {
  const before = canonicalJson(document);
  const written = await writtenLoadOf(settingsPlace, options.env, layer, located, document, asker, options.planProfiles);
  apply(document, located.file, operation);
  if (canonicalJson(document) === before) return false;
  const refusal = discardedByLoader(written, await loaderWarnings(settingsPlace, options.env, layer, located, document, asker, options.planProfiles));
  if (refusal !== undefined) throw new ConfigError(refusal);
  return true;
};

export const editSettings = async (settingsPlace: SettingsPlace, layer: SettingsLayer, operation: SettingsOperation, options: EditSettingsOptions): Promise<EditSettingsResult> => {
  const asker = askerOf(options.signal);
  const located = await configError(() => locate(settingsPlace, layer, asker), asker);
  if (layer === 'local' && operation.kind === 'addRule') {
    await configError(
      () =>
        appendPermissionRule({
          home: settingsPlace.home,
          projectDir: settingsPlace.projectDir,
          rule: operation.rule,
          effect: operation.effect,
        lock: options.lock,
          ports: options.ports ?? systemFileLockPorts,
          signal: options.signal,
          ...(options.lockTimeoutMs === undefined ? {} : { lockTimeoutMs: options.lockTimeoutMs }),
        }),
      asker,
    );
    return { shadowedBy: undefined };
  }
  await editUserSettings(
    located.file,
    (document) => checkedApply(settingsPlace, layer, located, document, operation, asker, options),
    settingsWriterPorts(settingsPlace.home, options),
  );
  return { shadowedBy: await configError(() => shadowOf(settingsPlace, layer, options.trusted, operation, asker), asker) };
};

export type SettingsEditPreview = {
  readonly file: string;
  readonly before: unknown;
  readonly after: unknown;
  readonly changed: boolean;
  readonly shadowedBy: SettingsShadow | undefined;
  readonly shadowValue: unknown;
};

export type PreviewSettingsOptions = Pick<EditSettingsOptions, 'planProfiles' | 'env' | 'trusted' | 'signal'>;

export const previewSettingsEdit = async (settingsPlace: SettingsPlace, layer: SettingsLayer, operation: SettingsOperation, options: PreviewSettingsOptions): Promise<SettingsEditPreview> => {
  const asker = askerOf(options.signal);
  return configError(async () => {
    const located = await locate(settingsPlace, layer, asker);
    const document = await documentOf(located.file, asker);
    const keys = pathOf(operation);
    const before = keys === undefined ? undefined : leafAt(document, keys);
    const working = structuredClone(document);
    const changed = await checkedApply(settingsPlace, layer, located, working, operation, asker, options);
    const after = keys === undefined ? undefined : leafAt(working, keys);
    const lookup = await shadowLookup(settingsPlace, layer, options.trusted, operation, asker);
    return { file: located.file, before, after, changed, shadowedBy: lookup?.shadow, shadowValue: lookup?.value };
  }, asker);
};

const documentOf = async (file: string, asker: Asker): Promise<Record<string, unknown>> => {
  const read = await readJsonFile(file, asker);
  if (!read.found) return {};
  if (!isRecord(read.value)) throw new ConfigError(`${file}: settings must be a JSON object`);
  return read.value;
};

export type SettingsSnapshotRequest = SettingsPlace & { readonly planProfiles: PlanProfiles; readonly env: LayoutEnvironment; readonly trusted: boolean; readonly signal: AbortSignal };

const ONLY_HOOK_FILES: IntegrationSelection = { hooks: true, mcp: false };

export const readSettingsSnapshot = async (settingsPlace: SettingsSnapshotRequest): Promise<SettingsSnapshot> => {
  const asker = askerOf(settingsPlace.signal);
  return configError(async () => {
    const repository = !isHome(settingsPlace);
    const shown: SettingsLayer[] = ['user', ...(repository && settingsPlace.trusted ? (['project'] as const) : []), ...(repository ? (['local'] as const) : [])];
    const layers: SettingsLayerView[] = [];
    for (const layer of shown) {
      const { file } = await locate(settingsPlace, layer, asker);
      layers.push({ layer, file, document: await documentOf(file, asker) });
    }
    return {
      layers,
      targets: shown,
      defaults: await defaultUserSettings(settingsPlace.home, settingsPlace.env, asker, settingsPlace.planProfiles),
      mcpFile: repository ? projectMcpServersFile(settingsPlace.projectDir) : undefined,
      hookFiles: (await readIntegrationFiles(settingsPlace.home, ONLY_HOOK_FILES, asker, settingsPlace.planProfiles)).hooks.files.map(({ source, hooks }) => ({ file: source, hooks: honouredUserHooksOf(hooks, source) })),
    };
  }, asker);
};
