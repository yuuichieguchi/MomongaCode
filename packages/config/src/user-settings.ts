import { DEFAULT_STOP_VALUES, HOST_READ_BOUND_MS, STARTUP_TIMEOUT_MS, operationLimit, answeredLater, canonicalJson, createKeyedSerializer, isTransientErrno, sha256Hex, writeFileAtomically } from '@momonga/foundation';
import type { FileSystem, LayoutEnvironment, PathAsking, Random, StopValues, KernelLockMechanism } from '@momonga/foundation';
import { askerOf } from './asker.ts';
import type { Asker } from './asker.ts';
import { ConfigError, rethrowIfTransient, toConfigError } from './config-error.ts';
import { isAbsentPathError, isMissingFileError, parsedJsonOf, readJsonText } from './json-file.ts';
import type { JsonFile, JsonText } from './json-file.ts';
import { createKeptSettings } from './kept-settings.ts';
import type { KeptRecords, KeptSettings } from './kept-settings.ts';
import { keptOrThrow } from './last-good.ts';
import type { Kept } from './last-good.ts';
import { layoutOf } from './layout.ts';
import { NO_INTEGRATION_FILES, integrationSelectionOf, readIntegrationFiles, READ_ALL_INTEGRATION_FILES, withIntegrationKey } from './integration-files.ts';
import type { IntegrationFiles, IntegrationSelection } from './integration-files.ts';
import { readUserJsonFile, readUserLayer, userLayerFrom, userModelsOf, userSettingsFile } from './layers.ts';
import type { SectionSelection, UserLayer } from './layers.ts';
import { mergingLayers, parseLayerRules } from './load-settings.ts';
import type { ResolvedSettings } from './load-settings.ts';
import type { PlanProfiles, ResolvedModels } from './models.ts';
import type { SandboxSetting } from './settings.ts';

export type LoadUserSettingsOptions = { home: string; env: LayoutEnvironment; signal: AbortSignal; planProfiles: PlanProfiles; files?: FileSystem; sections?: SectionSelection };

export type LoadUserSettingsResult = { settings: ResolvedSettings; warnings: string[]; files: string[] };

type UserSettingsLoad = { settings: ResolvedSettings; user: UserLayer; warnings: string[] };

function* userSettingsFrom(home: string, env: LayoutEnvironment, read: JsonFile, planProfiles: PlanProfiles, sections?: SectionSelection, integration: IntegrationFiles = NO_INTEGRATION_FILES): PathAsking<UserSettingsLoad> {
  try {
    const user = yield* userLayerFrom(home, read, planProfiles, sections, integration);
    const warnings = [...user.warnings];
    const layers = user.layer === undefined ? [] : [user.layer];
    for (const layer of layers) parseLayerRules(layer, home, home, warnings);
    const settings = yield* mergingLayers(layers, user.models, home, home, warnings, env);
    return { settings, user, warnings };
  } catch (error) {
    rethrowIfTransient(error);
    throw toConfigError(error);
  }
}

const userSettingsOf = (home: string, env: LayoutEnvironment, read: JsonFile, planProfiles: PlanProfiles, { paths, signal }: Asker, sections?: SectionSelection, integration?: IntegrationFiles): Promise<UserSettingsLoad> =>
  answeredLater(userSettingsFrom(home, env, read, planProfiles, sections, integration), paths, signal);

export const userDocumentWarnings = async (home: string, env: LayoutEnvironment, document: unknown, asker: Asker, planProfiles: PlanProfiles): Promise<string[]> =>
  (await userSettingsOf(home, env, { found: true, value: document }, planProfiles, asker)).warnings;

export const defaultUserSettings = async (home: string, env: LayoutEnvironment, asker: Asker, planProfiles: PlanProfiles): Promise<ResolvedSettings> => (await userSettingsOf(home, env, { found: false }, planProfiles, asker)).settings;

export const loadUserSettings = async ({ home, env, signal, planProfiles, files, sections }: LoadUserSettingsOptions): Promise<LoadUserSettingsResult> => {
  const asker = askerOf(signal, files);
  const read = await readUserJsonFile(home, asker);
  const integration = await readIntegrationFiles(home, integrationSelectionOf(sections), asker, planProfiles);
  const { settings, user, warnings } = await userSettingsOf(home, env, read, planProfiles, asker, sections, integration);
  return { settings, warnings, files: user.files };
};

