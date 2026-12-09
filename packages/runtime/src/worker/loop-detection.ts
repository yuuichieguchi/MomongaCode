import { canonicalJson, isRecord, sha256Hex } from '@momonga/foundation';
import type { RunEvent, RunEventPayload, RunState } from '@momonga/protocol';

export const loopSignatureOf = (state: RunState, threshold: number): string | undefined => {
  const current = state.loopOpen;
  if (current === undefined) return undefined;
  const previous = state.loopGroups.slice(-(threshold - 1));
  if (previous.length < threshold - 1) return undefined;
  const signature = sha256Hex(canonicalJson(current.calls));
  const first = previous[0]?.outputSignature;
  const repeats = first !== undefined && previous.every((group) => group.signature === signature && group.outputSignature === first);
  return repeats ? signature : undefined;
};

export type StallKind = 'execute_error' | 'edit_failure';

export type StallDetection = {
  kind: StallKind;
  signature: string;
  count: number;
  summary: string;
  lastFailureSeq: number;
  files: readonly string[];
};

const MAX_FAILURE_KEY_CHARS = 320;
const MAX_STALL_FILES = 5;
const ERROR_LINE_PATTERN = /\b(error|fail(?:ed)?|exception|assert|cannot|not found|typeerror|referenceerror|syntaxerror|exit code)\b/i;

/** Normalize a tool failure string into a canonical key by stripping volatile timestamps, durations, temp paths, and hex addresses. */
export const normalizeFailureKey = (output: string): string => {
  const normalizedLines = output
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) =>
      line
        .trim()
        .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, '<ts>')
        .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s)\b/gi, '<dur>')
        .replace(/\/(?:tmp|var\/folders)\/\S+/g, '<tmp>')
        .replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
        .replace(/\s+/g, ' '),
    )
    .filter((line) => line.length > 0 && !/^(?:command|exit)\s*(?:failed|code)?\s*:?\s*-?\d*$/i.test(line));
  if (normalizedLines.length === 0) return '';
  const prioritized = normalizedLines.filter((line) => ERROR_LINE_PATTERN.test(line));
  const selected = (prioritized.length > 0 ? prioritized : normalizedLines).slice(0, 4).join('\n');
  return selected.slice(0, MAX_FAILURE_KEY_CHARS);
};

type CompletedExecuteFailure = {
  key: string;
  seq: number;
  summary: string;
  command?: string;
};

type CompletedEditFailure = {
  filePath: string;
  seq: number;
  summary: string;
};

const firstFilePathOf = (
  call: Extract<StallEventInput, { type: 'tool.call' }>,
  completed: Extract<StallEventInput, { type: 'tool.completed' }>,
): string | undefined => {
  if (isRecord(call.rawInput) && typeof call.rawInput['file_path'] === 'string' && call.rawInput['file_path'].length > 0) {
    return call.rawInput['file_path'];
  }
  const locationPath = call.locations?.[0]?.path;
  if (typeof locationPath === 'string' && locationPath.length > 0) return locationPath;
  const completedPath = completed.files?.[0]?.path;
  return typeof completedPath === 'string' && completedPath.length > 0 ? completedPath : undefined;
};

const trailingSameKey = <T>(items: readonly T[], keyOf: (item: T) => string): { count: number; key: string; last: T } | undefined => {
  const last = items.at(-1);
  if (last === undefined) return undefined;
  const key = keyOf(last);
  if (key.length === 0) return undefined;
  let count = 0;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (keyOf(items[index]!) !== key) break;
    count += 1;
  }
  return { count, key, last };
};

const uniqueRecent = (paths: readonly string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let index = paths.length - 1; index >= 0; index -= 1) {
    const file = paths[index]!;
    if (!seen.has(file)) {
      seen.add(file);
      out.unshift(file);
      if (out.length >= MAX_STALL_FILES) break;
    }
  }
  return out;
};

export type StallEventInput =
  | RunEvent
  | (Extract<RunEventPayload, { type: 'tool.call' | 'tool.completed' }> & { seq: number });

/**
 * Detect outcome-based stalls: consecutive failed execute calls producing the same normalized
 * error across intervening edits, or consecutive failed Edit calls targeting the same file.
 */
export const stallSignatureOf = (input: {
  events: readonly StallEventInput[];
  threshold: number;
  isExecute: (toolName: string) => boolean;
}): StallDetection | undefined => {
  const threshold = Math.max(2, input.threshold);
  const calls = new Map<string, Extract<StallEventInput, { type: 'tool.call' }>>();
  let executeFailures: CompletedExecuteFailure[] = [];
  let editFailures: CompletedEditFailure[] = [];
  let touchedSinceReset: string[] = [];

  for (const event of input.events) {
    if (event.type === 'tool.call') {
      calls.set(event.callId, event);
      continue;
    }
    if (event.type !== 'tool.completed') continue;
    const call = calls.get(event.callId);
    if (call === undefined) continue;

    const filePath = firstFilePathOf(call, event);
    if (event.status === 'completed' && (call.name === 'Edit' || call.name === 'Write') && filePath !== undefined) {
      touchedSinceReset.push(filePath);
    }

    if (input.isExecute(call.name)) {
      if (event.status === 'completed') {
        executeFailures = [];
        touchedSinceReset = [];
      } else {
        const key = normalizeFailureKey(event.output);
        const command = isRecord(call.rawInput) && typeof call.rawInput['command'] === 'string' ? call.rawInput['command'] : undefined;
        executeFailures.push({
          key,
          seq: event.seq,
          summary: key.split('\n')[0] ?? event.output.trim().slice(0, 160),
          ...(command === undefined ? {} : { command }),
        });
      }
      continue;
    }

    if (call.name === 'Edit') {
      if (event.status === 'completed') {
        editFailures = [];
      } else if (filePath !== undefined) {
        editFailures.push({
          filePath,
          seq: event.seq,
          summary: normalizeFailureKey(event.output).split('\n')[0] ?? `Edit failed on ${filePath}`,
        });
        touchedSinceReset.push(filePath);
      }
    }
  }

  const executeRun = trailingSameKey(executeFailures, (entry) => entry.key);
  const editRun = trailingSameKey(editFailures, (entry) => entry.filePath);

  const executeCandidate: StallDetection | undefined =
    executeRun !== undefined && executeRun.count >= threshold
      ? {
          kind: 'execute_error',
          signature: `stall:err:${sha256Hex(executeRun.key)}`,
          count: executeRun.count,
          summary: executeRun.last.summary,
          lastFailureSeq: executeRun.last.seq,
          files: uniqueRecent(touchedSinceReset),
        }
      : undefined;

  const editCandidate: StallDetection | undefined =
    editRun !== undefined && editRun.count >= threshold
      ? {
          kind: 'edit_failure',
          signature: `stall:edit:${sha256Hex(editRun.key)}`,
          count: editRun.count,
          summary: `${editRun.last.filePath}: ${editRun.last.summary}`,
          lastFailureSeq: editRun.last.seq,
          files: [editRun.last.filePath],
        }
      : undefined;

  if (executeCandidate === undefined) return editCandidate;
  if (editCandidate === undefined) return executeCandidate;
  return editCandidate.lastFailureSeq > executeCandidate.lastFailureSeq ? editCandidate : executeCandidate;
};

