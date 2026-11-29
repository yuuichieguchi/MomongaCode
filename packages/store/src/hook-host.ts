import type { DatabaseSync } from 'node:sqlite';
import { canonicalJson, uuidv7 } from '@momonga/foundation';
import type { Clock, Random } from '@momonga/foundation';
import { HOOK_EVENTS, PERMISSION_MODES } from '@momonga/protocol';
import type { HookEvent, MemoryOrigin, RunEventPayload, SessionEventPayload } from '@momonga/protocol';
import {
  CLIENT_STATES,
  HOST_ROW_KINDS,
  HOST_ROW_STATUSES,
  carriesClientValues,
  coldStartRowFate,
  daemonStart,
  orphanedRowFate,
  permissionRowHolds,
  queueAdmission,
  queueDropWarning,
  queueDropWarningScope,
  wakeRowHolds,
} from './client-decisions.ts';
import type { ClientState } from './client-decisions.ts';
import type { ClientTable } from './client-records.ts';
import { UNKNOWN_VALUE, corrupt, expectRecord, expectStringRecord, readerFor, storedOneOf } from './rows.ts';
import type { DecodeContext } from './decode-context.ts';
import type { AnnounceStart } from './start-announcement.ts';
import type { Row, Stored } from './rows.ts';
import type { ClientValues, DroppedHostRow, HookHostStore, KnownHostRow, KnownOccurrence, HostRecordEntry, HostRow, HostRowInput, HostRowsWritten, InboxRow, Occurrence, QueuedRunTerms } from './types.ts';

const ROWS = 'hook_rows';

const OCCURRENCES = 'hook_occurrences';

type Copy = { state: Stored<ClientState> | null; pid: number | null; startedAt: string | null; values: ClientValues | null };

type StoredRow = HostRow & { clientState: Stored<ClientState> | null; occurrenceId: string | null; generation: number | null };

type KnownRow = Omit<StoredRow, 'clientState'> & KnownHostRow & { clientState: ClientState | null };

const knownRowOf = (row: StoredRow): KnownRow | undefined => {
  const { kind, event, status, clientState, permissionMode } = row;
  if (kind === UNKNOWN_VALUE || event === UNKNOWN_VALUE || status === UNKNOWN_VALUE || clientState === UNKNOWN_VALUE || permissionMode === UNKNOWN_VALUE) return undefined;
  return { ...row, kind, event, status, clientState, permissionMode };
};

const mustKnowRow = (row: StoredRow): KnownRow => {
  const known = knownRowOf(row);
  if (known === undefined) throw new Error(`hook row ${row.id} holds a value this build does not know; it is left as it is`);
  return known;
};

const sqlSetOf = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const KNOWN_CLIENT_STATE_SQL = `(client_state IS NULL OR client_state IN (${sqlSetOf(CLIENT_STATES)}))`;

const KNOWN_ROW_SQL = `(kind IN (${sqlSetOf(HOST_ROW_KINDS)}) AND event IN (${sqlSetOf(HOOK_EVENTS)}) AND status IN (${sqlSetOf(HOST_ROW_STATUSES)}) AND ${KNOWN_CLIENT_STATE_SQL} AND permission_mode IN (${sqlSetOf(PERMISSION_MODES)}))`;

const KNOWN_OCCURRENCE_SQL = `(event IN (${sqlSetOf(HOOK_EVENTS)}) AND ${KNOWN_CLIENT_STATE_SQL})`;

type StoredOccurrence = Occurrence & { reached: boolean; queueDropped: boolean; copy: Copy };

const stringListOf = (identity: string, column: string, value: unknown): string[] => {
  if (!Array.isArray(value) || !value.every((entry): entry is string => typeof entry === 'string')) throw corrupt(ROWS, identity, `column ${column} must hold a list of strings`);
  return value;
};

const nullableState = (context: DecodeContext, table: string, identity: string, value: string | null): Stored<ClientState> | null =>
  value === null ? null : storedOneOf(context, table, identity, 'client_state', CLIENT_STATES, value);

const nullableValues = (table: string, identity: string, value: unknown): ClientValues | null => (value === null ? null : expectStringRecord(table, identity, 'values_json', value));

