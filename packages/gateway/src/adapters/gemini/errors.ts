import { isRecord, safeDelay } from '@momonga/foundation';
import { UpstreamHttpError } from '../shared/failures.ts';
import type { ErrorDetailReader } from '../shared/http-error.ts';
import type { ErrorVocabulary } from '../shared/vocabulary.ts';
import { errorInfoReasonOf } from './events.ts';
import type { GeminiError } from './events.ts';

export const GEMINI_KEY_REFUSED_MESSAGE = 'The Gemini API refused the key. Create a key in Google AI Studio (https://aistudio.google.com/apikey) and add it again.';

const API_KEY_INVALID = 'API_KEY_INVALID';
const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const PAYLOAD_TOO_LARGE = 413;
const RETRY_INFO_TYPE = 'type.googleapis.com/google.rpc.RetryInfo';
const SECONDS_DELAY = /^(\d+(?:\.\d+)?)s$/;
const MS_PER_SECOND = 1000;

const retryDelayMsOf = (details: unknown): number | undefined => {
  if (!Array.isArray(details)) return undefined;
  const info = details.find((detail) => isRecord(detail) && detail['@type'] === RETRY_INFO_TYPE);
  const delay = isRecord(info) ? info['retryDelay'] : undefined;
  const seconds = typeof delay === 'string' ? SECONDS_DELAY.exec(delay) : null;
  return seconds === null ? undefined : safeDelay(Math.ceil(Number(seconds[1]) * MS_PER_SECOND));
};

type Classified = { code?: string; message?: string };

const classifiedOf = (status: number | undefined, reason: string | undefined, googleStatus: string | undefined, message: string | undefined): Classified => {
  if (status === BAD_REQUEST && reason === API_KEY_INVALID) return { code: 'authentication_failed', message: GEMINI_KEY_REFUSED_MESSAGE };
  if (status === NOT_FOUND) return { code: 'model_not_found', ...(message === undefined ? {} : { message }) };
  const code = reason ?? googleStatus;
  return { ...(code === undefined ? {} : { code }), ...(message === undefined ? {} : { message }) };
};

export const geminiErrorDetail: ErrorDetailReader = (parsed, status) => {
  const error = isRecord(parsed) ? parsed['error'] : undefined;
  if (!isRecord(error)) return {};
  const message = typeof error['message'] === 'string' ? error['message'] : undefined;
  const googleStatus = typeof error['status'] === 'string' ? error['status'] : undefined;
  const retryAfterMs = retryDelayMsOf(error['details']);
  return {
    ...classifiedOf(status, errorInfoReasonOf(error['details']), googleStatus, message),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  };
};

export const GEMINI_ERROR_VOCABULARY: ErrorVocabulary = { kindOf: (status) => (status === PAYLOAD_TOO_LARGE ? 'payload_too_large' : 'failure') };

export const streamErrorOf = (error: GeminiError): UpstreamHttpError => {
  const classified = classifiedOf(error.code, error.reason, error.status, error.message);
  return new UpstreamHttpError(error.code, classified.code ?? null, classified.message ?? error.message, undefined, false);
};
