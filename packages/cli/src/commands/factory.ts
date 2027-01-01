import path from 'node:path';
import type { MomongaPaths } from '@momonga/foundation';
import {
  FACTORY_MAX_CONCURRENT_LIMIT,
  isFactoryCategory,
  isFactoryLane,
} from '@momonga/protocol';
import type {
  FactoryCategory,
  FactoryItem,
  FactoryLane,
  FactoryStatusSnapshot,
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

export const formatFactoryStatus = (snapshot: FactoryStatusSnapshot): string => {
  const { kpis, config } = snapshot;
  const totalItems = snapshot.items.length;
  const paused = snapshot.pausedEffective ? ` [PAUSED${config.pausedReason ? `: ${config.pausedReason}` : ''}]` : '';
  const lines: string[] = [
    `MomongaFactory${paused}: ${totalItems} items  intake=${kpis.intakeCount}  working=${kpis.workingCount}  your-yes=${kpis.toApproveCount} (eligible=${kpis.eligibleBatchApproveCount})  rules-today=${kpis.rulesLiveToday}  shipped-today=${kpis.shippedToday}  repeats/h=${kpis.repeatsPerHour}  auto=${config.autoDispatch ? 'on' : 'off'}  max=${config.maxConcurrent}`,
  ];
  if (snapshot.team.length > 0) {
    lines.push('Team:');
    for (const slot of snapshot.team) {
      const state = slot.paused ? 'paused' : slot.busy ? 'working' : 'idle';
      const current = slot.activeItemNumber === undefined ? '-' : `#${slot.activeItemNumber}`;
      lines.push(`  ${slot.botName} (${slot.role})  ${state}  item=${current}  progress=${slot.progressPct}%`);
    }
  }
  if (snapshot.items.length > 0) {
    lines.push('Items:');
    for (const item of snapshot.items) {
      const flags: string[] = [];
      if (item.hasConflict) flags.push('conflict');
      if (item.verificationPassed) flags.push('verified');
      const flagText = flags.length > 0 ? `  [${flags.join(',')}]` : '';
      lines.push(`  #${item.number}  [${item.lane}/${item.stage}]  ${item.category}  ${item.title}${flagText}`);
    }
  }
  return lines.join('\n');
};

export const formatFactoryItem = (item: FactoryItem): string => {
  const lines = [
    `#${item.number} (${item.id})  lane=${item.lane}  stage=${item.stage}/${item.subStage}  category=${item.category}`,
    `  title: ${item.title}`,
    `  description: ${item.description}`,
    `  cwd: ${item.cwd}`,
  ];
  if (item.assignedBotName !== undefined) lines.push(`  bot: ${item.assignedBotName}`);
  if (item.worktreePath !== undefined) lines.push(`  worktree: ${item.worktreePath}`);
  if (item.draftRule !== undefined) lines.push(`  draftRule: [${item.draftRule.scope}] ${item.draftRule.target}: ${item.draftRule.text}`);
  if (item.conflictReason !== undefined) lines.push(`  conflict: ${item.conflictReason}`);
  if (item.lastError !== undefined) lines.push(`  lastError: ${item.lastError}`);
  if (item.verificationChecks.length > 0) {
    lines.push('  verification:');
    for (const check of item.verificationChecks) {
      lines.push(`    - ${check.passed ? 'pass' : 'fail'} ${check.kind}: ${check.summary}`);
    }
  }
  return lines.join('\n');
};

export const factoryStatusCommand = (ports: CliPorts, paths: MomongaPaths, json: boolean): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const snap = await client.factoryStatus(ports.interrupt);
    ports.stdout.write(`${json ? JSON.stringify(snap) : formatFactoryStatus(snap)}\n`);
    return 0;
  });

export const factoryListCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  options: { lane?: string; stage?: string; bot?: string; json: boolean },
): Promise<number> => {
  let lane: FactoryLane | undefined;
  if (options.lane !== undefined) {
    if (!isFactoryLane(options.lane)) {
      return Promise.reject(new UsageError(`--lane must be "build" or "improve" (got "${options.lane}")`));
    }
    lane = options.lane;
  }
  return withRuntime(ports, paths, async (client) => {
    const snap = await client.factoryStatus(ports.interrupt);
    const items = snap.items.filter((item) => {
      if (lane !== undefined && item.lane !== lane) return false;
      if (options.stage !== undefined && item.stage !== options.stage) return false;
      if (options.bot !== undefined && item.assignedBotId !== options.bot && item.assignedBotName !== options.bot) return false;
      return true;
    });
    if (options.json) {
      ports.stdout.write(`${JSON.stringify({ items })}\n`);
    } else if (items.length === 0) {
      ports.stdout.write('No Factory items match.\n');
    } else {
      ports.stdout.write(`${items.map(formatFactoryItem).join('\n\n')}\n`);
    }
    return 0;
  });
};

export const factoryAddCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  options: {
    lane: FactoryLane;
    title: string;
    detail?: string;
    category?: string;
    bot?: string;
    cwd?: string;
    dryRun: boolean;
    json: boolean;
  },
): Promise<number> => {
  const title = options.title.trim();
  if (title === '') {
    return Promise.reject(new UsageError('Title must not be empty.'));
  }
  let category: FactoryCategory | undefined;
  if (options.category !== undefined) {
    if (!isFactoryCategory(options.category)) {
      return Promise.reject(new UsageError(`Unknown category "${options.category}".`));
    }
    category = options.category;
  }
  const cwd = options.cwd === undefined ? ports.cwd : path.resolve(ports.cwd, options.cwd);
  return withRuntime(ports, paths, async (client) => {
    const res = await client.createFactoryItem(
      {
        lane: options.lane,
        title,
        ...(options.detail === undefined ? {} : { description: options.detail }),
        ...(category === undefined ? {} : { category }),
        ...(options.bot === undefined ? {} : { assignedBotId: options.bot }),
        cwd,
        ...(options.dryRun ? { dryRun: true } : {}),
      },
      ports.interrupt,
    );
    if (options.json) {
      ports.stdout.write(`${JSON.stringify(res)}\n`);
    } else {
      ports.stdout.write(`${res.dryRun ? '[dry-run] ' : ''}${res.message}\n${formatFactoryItem(res.item)}\n`);
    }
    return 0;
  });
};

