import { ConfigError } from '@momonga/config';
import { MAX_DATE_MS, TRANSIENT_REQUEST_STATUSES } from '@momonga/foundation';
import type { RolePort } from '@momonga/foundation';
import { SandboxPolicyError } from '@momonga/sandbox';
import { InheritanceError, JournalThreadError } from '@momonga/store';
import type { RunError, StatusPatch } from '@momonga/store';
import { EarlierAttemptNotStoppedError, RetiringYield } from '@momonga/tools';
import { GatewayFailureError } from './errors.ts';
import { GatewayRequestError, isGatewayNeverReached, isGenerationRetiredRefusal } from '../gateway-client.ts';
import { PROVIDER_RATE_LIMITED_CODE, SERVICE_UNAVAILABLE_STATUS, TOO_MANY_REQUESTS_STATUS, USAGE_LIMIT_CODES, isTargetProbeFailed, isTargetProbing } from '@momonga/protocol';
import type { Measuring, PlanAccountRef, StopReason } from '@momonga/protocol';

const STREAM_INTERRUPTED_REFUNDS = 3;
const PROVIDER_UNAVAILABLE_CODE = 'provider_unavailable';
const DEFERRAL_FAILURE_CODE = 'rate_limited';
const GATEWAY_FAILURE_CODE = 'gateway_failure';
const JOURNAL_THREAD_FAILURE_CODE = 'journal_thread_error';

export const MEASURING_SAME_STATE_WAITS = 2;

export const INHERITANCE_FAILURE_MESSAGE = 'The previous conversation could not be loaded. Start a new conversation (/clear) to continue.';

export type RunErrorFields = { code: string; message: string; plan?: PlanAccountRef; resetsAt?: number };

export type ResponseFailureFields = { code: string; message: string; plan?: PlanAccountRef; retryAfterMs?: number };

export type FailureDisposition =
  | ({ kind: 'fail' } & RunErrorFields)
  | { kind: 'timeout' }
  | ({ kind: 'stop'; reason: StopReason } & RunErrorFields)
  | { kind: 'defer'; code: string; message: string; retryAfterMs: number }
  | { kind: 'requeue'; refund: boolean; retryAfterMs: number; interrupted: boolean }
  | { kind: 'wait'; code: string; measuring: Measuring; retryAfterMs: number };

const USAGE_LIMITS: readonly string[] = USAGE_LIMIT_CODES;

const isUsageLimitCode = (code: string): boolean => USAGE_LIMITS.includes(code);

type TerminalDisposition = Extract<FailureDisposition, { kind: 'fail' | 'stop' }>;

const planOf = (fields: { plan?: PlanAccountRef }): { plan?: PlanAccountRef } => (fields.plan === undefined ? {} : { plan: fields.plan });

const resetsAtOf = (fields: { resetsAt?: number }): { resetsAt?: number } => (fields.resetsAt === undefined ? {} : { resetsAt: fields.resetsAt });

const statedResetOf = (retryAfterMs: number | undefined, now: number): { resetsAt?: number } => {
  if (retryAfterMs === undefined) return {};
  const end = Math.ceil(now + retryAfterMs);
  return Number.isSafeInteger(end) && Math.abs(end) <= MAX_DATE_MS ? { resetsAt: end } : {};
};

export const runErrorOf = (fields: RunErrorFields): RunError => ({ code: fields.code, message: fields.message, ...planOf(fields), ...resetsAtOf(fields) });

export const terminalOf = (disposition: TerminalDisposition): { to: 'FAILED' | 'STOPPED'; patch: StatusPatch } =>
  disposition.kind === 'stop'
    ? { to: 'STOPPED', patch: { stopReason: disposition.reason, error: runErrorOf(disposition) } }
    : { to: 'FAILED', patch: { error: runErrorOf(disposition) } };

export const responseFailureDisposition = (failure: ResponseFailureFields, now: number): TerminalDisposition => {
  const fields: RunErrorFields = { code: failure.code, message: failure.message, ...planOf(failure) };
  return isUsageLimitCode(failure.code) ? { kind: 'stop', reason: 'usage_limit', ...fields, ...statedResetOf(failure.retryAfterMs, now) } : { kind: 'fail', ...fields };
};
export type RetireDecision = 'retire-yield' | 'not-retired';