const NO_INTEGRATION_SELECTION: IntegrationSelection = { hooks: false, mcp: false };

export type UserModels = { resolved: ResolvedModels; planProfiles: PlanProfiles; sandbox?: SandboxSetting; autoModeClassifier?: string };

export const emptyUserModels = (planProfiles: PlanProfiles): UserModels => ({ resolved: userModelsOf(undefined, { source: 'settings', warnings: [], planProfiles }), planProfiles });

export const loadUserModels = async ({ home, signal, files, planProfiles }: Omit<LoadUserSettingsOptions, 'env'>): Promise<UserModels> => {
  const user = await readUserLayer(home, askerOf(signal, files), NO_INTEGRATION_SELECTION, planProfiles);
  const sandbox = user.layer?.settings.sandbox;
  const autoModeClassifier = user.models.classifier;
  return {
    resolved: user.models,
    planProfiles,
    ...(sandbox === undefined ? {} : { sandbox }),
    ...(autoModeClassifier === undefined ? {} : { autoModeClassifier }),
  };
};

export type AppliedRecordWrite = { kind: 'written'; seq: number } | { kind: 'unchanged'; seq: number } | { kind: 'invalid' };

type AppliedRecord = { seq: number; settings: unknown };

const MISSING_KEY = 'missing';

const contentKeyOf = (read: JsonText): string => (read.found ? sha256Hex(read.text) : MISSING_KEY);

const appliedRecordOf = (file: string, text: JsonText): AppliedRecord | undefined => {
  const read = parsedJsonOf(text, file);
  if (!read.found) return undefined;
  const { value } = read;
  if (typeof value !== 'object' || value === null) throw new ConfigError(`the applied settings record ${file} is not an object`);
  const { seq, settings } = value as Record<string, unknown>;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) throw new ConfigError(`the applied settings record ${file} has no positive integer seq`);
  return { seq, settings };
};

const UNREAD_IDENTITY = 'unread';

type AppliedRecordRead = { kind: 'absent' } | { kind: 'readable'; record: AppliedRecord } | { kind: 'unreadable'; reason: string; identity: string };

const readAppliedRecord = async (file: string, asker: Asker): Promise<AppliedRecordRead> => {
  let identity = UNREAD_IDENTITY;
  try {
    const text = await readJsonText(file, isAbsentPathError, asker);
    identity = contentKeyOf(text);
    const record = appliedRecordOf(file, text);
    return record === undefined ? { kind: 'absent' } : { kind: 'readable', record };
  } catch (error) {
    if (asker.signal.aborted) throw asker.signal.reason;
    rethrowIfTransient(error);
    return { kind: 'unreadable', reason: error instanceof Error ? error.message : String(error), identity };
  }
};

const unreadableRecordText = (file: string, reason: string): string => `the applied settings record ${file} is unreadable and was ignored: ${reason}`;

const APPLIED_RECORD_MODE = 0o600;

export type AppliedRecordPorts = { signal: AbortSignal; random: Random; lock: KernelLockMechanism; files?: FileSystem; env: LayoutEnvironment; planProfiles: PlanProfiles };

export const writeAppliedRecord = async (home: string, record: string, lastWrittenSeq: number | undefined, { signal, random, lock, files, env, planProfiles }: AppliedRecordPorts): Promise<AppliedRecordWrite> => {
  const asker = askerOf(signal, files);
  let read: JsonFile;
  try {
    read = await readUserJsonFile(home, asker);
    await userSettingsOf(home, env, read, planProfiles, asker);
  } catch (error) {
    if (error instanceof ConfigError) return { kind: 'invalid' };
    throw error;
  }
  const settings = read.found ? read.value : {};
  const previous = await readAppliedRecord(record, asker);
  if (previous.kind === 'readable' && canonicalJson(previous.record.settings) === canonicalJson(settings)) return { kind: 'unchanged', seq: previous.record.seq };
  const seq = (previous.kind === 'readable' ? previous.record.seq : (lastWrittenSeq ?? 0)) + 1;
  signal.throwIfAborted();
  await writeFileAtomically(asker.files, random, record, `${JSON.stringify({ seq, settings })}\n`, { mode: APPLIED_RECORD_MODE, lock });
  return { kind: 'written', seq };
};

