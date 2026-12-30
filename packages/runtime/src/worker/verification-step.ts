import path from 'node:path';
import { DEFAULT_ORACLE_MAX_RETRIES } from '@momonga/context';
import { ABANDON_KILL_GRACE_MS, newCallId, reapMarkedProcesses } from '@momonga/foundation';
import { denyingRuleFor } from '@momonga/policy';
import { NO_CHECK_DECLARED_CODE, VERIFICATION_FEEDBACK_PREFIX, conditionOwed, failureBeforeRound, guiE2eSpecPathOf, isGuiE2eCondition, openRoundOf } from '@momonga/protocol';
import type { ConditionResult, PinnedCondition, RunEventPayload, VerificationOutcome } from '@momonga/protocol';
import { EarlierAttemptNotStoppedError, runSandboxedCommand, shellCommandSubject, verificationMarkerName } from '@momonga/tools';
import type { SandboxedCommandResult } from '@momonga/tools';
import type { ImpactedTestCommandRunner } from '../ports.ts';
import type { ClaimContext, Flow } from './claim-context.ts';
import { cancelIfInterrupted } from './context-step.ts';
import { runStopHooks, withSessionCommands } from './hook-step.ts';
import type { SessionCommands } from './hook-step.ts';

const OUTPUT_MEDIA_TYPE = 'text/plain; charset=utf-8';

const CHECK_OUTPUT_TOOL = 'Bash';

type Checked = { condition: PinnedCondition; outcome: VerificationOutcome; exitCode: number | undefined; output: string };

type Finished = Exclude<SandboxedCommandResult, { kind: 'cancelled' }>;

const joined = (parts: readonly string[]): string => parts.filter((part) => part !== '').join('\n');

const outputOf = (result: Finished): string => {
  switch (result.kind) {
    case 'exited':
    case 'timed_out':
      return joined([result.stdout, result.stderr]);
    case 'signaled':
      return joined([`[terminated by ${result.signal}]`, result.stdout, result.stderr]);
    case 'spawn_error':
      return result.message;
  }
};

const outcomeOf = (result: Finished): { outcome: VerificationOutcome; exitCode: number | undefined } => {
  switch (result.kind) {
    case 'exited':
      return { outcome: result.exitCode === 0 ? 'passed' : 'failed', exitCode: result.exitCode };
    case 'signaled':
      return { outcome: 'failed', exitCode: undefined };
    case 'timed_out':
      return { outcome: 'timed_out', exitCode: undefined };
    case 'spawn_error':
      return { outcome: 'spawn_error', exitCode: undefined };
  }
};

const stopped = (ctx: ClaimContext, reason: 'conditions_unmet' | 'timeout'): Promise<Flow> => ctx.terminals.finish('STOPPED', { stopReason: reason });

const detailOf = (checked: Checked): string => {
  if (checked.outcome === 'failed') return checked.exitCode === undefined ? 'failed' : `failed with exit code ${checked.exitCode}`;
  if (checked.outcome === 'timed_out') return 'timed out';
  if (checked.outcome === 'spawn_error') return 'could not be started';
  return checked.outcome;
};

const describeFailure = (checked: Checked): string => `- ${checked.condition.command}: ${detailOf(checked)}${checked.output === '' ? '' : `\n${checked.output}`}`;

const feedbackFor = (failures: readonly Checked[], unchecked: readonly PinnedCondition[]): RunEventPayload => ({
  type: 'user.message',
  text: [
    `${VERIFICATION_FEEDBACK_PREFIX}The task is not complete: the completion conditions declared for it did not pass. Change the workspace so they pass.`,
    ...failures.map(describeFailure),
    ...unchecked.map((condition) => `- ${condition.command}: failed on the current workspace`),
  ].join('\n'),
  synthetic: 'completion_feedback',
});

