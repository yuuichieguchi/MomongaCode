import { createRedactor, isRecord } from '@momonga/foundation';
import { ConfigError, rethrowIfTransient } from './config-error.ts';
import { editSettings, honouredPartOf, previewSettingsEdit } from './edit-settings.ts';
import type { EditSettingsOptions, PreviewSettingsOptions, SettingsLayer, SettingsOperation, SettingsPlace, SettingsShadow, SettingsSnapshot } from './edit-settings.ts';
import { USER_LAYER_ONLY_PARTS, USER_LAYER_ONLY_SETTINGS } from './layers.ts';
import { SETTING_READ_POINTS, settingReadPointOf } from './setting-read-points.ts';
import { SETTINGS_SCHEMA } from './settings-schema.ts';

export const AI_EDITABLE_SETTINGS_KEYS: readonly string[] = [
  'tui.theme',
  'tui.notify',
  'tui.screenReader',
  'tui.reducedMotion',
  'tui.screen',
  'tui.mouse',
  'tui.copyOnSelect',
  'tui.attachFileMentions',
  'tui.promptSuggestions',
  'tui.sidebar',
  'output.style',
  'context.adaptiveBudget',
  'context.autoCompact',
  'context.compactAt',
  'context.cachePrefix',
  'context.outputFormatters',
  'context.loopGuidance',
  'context.observedCapacity',
  'context.unboundedOutputReserve',
  'tools.deferral',
  'tools.conciseDescriptions',
  'tools.bash.defaultTimeoutMs',
  'tools.bash.maxTimeoutMs',
  'tools.bash.onTimeout',
  'tools.bash.backgroundTimeoutMs',
  'tools.bash.maxBackgroundTimeoutMs',
  'tools.bash.drainIdleMs',
  'tools.search.timeoutMs',
  'tools.operations.timeoutMs',
  'memory.reflection.enabled',
  'memory.reflection.maxTokens',
  'memory.forgetAfterDays',
  'memory.repositoryFacts',
  'memory.autoReview',
  'memory.autoReviewModel',
  'models.start',
  'models.effort',
  'models.fallback',
  'models.roles.compaction',
  'models.roles.reflection',
  'models.roles.analysis',
  'models.roles.subagent',
  'models.headersTimeoutMs',
  'models.idleTimeoutMs',
  'webSearch.provider',
  'lsp.enabled',
  'lsp.diagnosticsOnEdit',
  'verification.required',
  'verification.manifests',
  'autoUpdates',
  'update.stallTimeoutMs',
  'daemon.startupStallMs',
  'gateway.closeGraceMs',
  'gateway.managedServerStopGraceMs',
  'runtime.drainTimeoutMs',
  'retention.days',
  'mcp.toolIdleTimeoutNetworkMs',
  'mcp.toolIdleTimeoutStdioMs',
  'mcp.toolTotalTimeoutMs',
  'mcp.closeGraceMs',
  'mcp.connectTimeoutMs',
  'mcp.maxMemoryMb',
  'mcp.idleReapMs',
  'limits.maxCostUsd',
  'pricing',
];

export const REDACTED_SETTING = '[redacted]';

const PROTOTYPE_SEGMENTS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export const settingPathOf = (key: string): string[] | undefined => {
  const segments = key.split('.');
  if (segments.some((segment) => segment === '' || PROTOTYPE_SEGMENTS.has(segment))) return undefined;
  return segments;
};

const childSchemas = (node: Record<string, unknown>, segment: string): Record<string, unknown>[] => {
  const found: Record<string, unknown>[] = [];
  const properties = node['properties'];
  if (isRecord(properties) && Object.hasOwn(properties, segment) && isRecord(properties[segment])) found.push(properties[segment]);
  const additional = node['additionalProperties'];
  if (found.length === 0 && isRecord(additional)) found.push(additional);
  for (const key of ['oneOf', 'anyOf'] as const) {
    const alternatives = node[key];
    if (Array.isArray(alternatives)) for (const alternative of alternatives) if (isRecord(alternative)) found.push(...childSchemas(alternative, segment));
  }
  return found;
};

const walkSchema = (node: Record<string, unknown>, segments: readonly string[]): Record<string, unknown> | undefined => {
  const [head, ...rest] = segments;
  if (head === undefined) return node;
  for (const child of childSchemas(node, head)) {
    const reached = walkSchema(child, rest);
    if (reached !== undefined) return reached;
  }
  return undefined;
};

export const schemaAtSettingPath = (key: string): Record<string, unknown> | undefined => {
  const segments = settingPathOf(key);
  if (segments === undefined) return undefined;
  return walkSchema(SETTINGS_SCHEMA as unknown as Record<string, unknown>, segments);
};

export type SettingKeyClass = 'editable' | 'human_only' | 'unknown';

export const classifySettingKey = (key: string): SettingKeyClass => {
  if (AI_EDITABLE_SETTINGS_KEYS.includes(key)) return 'editable';
  return schemaAtSettingPath(key) === undefined ? 'unknown' : 'human_only';
};

