import type { DatabaseSync } from 'node:sqlite';
import { canonicalJson } from '@momonga/foundation';
import type { Clock, Random } from '@momonga/foundation';
import { CLIENT_STATES, boundPassed, clientEnding, clientRequestAnswer, clientlessChoice, detachAnswer, nextSeriesId, reconnectAnswer } from './client-decisions.ts';
import type { ClientEndingKind, ClientState } from './client-decisions.ts';
import { expectOneOf, expectStringRecord, readerFor } from './rows.ts';
import type { Row } from './rows.ts';
import type { AttachClientInput, AttachClientResult, ClientKind, ClientNamedRefusal, ClientRecord, ClientSource, ClientsStore, ClientValues, HostRow, HostRowInput } from './types.ts';

const TABLE = 'client_records';

const CLIENT_KINDS: readonly ClientKind[] = ['tui', 'print', 'acp', 'command'];

const RECORD_SOURCES: readonly Exclude<ClientSource, 'reconnect'>[] = ['startup', 'resume', 'clear', 'command'];

const ANNOUNCING_SOURCES: readonly ClientSource[] = ['startup', 'resume', 'clear'];

export type IdSeries = 'client' | 'run' | 'event';

export type StoredClient = ClientRecord & { moving: boolean; awaitingSince: number | null; lastAct: number };

const decodeClient = (row: Row): StoredClient => {
  const identity = String(row['client_id']);
  const reader = readerFor(TABLE, identity, row);
  const values = reader.nullableJson('values_json');
  return {
    clientId: reader.string('client_id'),
    sessionId: reader.nullableString('session_id'),
    kind: expectOneOf(TABLE, identity, 'kind', CLIENT_KINDS, reader.string('kind')),
    source: expectOneOf(TABLE, identity, 'source', RECORD_SOURCES, reader.string('source')),
    follows: reader.flag('follows'),
    values: values === null ? null : expectStringRecord(TABLE, identity, 'values_json', values),
    pid: reader.number('pid'),
    startedAt: reader.string('started_at'),
    state: expectOneOf(TABLE, identity, 'state', CLIENT_STATES, reader.string('state')),
    holder: reader.nullableNumber('holder'),
    moving: reader.flag('moving'),
    awaitingSince: reader.nullableNumber('awaiting_since'),
    lastAct: reader.number('last_act'),
  };
};

export const publicClient = ({ moving: _moving, awaitingSince: _awaitingSince, lastAct: _lastAct, ...record }: StoredClient): ClientRecord => record;

export type ClientTable = {
  get(clientId: string): StoredClient | undefined;
  stateOf(clientId: string | null): ClientState | undefined;
  nextId(series: IdSeries): string;
  answerRequest(clientId: string | undefined): { kind: 'served' } | ClientNamedRefusal;
  recordAct(clientId: string): void;
  choiceFor(sessionId: string): string | null;
  deleteValuesWhenDone(clientId: string): void;
};

const SERIES_TABLES = { client: 'id_series', run: 'id_series', event: 'event_id_series' } as const satisfies Record<IdSeries, string>;

type SeriesTable = (typeof SERIES_TABLES)[IdSeries];

const seriesStatementsOf = (db: DatabaseSync) => {
  const statementsOf = (table: SeriesTable) => ({
    lastId: db.prepare(`SELECT last_id FROM ${table} WHERE series = :series`),
    keepId: db.prepare(`INSERT INTO ${table} (series, last_id) VALUES (:series, :lastId) ON CONFLICT (series) DO UPDATE SET last_id = excluded.last_id`),
  });
  const series = statementsOf('id_series');
  const events = statementsOf('event_id_series');
  return { lastId: { id_series: series.lastId, event_id_series: events.lastId }, keepId: { id_series: series.keepId, event_id_series: events.keepId } };
};

