import { waitUntil } from '@momonga/foundation';
import type { OutboundNetwork } from '@momonga/foundation';
import { HOOK_STOPPED_CODE, STOP_HOOK_FEEDBACK_PREFIX, STOP_HOOK_MAX_CONTINUATIONS, USER_PROMPT_BLOCKED_CODE } from '@momonga/protocol';
import type { HookExecution, HooksSettings, RunEventPayload } from '@momonga/protocol';
import { hookRunModeOf, runSessionStart, runStop, runUserPromptSubmit, sandboxNetworkSettingOf, selectHookCommands } from '@momonga/tools';
import type { HookDeferral } from '@momonga/tools';
import type { HookRunContext } from '@momonga/tools';
import type { Session } from '@momonga/store';
import { hookCommandPolicyFor } from './hook-command-policy.ts';
import type { ToolPolicy } from '../ports.ts';
import type { ClaimContext, Flow } from './claim-context.ts';
import { heldSessionOf } from './known.ts';
import type { HeldSession } from './known.ts';
import { holdSandbox } from './held-sandbox.ts';
import type { CommandShell, Sandbox } from '@momonga/sandbox';
import { DEFAULT_CANCEL_POLL_MS } from './claim-control.ts';
import { eventFactsOf, rootOfRun, runHookIdentityOf, writeDeferral } from './client-hooks.ts';
import type { EventShell } from './client-hooks.ts';

export const HOOK_CONTEXT_PREFIX = 'hook context';

const hookCompleted = (execution: HookExecution): RunEventPayload => ({ type: 'hook.completed', ...execution });

const contextMessage = (event: string, parts: readonly string[]): RunEventPayload[] =>
  parts.length === 0 ? [] : [{ type: 'user.message', text: `[${event} ${HOOK_CONTEXT_PREFIX}]\n${parts.join('\n')}`, synthetic: 'hook_context' }];

const sessionOf = (ctx: ClaimContext): HeldSession => heldSessionOf(ctx.options.store, ctx.run.sessionId);

export type HookContextFacts = { child?: { rootSessionId: string; agent?: { id: string; type: string } }; outboundNetwork?: OutboundNetwork; announceStartWithRows?: true };

const namesHosts = (hooks: HooksSettings): boolean => Object.values(hooks).some((groups) => groups.some((group) => group.hooks.some((command) => command.hosts !== undefined)));

const childFactsOf = (ctx: ClaimContext): NonNullable<HookContextFacts['child']> => {
  const { root, agent } = runHookIdentityOf(ctx.options.store, ctx.run);
  return { rootSessionId: root.sessionId, ...(agent === undefined ? {} : { agent }) };
};

export const hookContextFactsFor = async (ctx: ClaimContext, hooks: HooksSettings): Promise<HookContextFacts> => {
  const child = isSubagentRun(ctx) ? { child: childFactsOf(ctx) } : {};
  if (!namesHosts(hooks)) return child;
  return { ...child, outboundNetwork: await ctx.options.hookOutboundNetwork(ctx.control.signal) };
};

const lastResponseIdOf = (ctx: ClaimContext): string => {
  const responded = ctx.options.store.readRunEventsOfTypes(ctx.run.id, ['model.responded']).at(-1);
  if (responded === undefined || responded.type !== 'model.responded' || responded.response.id === undefined) throw new Error(`run ${ctx.run.id} reached Stop with no model response`);
  return responded.response.id;
};

const deferralKeyOf = (ctx: ClaimContext, deferral: HookDeferral): string => {
  if (deferral.callId !== undefined) return deferral.callId;
  return deferral.event === 'Stop' ? lastResponseIdOf(ctx) : ctx.run.id;
};

