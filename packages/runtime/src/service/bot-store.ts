import path from 'node:path';
import type { FileSystem, Random } from '@momonga/foundation';
import { sha256Hex, systemRandom } from '@momonga/foundation';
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
): Promise<void> => {
  await files.mkdirPrivate(path.dirname(target));
  const tmp = `${target}.${random.hex(8)}.tmp`;
  const handle = await files.open(tmp, 'wx', 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await files.rm(tmp).catch(() => undefined);
    throw error;
  }
  await handle.close();
  await files.rename(tmp, target);
};

export const loadBotState = async (files: FileSystem, home: string): Promise<PersistedBotState> => {
  const file = botStateFileOf(home);
  try {
    const raw = await files.readTextFile(file);
    const parsed = JSON.parse(raw) as Partial<PersistedBotState>;
    if (parsed === null || typeof parsed !== 'object' || parsed.version !== 1) {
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
    const code = (error as { code?: string })?.code;
    if (code === 'ENOENT') return emptyState();
    return emptyState();
  }
};

export const saveBotState = async (
  files: FileSystem,
  home: string,
  state: PersistedBotState,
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
  await writeTextAtomically(files, botStateFileOf(home), `${JSON.stringify(trimmed, null, 2)}\n`, random);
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
  random: Random = systemRandom,
): Promise<void> => {
  await writeTextAtomically(files, botMemoryFileOf(home, botId), content, random);
};