const reapStaleCheck = async (ctx: ClaimContext, marker: string): Promise<void> => {
  const warnings: string[] = [];
  const { removed } = await reapMarkedProcesses({
    marker,
    killGraceMs: ABANDON_KILL_GRACE_MS,
    label: 'completion check',
    onWarning: (message) => warnings.push(message),
    signal: ctx.control.signal,
    inspector: ctx.options.tools.inspector,
  });
  if (!removed) throw new EarlierAttemptNotStoppedError(`a completion check of run ${ctx.run.id} left by an earlier attempt could not be stopped: ${warnings.join('; ')}`, 'survived');
};

type Round = { round: number; mutationSeq: number; commands: SessionCommands };

type Closing = (checked: Checked) => RunEventPayload[];

const runCheck = async (ctx: ClaimContext, condition: PinnedCondition, attempt: number, round: Round, closing: Closing): Promise<Checked | 'interrupted'> => {
  const checkName = verificationMarkerName({ runId: ctx.run.id, round: round.round, conditionId: condition.id });
  const lock = await ctx.options.tools.executor.holdCall(checkName, ctx.control.signal);
  if (lock === 'aborted') return 'interrupted';
  try {
    return await runHeldCheck(ctx, condition, attempt, round, checkName, closing);
  } finally {
    lock.release();
  }
};

const runGuiE2eHeldCheck = async (
  ctx: ClaimContext,
  condition: PinnedCondition,
  attempt: number,
  { round, mutationSeq, commands }: Round,
  closing: Closing,
): Promise<Checked | 'interrupted'> => {
  const { clock, tools } = ctx.options;
  const startedAt = clock.now();
  ctx.journal.append([{ type: 'verification.started', round, conditionId: condition.id, command: condition.command, mutationSeq, attempt }]);

  const finishGuiCheck = async (
    outcome: VerificationOutcome,
    exitCode: number,
    output: string,
    durationMs: number,
    screenshotSha256?: string,
  ): Promise<Checked> => {
    const call = { callId: newCallId(clock), tool: CHECK_OUTPUT_TOOL };
    const fits = await ctx.outputFit.fits(output, call);
    const handle = fits ? undefined : (await ctx.options.blobs.put(output, { mediaType: OUTPUT_MEDIA_TYPE, runId: ctx.run.id })).handle;
    const inline = handle === undefined ? output : await ctx.outputFit.fit(output, handle, call);
    const checked: Checked = { condition, outcome, exitCode, output: inline };
    ctx.journal.append([
      {
        type: 'verification.completed',
        round,
        conditionId: condition.id,
        command: condition.command,
        outcome,
        exitCode,
        durationMs,
        output: inline,
        ...(screenshotSha256 === undefined ? {} : { screenshotSha256 }),
        ...(handle === undefined ? {} : { truncated: true as const, handle }),
        mutationSeq,
      },
      ...closing(checked),
    ]);
    return checked;
  };

  const specPath = guiE2eSpecPathOf(condition.command);
  if (specPath === undefined) {
    return finishGuiCheck('failed', 1, 'GUI E2E condition is missing a spec file path after "gui-e2e:".', Math.max(0, clock.now() - startedAt));
  }
  if (tools.computerUse === undefined) {
    return finishGuiCheck('failed', 1, 'Desktop Computer Use is not available on this host.', Math.max(0, clock.now() - startedAt));
  }

  const cwd = tools.sessionState(commands.session).cwd;
  const rootSessionId = ctx.options.store.rootSessionId(commands.session.id);
  const specOutcome = await tools.computerUse.runSpec({
    rootSessionId,
    sessionKey: ctx.run.id,
    label: `gui-e2e:${condition.id}`,
    cwd,
    specPath,
    ...(condition.timeoutMs === undefined ? {} : { timeoutMs: condition.timeoutMs }),
    maxTimeoutMs: Math.max(1, ctx.run.deadlineAt - clock.now()),
    signal: ctx.control.signal,
  });
  if (ctx.control.signal.aborted) return 'interrupted';
  if (specOutcome.report !== undefined) {
    const { report } = specOutcome;
    return finishGuiCheck(report.ok ? 'passed' : 'failed', report.ok ? 0 : 1, report.summary, report.durationMs, report.finalScreenshotSha256);
  }
  if (specOutcome.ok) {
    return finishGuiCheck('passed', 0, '', Math.max(0, clock.now() - startedAt));
  }
  return finishGuiCheck('failed', 1, specOutcome.message, Math.max(0, clock.now() - startedAt));
};