export const hookRunContextFor = (
  ctx: ClaimContext,
  session: HeldSession,
  hooks: HooksSettings,
  policy: ToolPolicy,
  sandbox: Sandbox,
  shell: CommandShell,
  drainIdleMs: number,
  report: (execution: HookExecution) => void,
  facts: HookContextFacts,
): HookRunContext => {
  const { store } = ctx.options;
  const rootOf = () => rootOfRun(store, ctx.run);
  const { outboundNetwork } = facts;
  const shellAtEvent = (): EventShell => ({ cwd: ctx.options.tools.sessionState(session).cwd, permissionMode: session.permissionMode });
  return {
    hooks,
    drainIdleMs,
    sandbox,
    shell,
    sandboxPolicy: policy.sandboxPolicy,
    env: policy.env,
    shellHost: ctx.options.tools.shellHost,
    get cwd(): string {
      return shellAtEvent().cwd;
    },
    projectDir: session.cwd,
    tmpDir: policy.tmpDir,
    markerDir: ctx.options.tools.markerDir,
    ...(ctx.options.tools.owners === undefined ? {} : { owners: ctx.options.tools.owners }),
    ...(ctx.options.tools.lockCapability === undefined ? {} : { lockCapability: ctx.options.tools.lockCapability }),
    inspector: ctx.options.tools.inspector,
    runId: ctx.run.id,
    session: { id: facts.child === undefined ? session.id : facts.child.rootSessionId, permissionMode: session.permissionMode },
    ...(facts.child?.agent === undefined ? {} : { agent: facts.child.agent }),
    sandboxNetwork: sandboxNetworkSettingOf(policy),
    get outboundNetwork(): OutboundNetwork {
      if (outboundNetwork === undefined) throw new Error('the outbound network of hooks is read only for a hook that names hosts');
      return outboundNetwork;
    },
    eventFacts: () => eventFactsOf(store, ctx.run, rootOf()),
    defer: async (deferral) =>
      writeDeferral(
        store,
        { run: ctx.run, root: rootOf(), shell: shellAtEvent(), key: deferralKeyOf(ctx, deferral), announceStart: facts.announceStartWithRows === true && deferral.event === 'SessionStart', append: (payloads) => ctx.journal.append(payloads) },
        deferral,
      ),
    clock: ctx.options.clock,
    signal: ctx.control.signal,
    deadlineAt: ctx.run.deadlineAt,
    started: (start) => ctx.journal.append([{ type: 'hook.started', ...start }]),
    report,
  };
};

type LifecycleHooks = { context: HookRunContext; executions: HookExecution[]; session: HeldSession };

export type SessionCommands = { session: HeldSession; policy: ToolPolicy; sandbox: Sandbox; shell: CommandShell };

export const withSessionCommands = async <T>(ctx: ClaimContext, work: (commands: SessionCommands) => Promise<T>): Promise<T> => {
  const held = await holdSandbox(ctx.options.tools.sandboxes, ctx.env, ctx.control.signal);
  try {
    const session = sessionOf(ctx);
    const policy = await hookCommandPolicyFor(ctx.options, session, { env: ctx.env, readableDirectories: ctx.skills.readDirectories, ruleEnforcement: held.ruleEnforcement, signal: ctx.control.signal });
    return await work({ session, policy, sandbox: held.sandbox, shell: await held.shell() });
  } finally {
    held.done();
  }
};

const withLifecycleHooks = <T>(ctx: ClaimContext, hooks: HooksSettings, work: (lifecycle: LifecycleHooks) => Promise<T>, announceStartWithRows = false): Promise<T> =>
  withSessionCommands(ctx, async ({ session, policy, sandbox, shell }) => {
    const executions: HookExecution[] = [];
    const { bash } = await ctx.options.settings.tools(session, ctx.control.signal);
    const facts = { ...(await hookContextFactsFor(ctx, hooks)), ...(announceStartWithRows ? { announceStartWithRows: true as const } : {}) };
    return work({ context: hookRunContextFor(ctx, session, hooks, policy, sandbox, shell, bash.drainIdleMs, (execution) => executions.push(execution), facts), executions, session });
  });

const alreadyRan = (ctx: ClaimContext, event: HookExecution['hookEvent']): boolean => (ctx.journal.state.hookCompletions[event] ?? 0) > 0;

