import { GENERATION_STARTING_CODE, MOVED_CODE } from '@momonga/foundation';
import { SERVICE_UNAVAILABLE_STATUS, TARGET_NOT_READY, TERMINAL_START_FAILED_CODE, TERMINAL_UNSUPPORTED_PLATFORM_CODE, TARGET_PROBE_FAILED, measuringLineOf, measuringWireOf, messageOf } from '@momonga/protocol';
import type { Measuring, MeasuringWire } from '@momonga/protocol';
import { MODEL_NOT_FOUND_CODE } from '../gateway-client.ts';
import { imageInputUnsupportedText } from '../model-capabilities.ts';

export type ApiErrorInit = {
  status: number;
  type: string;
  code: string;
  message: string;
  param?: string;
  headers?: Record<string, string>;
  measuring?: MeasuringWire;
};

export class ApiError extends Error {
  readonly status: number;
  readonly type: string;
  readonly code: string;
  readonly param: string | undefined;
  readonly headers: Record<string, string>;
  readonly measuring: MeasuringWire | undefined;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.type = init.type;
    this.code = init.code;
    this.param = init.param;
    this.headers = init.headers ?? {};
    this.measuring = init.measuring;
  }
}

export const invalidRequest = (message: string, param?: string): ApiError =>
  new ApiError({ status: 400, type: 'invalid_request', code: 'invalid_request', message, ...(param === undefined ? {} : { param }) });

export const modeNotAllowed = (message: string): ApiError =>
  new ApiError({ status: 403, type: 'forbidden', code: 'mode_not_allowed', message });

export const personOnly = (): ApiError =>
  new ApiError({ status: 403, type: 'forbidden', code: 'person_only', message: 'only the person can do this: send the capability of the person from the Momonga home' });

export const notFound = (message: string): ApiError => new ApiError({ status: 404, type: 'not_found', code: 'not_found', message });

export type ClientRefusalCode = 'client_closed' | 'client_attached' | 'client_unknown';

const CLIENT_REFUSAL_TEXTS: Readonly<Record<ClientRefusalCode, (clientId: string) => string>> = {
  client_closed: (clientId) => `the client record ${clientId} is closed`,
  client_attached: (clientId) => `the client record ${clientId} still holds an open stream`,
  client_unknown: (clientId) => `no client record ${clientId} was ever issued`,
};

export const clientRefused = (code: ClientRefusalCode, clientId: string): ApiError =>
  code === 'client_unknown'
    ? new ApiError({ status: 404, type: 'not_found', code, message: CLIENT_REFUSAL_TEXTS[code](clientId) })
    : new ApiError({ status: 409, type: 'conflict', code, message: CLIENT_REFUSAL_TEXTS[code](clientId) });

export const modelNotConfigured = (message: string): ApiError => new ApiError({ status: 404, type: 'not_found', code: MODEL_NOT_FOUND_CODE, message, param: 'model' });

export const methodNotAllowed = (allowed: readonly string[]): ApiError =>
  new ApiError({
    status: 405,
    type: 'invalid_request',
    code: 'method_not_allowed',
    message: `this route only accepts ${allowed.join(', ')}`,
    headers: { allow: allowed.join(', ') },
  });

export const conflict = (
  code: 'approval_not_pending' | 'child_session' | 'duplicate_charge' | 'guideline_conflict' | 'inbox_full' | 'issue_already_started' | 'memory_state' | 'mode_unavailable' | 'peer_message_not_held' | 'policy_refuted' | 'run_active' | 'run_cancelled' | 'session_not_running' | 'skill_target' | 'user_shell_running' | 'value_unknown',
  message: string,
): ApiError =>
  new ApiError({ status: 409, type: 'conflict', code, message });

export const rateLimited = (code: 'peer_message_rate_limit', message: string): ApiError =>
  new ApiError({ status: 429, type: 'invalid_request', code, message });

export const targetNotReady = (message: string): ApiError => new ApiError({ status: 409, type: 'conflict', code: TARGET_NOT_READY, message });

export const measuringNotReady = (measuring: Measuring): ApiError =>
  new ApiError({ status: 409, type: 'conflict', code: TARGET_NOT_READY, message: measuringLineOf(measuring), measuring: measuringWireOf(measuring) });

export const targetProbeFailed = (message: string): ApiError => new ApiError({ status: SERVICE_UNAVAILABLE_STATUS, type: 'server_error', code: TARGET_PROBE_FAILED, message });

export const imageTooLarge = (byteLength: number, maxBytes: number): ApiError =>
  new ApiError({ status: 413, type: 'invalid_request', code: 'body_too_large', message: `an image of the prompt holds ${byteLength} bytes, more than the ${maxBytes} bytes a pasted image may hold`, param: 'images' });