const decodeStoredRow = (context: DecodeContext, row: Row): StoredRow => {
  const identity = String(row['id']);
  const reader = readerFor(ROWS, identity, row);
  const approvalId = reader.nullableString('approval_id');
  const timeout = reader.nullableNumber('timeout');
  const hosts = reader.nullableJson('hosts_json');
  const keepEnv = reader.nullableJson('keep_env_json');
  return {
    id: reader.string('id'),
    sessionId: reader.string('session_id'),
    seq: reader.number('seq'),
    kind: storedOneOf(context, ROWS, identity, 'kind', HOST_ROW_KINDS, reader.string('kind')),
    event: storedOneOf(context, ROWS, identity, 'event', HOOK_EVENTS, reader.string('event')),
    command: reader.string('command'),
    payload: expectRecord(ROWS, identity, 'payload_json', reader.json('payload_json')),
    runId: reader.nullableString('run_id'),
    clientId: reader.nullableString('client_id'),
    cwd: reader.string('cwd'),
    permissionMode: storedOneOf(context, ROWS, identity, 'permission_mode', PERMISSION_MODES, reader.string('permission_mode')),
    ...(approvalId === null ? {} : { approvalId }),
    ...(timeout === null ? {} : { timeout }),
    ...(hosts === null ? {} : { hosts: stringListOf(identity, 'hosts_json', hosts) }),
    ...(keepEnv === null ? {} : { keepEnv: stringListOf(identity, 'keep_env_json', keepEnv) }),
    status: storedOneOf(context, ROWS, identity, 'status', HOST_ROW_STATUSES, reader.string('status')),
    clientPid: reader.nullableNumber('client_pid'),
    clientStartedAt: reader.nullableString('client_started_at'),
    eventId: reader.nullableString('event_id'),
    clientState: nullableState(context, ROWS, identity, reader.nullableString('client_state')),
    occurrenceId: reader.nullableString('occurrence_id'),
    generation: reader.nullableNumber('generation'),
  };
};

const publicRow = ({ clientState: _state, occurrenceId: _occurrence, generation: _generation, ...row }: StoredRow): HostRow => row;

const publicKnownRow = ({ clientState: _state, occurrenceId: _occurrence, generation: _generation, ...row }: KnownRow): KnownHostRow => row;

const decodeStoredOccurrence = (context: DecodeContext, row: Row): StoredOccurrence => {
  const identity = String(row['id']);
  const reader = readerFor(OCCURRENCES, identity, row);
  const clientPid = reader.nullableNumber('client_pid');
  const clientStartedAt = reader.nullableString('client_started_at');
  return {
    id: reader.string('id'),
    sessionId: reader.string('session_id'),
    seq: reader.number('seq'),
    event: storedOneOf(context, OCCURRENCES, identity, 'event', HOOK_EVENTS, reader.string('event')),
    payload: expectRecord(OCCURRENCES, identity, 'payload_json', reader.json('payload_json')),
    runId: reader.string('run_id'),
    subjectRunId: reader.string('subject_run_id'),
    clientId: reader.nullableString('client_id'),
    clientPid,
    clientStartedAt,
    eventId: reader.nullableString('event_id'),
    reached: reader.flag('reached'),
    queueDropped: reader.flag('queue_dropped'),
    copy: {
      state: nullableState(context, OCCURRENCES, identity, reader.nullableString('client_state')),
      pid: clientPid,
      startedAt: clientStartedAt,
      values: nullableValues(OCCURRENCES, identity, reader.nullableJson('values_json')),
    },
  };
};

const publicOccurrence = ({ reached: _reached, queueDropped: _queueDropped, copy: _copy, ...occurrence }: StoredOccurrence): Occurrence => occurrence;

const knownOccurrenceOf = (stored: StoredOccurrence): KnownOccurrence => {
  const occurrence = publicOccurrence(stored);
  const { event } = occurrence;
  if (event === UNKNOWN_VALUE || stored.copy.state === UNKNOWN_VALUE) throw new Error(`hook occurrence ${occurrence.id} holds a value this build does not know; it is left as it is`);
  return { ...occurrence, event };
};

