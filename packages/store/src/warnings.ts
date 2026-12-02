import type { DatabaseSync } from 'node:sqlite';
import { readTx } from '@momonga/foundation';
import { FILE_WARNING_CODE, MODEL_REASONING_UNDECLARED_CODE } from '@momonga/protocol';
import type { RunEventPayload, SessionEventPayload } from '@momonga/protocol';
import { decodeKnownEvent } from './codec.ts';
import type { DecodeContext } from './decode-context.ts';
import type { Row } from './rows.ts';
import type { Claim, LeaseLost } from './types.ts';

export type WarningCode = typeof FILE_WARNING_CODE | typeof MODEL_REASONING_UNDECLARED_CODE;

export type WarningTarget = { kind: 'run'; claim: Claim } | { kind: 'ended-run'; runId: string } | { kind: 'session'; sessionId: string };

export type WarningScreen = 'new' | { carry: string };

export type ShowWarningsInput = {
  stateSession: string;
  target: WarningTarget;
  code: WarningCode;
  candidates: readonly string[];
  prune?: readonly string[];
};

export type ShowWarningsResult = { kind: 'ok'; shown: string[]; lastSeq?: number } | LeaseLost;

export type MarkWarningsInput = { sessionId: string; candidates: readonly string[] };

export type WarningsStore = {
  stateOf(sessionId: string): string[];
  mark(input: MarkWarningsInput): { shown: string[] };
  enterScreen(sessionId: string, screen: WarningScreen): void;
  show(input: ShowWarningsInput): ShowWarningsResult;
};

export type WarningsWriters = {
  transaction<T>(fn: () => T): T;
  liveRun: {
    sessionOf(claim: Claim): string | undefined;
    append(claim: Claim, payloads: readonly RunEventPayload[]): { kind: 'ok'; lastSeq: number } | LeaseLost;
  };
  endedRun: { sessionOf(runId: string): string; append(runId: string, payloads: readonly RunEventPayload[]): void };
  sessionEvent: { append(sessionId: string, payload: SessionEventPayload): void };
};

type WarningNotice = Extract<RunEventPayload, { type: 'notice' }>;

const STATE_CODES: readonly string[] = [FILE_WARNING_CODE, MODEL_REASONING_UNDECLARED_CODE];

const sameMessages = (left: readonly string[], right: readonly string[]): boolean => left.length === right.length && left.every((message, index) => message === right[index]);

export const createWarningsStore = (db: DatabaseSync, decodeContext: DecodeContext, writers: WarningsWriters): WarningsStore & { foldState(sessionId: string): string[] } => {
  const sql = {
    lastState: db.prepare("SELECT * FROM events WHERE session_id = :sessionId AND type = 'warnings.state' ORDER BY id DESC LIMIT 1"),
    noticesAfter: db.prepare("SELECT * FROM events WHERE session_id = :sessionId AND type = 'notice' AND id > :after ORDER BY id"),
  };

  const stateMessagesOf = (row: Row): string[] => {
    const state = decodeKnownEvent(row, decodeContext);
    if (state?.type !== 'warnings.state') throw new Error(`event ${String(row['id'])} was read as a warnings.state event but did not decode as one`);
    return state.messages;
  };

  const foldState = (sessionId: string): string[] => {
    const stateRow = sql.lastState.get({ sessionId });
    const base = stateRow === undefined ? [] : stateMessagesOf(stateRow);
    const after = stateRow === undefined ? 0 : Number(stateRow['id']);
    const shown = sql.noticesAfter.all({ sessionId, after }).flatMap((row) => {
      const notice = decodeKnownEvent(row, decodeContext);
      return notice !== undefined && notice.type === 'notice' && notice.code !== undefined && STATE_CODES.includes(notice.code) ? [notice.message] : [];
    });
    return [...new Set([...base, ...shown])];
  };

  const writeState = (sessionId: string, messages: string[]): void => writers.sessionEvent.append(sessionId, { type: 'warnings.state', messages });

  const targetSessionOf = (target: WarningTarget): string | undefined => {
    if (target.kind === 'run') return writers.liveRun.sessionOf(target.claim);
    if (target.kind === 'ended-run') return writers.endedRun.sessionOf(target.runId);
    return target.sessionId;
  };

  const appendNotices = (target: WarningTarget, payloads: readonly WarningNotice[]): ShowWarningsResult => {
    if (target.kind === 'run') {
      const appended = writers.liveRun.append(target.claim, payloads);
      return appended.kind === 'ok' ? { kind: 'ok', shown: [], lastSeq: appended.lastSeq } : appended;
    }
    if (target.kind === 'ended-run') writers.endedRun.append(target.runId, payloads);
    else for (const payload of payloads) writers.sessionEvent.append(target.sessionId, payload);
    return { kind: 'ok', shown: [] };
  };

  return {
    stateOf: (sessionId) => readTx(db, () => foldState(sessionId)),
    foldState,

    enterScreen: (sessionId, screen) =>
      writers.transaction(() => {
        writeState(sessionId, screen === 'new' ? [] : foldState(screen.carry));
      }),

    mark: ({ sessionId, candidates }) =>
      writers.transaction(() => {
        const state = foldState(sessionId);
        const shown = [...new Set(candidates)].filter((message) => !state.includes(message));
        if (shown.length > 0) writeState(sessionId, [...state, ...shown]);
        return { shown };
      }),

    show: ({ stateSession, target, code, candidates, prune }) =>
      writers.transaction<ShowWarningsResult>(() => {
        const targetSession = targetSessionOf(target);
        if (targetSession === undefined) return { kind: 'lease_lost' };
        const state = foldState(stateSession);
        const pruned = prune === undefined ? state : state.filter((message) => prune.includes(message));
        const shown = [...new Set(candidates)].filter((message) => !pruned.includes(message));
        const notices = shown.map((message): WarningNotice => ({ type: 'notice', level: 'warning', code, message }));
        const sharesState = targetSession === stateSession;
        if (sharesState && !sameMessages(pruned, state)) writeState(stateSession, pruned);
        const appended = appendNotices(target, notices);
        if (appended.kind !== 'ok') return appended;
        const next = [...pruned, ...shown];
        if (!sharesState && !sameMessages(next, state)) writeState(stateSession, next);
        return { ...appended, shown };
      }),
  };
};