export const retireDecisionOf = async (error: unknown, role: Pick<RolePort, 'refresh'>): Promise<RetireDecision> => {
  if (error instanceof RetiringYield) return 'retire-yield';
  if (isGenerationRetiredRefusal(error)) {
    await role.refresh();
    return 'retire-yield';
  }
  if (isGatewayNeverReached(error) && (await role.refresh()) === 'retiring') return 'retire-yield';
  return 'not-retired';
};

export const observedCodeOf = (error: unknown): string => {
  if (error instanceof GatewayRequestError) return error.code;
  if (error instanceof GatewayFailureError) return GATEWAY_FAILURE_CODE;
  if (error instanceof JournalThreadError) return JOURNAL_THREAD_FAILURE_CODE;
  throw new TypeError('only a gateway or journal thread failure is requeued, and this one is neither', { cause: error });
};

const measuringOf = (error: GatewayRequestError): Measuring => {
  if (error.measuring === undefined) throw new TypeError(`the answer ${error.code} carries no measuring state`, { cause: error });
  return error.measuring;
};

export const dispositionOf = (error: unknown, interruptions: number, now: number): FailureDisposition => {
  if (error instanceof ConfigError) return { kind: 'fail', code: 'config_error', message: error.message };
  if (error instanceof SandboxPolicyError) return { kind: 'fail', code: 'sandbox_policy_error', message: error.message };
  if (error instanceof InheritanceError) return { kind: 'fail', code: error.code, message: INHERITANCE_FAILURE_MESSAGE };
  if (error instanceof EarlierAttemptNotStoppedError) return { kind: 'fail', code: error.code, message: error.message };
  if (error instanceof GatewayFailureError) return { kind: 'requeue', refund: false, retryAfterMs: 0, interrupted: false };
  if (error instanceof JournalThreadError) return { kind: 'requeue', refund: false, retryAfterMs: 0, interrupted: false };
  if (!(error instanceof GatewayRequestError)) return { kind: 'fail', code: 'internal_error', message: error instanceof Error ? error.message : String(error) };
  if (isUsageLimitCode(error.code)) return { kind: 'stop', reason: 'usage_limit', code: error.code, message: error.message, ...planOf(error), ...statedResetOf(error.retryAfterMs, now) };
  const retryAfterMs = error.retryAfterMs ?? 0;
  if (error.code === 'deadline_exceeded') return { kind: 'timeout' };
  if (isTargetProbing(error)) return { kind: 'wait', code: error.code, measuring: measuringOf(error), retryAfterMs };
  if (isTargetProbeFailed(error)) return { kind: 'fail', code: error.code, message: error.message };
  if (error.deferred === true && error.status === TOO_MANY_REQUESTS_STATUS && error.plan === undefined) return { kind: 'stop', reason: 'usage_limit', code: PROVIDER_RATE_LIMITED_CODE, message: error.message, ...statedResetOf(error.retryAfterMs, now) };
  if (error.deferred === true) return { kind: 'defer', code: DEFERRAL_FAILURE_CODE, message: error.message, retryAfterMs };
  if (error.code === 'gateway_unavailable' && error.provenNotSent === true) return { kind: 'requeue', refund: true, retryAfterMs, interrupted: false };
  if (error.status === SERVICE_UNAVAILABLE_STATUS && error.code === 'gateway_closed') return { kind: 'requeue', refund: true, retryAfterMs, interrupted: false };
  if (error.code === 'stream_interrupted') return { kind: 'requeue', refund: interruptions < STREAM_INTERRUPTED_REFUNDS, retryAfterMs, interrupted: true };
  if (error.type === 'transport' || error.code === PROVIDER_UNAVAILABLE_CODE || error.status === SERVICE_UNAVAILABLE_STATUS || TRANSIENT_REQUEST_STATUSES.includes(error.status)) return { kind: 'requeue', refund: false, retryAfterMs, interrupted: false };
  return { kind: 'fail', code: error.code, message: error.message, ...planOf(error) };
};
