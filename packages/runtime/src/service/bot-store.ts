import path from 'node:path';
import type { FileSystem, KernelLockMechanism, Random } from '@momonga/foundation';
import { parseOutsideJson, sha256Hex, systemRandom, writeFileAtomically } from '@momonga/foundation';
import type { BotInboxItem, BotRecord, BotRoutineRecord, BotRunRecord } from '@momonga/protocol';
import { BOT_MAX_INBOX_ITEMS, BOT_MAX_RUN_RECORDS } from '@momonga/protocol';

export type BotWebhookTokenEntry = {
  readonly slug: string;
  readonly routineId: string;
  readonly tokenSha256: string;
  readonly tokenHint: string;
  readonly createdAt: string;
};

export type PersistedBotState = {
  readonly version: 1;
  pausedAll: boolean;
  bots: BotRecord[];
  routines: BotRoutineRecord[];
  runs: BotRunRecord[];
  inbox: BotInboxItem[];
  webhookTokens: BotWebhookTokenEntry[];
};

const emptyState = (): PersistedBotState => ({
  version: 1,
  pausedAll: false,
  bots: [],
  routines: [],
  runs: [],
  inbox: [],
  webhookTokens: [],
});

export const botsDirOf = (home: string): string => path.join(home, '.momonga', 'bots');
export const botStateFileOf = (home: string): string => path.join(botsDirOf(home), 'state.json');
export const botMemoryFileOf = (home: string, botId: string): string => path.join(botsDirOf(home), botId, 'memory.md');

export const hashWebhookToken = (token: string): string => sha256Hex(token);

export const tokenHintOf = (token: string): string =>
  token.length <= 8 ? '****' : `${token.slice(0, 4)}…${token.slice(-4)}`;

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

export const loadBotState = async (
  files: FileSystem,
  home: string,
  options?: {
    readonly random?: Random;
    readonly lock?: KernelLockMechanism;
    readonly nowMs?: () => number;
    readonly onError?: (error: unknown) => void;
  },
): Promise<PersistedBotState> => {
  const file = botStateFileOf(home);
  let raw: string;
  try {
    raw = await files.readTextFile(file);
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code !== 'ENOENT') {
      options?.onError?.(new Error(`failed to read bot state at ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }));
    }
    return emptyState();
  }
  try {
    const parsed = parseOutsideJson(raw) as Partial<PersistedBotState> | null;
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
      options?.onError?.(new Error(`bot state at ${file} had invalid schema/version; starting with empty state after backup`));
      return emptyState();
    }
    return {
      version: 1,
      pausedAll: parsed.pausedAll === true,
      bots: Array.isArray(parsed.bots) ? parsed.bots : [],
      routines: Array.isArray(parsed.routines) ? parsed.routines : [],
      runs: Array.isArray(parsed.runs) ? parsed.runs.slice(-BOT_MAX_RUN_RECORDS) : [],
      inbox: Array.isArray(parsed.inbox) ? parsed.inbox.slice(-BOT_MAX_INBOX_ITEMS) : [],
      webhookTokens: Array.isArray(parsed.webhookTokens) ? parsed.webhookTokens : [],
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
    options?.onError?.(new Error(`corrupt bot state at ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }));
    return emptyState();
  }
};

export const saveBotState = async (
  files: FileSystem,
  home: string,
  state: PersistedBotState,
  lock: KernelLockMechanism,
  random: Random = systemRandom,
): Promise<void> => {
  const trimmed: PersistedBotState = {
    version: 1,
    pausedAll: state.pausedAll,
    bots: state.bots,
    routines: state.routines,
    runs: state.runs.slice(-BOT_MAX_RUN_RECORDS),
    inbox: state.inbox.slice(-BOT_MAX_INBOX_ITEMS),
    webhookTokens: state.webhookTokens,
  };
  await writeTextAtomically(files, botStateFileOf(home), `${JSON.stringify(trimmed, null, 2)}\n`, random, lock);
};

export const loadBotMemory = async (files: FileSystem, home: string, botId: string): Promise<string> => {
  try {
    return await files.readTextFile(botMemoryFileOf(home, botId));
  } catch {
    return '';
  }
};

export const saveBotMemory = async (
  files: FileSystem,
  home: string,
  botId: string,
  content: string,
  lock: KernelLockMechanism,
  random: Random = systemRandom,
): Promise<void> => {
  await writeTextAtomically(files, botMemoryFileOf(home, botId), content, random, lock);
};