export const createClientTable = (db: DatabaseSync, clock: Clock, random: Random): ClientTable => {
  const sql = {
    select: db.prepare(`SELECT * FROM ${TABLE} WHERE client_id = :clientId`),
    ...seriesStatementsOf(db),
    nextAct: db.prepare(`SELECT COALESCE(MAX(last_act), 0) + 1 AS next FROM ${TABLE}`),
    act: db.prepare(`UPDATE ${TABLE} SET last_act = :lastAct WHERE client_id = :clientId`),
    ofSession: db.prepare(`SELECT * FROM ${TABLE} WHERE session_id = :sessionId ORDER BY client_id`),
    deleteValues: db.prepare(
      `UPDATE ${TABLE} SET values_json = NULL
       WHERE client_id = :clientId AND state = 'closed' AND values_json IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM hook_rows r WHERE r.client_id = :clientId AND r.status IN ('waiting', 'running') AND r.values_json IS NOT NULL)`,
    ),
  };

  const get = (clientId: string): StoredClient | undefined => {
    const row = sql.select.get({ clientId });
    return row === undefined ? undefined : decodeClient(row);
  };

  const nextAct = (): number => {
    const row = sql.nextAct.get();
    if (row === undefined) throw new Error('could not compute the next act of the client records');
    return readerFor(TABLE, 'act', row).number('next');
  };

  return {
    get,
    stateOf: (clientId) => (clientId === null ? undefined : get(clientId)?.state),
    nextId: (series) => {
      const table = SERIES_TABLES[series];
      const row = sql.lastId[table].get({ series });
      const last = row === undefined ? null : readerFor(table, series, row).string('last_id');
      const id = nextSeriesId(last, clock.now(), random.bytes(10));
      sql.keepId[table].run({ series, lastId: id });
      return id;
    },
    answerRequest: (clientId) => {
      if (clientId === undefined) return { kind: 'served' };
      const answer = clientRequestAnswer(get(clientId)?.state);
      return answer.kind === 'served' ? answer : { kind: answer.code };
    },
    recordAct: (clientId) => {
      sql.act.run({ clientId, lastAct: nextAct() });
    },
    choiceFor: (sessionId) => clientlessChoice(sql.ofSession.all({ sessionId }).map(decodeClient)),
    deleteValuesWhenDone: (clientId) => {
      sql.deleteValues.run({ clientId });
    },
  };
};

export type ClientRowWriter = {
  writeRows(sessionId: string, rows: readonly HostRowInput[]): HostRow[];
  closeConditions(clientId: string): void;
};

export type ClientsDeps = {
  db: DatabaseSync;
  clock: Clock;
  table: ClientTable;
  generation: number | null;
  transaction: <T>(fn: () => T) => T;
  touch(sessionId: string): void;
  rows: ClientRowWriter;
  sessionExists(sessionId: string): boolean;
  announceStart(sessionId: string): boolean;
};

