import path from 'node:path';
import type { MomongaPaths } from '@momonga/foundation';
import {
  BOT_DEFAULT_MISSED_POLICY,
  BOT_DEFAULT_OVERLAP_POLICY,
  BOT_DEFAULT_PERMISSION_MODE,
  BOT_MIN_EVERY_SECONDS,
  BOT_MISSED_POLICIES,
  BOT_OVERLAP_POLICIES,
  BOT_PERMISSION_MODES,
  BOT_ROLES,
  BOT_WORKTREE_MODES,
  isBotMissedPolicy,
  isBotOverlapPolicy,
  isBotPermissionMode,
  isBotRole,
  isBotWorktreeMode,
} from '@momonga/protocol';
import type {
  BotCreateRequest,
  BotInboxItem,
  BotInboxResolveDecision,
  BotMissedPolicy,
  BotOverlapPolicy,
  BotPermissionMode,
  BotRecord,
  BotRole,
  BotRoutineCreateRequest,
  BotRoutineMutationResponse,
  BotStatusSnapshot,
  BotTrigger,
  BotTriggerResponse,
  BotWorktreeMode,
} from '@momonga/protocol';
import { ensureCurrentDaemon } from '../daemon/ensure-daemon.ts';
import type { CliPorts } from '../ports.ts';
import { connectRuntime } from '../run/open-session.ts';
import { UsageError } from '../usage-error.ts';

const withRuntime = async <T>(
  ports: CliPorts,
  paths: MomongaPaths,
  use: (client: ReturnType<typeof connectRuntime>) => Promise<T>,
): Promise<T> => {
  await ensureCurrentDaemon(ports, paths);
  const client = connectRuntime(ports, paths);
  try {
    return await use(client);
  } finally {
    await client.close();
  }
};

export const formatBotStatus = (snapshot: BotStatusSnapshot): string => {
  const lines: string[] = [
    `Bots: ${snapshot.bots.length} total, ${snapshot.activeBots} active, ${snapshot.runningBotRuns} running, ${snapshot.pendingApprovals} pending approvals, ${snapshot.unreadInbox} unread${snapshot.pausedAll ? ' [PAUSED ALL]' : ''}`,
  ];
  for (const bot of snapshot.bots) {
    const state = snapshot.pausedAll ? 'paused-all' : bot.paused ? 'paused' : bot.activeRunId ? 'running' : 'idle';
    const budget =
      bot.maxCostPerDayUsd === undefined ? '' : `  budget=$${bot.dailySpendUsd.toFixed(4)}/$${bot.maxCostPerDayUsd.toFixed(2)}`;
    lines.push(`  ${bot.name} (${bot.role})  ${state}  mode=${bot.permissionMode}  wt=${bot.worktreeMode}  cwd=${bot.cwd}${budget}`);
  }
  if (snapshot.routines.length > 0) {
    lines.push('Routines:');
    for (const routine of snapshot.routines) {
      const botName = snapshot.bots.find((b) => b.id === routine.botId)?.name ?? routine.botId;
      const state = routine.paused ? `paused(${routine.pausedReason ?? 'manual'})` : routine.enabled ? 'enabled' : 'disabled';
      const next = routine.nextFireAt === undefined ? '' : `  next=${routine.nextFireAt}`;
      lines.push(`  ${routine.id.slice(0, 8)}  ${routine.name}  bot=${botName}  ${routine.trigger.kind}  ${state}${next}`);
    }
  }
  return lines.join('\n');
};

export const formatBotInbox = (items: readonly BotInboxItem[]): string => {
  if (items.length === 0) return 'Bot inbox is empty.';
  return items
    .map((item) => {
      const badge = item.read ? 'read' : 'unread';
      const res = item.resolution === undefined ? '' : ` [${item.resolution}]`;
      return `${item.id.slice(0, 8)}  [${item.kind}]  ${badge}${res}  ${item.botName}: ${item.title}\n  ${item.detail}`;
    })
    .join('\n');
};

export const formatBotRecord = (bot: BotRecord): string =>
  `${bot.name} (${bot.id})  role=${bot.role}  mode=${bot.permissionMode}  wt=${bot.worktreeMode}  overlap=${bot.overlapPolicy}  cwd=${bot.cwd}`;

export const formatBotRoutineMutation = (res: BotRoutineMutationResponse): string => {
  const lines = [
    `${res.dryRun ? '[dry-run] ' : ''}${res.routine.name} (${res.routine.id})  trigger=${res.routine.trigger.kind}`,
  ];
  if (res.nextFirePreviews && res.nextFirePreviews.length > 0) {
    lines.push(`  next: ${res.nextFirePreviews.join(', ')}`);
  }
  if (res.webhookToken !== undefined) {
    lines.push(`  webhook bearer token (shown once): ${res.webhookToken}`);
  }
  return lines.join('\n');
};

export const formatBotTriggerResponse = (res: BotTriggerResponse): string =>
  `${res.dryRun ? '[dry-run] ' : ''}${res.status}: ${res.message}`;

