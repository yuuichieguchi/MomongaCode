import type { DatabaseSync } from 'node:sqlite';
import {
  canonicalJson,
  computeChainMac,
  createUnsealedProvenanceKeyProvider,
  immediateTx,
  joinedTx,
  readTx,
  sha256Hex,
  uuidv7,
  verifyChainMac,
} from '@momonga/foundation';
import type { Clock, ProvenanceKeyProvider, ProvenanceKeyStatus, Random } from '@momonga/foundation';
import {
  DEFAULT_MEMORY_KIND,
  MEMORY_AUTHORITIES,
  MEMORY_EVIDENCE_KINDS,
  MEMORY_KINDS,
  MEMORY_ORIGINS,
  MEMORY_SCOPES,
  MEMORY_STATES,
  MEMORY_STATUSES,
  PROVENANCE_SEALS,
} from '@momonga/protocol';
import type {
  MemoryAuthority,
  MemoryEvidence,
  MemoryOrigin,
  MemoryScope,
  MemorySealStatus,
  MemorySource,
  MemoryState,
  MemoryStatus,
  MemoryVerificationFinding,
  MemoryVerificationReport,
  ProvenanceSeal,
  Stored,
  StoredMemoryEvidence,
  StoredMemorySource,
} from '@momonga/protocol';
import { UNKNOWN_VALUE, corrupt, readerFor, storedOneOf } from './rows.ts';
import type { DecodeContext } from './decode-context.ts';
import type { Row, RowReader } from './rows.ts';
import { createDerivedSnapshot } from './derived-repair.ts';
import { revisionChain } from './revision-chain.ts';
import { asciiLower, instrFilters, partitionTerms, quoted } from './search-terms.ts';
import { MEMORY_MATCH_LIMIT, MEMORY_SCAN_LIMIT } from './memory-constants.ts';
import type { MemoryChange, MemoryRecord, MemoryStore, MemoryVisibility, RecallCursor, RecallPage, SaveMemoryInput } from './types.ts';

const REFLECTION_SOURCE_STEP = 0;

const REFLECTION_SOURCE_SEQ = 0;

const REFLECTION_CALL_ID = /^reflection:(\d+)$/;

const SOURCE_KINDS = ['tool', 'reflection', 'command'] as const;

const decodeSource = (context: DecodeContext, identity: string, reader: RowReader): StoredMemorySource => {
  const kind = storedOneOf(context, 'memories', identity, 'source_kind', SOURCE_KINDS, reader.string('source_kind'));
  if (kind === UNKNOWN_VALUE) return { kind };
  if (kind === 'command') return { kind, at: reader.number('created_at') };
  const sessionId = reader.string('source_session_id');
  const runId = reader.string('source_run_id');
  const callId = reader.string('source_call_id');
  if (kind === 'tool') return { kind, sessionId, runId, step: reader.number('source_step'), callId, seq: reader.number('source_seq') };
  const match = REFLECTION_CALL_ID.exec(callId);
  if (match === null) throw corrupt('memories', identity, `reflection source_call_id ${callId} does not name an ordinal`);
  return { kind, sessionId, runId, ordinal: Number(match[1]) };
};

const decodeStringList = (identity: string, reader: RowReader, column: string): string[] => {
  const value = reader.json(column);
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) throw corrupt('memories', identity, `column ${column} must be a JSON array of strings`);
  return value as string[];
};

const checkEvidenceOf = (reader: RowReader): StoredMemoryEvidence => {
  const recorded = { runId: reader.string('run_id'), seq: reader.number('seq'), command: reader.string('command'), exitCode: reader.number('exit_code') };
  const conditionId = reader.nullableString('condition_id');
  if (conditionId === null) return { kind: 'check', ...recorded, modelCallId: reader.string('call_id') };
  const ledgerSeq = reader.nullableNumber('ledger_seq');
  const ledgerMac = reader.nullableString('ledger_mac');
  return {
    kind: 'check',
    ...recorded,
    conditionId,
    ...(ledgerSeq === null ? {} : { ledgerSeq }),
    ...(ledgerMac === null ? {} : { ledgerMac }),
  };
};

const decodeEvidence = (context: DecodeContext, memoryId: string, row: Row): StoredMemoryEvidence => {
  const identity = `${memoryId}/${String(row['ordinal'])}`;
  const reader = readerFor('memory_evidence', identity, row);
  const kind = storedOneOf(context, 'memory_evidence', identity, 'kind', MEMORY_EVIDENCE_KINDS, reader.string('kind'));
  switch (kind) {
    case UNKNOWN_VALUE:
      return { kind };
    case 'file':
      return { kind, project: reader.string('project'), path: reader.string('path'), sha256: reader.string('sha256') };
    case 'commit':
      return { kind, sha: reader.string('sha') };
    case 'check':
      return checkEvidenceOf(reader);
  }
};

const decodeObservedStatus = (context: DecodeContext, identity: string, reader: RowReader): Stored<MemoryStatus> | null => {
  const status = reader.nullableString('observed_status');
  return status === null ? null : storedOneOf(context, 'memories', identity, 'observed_status', MEMORY_STATUSES, status);
};

const decodeMemory = (context: DecodeContext, row: Row, evidence: StoredMemoryEvidence[], supersededBy: string[]): MemoryRecord => {
  const identity = String(row['id']);
  const reader = readerFor('memories', identity, row);
  const scope = storedOneOf(context, 'memories', identity, 'scope', MEMORY_SCOPES, reader.string('scope'));
  const origin = storedOneOf(context, 'memories', identity, 'origin', MEMORY_ORIGINS, reader.string('origin'));
  const project = reader.nullableString('project');
  if (scope !== UNKNOWN_VALUE && (scope === 'project') !== (project !== null)) throw corrupt('memories', identity, `scope ${scope} does not match project ${String(project)}`);
  return {
    id: reader.string('id'),
    scope,
    origin,
    project,
    text: reader.string('text'),
    source: decodeSource(context, identity, reader),
    createdAt: reader.number('created_at'),
    keptAt: reader.number('kept_at'),
    kind: storedOneOf(context, 'memories', identity, 'kind', MEMORY_KINDS, reader.string('kind')),
    state: storedOneOf(context, 'memories', identity, 'state', MEMORY_STATES, reader.string('state')),
    duplicateOf: reader.nullableString('duplicate_of'),
    supersedes: decodeStringList(identity, reader, 'supersedes_json'),
    supersededBy,
    retiredAt: reader.nullableNumber('retired_at'),
    contributedAt: reader.nullableNumber('contributed_at'),
    observedStatus: decodeObservedStatus(context, identity, reader),
    keptByClassifier: reader.nullableString('kept_by_classifier'),
    authority: storedOneOf(context, 'memories', identity, 'authority', MEMORY_AUTHORITIES, reader.string('authority')),
    seal: storedOneOf(context, 'memories', identity, 'seal', PROVENANCE_SEALS, reader.string('seal')),
    sealKeyId: reader.nullableString('seal_key_id'),
    sealMac: reader.nullableString('seal_mac'),
    sealPrevMac: reader.nullableString('seal_prev_mac'),
    taintReason: reader.nullableString('taint_reason'),
    corroboratedByRunId: reader.nullableString('corroborated_by_run_id'),
    evidence,
  };
};

