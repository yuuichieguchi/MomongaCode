import { isUserQuestionServer } from './user-question.ts';

export const HOOK_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'UserPromptSubmit',
  'Stop',
  'StopFailure',
  'StopCancelled',
  'SubagentStart',
  'SubagentStop',
  'SessionStart',
  'SessionEnd',
  'Notification',
] as const;

export type HookEvent = (typeof HOOK_EVENTS)[number];

export const HOOK_MATCH_TARGETS: Readonly<Record<HookEvent, string | undefined>> = {
  PreToolUse: 'tool_name',
  PostToolUse: 'tool_name',
  PostToolUseFailure: 'tool_name',
  PermissionRequest: 'tool_name',
  UserPromptSubmit: undefined,
  Stop: undefined,
  StopFailure: 'reason',
  StopCancelled: 'reason',
  SubagentStart: 'agent_type',
  SubagentStop: 'agent_type',
  SessionStart: 'source',
  SessionEnd: 'reason',
  Notification: 'notification_type',
};

export const HOOK_RUN_MODES = ['awaited', 'async', 'rewake'] as const;

export type HookRunMode = (typeof HOOK_RUN_MODES)[number];

export const HOOK_COMMAND_TYPE = 'command' as const;

export const HOOK_BLOCKING_EXIT_CODE = 2;

export const HOOK_DEFAULT_TIMEOUT_SECONDS: { readonly default: number } & Readonly<Partial<Record<HookEvent, number>>> = { default: 600, UserPromptSubmit: 30 };

export const hookTimeoutSecondsOf = (event: HookEvent, value?: number): number => value ?? HOOK_DEFAULT_TIMEOUT_SECONDS[event] ?? HOOK_DEFAULT_TIMEOUT_SECONDS.default;

export const STOP_HOOK_MAX_CONTINUATIONS = 8;

export const STOP_HOOK_FEEDBACK_PREFIX = '[Stop hook feedback]\n';

export type HookCommand = { type: typeof HOOK_COMMAND_TYPE; command: string; timeout?: number; hosts?: string[]; keepEnv?: string[]; async?: true; asyncRewake?: true };

export type HookMatcherGroup = { matcher?: string; hooks: HookCommand[] };

export type HooksSettings = Partial<Record<HookEvent, HookMatcherGroup[]>>;

export const HOOK_OUTCOMES = ['success', 'blocked', 'error', 'timed_out', 'cancelled'] as const;

export type HookOutcome = (typeof HOOK_OUTCOMES)[number];

export const HOOK_PRE_TOOL_DECISIONS = ['allow', 'ask', 'deny'] as const;

export type HookPreToolDecision = (typeof HOOK_PRE_TOOL_DECISIONS)[number];

export type HookStart = { event: HookEvent; command: string; callId?: string };

export type HookExecution = {
  hookEvent: HookEvent;
  command: string;
  mode?: HookRunMode;
  outcome: HookOutcome;
  exitCode?: number;
  callId?: string;
  decision?: HookPreToolDecision | 'block';
  message?: string;
  systemMessage?: string;
  updatedInput?: Record<string, unknown>;
  stopReason?: string;
  halted?: true;
  durationMs: number;
};

export const hookTimeoutMs = (event: HookEvent, command: { timeout?: number }): number =>
  hookTimeoutSecondsOf(event, command.timeout) * 1000;

const LITERAL_MATCHER = /^[A-Za-z0-9_|]+$/;

export const hookMatcherError = (matcher: string): string | undefined => {
  if (matcher === '' || matcher === '*' || LITERAL_MATCHER.test(matcher)) return undefined;
  try {
    new RegExp(matcher);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

export const hookMatcherMatches = (matcher: string | undefined, value: string): boolean => {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  if (LITERAL_MATCHER.test(matcher)) return matcher.split('|').includes(value);
  return new RegExp(matcher).test(value);
};

export const HOOK_MATCHER_EVENTS: readonly HookEvent[] = HOOK_EVENTS.filter((event) => HOOK_MATCH_TARGETS[event] !== undefined);

export type HookWait =
  | { readonly kind: 'permission'; readonly toolName: string }
  | { readonly kind: 'unknown_effect'; readonly toolName: string; readonly others: number }
  | { readonly kind: 'elicitation'; readonly server: string; readonly url: boolean };

export type HookNotification = { readonly notification_type: 'permission_prompt' | 'elicitation_dialog' | 'elicitation_url_dialog'; readonly message: string };

export const hookNotificationOf = (wait: HookWait): HookNotification => {
  switch (wait.kind) {
    case 'permission':
      return { notification_type: 'permission_prompt', message: `MomongaCode needs your permission to use ${wait.toolName}` };
    case 'unknown_effect':
      return { notification_type: 'permission_prompt', message: `MomongaCode needs your permission to continue ${wait.toolName}${wait.others === 0 ? '' : ` and ${wait.others} more`}` };
    case 'elicitation':
      return {
        notification_type: wait.url ? 'elicitation_url_dialog' : 'elicitation_dialog',
        message: isUserQuestionServer(wait.server) ? 'MomongaCode is waiting for your answer' : `MomongaCode is waiting for your input for ${wait.server}`,
      };
  }
};

export const hookWakeText = (ending: { readonly command: string; readonly stdout: string; readonly stderr: string }): string => {
  const stderr = ending.stderr.trim();
  return `Hook "${ending.command}" woke the session:\n${stderr === '' ? ending.stdout.trim() : stderr}`;
};

export type HookDisplay = 'line' | 'failure' | 'none';

export const hookDisplayOf = (record: { readonly mode?: HookRunMode; readonly outcome: HookOutcome; readonly exitCode?: number }): HookDisplay => {
  if (record.mode === undefined || record.mode === 'awaited') return 'line';
  if (record.outcome === 'cancelled' || record.outcome === 'success') return 'none';
  return 'failure';
};

export const permissionRequestDeniedText = (message: string | undefined): string =>
  `A PermissionRequest hook rejected this call, so it was not run.${message === undefined ? '' : `\n${message}`}`;

export const HOOK_STOPPED_CODE = 'hook_stopped';

export const USER_PROMPT_BLOCKED_CODE = 'user_prompt_blocked';
