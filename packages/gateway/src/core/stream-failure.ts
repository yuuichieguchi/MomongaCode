import type { ErrorType } from '@momonga/protocol';

export type StreamFailureFacts = { status?: number; retryAfterMs?: number };

export class StreamFailure extends Error {
  readonly code: string;
  readonly errorType: ErrorType;
  readonly requestIds: Readonly<Record<string, string>>;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(code: string, errorType: ErrorType, message: string, requestIds: Readonly<Record<string, string>> = {}, facts: StreamFailureFacts = {}) {
    super(message);
    this.name = 'StreamFailure';
    this.code = code;
    this.errorType = errorType;
    this.requestIds = requestIds;
    this.status = facts.status;
    this.retryAfterMs = facts.retryAfterMs;
  }
}
