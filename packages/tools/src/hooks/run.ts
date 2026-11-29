import path from 'node:path';
import { HOOK_BLOCKING_EXIT_CODE, hookMatcherMatches, hookTimeoutMs, HOOK_MATCHER_EVENTS } from '@momonga/protocol';
import type { HookCommand, HookEvent, HookExecution, HookRunMode, HookStart, HooksSettings, PermissionMode } from '@momonga/protocol';
import { HOOK_FOLDER_ENV, TOOL_ENVIRONMENT_MARKER_ENV, canonicalJson, sha256Hex } from '@momonga/foundation';
import type { Clock, OutboundNetwork, ProcessGroupPort, ProcessInspector, SandboxNetworkSetting } from '@momonga/foundation';
import type { CommandShell, Sandbox, SandboxPolicy } from '@momonga/sandbox';
import type { ShellHost } from '../builtins/shell.ts';
import { openGrantedNetwork } from '../builtins/network-egress.ts';
import type { GrantedNetwork } from '../builtins/network-egress.ts';
import type { MarkerOwners } from '../marker-owners.ts';
import { callNetworkOf } from '../network-scope.ts';
import { withNetwork } from '../read-only-call.ts';
import { runSandboxedCommand } from '../sandboxed-command.ts';
import { parseHookOutput } from './output.ts';
import type { ParsedHookOutput } from './output.ts';

const BLOCKING_EVENTS: ReadonlySet<HookEvent> = new Set(['PreToolUse', 'UserPromptSubmit', 'Stop']);

export type HookEventFacts = { stdin: Readonly<Record<string, unknown>>; values: Readonly<Record<string, string>> | undefined; eventId: string };

export type HookDeferral = { event: HookEvent; commands: HookCommand[]; payload: Record<string, unknown>; callId?: string; eventId: string };

export type HookStdinBase = { sessionId: string; cwd: string; projectDir: string; permissionMode: PermissionMode; agent?: { id: string; type: string } };

export type HookRunContext = {
  hooks: HooksSettings;
  sandbox: Sandbox;
  shell: CommandShell;
  sandboxPolicy: SandboxPolicy;
  env: Readonly<Record<string, string>>;
  shellHost: ShellHost;
  cwd: string;
  projectDir: string;
  tmpDir?: string;
  markerDir: string;
  inspector: ProcessInspector;
  groupPort?: ProcessGroupPort;
  owners?: MarkerOwners;
  runId: string;
  session: { id: string; permissionMode: PermissionMode };
  agent?: { id: string; type: string };
  sandboxNetwork: SandboxNetworkSetting;
  outboundNetwork: OutboundNetwork;
  eventFacts(): HookEventFacts;
  defer(deferral: HookDeferral): Promise<void>;
  clock: Clock;
  signal: AbortSignal;
  deadlineAt: number;
  drainIdleMs: number;
  started(start: HookStart): void;
  report(execution: HookExecution): void;
};

export type HookReply = { execution: HookExecution; output: ParsedHookOutput | undefined; stderr: string };

export const hookRunModeOf = (command: HookCommand): HookRunMode => (command.asyncRewake === true ? 'rewake' : command.async === true ? 'async' : 'awaited');

export const sameHookKey = (command: HookCommand): string => canonicalJson([command.command, hookRunModeOf(command)]);

export const selectHookCommands = (hooks: HooksSettings, event: HookEvent, matchValue: string | undefined): HookCommand[] => {
  const matcherApplies = HOOK_MATCHER_EVENTS.includes(event);
  const selected: HookCommand[] = [];
  const keys = new Set<string>();
  for (const group of hooks[event] ?? []) {
    if (matcherApplies && matchValue !== undefined && !hookMatcherMatches(group.matcher, matchValue)) continue;
    for (const command of group.hooks) {
      const key = sameHookKey(command);
      if (keys.has(key)) continue;
      keys.add(key);
      selected.push(command);
    }
  }
  return selected;
};

export const hookStdinOf = (base: HookStdinBase, event: HookEvent, extra: Readonly<Record<string, unknown>>): Record<string, unknown> => ({
  session_id: base.sessionId,
  cwd: base.cwd,
  project_dir: base.projectDir,
  permission_mode: base.permissionMode,
  hook_event_name: event,
  ...(base.agent === undefined ? {} : { agent_id: base.agent.id, agent_type: base.agent.type }),
  ...extra,
});