export const factoryDispatchCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  idOrNumber: string,
  options: { bot?: string; dryRun: boolean; json: boolean },
): Promise<number> => {
  if (idOrNumber.trim() === '') {
    return Promise.reject(new UsageError('Item id or number is required.'));
  }
  return withRuntime(ports, paths, async (client) => {
    const res = await client.dispatchFactoryItem(
      idOrNumber.trim(),
      {
        ...(options.bot === undefined ? {} : { botId: options.bot }),
        ...(options.dryRun ? { dryRun: true } : {}),
      },
      ports.interrupt,
    );
    ports.stdout.write(`${options.json ? JSON.stringify(res) : `${res.dryRun ? '[dry-run] ' : ''}${res.message}`}\n`);
    return 0;
  });
};

export const factoryApproveCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  idOrNumber: string | undefined,
  options: { all: boolean; lane?: string; dryRun?: boolean; json: boolean },
): Promise<number> => {
  if (options.all) {
    let lane: FactoryLane | undefined;
    if (options.lane !== undefined) {
      if (!isFactoryLane(options.lane)) {
        return Promise.reject(new UsageError(`--lane must be "build" or "improve" (got "${options.lane}")`));
      }
      lane = options.lane;
    }
    return withRuntime(ports, paths, async (client) => {
      const res = await client.approveAllFactoryItems(lane, ports.interrupt);
      if (options.json) {
        ports.stdout.write(`${JSON.stringify(res)}\n`);
      } else {
        const lines = [`Approved ${res.approved.length} item(s).`];
        if (res.skipped.length > 0) {
          lines.push(`Skipped ${res.skipped.length} item(s):`);
          for (const entry of res.skipped) {
            lines.push(`  #${entry.number} (${entry.id.slice(0, 8)}): ${entry.reason}`);
          }
        }
        ports.stdout.write(`${lines.join('\n')}\n`);
      }
      return 0;
    });
  }
  if (idOrNumber === undefined || idOrNumber.trim() === '') {
    return Promise.reject(new UsageError('Specify an item id/number or pass --all.'));
  }
  return withRuntime(ports, paths, async (client) => {
    const res = await client.approveFactoryItem(
      idOrNumber.trim(),
      options.dryRun ? { dryRun: true } : {},
      ports.interrupt,
    );
    ports.stdout.write(`${options.json ? JSON.stringify(res) : `${res.dryRun ? '[dry-run] ' : ''}${res.message}`}\n`);
    return 0;
  });
};

export const factoryRejectCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  idOrNumber: string,
  options: { reason?: string; requeue: boolean; json: boolean },
): Promise<number> => {
  if (idOrNumber.trim() === '') {
    return Promise.reject(new UsageError('Item id or number is required.'));
  }
  return withRuntime(ports, paths, async (client) => {
    const res = await client.rejectFactoryItem(
      idOrNumber.trim(),
      {
        ...(options.reason === undefined ? {} : { reason: options.reason }),
        requeue: options.requeue,
      },
      ports.interrupt,
    );
    ports.stdout.write(`${options.json ? JSON.stringify(res) : res.message}\n`);
    return 0;
  });
};

export const factoryPauseCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  options: { reason?: string; json: boolean },
): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const snap = await client.pauseFactory(options.reason, ports.interrupt);
    ports.stdout.write(`${options.json ? JSON.stringify(snap) : formatFactoryStatus(snap)}\n`);
    return 0;
  });

export const factoryResumeCommand = (ports: CliPorts, paths: MomongaPaths, json: boolean): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const snap = await client.resumeFactory(ports.interrupt);
    ports.stdout.write(`${json ? JSON.stringify(snap) : formatFactoryStatus(snap)}\n`);
    return 0;
  });

export const factoryConfigCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  options: { autoDispatch?: boolean; maxConcurrent?: string; json: boolean },
): Promise<number> => {
  let maxConcurrent: number | undefined;
  if (options.maxConcurrent !== undefined) {
    const n = Number(options.maxConcurrent);
    if (!Number.isInteger(n) || n < 1 || n > FACTORY_MAX_CONCURRENT_LIMIT) {
      return Promise.reject(new UsageError(`--max-concurrent must be an integer from 1 to ${FACTORY_MAX_CONCURRENT_LIMIT}.`));
    }
    maxConcurrent = n;
  }
  return withRuntime(ports, paths, async (client) => {
    const config = await client.updateFactoryConfig(
      {
        ...(options.autoDispatch === undefined ? {} : { autoDispatch: options.autoDispatch }),
        ...(maxConcurrent === undefined ? {} : { maxConcurrent }),
      },
      ports.interrupt,
    );
    if (options.json) {
      ports.stdout.write(`${JSON.stringify(config)}\n`);
    } else {
      ports.stdout.write(`Factory config: autoDispatch=${config.autoDispatch} maxConcurrent=${config.maxConcurrent}\n`);
    }
    return 0;
  });
};
