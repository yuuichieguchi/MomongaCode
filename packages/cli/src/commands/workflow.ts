import type { MomongaPaths } from '@momonga/foundation';
import { UNDO_SCOPES, WORDS, escapeTerminalLine } from '@momonga/protocol';
import type {
  AdvisorConsultResponse,
  SessionForkResponse,
  SessionUndoResponse,
  UndoScope,
  WorktreeAction,
  WorktreeActionResponse,
} from '@momonga/protocol';
import { ensureCurrentDaemon } from '../daemon/ensure-daemon.ts';
import type { CliPorts } from '../ports.ts';
import { connectRuntime } from '../run/open-session.ts';
import { UsageError } from '../usage-error.ts';
import { latestRunOf } from './targets.ts';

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

const resolveSessionForFolder = async (
  client: ReturnType<typeof connectRuntime>,
  cwd: string,
  explicitSessionId: string | undefined,
): Promise<string> => {
  if (explicitSessionId !== undefined && explicitSessionId.trim() !== '') {
    return explicitSessionId.trim();
  }
  const latest = await latestRunOf(client, cwd);
  if (latest !== undefined) return latest.session.id;
  const listed = await client.listSessions(cwd);
  const newest = listed.at(-1);
  if (newest !== undefined) return newest.id;
  throw new UsageError(`no ${WORDS.session} exists in ${WORDS.folder} ${cwd}; pass --session <id>`);
};

export const formatUndoResponse = (res: SessionUndoResponse): string => {
  const lines: string[] = [escapeTerminalLine(res.summary)];
  for (const file of res.revertedFiles) {
    const reason = file.reason === undefined ? '' : ` (${escapeTerminalLine(file.reason)})`;
    lines.push(`  ${file.action.padEnd(8)}  ${escapeTerminalLine(file.path)}${reason}`);
  }
  if (res.newSessionId !== null) {
    lines.push(`  resume: momonga --resume ${res.newSessionId}`);
  }
  return lines.join('\n');
};

export const formatForkResponse = (res: SessionForkResponse): string => {
  const lines: string[] = [escapeTerminalLine(res.summary)];
  if (res.forkedSessionId !== null) {
    lines.push(`  forked session: ${res.forkedSessionId} (reopen with momonga --resume ${res.forkedSessionId})`);
  }
  if (res.branchSummary !== null && res.branchSummary.trim() !== '') {
    lines.push('', ...res.branchSummary.split('\n').map((line) => `  ${escapeTerminalLine(line)}`));
  }
  return lines.join('\n');
};

export const formatWorktreeResponse = (res: WorktreeActionResponse): string => {
  const lines: string[] = [escapeTerminalLine(res.summary)];
  if (res.conflictedFiles !== undefined && res.conflictedFiles.length > 0) {
    lines.push(`  conflicts: ${res.conflictedFiles.map(escapeTerminalLine).join(', ')}`);
  }
  for (const wt of res.worktrees) {
    const branchLabel = wt.branch ?? (wt.detached ? '(detached)' : '(bare)');
    const stateLabel = wt.dirty ? 'dirty' : 'clean';
    const managedLabel = wt.managed ? '  managed' : '';
    const sessionsLabel = wt.activeSessionIds.length > 0 ? `  sessions=${wt.activeSessionIds.join(',')}` : '';
    const runLabel = wt.activeRunStatus ? `  run=${wt.activeRunStatus}` : '';
    const diffLabel =
      wt.changedFilesCount !== undefined ? `  files=${wt.changedFilesCount} (+${wt.addedLines ?? 0} -${wt.removedLines ?? 0})` : '';
    const blastLabel = wt.referencingCallersCount !== undefined ? `  callers=${wt.referencingCallersCount}` : '';
    const proofLabel =
      wt.proofPassed !== undefined && wt.proofPassed !== null ? `  proof=${wt.proofPassed ? 'PASS' : 'FAIL'}` : '';
    const prLabel =
      wt.pr !== undefined && wt.pr !== null
        ? `  PR #${wt.pr.number} [${escapeTerminalLine(wt.pr.state)}] ${escapeTerminalLine(wt.pr.url)}`
        : '';
    lines.push(
      `  ${escapeTerminalLine(wt.path)}  ${escapeTerminalLine(branchLabel)}  ${wt.head.slice(0, 8)}  ${stateLabel}${managedLabel}${sessionsLabel}${runLabel}${diffLabel}${blastLabel}${proofLabel}${prLabel}`,
    );
  }
  return lines.join('\n');
};

