import { classifySettingKey, defaultSecuritySettings, isUserOnlySettingKey, settingPathOf, settingsLayerOfRule } from '@momonga/config';
import { PinnedOverflowError, formatToolOutput, formattedHeader, outlineSourceFile, readersOffered } from '@momonga/context';
import { canonicalJson, hostPaths, isRecord, unixSocketPolicyOf, parseBoundedJson, spanValueOfJsonText } from '@momonga/foundation';
import {
  AGENT_TOOL_NAME,
  BOT_MANAGE_TOOL_NAME,
  COMPUTER_ACT_TOOL_NAME,
  COMPUTER_OBSERVE_TOOL_NAME,
  COMPUTER_USE_ALLOW_APP_SESSION_OPTION_ID,
  COMPUTER_USE_TAKE_CONTROL_OPTION_ID,
  COMPUTER_VERIFY_TOOL_NAME,
  FACTORY_MANAGE_TOOL_NAME,
  MCP_INSPECT_TOOL_NAME,
  SESSION_FORK_TOOL_NAME,
  SETTINGS_MANAGE_TOOL_NAME,
  SKILL_EVOLVE_TOOL_NAME,
  TRACE_ATTEST_TOOL_NAME,
  WORKTREE_MANAGE_TOOL_NAME,
  diffFieldsOf,
  isUserQuestionServer,
  termsOf,
} from '@momonga/protocol';
import type { HeldLink, PermissionOption, RunEventPayload, RunState, ToolAwait } from '@momonga/protocol';
import type { BatchOutputFormatter, CallOutcome, ComputerUseActInput, ComputerUseObserveInput, DisplayContext, NeedsApprovalOutcome, NeedsInputOutcome, PlanModeHost, ResultOutcome, RuntimeGuardVerdict, ToolCall, WaitingOutcome } from '@momonga/tools';
import { COVERED_PROGRAMS, OPERATION_SPECS, TOOL_VALIDATOR_FAILED_CODE, approvalOptionsForComputerUse, classifyComputerActionRisk, classifyObserveRisk, supersededForms, toolRefusalKey, validateToolInput } from '@momonga/tools';
import type { AnnouncedRowInput, Run, RuntimeStore, Session } from '@momonga/store';
import { createToolHooks } from '@momonga/tools';
import { createAutoClassifier } from './auto-classifier.ts';
import { claimModelUse } from '../model-warnings.ts';
import { haltRun, hookContextFactsFor, hookRunContextFor } from './hook-step.ts';
import { announcementRowsOf, recordDropped } from './client-hooks.ts';
import type { AnnouncedWait } from './client-hooks.ts';
import type { TraceSpan } from '../ports.ts';
import type { ClaimContext, Flow } from './claim-context.ts';
import { pinnedFailureFor, taskOf } from './context-step.ts';
import { ownEntries } from './own-entries.ts';
import { offeredInBody } from './tool-offer.ts';
import type { OfferedInBody } from './tool-offer.ts';
import { hasHeld, heldLinkOf, heldOutput, heldVerdictOf, quiesce, rejectedOutputOf } from './held-calls.ts';
import { heldSessionOf } from './known.ts';
import type { HeldSession } from './known.ts';
import { holdSandbox } from './held-sandbox.ts';
import { laterVerdictNotice, mandateRefusal, policyRefusal, ruleVerdictFor, runRulesFor } from './rule-verdict.ts';
import type { HeldSandbox } from './held-sandbox.ts';
import { buildLiveTraceAndTaint, collectActiveSkillPolicies, createRuntimeGuard } from './vigil-guard.ts';

export { REJECTED_OUTPUT } from './held-calls.ts';

export const REJECTED_AGAIN_OUTPUT = 'A person rejected this same call earlier in this run, so it was not run and not asked about again. Do not repeat it unchanged.';

type PendingCall = RunState['pendingCalls'][string];

const toolRefusedInJournal = (ctx: ClaimContext, toolKey: string): boolean =>
  ctx.journal.state.notes.some((note) => note.code === TOOL_VALIDATOR_FAILED_CODE && note.toolKey === toolKey);

const callPayloads = async (ctx: ClaimContext, display: DisplayContext, item: { call_id: string; name: string; arguments: string }): Promise<RunEventPayload[]> => {
  const parsed = parseBoundedJson(item.arguments);
  const rawInput = parsed.kind === 'value' ? parsed.value : parsed.text;
  const tool = ctx.toolSet.get(item.name);
  const validation = tool === undefined || toolRefusedInJournal(ctx, toolRefusalKey(tool)) ? undefined : await validateToolInput(tool, rawInput, { signal: ctx.control.signal });
  const input = validation?.ok === true ? validation.value : undefined;
  const locations = tool !== undefined && input !== undefined ? tool.locations?.(input, display) : undefined;
  const call: RunEventPayload = {
    type: 'tool.call',
    callId: item.call_id,
    providerCallId: item.call_id,
    name: item.name,
    kind: tool?.kind ?? 'other',
    ...(tool === undefined ? {} : { sideEffect: tool.sideEffect }),
    title: tool !== undefined && input !== undefined ? await tool.title(input, display) : item.name,
    ...(locations === undefined ? {} : { locations }),
  };
  return tool?.effectUnclassified === true ? [call, { type: 'tool.unclassified', callId: item.call_id }] : [call];
};

export const recordCalls = async (ctx: ClaimContext, leading: readonly RunEventPayload[] = []): Promise<void> => {
  const { pendingCalls } = ctx.journal.state;
  const payloads: RunEventPayload[] = [...leading];
  const session = heldSessionOf(ctx.options.store, ctx.run.sessionId);
  const display: DisplayContext = { ...ctx.options.tools.sessionState(session), paths: hostPaths(ctx.control.signal) };
  for (const { item } of ownEntries(ctx.journal.state)) {
    if (item.type === 'function_call' && pendingCalls[item.call_id] === undefined) payloads.push(...(await callPayloads(ctx, display, item)));
  }
  if (payloads.length > 0) ctx.journal.append(payloads);
};

