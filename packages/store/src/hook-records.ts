import { HOOK_EVENTS, HOOK_OUTCOMES, HOOK_PRE_TOOL_DECISIONS, HOOK_RUN_MODES } from '@momonga/protocol';
import type { HookExecution } from '@momonga/protocol';
import { UNKNOWN_VALUE, corrupt, isRecord, storedOneOf } from './rows.ts';
import type { DecodeContext } from './decode-context.ts';

const DECISIONS = [...HOOK_PRE_TOOL_DECISIONS, 'block'] as const;

const NOTICE_LEVELS = ['info', 'warning', 'error'] as const;

const storedStringOf = <T extends string>(context: DecodeContext, table: string, identity: string, key: string, allowed: readonly T[], value: unknown) => {
  if (typeof value !== 'string') throw corrupt(table, identity, `the hook record ${key} must be a string`);
  return storedOneOf(context, table, identity, key, allowed, value);
};

const optionalString = (table: string, identity: string, record: Record<string, unknown>, key: string): { [key: string]: string } => {
  const value = record[key];
  if (value === undefined) return {};
  if (typeof value !== 'string') throw corrupt(table, identity, `the hook record ${key} must be a string`);
  return { [key]: value };
};

export const storedHookExecutionOf = (context: DecodeContext, table: string, identity: string, value: unknown): HookExecution | typeof UNKNOWN_VALUE => {
  if (!isRecord(value)) throw corrupt(table, identity, 'a hook record must be an object');
  const { hookEvent, command, outcome, durationMs, mode, exitCode, decision, updatedInput, halted } = value;
  if (typeof command !== 'string') throw corrupt(table, identity, 'a hook record must hold its command');
  if (typeof durationMs !== 'number') throw corrupt(table, identity, 'a hook record must hold its duration');
  if (exitCode !== undefined && !Number.isInteger(exitCode)) throw corrupt(table, identity, 'the hook record exitCode must be an integer');
  if (updatedInput !== undefined && !isRecord(updatedInput)) throw corrupt(table, identity, 'the hook record updatedInput must be an object');
  if (halted !== undefined && halted !== true) throw corrupt(table, identity, 'the hook record halted must be true');
  const storedEvent = storedStringOf(context, table, identity, 'hookEvent', HOOK_EVENTS, hookEvent);
  const storedMode = mode === undefined ? undefined : storedStringOf(context, table, identity, 'mode', HOOK_RUN_MODES, mode);
  const storedOutcome = storedStringOf(context, table, identity, 'outcome', HOOK_OUTCOMES, outcome);
  const storedDecision = decision === undefined ? undefined : storedStringOf(context, table, identity, 'decision', DECISIONS, decision);
  if (storedEvent === UNKNOWN_VALUE || storedMode === UNKNOWN_VALUE || storedOutcome === UNKNOWN_VALUE || storedDecision === UNKNOWN_VALUE) return UNKNOWN_VALUE;
  return {
    hookEvent: storedEvent,
    command,
    ...(storedMode === undefined ? {} : { mode: storedMode }),
    outcome: storedOutcome,
    ...(typeof exitCode === 'number' ? { exitCode } : {}),
    ...optionalString(table, identity, value, 'callId'),
    ...(storedDecision === undefined ? {} : { decision: storedDecision }),
    ...optionalString(table, identity, value, 'message'),
    ...optionalString(table, identity, value, 'systemMessage'),
    ...(isRecord(updatedInput) ? { updatedInput } : {}),
    ...optionalString(table, identity, value, 'stopReason'),
    ...(halted === true ? { halted } : {}),
    durationMs,
  };
};

export const storedNoticeOf = (
  context: DecodeContext,
  table: string,
  identity: string,
  value: Record<string, unknown>,
): { level: (typeof NOTICE_LEVELS)[number]; message: string; code?: string } | typeof UNKNOWN_VALUE => {
  const { level, message, code } = value;
  if (typeof message !== 'string') throw corrupt(table, identity, 'a notice must hold its message');
  if (typeof level !== 'string') throw corrupt(table, identity, 'a notice must hold its level');
  if (code !== undefined && typeof code !== 'string') throw corrupt(table, identity, 'the code of a notice must be a string or omitted');
  const storedLevel = storedOneOf(context, table, identity, 'level', NOTICE_LEVELS, level);
  return storedLevel === UNKNOWN_VALUE ? UNKNOWN_VALUE : { level: storedLevel, message, ...(code === undefined ? {} : { code }) };
};
