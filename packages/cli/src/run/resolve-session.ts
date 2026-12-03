import { messageOf } from '@momonga/protocol';
import type { RuntimeClient } from '../client/runtime-client.ts';
import type { SessionView } from '../client/views.ts';

export type Reopen = { kind: 'id'; id: string } | { kind: 'newest' } | { kind: 'pick' };

export type HeadlessReopen = Exclude<Reopen, { kind: 'pick' }>;

export const SESSION_PREFIX_MIN = 8;

export class SessionRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionRefused';
  }
}

export type StoredSessions = Pick<RuntimeClient, 'listSessions'>;

export const hasRun = (session: SessionView): boolean => session.latestRunId !== null;

export const newestFirst = <T extends { createdAt: number }>(sessions: readonly T[]): T[] => [...sessions].sort((left, right) => right.createdAt - left.createdAt);

export type RunOfSession = { session: SessionView; runId: string; at: number };

export type RunOfSessionKind = 'active' | 'latest';

const runOf = (session: SessionView, kind: RunOfSessionKind): RunOfSession[] => {
  const runId = kind === 'active' ? session.activeRunId : session.latestRunId;
  const at = kind === 'active' ? session.activeRunAt : session.latestRunAt;
  return runId === null || at === null ? [] : [{ session, runId, at }];
};

const laterRunFirst = (left: RunOfSession, right: RunOfSession): number => right.at - left.at || (left.runId < right.runId ? 1 : -1);

export const runsNewestFirst = (sessions: readonly SessionView[], kind: RunOfSessionKind): RunOfSession[] => sessions.flatMap((session) => runOf(session, kind)).sort(laterRunFirst);

export type SessionMatch = { kind: 'one'; session: SessionView } | { kind: 'none' } | { kind: 'several'; matches: readonly SessionView[] };

export const sessionMatchOf = (sessions: readonly SessionView[], wanted: string): SessionMatch => {
  const exact = sessions.find((session) => session.id === wanted);
  if (exact !== undefined) return { kind: 'one', session: exact };
  if (wanted.length < SESSION_PREFIX_MIN) return { kind: 'none' };
  const matching = sessions.filter((session) => session.id.startsWith(wanted));
  const [only] = matching;
  if (only === undefined) return { kind: 'none' };
  return matching.length === 1 ? { kind: 'one', session: only } : { kind: 'several', matches: matching };
};

const namedBy = (sessions: readonly SessionView[], wanted: string): SessionView | undefined => {
  const match = sessionMatchOf(sessions, wanted);
  if (match.kind === 'several') throw new SessionRefused(messageOf('sessionAmbiguous', 'cli', { id: wanted, matches: match.matches.map((session) => session.id) }));
  return match.kind === 'one' ? match.session : undefined;
};

export type FolderExists = (folder: string) => Promise<boolean>;

export type LocatedSession = { session: SessionView; folder: 'this' | 'other' };

export const locateSession = async (client: StoredSessions, cwd: string, wanted: string, folderExists: FolderExists): Promise<LocatedSession> => {
  const here = namedBy(await client.listSessions(cwd), wanted);
  if (here !== undefined) return { session: here, folder: 'this' };
  const elsewhere = namedBy(await client.listSessions(), wanted);
  if (elsewhere === undefined) throw new SessionRefused(messageOf(wanted.length < SESSION_PREFIX_MIN ? 'sessionIdTooShort' : 'sessionNotFound', 'cli', { id: wanted, minimum: SESSION_PREFIX_MIN }));
  if (!(await folderExists(elsewhere.cwd))) throw new SessionRefused(messageOf('sessionFolderGone', 'cli', { folder: elsewhere.cwd }));
  return { session: elsewhere, folder: 'other' };
};

export const resolveSession = async (client: StoredSessions, cwd: string, wanted: string, _platform: NodeJS.Platform, folderExists: FolderExists): Promise<SessionView> => (await locateSession(client, cwd, wanted, folderExists)).session;

export const continuedSession = async (client: StoredSessions, cwd: string): Promise<SessionView> => {
  const [workedInLast] = runsNewestFirst(await client.listSessions(cwd), 'latest');
  if (workedInLast === undefined) throw new SessionRefused(messageOf('noSessionToContinue', 'cli', { folder: cwd }));
  return workedInLast.session;
};

type ContinueCandidate = { session: SessionView; at: number };

const latestFirst = (left: ContinueCandidate, right: ContinueCandidate): number => right.at - left.at || (left.session.id < right.session.id ? 1 : -1);

export const continuedSessionWithTerminal = async (client: StoredSessions, cwd: string, live: ReadonlySet<string>): Promise<SessionView> => {
  const sessions = await client.listSessions(cwd);
  const worked = runsNewestFirst(sessions, 'latest').map(({ session, at }) => ({ session, at }));
  const runlessLive = sessions.filter((session) => !hasRun(session) && live.has(session.id)).map((session) => ({ session, at: session.createdAt }));
  const [latest] = [...worked, ...runlessLive].sort(latestFirst);
  if (latest === undefined) throw new SessionRefused(messageOf('noSessionToContinue', 'cli', { folder: cwd }));
  return latest.session;
};

export const reopenedSession = (client: StoredSessions, cwd: string, platform: NodeJS.Platform, reopen: HeadlessReopen, folderExists: FolderExists): Promise<SessionView> =>
  reopen.kind === 'id' ? resolveSession(client, cwd, reopen.id, platform, folderExists) : continuedSession(client, cwd);