const runHeldCheck = async (
  ctx: ClaimContext,
  condition: PinnedCondition,
  attempt: number,
  roundContext: Round,
  checkName: string,
  closing: Closing,
): Promise<Checked | 'interrupted'> => {
  if (isGuiE2eCondition(condition.command)) {
    return runGuiE2eHeldCheck(ctx, condition, attempt, roundContext, closing);
  }
  const { round, mutationSeq, commands } = roundContext;
  const { clock, tools } = ctx.options;
  const { bash } = await ctx.options.settings.tools(commands.session, ctx.control.signal);
  const marker = path.join(tools.markerDir, checkName);
  await reapStaleCheck(ctx, marker);
  ctx.journal.append([{ type: 'verification.started', round, conditionId: condition.id, command: condition.command, mutationSeq, attempt }]);
  const result = await runSandboxedCommand({
    command: condition.command,
    shell: commands.shell,
    sandbox: commands.sandbox,
    sandboxPolicy: commands.policy.sandboxPolicy,
    env: commands.policy.env,
    shellHost: tools.shellHost,
    cwd: tools.sessionState(commands.session).cwd,
    markerFile: marker,
    clock,
    signal: ctx.control.signal,
    timeoutMs: Math.min(condition.timeoutMs ?? bash.maxTimeoutMs, ctx.run.deadlineAt - clock.now()),
    drainIdleMs: bash.drainIdleMs,
    tmpDir: commands.policy.tmpDir,
    inspector: tools.inspector,
    ...(tools.owners === undefined ? {} : { owners: tools.owners }),
  });
  if (result.kind === 'cancelled') return 'interrupted';
  const { outcome, exitCode } = outcomeOf(result);
  const output = outputOf(result);
  const call = { callId: newCallId(clock), tool: CHECK_OUTPUT_TOOL };
  const fits = await ctx.outputFit.fits(output, call);
  const handle = fits ? undefined : (await ctx.options.blobs.put(output, { mediaType: OUTPUT_MEDIA_TYPE, runId: ctx.run.id })).handle;
  const inline = handle === undefined ? output : await ctx.outputFit.fit(output, handle, call);
  const checked: Checked = { condition, outcome, exitCode, output: inline };
  ctx.journal.append([
    {
      type: 'verification.completed',
      round,
      conditionId: condition.id,
      command: condition.command,
      outcome,
      ...(exitCode === undefined ? {} : { exitCode }),
      durationMs: result.durationMs,
      output: inline,
      ...(handle === undefined ? {} : { truncated: true as const, handle }),
      mutationSeq,
    },
    ...closing(checked),
  ]);
  return checked;
};

export { NO_CHECK_DECLARED_CODE };

const NO_CHECK_DECLARED_NOTICE =
  'The run changed the workspace and no check is declared for this folder, so the run is unverified and nothing is learned from it. To declare one, accept the check the terminal UI proposes when it starts in this folder, or set verification.commands in the settings.';

type Decision = 'proceed' | 'timeout' | 'unmet' | 'continue';