const memorySealPayload = (record: {
  id: string;
  scope: Stored<MemoryScope>;
  origin: Stored<MemoryOrigin>;
  authority: Stored<MemoryAuthority>;
  project: string | null;
  text: string;
  source: StoredMemorySource;
  evidence: readonly StoredMemoryEvidence[];
  taintReason: string | null;
  corroboratedByRunId: string | null;
}): string =>
  canonicalJson({
    id: record.id,
    scope: record.scope,
    origin: record.origin,
    authority: record.authority,
    project: record.project,
    text: record.text,
    source: record.source,
    evidenceDigest: sha256Hex(canonicalJson(record.evidence)),
    taintReason: record.taintReason,
    corroboratedByRunId: record.corroboratedByRunId,
  });

const authorityEventPayload = (event: {
  memoryId: string;
  ordinal: number;
  fromAuthority: string | null;
  toAuthority: string;
  actor: string;
  reason: string | null;
  runId: string | null;
}): string => canonicalJson(event);

const RECENCY = 'ORDER BY kept_at DESC, created_at DESC, id';

const recallableUntil = (successorBound: string): string => `state = 'active' AND retired_at IS NULL AND NOT EXISTS (
  SELECT 1 FROM memory_replacements AS r JOIN memories AS successor ON successor.id = r.successor_id
  WHERE r.replaced_id = memories.id AND successor.state <> 'candidate'${successorBound}
)`;

const RECALLABLE = recallableUntil('');

const SEARCHABLE_WITH_HISTORY = "state <> 'candidate'";

const VISIBLE_TRUSTED = "((scope = 'user' AND origin = 'trusted') OR (scope = 'project' AND project = :project))";

const VISIBLE_UNTRUSTED = "scope = 'user'";

const LANE = "(CASE WHEN scope = 'user' THEN 'user:' || origin WHEN scope = 'project' THEN 'project:' || project END)";

const TIER = `(CASE observed_status ${MEMORY_STATUSES.map((status, tier) => `WHEN '${status}' THEN ${tier}`).join(' ')} ELSE ${MEMORY_STATUSES.length} END)`;

const CONTRIBUTED_KEY = '(-COALESCE(contributed_at, -1))';

const KEPT_KEY = '(-kept_at)';

const RECALL_KEYS = `${TIER}, ${CONTRIBUTED_KEY}, ${KEPT_KEY}, id`;

const RECALL_ORDER = `ORDER BY ${RECALL_KEYS}`;

const lanesOf = (visibility: MemoryVisibility): string[] => (visibility.trusted ? ['user:trusted', `project:${visibility.project}`] : ['user:trusted', 'user:untrusted']);

const cursorKeys = (cursor: RecallCursor): Record<string, string | number> => ({ cursorTier: cursor.tier, cursorContributed: cursor.contributed, cursorKept: cursor.kept, cursorId: cursor.id });

const cursorOf = (part: RecallCursor['part'], row: Row): RecallCursor => {
  const reader = readerFor('memories', String(row['id']), row);
  return { part, tier: reader.number('recall_tier'), contributed: reader.number('recall_contributed'), kept: reader.number('recall_kept'), id: reader.string('id') };
};

export type MemoryKeeper = { keepByClassifier(id: string, classifier: string): boolean };

