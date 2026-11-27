import type { DatabaseSync } from 'node:sqlite';
import type { Clock } from '@momonga/foundation';
import { INBOX_DELIVERIES, PEER_MESSAGE_DECISIONS, PEER_MESSAGE_PREVIEW_CHARS, PEER_MESSAGE_STATES } from '@momonga/protocol';
import type { InboxDelivery, PeerMessageDecision, PeerMessageState, PeerMessageView, PeerSenderMetadata, SessionEventPayload } from '@momonga/protocol';
import type { DecodeContext } from './decode-context.ts';
import { readerFor, storedOneOf } from './rows.ts';
import type { Row } from './rows.ts';

export type InsertPeerMessageInput = {
  id: string;
  fromSessionId: string | null;
  fromName: string | null;
  fromCwd: string;
  fromRunId: string | null;
  toSessionId: string;
  delivery: InboxDelivery;
  text: string;
  state: PeerMessageState;
  tainted: boolean;
  trusted: boolean;
  reason: string | null;
  createdAt: number;
  settledAt: number | null;
};

export type ResolvePeerMessageResult =
  | { kind: 'not_found' }
  | { kind: 'not_held'; message: PeerMessageView }
  | { kind: 'inbox_full'; message: PeerMessageView }
  | { kind: 'resolved'; message: PeerMessageView };

export type PeerMessagesStore = {
  insert(input: InsertPeerMessageInput): PeerMessageView;
  get(id: string): PeerMessageView | undefined;
  listForSession(sessionId: string, filter?: { state?: PeerMessageState }): PeerMessageView[];
  countSentByRun(runId: string): number;
  resolve(
    id: string,
    decision: PeerMessageDecision,
    acceptEnqueue?: (message: PeerMessageView, sender: PeerSenderMetadata) => { kind: 'ok' } | { kind: 'full' },
  ): ResolvePeerMessageResult;
  expireForSession(sessionId: string): number;
};

export type PeerMessageWriters = {
  transaction<T>(fn: () => T): T;
  sessionEvent: { append(sessionId: string, payload: SessionEventPayload): void };
};

const previewOf = (text: string): string => {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length <= PEER_MESSAGE_PREVIEW_CHARS ? oneLine : `${oneLine.slice(0, PEER_MESSAGE_PREVIEW_CHARS - 1)}…`;
};

const decodePeerMessage = (row: Row, context: DecodeContext): PeerMessageView => {
  const identity = String(row['id']);
  const reader = readerFor('peer_messages', identity, row);
  return {
    id: reader.string('id'),
    fromSessionId: reader.nullableString('from_session_id'),
    fromName: reader.nullableString('from_name'),
    fromCwd: reader.string('from_cwd'),
    fromRunId: reader.nullableString('from_run_id'),
    toSessionId: reader.string('to_session_id'),
    delivery: storedOneOf(context, 'peer_messages', identity, 'delivery', INBOX_DELIVERIES, reader.string('delivery')),
    text: reader.string('text'),
    state: storedOneOf(context, 'peer_messages', identity, 'state', PEER_MESSAGE_STATES, reader.string('state')),
    tainted: reader.flag('tainted'),
    trusted: reader.flag('trusted'),
    reason: reader.nullableString('reason'),
    createdAt: reader.number('created_at'),
    settledAt: reader.nullableNumber('settled_at'),
  };
};