export const haltRun = (ctx: ClaimContext, event: string, reason: string | undefined): Promise<Flow> => {
  const message = reason === undefined || reason === '' ? `a ${event} hook stopped the run` : reason;
  ctx.journal.append([{ type: 'notice', level: 'warning', message: `Stopped by a ${event} hook: ${message}`, code: 'hook_stopped' }]);
  return ctx.terminals.finish('FAILED', { error: { code: HOOK_STOPPED_CODE, message } });
};

const isSubagentRun = (ctx: ClaimContext): boolean => ctx.run.parentRunId !== null;

type StartRowWait = 'reached' | 'deadline';

export type HeldFactsContext = Pick<ClaimContext, 'options' | 'run' | 'claim' | 'control' | 'terminals' | 'journal'>;

const waitForStartRows = async (ctx: HeldFactsContext, sessionId: string): Promise<StartRowWait> => {
  const { store, clock, timers } = ctx.options;
  const timing = { now: () => clock.now(), monotonicMs: () => timers.monotonicMs(), setTimeout: timers.setTimeout.bind(timers), clearTimeout: timers.clearTimeout.bind(timers) };
  const deadline = timers.monotonicMs() + (ctx.run.deadlineAt - clock.now());
  const reached = async (): Promise<true | undefined> => (store.sessionFacts.startPending(sessionId) ? undefined : true);
  const waited = await waitUntil(timing, reached, { intervalMs: ctx.options.cancelPollMs ?? DEFAULT_CANCEL_POLL_MS, deadline, signal: ctx.control.signal });
  if (waited.kind === 'aborted') ctx.control.signal.throwIfAborted();
  return waited.kind === 'found' ? 'reached' : 'deadline';
};

const takeHeldStartOutcomes = async (ctx: ClaimContext): Promise<Flow> => {
  const taken = await ctx.options.store.sessionFacts.takeStartOutcomes(ctx.claim);
  if (taken.kind === 'lease_lost') return ctx.control.lost();
  if (taken.outcomes.length === 0) return 'continue';
  ctx.journal.sync();
  if (taken.outcomes.some((outcome) => outcome.halt !== undefined)) return 'done';
  const contexts = taken.outcomes.flatMap((outcome) => (outcome.context === undefined ? [] : contextMessage('SessionStart', [outcome.context])));
  if (contexts.length > 0) ctx.journal.append(contexts);
  return 'continue';
};

const hasCalledModel = (ctx: ClaimContext): boolean => ctx.options.store.readRunEventsOfTypes(ctx.run.id, ['model.requested']).length > 0;

export const runStartHooks = async (ctx: ClaimContext): Promise<Flow> => {
  if (isSubagentRun(ctx)) return 'continue';
  const session = sessionOf(ctx);
  const calledModel = hasCalledModel(ctx);
  if (!calledModel) {
    if ((await waitForStartRows(ctx, session.id)) === 'deadline') return ctx.terminals.finish('STOPPED', { stopReason: 'timeout' });
    if ((await takeHeldStartOutcomes(ctx)) === 'done') return 'done';
  }
  const hooks = await ctx.options.settings.hooks(session, ctx.control.signal);
  const announced = ctx.options.store.getSession(session.id)?.startAnnounced === true;
  const startItems = ctx.run.ordinal === 1 && !announced ? selectHookCommands(hooks, 'SessionStart', 'startup') : [];
  const startAwaited = startItems.some((command) => hookRunModeOf(command) === 'awaited');
  const wantsSessionStart = startItems.length > 0 && !alreadyRan(ctx, 'SessionStart');
  const promptItems = selectHookCommands(hooks, 'UserPromptSubmit', undefined);
  const wantsPrompt = promptItems.length > 0 && !alreadyRan(ctx, 'UserPromptSubmit');
  if (!wantsSessionStart && !wantsPrompt) return 'continue';
  return withLifecycleHooks(
    ctx,
    hooks,
    async (lifecycle) => {
      if (wantsSessionStart) {
        const started = await runSessionStart(lifecycle.context, 'startup');
        const records = [...lifecycle.executions.splice(0).map(hookCompleted), ...contextMessage('SessionStart', started.context)];
        if (startAwaited) ctx.journal.append(records, { announceStart: true });
        if (started.halt !== undefined) return haltRun(ctx, 'SessionStart', started.halt.reason);
      }
      if (wantsPrompt) {
        const [first] = ctx.options.store.readRunEvents(ctx.run.id, 0, 1);
        if (first === undefined || first.type !== 'user.message') throw new Error(`run ${ctx.run.id} does not start with a user message`);
        const result = await runUserPromptSubmit(lifecycle.context, first.text);
        ctx.journal.append([...lifecycle.executions.splice(0).map(hookCompleted), ...(result.blocked === undefined ? contextMessage('UserPromptSubmit', result.context) : [])]);
        if (result.blocked !== undefined) return ctx.terminals.finish('FAILED', { error: { code: USER_PROMPT_BLOCKED_CODE, message: result.blocked } });
      }
      return 'continue';
    },
    wantsSessionStart && !startAwaited,
  );
};