export type OccurrenceInput = { sessionId: string; event: HookEvent; payload: Record<string, unknown>; runId: string; subjectRunId: string; clientId: string | null };

export type HookHostDeps = {
  db: DatabaseSync;
  decodeContext: DecodeContext;
  announceStart: AnnounceStart;
  touch(sessionId: string): void;
  clock: Clock;
  random: Random;
  clients: ClientTable;
  generation: number | null;
  transaction: <T>(fn: () => T) => T;
  approvalPending(approvalId: string): boolean;
  runIsTerminal(runId: string): { terminal: boolean; sessionId: string };
  appendToRun(runId: string, payloads: readonly RunEventPayload[]): void;
  appendSessionEvent(sessionId: string, payload: SessionEventPayload): void;
  originOf(sessionId: string): Promise<MemoryOrigin>;
  inboxFull(sessionId: string): boolean;
  addQueued(sessionId: string, input: { text: string; terms: QueuedRunTerms; origin: MemoryOrigin; clientId: string | null }): InboxRow;
};

export type HookRows = {
  store: HookHostStore;
  writeRows(sessionId: string, rows: readonly HostRowInput[]): HostRowsWritten;
  closeConditions(clientId: string): void;
  approvalSettled(approvalId: string): void;
  writeOccurrence(input: OccurrenceInput): void;
  subagentStarted(subjectRunId: string): boolean;
  startPending(sessionId: string): boolean;
};