export type UserSettingsLoaded = { settings: ResolvedSettings; user: UserLayer };

export function* userSettingsOfText(home: string, env: LayoutEnvironment, text: string | undefined, planProfiles: PlanProfiles): PathAsking<UserSettingsLoaded> {
  const file = userSettingsFile(home);
  const { settings, user } = yield* userSettingsFrom(home, env, parsedJsonOf(text === undefined ? { found: false } : { found: true, text }, file), planProfiles);
  return { settings, user };
}

export type UserSettingsSnapshot = UserSettingsLoaded | { error: ConfigError };

export type UserSettingsCacheOptions = {
  home: string;
  env: LayoutEnvironment;
  onWarning: (message: string) => void;
  keptRecords: KeptRecords;
  appliedRecord?: string;
  planProfiles: PlanProfiles;
  files?: FileSystem;
  sections?: SectionSelection;
  onLoaded?(loaded: UserSettingsLoaded): void;
};

export type UserSettingsCache = {
  load(signal: AbortSignal): Promise<UserSettingsSnapshot>;
  loadOrKeep(signal: AbortSignal): Promise<UserSettingsLoaded>;
  get(): ResolvedSettings;
  read(): UserSettingsLoaded;
  snapshot(): UserSettingsSnapshot;
  kept: KeptSettings;
};

export const userSettingsChangeKey = async (home: string, signal: AbortSignal, planProfiles: PlanProfiles, files?: FileSystem): Promise<string> => {
  const asker = askerOf(signal, files);
  const settingsKey = contentKeyOf(await readJsonText(layoutOf(home).settingsFile, isMissingFileError, asker));
  return withIntegrationKey(settingsKey, await readIntegrationFiles(home, READ_ALL_INTEGRATION_FILES, asker, planProfiles));
};

const READ_BEFORE_FIRST_LOAD = 'the user settings were read before their first load';