const verifyCompletion = async (ctx: ClaimContext): Promise<'proceed' | Flow> => {
  const ledgerReport = await ctx.options.store.executionLedger?.verifyRun(ctx.run.id, ctx.control.signal);
  if (ledgerReport !== undefined && (ledgerReport.status === 'tampered' || ledgerReport.status === 'key_missing')) {
    ctx.journal.append([
      {
        type: 'notice',
        level: 'warning',
        message: `Execution ledger verification failed (${ledgerReport.status}), so the run cannot be treated as complete.`,
        code: 'ledger_tampered',
      },
    ]);
    return stopped(ctx, 'conditions_unmet');
  }
  const { conditions, required } = ctx.completion;
  const { lastMutationSeq } = ctx.journal.state;
  if (conditions.length === 0) {
    if (lastMutationSeq === 0) return 'proceed';
    if (!required) {
      if (!ctx.journal.state.notes.some((note) => note.code === NO_CHECK_DECLARED_CODE)) {
        ctx.journal.append([{ type: 'notice', level: 'info', message: NO_CHECK_DECLARED_NOTICE, code: NO_CHECK_DECLARED_CODE }]);
      }
      return 'proceed';
    }
    ctx.journal.append([
      {
        type: 'notice',
        level: 'warning',
        message: 'The run changed the workspace but no completion condition was declared for it, so it is not treated as complete.',
        code: 'conditions_not_declared',
      },
    ]);
    return stopped(ctx, 'conditions_unmet');
  }
  const { verification } = ctx.journal.state;
  const owedGiven = (checked: readonly Checked[]): PinnedCondition[] =>
    conditions.filter((condition) => {
      const fresh = checked.find((entry) => entry.condition.id === condition.id);
      const result: ConditionResult | undefined = fresh === undefined ? verification.results[condition.id] : { seq: 0, outcome: fresh.outcome, mutationSeq: lastMutationSeq };
      return conditionOwed(condition, lastMutationSeq, result);
    });
  const owed = owedGiven([]);
  if (owed.length === 0) return 'proceed';
  const { pending } = verification;
  const toRun = owed.filter((condition) => verification.results[condition.id]?.mutationSeq !== lastMutationSeq || pending?.[condition.id] !== undefined);
  if (toRun.length === 0) return stopped(ctx, 'conditions_unmet');

  const round = openRoundOf(verification, lastMutationSeq) ?? verification.round + 1;
  const earlierFailure = failureBeforeRound(verification, round);
  const changedSinceEarlierFailure = earlierFailure === undefined || lastMutationSeq > earlierFailure;
  const results: Checked[] = [];
  const decided: { value: Decision } = { value: 'proceed' };
  const decide = (): RunEventPayload[] => {
    const stillOwed = owedGiven(results);
    if (stillOwed.length === 0) return [];
    if (results.some((entry) => entry.outcome === 'timed_out') && ctx.options.clock.now() >= ctx.run.deadlineAt) {
      decided.value = 'timeout';
      return [];
    }
    if (!changedSinceEarlierFailure) {
      decided.value = 'unmet';
      return [];
    }
    decided.value = 'continue';
    const failures = results.filter((entry) => entry.outcome !== 'passed');
    const unchecked = stillOwed.filter((condition) => !results.some((entry) => entry.condition.id === condition.id));
    return [feedbackFor(failures, unchecked)];
  };

  const checked = await withSessionCommands(ctx, async (commands): Promise<'checked' | 'interrupted'> => {
    for (const [index, condition] of toRun.entries()) {
      const attempt = (pending?.[condition.id]?.attempt ?? 0) + 1;
      const closesRound = index === toRun.length - 1;
      const result = await runCheck(ctx, condition, attempt, { round, mutationSeq: lastMutationSeq, commands }, (entry) => {
        results.push(entry);
        return closesRound ? decide() : [];
      });
      if (result === 'interrupted') return 'interrupted';
    }
    return 'checked';
  });
  if (checked === 'interrupted') {
    const interrupted = await cancelIfInterrupted(ctx);
    if (interrupted === undefined) throw new Error(`a completion check of run ${ctx.run.id} was cancelled although the run was not interrupted`);
    return interrupted;
  }
  if (decided.value === 'timeout') return stopped(ctx, 'timeout');
  if (decided.value === 'unmet') return stopped(ctx, 'conditions_unmet');
  return decided.value;
};