export const createMemoryStore = (
  db: DatabaseSync,
  clock: Clock,
  random: Random,
  context: DecodeContext,
  keyProvider: ProvenanceKeyProvider = createUnsealedProvenanceKeyProvider(),
): MemoryStore & MemoryKeeper => {
  const derived = createDerivedSnapshot(db, context);
  const insert = db.prepare(
    `INSERT INTO memories (id, scope, origin, project, text, source_session_id, source_run_id, source_step, source_call_id, source_seq, created_at, kept_at, kind, state, supersedes_json, authority, seal, seal_key_id, seal_mac, seal_prev_mac, taint_reason, corroborated_by_run_id)
     VALUES (:id, :scope, :origin, :project, :text, :sessionId, :runId, :step, :callId, :seq, :now, :now, :kind, :state, :supersedesJson, :authority, :seal, :sealKeyId, :sealMac, :sealPrevMac, :taintReason, NULL)`,
  );
  const insertByCommand = db.prepare(
    `INSERT INTO memories (id, scope, origin, project, text, created_at, kept_at, kind, source_kind, authority, seal, seal_key_id, seal_mac, seal_prev_mac, taint_reason, corroborated_by_run_id)
     VALUES (:id, :scope, 'trusted', :project, :text, :now, :now, :kind, 'command', 'person', :seal, :sealKeyId, :sealMac, NULL, NULL, NULL)`,
  );
  const insertEvidence = db.prepare(
    `INSERT INTO memory_evidence (memory_id, ordinal, kind, project, path, sha256, sha, run_id, condition_id, seq, command, exit_code, ledger_seq, ledger_mac)
     VALUES (:memoryId, :ordinal, :kind, :project, :path, :sha256, :sha, :runId, :conditionId, :seq, :command, :exitCode, :ledgerSeq, :ledgerMac)`,
  );
  const insertAuthorityEvent = db.prepare(
    `INSERT INTO memory_authority_events (memory_id, ordinal, from_authority, to_authority, actor, reason, run_id, seal, key_id, prev_mac, mac, created_at)
     VALUES (:memoryId, :ordinal, :fromAuthority, :toAuthority, :actor, :reason, :runId, :seal, :keyId, :prevMac, :mac, :createdAt)`,
  );
  const authorityEventsOf = db.prepare('SELECT * FROM memory_authority_events WHERE memory_id = :memoryId ORDER BY ordinal ASC');
  const updateMemorySeal = db.prepare(
    'UPDATE memories SET seal = :seal, seal_key_id = :sealKeyId, seal_mac = :sealMac, seal_prev_mac = :sealPrevMac WHERE id = :id',
  );
  const acceptMemoryStmt = db.prepare(
    `UPDATE memories SET state = 'active', kept_at = :now, authority = 'person', seal = :seal, seal_key_id = :sealKeyId, seal_mac = :sealMac, seal_prev_mac = :sealPrevMac
     WHERE id = :id AND state = 'candidate'`,
  );
  const corroborateMemoryStmt = db.prepare(
    `UPDATE memories SET authority = 'trusted_run', corroborated_by_run_id = :corroboratingRunId, seal = :seal, seal_key_id = :sealKeyId, seal_mac = :sealMac, seal_prev_mac = :sealPrevMac
     WHERE id = :id AND state = 'candidate' AND retired_at IS NULL AND authority = 'tainted'`,
  );
  const successors = db.prepare('SELECT m.* FROM memory_replacements r JOIN memories m ON m.id = r.successor_id WHERE r.replaced_id = :id');
  const retireOnce = db.prepare('UPDATE memories SET retired_at = :now WHERE id = :id AND retired_at IS NULL');
  const bySource = db.prepare('SELECT * FROM memories WHERE source_run_id = :runId AND source_call_id = :callId');
  const byId = db.prepare('SELECT * FROM memories WHERE id = :id');
  const all = db.prepare('SELECT * FROM memories ORDER BY created_at, id');
  const byScope = db.prepare('SELECT * FROM memories WHERE scope = :scope ORDER BY created_at, id');
  const byProject = db.prepare('SELECT * FROM memories WHERE project = :project ORDER BY created_at, id');
  const evidenceOf = db.prepare('SELECT * FROM memory_evidence WHERE memory_id = :id ORDER BY ordinal');
  const replacedBy = db.prepare(
    "SELECT m.id FROM memory_replacements r JOIN memories m ON m.id = r.successor_id WHERE r.replaced_id = :id AND m.state <> 'candidate' ORDER BY m.created_at, m.id",
  );
  const decode = (row: Row): MemoryRecord => {
    const id = String(row['id']);
    return decodeMemory(
      context,
      row,
      evidenceOf.all({ id }).map((evidenceRow) => decodeEvidence(context, id, evidenceRow)),
      replacedBy.all({ id }).map((successor) => readerFor('memories', id, successor).string('id')),
    );
  };
  const evidenceOfMany = db.prepare('SELECT * FROM memory_evidence WHERE memory_id IN (SELECT value FROM json_each(:ids)) ORDER BY memory_id, ordinal');
  const batchAuxOfMany = db.prepare(
    `SELECT 'successor' AS batch_kind, r.replaced_id AS batch_memory_id, m.id AS successor_id, m.created_at AS sort_created_at,
            NULL AS ordinal, NULL AS from_authority, NULL AS to_authority, NULL AS actor,
            NULL AS reason, NULL AS run_id, NULL AS seal, NULL AS key_id, NULL AS prev_mac, NULL AS mac
     FROM memory_replacements r JOIN memories m ON m.id = r.successor_id
     WHERE r.replaced_id IN (SELECT value FROM json_each(:ids)) AND m.state <> 'candidate'
     UNION ALL
     SELECT 'authority' AS batch_kind, e.memory_id AS batch_memory_id, NULL AS successor_id, NULL AS sort_created_at,
            e.ordinal AS ordinal, e.from_authority AS from_authority, e.to_authority AS to_authority, e.actor AS actor,
            e.reason AS reason, e.run_id AS run_id, e.seal AS seal, e.key_id AS key_id, e.prev_mac AS prev_mac, e.mac AS mac
     FROM memory_authority_events e
     WHERE e.memory_id IN (SELECT value FROM json_each(:ids))
     ORDER BY batch_kind, batch_memory_id, sort_created_at, successor_id, ordinal`,
  );
  const stamp = db.prepare('UPDATE memories SET contributed_at = :at WHERE id = :id AND (contributed_at IS NULL OR contributed_at < :at)');
  const supersededIds = db.prepare(
    "SELECT DISTINCT r.replaced_id AS id FROM memory_replacements r JOIN memories successor ON successor.id = r.successor_id WHERE successor.state <> 'candidate'",
  );
  const activePage = db.prepare(
    "SELECT * FROM memories WHERE state = 'active' AND retired_at IS NULL AND (created_at, id) > (:createdAt, :id) ORDER BY created_at, id LIMIT :limit",
  );
  let revision = 0;
  const insertCandidate = db.prepare(
    `INSERT INTO memories (id, scope, origin, project, text, source_session_id, source_run_id, source_step, source_call_id, source_seq, created_at, kept_at, kind, state, source_kind, authority, seal, seal_key_id, seal_mac, seal_prev_mac, taint_reason, corroborated_by_run_id)
     VALUES (:id, :scope, :origin, :project, :text, :sessionId, :runId, ${REFLECTION_SOURCE_STEP}, :callId, ${REFLECTION_SOURCE_SEQ}, :now, :now, :kind, 'candidate', 'reflection', :authority, :seal, :sealKeyId, :sealMac, NULL, :taintReason, NULL)`,
  );
  const sessionOfRun = db.prepare('SELECT session_id FROM runs WHERE id = :runId');
  const candidateRows = db.prepare("SELECT * FROM memories WHERE state = 'candidate' ORDER BY created_at, id");
  const candidateRowsOfProject = db.prepare("SELECT * FROM memories WHERE state = 'candidate' AND project = :project ORDER BY created_at, id");
  const moveState = db.prepare(
    `UPDATE memories SET state = :to, duplicate_of = :duplicateOf, kept_at = CASE WHEN :kept = 1 THEN :now ELSE kept_at END,
       kept_by_classifier = CASE WHEN :forgetClassifier = 1 THEN NULL ELSE kept_by_classifier END
     WHERE id = :id AND state = :from`,
  );
  const keepCandidate = db.prepare(
    "UPDATE memories SET state = 'active', kept_at = :now, kept_by_classifier = :classifier WHERE id = :id AND state = 'candidate' AND retired_at IS NULL AND authority <> 'tainted'",
  );
  const closeJudgement = db.prepare('UPDATE memory_judgements SET closed_at = :now WHERE memory_id = :id AND closed_at IS NULL');
  const newestObservation = db.prepare('SELECT status, ordinal FROM memory_observations WHERE memory_id = :id ORDER BY ordinal DESC LIMIT 1');
  const insertObservation = db.prepare('INSERT INTO memory_observations (memory_id, ordinal, status, observed_at) VALUES (:id, :ordinal, :status, :now)');
  const observationsOf = db.prepare('SELECT status, observed_at FROM memory_observations WHERE memory_id = :id ORDER BY ordinal');

  const appendObservation = (id: string, status: MemoryStatus): boolean => {
    const newest = newestObservation.get({ id });
    if (newest !== undefined) {
      const reader = readerFor('memory_observations', id, newest);
      if (reader.string('status') === status) return false;
      insertObservation.run({ id, ordinal: reader.number('ordinal') + 1, status, now: clock.now() });
      return true;
    }
    insertObservation.run({ id, ordinal: 0, status, now: clock.now() });
    return true;
  };

  const observeUnboundWithoutEvidence = (id: string, evidence: readonly MemoryEvidence[]): void => {
    if (evidence.length === 0) appendObservation(id, 'unbound');
  };

  const change = <Done extends string, Refused extends string>(
    id: string,
    from: MemoryState,
    to: MemoryState,
    outcome: { done: Done; refused: Refused },
    options: { duplicateOf?: string; kept?: boolean; decidedByPerson?: boolean; forgetClassifier?: boolean } = {},
  ): MemoryChange<Done, Refused> =>
    immediateTx(db, () => {
      if (byId.get({ id }) === undefined) return { kind: 'not_found' };
      const now = clock.now();
      const moved =
        Number(
          moveState.run({ id, from, to, duplicateOf: options.duplicateOf ?? null, kept: options.kept === true ? 1 : 0, forgetClassifier: options.forgetClassifier === true ? 1 : 0, now }).changes,
        ) === 1;
      if (moved && options.decidedByPerson === true) closeJudgement.run({ id, now });
      const row = byId.get({ id });
      if (row === undefined) throw new Error(`memory ${id} vanished after it was changed`);
      if (moved) revision += 1;
      return moved ? { kind: outcome.done, memory: decode(row) } : { kind: outcome.refused, memory: decode(row) };
    });

  const requireSource = (input: SaveMemoryInput): { seq: number; sessionId: string } => {
    const call = derived.read((view) => view.toolCallOf(input.runId, input.callId));
    if (call === undefined) throw new Error(`memory source ${input.runId}/${input.callId} has no recorded tool.call event`);
    return { seq: call.seq, sessionId: call.sessionId };
  };

  const visibilityOf = (visibility: MemoryVisibility): { sql: string; params: Record<string, string> } =>
    visibility.trusted ? { sql: VISIBLE_TRUSTED, params: { project: visibility.project } } : { sql: VISIBLE_UNTRUSTED, params: {} };

  const evidenceParams = (memoryId: string, ordinal: number, entry: MemoryEvidence) => ({
    memoryId,
    ordinal,
    kind: entry.kind,
    project: entry.kind === 'file' ? entry.project : null,
    path: entry.kind === 'file' ? entry.path : null,
    sha256: entry.kind === 'file' ? entry.sha256 : null,
    sha: entry.kind === 'commit' ? entry.sha : null,
    runId: entry.kind === 'check' ? entry.runId : null,
    conditionId: entry.kind === 'check' ? entry.conditionId : null,
    seq: entry.kind === 'check' ? entry.seq : null,
    command: entry.kind === 'check' ? entry.command : null,
    exitCode: entry.kind === 'check' ? entry.exitCode : null,
    ledgerSeq: entry.kind === 'check' && entry.ledgerSeq !== undefined ? entry.ledgerSeq : null,
    ledgerMac: entry.kind === 'check' && entry.ledgerMac !== undefined ? entry.ledgerMac : null,
  });

  const sealWithKey = (
    status: ProvenanceKeyStatus | undefined,
    prevMac: string | null,
    payload: string,
  ): { seal: 'sealed' | 'unsealed'; keyId: string | null; mac: string | null; prevMac: string | null } => {
    if (status?.kind === 'ready') {
      return { seal: 'sealed', keyId: status.keyId, mac: computeChainMac(status.memoryKey, prevMac, payload), prevMac };
    }
    return { seal: 'unsealed', keyId: null, mac: null, prevMac };
  };

  const recordCreationAuthority = (
    record: MemoryRecord,
    actor: 'tool' | 'reflection' | 'person',
    runId: string | null,
    now: number,
  ): void => {
    const status = keyProvider.peek();
    const recordSeal = sealWithKey(status, null, memorySealPayload({
      id: record.id,
      scope: record.scope,
      origin: record.origin,
      authority: record.authority ?? 'legacy',
      project: record.project,
      text: record.text,
      source: record.source,
      evidence: record.evidence,
      taintReason: record.taintReason ?? null,
      corroboratedByRunId: record.corroboratedByRunId ?? null,
    }));
    const eventSeal = sealWithKey(
      status,
      null,
      authorityEventPayload({
        memoryId: record.id,
        ordinal: 0,
        fromAuthority: null,
        toAuthority: String(record.authority ?? 'legacy'),
        actor,
        reason: record.taintReason ?? null,
        runId,
      }),
    );
    updateMemorySeal.run({
      id: record.id,
      seal: recordSeal.seal,
      sealKeyId: recordSeal.keyId,
      sealMac: recordSeal.mac,
      sealPrevMac: recordSeal.prevMac,
    });
    insertAuthorityEvent.run({
      memoryId: record.id,
      ordinal: 0,
      fromAuthority: null,
      toAuthority: String(record.authority ?? 'legacy'),
      actor,
      reason: record.taintReason ?? null,
      runId,
      seal: eventSeal.seal,
      keyId: eventSeal.keyId,
      prevMac: eventSeal.prevMac,
      mac: eventSeal.mac,
      createdAt: now,
    });
  };

  type AuthorityEventRow = {
    ordinal: number;
    fromAuthority: string | null;
    toAuthority: string;
    actor: string;
    reason: string | null;
    runId: string | null;
    seal: string;
    keyId: string | null;
    prevMac: string | null;
    mac: string | null;
  };

  const decodeAuthorityEvent = (memoryId: string, row: Row): AuthorityEventRow => {
    const reader = readerFor('memory_authority_events', memoryId, row);
    return {
      ordinal: reader.number('ordinal'),
      fromAuthority: reader.nullableString('from_authority'),
      toAuthority: reader.string('to_authority'),
      actor: reader.string('actor'),
      reason: reader.nullableString('reason'),
      runId: reader.nullableString('run_id'),
      seal: reader.string('seal'),
      keyId: reader.nullableString('key_id'),
      prevMac: reader.nullableString('prev_mac'),
      mac: reader.nullableString('mac'),
    };
  };

  const verifyWithEvents = (
    record: MemoryRecord,
    events: readonly AuthorityEventRow[],
    resolveKey: (keyId: string) => ProvenanceKeyStatus | undefined,
  ): { status: MemorySealStatus; reason?: string } => {
    const seal = record.seal ?? 'legacy';
    if (seal === 'legacy') return { status: 'legacy' };
    if (seal === UNKNOWN_VALUE) return { status: 'tampered', reason: 'unknown seal value' };
    if (record.authority === UNKNOWN_VALUE) return { status: 'tampered', reason: 'unknown authority value' };

    if (seal === 'sealed') {
      const sealKeyId = record.sealKeyId ?? null;
      const sealMac = record.sealMac ?? null;
      if (sealKeyId === null || sealMac === null) {
        return { status: 'tampered', reason: 'sealed memory is missing seal_key_id or seal_mac' };
      }
      const keyStatus = resolveKey(sealKeyId);
      if (keyStatus === undefined || keyStatus.kind !== 'ready') {
        return {
          status: 'key_missing',
          reason: keyStatus?.kind === 'key_missing' ? `key missing (${sealKeyId}): ${keyStatus.reason}` : `key ${sealKeyId} unavailable`,
        };
      }
      const payload = memorySealPayload({
        id: record.id,
        scope: record.scope,
        origin: record.origin,
        authority: record.authority ?? 'legacy',
        project: record.project,
        text: record.text,
        source: record.source,
        evidence: record.evidence,
        taintReason: record.taintReason ?? null,
        corroboratedByRunId: record.corroboratedByRunId ?? null,
      });
      if (!verifyChainMac(keyStatus.memoryKey, record.sealPrevMac ?? null, payload, sealMac)) {
        return { status: 'tampered', reason: 'memory HMAC verification failed' };
      }
      if (events.length === 0) {
        return { status: 'tampered', reason: 'sealed memory has no memory_authority_events chain' };
      }
    }

    let expectedPrevMac: string | null = null;
    let hasKeyMissing = false;
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]!;
      if (event.ordinal !== index) {
        return { status: 'tampered', reason: `authority event ordinal gap at ${event.ordinal}` };
      }
      if (event.prevMac !== expectedPrevMac) {
        return { status: 'tampered', reason: 'authority event prev_mac mismatch' };
      }
      if (event.seal === 'sealed') {
        if (event.keyId === null || event.mac === null) {
          return { status: 'tampered', reason: 'sealed authority event is missing key_id or mac' };
        }
        const eventKey = resolveKey(event.keyId);
        if (eventKey === undefined || eventKey.kind !== 'ready') {
          hasKeyMissing = true;
        } else {
          const eventCanonical = authorityEventPayload({
            memoryId: record.id,
            ordinal: event.ordinal,
            fromAuthority: event.fromAuthority,
            toAuthority: event.toAuthority,
            actor: event.actor,
            reason: event.reason,
            runId: event.runId,
          });
          if (!verifyChainMac(eventKey.memoryKey, event.prevMac, eventCanonical, event.mac)) {
            return { status: 'tampered', reason: 'authority event HMAC verification failed' };
          }
        }
      } else if (event.mac !== null) {
        return { status: 'tampered', reason: 'unsealed authority event carries an unexpected MAC' };
      }
      expectedPrevMac = event.mac;
    }

    if (events.length > 0) {
      const last = events[events.length - 1]!;
      if (last.toAuthority !== record.authority) {
        return { status: 'tampered', reason: `memory authority ${String(record.authority)} does not match authority event tail ${last.toAuthority}` };
      }
    }

    if (hasKeyMissing) return { status: 'key_missing', reason: 'authority event key is missing' };
    return seal === 'unsealed' ? { status: 'unsealed' } : { status: 'valid' };
  };

  const verifyWithResolver = (
    record: MemoryRecord,
    resolveKey: (keyId: string) => ProvenanceKeyStatus | undefined,
  ): { status: MemorySealStatus; reason?: string } => {
    const seal = record.seal ?? 'legacy';
    if (seal === 'legacy') return { status: 'legacy' };
    if (seal === UNKNOWN_VALUE) return { status: 'tampered', reason: 'unknown seal value' };
    if (record.authority === UNKNOWN_VALUE) return { status: 'tampered', reason: 'unknown authority value' };
    const events = authorityEventsOf.all({ memoryId: record.id }).map((row) => decodeAuthorityEvent(record.id, row));
    return verifyWithEvents(record, events, resolveKey);
  };

  const sealStatusSync = (record: MemoryRecord): MemorySealStatus =>
    verifyWithResolver(record, (keyId) => keyProvider.peekForKeyId(keyId)).status;

  const decodeBatch = (rows: readonly Row[]): { records: MemoryRecord[]; eventsById: Map<string, AuthorityEventRow[]> } => {
    if (rows.length === 0) return { records: [], eventsById: new Map() };
    const ids = JSON.stringify(rows.map((row) => String(row['id'])));
    const evidenceById = new Map<string, StoredMemoryEvidence[]>();
    for (const evidenceRow of evidenceOfMany.all({ ids })) {
      const memoryId = readerFor('memory_evidence', 'page', evidenceRow).string('memory_id');
      let list = evidenceById.get(memoryId);
      if (list === undefined) {
        list = [];
        evidenceById.set(memoryId, list);
      }
      list.push(decodeEvidence(context, memoryId, evidenceRow));
    }
    const successorsById = new Map<string, string[]>();
    const eventsById = new Map<string, AuthorityEventRow[]>();
    for (const auxRow of batchAuxOfMany.all({ ids })) {
      const reader = readerFor('memories', 'page', auxRow);
      const kind = reader.string('batch_kind');
      const memoryId = reader.string('batch_memory_id');
      if (kind === 'successor') {
        const list = successorsById.get(memoryId) ?? [];
        list.push(reader.string('successor_id'));
        successorsById.set(memoryId, list);
      } else {
        const list = eventsById.get(memoryId) ?? [];
        list.push(decodeAuthorityEvent(memoryId, auxRow));
        eventsById.set(memoryId, list);
      }
    }
    const records = rows.map((row) => {
      const id = String(row['id']);
      return decodeMemory(context, row, evidenceById.get(id) ?? [], successorsById.get(id) ?? []);
    });
    return { records, eventsById };
  };

  const decodeMany = (rows: readonly Row[]): MemoryRecord[] => decodeBatch(rows).records;

  const decodeIntactMany = (rows: readonly Row[]): MemoryRecord[] => {
    const { records, eventsById } = decodeBatch(rows);
    return records.filter(
      (record) => verifyWithEvents(record, eventsById.get(record.id) ?? [], (keyId) => keyProvider.peekForKeyId(keyId)).status !== 'tampered',
    );
  };

  const appendAuthorityTransition = (
    record: MemoryRecord,
    toAuthority: MemoryAuthority,
    actor: 'person' | 'corroboration',
    reason: string | null,
    runId: string | null,
    corroboratedByRunId: string | null,
    now: number,
  ): { seal: 'sealed' | 'unsealed'; keyId: string | null; mac: string | null; prevMac: string | null } => {
    const events = authorityEventsOf.all({ memoryId: record.id });
    const ordinal = events.length;
    const prevEvent = ordinal === 0 ? undefined : events[ordinal - 1];
    const prevEventMac = prevEvent === undefined ? null : readerFor('memory_authority_events', record.id, prevEvent).nullableString('mac');
    const keyStatus = keyProvider.peek();
    const eventSeal = sealWithKey(
      keyStatus,
      prevEventMac,
      authorityEventPayload({
        memoryId: record.id,
        ordinal,
        fromAuthority: record.authority === undefined ? null : String(record.authority),
        toAuthority,
        actor,
        reason,
        runId,
      }),
    );
    insertAuthorityEvent.run({
      memoryId: record.id,
      ordinal,
      fromAuthority: record.authority === undefined ? null : String(record.authority),
      toAuthority,
      actor,
      reason,
      runId,
      seal: eventSeal.seal,
      keyId: eventSeal.keyId,
      prevMac: eventSeal.prevMac,
      mac: eventSeal.mac,
      createdAt: now,
    });
    return sealWithKey(
      keyStatus,
      prevEventMac,
      memorySealPayload({
        id: record.id,
        scope: record.scope,
        origin: record.origin,
        authority: toAuthority,
        project: record.project,
        text: record.text,
        source: record.source,
        evidence: record.evidence,
        taintReason: record.taintReason ?? null,
        corroboratedByRunId,
      }),
    );
  };

  const matchedCte = (visibility: MemoryVisibility, terms: readonly string[]): { sql: string; params: Record<string, string | number>; shortCount: number } | undefined => {
    const { indexed, short } = partitionTerms(terms.map(asciiLower));
    if (indexed.length === 0 && short.length === 0) return undefined;
    const scope = visibilityOf(visibility);
    const parts: string[] = [];
    const params: Record<string, string | number> = { ...scope.params };
    if (indexed.length > 0) {
      parts.push(
        `SELECT id FROM (SELECT memories.id AS id FROM memories_index JOIN memories ON memories.id = memories_index.memory_id
         WHERE memories_index MATCH :recallMatch AND ${scope.sql} AND ${RECALLABLE} ORDER BY memories_index.rowid DESC LIMIT :matchLimit)`,
      );
      params['recallMatch'] = indexed.map(quoted).join(' OR ');
      params['matchLimit'] = MEMORY_MATCH_LIMIT;
    }
    if (short.length > 0) {
      parts.push(
        `SELECT id FROM (SELECT id, text FROM memories INDEXED BY memories_by_created WHERE ${scope.sql} AND ${RECALLABLE} ORDER BY created_at DESC, id DESC LIMIT :scanLimit)
         WHERE ${short.map((_term, index) => `instr(lower(text), :recallShort${index}) > 0`).join(' OR ')}`,
      );
      params['scanLimit'] = MEMORY_SCAN_LIMIT;
      short.forEach((term, index) => {
        params[`recallShort${index}`] = term;
      });
    }
    return { sql: `matched(id) AS (${parts.join(' UNION ')})`, params, shortCount: short.length };
  };

  const recallPage: MemoryStore['recallPage'] = (visibility, { terms, after, limit, through }) =>
    readTx(db, () => {
      const matched = matchedCte(visibility, terms);
      const lanes = lanesOf(visibility);
      const fetch = limit + 1;
      const laneBranch = (part: RecallCursor['part'], lane: string, index: number, cursor: RecallCursor | null): { sql: string; params: Record<string, string | number> } => {
        const key = `${part}${index}`;
        const params: Record<string, string | number> = { [`lane_${key}`]: lane };
        const bound = through === undefined ? '' : ` AND memories.rowid <= :through_${key}`;
        const recallable = recallableUntil(through === undefined ? '' : ` AND successor.rowid <= :through_${key}`);
        if (through !== undefined) params[`through_${key}`] = through;
        const keyset = cursor === null ? '' : ` AND (${RECALL_KEYS}) > (:cursorTier_${key}, :cursorContributed_${key}, :cursorKept_${key}, :cursorId_${key})`;
        if (cursor !== null) for (const [name, value] of Object.entries(cursorKeys(cursor))) params[`${name}_${key}`] = value;
        const membership = part === 'matched' ? 'AND memories.id IN (SELECT id FROM matched)' : matched === undefined ? '' : 'AND memories.id NOT IN (SELECT id FROM matched)';
        return {
          sql: `SELECT * FROM (SELECT memories.*, ${TIER} AS recall_tier, ${CONTRIBUTED_KEY} AS recall_contributed, ${KEPT_KEY} AS recall_kept, '${part}' AS recall_part
             FROM memories WHERE ${LANE} = :lane_${key} AND ${recallable} ${membership}${bound}${keyset} ORDER BY ${RECALL_KEYS} LIMIT :fetch)`,
          params,
        };
      };
      const branches = lanes.flatMap((lane, index) => {
        const matchedPart = matched !== undefined && (after === null || after.part === 'matched') ? [laneBranch('matched', lane, index, after?.part === 'matched' ? after : null)] : [];
        const restPart = [laneBranch('rest', lane, index, after?.part === 'rest' ? after : null)];
        return [...matchedPart, ...restPart];
      });
      const statement = `${matched === undefined ? '' : `WITH ${matched.sql} `}
        SELECT *, ${matched === undefined ? '0' : '(SELECT COUNT(*) FROM matched)'} AS recall_matched_total FROM (${branches.map((branch) => branch.sql).join(' UNION ALL ')})
        ORDER BY (recall_part = 'rest'), recall_tier, recall_contributed, recall_kept, id LIMIT :fetch`;
      const params = Object.assign({}, matched?.params ?? {}, ...branches.map((branch) => branch.params), { fetch });
      const rows = db.prepare(statement).all(params);
      const shown = rows.slice(0, limit);
      const last = shown[shown.length - 1];
      const part = (row: Row): RecallCursor['part'] => (readerFor('memories', String(row['id']), row).string('recall_part') === 'matched' ? 'matched' : 'rest');
      const first = rows[0];
      const matchedTotal = first === undefined ? 0 : readerFor('memories', 'page', first).number('recall_matched_total');
      return {
        memories: decodeIntactMany(shown),
        next: rows.length > limit && last !== undefined ? cursorOf(part(last), last) : null,
        matchCapped: matchedTotal >= MEMORY_MATCH_LIMIT,
      } satisfies RecallPage;
    });

  return {
    save: (input) =>
      joinedTx(db, () => {
        if ((input.scope === 'project') !== (input.project !== null)) {
          throw new RangeError(`a ${input.scope} memory ${input.scope === 'project' ? 'requires' : 'cannot carry'} a project`);
        }
        const existing = bySource.get({ runId: input.runId, callId: input.callId });
        if (existing !== undefined) return { memory: decode(existing), created: false };
        const source = requireSource(input);
        const supersedes = input.supersedes ?? [];
        for (const id of supersedes) {
          if (byId.get({ id }) === undefined) throw new RangeError(`memory ${id} cannot be superseded: it does not exist`);
        }
        const authority = input.authority ?? (input.origin === 'untrusted' ? 'tainted' : 'trusted_run');
        const taintReason = input.taintReason ?? (authority === 'tainted' && input.origin === 'untrusted' ? 'untrusted_folder' : null);
        const state: MemoryState = input.origin === 'trusted' && authority === 'tainted' ? 'candidate' : 'active';
        const now = clock.now();
        const id = uuidv7(clock, random);
        insert.run({
          id,
          scope: input.scope,
          origin: input.origin,
          project: input.project,
          text: input.text,
          sessionId: source.sessionId,
          runId: input.runId,
          step: input.step,
          callId: input.callId,
          seq: source.seq,
          now,
          kind: input.kind ?? DEFAULT_MEMORY_KIND,
          state,
          supersedesJson: JSON.stringify(supersedes),
          authority,
          seal: 'unsealed',
          sealKeyId: null,
          sealMac: null,
          sealPrevMac: null,
          taintReason,
        });
        (input.evidence ?? []).forEach((entry, ordinal) => void insertEvidence.run(evidenceParams(id, ordinal, entry)));
        observeUnboundWithoutEvidence(id, input.evidence ?? []);
        const inserted = bySource.get({ runId: input.runId, callId: input.callId });
        if (inserted === undefined) throw new Error(`memory ${input.runId}/${input.callId} vanished after it was saved`);
        recordCreationAuthority(decode(inserted), 'tool', input.runId, now);
        const row = bySource.get({ runId: input.runId, callId: input.callId });
        if (row === undefined) throw new Error(`memory ${input.runId}/${input.callId} vanished after sealing`);
        revision += 1;
        return { memory: decode(row), created: true };
      }),
    addByCommand: (input) =>
      immediateTx(db, () => {
        if ((input.scope === 'project') !== (input.project !== null)) {
          throw new RangeError(`a ${input.scope} memory ${input.scope === 'project' ? 'requires' : 'cannot carry'} a project`);
        }
        const now = clock.now();
        const id = uuidv7(clock, random);
        insertByCommand.run({
          id,
          scope: input.scope,
          project: input.project,
          text: input.text,
          now,
          kind: input.kind ?? DEFAULT_MEMORY_KIND,
          seal: 'unsealed',
          sealKeyId: null,
          sealMac: null,
        });
        input.evidence.forEach((entry, ordinal) => void insertEvidence.run(evidenceParams(id, ordinal, entry)));
        observeUnboundWithoutEvidence(id, input.evidence);
        const inserted = byId.get({ id });
        if (inserted === undefined) throw new Error(`memory ${id} vanished after it was added`);
        recordCreationAuthority(decode(inserted), 'person', null, now);
        const row = byId.get({ id });
        if (row === undefined) throw new Error(`memory ${id} vanished after sealing`);
        revision += 1;
        return decode(row);
      }),
    saveCandidate: (input) =>
      joinedTx(db, () => {
        if ((input.scope === 'project') !== (input.project !== null)) {
          throw new RangeError(`a ${input.scope} memory ${input.scope === 'project' ? 'requires' : 'cannot carry'} a project`);
        }
        const callId = `reflection:${input.ordinal}`;
        const existing = bySource.get({ runId: input.runId, callId });
        if (existing !== undefined) return { memory: decode(existing), created: false };
        const session = sessionOfRun.get({ runId: input.runId });
        if (session === undefined) throw new Error(`memory source run ${input.runId} does not exist`);
        const authority = input.authority ?? (input.origin === 'untrusted' ? 'tainted' : 'trusted_run');
        const taintReason = input.taintReason ?? (authority === 'tainted' && input.origin === 'untrusted' ? 'untrusted_folder' : null);
        const now = clock.now();
        const id = uuidv7(clock, random);
        insertCandidate.run({
          id,
          scope: input.scope,
          origin: input.origin,
          project: input.project,
          text: input.text,
          sessionId: readerFor('runs', input.runId, session).string('session_id'),
          runId: input.runId,
          callId,
          now,
          kind: input.kind,
          authority,
          seal: 'unsealed',
          sealKeyId: null,
          sealMac: null,
          taintReason,
        });
        input.evidence.forEach((entry, ordinal) => void insertEvidence.run(evidenceParams(id, ordinal, entry)));
        observeUnboundWithoutEvidence(id, input.evidence);
        const inserted = bySource.get({ runId: input.runId, callId });
        if (inserted === undefined) throw new Error(`memory ${input.runId}/${callId} vanished after it was saved`);
        recordCreationAuthority(decode(inserted), 'reflection', input.runId, now);
        const row = bySource.get({ runId: input.runId, callId });
        if (row === undefined) throw new Error(`memory ${input.runId}/${callId} vanished after sealing`);
        revision += 1;
        return { memory: decode(row), created: true };
      }),
    revision: () => revision,
    supersededIds: () => new Set(supersededIds.all().map((row) => String(row['id']))),
    activePage: (after, limit) =>
      readTx(db, () => {
        const rows = activePage.all({ createdAt: after?.createdAt ?? -1, id: after?.id ?? '', limit });
        if (rows.length === 0) return [];
        const ids = JSON.stringify(rows.map((row) => String(row['id'])));
        const evidenceById = new Map<string, StoredMemoryEvidence[]>();
        for (const evidenceRow of evidenceOfMany.all({ ids })) {
          const memoryId = readerFor('memory_evidence', 'page', evidenceRow).string('memory_id');
          let list = evidenceById.get(memoryId);
          if (list === undefined) {
            list = [];
            evidenceById.set(memoryId, list);
          }
          list.push(decodeEvidence(context, memoryId, evidenceRow));
        }
        return rows.map((row) => {
          const id = String(row['id']);
          return decodeMemory(context, row, evidenceById.get(id) ?? [], []);
        });
      }),
    candidates: (filter = {}) =>
      readTx(db, () => decodeMany(filter.project === undefined ? candidateRows.all() : candidateRowsOfProject.all({ project: filter.project }))),
    accept: (id) =>
      immediateTx(db, () => {
        const beforeRow = byId.get({ id });
        if (beforeRow === undefined) return { kind: 'not_found' };
        const before = decode(beforeRow);
        if (before.state !== 'candidate') return { kind: 'not_candidate', memory: before };
        const sealStatus = sealStatusSync(before);
        if (sealStatus === 'tampered' || sealStatus === 'key_missing') {
          throw new Error(`memory ${id} failed seal verification (${sealStatus}) and cannot be accepted`);
        }
        const now = clock.now();
        const sealed = appendAuthorityTransition(before, 'person', 'person', null, null, before.corroboratedByRunId ?? null, now);
        const moved =
          Number(acceptMemoryStmt.run({ id, now, seal: sealed.seal, sealKeyId: sealed.keyId, sealMac: sealed.mac, sealPrevMac: sealed.prevMac }).changes) === 1;
        if (!moved) return { kind: 'not_candidate', memory: decode(byId.get({ id })!) };
        closeJudgement.run({ id, now });
        revision += 1;
        const row = byId.get({ id });
        if (row === undefined) throw new Error(`memory ${id} vanished after it was accepted`);
        return { kind: 'accepted', memory: decode(row) };
      }),
    corroborate: (id, corroboratingRunId) =>
      joinedTx(db, () => {
        const beforeRow = byId.get({ id });
        if (beforeRow === undefined) return { kind: 'not_found' };
        const before = decode(beforeRow);
        const sealStatus = sealStatusSync(before);
        const ownRun = before.source.kind !== 'command' && before.source.kind !== 'unknown' && before.source.runId === corroboratingRunId;
        if (
          before.state !== 'candidate' ||
          before.retiredAt !== null ||
          before.authority !== 'tainted' ||
          ownRun ||
          sealStatus === 'tampered' ||
          sealStatus === 'key_missing'
        ) {
          return { kind: 'refused', memory: before };
        }
        const now = clock.now();
        const sealed = appendAuthorityTransition(before, 'trusted_run', 'corroboration', null, corroboratingRunId, corroboratingRunId, now);
        const updated =
          Number(corroborateMemoryStmt.run({ id, corroboratingRunId, seal: sealed.seal, sealKeyId: sealed.keyId, sealMac: sealed.mac, sealPrevMac: sealed.prevMac }).changes) === 1;
        if (!updated) return { kind: 'refused', memory: decode(byId.get({ id })!) };
        revision += 1;
        const row = byId.get({ id });
        if (row === undefined) throw new Error(`memory ${id} vanished after corroboration`);
        return { kind: 'corroborated', memory: decode(row) };
      }),
    sealStatusSync,
    verifyOne: async (id, signal) => {
      const row = byId.get({ id });
      if (row === undefined) return undefined;
      const record = decode(row);
      const keyIds = new Set<string>();
      if (record.sealKeyId !== null && record.sealKeyId !== undefined) keyIds.add(record.sealKeyId);
      for (const eventRow of authorityEventsOf.all({ memoryId: id })) {
        const keyId = readerFor('memory_authority_events', id, eventRow).nullableString('key_id');
        if (keyId !== null) keyIds.add(keyId);
      }
      const keyCache = new Map<string, ProvenanceKeyStatus>();
      for (const keyId of keyIds) keyCache.set(keyId, await keyProvider.resolveForKeyId(keyId, signal));
      return verifyWithResolver(record, (keyId) => keyCache.get(keyId)).status;
    },
    verifyAll: async (signal): Promise<MemoryVerificationReport> => {
      const { records, eventsById } = readTx(db, () => decodeBatch(all.all()));
      const keyIds = new Set<string>();
      for (const record of records) {
        if (record.sealKeyId !== null && record.sealKeyId !== undefined) keyIds.add(record.sealKeyId);
        for (const event of eventsById.get(record.id) ?? []) {
          if (event.keyId !== null) keyIds.add(event.keyId);
        }
      }
      const keyCache = new Map<string, ProvenanceKeyStatus>();
      for (const keyId of keyIds) keyCache.set(keyId, await keyProvider.resolveForKeyId(keyId, signal));
      const findings: MemoryVerificationFinding[] = [];
      let valid = 0;
      let unsealed = 0;
      let legacy = 0;
      let tampered = 0;
      let keyMissing = 0;
      for (const record of records) {
        const result = verifyWithEvents(record, eventsById.get(record.id) ?? [], (keyId) => keyCache.get(keyId));
        if (result.status === 'valid') valid += 1;
        else if (result.status === 'unsealed') unsealed += 1;
        else if (result.status === 'legacy') legacy += 1;
        else if (result.status === 'tampered') {
          tampered += 1;
          findings.push({ memoryId: record.id, status: 'tampered', reason: result.reason ?? 'tampered' });
        } else {
          keyMissing += 1;
          findings.push({ memoryId: record.id, status: 'key_missing', reason: result.reason ?? 'key missing' });
        }
      }
      const status: MemorySealStatus =
        tampered > 0 ? 'tampered' : keyMissing > 0 ? 'key_missing' : unsealed > 0 ? 'unsealed' : valid > 0 ? 'valid' : legacy > 0 ? 'legacy' : 'valid';
      return { status, total: records.length, valid, unsealed, legacy, tampered, keyMissing, findings };
    },
    reject: (id) => change(id, 'candidate', 'rejected', { done: 'rejected', refused: 'not_candidate' }, { decidedByPerson: true }),
    markDuplicate: (id, of) => {
      if (byId.get({ id: of }) === undefined) throw new RangeError(`memory ${of} cannot be the original of ${id}: it does not exist`);
      return change(id, 'active', 'duplicate', { done: 'marked', refused: 'not_active' }, { duplicateOf: of });
    },
    archive: (id) => change(id, 'active', 'archived', { done: 'archived', refused: 'not_active' }),
    restore: (id) => change(id, 'archived', 'active', { done: 'restored', refused: 'not_archived' }, { kept: true, forgetClassifier: true }),
    get: (id) => {
      const row = byId.get({ id });
      return row === undefined ? undefined : decode(row);
    },
    list: (filter = {}) =>
      readTx(db, () => {
        if (filter.project !== undefined) return decodeMany(byProject.all({ project: filter.project }));
        if (filter.scope !== undefined) return decodeMany(byScope.all({ scope: filter.scope }));
        return decodeMany(all.all());
      }),
    listPage: (filter, after, limit) =>
      readTx(db, () => {
        const conditions = [
          'retired_at IS NULL',
          filter.state === undefined ? "state <> 'candidate'" : 'state = :state',
          ...(filter.scope === undefined ? [] : ['scope = :scope']),
          ...(filter.project === undefined ? [] : ['project = :project']),
          ...(after === null ? [] : ['(created_at, id) > (:createdAt, :cursorId)']),
        ];
        const params = {
          limit: limit + 1,
          ...(filter.state === undefined ? {} : { state: filter.state }),
          ...(filter.scope === undefined ? {} : { scope: filter.scope }),
          ...(filter.project === undefined ? {} : { project: filter.project }),
          ...(after === null ? {} : { createdAt: after.createdAt, cursorId: after.id }),
        };
        const rows = db.prepare(`SELECT * FROM memories WHERE ${conditions.join(' AND ')} ORDER BY created_at, id LIMIT :limit`).all(params);
        const shown = rows.slice(0, limit);
        const last = shown[shown.length - 1];
        const reader = last === undefined ? undefined : readerFor('memories', String(last['id']), last);
        return { memories: decodeMany(shown), next: rows.length > limit && reader !== undefined ? { createdAt: reader.number('created_at'), id: reader.string('id') } : null };
      }),
    recallPage,
    watermark: () =>
      readTx(db, () => {
        const row = db.prepare('SELECT COALESCE(MAX(rowid), 0) AS high FROM memories').get();
        if (row === undefined) throw new Error('the memory watermark query returned no row');
        return readerFor('memories', 'watermark', row).number('high');
      }),
    matchingIds: (visibility, terms) =>
      readTx(db, () => {
        const matched = matchedCte(visibility, terms);
        if (matched === undefined) return new Set<string>();
        return new Set(db.prepare(`WITH ${matched.sql} SELECT id FROM matched`).all(matched.params).map((row) => readerFor('memories', 'matching', row).string('id')));
      }),
    search: (visibility, terms, { include = 'live', limit } = {}) =>
      readTx(db, () => {
        const { indexed, short } = partitionTerms(terms.map(asciiLower));
        const scope = visibilityOf(visibility);
        const live = ` AND ${include === 'live' ? RECALLABLE : SEARCHABLE_WITH_HISTORY}`;
        const filters = instrFilters('text', short);
        const params: Record<string, string | number> = { ...scope.params, ...filters.params, fetch: limit === undefined ? -1 : limit };
        const candidates =
          indexed.length > 0
            ? `SELECT memories.* FROM memories_index JOIN memories ON memories.id = memories_index.memory_id
               WHERE memories_index MATCH :match AND ${scope.sql}${live} ORDER BY memories_index.rowid DESC LIMIT :matchLimit`
            : `SELECT * FROM memories INDEXED BY memories_by_created WHERE ${scope.sql}${live} ORDER BY created_at DESC, id DESC LIMIT :scanLimit`;
        if (indexed.length > 0) {
          params['match'] = indexed.map(quoted).join(' ');
          params['matchLimit'] = MEMORY_MATCH_LIMIT;
        } else {
          params['scanLimit'] = MEMORY_SCAN_LIMIT;
        }
        const rows = db.prepare(`SELECT * FROM (${candidates}) AS memories WHERE 1 = 1${filters.sql} ${RECALL_ORDER} LIMIT :fetch`).all(params);
        return decodeIntactMany(rows);
      }),
    retire: (id) =>
      immediateTx(db, () => {
        const before = byId.get({ id });
        if (before === undefined) return undefined;
        const now = clock.now();
        const retired = Number(retireOnce.run({ id, now }).changes) === 1;
        if (retired) closeJudgement.run({ id, now });
        const row = byId.get({ id });
        if (row === undefined) throw new Error(`memory ${id} vanished after it was retired`);
        if (retired) revision += 1;
        return { retired, memory: decode(row) };
      }),
    history: (id) => {
      const start = byId.get({ id });
      if (start === undefined) return [];
      const lookup = {
        byId: (memoryId: string): MemoryRecord | undefined => {
          const row = byId.get({ id: memoryId });
          return row === undefined ? undefined : decode(row);
        },
        successorsOf: (memoryId: string): MemoryRecord[] => successors.all({ id: memoryId }).map(decode),
      };
      return revisionChain(decode(start), lookup, (memory) => memory.createdAt);
    },
    observe: (id, status) => {
      const newest = newestObservation.get({ id });
      if (newest !== undefined && readerFor('memory_observations', id, newest).string('status') === status) return false;
      return immediateTx(db, () => appendObservation(id, status));
    },
    observations: (id) =>
      observationsOf.all({ id }).map((row) => {
        const reader = readerFor('memory_observations', id, row);
        return { status: storedOneOf(context, 'memory_observations', id, 'status', MEMORY_STATUSES, reader.string('status')), observedAt: reader.number('observed_at') };
      }),
    keepByClassifier: (id, classifier) =>
      joinedTx(db, () => {
        const existingRow = byId.get({ id });
        if (existingRow === undefined) return false;
        const existing = decode(existingRow);
        if (existing.authority === 'tainted') return false;
        const sealStatus = sealStatusSync(existing);
        if (sealStatus === 'tampered' || sealStatus === 'key_missing') return false;
        const kept = Number(keepCandidate.run({ id, classifier, now: clock.now() }).changes) === 1;
        if (kept) revision += 1;
        return kept;
      }),
    stampContributed: (ids, at) => {
      for (const id of ids) stamp.run({ id, at });
    },
  };
};