export const createUserSettingsCache = ({ home, env, onWarning, keptRecords, appliedRecord, planProfiles, files, sections, onLoaded }: UserSettingsCacheOptions): UserSettingsCache => {
  const file = userSettingsFile(home);
  const kept = createKeptSettings({ records: keptRecords, onWarning });
  const oneAtATime = createKeyedSerializer();
  let latest: UserSettingsSnapshot | undefined;
  let lastGood: Kept<UserSettingsLoaded>;
  let keptRead: JsonFile | undefined;
  let seenKey: string | undefined;
  let failedKey = '';
  let integration: IntegrationFiles = NO_INTEGRATION_FILES;
  const reportedNotices = new Set<string>();

  let notedSeq: number | undefined;
  let reportedRecordKey: string | undefined;

  const reportUnreadable = (record: string, identity: string, reason: string): void => {
    const key = `${identity}\u0000${reason}`;
    if (reportedRecordKey === key) return;
    reportedRecordKey = key;
    onWarning(unreadableRecordText(record, reason));
  };

  const readableRecord = async (asker: Asker): Promise<AppliedRecord | undefined> => {
    if (appliedRecord === undefined) return undefined;
    const recorded = await readAppliedRecord(appliedRecord, asker);
    if (recorded.kind === 'readable') return recorded.record;
    if (recorded.kind === 'unreadable') reportUnreadable(appliedRecord, recorded.identity, recorded.reason);
    return undefined;
  };

  const noteRecordSeq = async (asker: Asker): Promise<void> => {
    const recorded = await readableRecord(asker);
    if (recorded !== undefined) notedSeq = recorded.seq;
  };

  const newerAppliedCopy = async (asker: Asker): Promise<Kept<UserSettingsLoaded>> => {
    if (appliedRecord === undefined) return undefined;
    const recorded = await readableRecord(asker);
    if (recorded === undefined || (notedSeq !== undefined && recorded.seq <= notedSeq)) return undefined;
    const applied: JsonFile = { found: true, value: recorded.settings };
    let rebuilt: UserSettingsLoad;
    try {
      rebuilt = await userSettingsOf(home, env, applied, planProfiles, asker, sections, integration);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      reportUnreadable(appliedRecord, sha256Hex(canonicalJson(recorded.settings)), error.message);
      return undefined;
    }
    notedSeq = recorded.seq;
    keptRead = applied;
    lastGood = { value: { settings: rebuilt.settings, user: rebuilt.user } };
    return lastGood;
  };

  const keptCopy = async (asker: Asker): Promise<Kept<UserSettingsLoaded>> => {
    const applied = await newerAppliedCopy(asker);
    if (applied !== undefined) return applied;
    if (keptRead === undefined) {
      const recalled = await kept.recall(file, asker.signal);
      if (recalled === undefined) return undefined;
      keptRead = recalled.value;
    }
    const rebuilt = await userSettingsOf(home, env, keptRead, planProfiles, asker, sections, integration);
    lastGood = { value: { settings: rebuilt.settings, user: rebuilt.user } };
    return lastGood;
  };

  const failWith = async (error: ConfigError, key: string | undefined, asker: Asker): Promise<UserSettingsSnapshot> => {
    const failed = { error };
    latest = failed;
    failedKey = key ?? '';
    if ((await keptCopy(asker)) !== undefined) kept.report(file, { kind: 'invalid', error, identity: failedKey });
    return failed;
  };

  const loadContent = async (text: JsonText, key: string, settingsKey: string, asker: Asker): Promise<UserSettingsSnapshot> => {
    let current: UserSettingsLoaded;
    try {
      const read = parsedJsonOf(text, file);
      const loaded = await userSettingsOf(home, env, read, planProfiles, asker, sections, integration);
      const noticeTexts = new Set(integration.hooks.notices.map((notice) => notice.text));
      for (const warning of loaded.warnings) {
        if (!noticeTexts.has(warning)) onWarning(warning);
      }
      for (const notice of integration.hooks.notices) {
        if (reportedNotices.has(notice.identity)) continue;
        reportedNotices.add(notice.identity);
        onWarning(notice.text);
      }
      if (sections === undefined) await kept.remember(file, read, asker.signal);
      await noteRecordSeq(asker);
      current = { settings: loaded.settings, user: loaded.user };
      keptRead = read;
    } catch (error) {
      if (asker.signal.aborted) throw asker.signal.reason;
      rethrowIfTransient(error);
      const failed = await failWith(toConfigError(error), settingsKey, asker);
      seenKey = key;
      return failed;
    }
    latest = current;
    lastGood = { value: current };
    seenKey = key;
    onLoaded?.(current);
    return current;
  };

  const loadOnce = async (signal: AbortSignal): Promise<UserSettingsSnapshot> => {
    const asker = askerOf(signal, files);
    let text: JsonText;
    try {
      text = await readJsonText(file, isMissingFileError, asker);
      integration = await readIntegrationFiles(home, integrationSelectionOf(sections), asker, planProfiles);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      seenKey = undefined;
      rethrowIfTransient(error);
      return failWith(toConfigError(error), undefined, asker);
    }
    const settingsKey = contentKeyOf(text);
    const key = withIntegrationKey(settingsKey, integration);
    if (latest === undefined || key !== seenKey) return loadContent(text, key, settingsKey, asker);
    if ('error' in latest) await keptCopy(asker);
    return latest;
  };

  const load = (signal: AbortSignal): Promise<UserSettingsSnapshot> => oneAtATime(file, () => loadOnce(signal), signal);

  const snapshot = (): UserSettingsSnapshot => {
    if (latest === undefined) throw new Error(READ_BEFORE_FIRST_LOAD);
    return latest;
  };

  const read = (): UserSettingsLoaded => {
    const current = snapshot();
    if (!('error' in current)) return current;
    const copy = keptOrThrow('read', lastGood, current.error);
    const notice = kept.report(file, { kind: 'invalid', error: current.error, identity: failedKey });
    return { settings: copy.settings, user: { ...copy.user, warnings: [...copy.user.warnings, notice] } };
  };

  const loadOrKeep = async (signal: AbortSignal): Promise<UserSettingsLoaded> => {
    try {
      await load(signal);
    } catch (error) {
      if (!isTransientErrno(error)) throw error;
      return keptOrThrow('read', lastGood, error);
    }
    return read();
  };

  return { load, loadOrKeep, get: () => read().settings, read, snapshot, kept };
};