export const hookEventIdStdinOf = (eventId: string | null): Record<string, string> => (eventId === null ? {} : { event_id: eventId });

export const hookEnvOf = (env: Readonly<Record<string, string>>, keepEnv: readonly string[] | undefined, values: Readonly<Record<string, string>> | undefined): Record<string, string> => {
  const composed: Record<string, string> = { ...env };
  for (const name of keepEnv ?? []) {
    delete composed[name];
    const value = values?.[name];
    if (value !== undefined) composed[name] = value;
  }
  if (keepEnv !== undefined) composed[TOOL_ENVIRONMENT_MARKER_ENV] = '1';
  return composed;
};

const firstLine = (text: string): string => text.trim().split('\n')[0] ?? '';

export type HookCommandEnding =
  | { kind: 'exited'; exitCode: number; stdout: string; stderr: string }
  | { kind: 'signaled'; signal: string }
  | { kind: 'timed_out' }
  | { kind: 'cancelled' }
  | { kind: 'spawn_error'; message: string };

export type HookExecutionInput = {
  event: HookEvent;
  command: string;
  callId?: string;
  mode?: HookRunMode;
  ending: HookCommandEnding;
  timeoutMs: number;
  exitTwoBlocks: boolean;
  notices: readonly string[];
  durationMs: number;
};

export type HookExecutionResult = { execution: HookExecution; output: ParsedHookOutput | undefined };

export const hookExecutionOf = (input: HookExecutionInput): HookExecutionResult => {
  const { event, ending } = input;
  const built = (fields: Omit<HookExecution, 'hookEvent' | 'command' | 'mode' | 'callId' | 'durationMs'>, output?: ParsedHookOutput): HookExecutionResult => {
    const lines = [fields.systemMessage, ...input.notices].filter((line): line is string => line !== undefined);
    return {
      execution: {
        hookEvent: event,
        command: input.command,
        ...(input.mode === undefined ? {} : { mode: input.mode }),
        ...(input.callId === undefined ? {} : { callId: input.callId }),
        ...fields,
        ...(lines.length === 0 ? {} : { systemMessage: lines.join('\n') }),
        durationMs: input.durationMs,
      },
      output,
    };
  };
  switch (ending.kind) {
    case 'spawn_error':
      return built({ outcome: 'error', message: `the hook could not start: ${ending.message}` });
    case 'timed_out':
      return built({ outcome: 'timed_out', message: `the hook exceeded its ${input.timeoutMs / 1000} s timeout` });
    case 'cancelled':
      return built({ outcome: 'cancelled' });
    case 'signaled':
      return built({ outcome: 'error', message: `the hook was terminated by ${ending.signal}` });
    case 'exited':
      break;
  }
  const { exitCode, stdout, stderr } = ending;
  if (exitCode === HOOK_BLOCKING_EXIT_CODE) {
    const message = stderr.trim();
    if (input.exitTwoBlocks && BLOCKING_EVENTS.has(event)) return built({ outcome: 'blocked', exitCode, decision: event === 'PreToolUse' ? 'deny' : 'block', message });
    return built({ outcome: 'error', exitCode, message });
  }
  if (exitCode !== 0) {
    const reported = firstLine(stderr);
    return built({ outcome: 'error', exitCode, message: reported === '' ? `the hook exited with code ${exitCode}` : reported });
  }
  const parsed = parseHookOutput(event, stdout);
  if (!parsed.ok) return built({ outcome: 'error', exitCode, message: parsed.message });
  const output = parsed.value;
  return built(
    {
      outcome: 'success',
      exitCode,
      ...(output.decision === undefined ? {} : { decision: output.decision }),
      ...(output.reason === undefined ? {} : { message: output.reason }),
      ...(output.systemMessage === undefined ? {} : { systemMessage: output.systemMessage }),
      ...(output.updatedInput === undefined ? {} : { updatedInput: output.updatedInput }),
      ...(output.halt === undefined ? {} : { halted: true as const }),
      ...(output.halt?.reason === undefined ? {} : { stopReason: output.halt.reason }),
    },
    output,
  );
};