export const outcomePayloads = (outcome: ResultOutcome, held?: HeldLink): RunEventPayload[] => {
  const { callId, result } = outcome;
  const link = held === undefined ? {} : { held };
  const settled: RunEventPayload =
    outcome.reconciled === undefined || (outcome.reconciled === 'not_applied' && outcome.interrupted === undefined)
      ? {
          type: 'tool.completed',
          callId,
          status: result.status,
          output: result.output,
          ...(result.content === undefined ? {} : { content: result.content }),
          ...(result.images === undefined || result.imagesEphemeral === true ? {} : { images: result.images }),
          ...(result.truncated === undefined ? {} : { truncated: result.truncated }),
          ...(result.handle === undefined ? {} : { handle: result.handle }),
          ...(result.formatted === undefined ? {} : { formatted: result.formatted }),
          ...(result.denial === undefined ? {} : { denial: result.denial }),
          ...(result.files === undefined ? {} : { files: result.files }),
          ...(result.mutated === undefined ? {} : { mutated: result.mutated }),
          ...(result.workspaceUnchanged === undefined ? {} : { workspaceUnchanged: result.workspaceUnchanged }),
          ...(result.command === undefined ? {} : { command: result.command }),
          ...(result.windowShared === undefined ? {} : { windowShared: result.windowShared }),
          ...(result.filesComplete === undefined ? {} : { filesComplete: result.filesComplete }),
          ...(result.observedTrees === undefined ? {} : { observedTrees: result.observedTrees }),
          ...(result.outputIncomplete === undefined ? {} : { outputIncomplete: result.outputIncomplete }),
          ...(result.memories === undefined ? {} : { memories: result.memories }),
          ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
          ...diffFieldsOf(result),
          ...(result.effect === undefined ? {} : { effect: result.effect }),
          ...link,
        }
      : {
          type: 'tool.reconciled',
          callId,
          outcome: outcome.reconciled,
          output: result.output,
          ...(outcome.interrupted === undefined ? {} : { interrupted: outcome.interrupted }),
          ...(result.files === undefined ? {} : { files: result.files }),
          ...(result.command === undefined ? {} : { command: result.command }),
          ...(result.effect === undefined ? {} : { effect: result.effect }),
          ...diffFieldsOf(result),
          ...link,
        };
  return [
    settled,
    ...(result.plan === undefined ? [] : [{ type: 'plan.updated' as const, entries: result.plan }]),
    ...(result.skill === undefined ? [] : [{ type: 'skill.activated' as const, name: result.skill.name, content: result.skill.content }]),
    ...(result.toolsLoaded === undefined ? [] : [{ type: 'tool.loaded' as const, names: result.toolsLoaded }]),
    ...(result.authorizationRequired === undefined
      ? []
      : [{ type: 'mcp.authorization.required' as const, callId, server: result.authorizationRequired.server }]),
  ];
};

const SUPERSEDED_FORMS = supersededForms(OPERATION_SPECS);

const batchFormatterOf = (ctx: ClaimContext): BatchOutputFormatter | undefined => {
  const enabled = ctx.token.outputFormatters;
  if (enabled.length === 0) return undefined;
  const terms = termsOf(taskOf(ctx).text);
  return ({ output, status, tool }) => {
    const reader = readersOffered(ctx.readers(), ctx.functionTools())['output_handle'];
    const formatted = formatToolOutput({ output, status, tool, enabled, terms, reader });
    return formatted === undefined ? undefined : { ...formatted, header: (handle) => formattedHeader(formatted.formatter, handle, reader) };
  };
};

export const offeredOfRequest = (store: Pick<RuntimeStore, 'readLatestRunEventBefore'>, runId: string, lastSeq: number): OfferedInBody => {
  const requested = store.readLatestRunEventBefore(runId, 'model.requested', lastSeq + 1);
  if (requested === undefined || requested.type !== 'model.requested') throw new Error(`run ${runId} has tool calls but no recorded model.requested before seq ${lastSeq}`);
  return offeredInBody(runId, requested.body);
};