const formatCaughtSummary = (targets: readonly string[], testsPassed: readonly string[] | undefined): string => {
  const shownTargets = targets.slice(0, 4).join(', ');
  const moreTargets = targets.length > 4 ? ` (+${targets.length - 4} more)` : '';
  const testsSuffix =
    testsPassed === undefined || testsPassed.length === 0
      ? ''
      : ` and passed ${testsPassed.length} impacted test file(s) (${testsPassed.slice(0, 4).join(', ')})`;
  if (targets.length === 0) {
    return `Caught before completion: resolved oracle violation before finishing${testsSuffix}.`;
  }
  return `Caught before completion: fixed ${targets.length} broken caller/contract target(s) (${shownTargets}${moreTargets}) before finishing${testsSuffix}.`;
};

const runCodeGraphOracleGate = async (ctx: ClaimContext): Promise<'proceed' | Flow> => {
  const port = ctx.options.codeGraphOracle;
  const { lastMutationSeq } = ctx.journal.state;
  if (port === undefined || lastMutationSeq === 0) return 'proceed';

  const session = ctx.options.store.getSession(ctx.run.sessionId);
  if (session === undefined) return 'proceed';

  const priorRejections = ctx.memory.oracleRejections ?? 0;
  const hasNewEdits = lastMutationSeq > (ctx.memory.oracleLastMutationSeq ?? 0);
  const trusted = await ctx.options.settings.trusted(session, ctx.control.signal);
  const lsp = trusted ? ctx.options.tools.lspHost?.(session, ctx.env, true) : undefined;

  const runImpactedTests: ImpactedTestCommandRunner | undefined =
    trusted && ctx.completion.conditions.length === 0
      ? async ({ command }) => {
          const rules = await ctx.options.settings.rules(session, ctx.control.signal);
          const mode = session.permissionMode === 'unknown' ? 'manual' : session.permissionMode;
          if (denyingRuleFor(rules, mode, shellCommandSubject(command)) !== undefined) {
            return 'denied';
          }
          const checkName = verificationMarkerName({ runId: ctx.run.id, round: priorRejections + 1, conditionId: 'impacted-tests' });
          const lock = await ctx.options.tools.executor.holdCall(checkName, ctx.control.signal);
          if (lock === 'aborted') return 'interrupted';
          try {
            return await withSessionCommands(ctx, async (commands) => {
              const { bash } = await ctx.options.settings.tools(commands.session, ctx.control.signal);
              const marker = path.join(ctx.options.tools.markerDir, checkName);
              await reapStaleCheck(ctx, marker);
              const result = await runSandboxedCommand({
                command,
                shell: commands.shell,
                sandbox: commands.sandbox,
                sandboxPolicy: commands.policy.sandboxPolicy,
                env: commands.policy.env,
                shellHost: ctx.options.tools.shellHost,
                cwd: ctx.options.tools.sessionState(commands.session).cwd,
                markerFile: marker,
                clock: ctx.options.clock,
                signal: ctx.control.signal,
                timeoutMs: Math.min(30_000, Math.max(1_000, ctx.run.deadlineAt - ctx.options.clock.now())),
                drainIdleMs: bash.drainIdleMs,
                tmpDir: commands.policy.tmpDir,
                inspector: ctx.options.tools.inspector,
                ...(ctx.options.tools.owners === undefined ? {} : { owners: ctx.options.tools.owners }),
              });
              if (result.kind === 'cancelled') return 'interrupted' as const;
              if (result.kind === 'spawn_error' || (result.kind === 'exited' && result.exitCode === 127)) {
                return 'denied' as const;
              }
              const { outcome, exitCode } = outcomeOf(result);
              return {
                passed: outcome === 'passed',
                ...(exitCode === undefined ? {} : { exitCode }),
                output: outputOf(result),
              };
            });
          } catch {
            if (ctx.control.signal.aborted) return 'interrupted' as const;
            return 'denied' as const;
          } finally {
            lock.release();
          }
        }
      : undefined;

  const outcome = await port.checkStopGate(
    {
      runId: ctx.run.id,
      cwd: session.cwd,
      priorRejections,
      maxRetries: DEFAULT_ORACLE_MAX_RETRIES,
      sinceSeq: 0,
      hasNewEdits,
      ...(lsp === undefined ? {} : { lsp }),
      ...(runImpactedTests === undefined ? {} : { runImpactedTests }),
    },
    ctx.control.signal,
  );

  if (outcome.kind === 'skipped') {
    return 'proceed';
  }

  if (outcome.kind === 'passed') {
    const caughtTargets = [...(ctx.memory.oracleCaughtTargets ?? [])];
    if (priorRejections > 0) {
      ctx.journal.append([
        {
          type: 'notice',
          level: 'info',
          code: 'false_done_prevented',
          message: formatCaughtSummary(caughtTargets, outcome.impactedTestsPassed),
        },
      ]);
    } else if (outcome.impactedTestsPassed !== undefined && outcome.impactedTestsPassed.length > 0) {
      const shown = outcome.impactedTestsPassed.slice(0, 4).join(', ');
      const more = outcome.impactedTestsPassed.length > 4 ? ` (+${outcome.impactedTestsPassed.length - 4} more)` : '';
      ctx.journal.append([
        {
          type: 'notice',
          level: 'info',
          code: 'false_done_prevented',
          message: `Verified impacted scope: passed ${outcome.impactedTestsPassed.length} impacted test file(s) (${shown}${more}).`,
        },
      ]);
    }
    return 'proceed';
  }

  if (outcome.kind === 'rejected') {
    const caught = ctx.memory.oracleCaughtTargets ?? new Set<string>();
    for (const v of outcome.violations) {
      if (v.affectedPaths.length > 0) {
        for (const p of v.affectedPaths) caught.add(p);
      } else {
        caught.add(v.ruleId);
      }
    }
    ctx.memory.oracleCaughtTargets = caught;
    ctx.memory.oracleRejections = priorRejections + 1;
    ctx.memory.oracleLastMutationSeq = lastMutationSeq;
    const kinds = [...new Set(outcome.violations.map((v) => v.kind))].join(', ');
    const firstMsg = outcome.violations[0]?.message ?? 'CodeGraph oracle violation';
    ctx.journal.append([
      {
        type: 'notice',
        level: 'warning',
        code: 'codegraph_oracle_rejected',
        message: `Caught before completion (${kinds}): ${firstMsg} (keeping edits for incremental fix, attempt ${outcome.attempt}/${outcome.maxAttempts})`,
      },
      {
        type: 'user.message',
        synthetic: 'completion_feedback',
        text: [
          `${VERIFICATION_FEEDBACK_PREFIX}CodeGraph Stage 1 check failed (attempt ${outcome.attempt}/${outcome.maxAttempts}).`,
          'Your previous edits were kept on disk. Apply only the remaining fixes needed to satisfy every item below:',
          ...outcome.violations.map((v) => `- ${v.message}`),
        ].join('\n'),
      },
    ]);
    return 'continue';
  }

  const ruleList = outcome.violations.map((v) => v.ruleId).join(', ');
  ctx.journal.append([
    {
      type: 'notice',
      level: 'warning',
      code: 'codegraph_oracle_exhausted',
      message: [
        `CodeGraph oracle verification failed after ${outcome.attempt}/${outcome.maxAttempts} attempt(s):`,
        ...outcome.violations.map((v) => `- ${v.message}`),
        `Run /oracle override <rule-id> (${ruleList}) if this structural change is intentional.`,
      ].join('\n'),
    },
  ]);
  return stopped(ctx, 'conditions_unmet');
};

export const stopGate = async (ctx: ClaimContext): Promise<'allow' | Flow> => {
  const oracle = await runCodeGraphOracleGate(ctx);
  if (oracle !== 'proceed') return oracle;
  const verified = await verifyCompletion(ctx);
  return verified === 'proceed' ? runStopHooks(ctx) : verified;
};
