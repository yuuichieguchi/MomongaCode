import { createHostExec, MINIMAL_CHILD_PATH, sha256Hex } from '@momonga/foundation';
import type { HostExec } from '@momonga/foundation';
import type { PermissionMode } from '@momonga/protocol';
import { TERMINAL_STATUSES } from '@momonga/protocol';
import type { RuntimeStore } from '@momonga/store';
import type { BotGitHeadPort, BotRunnerPort } from '../service/bot-service.ts';
import type { ServiceTimers } from '../service/timers.ts';

const BOT_POLL_INTERVAL_MS = 500;
const ONE_MINUTE_MS = 60_000;
const ONE_HOUR_MS = 3_600_000;

export type RuntimeBotRunnerDeps = {
  readonly store: RuntimeStore;
  readonly timers: ServiceTimers;
  readonly defaultModel: () => Promise<string | undefined>;
  readonly readRunCost?: (runId: string, sessionId: string, signal: AbortSignal) => Promise<number | undefined>;
  readonly execCommand?: HostExec;
  readonly env?: Readonly<Record<string, string | undefined>>;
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

const buildBotContextBlock = (botName: string, instructions: string, memory: string, skills: readonly string[]): string => {
  const parts: string[] = [];
  if (instructions.trim() !== '') {
    parts.push(`[Bot Instructions for ${botName}]\n${instructions.trim()}`);
  }
  if (memory.trim() !== '') {
    parts.push(`[Bot Memory for ${botName}]\n${memory.trim()}`);
  }
  if (skills.length > 0) {
    parts.push(`[Assigned Skills]: ${skills.join(', ')}`);
  }
  return parts.join('\n\n');
};

const computeWorktreeDiffSummary = async (
  exec: HostExec,
  worktreePath: string,
  headBefore: string | undefined,
  signal: AbortSignal,
): Promise<string | undefined> => {
  try {
    const statusRes = await exec('git', ['-C', worktreePath, 'status', '--porcelain'], { signal });
    const dirtyLines = statusRes.exitCode === 0 ? statusRes.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [];
    const headRes = await exec('git', ['-C', worktreePath, 'rev-parse', '--verify', 'HEAD'], { signal });
    const headAfter = headRes.exitCode === 0 ? headRes.stdout.trim() : undefined;
    const headMoved = headBefore !== undefined && headAfter !== undefined && headBefore !== headAfter;
    if (dirtyLines.length === 0 && !headMoved) return undefined;
    if (dirtyLines.length > 0 && headMoved) {
      return `${dirtyLines.length} modified file(s) and new commit`;
    }
    if (dirtyLines.length > 0) {
      return `${dirtyLines.length} modified file(s)`;
    }
    return 'New commit in worktree';
  } catch {
    return undefined;
  }
};

const cleanEnv = (env: Readonly<Record<string, string | undefined>>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
};

export const createRuntimeBotRunner = (deps: RuntimeBotRunnerDeps): BotRunnerPort => {
  const injectedContextDigestBySession = new Map<string, string>();
  const exec = deps.execCommand ?? createHostExec(cleanEnv(deps.env ?? { PATH: MINIMAL_CHILD_PATH }));

  return {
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
        bot.allowUnsafeBypass === true && (bot.permissionMode as string) === 'bypassPermissions'
          ? 'bypassPermissions'
          : bot.permissionMode;
      const bypassAllowed = bot.allowUnsafeBypass === true;
      let session = bot.sessionId === undefined ? undefined : deps.store.getSession(bot.sessionId);
      if (session === undefined || session.cwd !== effectiveCwd || session.bypassAllowed !== bypassAllowed) {
        session = deps.store.createSession({
          cwd: effectiveCwd,
          env: {},
          permissionMode,
          model,
          name: `bot:${bot.name}`.slice(0, 80),
          bypassAllowed,
          additionalDirectories: [],
          mcpServers: {},
        });
      } else {
        if (session.model !== model && typeof deps.store.setModel === 'function') {
          const updated = deps.store.setModel(session.id, model);
          if (updated.kind === 'ok') session = updated.session;
        }
        if (session.permissionMode !== permissionMode && typeof deps.store.setPermissionMode === 'function') {
          const updated = deps.store.setPermissionMode(session.id, permissionMode);
          if (updated.kind === 'ok') session = updated.session;
        }
      }

      const contextBlock = buildBotContextBlock(bot.name, bot.instructions, memory, bot.skills);
      if (contextBlock !== '') {
        const digest = sha256Hex(contextBlock);
        if (injectedContextDigestBySession.get(session.id) !== digest) {
          deps.store.sessionFacts?.addPendingContext(session.id, { event: 'SessionStart', text: contextBlock });
          injectedContextDigestBySession.set(session.id, digest);
        }
      }

      let headBefore: string | undefined;
      if (worktreePath !== undefined) {
        try {
          const headRes = await exec('git', ['-C', worktreePath, 'rev-parse', '--verify', 'HEAD'], { signal });
          if (headRes.exitCode === 0 && headRes.stdout.trim() !== '') {
            headBefore = headRes.stdout.trim();
          }
        } catch {
          headBefore = undefined;
        }
      }

      const approvalTtlMs = Math.max(ONE_MINUTE_MS, Math.round(bot.approvalTimeoutHours * ONE_HOUR_MS));
      const limits = {
        ...deps.defaults.limits,
        approvalTtlMs,
        ...(maxCostUsd === undefined ? {} : { maxCostUsd }),
      };
      const enqueued = await deps.store.createRunAndEnqueue(session.id, {
        input: run.prompt,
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
            const costUsd = deps.readRunCost === undefined ? undefined : await deps.readRunCost(runtimeRunId, session.id, signal).catch(() => undefined);
            const diffSummary =
              worktreePath === undefined ? undefined : await computeWorktreeDiffSummary(exec, worktreePath, headBefore, signal);
            if (current.status === 'COMPLETED') {
              const reply = (await Promise.resolve(deps.store.finalTextOf(runtimeRunId)))?.trim();
              return {
                status: 'completed',
                sessionId: session.id,
                runtimeRunId,
                ...(worktreePath === undefined ? {} : { worktreePath }),
                ...(diffSummary === undefined ? {} : { diffSummary }),
                ...(costUsd === undefined ? {} : { costUsd }),
                summary: reply !== undefined && reply !== '' ? reply : `Bot "${bot.name}" run completed (${runtimeRunId}).`,
              };
            }
            if (current.status === 'CANCELLED') {
              return {
                status: 'cancelled',
                sessionId: session.id,
                runtimeRunId,
                ...(worktreePath === undefined ? {} : { worktreePath }),
                ...(diffSummary === undefined ? {} : { diffSummary }),
                ...(costUsd === undefined ? {} : { costUsd }),
                summary: `Bot "${bot.name}" run cancelled.`,
              };
            }
            return {
              status: 'failed',
              sessionId: session.id,
              runtimeRunId,
              ...(worktreePath === undefined ? {} : { worktreePath }),
              ...(diffSummary === undefined ? {} : { diffSummary }),
              ...(costUsd === undefined ? {} : { costUsd }),
              error: current.stopReason === undefined ? `Run ended with status ${current.status}.` : `Run ended with status ${current.status} (${current.stopReason}).`,
            };
          }
          if (signal.aborted) {
            await Promise.resolve(deps.store.requestCancel(runtimeRunId)).catch(() => undefined);
            return {
              status: 'cancelled',
              sessionId: session.id,
              runtimeRunId,
              ...(worktreePath === undefined ? {} : { worktreePath }),
              summary: `Bot "${bot.name}" run cancelled.`,
            };
          }
          await sleep(deps.timers, BOT_POLL_INTERVAL_MS, signal);
          if (signal.aborted) {
            await Promise.resolve(deps.store.requestCancel(runtimeRunId)).catch(() => undefined);
            return {
              status: 'cancelled',
              sessionId: session.id,
              runtimeRunId,
              ...(worktreePath === undefined ? {} : { worktreePath }),
              summary: `Bot "${bot.name}" run cancelled.`,
            };
          }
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
  };
};

export const createGitHeadPort = (
  env: Readonly<Record<string, string | undefined>> = { PATH: MINIMAL_CHILD_PATH },
  execCommand?: HostExec,
): BotGitHeadPort => {
  const exec = execCommand ?? createHostExec(cleanEnv(env));
  return {
    readRefOid: async (cwd, ref, signal) => {
      try {
        const result = await exec('git', ['-C', cwd, 'rev-parse', '--verify', ref], { signal });
        if (result.exitCode !== 0) return undefined;
        const trimmed = result.stdout.trim();
        return trimmed === '' ? undefined : trimmed;
      } catch {
        return undefined;
      }
    },
  };
};
