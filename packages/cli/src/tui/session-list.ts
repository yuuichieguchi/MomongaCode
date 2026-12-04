import { isOpaqueEvent } from '@momonga/protocol';
import type { RuntimeClient } from '../client/runtime-client.ts';
import { isTerminalStatus } from '../run/follow.ts';
import { hasRun, newestFirst } from '../run/resolve-session.ts';
import type { RunView, SessionView } from '../client/views.ts';

export type SessionActivity = 'running' | 'waiting';

export type SessionSummary = { id: string; createdAt: number; runs: number; firstPrompt: string; activeRunId?: string; activity?: SessionActivity; activeRunLastSeq?: number };

export type SessionReads = Pick<RuntimeClient, 'listSessions' | 'listRuns' | 'streamEvents'>;

export const SESSION_READS_AT_ONCE = 8;

export const ownRunsOf = async (reads: Pick<SessionReads, 'listRuns'>, sessionId: string): Promise<RunView[]> => (await reads.listRuns(sessionId)).filter((run) => run.parentRunId === null).sort((left, right) => left.ordinal - right.ordinal);

const firstPromptOf = async (reads: Pick<SessionReads, 'streamEvents'>, runId: string, signal: AbortSignal): Promise<string> => {
  const reading = new AbortController();
  try {
    for await (const frame of reads.streamEvents(runId, { signal: AbortSignal.any([signal, reading.signal]) })) return !isOpaqueEvent(frame.data) && frame.data.type === 'user.message' ? frame.data.text : '';
    return '';
  } finally {
    reading.abort();
  }
};

const isCommandText = (text: string): boolean => text.startsWith('/');

const titleOf = async (reads: Pick<SessionReads, 'streamEvents'>, runs: readonly RunView[], signal: AbortSignal): Promise<string> => {
  let first: string | undefined;
  for (const run of runs) {
    const prompt = await firstPromptOf(reads, run.id, signal);
    first ??= prompt;
    if (!isCommandText(prompt)) return prompt;
  }
  return first ?? '';
};

const activeRunOf = (runs: readonly RunView[], activeRunId: string | null): RunView | undefined => {
  const byId = activeRunId === null ? undefined : runs.find((run) => run.id === activeRunId && !isTerminalStatus(run.status));
  return byId ?? runs.find((run) => !isTerminalStatus(run.status));
};

const listed = async (reads: SessionReads, stored: SessionView, signal: AbortSignal): Promise<SessionSummary> => {
  const runs = await ownRunsOf(reads, stored.id);
  const active = activeRunOf(runs, stored.activeRunId);
  return {
    id: stored.id,
    createdAt: stored.createdAt,
    runs: runs.length,
    firstPrompt: await titleOf(reads, runs, signal),
    ...(active === undefined ? {} : { activeRunId: active.id, activity: active.status === 'WAITING_HUMAN' ? 'waiting' : 'running', activeRunLastSeq: active.lastSeq }),
  };
};

export const listedSessions = async (reads: SessionReads, cwd: string, signal: AbortSignal, live?: ReadonlySet<string>): Promise<SessionSummary[]> => {
  const wanted = newestFirst((await reads.listSessions(cwd)).filter((stored) => hasRun(stored) || live?.has(stored.id) === true));
  const found: SessionSummary[] = [];
  for (let start = 0; start < wanted.length; start += SESSION_READS_AT_ONCE) found.push(...(await Promise.all(wanted.slice(start, start + SESSION_READS_AT_ONCE).map((stored) => listed(reads, stored, signal)))));
  return found;
};