export const stopValuesOfSettings = ({ gateway, runtime, mcp }: Pick<ResolvedSettings, 'gateway' | 'runtime' | 'mcp'>): StopValues => ({
  ...gateway,
  drainTimeoutMs: runtime.drainTimeoutMs ?? DEFAULT_STOP_VALUES.drainTimeoutMs,
  mcpCloseGraceMs: mcp.closeGraceMs ?? DEFAULT_STOP_VALUES.mcpCloseGraceMs,
});

const STOP_VALUE_SECTIONS: SectionSelection = { gateway: true, runtime: ['drainTimeoutMs'], mcp: ['closeGraceMs'] };

export const readUserAutoUpdates = async ({ home, env, signal, files, planProfiles }: Omit<LoadUserSettingsOptions, 'sections'>): Promise<boolean> =>
  (await loadUserSettings({ home, env, signal, planProfiles, ...(files === undefined ? {} : { files }), sections: { autoUpdates: true } })).settings.autoUpdates;

export const readUserUpdateSettings = async ({ home, env, signal, files, planProfiles }: Omit<LoadUserSettingsOptions, 'sections'>): Promise<ResolvedSettings['update']> =>
  (await loadUserSettings({ home, env, signal, planProfiles, ...(files === undefined ? {} : { files }), sections: { update: true } })).settings.update;

export const readUserStopValues = async (home: string, env: LayoutEnvironment, signal: AbortSignal, planProfiles: PlanProfiles, files?: FileSystem): Promise<StopValues> =>
  stopValuesOfSettings((await loadUserSettings({ home, env, signal, planProfiles, ...(files === undefined ? {} : { files }), sections: STOP_VALUE_SECTIONS })).settings);

export type StopNoticePort = { onNotice(message: string): void };

export type UserStopValuesOptions = StopNoticePort & { home: string; env: LayoutEnvironment; signal: AbortSignal; planProfiles: PlanProfiles; files?: FileSystem };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const readUserStopValuesOrDefault = async ({ home, env, signal, planProfiles, files, onNotice }: UserStopValuesOptions): Promise<StopValues> => {
  try {
    return await readUserStopValues(home, env, signal, planProfiles, files);
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    onNotice(`the stop values could not be read from the user settings (${messageOf(error)}); the default values were used`);
    return DEFAULT_STOP_VALUES;
  }
};

const STARTUP_STALL = 'the start-up stall limit';

export const readUserStartupStallMsOrDefault = async ({ home, env, signal, planProfiles, files, onNotice }: UserStopValuesOptions): Promise<number> => {
  try {
    const asker = askerOf(signal, files);
    const read = await readUserJsonFile(home, asker);
    if (!read.found) return STARTUP_TIMEOUT_MS;
    return (await userSettingsOf(home, env, read, planProfiles, asker, { daemon: true })).settings.daemon.startupStallMs;
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    onNotice(`${STARTUP_STALL} could not be read from the user settings (${messageOf(error)}); the default value was used`);
    return STARTUP_TIMEOUT_MS;
  }
};

export const readUserStartupStallMsBounded = async (options: UserStopValuesOptions): Promise<number> => {
  const limit = operationLimit(options.signal, HOST_READ_BOUND_MS, `the read of ${STARTUP_STALL} from the user settings`);
  try {
    return await readUserStartupStallMsOrDefault({ ...options, signal: limit.signal });
  } finally {
    limit.dispose();
  }
};

export type StopValuesReaderOptions = StopNoticePort;

export type StopValuesReader = { read(): StopValues; remember(values: StopValues): void };

const STOP_VALUES_NOT_LOADED = 'the stop values were not loaded from the user settings before the stop; the default values were used';

export const createStopValuesReader = ({ onNotice }: StopValuesReaderOptions): StopValuesReader => {
  let remembered: StopValues | undefined;
  let noticed = false;
  return {
    read: () => {
      if (remembered !== undefined) return remembered;
      if (!noticed) onNotice(STOP_VALUES_NOT_LOADED);
      noticed = true;
      return DEFAULT_STOP_VALUES;
    },
    remember: (values) => {
      remembered = values;
    },
  };
};

export { ConfigError };