export const formatAdvisorResponse = (res: AdvisorConsultResponse): string => {
  const costText = res.costUsd === null ? '' : `, $${res.costUsd.toFixed(4)}`;
  const headerLabel = res.dryRun === true ? 'Advisor (dry-run)' : 'Advisor';
  const filesText =
    res.attachedFiles !== undefined && res.attachedFiles.length > 0
      ? `\n[Attached files: ${res.attachedFiles.map(escapeTerminalLine).join(', ')}]`
      : '';
  const sovereignText =
    res.sovereign === true && res.sovereignReceipt !== undefined
      ? `\n[Sovereign Z3 ${res.sovereignReceipt.status}: ${res.sovereignReceipt.checkedConfidentialCount} confidential term(s) checked, ${res.sovereignReceipt.alphaRenamedSymbolsCount} symbol(s) alpha-renamed, ${res.sovereignReceipt.redactedLiteralsCount} literal(s) redacted, sha256=${escapeTerminalLine(res.sovereignReceipt.payloadSha256.slice(0, 16))}]`
      : '';
  return `[${headerLabel}: ${escapeTerminalLine(res.model)} (${res.totalTokens} tokens${costText})]${filesText}${sovereignText}\n${res.advice}`;
};

export const parseUndoScope = (raw: string | undefined): UndoScope | undefined => {
  if (raw === undefined) return undefined;
  const matched = UNDO_SCOPES.find((candidate) => candidate === raw);
  if (matched === undefined) {
    throw new UsageError(`--scope must be one of ${UNDO_SCOPES.join(', ')}`);
  }
  return matched;
};

export const undoSessionCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  options: { turns?: number; sessionId?: string; scope?: UndoScope; dryRun: boolean; json: boolean },
): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const sessionId = await resolveSessionForFolder(client, ports.cwd, options.sessionId);
    const res = await client.undoSession(
      sessionId,
      {
        ...(options.turns === undefined ? {} : { turns: options.turns }),
        ...(options.scope === undefined ? {} : { scope: options.scope }),
        dryRun: options.dryRun,
      },
      ports.interrupt,
    );
    ports.stdout.write(`${options.json ? JSON.stringify(res) : formatUndoResponse(res)}\n`);
    return 0;
  });

export const forkSessionCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  options: {
    sessionId?: string;
    fromRunId?: string;
    keepTurns?: number;
    summarizeDropped: boolean;
    name?: string;
    dryRun: boolean;
    json: boolean;
  },
): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const sessionId = await resolveSessionForFolder(client, ports.cwd, options.sessionId);
    const res = await client.forkSession(
      sessionId,
      {
        ...(options.fromRunId === undefined ? {} : { fromRunId: options.fromRunId }),
        ...(options.keepTurns === undefined ? {} : { keepTurns: options.keepTurns }),
        summarizeDropped: options.summarizeDropped,
        ...(options.name === undefined ? {} : { name: options.name }),
        dryRun: options.dryRun,
      },
      ports.interrupt,
    );
    ports.stdout.write(`${options.json ? JSON.stringify(res) : formatForkResponse(res)}\n`);
    return 0;
  });

export const worktreeCommand = (
  ports: CliPorts,
  paths: MomongaPaths,
  action: WorktreeAction,
  options: { name?: string; baseRef?: string; path?: string; force?: boolean; includePullRequests: boolean; json: boolean },
): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const res =
      action === 'list'
        ? await client.listWorktrees(ports.cwd, { includePullRequests: options.includePullRequests, signal: ports.interrupt })
        : await client.mutateWorktree(
            ports.cwd,
            {
              action,
              ...(options.name === undefined ? {} : { name: options.name }),
              ...(options.baseRef === undefined ? {} : { baseRef: options.baseRef }),
              ...(options.path === undefined ? {} : { path: options.path }),
              ...(options.force === true ? { force: true } : {}),
              includePullRequests: options.includePullRequests,
            },
            ports.interrupt,
          );
    ports.stdout.write(`${options.json ? JSON.stringify(res) : formatWorktreeResponse(res)}\n`);
    return 0;
  });

export const advisorConsultCommand = async (
  ports: CliPorts,
  paths: MomongaPaths,
  question: string,
  options: {
    sessionId?: string;
    fromStall?: boolean;
    context?: string;
    focusFiles: readonly string[];
    sovereign?: boolean;
    dryRun?: boolean;
    json: boolean;
  },
): Promise<number> => {
  const trimmed = question.trim();
  const fromStall = options.fromStall === true;
  if (!fromStall && trimmed === '') throw new UsageError('pass a question for the advisor model');
  if (options.focusFiles.length > 5) throw new UsageError('at most 5 --file arguments may be attached');
  if (options.focusFiles.some((file) => file.trim() === '')) throw new UsageError('--file path must not be empty');
  return withRuntime(ports, paths, async (client) => {
    const sessionId = await resolveSessionForFolder(client, ports.cwd, options.sessionId);
    const res = await client.consultAdvisor(
      sessionId,
      {
        ...(trimmed === '' ? {} : { question: trimmed }),
        ...(options.context === undefined ? {} : { context: options.context }),
        ...(options.focusFiles.length === 0 ? {} : { focusFiles: [...options.focusFiles] }),
        ...(fromStall ? { fromStall: true } : {}),
        ...(options.sovereign === true ? { sovereign: true } : {}),
        ...(options.dryRun === true ? { dryRun: true } : {}),
      },
      ports.interrupt,
    );
    ports.stdout.write(`${options.json ? JSON.stringify(res) : formatAdvisorResponse(res)}\n`);
    return 0;
  });
};
