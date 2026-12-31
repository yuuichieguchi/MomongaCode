import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { PermissionMode } from '@momonga/protocol';
import { TERMINAL_STATUSES } from '@momonga/protocol';
import type { RuntimeStore } from '@momonga/store';
import type { BotGitHeadPort, BotRunnerPort } from '../service/bot-service.ts';
import type { ServiceTimers } from '../service/timers.ts';

const execFileAsync = promisify(execFile);

const BOT_POLL_INTERVAL_MS = 500;
const BOT_GIT_REF_TIMEOUT_MS = 5_000;

export type RuntimeBotRunnerDeps = {
  readonly store: RuntimeStore;
  readonly timers: ServiceTimers;
  readonly defaultModel: () => Promise<string | undefined>;
  readonly defaults: { readonly runTimeoutMs: number; readonly limits: { maxSteps: number; maxTotalTokens: number; approvalTtlMs: number; loopThreshold: number } };
};

const sleep = (timers: ServiceTimers, ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const handle = timers.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      timers.clearTimeout(handle);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

const isTerminalRunStatus = (status: string): boolean => (TERMINAL_STATUSES as readonly string[]).includes(status);

const pickOptionId = (
  options: readonly { optionId: string; kind: string }[],
  decision: 'allow_once' | 'always_allow' | 'deny' | 'expired',
): string | undefined => {
  if (decision === 'allow_once') {
    return options.find((opt) => opt.kind === 'allow_once')?.optionId ?? options.find((opt) => opt.kind === 'allow_always')?.optionId;
  }
  if (decision === 'always_allow') {
    return options.find((opt) => opt.kind === 'allow_always')?.optionId ?? options.find((opt) => opt.kind === 'allow_once')?.optionId;
  }
  return options.find((opt) => opt.kind === 'reject_once' || opt.kind === 'deny' || opt.kind === 'reject_always')?.optionId ?? options[options.length - 1]?.optionId;
};

export const createRuntimeBotRunner = (deps: RuntimeBotRunnerDeps): BotRunnerPort => ({
  run: async (input, hooks) => {
    const { bot, run, memory, worktreePath, maxCostUsd, signal } = input;
    const effectiveCwd = worktreePath ?? bot.cwd;
    const model = bot.model ?? (await deps.defaultModel());
    if (model === undefined || model.trim() === '') {
      return {
        status: 'failed',
        error: `No model configured for bot "${bot.name}". Configure a model before running.`,
      };
    }

    const permissionMode: PermissionMode =
      bot.allowUnsafeBypass === true && bot.permissionMode === 'auto' ? 'auto' : bot.permissionMode;
    let session = bot.sessionId === undefined ? undefined : deps.store.getSession(bot.sessionId);
    if (session === undefined || session.cwd !== effectiveCwd) {
      session = deps.store.createSession({
        cwd: effectiveCwd,
        env: {},
        permissionMode,
        model,
        name: `bot:${bot.name}`.slice(0, 80),
        bypassAllowed: bot.allowUnsafeBypass === true,
        additionalDirectories: [],
        mcpServers: {},
      });
    }

    const instructionParts: string[] = [];
    if (bot.instructions.trim() !== '') {
      instructionParts.push(`[Bot Instructions for ${bot.name}]\n${bot.instructions.trim()}`);
    }
    if (memory.trim() !== '') {
      instructionParts.push(`[Bot Memory for ${bot.name}]\n${memory.trim()}`);
    }
    if (bot.skills.length > 0) {
      instructionParts.push(`[Assigned Skills]: ${bot.skills.join(', ')}`);
    }
    const prompt =
      instructionParts.length === 0 ? run.prompt : `${instructionParts.join('\n\n')}\n\n${run.prompt}`;

    const limits =
      maxCostUsd === undefined ? deps.defaults.limits : { ...deps.defaults.limits, maxCostUsd };
    const enqueued = await deps.store.createRunAndEnqueue(session.id, {
      input: prompt,
      timeoutMs: deps.defaults.runTimeoutMs,
      limits,
      pins: {},
      history: 'inherit',
    });
    if (enqueued.kind !== 'created') {
      return {
        status: 'failed',
        sessionId: session.id,
        error: `Could not start bot run (${enqueued.kind}).`,
      };
    }

    const runtimeRunId = enqueued.run.id;
    hooks.onRunStarted({
      sessionId: session.id,
      runtimeRunId,
      ...(worktreePath === undefined ? {} : { worktreePath }),
    });

    const seenApprovals = new Set<string>();
    const onAbort = (): void => {
      void Promise.resolve(deps.store.requestCancel(runtimeRunId)).catch(() => undefined);
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      for (;;) {
        const current = deps.store.getRun(runtimeRunId);
        if (current === undefined) {
          return {
            status: 'failed',
            sessionId: session.id,
            runtimeRunId,
            error: 'Runtime run vanished while waiting for completion.',
          };
        }
        const pending = await deps.store.pendingApprovalViews(runtimeRunId);
        for (const approval of pending) {
          if (seenApprovals.has(approval.id)) continue;
          seenApprovals.add(approval.id);
          await hooks.onApprovalRequested({
            approvalId: approval.id,
            tool: approval.toolCall.name,
            summary: approval.reason || approval.toolCall.name,
          });
        }
        if (isTerminalRunStatus(current.status)) {
          if (current.status === 'COMPLETED') {
            const reply = (await Promise.resolve(deps.store.finalTextOf(runtimeRunId)))?.trim();
            return {
              status: 'completed',
              sessionId: session.id,
              runtimeRunId,
              ...(worktreePath === undefined ? {} : { worktreePath }),
              summary: reply !== undefined && reply !== '' ? reply : `Bot "${bot.name}" run completed (${runtimeRunId}).`,
            };
          }
          if (current.status === 'CANCELLED') {
            return {
              status: 'cancelled',
              sessionId: session.id,
              runtimeRunId,
              ...(worktreePath === undefined ? {} : { worktreePath }),
              summary: `Bot "${bot.name}" run cancelled.`,
            };
          }
          return {
            status: 'failed',
            sessionId: session.id,
            runtimeRunId,
            ...(worktreePath === undefined ? {} : { worktreePath }),
            error: current.stopReason === undefined ? `Run ended with status ${current.status}.` : `Run ended with status ${current.status} (${current.stopReason}).`,
          };
        }
        await sleep(deps.timers, BOT_POLL_INTERVAL_MS, signal);
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  },

  resolveApproval: async ({ item, decision }) => {
    if (item.approvalId === undefined) return;
    const view = await deps.store.approvalView(item.approvalId);
    if (view === undefined || view.status !== 'pending') return;
    const optionId = pickOptionId(view.options ?? [], decision);
    if (optionId === undefined) return;
    await deps.store.resolveApproval(item.approvalId, optionId, 'cli');
  },

  cancelRun: async (runtimeRunId) => {
    await deps.store.requestCancel(runtimeRunId);
  },
});

export const createGitHeadPort = (): BotGitHeadPort => ({
  readRefOid: async (cwd, ref, signal) => {
    try {
      const { stdout } = await execFileAsync('git', ['rev-parse', '--verify', ref], {
        cwd,
        timeout: BOT_GIT_REF_TIMEOUT_MS,
        signal,
      });
      const trimmed = stdout.trim();
      return trimmed === '' ? undefined : trimmed;
    } catch {
      return undefined;
    }
  },
});