export const createPeerMessagesStore = (
  db: DatabaseSync,
  clock: Clock,
  context: DecodeContext,
  writers: PeerMessageWriters,
): PeerMessagesStore => {
  const sql = {
    insert: db.prepare(
      `INSERT INTO peer_messages (id, from_session_id, from_name, from_cwd, from_run_id, to_session_id, delivery, text, state, tainted, trusted, reason, created_at, settled_at)
       VALUES (:id, :fromSessionId, :fromName, :fromCwd, :fromRunId, :toSessionId, :delivery, :text, :state, :tainted, :trusted, :reason, :createdAt, :settledAt)`,
    ),
    byId: db.prepare('SELECT * FROM peer_messages WHERE id = :id'),
    listForSession: db.prepare('SELECT * FROM peer_messages WHERE to_session_id = :sessionId ORDER BY created_at DESC, rowid DESC'),
    listForSessionByState: db.prepare('SELECT * FROM peer_messages WHERE to_session_id = :sessionId AND state = :state ORDER BY created_at DESC, rowid DESC'),
    countSentByRun: db.prepare('SELECT COUNT(*) AS count FROM peer_messages WHERE from_run_id = :runId'),
    resolveHeld: db.prepare(`UPDATE peer_messages SET state = :state, settled_at = :settledAt WHERE id = :id AND state = 'held'`),
    expireForSession: db.prepare(`UPDATE peer_messages SET state = 'expired', settled_at = :settledAt WHERE to_session_id = :sessionId AND state = 'held'`),
  };

  const get = (id: string): PeerMessageView | undefined => {
    const row = sql.byId.get({ id });
    return row === undefined ? undefined : decodePeerMessage(row, context);
  };

  return {
    insert: (input) =>
      writers.transaction(() => {
        sql.insert.run({
          id: input.id,
          fromSessionId: input.fromSessionId,
          fromName: input.fromName,
          fromCwd: input.fromCwd,
          fromRunId: input.fromRunId,
          toSessionId: input.toSessionId,
          delivery: input.delivery,
          text: input.text,
          state: input.state,
          tainted: input.tainted ? 1 : 0,
          trusted: input.trusted ? 1 : 0,
          reason: input.reason,
          createdAt: input.createdAt,
          settledAt: input.settledAt,
        });
        const inserted = get(input.id);
        if (inserted === undefined) throw new Error(`peer_messages row ${input.id} vanished after insert`);
        if (inserted.state === 'held') {
          writers.sessionEvent.append(inserted.toSessionId, {
            type: 'peer.message.held',
            messageId: inserted.id,
            fromSessionId: inserted.fromSessionId ?? 'unknown',
            fromName: inserted.fromName,
            fromCwd: inserted.fromCwd,
            preview: previewOf(inserted.text),
            reason: inserted.reason ?? 'Requires approval',
          });
        }
        return inserted;
      }),
    get,
    listForSession: (sessionId, filter) => {
      const rows = filter?.state === undefined ? sql.listForSession.all({ sessionId }) : sql.listForSessionByState.all({ sessionId, state: filter.state });
      return rows.map((row) => decodePeerMessage(row, context));
    },
    countSentByRun: (runId) => {
      const row = sql.countSentByRun.get({ runId });
      return row === undefined ? 0 : readerFor('peer_messages', runId, row).number('count');
    },
    resolve: (id, decision, acceptEnqueue) =>
      writers.transaction<ResolvePeerMessageResult>(() => {
        if (!PEER_MESSAGE_DECISIONS.includes(decision)) throw new Error(`unknown peer message decision ${decision}`);
        const current = get(id);
        if (current === undefined) return { kind: 'not_found' };
        if (current.state !== 'held') return { kind: 'not_held', message: current };
        if (decision === 'accept' && acceptEnqueue !== undefined) {
          const sender: PeerSenderMetadata = {
            sessionId: current.fromSessionId ?? 'cli',
            name: current.fromName,
            cwd: current.fromCwd,
            ...(current.fromRunId === null ? {} : { runId: current.fromRunId }),
            tainted: current.tainted,
            trusted: current.trusted,
          };
          const enqueued = acceptEnqueue(current, sender);
          if (enqueued.kind === 'full') return { kind: 'inbox_full', message: current };
        }
        const nextState: PeerMessageState = decision === 'accept' ? 'delivered' : 'rejected';
        const changed = Number(sql.resolveHeld.run({ id, state: nextState, settledAt: clock.now() }).changes) === 1;
        if (!changed) {
          const raced = get(id);
          if (raced === undefined) return { kind: 'not_found' };
          return { kind: 'not_held', message: raced };
        }
        writers.sessionEvent.append(current.toSessionId, { type: 'peer.message.resolved', messageId: id, decision });
        const updated = get(id);
        if (updated === undefined) throw new Error(`peer_messages row ${id} vanished after resolve`);
        return { kind: 'resolved', message: updated };
      }),
    expireForSession: (sessionId) =>
      writers.transaction(() => Number(sql.expireForSession.run({ sessionId, settledAt: clock.now() }).changes)),
  };
};