const approvalOptions = (suggestedRule: string | undefined): PermissionOption[] => [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
  ...(suggestedRule === undefined ? [] : [{ optionId: 'allow_always', name: `Always allow ${suggestedRule}`, kind: 'allow_always' } as const]),
  { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
  ...(suggestedRule === undefined ? [] : [{ optionId: 'reject_always', name: `Always reject ${suggestedRule}`, kind: 'reject_always' } as const]),
];

const requireSuggestedRule = (callId: string, call: PendingCall): string => {
  const rule = call.resolution?.suggestedRule;
  if (rule === undefined) throw new Error(`call ${callId} was resolved with an always option but carries no suggested rule`);
  return rule;
};

const ONCE_OPTIONS: PermissionOption[] = approvalOptions(undefined);

type HeldRequest = { options: PermissionOption[]; late: boolean };

const toolInputOf = (call: PendingCall): unknown => {
  if (typeof call.arguments !== 'string') return call.arguments;
  const parsed = parseBoundedJson(call.arguments);
  return parsed.kind === 'value' ? parsed.value : parsed.text;
};

const pendingCallOf = (ctx: ClaimContext, callId: string): PendingCall => {
  const call = ctx.journal.state.pendingCalls[callId];
  if (call === undefined) throw new Error(`run ${ctx.run.id} has no pending call ${callId}`);
  return call;
};

const rowsOfWait = async (ctx: ClaimContext, wait: AnnouncedWait): Promise<AnnouncedRowInput[]> => {
  const session = heldSessionOf(ctx.options.store, ctx.run.sessionId);
  const shell = { cwd: ctx.options.tools.sessionState(session).cwd, permissionMode: session.permissionMode };
  return announcementRowsOf(ctx.options.store, ctx.run, shell, await ctx.options.settings.hooks(session, ctx.control.signal), wait);
};

const requestApproval = async (ctx: ClaimContext, outcome: NeedsApprovalOutcome, held?: HeldRequest): Promise<string> => {
  const { options, journal } = ctx;
  const humanOnly = outcome.decision.kind === 'ask' && outcome.decision.humanOnly === true;
  const call = pendingCallOf(ctx, outcome.callId);
  const session = heldSessionOf(options.store, ctx.run.sessionId);
  const rows = await rowsOfWait(ctx, { kind: 'permission', humanOnly, toolName: call.name, toolInput: toolInputOf(call), permissionMode: session.permissionMode });
  let customOptions: PermissionOption[] | undefined;
  const computerUse = options.tools.computerUse;
  const isComputerUseCall =
    call.name === COMPUTER_OBSERVE_TOOL_NAME || call.name === COMPUTER_ACT_TOOL_NAME || call.name === COMPUTER_VERIFY_TOOL_NAME;
  if (isComputerUseCall && held === undefined) {
    const raw = toolInputOf(call);
    const parsed = isRecord(raw) ? raw : {};
    const appName = call.name === COMPUTER_VERIFY_TOOL_NAME
      ? 'GUI E2E spec'
      : typeof parsed['appName'] === 'string' && parsed['appName'].trim() !== ''
        ? parsed['appName'].trim()
        : typeof parsed['windowId'] === 'number'
          ? `window ${parsed['windowId']}`
          : 'desktop';
    const assessment = call.name === COMPUTER_OBSERVE_TOOL_NAME
      ? classifyObserveRisk(parsed as ComputerUseObserveInput)
      : call.name === COMPUTER_VERIFY_TOOL_NAME
        ? { risk: 'standard' as const, reasons: [] }
        : classifyComputerActionRisk(parsed as ComputerUseActInput, appName);
    const risk = assessment.risk === 'read' ? 'standard' : assessment.risk;
    customOptions = approvalOptionsForComputerUse(appName, risk);
    if (computerUse !== undefined) {
      const rootSessionId = options.store.rootSessionId(ctx.run.sessionId);
      const label = ctx.run.parentRunId === null ? 'Main agent' : `Subagent ${ctx.run.id.slice(0, 8)}`;
      const windowId = typeof parsed['windowId'] === 'number' ? parsed['windowId'] : 0;
      const summary = call.name === COMPUTER_OBSERVE_TOOL_NAME
        ? `Observe ${appName}`
        : call.name === COMPUTER_VERIFY_TOOL_NAME
          ? `Verify GUI spec (${typeof parsed['specPath'] === 'string' ? parsed['specPath'] : 'spec'})`
          : `${typeof parsed['action'] === 'string' ? parsed['action'] : 'act'} (${appName})`;
      void computerUse
        .previewAction(
          rootSessionId,
          {
            sessionKey: ctx.run.id,
            label,
            appName,
            windowId,
            summary,
            ...(typeof parsed['x'] === 'number' ? { x: parsed['x'] } : {}),
            ...(typeof parsed['y'] === 'number' ? { y: parsed['y'] } : {}),
            highRisk: risk === 'high',
          },
          ctx.control.signal,
        )
        .catch(() => undefined);
    }
  }
  const created = await options.store.requestApproval(
    ctx.claim,
    {
      callId: outcome.callId,
      options: customOptions ?? held?.options ?? approvalOptions(outcome.suggestedRule),
      event: {
        subjectDigest: outcome.subjectDigest,
        reason: outcome.decision.reason,
        ...(outcome.suggestedRule === undefined ? {} : { suggestedRule: outcome.suggestedRule }),
        shown: outcome.shown,
      },
      ...(held === undefined ? {} : { held: { footprint: { reads: [...outcome.footprint.reads], writes: [...outcome.footprint.writes] }, ...(held.late ? {} : { placeholder: heldOutput }) } }),
      humanOnly,
    },
    rows,
  );
  if (created.kind === 'lease_lost') return ctx.control.lost();
  if (created.kind === 'run_cancelled') return ctx.control.cancelled();
  journal.sync();
  recordDropped((payloads) => journal.append(payloads), created.dropped);
  return created.approval.id;
};

const requestInput = async (ctx: ClaimContext, outcome: NeedsInputOutcome): Promise<void> => {
  const { options, journal } = ctx;
  const rows = await rowsOfWait(ctx, { kind: 'elicitation', server: outcome.server, url: outcome.requests[0]?.mode === 'url' });
  const expiresAt = isUserQuestionServer(outcome.server)
    ? ctx.run.deadlineAt
    : Math.min(options.clock.now() + ctx.limits.approvalTtlMs, ctx.run.deadlineAt);
  const created = await options.store.requestElicitation(
    ctx.claim,
    {
      callId: outcome.callId,
      expiresAt,
      server: outcome.server,
      requests: outcome.requests,
    },
    rows,
  );
  if (created.kind === 'lease_lost') ctx.control.lost();
  if (created.kind === 'run_cancelled') ctx.control.cancelled();
  journal.sync();
  recordDropped((payloads) => journal.append(payloads), created.dropped);
};

export const requestUnknownAck = async (ctx: ClaimContext, callIds: string[]): Promise<void> => {
  const [first] = callIds;
  if (first === undefined) throw new Error(`run ${ctx.run.id} asks about no unknown effect`);
  const rows = await rowsOfWait(ctx, { kind: 'unknown_effect', toolName: pendingCallOf(ctx, first).name, others: callIds.length - 1 });
  const asked = await ctx.options.store.requestUnknownAck(ctx.claim, { callIds }, rows);
  if (asked.kind === 'lease_lost') ctx.control.lost();
  if (asked.kind === 'run_cancelled') ctx.control.cancelled();
  ctx.journal.sync();
  recordDropped((payloads) => ctx.journal.append(payloads), asked.dropped);
};

const persistRule = async (
  ctx: ClaimContext,
  session: Session,
  callId: string,
  call: PendingCall,
  effect: 'allow' | 'deny',
): Promise<void> => {
  const { options, journal } = ctx;
  const { approvalId, resolution } = call;
  if (approvalId === undefined || resolution === undefined) throw new Error(`call ${callId} persists a rule without a resolved approval`);
  if (resolution.rulePersisted === true) return;
  const rule = requireSuggestedRule(callId, call);
  journal.verifyLease();
  await options.settings.appendRule(session, { effect, rule }, ctx.control.signal);
  const persisted: RunEventPayload = { type: 'approval.rule.persisted', approvalId, effect, rule };
  journal.append(
    effect === 'allow' ? [persisted, { type: 'notice', level: 'info', message: `Saved the allow rule ${rule} to the ${settingsLayerOfRule(rule)} settings.`, code: 'allow_rule_saved' }] : [persisted],
  );
};

const recordToolContent = (spans: ReadonlyMap<string, TraceSpan>, calls: readonly ToolCall[], outcome: ResultOutcome): void => {
  const call = calls.find((candidate) => candidate.callId === outcome.callId);
  if (call === undefined) return;
  spans.get(outcome.callId)?.recordToolContent({
    arguments: typeof call.arguments === 'string' ? spanValueOfJsonText(call.arguments, 'arguments') : call.arguments,
    result: outcome.result.output,
  });
};

const recordToolBackend = (spans: ReadonlyMap<string, TraceSpan>, outcome: ResultOutcome): void => {
  if (outcome.result.backend === undefined) return;
  spans.get(outcome.callId)?.recordToolBackend(outcome.result.backend);
};

export const settleCalls = async (ctx: ClaimContext): Promise<Flow> => {
  const { options, journal, run } = ctx;
  await recordCalls(ctx);
  const entries = Object.entries(journal.state.pendingCalls);
  if (entries.some(([, call]) => call.status === 'awaiting_approval' || call.status === 'awaiting_input')) return ctx.terminals.yieldTo('WAITING_HUMAN');
  const runnable = entries.filter(([callId, call]) => (call.status === 'requested' || call.status === 'started') && heldLinkOf(journal.state, callId) === undefined);
  if (runnable.length === 0) return 'continue';

  const session = heldSessionOf(options.store, run.sessionId);

  const calls: ToolCall[] = [];
  const rejected: RunEventPayload[] = [];
  for (const [callId, call] of runnable) {
    const resolution = call.resolution;
    const isComputerUse =
      call.name === COMPUTER_OBSERVE_TOOL_NAME || call.name === COMPUTER_ACT_TOOL_NAME || call.name === COMPUTER_VERIFY_TOOL_NAME;
    if (isComputerUse && resolution !== undefined) {
      void options.tools.computerUse?.clearPreview(run.id, ctx.control.signal).catch(() => undefined);
    }
    if (isComputerUse && resolution?.optionId === COMPUTER_USE_TAKE_CONTROL_OPTION_ID) {
      const rootSessionId = options.store.rootSessionId(session.id);
      const taken = await options.tools.computerUse?.takeControl(rootSessionId, run.id, ctx.control.signal).catch(() => undefined);
      const appLabel = taken?.appName && taken.appName !== '' ? taken.appName : 'the desktop window';
      rejected.push({
        type: 'tool.completed',
        callId,
        status: 'completed',
        output: `User took control of ${appLabel}. Wait until the user resumes control before acting again.`,
      });
      continue;
    }
    if (resolution?.kind === 'reject_once' || resolution?.kind === 'reject_always') {
      if (resolution.kind === 'reject_always') await persistRule(ctx, session, callId, call, 'deny');
      rejected.push({ type: 'tool.completed', callId, status: 'failed', output: rejectedOutputOf(options.store, call.approvalId) });
      continue;
    }
    if (isComputerUse && resolution?.optionId === COMPUTER_USE_ALLOW_APP_SESSION_OPTION_ID) {
      const raw = toolInputOf(call);
      const parsed = isRecord(raw) ? raw : {};
      const appName = call.name === COMPUTER_VERIFY_TOOL_NAME
        ? 'GUI E2E spec'
        : typeof parsed['appName'] === 'string' && parsed['appName'].trim() !== '' ? parsed['appName'].trim() : undefined;
      if (appName !== undefined) {
        options.tools.computerUse?.approveAppForSession(options.store.rootSessionId(session.id), appName);
      }
    }
    if (resolution?.kind === 'allow_always' && call.status === 'requested') await persistRule(ctx, session, callId, call, 'allow');
    const approval =
      resolution?.kind === 'allow_once' || resolution?.kind === 'allow_always'
        ? { approval: { kind: resolution.kind, subjectDigest: resolution.subjectDigest } }
        : {};
    const inputResponses = call.inputResolution === undefined ? {} : { inputResponses: call.inputResolution.responses };
    calls.push({ callId, name: call.name, arguments: call.arguments, ...approval, ...inputResponses });
  }
  if (rejected.length > 0) {
    journal.append(rejected);
  }
  if (calls.length === 0) return 'continue';

  const step = journal.state.step;
  if (ctx.control.yieldRequested()) return ctx.terminals.yieldLease();
  const held = await holdSandbox(options.tools.sandboxes, ctx.env, ctx.control.signal);
  try {
    return await runBatchOn(ctx, held, session, calls, step);
  } finally {
    held.done();
  }
};

type LateBatch = { late: true };

const blockersOf = (ctx: ClaimContext, calls: readonly ToolCall[]) =>
  Object.entries(ctx.journal.state.heldCalls ?? {})
    .filter(([callId]) => !calls.some((call) => call.callId === callId))
    .map(([callId, heldCall]) => ({ callId, footprint: heldCall.footprint }));

const holdCalls = async (ctx: ClaimContext, asking: readonly NeedsApprovalOutcome[], late: boolean): Promise<void> => {
  for (const outcome of asking) await requestApproval(ctx, outcome, { options: ONCE_OPTIONS, late });
};

const blockedByHeld = (outcome: CallOutcome): boolean => outcome.kind === 'result' && outcome.result.denial?.source === 'held';

export const settleHeld = async (ctx: ClaimContext): Promise<Flow | number> => {
  const { journal, options, run } = ctx;
  let settled = 0;
  for (const [callId, heldCall] of Object.entries(journal.state.heldCalls ?? {})) {
    const verdict = heldVerdictOf(heldCall, () => rejectedOutputOf(options.store, heldCall.approvalId));
    if (verdict.kind === 'waiting') continue;
    if (verdict.kind === 'closed') {
      journal.append([{ type: 'tool.held.resolved', callId, approvalId: heldCall.approvalId, outcome: verdict.outcome, status: 'failed', output: verdict.output }]);
      settled += 1;
      continue;
    }
    if (ctx.control.yieldRequested()) return ctx.terminals.yieldLease();
    const session = heldSessionOf(options.store, run.sessionId);
    const sandbox = await holdSandbox(options.tools.sandboxes, ctx.env, ctx.control.signal);
    let flow: Flow;
    try {
      flow = await runBatchOn(ctx, sandbox, session, [{ callId, name: heldCall.name, arguments: heldCall.arguments, approval: verdict.approval }], heldCall.step, { late: true });
    } finally {
      sandbox.done();
    }
    if (flow === 'done') return 'done';
    if (journal.state.heldCalls?.[callId] === undefined) settled += 1;
  }
  return settled;
};

const isInteractiveRun = (store: Pick<RuntimeStore, 'getRun' | 'clients'>, run: Run): boolean => {
  let current = run;
  while (current.parentRunId !== null) {
    const parent = store.getRun(current.parentRunId);
    if (parent === undefined) break;
    current = parent;
  }
  const kind = current.clientId === null ? undefined : store.clients.get(current.clientId)?.kind;
  return kind !== 'print' && kind !== 'command';
};

const runBatchOn = async (ctx: ClaimContext, held: HeldSandbox, session: HeldSession, calls: ToolCall[], step: number, lateBatch?: LateBatch): Promise<Flow> => {
  const { options, journal, run } = ctx;
  const late = lateBatch !== undefined;
  const rules = await runRulesFor(options, session, ctx.delegation, ctx.control.signal);
  const policy = await options.tools.policyFor(session, { env: ctx.env, rules, readableDirectories: ctx.skills.readDirectories, ruleEnforcement: held.ruleEnforcement, signal: ctx.control.signal, discoverGitConfig: true });
  const verdict = await ruleVerdictFor(ctx, session, { rules, roots: policy.roots, exemptDirectory: policy.tmpDir, enforcement: held.ruleEnforcement, unixSockets: unixSocketPolicyOf(held.sandbox.kind, policy.sandboxPolicy.unixSocketAllow ?? []) });
  const laterVerdict = laterVerdictNotice(journal.state, ctx.policyFingerprint, verdict);
  if (laterVerdict.length > 0) journal.append(laterVerdict);
  const refusal = policyRefusal(verdict) ?? (await mandateRefusal(options, session, ctx.delegation, ctx.control.signal));
  if (refusal !== undefined) return ctx.terminals.finish('FAILED', { error: refusal });
  const hookSettings = await options.settings.hooks(session, ctx.control.signal);
  const { bash, search, operations } = await options.settings.tools(session, ctx.control.signal);
  const hasToolHooks = hookSettings.PreToolUse !== undefined || hookSettings.PostToolUse !== undefined || hookSettings.PostToolUseFailure !== undefined;
  const toolHooks = hasToolHooks
    ? createToolHooks(
        hookRunContextFor(ctx, session, hookSettings, policy, held.sandbox, await held.shell(), bash.drainIdleMs, (execution) => journal.append([{ type: 'hook.completed', ...execution }]), await hookContextFactsFor(ctx, hookSettings)),
      )
    : undefined;
  const classifier = session.permissionMode === 'auto' ? createAutoClassifier(ctx, options.tools.sessionState(session).cwd, step, claimModelUse(ctx)) : undefined;
  const spans = new Map<string, TraceSpan>();
  const halt: { reason?: string; hookEvent?: string } = {};
  const formatOutput = batchFormatterOf(ctx);
  const offered = late ? undefined : offeredOfRequest(options.store, run.id, journal.state.lastSeq);
  const trusted = await options.settings.trusted(session, ctx.control.signal);
  const securityConfig = (await options.settings.security?.(session, ctx.control.signal)) ?? {
    security: defaultSecuritySettings(),
    skillPolicies: {},
    tracePolicies: [],
  };
  const liveState =
    !securityConfig.security.vigil && securityConfig.security.skillGuard === 'off'
      ? ({ trace: [], taintSources: [] } as const)
      : buildLiveTraceAndTaint({
          store: options.store,
          runId: run.id,
          cwd: session.cwd,
          roots: policy.roots,
          home: options.home,
          trusted,
          platform: options.tools.shellHost.platform,
          cacheKey: ctx,
        });
  const activePolicies = collectActiveSkillPolicies({
    activatedSkillNames: journal.state.activatedSkills.map((entry) => entry.name),
    skills: ctx.skills,
    settingsSkillPolicies: securityConfig.skillPolicies,
  });
  const vigilGuard = createRuntimeGuard({
    security: securityConfig.security,
    activePolicies,
    tracePolicies: securityConfig.tracePolicies,
    liveState,
    cwd: session.cwd,
    roots: policy.roots,
    home: options.home,
    permissionMode: session.permissionMode,
  });
  const interactive = isInteractiveRun(options.store, run);
  const computerUse = options.tools.computerUse;
  const rootSessionId = options.store.rootSessionId(session.id);
  const label = run.parentRunId === null ? 'Main agent' : `Subagent ${run.id.slice(0, 8)}`;
  const computerUseHost = computerUse?.hostForRun({ rootSessionId, runId: run.id, label });
  const runtimeGuard = async (guardInput: Parameters<typeof vigilGuard>[0]): Promise<RuntimeGuardVerdict> => {
    const base = await vigilGuard(guardInput);
    if (base.kind !== 'allow') return base;
    if (guardInput.tool.name === TRACE_ATTEST_TOOL_NAME) {
      const raw = isRecord(guardInput.input) ? guardInput.input : {};
      const action = typeof raw['action'] === 'string' ? raw['action'] : 'attest';
      const outPath = typeof raw['out'] === 'string' ? raw['out'].trim() : '';
      if (action === 'pubkey' || (action === 'attest' && outPath === '')) {
        return { kind: 'allow', overrideModeAsk: true };
      }
      return base;
    }
    if (guardInput.tool.name === SKILL_EVOLVE_TOOL_NAME) {
      const raw = isRecord(guardInput.input) ? guardInput.input : {};
      if (raw['dryRun'] === true) return { kind: 'allow', overrideModeAsk: true };
      const skillName = typeof raw['name'] === 'string' ? raw['name'] : 'skill';
      const scopeLabel = raw['user'] === true ? 'user (~/.momonga/skills)' : 'folder (.momonga/skills)';
      return { kind: 'ask', humanOnly: true, reason: `Saving Z3-verified skill "${skillName}" to ${scopeLabel} requires human approval` };
    }
    if (guardInput.tool.name === SESSION_FORK_TOOL_NAME) {
      const raw = isRecord(guardInput.input) ? guardInput.input : {};
      if (raw['dryRun'] === true) return { kind: 'allow', overrideModeAsk: true };
      return { kind: 'ask', humanOnly: true, reason: 'Creating a forked session requires human approval' };
    }
    if (guardInput.tool.name === WORKTREE_MANAGE_TOOL_NAME) {
      const raw = isRecord(guardInput.input) ? guardInput.input : {};
      const action = typeof raw['action'] === 'string' ? raw['action'] : 'list';
      if (action === 'list') return { kind: 'allow', overrideModeAsk: true };
      return { kind: 'ask', humanOnly: true, reason: `Git worktree ${action} requires human approval` };
    }
    if (guardInput.tool.name === SETTINGS_MANAGE_TOOL_NAME) {
      const raw = isRecord(guardInput.input) ? guardInput.input : {};
      const action = typeof raw['action'] === 'string' ? raw['action'] : 'get';
      if (action === 'get' || raw['dryRun'] === true) return { kind: 'allow', overrideModeAsk: true };
      if (session.permissionMode === 'plan') {
        return { kind: 'deny', source: 'mode', reason: `plan mode only allows read-only operations; SettingsManage "${action}" requires leaving plan mode (or set dryRun: true to preview).` };
      }
      if (!interactive || run.parentRunId !== null) {
        return { kind: 'deny', source: 'mode', reason: 'Modifying settings with SettingsManage requires an interactive root session so a person can approve the exact change.' };
      }
      if (options.diagnostics?.settingsGuard !== undefined) {
        const verdict = await options.diagnostics.settingsGuard(session, raw, ctx.control.signal);
        if (verdict.kind === 'deny') return { kind: 'deny', source: 'setting', reason: verdict.reason };
        return { kind: 'ask', humanOnly: true, reason: verdict.summary };
      }
      const key = typeof raw['key'] === 'string' ? raw['key'].trim() : '';
      const layer = typeof raw['layer'] === 'string' ? raw['layer'] : 'user';
      if (settingPathOf(key) === undefined || classifySettingKey(key) !== 'editable') {
        return { kind: 'deny', source: 'setting', reason: `"${key}" cannot be changed by an AI tool; only a person can change it with /config.` };
      }
      if (layer === 'project' && !trusted) return { kind: 'deny', source: 'setting', reason: 'This project folder is not trusted, so project settings cannot be written.' };
      if (layer !== 'user' && isUserOnlySettingKey(key)) return { kind: 'deny', source: 'setting', reason: `"${key}" is only honored in user settings; use layer "user".` };
      return { kind: 'ask', humanOnly: true, reason: `Changing setting "${key}" requires human approval.` };
    }
    if (guardInput.tool.name === BOT_MANAGE_TOOL_NAME) {
      const raw = isRecord(guardInput.input) ? guardInput.input : {};
      const action = typeof raw['action'] === 'string' ? raw['action'] : 'status';
      if (action === 'status' || action === 'inspect' || action === 'list_inbox' || raw['dryRun'] === true) {
        return { kind: 'allow', overrideModeAsk: true };
      }
      if (session.permissionMode === 'plan') {
        return { kind: 'deny', source: 'mode', reason: 'plan mode only allows read-only BotManage actions or dryRun: true.' };
      }
      return base;
    }
    if (guardInput.tool.name === FACTORY_MANAGE_TOOL_NAME) {
      const raw = isRecord(guardInput.input) ? guardInput.input : {};
      const action = typeof raw['action'] === 'string' ? raw['action'] : 'status';
      if (action === 'status' || action === 'list_items' || action === 'inspect_item' || raw['dryRun'] === true) {
        return { kind: 'allow', overrideModeAsk: true };
      }
      if (session.permissionMode === 'plan') {
        return { kind: 'deny', source: 'mode', reason: 'plan mode only allows read-only FactoryManage actions or dryRun: true.' };
      }
      return base;
    }
    if (guardInput.tool.name === MCP_INSPECT_TOOL_NAME) {
      const raw = isRecord(guardInput.input) ? guardInput.input : {};
      const action = typeof raw['action'] === 'string' ? raw['action'] : 'status';
      if (action === 'status') return { kind: 'allow', overrideModeAsk: true };
      const target = typeof raw['server'] === 'string' ? raw['server'] : 'matching MCP servers';
      return { kind: 'ask', humanOnly: true, reason: `Reaping ${target} requires human approval` };
    }
    if (guardInput.tool.name === AGENT_TOOL_NAME) {
      const raw = isRecord(guardInput.input) ? guardInput.input : {};
      if (raw['isolation'] === 'worktree') {
        const sub = typeof raw['subagent_type'] === 'string' ? raw['subagent_type'] : 'subagent';
        return { kind: 'ask', humanOnly: true, reason: `Spawning subagent "${sub}" in an isolated git worktree requires human approval` };
      }
      return base;
    }
    if (
      guardInput.tool.name !== COMPUTER_OBSERVE_TOOL_NAME &&
      guardInput.tool.name !== COMPUTER_ACT_TOOL_NAME &&
      guardInput.tool.name !== COMPUTER_VERIFY_TOOL_NAME
    ) {
      return base;
    }
    if (!interactive) {
      return { kind: 'deny', source: 'mode', reason: 'Computer Use requires an interactive session.' };
    }
    if (computerUse === undefined || !computerUse.isEnabled(rootSessionId)) {
      return { kind: 'deny', source: 'setting', reason: 'Computer Use is disabled. Enable it with /computer-use on.' };
    }
    const raw = isRecord(guardInput.input) ? guardInput.input : {};
    if (guardInput.tool.name === COMPUTER_VERIFY_TOOL_NAME) {
      const specPath = typeof raw['specPath'] === 'string' ? raw['specPath'] : 'spec';
      if (computerUse.isAppApproved(rootSessionId, 'GUI E2E spec')) {
        return { kind: 'allow', overrideModeAsk: true };
      }
      return { kind: 'ask', humanOnly: true, reason: `Running GUI E2E verification spec (${specPath}) requires permission` };
    }
    const appName =
      typeof raw['appName'] === 'string' && raw['appName'].trim() !== ''
        ? raw['appName'].trim()
        : typeof raw['windowId'] === 'number'
          ? `window ${raw['windowId']}`
          : 'desktop';
    if (guardInput.tool.name === COMPUTER_OBSERVE_TOOL_NAME) {
      const observeInput = raw as ComputerUseObserveInput;
      if (observeInput.mode === 'list_windows') return { kind: 'allow' };
      if (computerUse.isAppApproved(rootSessionId, appName)) return { kind: 'allow' };
      return { kind: 'ask', humanOnly: true, reason: `Inspecting ${appName} window requires permission` };
    }
    const actInput = raw as ComputerUseActInput;
    const assessment = classifyComputerActionRisk(actInput, appName);
    if (assessment.risk === 'high') {
      return { kind: 'ask', humanOnly: true, reason: `High-risk GUI action in ${appName}: ${assessment.reasons.join('; ')}` };
    }
    if (computerUse.isAppApproved(rootSessionId, appName)) {
      return { kind: 'allow', overrideModeAsk: true };
    }
    return { kind: 'ask', humanOnly: true, reason: `GUI action (${actInput.action}) in ${appName} requires permission` };
  };
  const lsp = options.tools.lspHost?.(session, policy.env, trusted);
  const sessionState = options.tools.sessionState(session);
  const planMode: PlanModeHost | undefined =
    run.parentRunId === null && ctx.delegation === undefined && interactive
      ? {
          currentMode: session.permissionMode,
          returnMode: sessionState.planReturnMode ?? 'manual',
          enter: async () => {
            const live = heldSessionOf(options.store, session.id);
            if (live.permissionMode === 'plan') return { previousMode: 'plan', changed: false };
            sessionState.planReturnMode = live.permissionMode;
            const res = options.store.setPermissionMode(session.id, 'plan');
            return { previousMode: live.permissionMode, changed: res.kind === 'ok' && res.changed };
          },
          exit: async (targetMode) => {
            const res = options.store.setPermissionMode(session.id, targetMode);
            delete sessionState.planReturnMode;
            return { mode: targetMode, changed: res.kind === 'ok' && res.changed };
          },
        }
      : undefined;
  let outcomes: CallOutcome[];
  try {
    outcomes = await options.tools.executor.runBatch({
      calls,
      toolSet: ctx.toolSet,
      limits: { bash, search, operations },
      ...(offered === undefined ? {} : { offered }),
      ...(ctx.delegation === undefined ? {} : { mandate: { supersededForms: SUPERSEDED_FORMS, coveredPrograms: COVERED_PROGRAMS }, hold: { blockers: blockersOf(ctx, calls) } }),
      fence: ctx.claim,
      runId: run.id,
      step,
      mode: session.permissionMode,
      rules,
      home: options.home,
      roots: policy.roots,
      readRoots: ctx.skills.readDirectories,
      tmpDir: policy.tmpDir,
      env: policy.env,
      session: sessionState,
      sandbox: held.sandbox,
      shell: held.shell,
      ...(held.powershell === undefined ? {} : { powershell: held.powershell }),
      sandboxPolicy: policy.sandboxPolicy,
      ...(policy.sandboxNetwork === undefined ? {} : { sandboxNetwork: policy.sandboxNetwork }),
      ripgrep: options.tools.ripgrepLocator(policy.env),
      workTreeObserver: options.tools.workTreeObserver(session, trusted, (await options.settings.verification(session, ctx.control.signal)).manifests),
      interactive,
      imageInput: ctx.capabilities.imageInput,
      ...(lsp === undefined ? {} : { lsp }),
      ...(planMode === undefined ? {} : { planMode }),
      ...(computerUseHost === undefined ? {} : { computerUse: computerUseHost }),
      windowShared: ctx.windowShared,
      deadlineAt: run.deadlineAt,
      signal: ctx.control.signal,
      ...(toolHooks === undefined ? {} : { hooks: toolHooks }),
      ...(classifier === undefined ? {} : { classifier }),
      ...(formatOutput === undefined ? {} : { formatOutput }),
      runtimeGuard,
      onNotice: ({ level, code, message }) => journal.append([{ type: 'notice', level, code, message }]),
      onHalt: (reason, hookEvent) => {
        halt.reason = reason;
        halt.hookEvent = hookEvent;
      },
      leaseLost: () => ctx.control.leaseLost() || ctx.control.shuttingDown(),
      onLeaseLost: ctx.control.noteLeaseLost,
      outputFit: ctx.outputFit,
      reconcileFit: ctx.reconcileFit,
      outlineFile: outlineSourceFile,
      ...(options.codeGraphOracle?.inspectPostWrite === undefined ? {} : { postWriteBlastRadius: options.codeGraphOracle.inspectPostWrite }),
      traceparentFor: (callId) => {
        const existing = spans.get(callId);
        if (existing !== undefined) return { traceparent: existing.traceparent };
        const toolName = journal.state.pendingCalls[callId]?.name;
        if (toolName === undefined) throw new Error(`unknown tool call ${callId}`);
        const span = ctx.tracer.startToolSpan(ctx.agentSpan, { runId: run.id, step, callId, toolName, toolType: 'function' });
        spans.set(callId, span);
        return { traceparent: span.traceparent };
      },
      onOutcome: (outcome) => {
        if (outcome.result.imagesEphemeral === true && outcome.result.images !== undefined && computerUse !== undefined) {
          computerUse.ephemeralImages.put(rootSessionId, outcome.callId, outcome.result.images);
          const { images: _ephemeral, imagesEphemeral: _flag, ...persistedResult } = outcome.result;
          const sanitized: ResultOutcome = { ...outcome, result: persistedResult };
          journal.append(outcomePayloads(sanitized, heldLinkOf(journal.state, outcome.callId)));
        } else {
          journal.append(outcomePayloads(outcome, heldLinkOf(journal.state, outcome.callId)));
        }
        if (outcome.result.toolsLoaded !== undefined) ctx.toolLoading?.rememberLoaded(outcome.result.toolsLoaded);
        recordToolContent(spans, calls, outcome);
        recordToolBackend(spans, outcome);
      },
      toolUnavailable: (toolKey) => toolRefusedInJournal(ctx, toolKey),
      onWarning: (message, toolKey) => journal.append([{ type: 'notice', level: 'warning', message, code: TOOL_VALIDATOR_FAILED_CODE, toolKey }]),
      onStarted: (callId, idemKey, basis) => {
        journal.append([{ type: 'tool.started', callId, idemKey, basis }]);
      },
      onUpdate: (callId, content) => {
        journal.append([{ type: 'tool.updated', callId, content }]);
      },
    });
  } catch (error) {
    for (const span of spans.values()) span.end(error);
    if (error instanceof PinnedOverflowError) {
      await ctx.terminals.finish('FAILED', { error: pinnedFailureFor(ctx, error) });
      return 'done';
    }
    throw error;
  }
  for (const span of spans.values()) span.end();
  if (ctx.control.leaseLost()) ctx.control.lost();
  if (ctx.control.shuttingDown()) return ctx.terminals.yieldLease();

  if (halt.hookEvent !== undefined) return haltRun(ctx, halt.hookEvent, halt.reason);

  const rejectedBefore = journal.state.rejectedCalls ?? [];
  const rejectedEarlier = (outcome: NeedsApprovalOutcome): boolean => rejectedBefore.includes(outcome.subjectDigest);
  const repeated = outcomes.filter((outcome): outcome is NeedsApprovalOutcome => outcome.kind === 'needs_approval' && rejectedEarlier(outcome));
  if (repeated.length > 0) {
    journal.append(repeated.map((outcome): RunEventPayload => ({ type: 'tool.completed', callId: outcome.callId, status: 'failed', output: REJECTED_AGAIN_OUTPUT })));
  }
  const asking = outcomes.filter((outcome): outcome is NeedsApprovalOutcome => outcome.kind === 'needs_approval' && !rejectedEarlier(outcome));
  const inputs = outcomes.filter((outcome): outcome is NeedsInputOutcome => outcome.kind === 'needs_input');
  if (ctx.delegation !== undefined && asking.length > 0) {
    await holdCalls(ctx, asking, late);
    asking.length = 0;
  } else if (!late && hasHeld(journal.state) && outcomes.length > 0 && outcomes.every(blockedByHeld)) {
    return quiesce(ctx);
  }
  if (asking.length > 0 || inputs.length > 0) {
    for (const outcome of asking) await requestApproval(ctx, outcome);
    for (const outcome of inputs) await requestInput(ctx, outcome);
    return ctx.terminals.yieldTo('WAITING_HUMAN');
  }
  const waiting = outcomes.filter((outcome): outcome is WaitingOutcome => outcome.kind === 'waiting');
  if (waiting.length === 0) return 'continue';
  return yieldForTools(ctx, waiting);
};

const sameAwait = (left: ToolAwait | undefined, right: ToolAwait): boolean => left !== undefined && canonicalJson(left) === canonicalJson(right);

const yieldForTools = async (ctx: ClaimContext, waiting: readonly WaitingOutcome[]): Promise<Flow> => {
  const fresh = waiting.filter((outcome) => !sameAwait(ctx.journal.state.pendingCalls[outcome.callId]?.awaiting, outcome.awaits));
  if (fresh.length > 0) {
    ctx.journal.append(
      fresh.map((outcome): RunEventPayload => ({
        type: 'tool.waiting',
        callId: outcome.callId,
        awaits: outcome.awaits,
        ...(outcome.wakeAt === undefined ? {} : { wakeAt: outcome.wakeAt }),
      })),
    );
  }
  const wakeAt = Math.min(ctx.run.deadlineAt, ...waiting.map((outcome) => outcome.wakeAt ?? ctx.run.deadlineAt));
  const runIds = waiting.flatMap((outcome) => (outcome.awaits.kind === 'run' ? [outcome.awaits.runId] : []));
  const jobIds = waiting.flatMap((outcome) => (outcome.awaits.kind === 'job' ? [outcome.awaits.jobId] : []));
  return ctx.terminals.yieldTo('WAITING_TOOL', wakeAt, { refundAttempt: true, awaits: { runIds, jobIds } });
};
