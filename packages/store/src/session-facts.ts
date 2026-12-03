import type { DatabaseSync } from 'node:sqlite';
import { canonicalJson } from '@momonga/foundation';
import type { Clock } from '@momonga/foundation';
import type { RunEventPayload } from '@momonga/protocol';
import { storedHookExecutionOf } from './hook-records.ts';
import { HOOK_EVENTS } from '@momonga/protocol';
import { UNKNOWN_VALUE, readerFor, storedOneOf } from './rows.ts';
import type { DecodeContext } from './decode-context.ts';
import type { AnnounceStart } from './start-announcement.ts';
import type { Claim, LeaseLost, PendingContext, Run, SessionFactsStore, TakenStartOutcome } from './types.ts';

const HELD = 'held_start_outcomes';

export type TakingRun = { kind: 'taking'; run: Run } | { kind: 'not_taking' } | LeaseLost;

export type TakeHalt = { leading: readonly RunEventPayload[]; message: string };

export type SessionFactsDeps = {
  db: DatabaseSync;
  decodeContext: DecodeContext;
  announceStart: AnnounceStart;
  clock: Clock;
  transaction: <T>(fn: () => T) => T;
  takingRun(claim: Claim): TakingRun;
  appendToClaim(run: Run, payloads: readonly RunEventPayload[]): void;
  withHalt<T>(claim: Claim, plan: (run: Run) => TakeHalt | undefined, commit: (taking: TakingRun, halt: (halt: TakeHalt) => void) => T): Promise<T>;
  startPending(sessionId: string): boolean;
};

const haltMessageOf = (reason: string): string => (reason === '' ? 'a SessionStart hook stopped the run' : reason);

export const createSessionFacts = (deps: SessionFactsDeps): SessionFactsStore => {
  const { db, clock, transaction } = deps;
  const sql = {
    warn: db.prepare('INSERT INTO warned_servers (session_id, name) VALUES (:sessionId, :name) ON CONFLICT (session_id, name) DO NOTHING'),
    hold: db.prepare(`INSERT INTO ${HELD} (session_id, client_id, context, halt_reason, execution_json, created_at) VALUES (:sessionId, :clientId, :context, :haltReason, :execution, :createdAt)`),
    held: db.prepare(`SELECT * FROM ${HELD} WHERE session_id = :sessionId ORDER BY client_id, id`),
    deleteHeld: db.prepare(`DELETE FROM ${HELD} WHERE id = :id`),
    addContext: db.prepare('INSERT INTO pending_contexts (session_id, event, text, created_at) VALUES (:sessionId, :event, :text, :createdAt)'),
    contexts: db.prepare('SELECT id, event, text FROM pending_contexts WHERE session_id = :sessionId ORDER BY id'),
    deleteContext: db.prepare('DELETE FROM pending_contexts WHERE id = :id'),
  };

  type HeldEntry = { id: number; outcome: TakenStartOutcome };

  const heldEntriesOf = (sessionId: string): HeldEntry[] =>
    sql.held.all({ sessionId }).flatMap((row): HeldEntry[] => {
      const identity = String(row['id']);
      const reader = readerFor(HELD, identity, row);
      const context = reader.nullableString('context');
      const haltReason = reader.nullableString('halt_reason');
      const execution = storedHookExecutionOf(deps.decodeContext, HELD, identity, reader.json('execution_json'));
      if (execution === UNKNOWN_VALUE) return [];
      const outcome: TakenStartOutcome = {
        clientId: reader.string('client_id'),
        ...(context === null ? {} : { context }),
        ...(haltReason === null ? {} : { halt: { reason: haltReason } }),
        execution,
      };
      return [{ id: reader.number('id'), outcome }];
    });

  const heldOf = (sessionId: string): TakenStartOutcome[] => heldEntriesOf(sessionId).map((entry) => entry.outcome);

  type ContextEntry = { id: number; item: PendingContext };

  const contextEntriesOf = (sessionId: string): ContextEntry[] =>
    sql.contexts.all({ sessionId }).flatMap((row): ContextEntry[] => {
      const identity = String(row['id']);
      const reader = readerFor('pending_contexts', identity, row);
      const event = storedOneOf(deps.decodeContext, 'pending_contexts', identity, 'event', HOOK_EVENTS, reader.string('event'));
      return event === UNKNOWN_VALUE ? [] : [{ id: reader.number('id'), item: { event, text: reader.string('text') } }];
    });

  const recordsOf = (outcomes: readonly TakenStartOutcome[]): RunEventPayload[] => outcomes.map((outcome): RunEventPayload => ({ type: 'hook.completed', ...outcome.execution }));

  const haltOf = (outcomes: readonly TakenStartOutcome[]): TakeHalt | undefined => {
    const halt = outcomes.find((outcome) => outcome.halt !== undefined)?.halt;
    if (halt === undefined) return undefined;
    const message = haltMessageOf(halt.reason);
    return { leading: [...recordsOf(outcomes), { type: 'notice', level: 'warning', message: `Stopped by a SessionStart hook: ${message}`, code: 'hook_stopped' }], message };
  };

  return {
    announceStart: (sessionId) => transaction(() => deps.announceStart(sessionId)),
    warnUnreachable: (sessionId, name) => transaction(() => Number(sql.warn.run({ sessionId, name }).changes) === 1),
    holdStartOutcome: (sessionId, clientId, outcome) => {
      transaction(() =>
        sql.hold.run({
          sessionId,
          clientId,
          context: outcome.context ?? null,
          haltReason: outcome.halt?.reason ?? null,
          execution: canonicalJson(outcome.execution),
          createdAt: clock.now(),
        }),
      );
    },
    takeStartOutcomes: (claim, options) =>
      deps.withHalt(
        claim,
        (run) => (options?.applyHalt === false ? undefined : haltOf(heldOf(run.sessionId))),
        (taking, halt) => {
          if (taking.kind === 'lease_lost') return taking;
          if (taking.kind === 'not_taking') return { kind: 'taken', outcomes: [] };
          const entries = heldEntriesOf(taking.run.sessionId);
          if (entries.length === 0) return { kind: 'taken', outcomes: [] };
          for (const entry of entries) sql.deleteHeld.run({ id: entry.id });
          const outcomes = entries.map((entry) => entry.outcome);
          const halting = options?.applyHalt === false ? undefined : haltOf(outcomes);
          if (halting === undefined) deps.appendToClaim(taking.run, recordsOf(outcomes));
          else halt(halting);
          return { kind: 'taken', outcomes };
        },
      ),
    startPending: (sessionId) => deps.startPending(sessionId),
    addPendingContext: (sessionId, context) => {
      transaction(() => sql.addContext.run({ sessionId, event: context.event, text: context.text, createdAt: clock.now() }));
    },
    takePendingContext: async (claim) =>
      transaction(() => {
        const taking = deps.takingRun(claim);
        if (taking.kind === 'lease_lost') return taking;
        if (taking.kind === 'not_taking') return { kind: 'taken', items: [] };
        const entries = contextEntriesOf(taking.run.sessionId);
        for (const entry of entries) sql.deleteContext.run({ id: entry.id });
        return { kind: 'taken', items: entries.map((entry) => entry.item) };
      }),
  };
};
