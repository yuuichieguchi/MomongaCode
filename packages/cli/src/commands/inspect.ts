import type { MomongaPaths } from '@momonga/foundation';
import { escapeTerminalLine } from '@momonga/protocol';
import type { InspectorSnapshot } from '@momonga/protocol';
import { ensureCurrentDaemon } from '../daemon/ensure-daemon.ts';
import type { CliPorts } from '../ports.ts';
import { connectRuntime } from '../run/open-session.ts';
import { newestFirst, runsNewestFirst } from '../run/resolve-session.ts';
import { formatCacheBoundaryLines, formatCacheDiffSummaryRow, formatPercent, formatTokens, formatUsd } from '../tui/inspector/format.ts';

export type InspectOptions = {
  readonly cacheDiff: boolean;
  readonly json: boolean;
};

export class NoSessionFound extends Error {
  constructor(cwd: string) {
    super(`no session found for folder ${cwd}; pass a session id`);
    this.name = 'NoSessionFound';
  }
}

export const formatInspectorCacheDiffReport = (snapshot: InspectorSnapshot): string => {
  const { cache, totals, requests } = snapshot.usage;
  const diffs = cache.diffs ?? [];
  const breaks = Object.entries(cache.cacheBreaks).map(([k, v]) => `${k}:${v}`).join(', ') || 'none';
  const lines: string[] = [
    `Session: ${snapshot.session.id}  Model: ${snapshot.session.model} (${snapshot.session.provider})`,
    `Cache hit: ${formatPercent(cache.hitRatio)}  read=${formatTokens(totals.cacheReadTokens)}  write=${formatTokens(totals.cacheWriteTokens)}  uncached=${formatTokens(totals.uncachedInputTokens)}  breaks=${breaks}`,
  ];
  if (diffs.length === 0) {
    lines.push(requests.length === 0 ? 'No cache breaks recorded (0 requests)' : 'No cache diffs recorded.');
    return lines.map(escapeTerminalLine).join('\n');
  }
  for (const diff of diffs) {
    lines.push('');
    lines.push(`Request ${diff.requestId} (s${diff.step}.${diff.attempt})${diff.previousRequestId === null ? '' : ` vs ${diff.previousRequestId}`}`);
    for (const boundaryLine of formatCacheBoundaryLines(diff)) {
      lines.push(`  ${boundaryLine}`);
    }
  }
  return lines.map(escapeTerminalLine).join('\n');
};

export const formatInspectorSummary = (snapshot: InspectorSnapshot): string => {
  const positiveCategories = snapshot.context.categories.filter((c) => c.tokens > 0);
  const diffs = snapshot.usage.cache.diffs ?? [];
  const lines: string[] = [
    `Session : ${snapshot.session.id} (${snapshot.session.cwd})`,
    `Model   : ${snapshot.session.model} (${snapshot.session.provider})  Mode: ${snapshot.session.permissionMode}  Sandbox: ${snapshot.session.sandbox ?? 'none'}`,
    `Agent   : ${snapshot.agent.status} (${snapshot.agent.phase}, step ${snapshot.agent.step})`,
    `Context : ${formatTokens(snapshot.context.currentTokens)} / ${formatTokens(snapshot.context.contextWindow)} (${formatPercent(snapshot.context.utilization)})`,
  ];
  if (positiveCategories.length > 0) {
    lines.push(
      `Layers  : ${positiveCategories.map((c) => `${c.label} ${formatTokens(c.tokens)}`).join(', ')}`,
    );
  }
  lines.push(
    `Usage   : in=${formatTokens(snapshot.usage.totals.inputTokens)} out=${formatTokens(snapshot.usage.totals.outputTokens)} cached=${formatTokens(snapshot.usage.totals.cacheReadTokens)} (${formatPercent(snapshot.usage.cache.hitRatio)}) cost=${formatUsd(snapshot.usage.cost.totalUsd, snapshot.usage.cost.isEstimated)}`,
  );
  lines.push(
    `Tools   : ${snapshot.execution.toolSummary.total} (${snapshot.execution.toolSummary.succeeded} ok, ${snapshot.execution.toolSummary.failed} fail, ${snapshot.execution.toolSummary.running} running)`,
  );
  lines.push(`Cache diffs (${diffs.length}):`);
  if (diffs.length === 0) {
    lines.push(snapshot.usage.requests.length === 0 ? '  No cache breaks recorded (0 requests)' : '  No cache diffs recorded.');
  } else {
    for (const diff of diffs) {
      lines.push(`  s${diff.step}.${diff.attempt} ${formatCacheDiffSummaryRow(diff)}`);
    }
  }
  if (snapshot.diagnostics.length > 0) {
    lines.push(`Diagnostics (${snapshot.diagnostics.length}):`);
    for (const diag of snapshot.diagnostics) {
      lines.push(`  [${diag.severity.toUpperCase()}] ${diag.message}`);
    }
  }
  return lines.map(escapeTerminalLine).join('\n');
};

export const inspectSession = async (
  ports: CliPorts,
  paths: MomongaPaths,
  sessionId: string | undefined,
  options: InspectOptions,
): Promise<number> => {
  await ensureCurrentDaemon(ports, paths);
  const client = connectRuntime(ports, paths);
  try {
    let resolvedSessionId = sessionId;
    if (resolvedSessionId === undefined) {
      const sessions = await client.listSessions(ports.cwd);
      const chosen = runsNewestFirst(sessions, 'latest')[0]?.session ?? newestFirst(sessions)[0];
      if (chosen === undefined) throw new NoSessionFound(ports.cwd);
      resolvedSessionId = chosen.id;
    }
    const snapshot = await client.inspector(resolvedSessionId);
    if (options.json) {
      ports.stdout.write(`${JSON.stringify(snapshot)}\n`);
    } else if (options.cacheDiff) {
      ports.stdout.write(`${formatInspectorCacheDiffReport(snapshot)}\n`);
    } else {
      ports.stdout.write(`${formatInspectorSummary(snapshot)}\n`);
    }
    return 0;
  } finally {
    await client.close();
  }
};