export const takePendingContext = async (ctx: ClaimContext): Promise<void> => {
  const taken = await ctx.options.store.sessionFacts.takePendingContext(ctx.claim);
  if (taken.kind === 'lease_lost') ctx.control.lost();
  const messages = taken.items.flatMap((item) => contextMessage(item.event, [item.text]));
  if (messages.length > 0) ctx.journal.append(messages);
};

export const runStopHooks = async (ctx: ClaimContext): Promise<'continue' | 'allow'> => {
  if (isSubagentRun(ctx)) return 'allow';
  const session = sessionOf(ctx);
  const hooks = await ctx.options.settings.hooks(session, ctx.control.signal);
  if (selectHookCommands(hooks, 'Stop', undefined).length === 0 || ctx.journal.state.stopHookRanSinceResponse) return 'allow';
  const continuations = ctx.journal.state.stopHookContinuations;
  if (continuations >= STOP_HOOK_MAX_CONTINUATIONS) {
    ctx.journal.append([
      { type: 'notice', level: 'warning', message: `Stop hooks asked the agent to continue ${STOP_HOOK_MAX_CONTINUATIONS} times; the run stops now.`, code: 'stop_hook_continuations_exhausted' },
    ]);
    return 'allow';
  }
  return withLifecycleHooks(ctx, hooks, async (lifecycle) => {
  const result = await runStop(lifecycle.context, continuations > 0);
  if (result.halt !== undefined) {
    ctx.journal.append([
      ...lifecycle.executions.map(hookCompleted),
      { type: 'notice', level: 'info', message: `A Stop hook ended the run: ${result.halt.reason ?? 'no reason given'}`, code: 'stop_hook_ended_run' },
    ]);
    return 'allow';
  }
  const feedback: RunEventPayload[] = result.continueWith === undefined ? [] : [{ type: 'user.message', text: `${STOP_HOOK_FEEDBACK_PREFIX}${result.continueWith}`, synthetic: 'stop_hook' }];
  ctx.journal.append([...lifecycle.executions.map(hookCompleted), ...feedback]);
  return result.continueWith === undefined ? 'allow' : 'continue';
  });
};

export const takeHeldFactsWithoutActing = async (ctx: HeldFactsContext): Promise<'continue' | 'stopped'> => {
  if (ctx.options.store.readRunEventsOfTypes(ctx.run.id, ['model.requested']).length === 0) {
    if ((await waitForStartRows(ctx, ctx.run.sessionId)) === 'deadline') {
      await ctx.terminals.finish('STOPPED', { stopReason: 'timeout' });
      return 'stopped';
    }
    const started = await ctx.options.store.sessionFacts.takeStartOutcomes(ctx.claim, { applyHalt: false });
    if (started.kind === 'lease_lost') return ctx.control.lost();
    if (started.outcomes.length > 0) ctx.journal.sync();
  }
  const pending = await ctx.options.store.sessionFacts.takePendingContext(ctx.claim);
  if (pending.kind === 'lease_lost') return ctx.control.lost();
  return 'continue';
};