export const createHookRows = (deps: HookHostDeps): HookRows => {
  const { db, clock, random, clients, transaction } = deps;
  const decodeRow = (row: Row): StoredRow => decodeStoredRow(deps.decodeContext, row);
  const decodeOccurrence = (row: Row): StoredOccurrence => decodeStoredOccurrence(deps.decodeContext, row);
  const knownRows = (rows: readonly Row[]): KnownRow[] => rows.map((row) => mustKnowRow(decodeRow(row)));
  const knownOccurrences = (rows: readonly Row[]): KnownOccurrence[] => rows.map((row) => knownOccurrenceOf(decodeOccurrence(row)));
  const sql = {
    nextSeq: db.prepare(
      `SELECT MAX(COALESCE((SELECT MAX(seq) FROM ${ROWS} WHERE session_id = :sessionId), 0), COALESCE((SELECT MAX(seq) FROM ${OCCURRENCES} WHERE session_id = :sessionId), 0)) + 1 AS next`,
    ),
    insertRow: db.prepare(
      `INSERT INTO ${ROWS} (id, session_id, seq, position, kind, event, command, payload_json, run_id, client_id, approval_id, timeout, hosts_json, keep_env_json, cwd, permission_mode,
                            client_state, client_pid, client_started_at, values_json, occurrence_id, event_id, status, generation, created_at)
       VALUES (:id, :sessionId, :seq, :position, :kind, :event, :command, :payload, :runId, :clientId, :approvalId, :timeout, :hosts, :keepEnv, :cwd, :permissionMode,
               :clientState, :clientPid, :clientStartedAt, :values, :occurrenceId, :eventId, 'waiting', NULL, :createdAt)`,
    ),
    row: db.prepare(`SELECT * FROM ${ROWS} WHERE id = :id`),
    rowsOf: db.prepare(`SELECT * FROM ${ROWS} WHERE session_id = :sessionId ORDER BY seq, position`),
    startRow: db.prepare(`UPDATE ${ROWS} SET status = 'running', generation = :generation WHERE id = :id AND status = 'waiting'`),
    releaseRow: db.prepare(`UPDATE ${ROWS} SET status = 'waiting', generation = NULL WHERE id = :id AND status = 'running'`),
    endRow: db.prepare(
      `UPDATE ${ROWS} SET status = :status, generation = NULL, values_json = NULL, client_pid = NULL, client_started_at = NULL WHERE id = :id AND status IN ('waiting', 'running')`,
    ),
    claimIdentity: db.prepare('INSERT INTO hook_event_writes (run_id, event, key) VALUES (:runId, :event, :key) ON CONFLICT (run_id, event, key) DO NOTHING'),
    warned: db.prepare('INSERT INTO hook_queue_warnings (session_id, run_id, client_id) VALUES (:sessionId, :runId, :clientId) ON CONFLICT DO NOTHING'),
    insertOccurrence: db.prepare(
      `INSERT INTO ${OCCURRENCES} (id, session_id, seq, event, payload_json, run_id, subject_run_id, client_id, client_state, client_pid, client_started_at, values_json, event_id, reached, queue_dropped, created_at)
       VALUES (:id, :sessionId, :seq, :event, :payload, :runId, :subjectRunId, :clientId, :clientState, :clientPid, :clientStartedAt, :values, :eventId, 0, 0, :createdAt)`,
    ),
    occurrence: db.prepare(`SELECT * FROM ${OCCURRENCES} WHERE id = :id`),
    occurrencesOf: db.prepare(`SELECT * FROM ${OCCURRENCES} WHERE session_id = :sessionId ORDER BY seq`),
    reachOccurrence: db.prepare(`UPDATE ${OCCURRENCES} SET reached = 1 WHERE id = :id AND reached = 0`),
    generationStarted: db.prepare('SELECT generation FROM generation_starts WHERE generation = :generation'),
    recordGenerationStart: db.prepare('INSERT INTO generation_starts (generation) VALUES (:generation)'),
    deleteOccurrenceCopy: db.prepare(
      `UPDATE ${OCCURRENCES} SET values_json = NULL, client_pid = NULL, client_started_at = NULL
       WHERE id = :id AND reached = 1
         AND NOT EXISTS (SELECT 1 FROM ${ROWS} r WHERE r.occurrence_id = :id AND r.status IN ('waiting', 'running'))`,
    ),
  };

  const actingStatementsOf = (knownRow: string, knownOccurrence: string) => ({
    waiting: db.prepare(`SELECT * FROM ${ROWS} WHERE status = 'waiting' AND ${knownRow} ORDER BY session_id, seq, position`),
    waitingQueue: db.prepare(`SELECT * FROM ${ROWS} WHERE session_id = :sessionId AND kind = 'queue' AND status = 'waiting' AND ${knownRow} ORDER BY seq, position`),
    queueHead: db.prepare(`SELECT * FROM ${ROWS} WHERE session_id = :sessionId AND kind = 'queue' AND status = 'waiting' AND ${knownRow} ORDER BY seq, position LIMIT 1`),
    queueRunning: db.prepare(`SELECT * FROM ${ROWS} WHERE session_id = :sessionId AND kind = 'queue' AND status = 'running' AND ${knownRow} ORDER BY seq, position LIMIT 1`),
    runningQueues: db.prepare(`SELECT * FROM ${ROWS} WHERE kind = 'queue' AND status = 'running' AND ${knownRow} ORDER BY session_id, seq, position`),
    runningOf: db.prepare(`SELECT * FROM ${ROWS} WHERE status = 'running' AND generation = :generation AND ${knownRow} ORDER BY session_id, seq, position`),
    unfinished: db.prepare(`SELECT * FROM ${ROWS} WHERE status IN ('waiting', 'running') AND ${knownRow} ORDER BY session_id, seq, position`),
    waitingOfClient: db.prepare(`SELECT * FROM ${ROWS} WHERE client_id = :clientId AND status = 'waiting' AND kind IN ('wake', 'permission') AND ${knownRow} ORDER BY seq, position`),
    waitingOfApproval: db.prepare(`SELECT * FROM ${ROWS} WHERE approval_id = :approvalId AND kind = 'permission' AND status = 'waiting' AND ${knownRow} ORDER BY seq, position`),
    unfinishedPermission: db.prepare(`SELECT * FROM ${ROWS} WHERE approval_id = :approvalId AND kind = 'permission' AND status IN ('waiting', 'running') AND ${knownRow} ORDER BY seq, position`),
    startPending: db.prepare(`SELECT * FROM ${ROWS} WHERE session_id = :sessionId AND event = 'SessionStart' AND kind = 'event' AND status IN ('waiting', 'running') AND ${knownRow} ORDER BY seq, position`),
    unreached: db.prepare(`SELECT * FROM ${OCCURRENCES} WHERE reached = 0 AND ${knownOccurrence} ORDER BY session_id, seq`),
    undroppedUnreached: db.prepare(`SELECT * FROM ${OCCURRENCES} WHERE reached = 0 AND queue_dropped = 0 AND ${knownOccurrence} ORDER BY session_id, seq`),
    dropUnreachedQueues: db.prepare(`UPDATE ${OCCURRENCES} SET queue_dropped = 1 WHERE reached = 0 AND queue_dropped = 0 AND ${knownOccurrence}`),
    subagentStarted: db.prepare(`SELECT * FROM ${OCCURRENCES} WHERE subject_run_id = :subjectRunId AND event = 'SubagentStart' AND ${knownOccurrence} ORDER BY seq`),
  });
  const actingInNewer = actingStatementsOf(KNOWN_ROW_SQL, KNOWN_OCCURRENCE_SQL);
  const actingInCurrent = actingStatementsOf('TRUE', 'TRUE');
  const acting = () => (deps.decodeContext.databaseIsNewer() ? actingInNewer : actingInCurrent);

  const nextSeq = (sessionId: string): number => {
    const row = sql.nextSeq.get({ sessionId });
    if (row === undefined) throw new Error(`could not compute the next hook seq of session ${sessionId}`);
    return readerFor(ROWS, sessionId, row).number('next');
  };

  const findRow = (id: string): StoredRow | undefined => {
    const row = sql.row.get({ id });
    return row === undefined ? undefined : decodeRow(row);
  };

  const mustRow = (id: string): StoredRow => {
    const found = findRow(id);
    if (found === undefined) throw new Error(`hook row ${id} does not exist`);
    return found;
  };

  const findOccurrence = (id: string): StoredOccurrence | undefined => {
    const row = sql.occurrence.get({ id });
    return row === undefined ? undefined : decodeOccurrence(row);
  };

  const copyOf = (clientId: string | null): Copy => {
    const record = clientId === null ? undefined : clients.get(clientId);
    if (record === undefined) return { state: null, pid: null, startedAt: null, values: null };
    if (!carriesClientValues(record.state)) return { state: record.state, pid: null, startedAt: null, values: null };
    return { state: record.state, pid: record.pid, startedAt: record.startedAt, values: record.values };
  };

  const wakeHolds = (clientId: string | null): boolean => wakeRowHolds(clientId === null ? undefined : clients.get(clientId));

  const conditionHolds = (row: KnownRow): boolean => {
    switch (row.kind) {
      case 'queue':
      case 'event':
        return row.status === 'waiting' || row.status === 'running';
      case 'permission':
        return permissionRowHolds({
          approvalPending: row.approvalId !== undefined && deps.approvalPending(row.approvalId),
          clientAtAnnouncement: row.clientState ?? undefined,
          clientNow: clients.stateOf(row.clientId),
        });
      case 'wake':
        return wakeHolds(row.clientId);
    }
  };

  const permissionRowsEnded = (row: StoredRow): boolean => {
    if (row.kind !== 'permission' || row.approvalId === undefined) return false;
    if (knownRows(acting().unfinishedPermission.all({ approvalId: row.approvalId })).length > 0 || !deps.approvalPending(row.approvalId)) return false;
    if (row.runId === null) throw new Error(`the PermissionRequest row ${row.id} names no run`);
    deps.appendToRun(row.runId, [{ type: 'tool.permission.hooks_ended', approvalId: row.approvalId }]);
    return true;
  };

  const endRow = (row: StoredRow, status: 'done' | 'dropped'): boolean => {
    if (Number(sql.endRow.run({ id: row.id, status }).changes) !== 1) throw new Error(`hook row ${row.id} is ${row.status} and cannot end`);
    deps.touch(row.sessionId);
    if (row.clientId !== null) clients.deleteValuesWhenDone(row.clientId);
    if (row.occurrenceId !== null) sql.deleteOccurrenceCopy.run({ id: row.occurrenceId });
    return permissionRowsEnded(row);
  };

  const dropWarningOf = (row: StoredRow): string | null => {
    const scope = queueDropWarningScope(row);
    const owed = scope === null || Number(sql.warned.run({ sessionId: row.sessionId, ...scope }).changes) === 1;
    return owed ? queueDropWarning(row.command, row.event) : null;
  };

  const admitQueued = (sessionId: string): DroppedHostRow[] => {
    const waiting = knownRows(acting().waitingQueue.all({ sessionId }));
    const { drop } = queueAdmission(waiting.map((row) => row.id));
    const dropped = waiting.find((row) => row.id === drop);
    if (dropped === undefined) return [];
    endRow(dropped, 'dropped');
    return [{ row: publicRow(mustRow(dropped.id)), warning: dropWarningOf(dropped) }];
  };

  const insertRow = (sessionId: string, place: { seq: number; position: number }, input: HostRowInput, copy: Copy, firing: { occurrenceId: string | null; eventId: string | null }): HostRow => {
    const id = uuidv7(clock, random);
    deps.touch(sessionId);
    sql.insertRow.run({
      id,
      sessionId,
      seq: place.seq,
      position: place.position,
      kind: input.kind,
      event: input.event,
      command: input.command,
      payload: canonicalJson(input.payload),
      runId: input.runId,
      clientId: input.clientId,
      approvalId: input.approvalId ?? null,
      timeout: input.timeout ?? null,
      hosts: input.hosts === undefined ? null : canonicalJson(input.hosts),
      keepEnv: input.keepEnv === undefined ? null : canonicalJson(input.keepEnv),
      cwd: input.cwd,
      permissionMode: input.permissionMode,
      clientState: copy.state,
      clientPid: copy.pid,
      clientStartedAt: copy.startedAt,
      values: copy.values === null ? null : canonicalJson(copy.values),
      occurrenceId: firing.occurrenceId,
      eventId: firing.eventId,
      createdAt: clock.now(),
    });
    return publicRow(mustRow(id));
  };

  const eventIdsOfFiring = (given: string | undefined): ((event: HookEvent) => string) => {
    const issued = new Map<HookEvent, string>();
    return (event) => {
      if (given !== undefined) return given;
      const known = issued.get(event);
      if (known !== undefined) return known;
      const id = clients.nextId('event');
      issued.set(event, id);
      return id;
    };
  };

  const writeAll = (sessionId: string, inputs: readonly HostRowInput[], from: StoredOccurrence | undefined, givenEventId?: string): HostRowsWritten => {
    const eventIdOf = eventIdsOfFiring(givenEventId);
    const written: HostRow[] = [];
    const dropped: DroppedHostRow[] = [];
    for (const input of inputs) {
      if (from?.queueDropped === true && input.kind === 'queue') continue;
      if (input.kind === 'wake' && !wakeHolds(input.clientId)) continue;
      if (input.kind === 'queue') dropped.push(...admitQueued(sessionId));
      const place = from === undefined ? { seq: nextSeq(sessionId), position: 0 } : { seq: from.seq, position: written.length };
      const firing = from === undefined ? { occurrenceId: null, eventId: eventIdOf(input.event) } : { occurrenceId: from.id, eventId: from.eventId };
      written.push(insertRow(sessionId, place, input, from === undefined ? copyOf(input.clientId) : from.copy, firing));
    }
    return { written, dropped };
  };

  type QueueHeads = (row: KnownRow) => boolean;

  const queueHeadsAmong = (waiting: readonly KnownRow[]): QueueHeads => {
    const running = new Set(knownRows(acting().runningQueues.all()).map((queued) => queued.sessionId));
    const heads = new Map<string, string>();
    for (const queued of waiting) if (queued.kind === 'queue' && !heads.has(queued.sessionId)) heads.set(queued.sessionId, queued.id);
    return (row) => !running.has(row.sessionId) && heads.get(row.sessionId) === row.id;
  };

  const isQueueHeadOfItsSession: QueueHeads = (row) => {
    if (knownRows(acting().queueRunning.all({ sessionId: row.sessionId })).length > 0) return false;
    const [head] = knownRows(acting().queueHead.all({ sessionId: row.sessionId }));
    return head !== undefined && head.id === row.id;
  };

  const runnable = (row: KnownRow, isQueueHead: QueueHeads): boolean => row.status === 'waiting' && conditionHolds(row) && (row.kind !== 'queue' || isQueueHead(row));

  const mustRunBy = (rowId: string, generation: number): KnownRow => {
    const row = mustKnowRow(mustRow(rowId));
    if (row.status !== 'running' || row.generation !== generation) throw new Error(`hook row ${rowId} is ${row.status} and not run by generation ${generation}`);
    return row;
  };

  const settle = (row: KnownRow): void => {
    if (conditionHolds(row)) {
      sql.releaseRow.run({ id: row.id });
      deps.touch(row.sessionId);
      return;
    }
    endRow(row, 'done');
  };

  const ownGeneration = (): number => {
    if (deps.generation === null) throw new Error('the store was opened with no generation, so the start of a generation cannot be recorded');
    return deps.generation;
  };

  const dropAtDaemonStart = (): void => {
    for (const row of knownRows(acting().unfinished.all())) {
      if (row.status !== 'waiting' && row.status !== 'running') continue;
      if (coldStartRowFate(row.kind, row.status) === 'drop') endRow(row, 'dropped');
    }
    knownOccurrences(acting().undroppedUnreached.all());
    acting().dropUnreachedQueues.run();
  };

  const recordResult = (target: { runId: string } | { sessionId: string }, entry: HostRecordEntry): { kind: 'run' } | { kind: 'session' } => {
    const payload = entry.type === 'hook' ? ({ type: 'hook.completed', ...entry.execution } as const) : ({ type: 'notice', level: 'warning', message: entry.message } as const);
    if ('runId' in target) {
      const run = deps.runIsTerminal(target.runId);
      if (!run.terminal) {
        deps.appendToRun(target.runId, [payload]);
        return { kind: 'run' };
      }
      deps.appendSessionEvent(run.sessionId, payload);
      return { kind: 'session' };
    }
    deps.appendSessionEvent(target.sessionId, payload);
    return { kind: 'session' };
  };

  const store: HookHostStore = {
    issueEventId: () => transaction(() => clients.nextId('event')),
    write: (sessionId, inputs, options = {}) =>
      transaction(() => {
        const { identity } = options;
        if (identity !== undefined && Number(sql.claimIdentity.run(identity).changes) !== 1) return { written: [], dropped: [] };
        const written = writeAll(sessionId, inputs, undefined, options.eventId);
        if (options.announceStart === true) deps.announceStart(sessionId);
        return written;
      }),
    rowsOf: (sessionId) => sql.rowsOf.all({ sessionId }).map((row) => publicRow(decodeRow(row))),
    get: (rowId) => {
      const found = findRow(rowId);
      return found === undefined ? undefined : publicRow(found);
    },
    startable: (_generation) => {
      const waiting = knownRows(acting().waiting.all());
      const isQueueHead = queueHeadsAmong(waiting);
      return waiting.filter((row) => runnable(row, isQueueHead)).map(publicKnownRow);
    },
    start: (rowId, generation) =>
      transaction(() => {
        const row = knownRowOf(mustRow(rowId));
        if (row === undefined || !runnable(row, isQueueHeadOfItsSession) || Number(sql.startRow.run({ id: rowId, generation }).changes) !== 1) return { kind: 'not_runnable' };
        return { kind: 'started', row: publicKnownRow(mustKnowRow(mustRow(rowId))) };
      }),
    finish: (rowId, generation, _ending) =>
      transaction(() => {
        const row = mustRunBy(rowId, generation);
        const holds = conditionHolds(row);
        return { kind: holds ? 'recorded' : 'condition_ended', permissionRowsEnded: endRow(row, 'done') };
      }),
    release: (rowId, generation) => {
      transaction(() => settle(mustRunBy(rowId, generation)));
    },
    generationGone: (generation, rowIds) => {
      transaction(() => {
        for (const row of knownRows(acting().runningOf.all({ generation }))) {
          if (rowIds !== undefined && !rowIds.includes(row.id)) continue;
          if (orphanedRowFate(row.kind) === 'drop') endRow(row, 'dropped');
          else settle(row);
        }
      });
    },
    generationStarted: (othersLive) =>
      transaction(() => {
        const generation = ownGeneration();
        const startedBefore = sql.generationStarted.get({ generation }) !== undefined;
        const daemon = daemonStart(startedBefore, othersLive);
        if (daemon) dropAtDaemonStart();
        if (!startedBefore) sql.recordGenerationStart.run({ generation });
        return daemon;
      }),
    runningBy: (generation) => knownRows(acting().runningOf.all({ generation })).map((row) => row.id),
    conditionHolds: (rowId) => conditionHolds(mustKnowRow(mustRow(rowId))),
    valuesOf: (rowId) => {
      const row = sql.row.get({ id: rowId });
      if (row === undefined) throw new Error(`hook row ${rowId} does not exist`);
      return nullableValues(ROWS, rowId, readerFor(ROWS, rowId, row).nullableJson('values_json'));
    },
    wake: async (rowId, generation, input) => {
      const origin = await deps.originOf(mustRow(rowId).sessionId);
      return transaction(() => {
        const row = mustRunBy(rowId, generation);
        if (!conditionHolds(row)) {
          endRow(row, 'done');
          return { kind: 'condition_ended' };
        }
        if (deps.inboxFull(row.sessionId)) {
          endRow(row, 'done');
          return { kind: 'refused' };
        }
        const added = deps.addQueued(row.sessionId, { text: input.text, terms: input.run, origin, clientId: row.clientId });
        endRow(row, 'done');
        return { kind: 'accepted', row: added };
      });
    },
    occurrences: (sessionId) => sql.occurrencesOf.all({ sessionId }).map((row) => publicOccurrence(decodeOccurrence(row))),
    unreached: () => knownOccurrences(acting().unreached.all()),
    reach: (occurrenceId, inputs) =>
      transaction(() => {
        const occurrence = findOccurrence(occurrenceId);
        if (occurrence === undefined) throw new Error(`hook occurrence ${occurrenceId} does not exist`);
        if (occurrence.event === UNKNOWN_VALUE || occurrence.copy.state === UNKNOWN_VALUE) throw new Error(`hook occurrence ${occurrenceId} holds a value this build does not know; it is left as it is`);
        if (Number(sql.reachOccurrence.run({ id: occurrenceId }).changes) !== 1) return { written: [], dropped: [] };
        const result = writeAll(occurrence.sessionId, inputs, occurrence);
        sql.deleteOccurrenceCopy.run({ id: occurrenceId });
        return result;
      }),
    occurrenceValuesOf: (occurrenceId) => {
      const occurrence = findOccurrence(occurrenceId);
      if (occurrence === undefined) throw new Error(`hook occurrence ${occurrenceId} does not exist`);
      return occurrence.copy.values;
    },
    record: (target, entry) => transaction(() => recordResult(target, entry)),
  };

  return {
    store,
    writeRows: (sessionId, inputs) => writeAll(sessionId, inputs, undefined),
    closeConditions: (clientId) => {
      for (const row of knownRows(acting().waitingOfClient.all({ clientId }))) if (!conditionHolds(row)) endRow(row, 'done');
    },
    approvalSettled: (approvalId) => {
      for (const row of knownRows(acting().waitingOfApproval.all({ approvalId }))) if (!conditionHolds(row)) endRow(row, 'done');
    },
    writeOccurrence: (input) => {
      const copy = copyOf(input.clientId);
      sql.insertOccurrence.run({
        id: uuidv7(clock, random),
        sessionId: input.sessionId,
        seq: nextSeq(input.sessionId),
        event: input.event,
        payload: canonicalJson(input.payload),
        runId: input.runId,
        subjectRunId: input.subjectRunId,
        clientId: input.clientId,
        clientState: copy.state,
        clientPid: copy.pid,
        clientStartedAt: copy.startedAt,
        values: copy.values === null ? null : canonicalJson(copy.values),
        eventId: clients.nextId('event'),
        createdAt: clock.now(),
      });
    },
    subagentStarted: (subjectRunId) => knownOccurrences(acting().subagentStarted.all({ subjectRunId })).length > 0,
    startPending: (sessionId) => knownRows(acting().startPending.all({ sessionId })).length > 0,
  };
};