const executeHook = async (
  ctx: HookRunContext,
  event: HookEvent,
  command: HookCommand,
  payload: Record<string, unknown>,
  facts: HookEventFacts,
  callId: string | undefined,
): Promise<HookReply> => {
  const started = ctx.clock.now();
  const base = { hookEvent: event, command: command.command, ...(callId === undefined ? {} : { callId }) } as const;
  let refusals: string[] = [];
  const finish = (execution: Omit<HookExecution, 'hookEvent' | 'command' | 'durationMs' | 'callId'>): HookReply => ({
    execution: { ...base, ...execution, durationMs: Math.max(0, ctx.clock.now() - started) },
    output: undefined,
    stderr: '',
  });
  const timeoutMs = Math.min(hookTimeoutMs(event, command), ctx.deadlineAt - started);
  if (ctx.signal.aborted) return finish({ outcome: 'cancelled' });
  if (timeoutMs <= 0) return finish({ outcome: 'timed_out', message: 'the run deadline passed before the hook could start' });

  const cwd = ctx.cwd;
  const stdin = JSON.stringify(
    hookStdinOf(
      { sessionId: ctx.session.id, cwd, projectDir: ctx.projectDir, permissionMode: ctx.session.permissionMode, ...(ctx.agent === undefined ? {} : { agent: ctx.agent }) },
      event,
      { ...facts.stdin, ...hookEventIdStdinOf(facts.eventId), ...payload },
    ),
  );
  const env = { ...hookEnvOf(ctx.env, command.keepEnv, facts.values), [HOOK_FOLDER_ENV]: ctx.projectDir };
  let granted: GrantedNetwork = { sandboxPolicy: ctx.sandboxPolicy, env, settle: async () => [] };
  if (command.hosts !== undefined) {
    const requested = { kind: 'hosts', hosts: command.hosts } as const;
    const admission = callNetworkOf({ requested, granted: requested, sandbox: ctx.sandbox.kind, unkeptHosts: ctx.sandboxNetwork });
    if (admission.kind === 'refused') return finish({ outcome: 'error', message: admission.reason });
    granted = await openGrantedNetwork({ network: admission.scope, outboundNetwork: ctx.outboundNetwork, sandboxPolicy: withNetwork(ctx.sandboxPolicy, admission.sandboxNetwork), env });
  }
  let result: Awaited<ReturnType<typeof runSandboxedCommand>>;
  try {
    result = await runSandboxedCommand({
      command: command.command,
      shell: ctx.shell,
      sandbox: ctx.sandbox,
      sandboxPolicy: granted.sandboxPolicy,
      env: granted.env,
      shellHost: ctx.shellHost,
      cwd,
      markerFile: path.join(ctx.markerDir, `hook-${sha256Hex(canonicalJson([ctx.runId, event, callId ?? null, command.command]))}`),
      clock: ctx.clock,
      signal: ctx.signal,
      timeoutMs,
      drainIdleMs: ctx.drainIdleMs,
      stdin,
      ...(ctx.tmpDir === undefined ? {} : { tmpDir: ctx.tmpDir }),
      inspector: ctx.inspector,
      ...(ctx.groupPort === undefined ? {} : { groupPort: ctx.groupPort }),
      ...(ctx.owners === undefined ? {} : { owners: ctx.owners }),
    });
  } finally {
    refusals = await granted.settle();
  }
  const { execution, output } = hookExecutionOf({
    event,
    command: command.command,
    ...(callId === undefined ? {} : { callId }),
    ending: result,
    timeoutMs,
    exitTwoBlocks: true,
    notices: [...(result.kind === 'spawn_error' || result.groupNotice === undefined ? [] : [result.groupNotice]), ...refusals],
    durationMs: Math.max(0, ctx.clock.now() - started),
  });
  return { execution, output, stderr: result.kind === 'spawn_error' ? '' : result.stderr };
};

export const runHooks = async (
  ctx: HookRunContext,
  event: HookEvent,
  matchValue: string | undefined,
  payload: Record<string, unknown>,
  callId?: string,
): Promise<HookReply[]> => {
  const selected = selectHookCommands(ctx.hooks, event, matchValue);
  if (selected.length === 0) return [];
  const facts = ctx.eventFacts();
  const deferred = selected.filter((command) => hookRunModeOf(command) !== 'awaited');
  if (deferred.length > 0) await ctx.defer({ event, commands: deferred, payload, ...(callId === undefined ? {} : { callId }), eventId: facts.eventId });
  const commands = selected.filter((command) => hookRunModeOf(command) === 'awaited');
  const replies = await Promise.all(
    commands.map((command) => {
      ctx.started({ event, command: command.command, ...(callId === undefined ? {} : { callId }) });
      return executeHook(ctx, event, command, payload, facts, callId);
    }),
  );
  for (const reply of replies) ctx.report(reply.execution);
  return replies;
};