export const isUserOnlySettingKey = (key: string): boolean => {
  const top = key.split('.')[0] ?? '';
  if (USER_LAYER_ONLY_SETTINGS.includes(top)) return true;
  return USER_LAYER_ONLY_PARTS.some((part) => key === part || key.startsWith(`${part}.`));
};

export const settingAppliesText = (key: string): string => {
  let point: ReturnType<typeof settingReadPointOf>;
  try {
    point = settingReadPointOf(key, SETTING_READ_POINTS);
  } catch {
    return 'applies when the setting is next read';
  }
  if (point === 'start') return 'applies from the next session';
  if (point === 'daemon-start') return 'applies when the daemon next starts';
  return 'applies now';
};

const SECRET_PREFIXES: readonly (readonly string[])[] = [['env'], ['credentials'], ['telemetry', 'otlp', 'headers']];

const isSecretPath = (segments: readonly string[]): boolean => {
  if (SECRET_PREFIXES.some((prefix) => prefix.every((segment, index) => segments[index] === segment))) return true;
  if (segments[0] === 'mcpServers' && segments.length >= 3 && ['env', 'headers', 'secretEnv'].includes(segments[2] ?? '')) return true;
  if (segments[0] === 'lsp' && segments[1] === 'servers' && segments.length >= 4 && segments[3] === 'env') return true;
  return false;
};

const maskAll = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(maskAll);
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, maskAll(entry)]));
  return REDACTED_SETTING;
};

const textRedactor = createRedactor({ credentials: [] });

const redactAt = (segments: readonly string[], value: unknown): unknown => {
  if (isSecretPath(segments)) return maskAll(value);
  if (typeof value === 'string') return textRedactor.whole(value);
  if (Array.isArray(value)) return value.map((entry) => redactAt(segments, entry));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, redactAt([...segments, name], entry)]));
  return value;
};

export const redactSettingsValue = (key: string, value: unknown): unknown => redactAt(settingPathOf(key) ?? [], value);

export const redactSettingsDocument = (document: Readonly<Record<string, unknown>>): Record<string, unknown> => redactAt([], document) as Record<string, unknown>;

const showValue = (key: string, value: unknown): string => (value === undefined ? 'not set' : JSON.stringify(redactSettingsValue(key, value)));

const valueAt = (document: Readonly<Record<string, unknown>>, segments: readonly string[]): unknown =>
  segments.reduce<unknown>((current, segment) => (isRecord(current) && Object.hasOwn(current, segment) ? current[segment] : undefined), document);

export type SettingsViewResult = { readonly ok: boolean; readonly output: string };

const HUMAN_ONLY_REMINDER = 'Security and authority settings (permissions, sandbox, security, hooks, mcpServers, env, credentials, …) can only be changed by a person with /config; propose standing rules with RulePropose.';

export const settingsViewOf = (snapshot: SettingsSnapshot, key?: string): SettingsViewResult => {
  if (key === undefined || key.trim() === '') {
    const lines: string[] = [];
    for (const layer of snapshot.layers) {
      const document = redactSettingsDocument(honouredPartOf(layer.layer, layer.document));
      const empty = Object.keys(document).length === 0;
      lines.push(`${layer.layer} (${layer.file}):`, empty ? '  (nothing set)' : JSON.stringify(document, null, 2));
    }
    lines.push('', `Settings the assistant may change (each change needs a person's approval): ${AI_EDITABLE_SETTINGS_KEYS.join(', ')}`, HUMAN_ONLY_REMINDER);
    return { ok: true, output: lines.join('\n') };
  }
  const segments = settingPathOf(key);
  const schema = schemaAtSettingPath(key);
  if (segments === undefined || schema === undefined) return { ok: false, output: `Unknown setting "${key}".` };
  const lines: string[] = [];
  let effective: { layer: SettingsLayer; value: unknown } | undefined;
  for (const layer of [...snapshot.layers].reverse()) {
    const value = valueAt(honouredPartOf(layer.layer, layer.document), segments);
    if (value !== undefined) {
      effective = { layer: layer.layer, value };
      break;
    }
  }
  lines.push(effective === undefined ? `${key}: not set (default ${showValue(key, schema['default'])})` : `${key}: ${showValue(key, effective.value)} (from ${effective.layer} settings)`);
  if (effective !== undefined) lines.push(`  default: ${showValue(key, schema['default'])}`);
  for (const layer of snapshot.layers) lines.push(`  ${layer.layer} (${layer.file}): ${showValue(key, valueAt(layer.document, segments))}`);
  lines.push(`  ${settingAppliesText(key)}`);
  lines.push(classifySettingKey(key) === 'editable' ? '  the assistant may change this setting with a person\'s approval' : '  only a person can change this setting, with /config');
  if (isUserOnlySettingKey(key)) lines.push('  only user settings count; project and local settings ignore it');
  return { ok: true, output: lines.join('\n') };
};