export const botListCommand = (ports: CliPorts, paths: MomongaPaths, json: boolean): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const snap = await client.botStatus(ports.interrupt);
    ports.stdout.write(`${json ? JSON.stringify(snap) : formatBotStatus(snap)}\n`);
    return 0;
  });

export const botCreateCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  options: {
    name: string;
    role?: string;
    description?: string;
    instructions?: string;
    cwd?: string;
    model?: string;
    permissionMode?: string;
    worktreeMode?: string;
    overlapPolicy?: string;
    maxCostPerRunUsd?: number;
    maxCostPerDayUsd?: number;
    json: boolean;
  },
): Promise<number> => {
  if (options.role !== undefined && !isBotRole(options.role)) {
    throw new UsageError(`--role must be one of ${BOT_ROLES.join(', ')}`);
  }
  if (options.permissionMode !== undefined && !isBotPermissionMode(options.permissionMode)) {
    throw new UsageError(`--permission-mode must be one of ${BOT_PERMISSION_MODES.join(', ')}`);
  }
  if (options.worktreeMode !== undefined && !isBotWorktreeMode(options.worktreeMode)) {
    throw new UsageError(`--worktree-mode must be one of ${BOT_WORKTREE_MODES.join(', ')}`);
  }
  if (options.overlapPolicy !== undefined && !isBotOverlapPolicy(options.overlapPolicy)) {
    throw new UsageError(`--overlap must be one of ${BOT_OVERLAP_POLICIES.join(', ')}`);
  }
  if (options.maxCostPerRunUsd !== undefined && (!Number.isFinite(options.maxCostPerRunUsd) || options.maxCostPerRunUsd <= 0)) {
    throw new UsageError('--max-cost-run must be a positive finite number');
  }
  if (options.maxCostPerDayUsd !== undefined && (!Number.isFinite(options.maxCostPerDayUsd) || options.maxCostPerDayUsd <= 0)) {
    throw new UsageError('--max-cost-day must be a positive finite number');
  }
  const resolvedCwd = options.cwd === undefined ? ports.cwd : path.resolve(ports.cwd, options.cwd);
  const request: BotCreateRequest = {
    name: options.name,
    role: (options.role ?? 'specialist') as BotRole,
    ...(options.description === undefined ? {} : { description: options.description }),
    ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
    cwd: resolvedCwd,
    ...(options.model === undefined ? {} : { model: options.model }),
    permissionMode: (options.permissionMode ?? BOT_DEFAULT_PERMISSION_MODE) as BotPermissionMode,
    ...(options.worktreeMode === undefined ? {} : { worktreeMode: options.worktreeMode as BotWorktreeMode }),
    overlapPolicy: (options.overlapPolicy ?? BOT_DEFAULT_OVERLAP_POLICY) as BotOverlapPolicy,
    ...(options.maxCostPerRunUsd === undefined ? {} : { maxCostPerRunUsd: options.maxCostPerRunUsd }),
    ...(options.maxCostPerDayUsd === undefined ? {} : { maxCostPerDayUsd: options.maxCostPerDayUsd }),
  };
  return withRuntime(ports, paths, async (client) => {
    const bot = await client.createBot(request, ports.interrupt);
    ports.stdout.write(`${options.json ? JSON.stringify(bot) : `Created bot: ${formatBotRecord(bot)}`}\n`);
    return 0;
  });
};

export const botRemoveCommand = (ports: CliPorts, paths: MomongaPaths, bot: string, json: boolean): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    await client.deleteBot(bot, ports.interrupt);
    ports.stdout.write(`${json ? JSON.stringify({ ok: true, bot }) : `Removed bot: ${bot}`}\n`);
    return 0;
  });

export const botPauseCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  target: string | undefined,
  all: boolean,
  json: boolean,
): Promise<number> => {
  if (!all && (target === undefined || target.trim() === '')) {
    throw new UsageError('Specify a bot name/id or pass --all.');
  }
  return withRuntime(ports, paths, async (client) => {
    if (all) {
      const snap = await client.pauseAllBots(undefined, ports.interrupt);
      ports.stdout.write(`${json ? JSON.stringify(snap) : 'Paused all bots.'}\n`);
      return 0;
    }
    const updated = await client.updateBot(target!, { paused: true, pausedReason: 'paused manually' }, ports.interrupt);
    ports.stdout.write(`${json ? JSON.stringify(updated) : `Paused bot: ${updated.name}`}\n`);
    return 0;
  });
};

export const botResumeCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  target: string | undefined,
  all: boolean,
  json: boolean,
): Promise<number> => {
  if (!all && (target === undefined || target.trim() === '')) {
    throw new UsageError('Specify a bot name/id or pass --all.');
  }
  return withRuntime(ports, paths, async (client) => {
    if (all) {
      const snap = await client.resumeAllBots(ports.interrupt);
      ports.stdout.write(`${json ? JSON.stringify(snap) : 'Resumed all bots.'}\n`);
      return 0;
    }
    const updated = await client.updateBot(target!, { paused: false, pausedReason: null }, ports.interrupt);
    ports.stdout.write(`${json ? JSON.stringify(updated) : `Resumed bot: ${updated.name}`}\n`);
    return 0;
  });
};

