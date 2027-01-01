import path from 'node:path';
import type { FileSystem, KernelLockMechanism, Random } from '@momonga/foundation';
import { parseOutsideJson, systemRandom, writeFileAtomically } from '@momonga/foundation';
import {
  FACTORY_DEFAULT_MAX_CONCURRENT,
  FACTORY_MAX_ITEMS,
  FACTORY_MAX_TREND_BUCKETS,
} from '@momonga/protocol';
import type { FactoryConfig, FactoryItem, FactoryTrendBucket } from '@momonga/protocol';

export type PersistedFactoryState = {
  readonly version: 1;
  nextItemNumber: number;
  config: FactoryConfig;
  items: FactoryItem[];
  trend: FactoryTrendBucket[];
  seenFailureIds: string[];
};

export const defaultFactoryConfig = (): FactoryConfig => ({
  autoDispatch: true,
  maxConcurrent: FACTORY_DEFAULT_MAX_CONCURRENT,
  paused: false,
  scheduleEnabled: true,
});

export const emptyFactoryState = (): PersistedFactoryState => ({
  version: 1,
  nextItemNumber: 101,
  config: defaultFactoryConfig(),
  items: [],
  trend: [],
  seenFailureIds: [],
});

export const factoryDirOf = (home: string): string => path.join(home, '.momonga', 'factory');
export const factoryStateFileOf = (home: string): string => path.join(factoryDirOf(home), 'state.json');

const MAX_SEEN_FAILURES = 2000;

const writeTextAtomically = async (
  files: FileSystem,
  target: string,
  content: string,
  random: Random,
  lock: KernelLockMechanism,
): Promise<void> => {
  await files.mkdirPrivate(path.dirname(target));
  await writeFileAtomically(files, random, target, content, { mode: 0o600, lock });
};

const backupCorruptState = async (
  files: FileSystem,
  file: string,
  raw: string,
  random: Random,
  lock: KernelLockMechanism,
  timestampMs: number,
  onError?: (error: unknown) => void,
): Promise<void> => {
  const backupPath = `${file}.corrupt-${timestampMs}`;
  try {
    await writeTextAtomically(files, backupPath, raw, random, lock);
  } catch (backupError) {
    onError?.(backupError);
  }
};

export const loadFactoryState = async (
  files: FileSystem,
  home: string,
  options?: {
    readonly random?: Random;
    readonly lock?: KernelLockMechanism;
    readonly nowMs?: () => number;
    readonly onError?: (error: unknown) => void;
  },
): Promise<PersistedFactoryState> => {
  const file = factoryStateFileOf(home);
  let raw: string;
  try {
    raw = await files.readTextFile(file);
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code !== 'ENOENT') {
      options?.onError?.(new Error(`failed to read factory state at ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }));
    }
    return emptyFactoryState();
  }
  try {
    const parsed = parseOutsideJson(raw) as Partial<PersistedFactoryState> | null;
    if (parsed === null || typeof parsed !== 'object' || parsed.version !== 1) {
      if (options?.lock !== undefined) {
        await backupCorruptState(
          files,
          file,
          raw,
          options.random ?? systemRandom,
          options.lock,
          options.nowMs?.() ?? 0,
          options.onError,
        );
      }
      options?.onError?.(new Error(`factory state at ${file} had invalid schema/version; starting with empty state after backup`));
      return emptyFactoryState();
    }
    const cfg = parsed.config;
    const config: FactoryConfig =
      cfg !== null && typeof cfg === 'object'
        ? {
            autoDispatch: cfg.autoDispatch !== false,
            maxConcurrent:
              typeof cfg.maxConcurrent === 'number' && Number.isInteger(cfg.maxConcurrent) && cfg.maxConcurrent >= 1
                ? cfg.maxConcurrent
                : FACTORY_DEFAULT_MAX_CONCURRENT,
            paused: cfg.paused === true,
            ...(typeof cfg.pausedReason === 'string' && cfg.pausedReason !== '' ? { pausedReason: cfg.pausedReason } : {}),
            scheduleEnabled: cfg.scheduleEnabled !== false,
          }
        : defaultFactoryConfig();
    return {
      version: 1,
      nextItemNumber:
        typeof parsed.nextItemNumber === 'number' && Number.isInteger(parsed.nextItemNumber) && parsed.nextItemNumber >= 1
          ? parsed.nextItemNumber
          : 101,
      config,
      items: Array.isArray(parsed.items) ? parsed.items.slice(-FACTORY_MAX_ITEMS) : [],
      trend: Array.isArray(parsed.trend) ? parsed.trend.slice(-FACTORY_MAX_TREND_BUCKETS) : [],
      seenFailureIds: Array.isArray(parsed.seenFailureIds)
        ? parsed.seenFailureIds.filter((id): id is string => typeof id === 'string').slice(-MAX_SEEN_FAILURES)
        : [],
    };
  } catch (error) {
    if (options?.lock !== undefined) {
      await backupCorruptState(
        files,
        file,
        raw,
        options.random ?? systemRandom,
        options.lock,
        options.nowMs?.() ?? 0,
        options.onError,
      );
    }
    options?.onError?.(new Error(`corrupt factory state at ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }));
    return emptyFactoryState();
  }
};

export const saveFactoryState = async (
  files: FileSystem,
  home: string,
  state: PersistedFactoryState,
  random: Random,
  lock: KernelLockMechanism,
): Promise<void> => {
  const trimmed: PersistedFactoryState = {
    version: 1,
    nextItemNumber: state.nextItemNumber,
    config: state.config,
    items: state.items.slice(-FACTORY_MAX_ITEMS),
    trend: state.trend.slice(-FACTORY_MAX_TREND_BUCKETS),
    seenFailureIds: state.seenFailureIds.slice(-MAX_SEEN_FAILURES),
  };
  await writeTextAtomically(files, factoryStateFileOf(home), `${JSON.stringify(trimmed, null, 2)}\n`, random, lock);
};