export const createClientsStore = (deps: ClientsDeps): ClientsStore => {
  const { db, clock, table, transaction, rows } = deps;
  const sql = {
    insert: db.prepare(
      `INSERT INTO ${TABLE} (client_id, session_id, kind, source, follows, values_json, pid, started_at, state, holder, moving, awaiting_since, last_act, created_at)
       VALUES (:clientId, :sessionId, :kind, :source, :follows, :values, :pid, :startedAt, 'open', :holder, 0, NULL, :lastAct, :createdAt)`,
    ),
    reopen: db.prepare(
      `UPDATE ${TABLE} SET follows = :follows, values_json = :values, pid = :pid, started_at = :startedAt, state = 'open', holder = :holder, moving = 0, awaiting_since = NULL
       WHERE client_id = :clientId`,
    ),
    setState: db.prepare(`UPDATE ${TABLE} SET state = :state, awaiting_since = :awaitingSince WHERE client_id = :clientId`),
    setMoving: db.prepare(`UPDATE ${TABLE} SET moving = 1 WHERE client_id = :clientId AND state <> 'closed'`),
    heldBy: db.prepare(`SELECT * FROM ${TABLE} WHERE holder = :holder AND state = 'open' ORDER BY client_id`),
    holders: db.prepare(`SELECT DISTINCT holder FROM ${TABLE} WHERE state = 'open' AND holder IS NOT NULL ORDER BY holder`),
    holdingSession: db.prepare(`SELECT 1 AS held FROM ${TABLE} WHERE session_id = :sessionId AND state IN ('open', 'awaiting') LIMIT 1`),
    awaiting: db.prepare(`SELECT * FROM ${TABLE} WHERE state = 'awaiting' AND awaiting_since IS NOT NULL ORDER BY client_id`),
  };

  const mustGet = (clientId: string): StoredClient => {
    const found = table.get(clientId);
    if (found === undefined) throw new Error(`client record ${clientId} vanished`);
    return found;
  };

  const rowsFor = (record: StoredClient, inputs: readonly HostRowInput[]): HostRow[] => {
    if (inputs.length === 0) return [];
    if (record.sessionId === null) throw new Error(`client record ${record.clientId} has no session, so no hook of a session event is written for it`);
    return rows.writeRows(record.sessionId, inputs.map((input) => ({ ...input, clientId: record.clientId })));
  };

  const end = (record: StoredClient, ending: ClientEndingKind, inputs: readonly HostRowInput[]): { state: ClientState; rows: HostRow[] } => {
    const next = clientEnding(record.state, { moving: record.moving }, ending);
    if (next.state === record.state) return { state: next.state, rows: [] };
    if (record.sessionId !== null) deps.touch(record.sessionId);
    if (next.state === 'awaiting') {
      sql.setState.run({ clientId: record.clientId, state: 'awaiting', awaitingSince: clock.now() });
      return { state: 'awaiting', rows: [] };
    }
    const written = next.sessionEnd ? rowsFor(record, inputs) : [];
    sql.setState.run({ clientId: record.clientId, state: next.state, awaitingSince: null });
    if (next.state === 'closed') {
      rows.closeConditions(record.clientId);
      table.deleteValuesWhenDone(record.clientId);
    }
    return { state: next.state, rows: written };
  };

  const valuesOf = (values: ClientValues): string => canonicalJson(values);

  const reconnect = (input: AttachClientInput, inputs: readonly HostRowInput[]): AttachClientResult => {
    const current = input.clientId === undefined ? undefined : table.get(input.clientId);
    const answer = reconnectAnswer(current?.state);
    if (answer.kind === 'refused') return answer;
    if (current === undefined) throw new Error('a reconnect was answered reopen for a record that was never issued');
    sql.reopen.run({ clientId: current.clientId, follows: input.follows ? 1 : 0, values: valuesOf(input.values), pid: input.pid, startedAt: input.startedAt, holder: deps.generation });
    const record = mustGet(current.clientId);
    return { kind: 'attached', record: publicClient(record), rows: rowsFor(record, inputs), replacedClosed: false };
  };

  const closeReplaced = (replaces: string | undefined, replaced: readonly HostRowInput[]): boolean => {
    const leaving = replaces === undefined ? undefined : table.get(replaces);
    if (leaving === undefined || detachAnswer(leaving.state) === 'unchanged') return false;
    end(leaving, 'detach', replaced);
    return true;
  };

  const open = (input: AttachClientInput, inputs: readonly HostRowInput[], replaced: readonly HostRowInput[]): AttachClientResult => {
    if (input.sessionId !== undefined && !deps.sessionExists(input.sessionId)) throw new Error(`a client attaches to the session ${input.sessionId}, which does not exist`);
    const replacedClosed = closeReplaced(input.replaces, replaced);
    const source = expectOneOf(TABLE, 'attach', 'source', RECORD_SOURCES, input.source);
    const clientId = table.nextId('client');
    sql.insert.run({
      clientId,
      sessionId: input.sessionId ?? null,
      kind: input.kind,
      source,
      follows: input.follows ? 1 : 0,
      values: valuesOf(input.values),
      pid: input.pid,
      startedAt: input.startedAt,
      holder: deps.generation,
      lastAct: 0,
      createdAt: clock.now(),
    });
    if (ANNOUNCING_SOURCES.includes(input.source)) {
      table.recordAct(clientId);
      if (input.sessionId !== undefined) deps.announceStart(input.sessionId);
    }
    const record = mustGet(clientId);
    return { kind: 'attached', record: publicClient(record), rows: rowsFor(record, inputs), replacedClosed };
  };

  return {
    attach: (input, attachRows = {}) =>
      transaction(() => (input.source === 'reconnect' ? reconnect(input, attachRows.rows ?? []) : open(input, attachRows.rows ?? [], attachRows.replacedRows ?? []))),
    get: (clientId) => {
      const found = table.get(clientId);
      return found === undefined ? undefined : publicClient(found);
    },
    detach: (clientId, _reason, inputs = []) =>
      transaction(() => {
        const record = table.get(clientId);
        if (record === undefined || detachAnswer(record.state) === 'unchanged') return { kind: 'unchanged' };
        return { kind: 'closed', rows: end(record, 'detach', inputs).rows };
      }),
    streamEnded: (clientId, endedBy, inputs = []) =>
      transaction(() => {
        const record = table.get(clientId);
        if (record === undefined) throw new Error(`the stream of client record ${clientId} ended, and no such record was issued`);
        if (record.state === 'closed') return 'already_closed';
        const { state } = end(record, endedBy === 'holder' ? 'holder_ended' : 'stream_ended', inputs);
        if (state === 'open') throw new Error(`the stream of client record ${clientId} ended and left it open`);
        return state;
      }),
    announceMove: (clientId) => {
      transaction(() => sql.setMoving.run({ clientId }));
    },
    holders: () => sql.holders.all().map((row) => readerFor(TABLE, 'holders', row).number('holder')),
    holdsSession: (sessionId) => sql.holdingSession.get({ sessionId }) !== undefined,
    holderGone: (generation) =>
      transaction(() =>
        sql.heldBy.all({ holder: generation }).map((row) => {
          const record = decodeClient(row);
          end(record, 'holder_gone', []);
          return record.clientId;
        }),
      ),
    expired: (boundMs) => {
      const now = clock.now();
      return sql.awaiting
        .all()
        .map(decodeClient)
        .filter((record) => boundPassed(record.state, record.awaitingSince, now, boundMs))
        .map(publicClient);
    },
    closeExpiredOne: (clientId, boundMs, inputs) =>
      transaction(() => {
        const record = table.get(clientId);
        if (record === undefined) throw new Error(`the expired client record ${clientId} vanished`);
        if (!boundPassed(record.state, record.awaitingSince, clock.now(), boundMs)) return false;
        end(record, 'bound_passed', inputs);
        return true;
      }),
  };
};