export const botRunCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  bot: string,
  options: { prompt: string; dryRun: boolean; json: boolean },
): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const res = await client.triggerBot(bot, { prompt: options.prompt, dryRun: options.dryRun }, ports.interrupt);
    ports.stdout.write(`${options.json ? JSON.stringify(res) : formatBotTriggerResponse(res)}\n`);
    return 0;
  });

export const botRoutineAddCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  options: {
    bot: string;
    name: string;
    prompt: string;
    cron?: string;
    every?: number;
    at?: string;
    missed?: string;
    watch?: readonly string[];
    gitWatch?: boolean;
    webhook?: string;
    dryRun: boolean;
    json: boolean;
  },
): Promise<number> => {
  if (options.missed !== undefined && !isBotMissedPolicy(options.missed)) {
    throw new UsageError(`--missed must be one of ${BOT_MISSED_POLICIES.join(', ')}`);
  }
  const chosenTriggers = [
    options.cron !== undefined ? '--cron' : undefined,
    options.every !== undefined ? '--every' : undefined,
    options.at !== undefined ? '--at' : undefined,
    options.watch !== undefined && options.watch.length > 0 ? '--watch' : undefined,
    options.gitWatch === true ? '--git-watch' : undefined,
    options.webhook !== undefined ? '--webhook' : undefined,
  ].filter((entry): entry is string => entry !== undefined);
  if (chosenTriggers.length > 1) {
    throw new UsageError(`Specify only one trigger option (got ${chosenTriggers.join(', ')}).`);
  }
  if (options.every !== undefined && (!Number.isInteger(options.every) || options.every < BOT_MIN_EVERY_SECONDS)) {
    throw new UsageError(`--every must be an integer >= ${BOT_MIN_EVERY_SECONDS}`);
  }
  const missedPolicy = (options.missed ?? BOT_DEFAULT_MISSED_POLICY) as BotMissedPolicy;
  let trigger: BotTrigger;
  if (options.cron !== undefined) {
    trigger = { kind: 'schedule', schedule: { mode: 'cron', expression: options.cron }, missedPolicy };
  } else if (options.every !== undefined) {
    trigger = { kind: 'schedule', schedule: { mode: 'every', intervalSeconds: options.every }, missedPolicy };
  } else if (options.at !== undefined) {
    trigger = { kind: 'schedule', schedule: { mode: 'at', isoTime: options.at }, missedPolicy };
  } else if (options.watch !== undefined && options.watch.length > 0) {
    trigger = { kind: 'file_watch', paths: options.watch };
  } else if (options.gitWatch === true) {
    trigger = { kind: 'git_watch' };
  } else if (options.webhook !== undefined) {
    trigger = { kind: 'webhook', pathSlug: options.webhook, enabled: true };
  } else {
    trigger = { kind: 'manual' };
  }
  const request: BotRoutineCreateRequest = {
    botId: options.bot,
    name: options.name,
    prompt: options.prompt,
    trigger,
    dryRun: options.dryRun,
  };
  return withRuntime(ports, paths, async (client) => {
    const res = await client.createBotRoutine(request, ports.interrupt);
    ports.stdout.write(`${options.json ? JSON.stringify(res) : formatBotRoutineMutation(res)}\n`);
    return 0;
  });
};

export const botRoutineRemoveCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  routineId: string,
  json: boolean,
): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    await client.deleteBotRoutine(routineId, ports.interrupt);
    ports.stdout.write(`${json ? JSON.stringify({ ok: true, routineId }) : `Removed routine: ${routineId}`}\n`);
    return 0;
  });

export const botRoutinePauseCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  routineId: string,
  paused: boolean,
  json: boolean,
): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const res = await client.updateBotRoutine(
      routineId,
      paused ? { paused: true, pausedReason: 'paused manually' } : { paused: false, pausedReason: null },
      ports.interrupt,
    );
    ports.stdout.write(
      `${json ? JSON.stringify(res) : `${paused ? 'Paused' : 'Resumed'} routine: ${res.routine.name} (${res.routine.id})`}\n`,
    );
    return 0;
  });

export const botInboxCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  options: { unread: boolean; json: boolean },
): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const res = await client.listBotInbox(options.unread, ports.interrupt);
    ports.stdout.write(`${options.json ? JSON.stringify(res) : formatBotInbox(res.items)}\n`);
    return 0;
  });

export const botResolveCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  itemId: string,
  decision: BotInboxResolveDecision,
  json: boolean,
): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const updated = await client.resolveBotInbox(itemId, decision, ports.interrupt);
    ports.stdout.write(
      `${json ? JSON.stringify(updated) : `Resolved ${updated.id.slice(0, 8)} as ${updated.resolution ?? decision}`}\n`,
    );
    return 0;
  });