export type SettingsChangeRequest = {
  readonly action: 'set' | 'unset';
  readonly key: string;
  readonly value?: unknown;
  readonly layer?: SettingsLayer;
  readonly aiMode: boolean;
};

export type SettingsChangePreview =
  | {
      readonly ok: true;
      readonly layer: SettingsLayer;
      readonly file: string;
      readonly key: string;
      readonly before: unknown;
      readonly after: unknown;
      readonly changed: boolean;
      readonly applies: string;
      readonly shadowedBy: SettingsShadow | undefined;
      readonly shadowValue: unknown;
      readonly summary: string;
    }
  | { readonly ok: false; readonly reason: string };

export type ApplyOptions = EditSettingsOptions;

const refusal = (reason: string): SettingsChangePreview => ({ ok: false, reason });

const operationOf = (request: SettingsChangeRequest, segments: readonly string[]): SettingsOperation =>
  request.action === 'unset' ? { kind: 'unset', path: segments } : { kind: 'set', path: segments, value: request.value };

const refusalOf = (request: SettingsChangeRequest, layer: SettingsLayer, trusted: boolean): string | undefined => {
  const kind = classifySettingKey(request.key);
  if (kind === 'unknown') return `Unknown setting "${request.key}".`;
  if (kind === 'human_only' && request.aiMode) {
    return `"${request.key}" is a human-only security or authority setting and cannot be changed by an AI tool. Use /config${request.key.startsWith('permissions') ? ' (or RulePropose for standing deny/ask rules)' : ''}.`;
  }
  if (request.action === 'set' && request.value === undefined) return `Setting "${request.key}" needs a value.`;
  if (layer === 'project' && !trusted) return 'This project folder is not trusted, so project settings cannot be written. Use layer "user" or "local".';
  if (layer !== 'user' && isUserOnlySettingKey(request.key)) return `"${request.key}" is only honored in user settings; use layer "user".`;
  return undefined;
};

const shadowText = (key: string, layer: SettingsLayer, shadow: SettingsShadow, value: unknown): string =>
  `Saved to ${layer}. ${shadow.layer} sets it in ${shadow.file}, so the value in effect is still ${showValue(key, value)}.`;

export const previewSettingsChange = async (place: SettingsPlace, request: SettingsChangeRequest, options: PreviewSettingsOptions): Promise<SettingsChangePreview> => {
  const layer = request.layer ?? 'user';
  const segments = settingPathOf(request.key);
  if (segments === undefined) return refusal(`Unknown setting "${request.key}".`);
  const refused = refusalOf(request, layer, options.trusted);
  if (refused !== undefined) return refusal(refused);
  try {
    const result = await previewSettingsEdit(place, layer, operationOf(request, segments), options);
    const applies = settingAppliesText(request.key);
    const verb = request.action === 'unset' ? 'Remove' : 'Set';
    const lines = [`${verb} ${request.key} in ${layer} settings (${result.file}): ${showValue(request.key, result.before)} -> ${showValue(request.key, result.after)}; ${applies}.`];
    if (!result.changed) lines.push('No change: the file already has this value.');
    if (result.shadowedBy !== undefined) lines.push(`Note: ${result.shadowedBy.layer} sets it in ${result.shadowedBy.file}, so the value in effect stays ${showValue(request.key, result.shadowValue)}.`);
    return { ok: true, layer, file: result.file, key: request.key, before: result.before, after: result.after, changed: result.changed, applies, shadowedBy: result.shadowedBy, shadowValue: result.shadowValue, summary: lines.join(' ') };
  } catch (error) {
    if (error instanceof ConfigError) return refusal(error.message);
    rethrowIfTransient(error);
    throw error;
  }
};

export type SettingsChangeResult = { readonly ok: true; readonly mutated: boolean; readonly output: string; readonly preview: Extract<SettingsChangePreview, { ok: true }> } | { readonly ok: false; readonly reason: string };

export const applySettingsChange = async (place: SettingsPlace, request: SettingsChangeRequest, options: ApplyOptions): Promise<SettingsChangeResult> => {
  const preview = await previewSettingsChange(place, request, options);
  if (!preview.ok) return { ok: false, reason: preview.reason };
  if (!preview.changed) return { ok: true, mutated: false, output: `No change: ${request.key} in ${preview.layer} settings is already ${showValue(request.key, preview.after)}.`, preview };
  const segments = settingPathOf(request.key) as string[];
  try {
    const { shadowedBy } = await editSettings(place, preview.layer, operationOf(request, segments), options);
    const done = `${request.action === 'unset' ? 'Removed' : 'Saved'} ${request.key} in ${preview.layer} settings (${preview.file}): ${showValue(request.key, preview.before)} -> ${showValue(request.key, preview.after)}; ${preview.applies}.`;
    const lines = shadowedBy === undefined ? [done] : [done, shadowText(request.key, preview.layer, shadowedBy, preview.shadowValue)];
    return { ok: true, mutated: true, output: lines.join(' '), preview };
  } catch (error) {
    if (error instanceof ConfigError) return { ok: false, reason: error.message };
    throw error;
  }
};