export const bodyTooLarge = (maxBytes: number): ApiError =>
  new ApiError({ status: 413, type: 'invalid_request', code: 'body_too_large', message: `the request body exceeds the limit of ${maxBytes} bytes` });

export const unsupportedMediaType = (accepted: readonly string[]): ApiError =>
  new ApiError({
    status: 415,
    type: 'invalid_request',
    code: 'unsupported_media_type',
    message: `the content type must be ${accepted.join(' or ')}`,
  });

export const idempotencyKeyReused = (): ApiError =>
  new ApiError({
    status: 422,
    type: 'invalid_request',
    code: 'idempotency_key_reused',
    message: 'the Idempotency-Key was already used with a different request body',
  });

export const issueUnreadable = (url: string, reason: string): ApiError =>
  new ApiError({ status: 502, type: 'server_error', code: 'issue_unreadable', message: `the issue ${url} could not be read from its forge: ${reason}` });

export const terminalUnsupportedPlatform = (): ApiError =>
  new ApiError({ status: 501, type: 'server_error', code: TERMINAL_UNSUPPORTED_PLATFORM_CODE, message: 'The terminal pane is not available on Windows yet' });

export const terminalStartFailed = (cause: string): ApiError =>
  new ApiError({ status: 502, type: 'server_error', code: TERMINAL_START_FAILED_CODE, message: `Could not start a terminal: ${cause}` });

export const serviceUnavailable = (code: 'draining' | 'gateway_unavailable', message: string): ApiError =>
  new ApiError({ status: SERVICE_UNAVAILABLE_STATUS, type: 'server_error', code, message, headers: { 'retry-after': '1' } });

export const agentRefused = (kind: 'sign_in' | 'failed', code: string, message: string): ApiError =>
  kind === 'sign_in' ? new ApiError({ status: 409, type: 'conflict', code, message }) : new ApiError({ status: 502, type: 'server_error', code, message });

export const gatewayAnswer = (answer: { status: number; type: string; code: string; message: string }): ApiError => new ApiError(answer);
export const MOVED_MESSAGE = 'This daemon has been replaced by a newer version and accepts no new work. The request was not run; send it again.';

export const moved = (): ApiError => new ApiError({ status: SERVICE_UNAVAILABLE_STATUS, type: 'server_error', code: MOVED_CODE, message: MOVED_MESSAGE, headers: { 'retry-after': '1' } });

export const starting = (): ApiError =>
  new ApiError({ status: SERVICE_UNAVAILABLE_STATUS, type: 'server_error', code: GENERATION_STARTING_CODE, message: messageOf('daemonStarting', 'cli'), headers: { 'retry-after': '1' } });

export const contributionUnavailable = (message: string): ApiError =>
  new ApiError({ status: SERVICE_UNAVAILABLE_STATUS, type: 'server_error', code: 'contribution_unavailable', message, headers: { 'retry-after': '1' } });

export const unknownSkill = (message: string): ApiError =>
  new ApiError({ status: 422, type: 'invalid_request', code: 'unknown_skill', message, param: 'skill' });

export const skillUnavailable = (message: string): ApiError =>
  new ApiError({ status: 422, type: 'invalid_request', code: 'skill_unavailable', message, param: 'skill' });

export const imageInputUnsupported = (display: string): ApiError =>
  new ApiError({
    status: 422,
    type: 'invalid_request',
    code: 'image_input_unsupported',
    message: imageInputUnsupportedText(display),
    param: 'images',
  });

export const RUNTIME_STORE_UNWRITABLE_CODE = 'runtime_store_unwritable' as const;

export const runtimeStoreUnwritable = (cause: Error): ApiError =>
  new ApiError({
    status: 507,
    type: 'server_error',
    code: RUNTIME_STORE_UNWRITABLE_CODE,
    message: `The runtime store could not be written (${cause.message}). The request was not completed; free disk space and send it again.`,
  });

export const configError = (message: string, param?: string): ApiError =>
  new ApiError({ status: 422, type: 'invalid_request', code: 'config_error', message, ...(param === undefined ? {} : { param }) });

export const errorResponse = (error: ApiError): Response =>
  new Response(
    JSON.stringify({
      error: {
        type: error.type,
        code: error.code,
        message: error.message,
        ...(error.param === undefined ? {} : { param: error.param }),
        ...(error.measuring === undefined ? {} : { measuring: error.measuring }),
      },
    }),
    { status: error.status, headers: { 'content-type': 'application/json', ...error.headers } },
  );

export const internalErrorResponse = (): Response =>
  new Response(JSON.stringify({ error: { type: 'internal_error', code: 'internal_error', message: 'the service failed to handle the request' } }), {
    status: 500,
    headers: { 'content-type': 'application/json' },
  });
