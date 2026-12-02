import { isRecord } from '@momonga/foundation';
import { UpstreamProtocolError } from '../shared/failures.ts';
import { parseUpstreamJson } from '../shared/upstream-json.ts';

export type GeminiUsageFields = { prompt?: number; cached?: number; candidates?: number; thoughts?: number };

export type GeminiStreamPart =
  | { kind: 'thought'; text: string; signature?: string }
  | { kind: 'text'; text: string; signature?: string }
  | { kind: 'call'; id?: string; name: string; args: Record<string, unknown>; signature?: string }
  | { kind: 'other'; signature?: string };

export type GeminiError = { code: number; message: string; status?: string; reason?: string };

export type GeminiChunk =
  | { kind: 'error'; error: GeminiError }
  | { kind: 'response'; parts: GeminiStreamPart[]; finishReason?: string; blockReason?: string; usage?: GeminiUsageFields };

const invalid = (what: string): UpstreamProtocolError => new UpstreamProtocolError(`the upstream sent a malformed chunk: ${what}`);

const optionalString = (container: Record<string, unknown>, key: string, what: string): string | undefined => {
  const value = container[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalid(`${what}.${key} must be a string`);
  return value;
};

const optionalCount = (container: Record<string, unknown>, key: string): number | undefined => {
  const value = container[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw invalid(`usageMetadata.${key} must be a non-negative integer`);
  return value;
};

const USAGE_FIELDS = { prompt: 'promptTokenCount', cached: 'cachedContentTokenCount', candidates: 'candidatesTokenCount', thoughts: 'thoughtsTokenCount' } as const;

const usageOf = (value: unknown): GeminiUsageFields | undefined => {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) throw invalid('usageMetadata must be an object');
  const usage: GeminiUsageFields = {};
  for (const [field, key] of Object.entries(USAGE_FIELDS) as [keyof GeminiUsageFields, string][]) {
    const count = optionalCount(value, key);
    if (count !== undefined) usage[field] = count;
  }
  return usage;
};

const withSignature = (signature: string | undefined): { signature?: string } => (signature === undefined ? {} : { signature });

const partOf = (value: unknown): GeminiStreamPart => {
  if (!isRecord(value)) throw invalid('a part must be an object');
  const signature = optionalString(value, 'thoughtSignature', 'part');
  const call = value['functionCall'];
  if (call !== undefined && call !== null) {
    if (!isRecord(call)) throw invalid('part.functionCall must be an object');
    const name = optionalString(call, 'name', 'part.functionCall');
    if (name === undefined || name === '') throw invalid('part.functionCall.name must be a non-empty string');
    const args = call['args'] ?? {};
    if (!isRecord(args)) throw invalid('part.functionCall.args must be an object');
    const id = optionalString(call, 'id', 'part.functionCall');
    return { kind: 'call', name, args, ...(id === undefined || id === '' ? {} : { id }), ...withSignature(signature) };
  }
  const text = optionalString(value, 'text', 'part');
  if (text === undefined) return { kind: 'other', ...withSignature(signature) };
  return { kind: value['thought'] === true ? 'thought' : 'text', text, ...withSignature(signature) };
};

const errorOf = (value: unknown): GeminiError => {
  if (!isRecord(value)) throw invalid('error must be an object');
  const code = value['code'];
  if (typeof code !== 'number' || !Number.isSafeInteger(code)) throw invalid('error.code must be an integer');
  const message = optionalString(value, 'message', 'error');
  if (message === undefined) throw invalid('error.message must be a string');
  const status = optionalString(value, 'status', 'error');
  const reason = errorInfoReasonOf(value['details']);
  return { code, message, ...(status === undefined ? {} : { status }), ...(reason === undefined ? {} : { reason }) };
};

const ERROR_INFO_TYPE = 'type.googleapis.com/google.rpc.ErrorInfo';

export const errorInfoReasonOf = (details: unknown): string | undefined => {
  if (!Array.isArray(details)) return undefined;
  const info = details.find((detail) => isRecord(detail) && detail['@type'] === ERROR_INFO_TYPE && typeof detail['reason'] === 'string');
  return isRecord(info) ? (info['reason'] as string) : undefined;
};

export const parseGeminiChunk = (data: string): GeminiChunk => {
  const parsed = parseUpstreamJson(data, invalid);
  if (!isRecord(parsed)) throw invalid('it is not a JSON object');
  if (parsed['error'] !== undefined) return { kind: 'error', error: errorOf(parsed['error']) };
  const candidates = parsed['candidates'] ?? [];
  if (!Array.isArray(candidates)) throw invalid('candidates must be an array');
  const candidate: unknown = candidates[0] ?? {};
  if (!isRecord(candidate)) throw invalid('candidates[0] must be an object');
  const content = candidate['content'] ?? {};
  if (!isRecord(content)) throw invalid('candidates[0].content must be an object');
  const parts = content['parts'] ?? [];
  if (!Array.isArray(parts)) throw invalid('candidates[0].content.parts must be an array');
  const feedback = parsed['promptFeedback'] ?? {};
  if (!isRecord(feedback)) throw invalid('promptFeedback must be an object');
  const finishReason = optionalString(candidate, 'finishReason', 'candidates[0]');
  const blockReason = optionalString(feedback, 'blockReason', 'promptFeedback');
  const usage = usageOf(parsed['usageMetadata']);
  return {
    kind: 'response',
    parts: parts.map(partOf),
    ...(finishReason === undefined ? {} : { finishReason }),
    ...(blockReason === undefined ? {} : { blockReason }),
    ...(usage === undefined ? {} : { usage }),
  };
};
