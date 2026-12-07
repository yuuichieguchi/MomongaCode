import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { canonicalJson, createUnsealedProvenanceKeyProvider, immediateTx, isTransientErrno, jsonValueOrText, migrate, openDatabase, openDatabaseWithIdentity, readTx, sha256Hex, uuidv7 } from '@momonga/foundation';
import type { DatabaseFileIdentity } from '@momonga/foundation';
import type { AgentCallStage } from '@momonga/protocol';
import { createExecutionLedgerStore } from './execution-ledger.ts';
import {
  COMPACT_PIN_KEY,
  FIDELITY_FOLD_VERSION,
  HOOK_STOPPED_CODE,
  INBOX_MAX_PENDING,
  REPORT_PAGE_ROWS,
  MEMORY_ORIGINS,
  PERMISSION_MODES,
  RUN_STATUSES,
  STOP_REASONS,
  TERMINAL_STATUSES,
  TOOL_KINDS,
  admitRequest,
  agentCallStagesAfter,
  closeOpenAgentCalls,
  agentStateOf,
  toolRowOf,
  completionMutates,
  isApprovalShown,
  reconciliationMutates,
  unknownEffectLines,
  unknownEffectOptions,
} from '@momonga/protocol';
import type {
  Admission,
  ApprovalBasis,
  ApprovalShown,
  ApprovalResolver,
  CallTiming,
  InputItem,
  LedgerEntryKind,
  MemoryOrigin,
  MutationFacts,
  ElicitationAnswerRecord,
  ElicitationRequestView,
  InboxDelivery,
  OpaqueEvent,
  PermissionMode,
  RunEvent,
  SessionEvent,
  SideEffect,
  TokenAnatomy,
  RunTracePrefix,
  RunEventPayload,
  RunState,
  TreeSpend,
  RunStatus,
  SessionEventPayload,
  SessionInboundPolicy,
  SessionLiveState,
  TerminalStatus,
  UserShellRecord,
} from '@momonga/protocol';
import { createAppendRecords, columnsOf } from './append-records.ts';
import { createVerdictWriter } from './fidelity-verdicts.ts';
import { createApprovalStore } from './approvals.ts';
import { blobDirectoryOf, createBlobStore } from './blobs.ts';
import { retentionSweep } from './retention.ts';
import { addUsage, foldRunState, initialRunState, spendOf } from './fold.ts';
import { HISTORY_MODES, decodeContextOf, decodeKnownEvent, decodeRun, decodeRunEvents, decodeSession, decodeStoredEvent, userShellRecordOf } from './codec.ts';
import { createDerivedReads, createDerivedRepair, createDerivedSnapshot } from './derived-repair.ts';
import type { DerivedScope } from './derived-repair.ts';
import { JournalThreadError, StalePreparation } from './journal-port.ts';
import { createJournalReader, payloadStep } from './journal-reader.ts';
import { StoreIdentityError, isFatalStoreError } from './fatal.ts';
import { createIdempotencyStore } from './idempotency.ts';
import { createIssueWatchStore } from './issue-watch.ts';
import { decodeJob, prepareJobStatements } from './jobs.ts';
import { createGoverningFactStore } from './governing.ts';
import { createGuidelineStore } from './guidelines.ts';
import { DuplicateChargeError, createContextChargeStore } from './context-charges.ts';
import { createMemoryStore } from './memories.ts';
import { createReflectionStore } from './reflection.ts';
import { referencePayload } from './inherit.ts';
import type { InheritPlanReply } from './inherit-reference.ts';
import { UNKNOWN_VALUE, corrupt, expectOneOf, expectRecord, isRecord, readerFor, refuseUnknown, storedOneOf } from './rows.ts';
import type { Row, Stored } from './rows.ts';
import { sameRunRequest } from './run-request.ts';
import { MIGRATIONS } from './schema.ts';
import { LATEST_AGENT_WINDOW_SQL } from './agent-window.ts';
import { CANCEL_ORIGINS, CLAIM_STATUSES, DEAD_LETTER_TRANSITIONS, SERVICE_TRANSITIONS, SWEEP_TRANSITIONS, WORKER_TRANSITIONS } from './transitions.ts';
import { createPermissionReviewsStore } from './permission-reviews.ts';
import { createMemoryJudgementsStore } from './memory-judgements.ts';
import { createWarningsStore } from './warnings.ts';
import { createRunFactsStore } from './run-facts.ts';
import { createSearchStore } from './search.ts';
import { createTrustStore } from './trust.ts';
import { createRuleVerdictStore } from './rule-verdicts.ts';
import { createInboxTable, inboxChangeRow } from './inbox.ts';
import { createPeerMessagesStore } from './peer-messages.ts';
import { createClientTable, createClientsStore } from './client-records.ts';
import { createHookRows } from './hook-host.ts';
import { createSessionFacts } from './session-facts.ts';
import { startAnnouncerOf } from './start-announcement.ts';
import { netModelSwitch } from './model-switch.ts';
import type { TakingRun } from './session-facts.ts';
import type {
  ActiveSessionRecord,
  AnnouncedRowInput,
  AppendResult,
  Approval,
  ClientNamedRefusal,
  HostRowsWritten,
  ApprovalView,
  Claim,
  ClaimStatus,
  Conflict,
  CancelOrigin,
  ContributionMeasured,
  ContributionPreparer,
  CreateChildRunResult,
  CreateRunInput,
  CreateIssueRunResult,
  NotFound,
  CreateRunResult,
  InboxAddResult,
  InboxDeliverResult,
  InboxRow,
  ListedSession,
  InboxStore,
  UserShellStore,
  InboxWithdrawResult,
  QueuedRunTerms,
  ElicitationView,
  FinishJobResult,
  HeartbeatResult,
  ModelCallRecord,
  InheritContextResult,
  JobStore,
  LeaseFence,
  LeaseLost,
  RunCancelled,
  Run,
  RequestApprovalResult,
  RequestCancelResult,
  ResolveApprovalResult,
  HookApprovalAnswerResult,
  ResolveElicitationResult,
  RunMutationResult,
  RuntimeStore,
  RuntimeStoreOptions,
  ServiceMutationResult,
  Session,
  SessionSummaryRecord,
  SetModelResult,
  SetEffortResult,
  SetOutputStyleResult,
  SetPermissionModeResult,
  SetSessionMcpServersResult,
  SetSessionMetaResult,
  StatusPatch,
  SweepErrorSink,
  WaitTargets,
} from './types.ts';

const journalPreparer = (preparer: ContributionPreparer | undefined, what: string): ContributionPreparer => {
  if (preparer === undefined) throw new JournalThreadError(`the ${what} of a run is read by the journal thread, and this store has none`);
  return preparer;
};

const isClaimStatus = (status: Stored<RunStatus>): status is ClaimStatus => CLAIM_STATUSES.some((claimStatus) => claimStatus === status);

const releaseTarget = (status: ClaimStatus): 'QUEUED' | 'CANCELLING' => {
  switch (status) {
    case 'RUNNING':
      return 'QUEUED';
    case 'CANCELLING':
      return 'CANCELLING';
    default: {
      const unreachable: never = status;
      throw new Error(`unhandled claim status ${String(unreachable)}`);
    }
  }
};

const refundedAttempts = (run: Run, refund: boolean | undefined): number => {
  if (refund !== true) return run.attempts;
  if (run.attempts <= 0) throw new Error(`run ${run.id} has no attempt to refund`);
  return run.attempts - 1;
};

const clearLease = (
  run: Run,
  change: { availableAt: number; resetFailures: boolean; refundAttempt: boolean | undefined },
): Pick<Run, 'leaseOwner' | 'leaseExpiresAt' | 'availableAt' | 'failedAttempts' | 'attempts'> => ({
  leaseOwner: null,
  leaseExpiresAt: null,
  availableAt: change.availableAt,
  failedAttempts: change.resetFailures ? 0 : run.failedAttempts,
  attempts: refundedAttempts(run, change.refundAttempt),
});

const isTerminal = (status: Stored<RunStatus>): status is TerminalStatus => TERMINAL_STATUSES.some((terminal) => terminal === status);

const listed = (statuses: readonly RunStatus[], status: Stored<RunStatus>): boolean => statuses.some((candidate) => candidate === status);

const knownStatusOf = (run: Run): RunStatus => {
  if (run.status === UNKNOWN_VALUE) throw new Error(`run ${run.id} has a status this build does not know, so it is not acted on`);
  return run.status;
};

const sqlList = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const KNOWN_RUN_VALUES = `
  r.history_mode IN (${sqlList(HISTORY_MODES)})
  AND r.origin IN (${sqlList(MEMORY_ORIGINS)})
  AND (r.cancel_origin IS NULL OR r.cancel_origin IN (${sqlList(CANCEL_ORIGINS)}))
  AND (r.stop_reason IS NULL OR r.stop_reason IN (${sqlList(STOP_REASONS)}))
  AND EXISTS (SELECT 1 FROM sessions known WHERE known.id = r.session_id AND known.permission_mode IN (${sqlList(PERMISSION_MODES)}))
`;

const CLAIMABLE = `
  ${KNOWN_RUN_VALUES}
  AND (
    (r.status = 'QUEUED' AND r.available_at <= :now)
    OR (r.status IN ('RUNNING', 'CANCELLING') AND r.available_at <= :now AND (r.lease_expires_at IS NULL OR r.lease_expires_at <= :now))
  )
  AND NOT (r.status = 'CANCELLING' AND r.cancel_origin IN ('QUEUED', 'WAITING_HUMAN'))
  AND NOT EXISTS (
    SELECT 1 FROM runs earlier
    WHERE earlier.session_id = r.session_id
      AND earlier.ordinal < r.ordinal
      AND earlier.status NOT IN ('COMPLETED', 'STOPPED', 'FAILED', 'CANCELLED')
  )
  AND NOT EXISTS (
    SELECT 1 FROM runs earlier
    WHERE earlier.session_id = r.session_id
      AND earlier.ordinal < r.ordinal
      AND (earlier.history_mode NOT IN (${sqlList(HISTORY_MODES)}) OR (earlier.stop_reason IS NOT NULL AND earlier.stop_reason NOT IN (${sqlList(STOP_REASONS)})))
  )
`;

export const FIDELITY_PRUNE_BATCH_ROWS = 500;

const TAKEOVER = "(r.status IN ('RUNNING', 'CANCELLING') AND r.lease_owner IS NOT NULL)";

const RUN_MAX_ATTEMPTS = "MIN(:maxAttempts, COALESCE(json_extract(r.limits_json, '$.maxFailedAttempts'), :maxAttempts))";

const EXHAUSTED = `((${TAKEOVER} AND r.failed_attempts + 1 >= ${RUN_MAX_ATTEMPTS}) OR r.attempts + 1 > :maxTotalAttempts)`;

const CLAIM_ORDER = 'ORDER BY r.available_at, r.created_at, r.rowid';

const RUN_INSERT_SQL = `
  INSERT INTO runs (
    id, session_id, ordinal, idempotency_key, request_digest, previous_run_id, history_mode, parent_run_id, parent_call_id, status, version, lease_token,
    available_at, attempts, failed_attempts, cancel_requested, deadline_at, limits_json, usage_json, step, last_seq, pins, dead_letter, created_at, origin, client_id
  ) VALUES (
    :id, :sessionId, :ordinal, :idempotencyKey, :requestDigest, :previousRunId, :historyMode, :parentRunId, :parentCallId, 'QUEUED', 0, 0,
    :availableAt, 0, 0, 0, :deadlineAt, :limits, :usage, 0, 0, :pins, 0, :createdAt, :origin, :clientId
  )
`;

const RUN_WRITE_SQL = `
  UPDATE runs SET
    status = :status,
    stop_reason = :stopReason,
    version = :version,
    lease_owner = :leaseOwner,
    lease_generation = CASE WHEN :leaseOwner IS NULL THEN NULL ELSE lease_generation END,
    lease_token = :leaseToken,
    lease_expires_at = :leaseExpiresAt,
    available_at = :availableAt,
    attempts = :attempts,
    failed_attempts = :failedAttempts,
    cancel_requested = :cancelRequested,
    usage_json = :usage,
    step = :step,
    last_seq = :lastSeq,
    error_json = :error,
    dead_letter = :deadLetter,
    cancel_origin = :cancelOrigin
  WHERE id = :id
`;

const FENCE_SQL = `
  UPDATE runs SET version = version
  WHERE id = :runId AND lease_token = :leaseToken AND lease_owner = :workerId AND status IN ('RUNNING', 'CANCELLING')
  RETURNING *
`;

const TERMINAL_LIST = TERMINAL_STATUSES.map((status) => `'${status}'`).join(', ');

const ROOT_SESSION = 'NOT EXISTS (SELECT 1 FROM runs child WHERE child.session_id = s.id AND child.parent_run_id IS NOT NULL)';

export const SESSION_PAGE_ROWS = REPORT_PAGE_ROWS;

const LISTED_SESSION_COLUMNS = `s.*,
       (SELECT r.id FROM runs r WHERE r.session_id = s.id AND r.ordinal = (SELECT MIN(a.ordinal) FROM runs a WHERE a.session_id = s.id AND a.status NOT IN (${TERMINAL_LIST}))) AS active_run_id,
       (SELECT r.created_at FROM runs r WHERE r.session_id = s.id AND r.ordinal = (SELECT MIN(a.ordinal) FROM runs a WHERE a.session_id = s.id AND a.status NOT IN (${TERMINAL_LIST}))) AS active_run_at,
       (SELECT r.id FROM runs r WHERE r.session_id = s.id AND r.ordinal = (SELECT MAX(l.ordinal) FROM runs l WHERE l.session_id = s.id)) AS latest_run_id,
       (SELECT r.created_at FROM runs r WHERE r.session_id = s.id AND r.ordinal = (SELECT MAX(l.ordinal) FROM runs l WHERE l.session_id = s.id)) AS latest_run_at`;

const sessionPageOf = (db: DatabaseSync, index: string, folder: string) =>
  db.prepare(
    `SELECT ${LISTED_SESSION_COLUMNS}
     FROM sessions s INDEXED BY ${index}
     WHERE ${folder}${ROOT_SESSION} AND (s.created_at, s.id) > (:afterCreatedAt, :afterId)
     ORDER BY s.created_at, s.id LIMIT :fetch`,
  );

const SESSION_CURSOR = /^(\d+):([0-9a-f-]+)$/;

const sessionCursorOf = (session: Session): string => `${session.createdAt}:${session.id}`;

const afterCursor = (cursor: string | null): { afterCreatedAt: number; afterId: string } => {
  if (cursor === null) return { afterCreatedAt: -1, afterId: '' };
  const parts = SESSION_CURSOR.exec(cursor);
  if (parts === null) throw new RangeError(`the session cursor ${JSON.stringify(cursor)} was not given by this list`);
  return { afterCreatedAt: Number(parts[1]), afterId: String(parts[2]) };
};

const FENCE_NONCE_BYTE_LENGTH = 16;

const terminalRootRunsSql = (eventType: 'run.started' | 'tool.offered', before = false): string =>
  `SELECT r.* FROM runs r JOIN sessions s ON s.id = r.session_id
   WHERE s.cwd = :project AND r.parent_run_id IS NULL AND r.status IN (${TERMINAL_LIST})${
     before ? ' AND (r.created_at < :beforeCreatedAt OR (r.created_at = :beforeCreatedAt AND r.rowid < (SELECT b.rowid FROM runs b WHERE b.id = :beforeId)))' : ''
   }
     AND EXISTS (SELECT 1 FROM events e WHERE e.run_id = r.id AND e.type = '${eventType}')
   ORDER BY r.created_at DESC, r.rowid DESC LIMIT :limit`;

const sessionSummariesSql = (index: string, folder: string): string => `
  WITH root_sessions AS (
    SELECT s.id, s.created_at
    FROM sessions s INDEXED BY ${index}
    WHERE ${folder}${ROOT_SESSION}
  ),
  root_runs AS (
    SELECT r.session_id,
           COUNT(*) AS run_count,
           MIN(r.ordinal) AS first_ordinal,
           MIN(CASE WHEN r.status NOT IN (${TERMINAL_LIST}) THEN r.ordinal END) AS active_ordinal
    FROM runs r
    JOIN root_sessions rs ON rs.id = r.session_id
    WHERE r.parent_run_id IS NULL
    GROUP BY r.session_id
  )
  SELECT rs.id,
         rs.created_at,
         COALESCE(rr.run_count, 0) AS run_count,
         ar.id AS active_run_id,
         ar.status AS active_run_status,
         ar.last_seq AS active_run_last_seq,
         fr.id AS first_run_id,
         fe.type AS first_event_type,
         CASE WHEN fe.type = 'user.message' THEN json_extract(fe.payload_json, '$.text') ELSE NULL END AS first_event_text
  FROM root_sessions rs
  LEFT JOIN root_runs rr ON rr.session_id = rs.id
  LEFT JOIN runs ar ON ar.session_id = rs.id AND ar.ordinal = rr.active_ordinal
  LEFT JOIN runs fr ON fr.session_id = rs.id AND fr.ordinal = rr.first_ordinal
  LEFT JOIN events fe ON fe.run_id = fr.id AND fe.seq = (SELECT MIN(e.seq) FROM events e WHERE e.run_id = fr.id)
  ORDER BY rs.created_at DESC, rs.id DESC
`;

const prepareStatements = (db: DatabaseSync) => ({
  insertSession: db.prepare(
    `INSERT INTO sessions (id, name, inbound_policy, cwd, env_json, permission_mode, model, reasoning_effort, agent_mode, output_style, bypass_allowed, sandbox_network, additional_directories_json, mcp_servers_json, created_at, fence_nonce)
     VALUES (:id, :name, :inboundPolicy, :cwd, :env, :permissionMode, :model, :effort, :agentMode, :outputStyle, :bypassAllowed, :sandboxNetwork, :additionalDirectories, :mcpServers, :createdAt, :fenceNonce)`,
  ),
  updateSessionMcpServers: db.prepare('UPDATE sessions SET mcp_servers_json = :mcpServers WHERE id = :id'),
  updateSessionMode: db.prepare('UPDATE sessions SET permission_mode = :permissionMode WHERE id = :id'),
  updateSessionModel: db.prepare('UPDATE sessions SET model = :model WHERE id = :id'),
  updateSessionEffort: db.prepare('UPDATE sessions SET reasoning_effort = :effort WHERE id = :id'),
  updateSessionAgentMode: db.prepare('UPDATE sessions SET agent_mode = :mode WHERE id = :id'),
  clearSessionAgentMode: db.prepare('UPDATE sessions SET agent_mode = NULL WHERE id = :id AND agent_mode = :mode'),
  updateSessionOutputStyle: db.prepare('UPDATE sessions SET output_style = :outputStyle WHERE id = :id'),
  updateSessionName: db.prepare('UPDATE sessions SET name = :name WHERE id = :id'),
  updateSessionInbound: db.prepare('UPDATE sessions SET inbound_policy = :inboundPolicy WHERE id = :id'),
  activeSessions: db.prepare(
    `SELECT s.*,
       CASE
         WHEN EXISTS (SELECT 1 FROM runs r WHERE r.session_id = s.id AND r.status = 'WAITING_HUMAN') THEN 'WAITING_HUMAN'
         WHEN EXISTS (SELECT 1 FROM runs r WHERE r.session_id = s.id AND r.status NOT IN (${TERMINAL_LIST})) THEN 'RUNNING'
         ELSE NULL
       END AS active_run_status,
       COALESCE((SELECT MAX(e.created_at) FROM events e WHERE e.session_id = s.id), s.created_at) AS updated_at
     FROM sessions s
     WHERE s.id IN (SELECT value FROM json_each(:watchedIds))
        OR EXISTS (SELECT 1 FROM runs r WHERE r.session_id = s.id AND r.status NOT IN (${TERMINAL_LIST}))
     ORDER BY updated_at DESC, s.created_at DESC`,
  ),
  sessionPromptRows: db.prepare("SELECT payload_json FROM events WHERE session_id = :sessionId AND type = 'user.message' ORDER BY id"),
  sessionMaxEventId: db.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM events WHERE session_id = :sessionId'),
  selectSession: db.prepare('SELECT * FROM sessions WHERE id = :id'),
  selectListedSession: db.prepare(`SELECT ${LISTED_SESSION_COLUMNS} FROM sessions s WHERE s.id = :id`),
  sessionPage: sessionPageOf(db, 'sessions_by_created', ''),
  sessionPageByCwd: sessionPageOf(db, 'sessions_by_cwd_created', 'cwd = :cwd AND '),
  summarySessions: db.prepare(sessionSummariesSql('sessions_by_created', '')),
  summarySessionsByCwd: db.prepare(sessionSummariesSql('sessions_by_cwd_created', 's.cwd = :cwd AND ')),
  summaryRootRuns: db.prepare(
    `SELECT id, status, last_seq FROM runs
     WHERE session_id = :sessionId AND parent_run_id IS NULL
     ORDER BY ordinal ASC`,
  ),
  firstRunEvent: db.prepare('SELECT * FROM events WHERE run_id = :runId ORDER BY seq ASC LIMIT 1'),
  childRuns: db.prepare('SELECT * FROM runs WHERE parent_run_id = :runId ORDER BY created_at, rowid'),
  childByCall: db.prepare('SELECT * FROM runs WHERE parent_run_id = :parentRunId AND parent_call_id = :parentCallId'),
  parentSessionOf: db.prepare(
    'SELECT p.session_id AS parent_session_id FROM runs c JOIN runs p ON p.id = c.parent_run_id WHERE c.session_id = :sessionId AND c.parent_run_id IS NOT NULL LIMIT 1',
  ),
  descendantSessionRuns: db.prepare(
    `WITH RECURSIVE tree(id) AS (SELECT id FROM runs WHERE session_id = :sessionId UNION SELECT c.id FROM runs c JOIN tree t ON c.parent_run_id = t.id)
     SELECT r.session_id AS session_id FROM runs r JOIN tree t ON r.id = t.id WHERE r.session_id <> :sessionId AND r.status NOT IN (${TERMINAL_LIST})`,
  ),
  treeSpend: db.prepare(
    `WITH RECURSIVE tree(id) AS (SELECT :rootId UNION ALL SELECT r.id FROM runs r JOIN tree t ON r.parent_run_id = t.id)
     SELECT COALESCE(SUM(json_extract(r.usage_json, '$.totalTokens')), 0) AS total_tokens,
            COALESCE(SUM(json_extract(r.usage_json, '$.costNano')), 0) AS cost_nano,
            COALESCE(SUM(json_extract(r.usage_json, '$.unpricedCalls')), 0) AS unpriced_calls,
            COALESCE(SUM(CASE WHEN r.id = :exceptId OR r.status IN (${TERMINAL_LIST}) THEN 0 ELSE r.reserved_tokens END), 0) AS reserved_tokens,
            COALESCE(SUM(CASE WHEN r.id = :exceptId OR r.status IN (${TERMINAL_LIST}) THEN 0 ELSE r.reserved_nano END), 0) AS reserved_nano,
            COUNT(*) AS runs_read
     FROM runs r JOIN tree t ON r.id = t.id`,
  ),
  reserveBudget: db.prepare('UPDATE runs SET reserved_tokens = :tokens, reserved_nano = :nano WHERE id = :id'),
  waitingInSessionTree: db.prepare(
    `WITH RECURSIVE tree(session_id) AS (
       SELECT :rootSessionId
       UNION
       SELECT c.session_id FROM runs c JOIN runs p ON c.parent_run_id = p.id JOIN tree t ON p.session_id = t.session_id
     )
     SELECT r.id FROM runs r WHERE r.status = 'WAITING_TOOL' AND r.session_id IN (SELECT session_id FROM tree) ORDER BY r.created_at, r.rowid`,
  ),
  activeRunsOfSession: db.prepare(`SELECT id FROM runs WHERE session_id = :sessionId AND status NOT IN (${TERMINAL_LIST}) ORDER BY ordinal`),
  jobs: prepareJobStatements(db),
  pruneFidelityVerdicts: db.prepare(
    `DELETE FROM fidelity_verdicts WHERE (run_id, cwd, fold_version, token) IN (
       SELECT run_id, cwd, fold_version, token FROM fidelity_verdicts WHERE fold_version < :bound LIMIT :limit
     )`,
  ),
  dataVersion: db.prepare('PRAGMA data_version'),
  selectRun: db.prepare('SELECT * FROM runs WHERE id = :id'),
  leaseTokenOf: db.prepare('SELECT lease_token FROM runs WHERE id = :runId'),
  latestEventSeq: db.prepare('SELECT seq FROM events WHERE run_id = :runId AND type = :type AND seq < :beforeSeq ORDER BY seq DESC LIMIT 1'),
  eventAt: db.prepare('SELECT * FROM events WHERE run_id = :runId AND seq = :seq'),
  latestSessionEventTime: db.prepare('SELECT created_at FROM events WHERE session_id = :sessionId ORDER BY id DESC LIMIT 1'),
  activeRunExists: db.prepare(
    `SELECT EXISTS (SELECT 1 FROM runs WHERE session_id = :sessionId AND status NOT IN (${TERMINAL_STATUSES.map((status) => `'${status}'`).join(', ')})) AS active`,
  ),
  anyActiveRunExists: db.prepare(`SELECT EXISTS (SELECT 1 FROM runs WHERE status NOT IN (${TERMINAL_LIST})) AS active`),
  selectRunByKey: db.prepare('SELECT * FROM runs WHERE session_id = :sessionId AND idempotency_key = :key'),
  listRuns: db.prepare('SELECT * FROM runs WHERE session_id = :sessionId ORDER BY ordinal'),
  terminalRunIdsWithCheckpoint: db.prepare(
    `SELECT DISTINCT r.id
     FROM idempotency i
     JOIN runs r ON r.id = json_extract(i.meta_json, '$.runId')
     WHERE i.state = 'PENDING'
       AND json_type(i.meta_json, '$.checkpoint') = 'object'
       AND r.status IN (${TERMINAL_LIST})
     ORDER BY r.created_at, r.rowid`,
  ),
  latestRunOfSession: db.prepare('SELECT id FROM runs WHERE session_id = :sessionId ORDER BY ordinal DESC LIMIT 1'),
  nextOrdinal: db.prepare('SELECT COALESCE(MAX(ordinal), 0) + 1 AS next FROM runs WHERE session_id = :sessionId'),
  insertRun: db.prepare(RUN_INSERT_SQL),
  writeRun: db.prepare(RUN_WRITE_SQL),
  insertEvent: db.prepare(
    `INSERT INTO events (run_id, session_id, seq, step, lease_token, created_at, type, payload_json, pinned_digest, shown, call_id, approval_id, tool_name, notice_code, model_call_json)
     VALUES (:runId, :sessionId, :seq, :step, :leaseToken, :createdAt, :type, :payload, :pinnedDigest, :shown, :callId, :approvalId, :toolName, :noticeCode, :modelCallJson)`,
  ),
  dueWaitingRuns: db.prepare(
    `SELECT r.id FROM runs r
     WHERE ${KNOWN_RUN_VALUES}
       AND (
         (r.status = 'QUEUED' AND r.deadline_at <= :nowMs)
         OR (
           r.status = 'WAITING_HUMAN'
           AND (
             r.deadline_at <= :nowMs
             OR EXISTS (SELECT 1 FROM approvals a WHERE a.run_id = r.id AND a.status = 'pending' AND a.expires_at <= :nowMs)
           )
         )
         OR (r.status = 'WAITING_TOOL' AND r.available_at <= :nowMs)
       )
     ORDER BY r.created_at, r.rowid`,
  ),
  runEvents: db.prepare('SELECT * FROM events WHERE run_id = :runId AND seq > :after ORDER BY seq LIMIT :limit'),
  lastTerminalRootRuns: db.prepare(terminalRootRunsSql('run.started')),
  lastTerminalRootRunsBefore: db.prepare(terminalRootRunsSql('run.started', true)),
  lastToolOfferedRootRuns: db.prepare(terminalRootRunsSql('tool.offered')),
  toolOfferedNames: db.prepare(
    `WITH RECURSIVE tree(id) AS (SELECT :runId UNION ALL SELECT r.id FROM runs r JOIN tree t ON r.parent_run_id = t.id)
     SELECT DISTINCT n.value AS name
     FROM tree t
     JOIN events e ON e.run_id = t.id AND e.seq = (SELECT MAX(o.seq) FROM events o WHERE o.run_id = t.id AND o.type = 'tool.offered')
     JOIN json_each(e.payload_json, '$.names') n
     ORDER BY name`,
  ),
  hasToolOffered: db.prepare("SELECT 1 AS present FROM events WHERE run_id = :runId AND type = 'tool.offered' LIMIT 1"),
  modelChanges: db.prepare("SELECT * FROM events WHERE session_id = :sessionId AND type = 'model.changed' AND id > :after ORDER BY id"),
  modelChangesBetweenPrompts: db.prepare(
    `SELECT * FROM events WHERE session_id = :sessionId AND type = 'model.changed'
       AND id > (SELECT MIN(id) FROM events WHERE run_id = :previousRunId AND type = 'user.message')
       AND id < (SELECT MIN(id) FROM events WHERE run_id = :runId AND type = 'user.message')
     ORDER BY id`,
  ),
  sessionEvents: db.prepare('SELECT * FROM events WHERE session_id = :sessionId AND id > :after ORDER BY id LIMIT :limit'),
  sessionAgentStates: db.prepare("SELECT * FROM events WHERE session_id = :sessionId AND type = 'agent.state' AND id > :afterId ORDER BY id"),
  latestModelChangeId: db.prepare("SELECT MAX(id) AS id FROM events WHERE session_id = :sessionId AND type = 'model.changed'"),
  agentSessionsDesc: db.prepare("SELECT * FROM events WHERE session_id = :sessionId AND type = 'agent.session' ORDER BY id DESC"),
  waitingHumanRunIds: db.prepare("SELECT id FROM runs WHERE status = 'WAITING_HUMAN' ORDER BY rowid"),
  latestAgentWindow: db.prepare(LATEST_AGENT_WINDOW_SQL),
  latestAgentSession: db.prepare("SELECT * FROM events WHERE session_id = :sessionId AND type = 'agent.session' ORDER BY id DESC LIMIT 1"),
  pendingUserShell: db.prepare(
    `SELECT * FROM events WHERE session_id = :sessionId AND run_id IS NULL AND type = 'user_shell'
       AND id > COALESCE((SELECT MAX(id) FROM events WHERE session_id = :sessionId AND type = 'user.message' AND seq = 1), 0)
     ORDER BY id`,
  ),
  listExhausted: db.prepare(`SELECT r.* FROM runs r WHERE ${CLAIMABLE} AND ${EXHAUSTED} ${CLAIM_ORDER}`),
  exhaustedById: db.prepare(`SELECT r.* FROM runs r WHERE r.id = :id AND ${CLAIMABLE} AND ${EXHAUSTED}`),
  pendingPermissionRequests: db.prepare(
    `SELECT e.* FROM approvals a JOIN events e ON e.run_id = a.run_id AND e.type = 'tool.permission.requested' AND e.approval_id = a.id
     WHERE a.status = 'pending' AND a.kind = 'permission' AND e.shown IS NULL
     ORDER BY a.run_id, e.seq`,
  ),
  pendingPermissionRequestsOfRun: db.prepare(
    `SELECT e.* FROM approvals a JOIN events e ON e.run_id = a.run_id AND e.type = 'tool.permission.requested' AND e.approval_id = a.id
     WHERE a.run_id = :runId AND a.status = 'pending' AND a.kind = 'permission' AND e.shown IS NULL
     ORDER BY e.seq`,
  ),
  listSweeperOwned: db.prepare(
    `SELECT r.* FROM runs r
     WHERE ${KNOWN_RUN_VALUES} AND r.status = 'CANCELLING' AND r.cancel_origin IN ('QUEUED', 'WAITING_HUMAN') AND (r.lease_owner IS NULL OR r.lease_expires_at <= :now)
     ORDER BY r.created_at, r.rowid`,
  ),
  sweeperOwnedById: db.prepare(
    `SELECT r.* FROM runs r
     WHERE r.id = :id AND ${KNOWN_RUN_VALUES} AND r.status = 'CANCELLING' AND r.cancel_origin IN ('QUEUED', 'WAITING_HUMAN') AND (r.lease_owner IS NULL OR r.lease_expires_at <= :now)`,
  ),
  leasedElsewhere: db.prepare(
    `SELECT id, lease_owner, lease_token FROM runs
     WHERE status IN ('RUNNING', 'CANCELLING') AND lease_owner IS NOT NULL AND lease_owner <> :workerId AND lease_expires_at > :now
     ORDER BY id`,
  ),
  claimTakeover: db.prepare(
    `SELECT CASE WHEN ${TAKEOVER} THEN r.lease_expires_at END AS taken_from
     FROM runs r WHERE ${CLAIMABLE} AND NOT ${EXHAUSTED} ${CLAIM_ORDER} LIMIT 1`,
  ),
  claim: db.prepare(
    `UPDATE runs SET
       status = CASE WHEN status = 'QUEUED' THEN 'RUNNING' ELSE status END,
       version = version + 1,
       lease_owner = :workerId,
       lease_generation = :generation,
       lease_token = lease_token + 1,
       lease_expires_at = :leaseExpiresAt,
       attempts = attempts + 1,
       failed_attempts = CASE
         WHEN status IN ('RUNNING', 'CANCELLING') AND lease_owner IS NOT NULL THEN failed_attempts + 1
         ELSE failed_attempts
       END
     WHERE id = (
       SELECT r.id FROM runs r WHERE ${CLAIMABLE} AND NOT ${EXHAUSTED} ${CLAIM_ORDER} LIMIT 1
     )
     RETURNING *`,
  ),
  heartbeat: db.prepare(
    `UPDATE runs SET lease_expires_at = :leaseExpiresAt
     WHERE id = :runId AND lease_token = :leaseToken AND lease_owner = :workerId AND status IN ('RUNNING', 'CANCELLING')
     RETURNING status, cancel_requested, id`,
  ),
  fence: db.prepare(FENCE_SQL),
  heldWithUnknownStatus: db.prepare(
    `SELECT * FROM runs WHERE id = :runId AND lease_token = :leaseToken AND lease_owner = :workerId AND status NOT IN (${sqlList(RUN_STATUSES)})`,
  ),
  releaseHeldLease: db.prepare(
    `UPDATE runs SET version = version + 1, lease_owner = NULL, lease_generation = NULL, lease_expires_at = NULL, available_at = :availableAt, failed_attempts = 0, attempts = :attempts
     WHERE id = :runId AND lease_token = :leaseToken AND lease_owner = :workerId`,
  ),
  inheritedEvent: db.prepare("SELECT 1 AS present FROM events WHERE run_id = :runId AND type = 'context.inherited' LIMIT 1"),
  resolvedApprovalOfCall: db.prepare(
    "SELECT option_id FROM approvals WHERE run_id = :runId AND call_id = :callId AND status = 'resolved' ORDER BY COALESCE(resolved_at, created_at) DESC, rowid DESC",
  ),
});

type Statements = ReturnType<typeof prepareStatements>;

type StatusChange = {
  edges: Record<Stored<RunStatus>, readonly RunStatus[]>;
  availableAt?: number;
  patch?: StatusPatch;
  deadLetter?: boolean;
  resetFailures?: boolean;
  refundAttempt?: boolean;
};

const decodeModelCallRecord = (row: Row): ModelCallRecord => {
  const seq = readerFor('events', 'model call', row).number('seq');
  const identity = `seq ${seq}`;
  const reader = readerFor('events', identity, row);
  const step = reader.number('step');
  const type = reader.string('type');
  const detail = expectRecord('events', identity, 'model_call_json', reader.json('model_call_json'));
  const attempt = detail['attempt'];
  if (typeof attempt !== 'number') throw corrupt('events', identity, 'column model_call_json carries no attempt');
  if (type === 'model.requested') {
    const anatomy = detail['anatomy'] ?? null;
    const prefix = detail['prefix'] ?? null;
    return { kind: 'requested', seq, step, attempt, ...(anatomy === null ? {} : { anatomy: anatomy as TokenAnatomy }), ...(prefix === null ? {} : { prefix: prefix as RunTracePrefix }) };
  }
  const timing = detail['timing'] ?? null;
  const responseIdValue = detail['responseId'] ?? null;
  if (responseIdValue !== null && typeof responseIdValue !== 'string') throw corrupt('events', identity, 'column model_call_json carries a response id that is not a string');
  const responseId = responseIdValue;
  return { kind: 'responded', seq, step, attempt, ...(responseId === null ? {} : { responseId }), ...(timing === null ? {} : { timing: expectRecord('events', identity, 'timing', timing) as CallTiming }) };
};

const assertPositiveInteger = (name: string, value: number): void => {
  if (!Number.isInteger(value) || value < 1) throw new RangeError(`openRuntimeStore: ${name} must be a positive integer, got ${value}`);
};

export const migrateRuntimeDatabase = (file: string, busyTimeoutMs: number): void => {
  const db = openDatabase(file, { busyTimeoutMs });
  try {
    migrate(db, MIGRATIONS);
  } finally {
    db.close();
  }
};

export const openRuntimeStore = (options: RuntimeStoreOptions): RuntimeStore => {
  assertPositiveInteger('leaseMs', options.leaseMs);
  assertPositiveInteger('maxAttempts', options.maxAttempts);
  assertPositiveInteger('maxTotalAttempts', options.maxTotalAttempts);
  if (options.maxTotalAttempts < options.maxAttempts) {
    throw new RangeError(
      `openRuntimeStore: maxTotalAttempts (${options.maxTotalAttempts}) must be at least maxAttempts (${options.maxAttempts})`,
    );
  }
  if (typeof options.home !== 'string') throw new TypeError('openRuntimeStore: home is required');
  const { clock, leaseMs, maxAttempts, maxTotalAttempts, home, fileSystem, random } = options;
  const { db, identity } = openDatabaseWithIdentity(options.path, { busyTimeoutMs: options.busyTimeoutMs });
  let statements: Statements;
  try {
    migrate(db, MIGRATIONS);
    statements = prepareStatements(db);
  } catch (error) {
    db.close();
    throw error;
  }
  const sql = statements;
  const lifetime = new AbortController();
  const blobs = createBlobStore(db, clock, blobDirectoryOf(options.path), { fileSystem, fileSystemSync: options.fileSystemSync, random, lock: options.lock });
  const decodeContext = decodeContextOf(db);
  const announceStart = startAnnouncerOf(db);
  const approvalOps = createApprovalStore(db, clock, random, decodeContext);
  const provenanceKeyProvider = options.provenanceKeyProvider ?? createUnsealedProvenanceKeyProvider();
  const { keepByClassifier, ...memories } = createMemoryStore(db, clock, random, decodeContext, provenanceKeyProvider);
  const executionLedger = createExecutionLedgerStore(db, clock, provenanceKeyProvider);
  const contextCharges = createContextChargeStore(db, clock, decodeContext);
  const reflection = createReflectionStore(db, clock, { memories, endedRun: { append: (runId, payloads) => appendToEndedRun(runId, payloads) } }, decodeContext);
  const governing = createGoverningFactStore(db, clock, random, decodeContext);
  const issueWatch = createIssueWatchStore(db, clock);
  const runFacts = createRunFactsStore(db, decodeContext);
  const journalReader = createJournalReader(db, { lookups: { memories, governing }, ...(options.onDecode === undefined ? {} : { onDecode: options.onDecode }) });
  const trust = createTrustStore(db, clock, home, decodeContext, fileSystem);
  const ruleVerdicts = createRuleVerdictStore(db, clock);
  const originOf = async (cwd: string): Promise<MemoryOrigin> => ((await trust.decisionAsked(cwd, lifetime.signal)).decision === 'trusted' ? 'trusted' : 'untrusted');
  const touched = new Map<string, { runId?: string; sessionId: string }>();
  const preparer = options.preparer;
  const { onDecode, onEncode } = options;
  const records = createAppendRecords(db, onDecode === undefined ? {} : { onDecode });
  const verdicts = createVerdictWriter(db);
  const derived = createDerivedRepair(db, records, decodeContext);
  const recordTouch = (sessionId: string, runId: string | null): void => {
    if (options.onCommit === undefined) return;
    touched.set(`${sessionId}\n${runId ?? ''}`, runId === null ? { sessionId } : { runId, sessionId });
  };

  const announceCommit = (): void => {
    const onCommit = options.onCommit;
    if (onCommit === undefined || touched.size === 0) return;
    const announced = [...touched.values()];
    touched.clear();
    queueMicrotask(() => onCommit(announced));
  };

  const transaction = <T>(fn: () => T): T => {
    try {
      const result = immediateTx(db, fn);
      announceCommit();
      return result;
    } catch (error) {
      touched.clear();
      throw error;
    }
  };
  const derivedReads = createDerivedReads(db, derived, records, transaction);
  const derivedView = derivedReads.view;
  const derivedSnapshot = createDerivedSnapshot(db, decodeContext);


  const observeDecode = (rows: readonly Row[]): void => {
    if (onDecode === undefined) return;
    onDecode(rows.length, rows.reduce((bytes, row) => bytes + (typeof row['payload_json'] === 'string' ? Buffer.byteLength(row['payload_json']) : 0), 0));
  };

  const decodeEvents = (rows: readonly Row[]): RunEvent[] => {
    observeDecode(rows);
    return decodeRunEvents(rows, decodeContext);
  };

  const unshownRequestsOf = (rows: readonly Row[]): { runId: string; approvalId: string }[] =>
    rows.map((row) => {
      const reader = readerFor('events', String(row['id']), row);
      return { runId: reader.string('run_id'), approvalId: reader.string('approval_id') };
    });

  const modelChangeOf = (sessionId: string, row: Row): Extract<SessionEvent, { type: 'model.changed' }> => {
    observeDecode([row]);
    const event = decodeKnownEvent(row, decodeContext);
    if (event === undefined || event.type !== 'model.changed') throw new Error(`event ${String(row['id'])} of session ${sessionId} is not a model.changed event`);
    return event;
  };

  const decodeKnownEvents = (rows: readonly Row[]): (RunEvent | SessionEvent)[] => {
    observeDecode(rows);
    return rows.flatMap((row) => decodeKnownEvent(row, decodeContext) ?? []);
  };

  const fillPage = <E>(after: number, limit: number, fetch: (after: number, limit: number) => Row[], cursorOf: (row: Row) => number, decode: (rows: readonly Row[]) => E[]): E[] => {
    const kept: E[] = [];
    for (let cursor = after; ; ) {
      const wanted = limit - kept.length;
      const rows = fetch(cursor, wanted);
      kept.push(...decode(rows));
      const last = rows.at(-1);
      if (last === undefined || rows.length < wanted || kept.length >= limit) return kept;
      cursor = cursorOf(last);
    }
  };

  const decodeStreamEvents = (rows: readonly Row[]): (RunEvent | SessionEvent | OpaqueEvent)[] => {
    observeDecode(rows);
    return rows.map((row) => decodeStoredEvent(row, decodeContext));
  };

  const insertEvent = (event: {
    runId: string | null;
    sessionId: string;
    seq: number | null;
    step: number | null;
    leaseToken: number | null;
    createdAt: number;
    payload: RunEventPayload | SessionEventPayload;
  }): void => {
    const payload = canonicalJson(event.payload);
    onEncode?.('event', Buffer.byteLength(payload));
    const inserted = sql.insertEvent.run({
      runId: event.runId,
      sessionId: event.sessionId,
      seq: event.seq,
      step: event.step,
      leaseToken: event.leaseToken,
      createdAt: event.createdAt,
      type: event.payload.type,
      payload,
      pinnedDigest: event.payload.type === 'model.requested' ? (event.payload.pinnedDigest ?? null) : null,
      shown: event.payload.type === 'tool.permission.requested' && event.payload.shown !== undefined ? 1 : null,
      ...columnsOf(event.payload),
    });
    if (event.runId !== null && event.seq !== null && event.step !== null) derived.recordAppended({ eventId: Number(inserted.lastInsertRowid), runId: event.runId, sessionId: event.sessionId, seq: event.seq, step: event.step, payload: event.payload });
    recordTouch(event.sessionId, event.runId);
  };

  const approvalAnnounced = (runId: string, approvalId: string): boolean =>
    derivedView.permissionRequestOf(runId, approvalId) !== undefined || derivedView.elicitationRequested(runId, approvalId) || derivedView.unknownRequestOf(runId, approvalId) !== undefined;

  const cancelledEvent = (approval: Approval, reason: 'expired' | 'withdrawn' | 'superseded'): RunEventPayload =>
    approval.kind === 'elicitation'
      ? { type: 'tool.elicitation.cancelled', inputId: approval.id, reason }
      : approval.kind === 'unknown_effect'
        ? { type: 'tool.unknown.cancelled', approvalId: approval.id, reason }
        : { type: 'tool.permission.cancelled', approvalId: approval.id, reason };

  const listedSessionOf = (row: Row): ListedSession => {
    const reader = readerFor('sessions', String(row['id']), row);
    return { ...decodeSession(row, decodeContext), activeRunId: reader.nullableString('active_run_id'), activeRunAt: reader.nullableNumber('active_run_at'), latestRunId: reader.nullableString('latest_run_id'), latestRunAt: reader.nullableNumber('latest_run_at') };
  };

  const requireRun = (runId: string): Run => {
    const row = sql.selectRun.get({ id: runId });
    if (row === undefined) throw new Error(`unknown run ${runId}`);
    return decodeRun(row, decodeContext);
  };

  const requestBodies = new Map<string, { leaseToken: number; event: Extract<RunEvent, { type: 'model.requested' }> }>();

  const readLatestRequest = (runId: string, beforeSeq: number): Extract<RunEvent, { type: 'model.requested' }> | undefined => {
    const latest = sql.latestEventSeq.get({ runId, type: 'model.requested', beforeSeq });
    if (latest === undefined) return undefined;
    const seq = Number(latest.seq);
    const leaseToken = Number(sql.leaseTokenOf.get({ runId })?.lease_token);
    const cached = requestBodies.get(runId);
    if (cached !== undefined && cached.leaseToken === leaseToken && cached.event.seq === seq) return cached.event;
    const [decoded] = decodeEvents(sql.eventAt.all({ runId, seq }));
    if (decoded === undefined || decoded.type !== 'model.requested') throw new Error(`run ${runId} seq ${seq} is not a model.requested event`);
    if (cached === undefined || cached.leaseToken !== leaseToken || cached.event.seq < seq) requestBodies.set(runId, { leaseToken, event: decoded });
    return decoded;
  };

  const writeRun = (run: Run): void => {
    refuseUnknown(`run ${run.id}`, [run.status, run.stopReason, run.cancelOrigin]);
    if (run.leaseOwner === null) requestBodies.delete(run.id);
    const result = sql.writeRun.run({
      id: run.id,
      status: run.status,
      stopReason: run.stopReason ?? null,
      version: run.version,
      leaseOwner: run.leaseOwner,
      leaseToken: run.leaseToken,
      leaseExpiresAt: run.leaseExpiresAt,
      availableAt: run.availableAt,
      attempts: run.attempts,
      failedAttempts: run.failedAttempts,
      cancelRequested: run.cancelRequested ? 1 : 0,
      usage: canonicalJson(run.usage),
      step: run.step,
      lastSeq: run.lastSeq,
      error: run.error === undefined ? null : canonicalJson(run.error),
      deadLetter: run.deadLetter ? 1 : 0,
      cancelOrigin: run.cancelOrigin,
    });
    if (Number(result.changes) !== 1) throw new Error(`run ${run.id} could not be written`);
  };

  const callMutationFacts = (runId: string, callId: string): MutationFacts => {
    const context = derivedSnapshot.read((view) => view.toolCallContextOf(runId, callId));
    const approvalRow = sql.resolvedApprovalOfCall.get({ runId, callId });
    const optionId = approvalRow === undefined ? null : readerFor('approvals', callId, approvalRow).nullableString('option_id');
    const rejected = typeof optionId === 'string' && optionId.startsWith('reject');
    return { rejected, ...context };
  };

  const ledgerPayloadOf = (runId: string, payload: Extract<RunEventPayload, { type: LedgerEntryKind }>): Record<string, unknown> => {
    switch (payload.type) {
      case 'tool.completed':
        return {
          callId: payload.callId,
          status: payload.status,
          mutates: completionMutates(callMutationFacts(runId, payload.callId), payload),
          ...(payload.command === undefined ? {} : { command: payload.command }),
          ...(payload.exitCode === undefined ? {} : { exitCode: payload.exitCode }),
        };
      case 'tool.reconciled':
        return {
          callId: payload.callId,
          outcome: payload.outcome,
          mutates: reconciliationMutates(callMutationFacts(runId, payload.callId), payload.outcome),
          ...(payload.command === undefined ? {} : { command: payload.command }),
        };
      case 'tool.permission.resolved':
        return {
          ...(payload.approvalId === undefined ? {} : { approvalId: payload.approvalId }),
          ...(payload.optionId === undefined ? {} : { optionId: payload.optionId }),
          ...(payload.rulePersisted === undefined ? {} : { rulePersisted: payload.rulePersisted }),
          ...(payload.resolvedBy === undefined ? {} : { resolvedBy: payload.resolvedBy }),
        };
      case 'verification.completed':
        return {
          ...(payload.round === undefined ? {} : { round: payload.round }),
          ...(payload.conditionId === undefined ? {} : { conditionId: payload.conditionId }),
          ...(payload.command === undefined ? {} : { command: payload.command }),
          ...(payload.outcome === undefined ? {} : { outcome: payload.outcome }),
          ...(payload.mutationSeq === undefined ? {} : { mutationSeq: payload.mutationSeq }),
          ...(payload.exitCode === undefined ? {} : { exitCode: payload.exitCode }),
          ...(payload.screenshotSha256 === undefined ? {} : { screenshotSha256: payload.screenshotSha256 }),
        };
    }
  };

  const appendPayloads = (run: Run, payloads: readonly RunEventPayload[]): Run => {
    let current = run;
    const createdAt = clock.now();
    for (const payload of payloads) {
      const step = Math.max(current.step, payloadStep(payload));
      const seq = current.lastSeq + 1;
      insertEvent({ runId: run.id, sessionId: run.sessionId, seq, step, leaseToken: run.leaseToken, createdAt, payload });
      if (
        payload.type === 'tool.completed' ||
        payload.type === 'tool.reconciled' ||
        payload.type === 'tool.permission.resolved' ||
        payload.type === 'verification.completed'
      ) {
        executionLedger.appendSync(run.id, { eventSeq: seq, kind: payload.type, payload: ledgerPayloadOf(run.id, payload) });
      }
      const spend = spendOf(payload);
      if (spend !== undefined) sql.reserveBudget.run({ id: run.id, tokens: 0, nano: 0 });
      const usage = spend === undefined ? current.usage : addUsage(current.usage, spend);
      current = { ...current, step, lastSeq: seq, usage };
    }
    return current;
  };

  const billedFieldsOfCharge = (charged: Extract<RunEventPayload, { type: 'usage.charged' }>): string => {
    const { timing: _timing, ...fields } = charged;
    return canonicalJson(fields);
  };

  const chargedBefore = (runId: string, payload: RunEventPayload): boolean => {
    if (payload.type !== 'usage.charged' || payload.responseId === undefined) return false;
    const stored = journalReader.eventsOfTypes(runId, ['usage.charged']).find((event) => event.type === 'usage.charged' && event.responseId === payload.responseId);
    if (stored?.type !== 'usage.charged') return false;
    const { id: _id, runId: _run, sessionId: _session, seq: _seq, step: _step, leaseToken: _lease, createdAt: _created, ...charged } = stored;
    if (billedFieldsOfCharge(charged) !== billedFieldsOfCharge(payload)) throw new DuplicateChargeError(payload.responseId);
    return true;
  };

  const appendToEndedRun = (runId: string, payloads: readonly RunEventPayload[]): void => {
    if (payloads.length === 0) return;
    const run = requireRun(runId);
    if (!isTerminal(run.status)) throw new Error(`run ${runId} is ${run.status}: only its worker writes to the journal of a run that has not ended`);
    const fresh = payloads.filter((payload) => !chargedBefore(runId, payload));
    if (fresh.length > 0) writeRun(appendPayloads(run, fresh));
  };

  const withdrawPendingApprovals = (runId: string): RunEventPayload[] =>
    approvalOps.store.listPending(runId).flatMap((approval): RunEventPayload[] => {
      endApproval(approval.id, 'withdrawn');
      return approvalAnnounced(runId, approval.id) ? [cancelledEvent(approval, 'withdrawn')] : [];
    });

  type Need = { runId: string; leading: readonly RunEventPayload[]; expiring: readonly string[] };
  type Prepared = Need & { measured: ContributionMeasured | undefined };

  const operate = async <T>(scope: DerivedScope, plan: () => Need | undefined, commit: (prepared: Prepared | undefined) => T): Promise<T> => {
    for (;;) {
      const need = await derivedReads.read(scope, plan);
      let prepared: Prepared | undefined;
      if (need !== undefined) {
        prepared = preparer === undefined ? { ...need, measured: undefined } : { ...need, measured: await preparer.measure({ runId: need.runId, leading: need.leading }) };
      }
      try {
        return await derivedReads.write(scope, () => commit(prepared));
      } catch (error) {
        if (!(error instanceof StalePreparation) || preparer === undefined) throw error;
      }
    }
  };

  const settleContribution = (run: Run, to: TerminalStatus, prepared: Prepared | undefined): RunEventPayload[] => {
    if (preparer === undefined) return [];
    if (prepared === undefined || prepared.runId !== run.id || prepared.measured === undefined || prepared.measured.lastSeq !== run.lastSeq) throw new StalePreparation(run.id);
    const { contribution } = prepared.measured;
    if (contribution === undefined) return [];
    if (to === 'COMPLETED') {
      memories.stampContributed(
        contribution.items.filter((item) => item.kind === 'memory' && item.contributed).map((item) => item.id),
        clock.now(),
      );
    }
    return [{ type: 'context.contribution', items: contribution.items }];
  };

  const inboxTable = createInboxTable(db, clock, decodeContext);

  const clientTable = createClientTable(db, clock, random);

  const appendToLiveRun = (runId: string, payloads: readonly RunEventPayload[]): void => {
    const run = requireRun(runId);
    if (isTerminal(run.status)) throw new Error(`run ${runId} is ${run.status}: a hook result of an ended run is a session event`);
    writeRun({ ...appendPayloads(run, payloads), version: run.version + 1 });
  };

  const appendToClaim = (claim: Claim, events: readonly RunEventPayload[], appendOptions: { announceStart?: boolean }): AppendResult => {
    rejectContribution(events);
    const run = fenced(claim);
    if (run === undefined) return leaseLost;
    if (appendOptions.announceStart === true) announceStart(run.sessionId);
    if (events.length === 0) return { kind: 'ok', lastSeq: run.lastSeq };
    const next = appendPayloads(run, events);
    writeRun(next);
    derived.repairPage(next.id, next.lastSeq);
    return { kind: 'ok', lastSeq: next.lastSeq };
  };

  const appendSessionEvent = (sessionId: string, payload: SessionEventPayload): void => {
    insertEvent({ runId: null, sessionId, seq: null, step: null, leaseToken: null, createdAt: clock.now(), payload });
  };

  const insertWaiting = (sessionId: string, input: Parameters<typeof inboxTable.insert>[0]): InboxRow => {
    const added = inboxTable.insert(input);
    if (inboxTable.sessionHasOpenRun(sessionId)) announceInbox(sessionId);
    else startNextQueued(sessionId);
    const row = inboxTable.get(added.id);
    if (row === undefined) throw new Error(`inbox row ${added.id} vanished after it was written`);
    return row;
  };

  const hookRows = createHookRows({
    db,
    decodeContext,
    announceStart,
    touch: (sessionId) => recordTouch(sessionId, null),
    clock,
    random,
    clients: clientTable,
    generation: options.generation ?? null,
    transaction,
    approvalPending: (approvalId) => approvalOps.store.get(approvalId)?.status === 'pending',
    runIsTerminal: (runId) => {
      const run = requireRun(runId);
      return { terminal: isTerminal(run.status), sessionId: run.sessionId };
    },
    appendToRun: appendToLiveRun,
    appendSessionEvent,
    originOf: async (sessionId) => originOf(requireSession(sessionId).cwd),
    inboxFull: (sessionId) => inboxTable.pendingCount(sessionId) >= INBOX_MAX_PENDING,
    addQueued: (sessionId, input) =>
      insertWaiting(sessionId, { id: uuidv7(clock, random), sessionId, delivery: 'queue', text: input.text, images: undefined, attachments: undefined, terms: input.terms, origin: input.origin, clientId: input.clientId }),
  });

  const endApproval = (approvalId: string, status: 'expired' | 'withdrawn' | 'superseded'): void => {
    approvalOps.end(approvalId, status);
    hookRows.approvalSettled(approvalId);
  };

  const requestApprovalRow = (input: Parameters<typeof approvalOps.request>[0]): ReturnType<typeof approvalOps.request> => {
    const requested = approvalOps.request(input);
    if (requested.superseded !== undefined) hookRows.approvalSettled(requested.superseded.id);
    return requested;
  };

  const refusePermissionRows = (rows: readonly AnnouncedRowInput[], wait: string): void => {
    if (rows.some((row) => row.kind === 'permission')) throw new Error(`${wait} gets no PermissionRequest, so it takes no permission row`);
  };

  const announcedRows = (run: Run, approvalId: string, rows: readonly AnnouncedRowInput[]): HostRowsWritten =>
    rows.length === 0 ? { written: [], dropped: [] } : hookRows.writeRows(rootSessionIdOf(run.sessionId), rows.map((row) => ({ ...row, runId: run.id, approvalId })));

  const takesSessionFacts = (run: Run): boolean => run.parentRunId === null && run.pins[COMPACT_PIN_KEY] === undefined;

  const takingRun = (claim: LeaseFence): TakingRun => {
    const run = fenced(claim);
    if (run === undefined) return leaseLost;
    return takesSessionFacts(run) ? { kind: 'taking', run } : { kind: 'not_taking' };
  };

  const clientOfRootRun = (sessionId: string, named: string | null): string | null => named ?? clientTable.choiceFor(sessionId);

  const agentTypeOf = (run: Run): { agent_type?: string } => {
    const agent = run.pins['agent'];
    return isRecord(agent) && typeof agent['name'] === 'string' ? { agent_type: agent['name'] } : {};
  };

  const writeSubagentOccurrence = (child: Run, event: 'SubagentStart' | 'SubagentStop'): void => {
    const root = requireRun(rootRunIdOf(child.id));
    hookRows.writeOccurrence({ sessionId: root.sessionId, event, payload: { agent_id: child.sessionId, ...agentTypeOf(child) }, runId: root.id, subjectRunId: child.id, clientId: root.clientId });
  };

  const runEndReason = (run: Run, to: TerminalStatus, patch: StatusPatch): string | undefined => {
    switch (to) {
      case 'FAILED':
        return patch.error?.code;
      case 'STOPPED':
        return patch.stopReason;
      case 'CANCELLED':
        return run.cancelOrigin === null || run.cancelOrigin === UNKNOWN_VALUE ? undefined : run.cancelOrigin;
      case 'COMPLETED':
        return undefined;
    }
  };

  const writeRunEndOccurrence = (run: Run, to: TerminalStatus, patch: StatusPatch): void => {
    if (run.parentRunId !== null) {
      writeSubagentOccurrence(run, 'SubagentStop');
      return;
    }
    if (to === 'COMPLETED') return;
    const reason = runEndReason(run, to, patch);
    hookRows.writeOccurrence({
      sessionId: run.sessionId,
      event: to === 'FAILED' ? 'StopFailure' : 'StopCancelled',
      payload: reason === undefined ? {} : { reason },
      runId: run.id,
      subjectRunId: run.id,
      clientId: run.clientId,
    });
  };

  const announceInbox = (sessionId: string): InboxRow[] => {
    const pending = inboxTable.pending(sessionId);
    insertEvent({ runId: null, sessionId, seq: null, step: null, leaseToken: null, createdAt: clock.now(), payload: { type: 'inbox.changed', pending: pending.map(inboxChangeRow) } });
    return pending;
  };

  const pendingUserShell = (sessionId: string): UserShellRecord[] =>
    sql.pendingUserShell.all({ sessionId }).map((row) => {
      const identity = String(row['id']);
      return userShellRecordOf(identity, expectRecord('events', identity, 'payload_json', readerFor('events', identity, row).json('payload_json')));
    });

  const insertRootRun = (sessionRow: Row, input: CreateRunInput, origin: Stored<MemoryOrigin>, clientId: string | null, source?: InboxDelivery): Run => {
    const session = decodeSession(sessionRow, decodeContext);
    const sessionId = session.id;
    const ordinalRow = sql.nextOrdinal.get({ sessionId });
    if (ordinalRow === undefined) throw new Error(`could not compute the next run ordinal for session ${sessionId}`);
    const ordinal = readerFor('runs', sessionId, ordinalRow).number('next');
    const previous = sql.latestRunOfSession.get({ sessionId });
    const shell = pendingUserShell(sessionId);
    const id = clientTable.nextId('run');
    const now = clock.now();
    sql.insertRun.run({
      id,
      sessionId,
      ordinal,
      idempotencyKey: input.idempotencyKey ?? null,
      requestDigest: input.requestDigest ?? null,
      previousRunId: previous === undefined ? null : readerFor('runs', sessionId, previous).string('id'),
      historyMode: input.history ?? 'inherit',
      parentRunId: null,
      parentCallId: null,
      availableAt: now,
      deadlineAt: now + input.timeoutMs,
      limits: canonicalJson(input.limits),
      usage: canonicalJson({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
      pins: canonicalJson(input.mandate === undefined ? input.pins : { ...input.pins, mandate: input.mandate }),
      createdAt: now,
      origin,
      clientId,
    });
    const inserted = appendPayloads(requireRun(id), [
      {
        type: 'user.message',
        text: input.input,
        ...(input.images === undefined ? {} : { images: input.images }),
        ...(source === undefined ? {} : { source }),
        ...(input.attachments === undefined || input.attachments.length === 0 ? {} : { attachments: input.attachments }),
        ...(input.peerSender === undefined ? {} : { peerSender: input.peerSender }),
        ...(shell.length === 0 ? {} : { shell }),
        ...(input.synthetic === undefined ? {} : { synthetic: input.synthetic }),
      },
      ...(input.skill === undefined ? [] : [{ type: 'skill.activated' as const, name: input.skill.name, content: input.skill.content }]),
    ]);
    writeRun(inserted);
    return requireRun(id);
  };

  const startNextQueued = (sessionId: string): void => {
    if (sql.parentSessionOf.get({ sessionId }) !== undefined) return;
    if (inboxTable.pendingCount(sessionId) === 0 || inboxTable.sessionHasOpenRun(sessionId)) return;
    const sessionRow = sql.selectSession.get({ id: sessionId });
    if (sessionRow === undefined) throw new Error(`session ${sessionId} of a waiting message does not exist`);
    inboxTable.queuePendingSteer(sessionId);
    const head = inboxTable.firstQueued(sessionId);
    if (head === undefined) return;
    if (head.queued === null) throw new Error(`the waiting message ${head.id} was chosen to start a run but records no terms`);
    if (!inboxTable.settle(head.id, 'delivered')) throw new Error(`the first waiting message of session ${sessionId} could not be delivered`);
    const { terms, origin } = head.queued;
    insertRootRun(
      sessionRow,
      {
        input: head.text,
        ...(head.images === undefined ? {} : { images: head.images }),
        ...(head.attachments === undefined ? {} : { attachments: head.attachments }),
        ...(head.peerSender === undefined ? {} : { peerSender: head.peerSender }),
        timeoutMs: terms.timeoutMs,
        limits: terms.limits,
        pins: terms.pins,
        history: 'inherit',
        ...(terms.mandate === undefined ? {} : { mandate: terms.mandate }),
      },
      origin,
      clientOfRootRun(sessionId, head.clientId),
      'queue',
    );
    announceInbox(sessionId);
  };

  const cancelOriginOf = (status: RunStatus): CancelOrigin => {
    const origin = CANCEL_ORIGINS.find((candidate) => candidate === status);
    if (origin === undefined) throw new Error(`a run in status ${status} cannot become CANCELLING`);
    return origin;
  };

  const AGENT_CALL_ROW_TYPES = ['agent.tool.call', 'agent.tool.started', 'agent.tool.updated', 'agent.tool.completed'] as const;

  const closeOpenAgentCallsOf = (runId: string, leadingEvents: readonly RunEventPayload[]): RunEventPayload[] => {
    const written = journalReader.eventsOfTypes(runId, AGENT_CALL_ROW_TYPES);
    const stages = [...written, ...leadingEvents].reduce<Readonly<Record<string, AgentCallStage>>>((known, event) => agentCallStagesAfter(known, event), {});
    return closeOpenAgentCalls(stages);
  };

  const changeStatus = (run: Run, to: RunStatus, change: StatusChange, leadingEvents: readonly RunEventPayload[] = [], prepared?: Prepared): Run => {
    if (!change.edges[run.status].includes(to)) throw new Error(`run ${run.id} has no permitted edge ${run.status} -> ${to}`);
    const from = knownStatusOf(run);
    const patch = change.patch ?? {};
    const reason = patch.stopReason ?? patch.error?.code;
    const statusEvent: RunEventPayload = { type: 'run.status', from, to, ...(reason === undefined ? {} : { reason }) };
    const closure = isTerminal(to) ? closeOpenAgentCallsOf(run.id, leadingEvents) : [];
    const withdrawal = isTerminal(to) || to === 'CANCELLING' ? withdrawPendingApprovals(run.id) : [];
    const contribution = isTerminal(to) ? settleContribution(run, to, prepared) : [];
    const appended = appendPayloads(run, [...leadingEvents, ...closure, ...withdrawal, ...contribution, statusEvent]);
    if (to === 'COMPLETED' && run.parentRunId === null) reflection.enqueue(run.id);
    const keepsLease = to === 'RUNNING' || to === 'CANCELLING';
    const wakesNow = to === 'QUEUED' || (to === 'CANCELLING' && run.leaseOwner === null);
    const availableAt = change.availableAt ?? (wakesNow ? clock.now() : run.availableAt);
    const next: Run = {
      ...appended,
      status: to,
      version: run.version + 1,
      cancelRequested: run.cancelRequested || to === 'CANCELLING' || to === 'CANCELLED',
      cancelOrigin: to === 'CANCELLING' ? cancelOriginOf(from) : null,
      deadLetter: change.deadLetter ?? run.deadLetter,
      ...(keepsLease
        ? {
            leaseOwner: run.leaseOwner,
            leaseExpiresAt: run.leaseExpiresAt,
            availableAt,
            failedAttempts: change.resetFailures === true ? 0 : run.failedAttempts,
            attempts: refundedAttempts(run, change.refundAttempt),
          }
        : clearLease(run, { availableAt, resetFailures: change.resetFailures === true, refundAttempt: change.refundAttempt })),
    };
    if (patch.stopReason !== undefined) next.stopReason = patch.stopReason;
    if (patch.error !== undefined) next.error = patch.error;
    writeRun(next);
    if (isTerminal(to)) writeRunEndOccurrence(run, to, patch);
    if (isTerminal(to) || to === 'CANCELLING') cancelChildren(run.id);
    if (isTerminal(to)) wakeParent(run);
    if (isTerminal(to) && run.parentRunId === null) startNextQueued(run.sessionId);
    return requireRun(run.id);
  };

  const cancelChildren = (runId: string): void => {
    for (const row of sql.childRuns.all({ runId })) {
      const child = decodeRun(row, decodeContext);
      if (isTerminal(child.status) || child.status === 'CANCELLING' || child.status === UNKNOWN_VALUE) continue;
      changeStatus(child, 'CANCELLING', { edges: SERVICE_TRANSITIONS });
    }
  };

  const treeSpendOf = (runId: string, exceptId: string | null): TreeSpend & { runsRead: number } => {
    const row = sql.treeSpend.get({ rootId: rootRunIdOf(runId), exceptId });
    if (row === undefined) throw new Error(`could not compute the spend of the run tree of ${runId}`);
    const reader = readerFor('runs', runId, row);
    return {
      totalTokens: reader.number('total_tokens'),
      costNano: reader.number('cost_nano'),
      unpricedCalls: reader.number('unpriced_calls'),
      reservedTokens: reader.number('reserved_tokens'),
      reservedNano: reader.number('reserved_nano'),
      runsRead: reader.number('runs_read'),
    };
  };

  const wakeRun = (runId: string): void => {
    const run = requireRun(runId);
    if (run.status !== 'WAITING_TOOL') return;
    changeStatus(run, 'QUEUED', { edges: SERVICE_TRANSITIONS, availableAt: clock.now() });
  };

  const wakeParent = (child: Run): void => {
    if (child.parentRunId !== null) wakeRun(child.parentRunId);
  };

  const deadLetter = (run: Run, prepared: Prepared | undefined): void => {
    const overTotal = run.attempts + 1 > maxTotalAttempts;
    const ownMaximum = run.limits['maxFailedAttempts'];
    const failedMaximum = typeof ownMaximum === 'number' ? Math.min(maxAttempts, ownMaximum) : maxAttempts;
    const error = overTotal
      ? { code: 'max_total_attempts', message: `run ${run.id} exceeded ${maxTotalAttempts} total attempts` }
      : { code: 'max_attempts', message: `run ${run.id} exceeded ${failedMaximum} consecutive failed attempts` };
    changeStatus(run, run.status === 'CANCELLING' ? 'CANCELLED' : 'FAILED', {
      edges: DEAD_LETTER_TRANSITIONS,
      deadLetter: true,
      patch: { error },
    }, [], prepared);
  };

  const fenced = (claim: LeaseFence): Run | undefined => {
    const row = sql.fence.get({ runId: claim.runId, leaseToken: claim.leaseToken, workerId: claim.workerId });
    return row === undefined ? undefined : decodeRun(row, decodeContext);
  };

  const leaseLost: LeaseLost = { kind: 'lease_lost' };
  const runCancelled: RunCancelled = { kind: 'run_cancelled' };

  const releaseUntouched = (run: Run, claim: LeaseFence, options: { availableAt: number; refundAttempt?: boolean }): RunMutationResult => {
    requestBodies.delete(run.id);
    sql.releaseHeldLease.run({
      runId: claim.runId,
      leaseToken: claim.leaseToken,
      workerId: claim.workerId,
      availableAt: options.availableAt,
      attempts: refundedAttempts(run, options.refundAttempt),
    });
    return { kind: 'ok', run: requireRun(run.id) };
  };

  const conflict = (reason: string): Conflict => ({ kind: 'conflict', reason });

  const moveWorker = (
    run: Run,
    from: readonly RunStatus[],
    to: RunStatus,
    change: Omit<StatusChange, 'edges' | 'resetFailures'>,
    preceding: readonly RunEventPayload[] = [],
    prepared?: Prepared,
  ): RunMutationResult => {
    if (!listed(from, run.status)) {
      return conflict(`run ${run.id} is ${run.status}, expected one of ${from.join(', ')}`);
    }
    if (!WORKER_TRANSITIONS[run.status].includes(to)) return conflict(`run ${run.id} cannot move from ${run.status} to ${to}`);
    return { kind: 'ok', run: changeStatus(run, to, { ...change, edges: WORKER_TRANSITIONS, resetFailures: true }, preceding, prepared) };
  };

  const expiryEvents = (runId: string, approval: Approval): RunEventPayload[] => {
    if (approval.kind !== 'elicitation') throw corrupt('approvals', approval.id, 'only a request for input carries an expiry');
    const notice: RunEventPayload = {
      type: 'notice',
      level: 'warning',
      code: 'approval_expired',
      message: `The request for input for ${approval.callId} expired.`,
    };
    return approvalAnnounced(runId, approval.id)
      ? [cancelledEvent(approval, 'expired'), notice]
      : [notice];
  };

  type StopPlan = { patch: StatusPatch; edges: StatusChange['edges']; leading: RunEventPayload[]; expiring: string[] };

  const planStop = (run: Run, nowMs: number): StopPlan | undefined => {
    if (run.status === 'QUEUED') return run.deadlineAt <= nowMs ? { patch: { stopReason: 'timeout' }, edges: SWEEP_TRANSITIONS, leading: [], expiring: [] } : undefined;
    if (run.status !== 'WAITING_HUMAN') return undefined;
    const due = approvalOps.listPendingDue(run.id, nowMs);
    if (due.length > 0) {
      return { patch: { stopReason: 'approval_timeout' }, edges: SERVICE_TRANSITIONS, leading: due.flatMap((approval) => expiryEvents(run.id, approval)), expiring: due.map((approval) => approval.id) };
    }
    return run.deadlineAt <= nowMs ? { patch: { stopReason: 'timeout' }, edges: SERVICE_TRANSITIONS, leading: [], expiring: [] } : undefined;
  };

  const stopNeed = (runId: string, nowMs: number): Need | undefined => {
    const row = sql.selectRun.get({ id: runId });
    const stop = row === undefined ? undefined : planStop(decodeRun(row, decodeContext), nowMs);
    return stop === undefined ? undefined : { runId, leading: stop.leading, expiring: stop.expiring };
  };

  const stopWaitingRun = (run: Run, nowMs: number, prepared: Prepared | undefined): boolean => {
    if (run.status === 'WAITING_TOOL') {
      if (run.availableAt > nowMs) return false;
      changeStatus(run, 'QUEUED', { edges: SERVICE_TRANSITIONS, availableAt: nowMs });
      return true;
    }
    const stop = planStop(run, nowMs);
    if (stop === undefined) return false;
    if (prepared === undefined) throw new StalePreparation(run.id);
    for (const approvalId of prepared.expiring) endApproval(approvalId, 'expired');
    changeStatus(run, 'STOPPED', { edges: stop.edges, patch: stop.patch }, prepared.leading, prepared);
    return true;
  };

  const resolveInTransaction = (approvalId: string, optionId: string, now: number, resolvedBy: ApprovalResolver | undefined, message: string | undefined): ResolveApprovalResult => {
    const approval = approvalOps.store.get(approvalId);
    if (approval === undefined || (approval.kind !== 'permission' && approval.kind !== 'unknown_effect')) return { kind: 'not_found' };
    const announced = approvalAnnounced(approval.runId, approval.id);
    if (approval.status !== 'pending') return { kind: 'approval_not_pending', status: approval.status, ...(announced ? { approval: viewOf(approval) } : {}) };
    if (!announced) return { kind: 'request_missing' };
    const run = requireRun(approval.runId);
    if (run.cancelRequested) return { kind: 'run_cancelled' };
    if (!approval.options.some((option) => option.optionId === optionId)) return { kind: 'option_not_offered' };
    const resolved = approvalOps.markResolved(approval.id, optionId, resolvedBy, message);
    hookRows.approvalSettled(approval.id);
    const event: RunEventPayload = { type: approval.kind === 'unknown_effect' ? 'tool.unknown.resolved' : 'tool.permission.resolved', approvalId: approval.id, optionId, ...(resolvedBy === undefined ? {} : { resolvedBy }) };
    const settled = run.status === 'WAITING_HUMAN' && approvalOps.store.listPending(run.id).length === 0;
    if (settled) {
      changeStatus(run, 'QUEUED', { edges: SERVICE_TRANSITIONS, availableAt: now }, [event]);
    } else {
      writeRun({ ...appendPayloads(run, [event]), version: run.version + 1 });
    }
    return { kind: 'ok', approval: resolved, run: requireRun(run.id) };
  };

  const withdrawApprovalsOf = (runId: string): Promise<'requeued' | 'withdrawn' | 'unchanged'> =>
    derivedReads.write<'requeued' | 'withdrawn' | 'unchanged'>({ runTree: runId }, () => {
      const row = sql.selectRun.get({ id: runId });
      if (row === undefined) return 'unchanged';
      const run = decodeRun(row, decodeContext);
      if (run.status !== 'WAITING_HUMAN' && run.status !== 'RUNNING') return 'unchanged';
      const events = withdrawPendingApprovals(runId);
      if (events.length === 0) return 'unchanged';
      if (run.status === 'WAITING_HUMAN') {
        changeStatus(run, 'QUEUED', { edges: SERVICE_TRANSITIONS, availableAt: clock.now() }, events);
        return 'requeued';
      }
      writeRun({ ...appendPayloads(run, events), version: run.version + 1 });
      return 'withdrawn';
    });

  const lateInputNeed = (approvalId: string, now: number): Need | undefined => {
    const approval = approvalOps.store.get(approvalId);
    return approval !== undefined && approval.kind === 'elicitation' && approval.status === 'pending' && approval.expiresAt <= now ? stopNeed(approval.runId, now) : undefined;
  };

  const decodeLocations = (identity: string, value: unknown): { path: string; line?: number }[] => {
    if (!Array.isArray(value)) throw corrupt('events', identity, 'tool.call payload locations must be an array');
    return value.map((entry: unknown) => {
      if (!isRecord(entry) || typeof entry['path'] !== 'string' || (entry['line'] !== undefined && typeof entry['line'] !== 'number')) {
        throw corrupt('events', identity, 'tool.call payload holds a malformed location');
      }
      return { path: entry['path'], ...(entry['line'] === undefined ? {} : { line: entry['line'] }) };
    });
  };

  const callArgumentsOf = (runId: string, callId: string): unknown => {
    for (const event of journalReader.eventsOfTypes(runId, ['model.responded'])) {
      if (event.type !== 'model.responded') continue;
      const call = (event.response.output as InputItem[]).find((item) => item.type === 'function_call' && item.call_id === callId);
      if (call?.type === 'function_call') return jsonValueOrText(call.arguments);
    }
    return undefined;
  };

  const toolCallOf = (approval: Approval): ApprovalView['toolCall'] => {
    const row = derivedView.toolCallEventOf(approval.runId, approval.callId);
    if (row === undefined) throw corrupt('approvals', approval.id, `run ${approval.runId} has no tool.call event for call ${approval.callId}`);
    const [decoded] = decodeKnownEvents([row]);
    const agentRow = decoded?.type === 'agent.tool.call' ? toolRowOf(decoded) : undefined;
    if (agentRow?.stage === 'call') {
      const rawInput = agentRow.input ?? (approval.kind === 'permission' ? requestOf(approval).shown?.input : undefined);
      const kind = agentRow.kind ?? 'other';
      return {
        callId: approval.callId,
        name: agentRow.name ?? kind,
        title: agentRow.title,
        kind,
        rawInput: rawInput ?? null,
        ...(agentRow.locations === undefined ? {} : { locations: agentRow.locations.map(({ path, line }) => (line === undefined ? { path } : { path, line })) }),
      };
    }
    const payload = expectRecord('events', approval.id, 'payload_json', readerFor('events', approval.id, row).json('payload_json'));
    const { name, title, kind, locations } = payload;
    if (typeof name !== 'string' || typeof title !== 'string' || typeof kind !== 'string') {
      throw corrupt('events', approval.id, 'tool.call payload must hold string name, title and kind');
    }
    const rawInput = payload['rawInput'] ?? callArgumentsOf(approval.runId, approval.callId) ?? (approval.kind === 'permission' ? requestOf(approval).shown?.input : undefined);
    if (rawInput === undefined) throw corrupt('events', approval.id, `run ${approval.runId} has no function call for call ${approval.callId}`);
    return {
      callId: approval.callId,
      name,
      title,
      kind: expectOneOf('events', approval.id, 'kind', TOOL_KINDS, kind),
      rawInput,
      ...(locations === undefined ? {} : { locations: decodeLocations(approval.id, locations) }),
    };
  };

  const requestOf = (approval: Approval): { reason: string; suggestedRule?: string; shown?: ApprovalShown } => {
    const row = derivedView.permissionRequestOf(approval.runId, approval.id);
    if (row === undefined) throw corrupt('approvals', approval.id, `run ${approval.runId} has no tool.permission.requested event for approval ${approval.id}`);
    const payload = expectRecord('events', approval.id, 'payload_json', readerFor('events', approval.id, row).json('payload_json'));
    const { reason, suggestedRule, shown } = payload;
    if (typeof reason !== 'string') throw corrupt('events', approval.id, 'reason must be a string');
    if (suggestedRule !== undefined && typeof suggestedRule !== 'string') throw corrupt('events', approval.id, 'suggestedRule must be a string');
    if (shown !== undefined && !isApprovalShown(shown)) throw corrupt('events', approval.id, 'shown must hold a string title and the input');
    return { reason, ...(suggestedRule === undefined ? {} : { suggestedRule }), ...(shown === undefined ? {} : { shown }) };
  };

  const titleOf = (approval: Approval, callId: string): string => {
    const row = derivedView.toolCallEventOf(approval.runId, callId);
    if (row === undefined) throw corrupt('approvals', approval.id, `run ${approval.runId} has no tool.call event for call ${callId}`);
    const { title } = expectRecord('events', approval.id, 'payload_json', readerFor('events', approval.id, row).json('payload_json'));
    if (typeof title !== 'string') throw corrupt('events', approval.id, 'tool.call payload must hold a string title');
    return title;
  };

  const foundOf = (approval: Approval, callId: string): string => {
    const row = derivedView.reconciledOf(approval.runId, callId);
    if (row === undefined) throw corrupt('approvals', approval.id, `run ${approval.runId} has no tool.reconciled event for call ${callId}`);
    const { output } = expectRecord('events', approval.id, 'payload_json', readerFor('events', approval.id, row).json('payload_json'));
    if (typeof output !== 'string') throw corrupt('events', approval.id, 'tool.reconciled payload must hold a string output');
    return output;
  };

  const unknownReasonOf = (approval: Approval): string => {
    const row = derivedView.unknownRequestOf(approval.runId, approval.id);
    if (row === undefined) throw corrupt('approvals', approval.id, `run ${approval.runId} has no tool.unknown.requested event for approval ${approval.id}`);
    const { callIds } = expectRecord('events', approval.id, 'payload_json', readerFor('events', approval.id, row).json('payload_json'));
    if (!Array.isArray(callIds) || !callIds.every((callId): callId is string => typeof callId === 'string')) throw corrupt('events', approval.id, 'callIds must be an array of strings');
    return unknownEffectLines(callIds.map((callId) => ({ title: titleOf(approval, callId), found: foundOf(approval, callId) }))).join('\n');
  };

  const viewOf = (approval: Approval): ApprovalView => {
    if (approval.kind !== 'permission' && approval.kind !== 'unknown_effect') throw corrupt('approvals', approval.id, `an approval of kind ${approval.kind} has no approval view`);
    const { reason, suggestedRule, shown } = approval.kind === 'unknown_effect' ? { reason: unknownReasonOf(approval), suggestedRule: undefined, shown: undefined } : requestOf(approval);
    return {
      id: approval.id,
      kind: approval.kind,
      runId: approval.runId,
      callId: approval.callId,
      status: approval.status,
      options: approval.options,
      createdAt: approval.createdAt,
      ...(approval.optionId === undefined ? {} : { optionId: approval.optionId }),
      ...(approval.resolvedAt === undefined ? {} : { resolvedAt: approval.resolvedAt }),
      ...(approval.resolvedBy === undefined ? {} : { resolvedBy: approval.resolvedBy }),
      ...(suggestedRule === undefined ? {} : { suggestedRule }),
      reason,
      ...(shown === undefined ? {} : { shown }),
      toolCall: toolCallOf(approval),
    };
  };

  const resolveElicitationInTransaction = (elicitationId: string, responses: Record<string, ElicitationAnswerRecord>, notices: readonly string[], now: number, prepared: Prepared | undefined): ResolveElicitationResult => {
    const approval = approvalOps.store.get(elicitationId);
    if (approval === undefined) return { kind: 'not_found' };
    if (approval.kind !== 'elicitation') return { kind: 'wrong_kind' };
    if (approval.status !== 'pending') return { kind: 'approval_not_pending', status: approval.status };
    if (!approvalAnnounced(approval.runId, approval.id)) return { kind: 'request_missing' };
    const run = requireRun(approval.runId);
    if (approval.expiresAt <= now) {
      stopWaitingRun(run, now, prepared);
      return { kind: 'approval_not_pending', status: 'expired' };
    }
    if (run.cancelRequested) return { kind: 'run_cancelled' };
    const answered = approvalOps.markAnswered(approval.id, responses);
    const event: RunEventPayload = { type: 'tool.elicitation.resolved', inputId: approval.id, responses };
    const events: RunEventPayload[] = [event, ...notices.map((message): RunEventPayload => ({ type: 'notice', level: 'warning', message, code: 'elicitation_validator_failed' }))];
    const settled = run.status === 'WAITING_HUMAN' && approvalOps.store.listPending(run.id).length === 0;
    if (settled) {
      changeStatus(run, 'QUEUED', { edges: SERVICE_TRANSITIONS, availableAt: now }, events);
    } else {
      writeRun({ ...appendPayloads(run, events), version: run.version + 1 });
    }
    return { kind: 'ok', elicitation: answered, run: requireRun(run.id) };
  };

  const elicitationViewOf = (approval: Approval): ElicitationView => {
    if (approval.kind !== 'elicitation' || approval.server === undefined || approval.requests === undefined) {
      throw corrupt('approvals', approval.id, 'an elicitation approval must carry its server and requests');
    }
    const { callId, name, title } = toolCallOf(approval);
    return {
      id: approval.id,
      runId: approval.runId,
      callId: approval.callId,
      status: approval.status,
      server: approval.server,
      requests: approval.requests,
      expiresAt: approval.expiresAt,
      createdAt: approval.createdAt,
      toolCall: { callId, name, title },
    };
  };

  const findRunByIdempotencyKey = (sessionId: string, key: string): { run: Run; requestDigest: string | null } | undefined => {
    const row = sql.selectRunByKey.get({ sessionId, key });
    if (row === undefined) return undefined;
    return { run: decodeRun(row, decodeContext), requestDigest: readerFor('runs', String(row['id']), row).nullableString('request_digest') };
  };

  type RootRunAnswer<T> = T | NotFound | { kind: 'key_reused' } | { kind: 'existing'; run: Run } | ClientNamedRefusal;

  const createRootRun = async <T>(sessionId: string, input: CreateRunInput, insert: (sessionRow: Row, origin: Stored<MemoryOrigin>) => T): Promise<RootRunAnswer<T>> => {
    const asked = sql.selectSession.get({ id: sessionId });
    if (asked === undefined) return { kind: 'not_found' };
    const origin = await originOf(decodeSession(asked, decodeContext).cwd);
    return transaction<RootRunAnswer<T>>(() => {
      const sessionRow = sql.selectSession.get({ id: sessionId });
      if (sessionRow === undefined) return { kind: 'not_found' };
      const answer = clientTable.answerRequest(input.clientId);
      if (answer.kind !== 'served') return answer;
      if (input.idempotencyKey !== undefined) {
        const existing = findRunByIdempotencyKey(sessionId, input.idempotencyKey);
        if (existing !== undefined) {
          return sameRunRequest(existing, input.requestDigest) ? { kind: 'existing', run: existing.run } : { kind: 'key_reused' };
        }
      }
      return insert(sessionRow, origin);
    });
  };

  const insertIssueRun = (sessionRow: Row, input: CreateRunInput, origin: Stored<MemoryOrigin>, issue: string): CreateIssueRunResult => {
    const project = decodeSession(sessionRow, decodeContext).cwd;
    const earlier = issueWatch.issueStartsOf(project).find((start) => start.reference === issue);
    if (earlier !== undefined) return { kind: 'already_started', runId: earlier.startedRunId };
    if (input.clientId !== undefined) clientTable.recordAct(input.clientId);
    const run = insertRootRun(sessionRow, input, origin, clientOfRootRun(decodeSession(sessionRow, decodeContext).id, input.clientId ?? null));
    issueWatch.recordIssueStart(project, issue, run.id);
    return { kind: 'created', run };
  };

  const hasInheritedEvent = (runId: string): boolean => sql.inheritedEvent.get({ runId }) !== undefined;

  const writeInheritance = (claim: Claim, plan: Extract<InheritPlanReply, { kind: 'ready' }>): InheritContextResult =>
    transaction<InheritContextResult>(() => {
      const run = fenced(claim);
      if (run === undefined) return leaseLost;
      if (hasInheritedEvent(run.id)) return { kind: 'already' };
      for (const walkedRun of plan.walked) {
        const row = sql.selectRun.get({ id: walkedRun.runId });
        const current = row === undefined ? undefined : decodeRun(row, decodeContext);
        if (current === undefined || current.status !== walkedRun.status || current.lastSeq !== walkedRun.lastSeq) {
          return conflict(`run ${walkedRun.runId} changed while the context of run ${run.id} was being inherited`);
        }
      }
      writeRun(appendPayloads(run, [referencePayload(plan.payload)]));
      return { kind: 'inherited' };
    });

  const requireSession = (sessionId: string): Session => {
    const row = sql.selectSession.get({ id: sessionId });
    if (row === undefined) throw new Error(`unknown session ${sessionId}`);
    return decodeSession(row, decodeContext);
  };

  const rootSessionIdOf = (sessionId: string): string => {
    let current = sessionId;
    for (;;) {
      const row = sql.parentSessionOf.get({ sessionId: current });
      if (row === undefined) return current;
      current = readerFor('runs', current, row).string('parent_session_id');
    }
  };

  const rootRunIdOf = (runId: string): string => {
    let current = requireRun(runId);
    while (current.parentRunId !== null) current = requireRun(current.parentRunId);
    return current.id;
  };

  const awaitsSettled = (targets: WaitTargets): boolean =>
    targets.runIds.some((runId) => isTerminal(requireRun(runId).status)) ||
    targets.jobIds.some((jobId) => {
      const row = sql.jobs.select.get({ id: jobId });
      if (row === undefined) throw new Error(`unknown job ${jobId}`);
      return decodeJob(row, decodeContext).status !== 'running';
    });

  const propagateMode = (sessionId: string, mode: PermissionMode): void => {
    const reached = new Set<string>();
    for (const row of sql.descendantSessionRuns.all({ sessionId })) reached.add(readerFor('runs', sessionId, row).string('session_id'));
    for (const reachedId of reached) {
      if (requireSession(reachedId).permissionMode === mode) continue;
      sql.updateSessionMode.run({ id: reachedId, permissionMode: mode });
      insertEvent({ runId: null, sessionId: reachedId, seq: null, step: null, leaseToken: null, createdAt: clock.now(), payload: { type: 'mode.changed', mode } });
    }
  };

  const jobs: JobStore = {
    start: (input) =>
      transaction(() => {
        const existing = sql.jobs.selectByKey.get({ idemKey: input.idemKey });
        if (existing !== undefined) return { job: decodeJob(existing, decodeContext), created: false };
        sql.jobs.insert.run({
          id: input.id,
          idemKey: input.idemKey,
          sessionId: rootSessionIdOf(input.sessionId),
          runId: input.runId,
          callId: input.callId,
          command: input.command,
          ownerGeneration: input.ownerGeneration ?? null,
          outputPath: input.outputPath ?? null,
          startedAt: clock.now(),
        });
        const row = sql.jobs.select.get({ id: input.id });
        if (row === undefined) throw new Error(`job ${input.id} vanished during start`);
        return { job: decodeJob(row, decodeContext), created: true };
      }),
    attachProcess: (id, pgid) => {
      if (Number(sql.jobs.attach.run({ id, pgid }).changes) !== 1) throw new Error(`cannot attach a process to job ${id}: it is not running`);
    },
    get: (id) => {
      const row = sql.jobs.select.get({ id });
      return row === undefined ? undefined : decodeJob(row, decodeContext);
    },
    byIdemKey: (idemKey) => {
      const row = sql.jobs.selectByKey.get({ idemKey });
      return row === undefined ? undefined : decodeJob(row, decodeContext);
    },
    listRunning: () => sql.jobs.running.all().map((row) => decodeJob(row, decodeContext)),
    listForSession: (sessionId) => sql.jobs.forSession.all({ sessionId: rootSessionIdOf(sessionId) }).map((row) => decodeJob(row, decodeContext)),
    finish: (id, result) =>
      transaction<FinishJobResult>(() => {
        const row = sql.jobs.select.get({ id });
        if (row === undefined) return { kind: 'not_found' };
        const job = decodeJob(row, decodeContext);
        if (job.status !== 'running') return { kind: 'already_finished', job };
        sql.jobs.finish.run({
          id,
          status: result.status,
          exitCode: result.exitCode ?? null,
          signal: result.signal ?? null,
          outputHandle: result.output?.handle ?? null,
          outputStart: result.output?.start ?? 0,
          outputTotal: result.output?.total ?? 0,
          endedAt: clock.now(),
          outputIncomplete: result.outputIncomplete === true ? 1 : 0,
        });
        const event: RunEventPayload = {
          type: 'job.finished',
          jobId: id,
          status: result.status,
          ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
          ...(result.signal === undefined ? {} : { signal: result.signal }),
        };
        for (const active of sql.activeRunsOfSession.all({ sessionId: job.sessionId })) {
          const run = requireRun(readerFor('runs', job.sessionId, active).string('id'));
          writeRun({ ...appendPayloads(run, [event]), version: run.version + 1 });
        }
        for (const waiting of sql.waitingInSessionTree.all({ rootSessionId: job.sessionId })) {
          wakeRun(readerFor('runs', job.sessionId, waiting).string('id'));
        }
        const finished = sql.jobs.select.get({ id });
        if (finished === undefined) throw new Error(`job ${id} vanished during finish`);
        return { kind: 'finished', job: decodeJob(finished, decodeContext) };
      }),
    advanceRead: (id, offset, call) => {
      sql.jobs.advance.run({ id, offset, call });
    },
    requestKill: (id) => Number(sql.jobs.requestKill.run({ id, now: clock.now() }).changes) === 1,
    clearOutputPath: (id) => {
      sql.jobs.clearOutputPath.run({ id });
    },
  };

  const rejectContribution = (events: readonly RunEventPayload[]): void => {
    if (events.some((event) => event.type === 'context.contribution')) {
      throw new Error('context.contribution is written only by the terminal transition of a run, never appended');
    }
  };

  const userShell: UserShellStore = {
    record: (sessionId, record) =>
      transaction<{ kind: 'recorded' } | { kind: 'not_found' }>(() => {
        if (sql.selectSession.get({ id: sessionId }) === undefined) return { kind: 'not_found' };
        insertEvent({ runId: null, sessionId, seq: null, step: null, leaseToken: null, createdAt: clock.now(), payload: { type: 'user_shell', ...record } });
        return { kind: 'recorded' };
      }),
    pending: pendingUserShell,
    runActive: (sessionId) => inboxTable.sessionHasOpenRun(sessionId),
  };

  const inbox: InboxStore = {
    add: async (sessionId, input) => {
      const asked = sql.selectSession.get({ id: sessionId });
      if (asked === undefined) return { kind: 'not_found' };
      const origin = await originOf(decodeSession(asked, decodeContext).cwd);
      return transaction<InboxAddResult>(() => {
        if (sql.selectSession.get({ id: sessionId }) === undefined) return { kind: 'not_found' };
        const answer = clientTable.answerRequest(input.clientId);
        if (answer.kind !== 'served') return answer;
        if (inboxTable.pendingCount(sessionId) >= INBOX_MAX_PENDING) return { kind: 'full' };
        if (input.clientId !== undefined) clientTable.recordAct(input.clientId);
        const row = insertWaiting(sessionId, {
          id: uuidv7(clock, random),
          sessionId,
          delivery: input.delivery,
          text: input.text,
          images: input.images,
          attachments: input.attachments,
          ...(input.peerSender === undefined ? {} : { peerSender: input.peerSender }),
          terms: input.run,
          origin,
          clientId: input.clientId ?? null,
        });
        return { kind: 'added', row, pending: inboxTable.pending(sessionId) };
      });
    },
    withdraw: (id) =>
      transaction<InboxWithdrawResult>(() => {
        const found = inboxTable.get(id);
        if (found === undefined) return { kind: 'not_found' };
        if (found.state === UNKNOWN_VALUE) throw new Error(`inbox row ${id} has a state this build does not know; it is left as it is`);
        const changed = inboxTable.settle(id, 'withdrawn');
        if (changed) announceInbox(found.sessionId);
        const row = inboxTable.get(id);
        if (row === undefined) throw new Error(`inbox row ${id} vanished while it was withdrawn`);
        return { kind: row.state === 'delivered' ? 'already_delivered' : 'withdrawn', row, pending: inboxTable.pending(row.sessionId) };
      }),
    list: (sessionId) => inboxTable.pending(sessionId),
    deliverSteering: (claim) =>
      transaction<InboxDeliverResult>(() => {
        const run = fenced(claim);
        if (run === undefined) return leaseLost;
        const rows = inboxTable.pendingSteer(run.sessionId);
        if (rows.length === 0) return { kind: 'ok', delivered: [] };
        const delivered = rows.map((row) => {
          if (!inboxTable.settle(row.id, 'delivered')) throw new Error(`inbox row ${row.id} could not be delivered`);
          const settled = inboxTable.get(row.id);
          if (settled === undefined) throw new Error(`inbox row ${row.id} vanished while it was delivered`);
          return settled;
        });
        const next = appendPayloads(
          run,
          delivered.map((row): RunEventPayload => ({
            type: 'user.message',
            text: row.text,
            ...(row.images === undefined ? {} : { images: row.images }),
            ...(row.attachments === undefined ? {} : { attachments: row.attachments }),
            ...(row.peerSender === undefined ? {} : { peerSender: row.peerSender }),
            source: 'steer',
          })),
        );
        writeRun(next);
        derived.repairPage(next.id, next.lastSeq);
        announceInbox(run.sessionId);
        return { kind: 'ok', delivered };
      }),
    successorOf: (runId) => {
      const row = inboxTable.nextRunAfter(runId);
      return row === undefined ? undefined : decodeRun(row, decodeContext);
    },
  };

  const { foldState: warningStateOf, ...warnings } = createWarningsStore(db, decodeContext, {
    transaction,
    liveRun: { sessionOf: (claim) => fenced(claim)?.sessionId, append: (claim, payloads) => appendToClaim(claim, payloads, {}) },
    sessionEvent: { append: appendSessionEvent },
  });

  const store: RuntimeStore = {
    createSession: (input) =>
      transaction(() => {
        const id = uuidv7(clock, random);
        sql.insertSession.run({
          id,
          name: input.name ?? null,
          inboundPolicy: input.inboundPolicy ?? null,
          cwd: input.cwd,
          env: canonicalJson(input.env),
          permissionMode: input.permissionMode,
          model: input.model,
          effort: input.effort ?? null,
          agentMode: input.agentMode ?? null,
          outputStyle: input.outputStyle ?? null,
          bypassAllowed: input.bypassAllowed === true ? 1 : 0,
          sandboxNetwork: input.sandboxNetwork ?? null,
          additionalDirectories: canonicalJson(input.additionalDirectories ?? []),
          mcpServers: canonicalJson(input.mcpServers ?? {}),
          createdAt: clock.now(),
          fenceNonce: random.hex(FENCE_NONCE_BYTE_LENGTH),
        });
        if (input.carryWarningsFrom !== undefined) appendSessionEvent(id, { type: 'warnings.state', messages: warningStateOf(input.carryWarningsFrom) });
        const row = sql.selectSession.get({ id });
        if (row === undefined) throw new Error(`session ${id} vanished during create`);
        return decodeSession(row, decodeContext);
      }),

    getSession: (id) => {
      const row = sql.selectSession.get({ id });
      return row === undefined ? undefined : decodeSession(row, decodeContext);
    },

    getListedSession: (id) => {
      const row = sql.selectListedSession.get({ id });
      return row === undefined ? undefined : listedSessionOf(row);
    },

    listSessions: ({ cwd, limit, cursor }) => {
      const bounds = { ...afterCursor(cursor), fetch: limit + 1 };
      const rows = readTx(db, () => (cwd === undefined ? sql.sessionPage.all(bounds) : sql.sessionPageByCwd.all({ ...bounds, cwd })));
      const sessions = rows.slice(0, limit).map(listedSessionOf);
      const last = sessions.at(-1);
      return { sessions, next: rows.length > limit && last !== undefined ? sessionCursorOf(last) : null };
    },

    listSessionSummaries: (filter = {}) =>
      readTx(db, () => {
        const sessionRows = filter.cwd === undefined ? sql.summarySessions.all() : sql.summarySessionsByCwd.all({ cwd: filter.cwd });
        const resolveSlashFallback = (sessionId: string): string => {
          const runRows = sql.summaryRootRuns.all({ sessionId });
          let first: string | undefined;
          for (const runRow of runRows) {
            const runId = String(runRow['id']);
            const eventRow = sql.firstRunEvent.get({ runId });
            let prompt = '';
            if (eventRow !== undefined) {
              const event = decodeKnownEvent(eventRow, decodeContext);
              if (event !== undefined && event.type === 'user.message') prompt = event.text;
            }
            first ??= prompt;
            if (!prompt.startsWith('/')) return prompt;
          }
          return first ?? '';
        };
        return sessionRows.map((sessionRow): SessionSummaryRecord => {
          const sessionReader = readerFor('sessions', String(sessionRow['id']), sessionRow);
          const sessionId = sessionReader.string('id');
          const createdAt = sessionReader.number('created_at');
          const runs = sessionReader.number('run_count');
          const activeRunId = sessionReader.nullableString('active_run_id');
          let active: { activeRunId: string; activity: 'running' | 'waiting'; activeRunLastSeq: number } | undefined;
          if (activeRunId !== null) {
            const activeReader = readerFor('runs', activeRunId, sessionRow);
            const status = storedOneOf(decodeContext, 'runs', activeRunId, 'status', RUN_STATUSES, activeReader.string('active_run_status'));
            active = {
              activeRunId,
              activity: status === 'WAITING_HUMAN' ? 'waiting' : 'running',
              activeRunLastSeq: activeReader.number('active_run_last_seq'),
            };
          }
          let firstPrompt = '';
          if (runs > 0) {
            const firstRunId = sessionReader.nullableString('first_run_id');
            const firstEventType = sessionReader.nullableString('first_event_type');
            if (firstEventType === 'user.message') {
              const rawText = sessionRow['first_event_text'];
              if (typeof rawText === 'string') {
                firstPrompt = rawText.startsWith('/') && runs > 1 ? resolveSlashFallback(sessionId) : rawText;
              } else if (firstRunId !== null) {
                const eventRow = sql.firstRunEvent.get({ runId: firstRunId });
                if (eventRow !== undefined) {
                  const event = decodeKnownEvent(eventRow, decodeContext);
                  if (event !== undefined && event.type === 'user.message') firstPrompt = event.text;
                }
              }
            }
          }
          return {
            id: sessionId,
            createdAt,
            runs,
            firstPrompt,
            ...(active ?? {}),
          };
        });
      }),

    setPermissionMode: (sessionId, mode: PermissionMode) =>
      transaction<SetPermissionModeResult>(() => {
        const row = sql.selectSession.get({ id: sessionId });
        if (row === undefined) return { kind: 'not_found' };
        const session = decodeSession(row, decodeContext);
        if (session.permissionMode === mode) return { kind: 'ok', session, changed: false };
        sql.updateSessionMode.run({ id: sessionId, permissionMode: mode });
        propagateMode(sessionId, mode);
        insertEvent({ runId: null, sessionId, seq: null, step: null, leaseToken: null, createdAt: clock.now(), payload: { type: 'mode.changed', mode } });
        return { kind: 'ok', session: { ...session, permissionMode: mode }, changed: true };
      }),

    setModel: (sessionId, model: string) =>
      transaction<SetModelResult>(() => {
        const row = sql.selectSession.get({ id: sessionId });
        if (row === undefined) return { kind: 'not_found' };
        const session = decodeSession(row, decodeContext);
        if (session.model === model) return { kind: 'ok', session, changed: false };
        sql.updateSessionModel.run({ id: sessionId, model });
        insertEvent({
          runId: null,
          sessionId,
          seq: null,
          step: null,
          leaseToken: null,
          createdAt: clock.now(),
          payload: { type: 'model.changed', model, previousModel: session.model },
        });
        return { kind: 'ok', session: { ...session, model }, changed: true };
      }),

    setEffort: (sessionId, effort) =>
      transaction<SetEffortResult>(() => {
        const row = sql.selectSession.get({ id: sessionId });
        if (row === undefined) return { kind: 'not_found' };
        sql.updateSessionEffort.run({ id: sessionId, effort });
        return { kind: 'ok', session: { ...decodeSession(row, decodeContext), effort } };
      }),

    setAgentMode: (sessionId, mode) =>
      transaction<SetEffortResult>(() => {
        const row = sql.selectSession.get({ id: sessionId });
        if (row === undefined) return { kind: 'not_found' };
        sql.updateSessionAgentMode.run({ id: sessionId, mode });
        return { kind: 'ok', session: { ...decodeSession(row, decodeContext), agentMode: mode } };
      }),

    setOutputStyle: (sessionId, outputStyle) =>
      transaction<SetOutputStyleResult>(() => {
        const row = sql.selectSession.get({ id: sessionId });
        if (row === undefined) return { kind: 'not_found' };
        sql.updateSessionOutputStyle.run({ id: sessionId, outputStyle });
        return { kind: 'ok', session: { ...decodeSession(row, decodeContext), outputStyle } };
      }),

    setSessionMeta: (sessionId, patch) =>
      transaction<SetSessionMetaResult>(() => {
        const row = sql.selectSession.get({ id: sessionId });
        if (row === undefined) return { kind: 'not_found' };
        const current = decodeSession(row, decodeContext);
        const eventPatch: { name?: string | null; inbound?: SessionInboundPolicy | null } = {};
        if (patch.name !== undefined && patch.name !== current.name) {
          sql.updateSessionName.run({ id: sessionId, name: patch.name });
          eventPatch.name = patch.name;
        }
        if (patch.inboundPolicy !== undefined && patch.inboundPolicy !== current.inboundPolicy) {
          sql.updateSessionInbound.run({ id: sessionId, inboundPolicy: patch.inboundPolicy });
          eventPatch.inbound = patch.inboundPolicy;
        }
        if (Object.keys(eventPatch).length > 0) {
          insertEvent({ runId: null, sessionId, seq: null, step: null, leaseToken: null, createdAt: clock.now(), payload: { type: 'session.updated', ...eventPatch } });
        }
        const updated = sql.selectSession.get({ id: sessionId });
        if (updated === undefined) throw new Error(`session ${sessionId} vanished during metadata update`);
        return { kind: 'ok', session: decodeSession(updated, decodeContext) };
      }),

    listActiveSessionRecords: (watchedSessionIds) =>
      readTx(db, () => {
        const rows = sql.activeSessions.all({ watchedIds: JSON.stringify(watchedSessionIds) });
        const summaryOf = (sessionId: string): string => {
          const promptRows = sql.sessionPromptRows.all({ sessionId });
          let fallback = '';
          for (const promptRow of promptRows.slice(0, 8)) {
            const payload = expectRecord('events', sessionId, 'payload_json', readerFor('events', sessionId, promptRow).json('payload_json'));
            const text = typeof payload['text'] === 'string' ? payload['text'].replace(/\s+/g, ' ').trim() : '';
            if (text === '') continue;
            if (fallback === '') fallback = text;
            if (!text.startsWith('/')) return text.slice(0, 120);
          }
          return fallback.slice(0, 120);
        };
        return rows.map((row): ActiveSessionRecord => {
          const session = decodeSession(row, decodeContext);
          const reader = readerFor('sessions', session.id, row);
          const activeStatus = reader.nullableString('active_run_status');
          const liveState: SessionLiveState = activeStatus === 'WAITING_HUMAN' ? 'waiting_human' : activeStatus !== null ? 'running' : 'idle';
          const parentRow = sql.parentSessionOf.get({ sessionId: session.id });
          const parentSessionId = parentRow === undefined ? null : readerFor('runs', session.id, parentRow).string('parent_session_id');
          return {
            session,
            summary: summaryOf(session.id),
            liveState,
            rootSessionId: rootSessionIdOf(session.id),
            parentSessionId,
            updatedAt: reader.number('updated_at'),
          };
        });
      }),

    setSessionMcpServers: (sessionId, servers) =>
      transaction<SetSessionMcpServersResult>(() => {
        const row = sql.selectSession.get({ id: sessionId });
        if (row === undefined) return { kind: 'not_found' };
        sql.updateSessionMcpServers.run({ id: sessionId, mcpServers: canonicalJson(servers) });
        return { kind: 'ok', session: { ...decodeSession(row, decodeContext), mcpServers: servers } };
      }),

    createRunAndEnqueue: (sessionId, input) =>
      createRootRun(sessionId, input, (sessionRow, origin) => {
        if (input.clientId !== undefined) clientTable.recordAct(input.clientId);
        return { kind: 'created' as const, run: insertRootRun(sessionRow, input, origin, clientOfRootRun(sessionId, input.clientId ?? null)) };
      }),

    createIssueRunAndEnqueue: (sessionId, input, issue) => createRootRun(sessionId, input, (sessionRow, origin) => insertIssueRun(sessionRow, input, origin, issue)),

    createChildRun: async (input) => {
      const askedParent = sql.selectRun.get({ id: input.parentRunId });
      if (askedParent === undefined) return { kind: 'parent_not_active', status: 'missing' };
      const origin = await originOf(input.cwd ?? requireSession(decodeRun(askedParent, decodeContext).sessionId).cwd);
      return transaction<CreateChildRunResult>(() => {
        const existing = sql.childByCall.get({ parentRunId: input.parentRunId, parentCallId: input.parentCallId });
        if (existing !== undefined) {
          const run = decodeRun(existing, decodeContext);
          return { kind: 'existing', run, session: requireSession(run.sessionId) };
        }
        const parentRow = sql.selectRun.get({ id: input.parentRunId });
        if (parentRow === undefined) return { kind: 'parent_not_active', status: 'missing' };
        const parent = decodeRun(parentRow, decodeContext);
        if (isTerminal(parent.status) || parent.status === 'CANCELLING' || parent.status === UNKNOWN_VALUE || parent.cancelRequested) {
          return { kind: 'parent_not_active', status: parent.status };
        }
        const parentSession = requireSession(parent.sessionId);
        const now = clock.now();
        const sessionId = uuidv7(clock, random);
        sql.insertSession.run({
          id: sessionId,
          name: null,
          inboundPolicy: null,
          cwd: input.cwd ?? parentSession.cwd,
          env: canonicalJson(parentSession.env),
          permissionMode: parentSession.permissionMode,
          model: input.model,
          effort: input.effort ?? null,
          agentMode: null,
          outputStyle: parentSession.outputStyle === UNKNOWN_VALUE ? null : parentSession.outputStyle,
          bypassAllowed: parentSession.bypassAllowed ? 1 : 0,
          sandboxNetwork: parentSession.sandboxNetwork,
          additionalDirectories: canonicalJson(parentSession.additionalDirectories),
          mcpServers: canonicalJson(parentSession.mcpServers),
          createdAt: now,
          fenceNonce: random.hex(FENCE_NONCE_BYTE_LENGTH),
        });
        const runId = uuidv7(clock, random);
        sql.insertRun.run({
          id: runId,
          sessionId,
          ordinal: 1,
          idempotencyKey: null,
          requestDigest: null,
          previousRunId: null,
          historyMode: 'fresh',
          parentRunId: parent.id,
          parentCallId: input.parentCallId,
          availableAt: now,
          deadlineAt: parent.deadlineAt,
          limits: canonicalJson(parent.limits),
          usage: canonicalJson({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
          pins: canonicalJson(input.pins),
          createdAt: now,
          origin,
          clientId: parent.clientId,
        });
        writeRun(appendPayloads(requireRun(runId), [{ type: 'user.message', text: input.input }]));
        return { kind: 'created', run: requireRun(runId), session: requireSession(sessionId) };
      });
    },

    listChildRuns: (runId) => sql.childRuns.all({ runId }).map((row) => decodeRun(row, decodeContext)),

    treeSpend: (runId) => treeSpendOf(runId, null),

    admitModelRequest: (holder, ask) =>
      transaction<Admission | LeaseLost>(() => {
        if ('settled' in holder) {
          const settled = requireRun(holder.runId);
          if (!isTerminal(settled.status)) throw new Error(`run ${holder.runId} is ${settled.status}: only its worker admits a model request while it is not ended`);
          return admitRequest(ask, treeSpendOf(holder.runId, null));
        }
        const claim = holder;
        if (fenced(claim) === undefined) return leaseLost;
        const verdict = admitRequest(ask, treeSpendOf(claim.runId, claim.runId));
        if (verdict.kind === 'admitted') sql.reserveBudget.run({ id: claim.runId, tokens: verdict.reservedTokens, nano: verdict.reservedNano });
        return verdict;
      }),

    chargeEndedRun: (charge) => {
      transaction(() => appendToEndedRun(charge.runId, [charge.charged]));
    },

    reserveRecorded: (claim, recorded) =>
      transaction<{ kind: 'ok' } | LeaseLost>(() => {
        if (fenced(claim) === undefined) return leaseLost;
        sql.reserveBudget.run({ id: claim.runId, tokens: recorded.reservedTokens, nano: recorded.reservedNano ?? 0 });
        return { kind: 'ok' };
      }),

    rootSessionId: rootSessionIdOf,

    jobs,

    findRunByIdempotencyKey,

    sessionActivity: (sessionId) =>
      readTx(db, () => {
        const row = sql.selectSession.get({ id: sessionId });
        if (row === undefined) return undefined;
        const latest = sql.latestSessionEventTime.get({ sessionId });
        const active = sql.activeRunExists.get({ sessionId });
        if (active === undefined) throw new Error(`could not compute whether session ${sessionId} has an active run`);
        return {
          lastActivityAt: latest === undefined ? decodeSession(row, decodeContext).createdAt : readerFor('events', sessionId, latest).number('created_at'),
          hasActiveRun: readerFor('runs', sessionId, active).number('active') === 1,
        };
      }),

    maxTotalAttempts,

    pruneFidelityVerdicts: (bound) => Number(sql.pruneFidelityVerdicts.run({ bound, limit: FIDELITY_PRUNE_BATCH_ROWS }).changes),

    checkIdentity: async () => {
      let current: DatabaseFileIdentity;
      try {
        current = await fileSystem.stat(options.path);
      } catch (error) {
        if (isTransientErrno(error)) throw error;
        throw new StoreIdentityError(`database ${options.path} is no longer present`, { cause: error });
      }
      if (current.dev !== identity.dev || current.ino !== identity.ino) {
        throw new StoreIdentityError(`database ${options.path} was replaced: it is not the file this store opened`);
      }
    },

    listRuns: (sessionId, statuses) =>
      sql.listRuns
        .all({ sessionId })
        .map((row) => decodeRun(row, decodeContext))
        .filter((run) => statuses === undefined || listed(statuses, run.status)),

    getRun: (id) => {
      const row = sql.selectRun.get({ id });
      return row === undefined ? undefined : decodeRun(row, decodeContext);
    },

    claim: (workerId) => {
      const now = clock.now();
      const claim = transaction(() => {
        const candidate = sql.claimTakeover.get({ now, maxAttempts, maxTotalAttempts });
        const row = sql.claim.get({ now, maxAttempts, maxTotalAttempts, workerId, generation: options.generation ?? null, leaseExpiresAt: now + leaseMs });
        if (row === undefined) return null;
        const claimed = decodeRun(row, decodeContext);
        const takenFrom = candidate === undefined ? null : readerFor('runs', claimed.id, candidate).nullableNumber('taken_from');
        const run = takenFrom === null ? claimed : appendPayloads(claimed, [{ type: 'attempt.lost', lastLiveAt: takenFrom - leaseMs }]);
        if (takenFrom !== null) writeRun(run);
        const status: ClaimStatus = expectOneOf('runs', run.id, 'status', CLAIM_STATUSES, run.status);
        if (run.parentRunId !== null && !hookRows.subagentStarted(run.id)) writeSubagentOccurrence(run, 'SubagentStart');
        derived.repairPage(run.id, run.lastSeq);
        return { runId: run.id, sessionId: run.sessionId, workerId, leaseToken: run.leaseToken, attempt: run.attempts, status };
      });
      return claim;
    },

    leasedElsewhere: (workerId) =>
      sql.leasedElsewhere.all({ workerId, now: clock.now() }).map((row) => {
        const reader = readerFor('runs', 'leased elsewhere', row);
        return { runId: reader.string('id'), owner: reader.string('lease_owner'), leaseToken: reader.number('lease_token') };
      }),

    heartbeat: (claim) =>
      transaction<HeartbeatResult>( () => {
        const row = sql.heartbeat.get({
          runId: claim.runId,
          leaseToken: claim.leaseToken,
          workerId: claim.workerId,
          leaseExpiresAt: clock.now() + leaseMs,
        });
        if (row === undefined) return leaseLost;
        const reader = readerFor('runs', claim.runId, row);
        return {
          kind: 'ok',
          cancelRequested: reader.flag('cancel_requested'),
          status: expectOneOf('runs', claim.runId, 'status', CLAIM_STATUSES, reader.string('status')),
        };
      }),

    append: (claim, events, appendOptions = {}) => transaction(() => appendToClaim(claim, events, appendOptions)),

    transition: (claim, from, to, patch, preceding = []) =>
      operate(
        { runTree: claim.runId },
        () => {
          if (!isTerminal(to)) return undefined;
          const row = sql.selectRun.get({ id: claim.runId });
          const run = row === undefined ? undefined : decodeRun(row, decodeContext);
          return run === undefined || !listed(from, run.status) ? undefined : { runId: run.id, leading: preceding, expiring: [] };
        },
        (prepared) => {
          const run = fenced(claim);
          return run === undefined ? leaseLost : moveWorker(run, from, to, patch === undefined ? {} : { patch }, preceding, prepared);
        },
      ),

    release: (claim, to, availableAt, options) =>
      derivedReads.write<RunMutationResult>({ runTree: claim.runId }, () => {
        const run = fenced(claim);
        if (run === undefined) return leaseLost;
        const refund = options?.refundAttempt === true ? { refundAttempt: true } : {};
        if (to === 'WAITING_HUMAN' && approvalOps.store.listPending(run.id).length === 0) {
          return moveWorker(run, CLAIM_STATUSES, 'QUEUED', { availableAt: clock.now(), ...refund });
        }
        if (to === 'WAITING_TOOL' && options?.awaits !== undefined && awaitsSettled(options.awaits)) {
          return moveWorker(run, CLAIM_STATUSES, 'QUEUED', { availableAt: clock.now(), ...refund });
        }
        return moveWorker(run, CLAIM_STATUSES, to, { ...(availableAt === undefined ? {} : { availableAt }), ...refund });
      }),

    releaseLease: (claim, options) =>
      derivedReads.write<RunMutationResult>({ runTree: claim.runId }, () => {
        const unknownHeld = sql.heldWithUnknownStatus.get({ runId: claim.runId, leaseToken: claim.leaseToken, workerId: claim.workerId });
        if (unknownHeld !== undefined) return releaseUntouched(decodeRun(unknownHeld, decodeContext), claim, options);
        const run = fenced(claim);
        if (run === undefined) return leaseLost;
        const refund = options.refundAttempt === true ? { refundAttempt: true } : {};
        if (!isClaimStatus(run.status)) return conflict(`run ${run.id} is ${run.status}, expected one of ${CLAIM_STATUSES.join(', ')}`);
        if (releaseTarget(run.status) === 'QUEUED') return moveWorker(run, ['RUNNING'], 'QUEUED', { availableAt: options.availableAt, ...refund });
        writeRun({
          ...run,
          version: run.version + 1,
          ...clearLease(run, { availableAt: options.availableAt, resetFailures: true, refundAttempt: options.refundAttempt }),
        });
        return { kind: 'ok', run: requireRun(run.id) };
      }),

    requestCancel: (runId) =>
      derivedReads.write<RequestCancelResult>({ runTree: runId }, () => {
        const row = sql.selectRun.get({ id: runId });
        if (row === undefined) return { kind: 'not_found' };
        const run = decodeRun(row, decodeContext);
        if (isTerminal(run.status) || run.status === 'CANCELLING') return { kind: 'ok', run, changed: false };
        if (run.status === UNKNOWN_VALUE) return { kind: 'status_unknown', run };
        if (!SERVICE_TRANSITIONS[run.status].includes('CANCELLING')) throw new Error(`run ${runId} in status ${run.status} cannot be cancelled`);
        return { kind: 'ok', run: changeStatus(run, 'CANCELLING', { edges: SERVICE_TRANSITIONS }), changed: true };
      }),

    appendAsService: async (runId, expectedVersion, to, events, patch) => {
      rejectContribution(events);
      return operate(
        { runTree: runId },
        () => {
          if (to === null || !isTerminal(to)) return undefined;
          const row = sql.selectRun.get({ id: runId });
          return row === undefined || isTerminal(decodeRun(row, decodeContext).status) ? undefined : { runId, leading: events, expiring: [] };
        },
        (prepared): ServiceMutationResult => {
          const run = requireRun(runId);
          if (run.version !== expectedVersion) {
            return conflict(`run ${runId} is at version ${run.version}, expected ${expectedVersion}`);
          }
          if (isTerminal(run.status)) return conflict(`run ${runId} is ${run.status} and immutable`);
          if (to === null) {
            const appended = appendPayloads(run, events);
            writeRun({ ...appended, version: run.version + 1 });
            return { kind: 'ok', run: requireRun(runId) };
          }
          if (!SERVICE_TRANSITIONS[run.status].includes(to)) return conflict(`run ${runId} cannot move from ${run.status} to ${to}`);
          const change: StatusChange = { edges: SERVICE_TRANSITIONS, ...(patch === undefined ? {} : { patch }) };
          return { kind: 'ok', run: changeStatus(run, to, change, events, prepared) };
        },
      );
    },

    readRunEvents: (runId, afterSeq, limit) =>
      fillPage(afterSeq, limit, (after, wanted) => sql.runEvents.all({ runId, after, limit: wanted }), (row) => readerFor('events', runId, row).number('seq'), decodeEvents),

    readRunEventsOfTypes: (runId, types, afterSeq) => journalReader.eventsOfTypes(runId, types, afterSeq),
    latestSessionNotice: (sessionId, code, key) => journalReader.latestSessionNotice(sessionId, code, key),

    readLatestRunEventBefore: <T extends RunEventPayload['type']>(runId: string, type: T, beforeSeq: number) => {
      if (type === 'model.requested') return readLatestRequest(runId, beforeSeq) as Extract<RunEvent, { type: T }> | undefined;
      const [event] = decodeEvents(
        db.prepare('SELECT * FROM events WHERE run_id = :runId AND type = :type AND seq < :beforeSeq ORDER BY seq DESC LIMIT 1').all({ runId, type, beforeSeq }),
      );
      return event as Extract<RunEvent, { type: T }> | undefined;
    },

    readModelCallEvents: (runId) => derivedReads.read({ runId }, (view) => view.modelCallRowsOf(runId).map(decodeModelCallRecord)),

    toolCallSeq: (runId, callId) => derivedReads.read({ runId }, (view) => view.toolCallSeq(runId, callId)),

    finalTextOf: (runId) => derivedReads.read({ runId }, (view) => view.finalTextOf(runId)),

    inFlightModelRequestOf: (runId) => derivedReads.read({ runId }, (view) => view.inFlightModelRequestOf(runId)),

    startedCallsOf: (runId) => derivedReads.read({ runId }, (view) => view.startedCallsOf(runId)),

    hasNoticeCode: (runId, code) => derivedReads.read({ runId }, (view) => view.hasNoticeCode(runId, code)),

    meterRecordOf: (sessionId, key) => derivedReads.read({ sessionId }, (view) => view.meterRecordOf(sessionId, key)),

    answeringTargetsOf: (runId) => derivedReads.read({ runId }, (view) => view.answeringTargetsOf(runId)),

    recordFidelityVerdicts: (runId, cwd, reply) => transaction(() => verdicts.record(runId, cwd, reply)),

    lastTerminalRootRuns: (project, limit, before) =>
      (before === undefined
        ? sql.lastTerminalRootRuns.all({ project, limit })
        : sql.lastTerminalRootRunsBefore.all({ project, limit, beforeCreatedAt: before.createdAt, beforeId: before.id })
      ).map((row) => decodeRun(row, decodeContext)),

    lastToolOfferedRootRuns: (project, limit) => sql.lastToolOfferedRootRuns.all({ project, limit }).map((row) => decodeRun(row, decodeContext)),

    toolCallNames: (runId) => derivedReads.read({ runTree: runId }, (view) => view.toolCallNamesOf(runId)),

    toolOfferedNames: (runId) => {
      if (sql.hasToolOffered.get({ runId }) === undefined) throw new Error(`run ${runId} has no tool.offered record`);
      return sql.toolOfferedNames.all({ runId }).map((row) => String(row.name));
    },

    readSessionEvents: (sessionId, afterId, limit) =>
      fillPage(afterId, limit, (after, wanted) => sql.sessionEvents.all({ sessionId, after, limit: wanted }), (row) => readerFor('events', sessionId, row).number('id'), decodeKnownEvents),

    recordAgentSessionEvent: (sessionId, payload) =>
      transaction<void>(() => {
        appendSessionEvent(sessionId, payload);
        if (payload.type === 'agent.state' && payload.fact === 'mode') sql.clearSessionAgentMode.run({ id: sessionId, mode: payload.mode });
      }),

    withdrawApprovals: (runId) => withdrawApprovalsOf(runId),

    requeueWaitingAgentRuns: async () => {
      const requeued: string[] = [];
      for (const row of sql.waitingHumanRunIds.all()) {
        const runId = readerFor('runs', 'waiting', row).string('id');
        const [started] = journalReader.eventsOfTypes(runId, ['run.started']);
        if (started?.type === 'run.started' && started.pins['outputKind'] === 'conversation' && (await withdrawApprovalsOf(runId)) === 'requeued') requeued.push(runId);
      }
      return requeued;
    },

    readAgentState: (sessionId) => {
      const modelChangeRow = sql.latestModelChangeId.get({ sessionId });
      const lastModelChange = typeof modelChangeRow?.['id'] === 'number' ? modelChangeRow['id'] : 0;
      const agentSessions = decodeKnownEvents(sql.agentSessionsDesc.all({ sessionId }));
      const latestSession = agentSessions[0];
      let afterId = lastModelChange;
      if (latestSession?.type === 'agent.session') {
        const foreignIndex = agentSessions.findIndex((event) => event.type === 'agent.session' && event.profile !== latestSession.profile);
        if (foreignIndex > 0) {
          const lastForeign = agentSessions[foreignIndex]!;
          if (lastModelChange <= lastForeign.id) afterId = agentSessions[foreignIndex - 1]!.id;
        }
      }
      return agentStateOf(decodeKnownEvents(sql.sessionAgentStates.all({ sessionId, afterId })));
    },

    readAgentWindow: (profile) => agentStateOf(decodeKnownEvents(sql.latestAgentWindow.all({ profile }))).usage?.size,

    readAgentSession: (sessionId) => {
      const [event] = decodeKnownEvents(sql.latestAgentSession.all({ sessionId }));
      return event?.type === 'agent.session' ? { profile: event.profile, agentSessionId: event.agentSessionId, throughRunId: event.throughRunId } : undefined;
    },

    readRunEventStream: (runId, afterSeq, limit) => decodeStreamEvents(sql.runEvents.all({ runId, after: afterSeq, limit })),

    readSessionEventStream: (sessionId, afterId, limit) => decodeStreamEvents(sql.sessionEvents.all({ sessionId, after: afterId, limit })),

    readModelChanges: (sessionId, afterId) => sql.modelChanges.all({ sessionId, after: afterId }).map((row) => modelChangeOf(sessionId, row)),

    modelSwitchOf: (run) => {
      if (run.parentRunId !== null || run.history !== 'inherit' || run.previousRunId === null) return undefined;
      const rows = sql.modelChangesBetweenPrompts.all({ sessionId: run.sessionId, previousRunId: run.previousRunId, runId: run.id });
      return netModelSwitch(rows.map((row) => modelChangeOf(run.sessionId, row)));
    },

    sessionMaxEventId: (sessionId) => {
      const row = sql.sessionMaxEventId.get({ sessionId });
      if (row === undefined) throw new Error(`could not compute the maximum event id of session ${sessionId}`);
      return readerFor('events', sessionId, row).number('max_id');
    },

    load: async (runId, signal) => {
      signal.throwIfAborted();
      requireRun(runId);
      return journalPreparer(preparer, 'run state').runState({ runId }, signal);
    },

    inheritContext: async (claim, { mode, facts = store.journalFacts }) => {
      const run = requireRun(claim.runId);
      const plan = await facts.inheritPlan({ runId: run.id, mode, unasked: options.unaskedCommands });
      return plan.kind === 'ready' ? writeInheritance(claim, plan) : plan.kind === 'conflict' ? conflict(plan.reason) : plan;
    },

    requestApproval: (claim, input, rows = []) =>
      derivedReads.write<RequestApprovalResult>({ runTree: claim.runId }, () => {
        const run = fenced(claim);
        if (run === undefined) return leaseLost;
        if (run.cancelRequested) return runCancelled;
        const humanOnly = input.humanOnly === true;
        if (humanOnly) refusePermissionRows(rows, 'an approval only a person may answer');
        const requested = requestApprovalRow({
          runId: run.id,
          callId: input.callId,
          options: input.options,
          subjectDigest: input.event.subjectDigest,
          kind: 'permission',
          humanOnly,
        });
        const events: RunEventPayload[] = [];
        let written: HostRowsWritten = { written: [], dropped: [] };
        if (requested.superseded !== undefined && approvalAnnounced(run.id, requested.superseded.id)) {
          events.push(cancelledEvent(requested.superseded, 'superseded'));
        }
        if (requested.created || !approvalAnnounced(run.id, requested.approval.id)) {
          written = announcedRows(run, requested.approval.id, rows);
          events.push({
            type: 'tool.permission.requested',
            approvalId: requested.approval.id,
            callId: input.callId,
            options: input.options,
            subjectDigest: input.event.subjectDigest,
            reason: input.event.reason,
            ...(input.event.suggestedRule === undefined ? {} : { suggestedRule: input.event.suggestedRule }),
            shown: input.event.shown,
            hooksMayAnswer: written.written.some((row) => row.kind === 'permission'),
          });
          if (input.held !== undefined) {
            const { footprint, placeholder } = input.held;
            events.push({ type: 'tool.held', callId: input.callId, approvalId: requested.approval.id, reason: input.event.reason, footprint: { reads: [...footprint.reads], writes: [...footprint.writes] } });
            if (placeholder !== undefined) {
              events.push({ type: 'tool.completed', callId: input.callId, status: 'failed', output: placeholder(requested.approval.id), denial: { source: 'held', reason: input.event.reason } });
            }
          }
        }
        if (events.length > 0) writeRun(appendPayloads(run, events));
        return { kind: 'ok', approval: requested.approval, rows: written.written, dropped: written.dropped };
      }),

    requestUnknownAck: async (claim, input, rows = []) => {
      refusePermissionRows(rows, 'an acknowledgement of an unknown effect');
      const [firstCallId] = input.callIds;
      if (firstCallId === undefined) throw new Error(`an unknown effect of run ${claim.runId} names at least one call`);
      return derivedReads.write<RequestApprovalResult>({ runTree: claim.runId }, () => {
        const run = fenced(claim);
        if (run === undefined) return leaseLost;
        if (run.cancelRequested) return runCancelled;
        const options = unknownEffectOptions();
        const subjectDigest = sha256Hex(canonicalJson({ unknownEffect: input.callIds }));
        const requested = requestApprovalRow({ runId: run.id, callId: firstCallId, options, subjectDigest, kind: 'unknown_effect' });
        const events: RunEventPayload[] = [];
        let written: HostRowsWritten = { written: [], dropped: [] };
        if (requested.superseded !== undefined && approvalAnnounced(run.id, requested.superseded.id)) {
          events.push(cancelledEvent(requested.superseded, 'superseded'));
        }
        if (requested.created || !approvalAnnounced(run.id, requested.approval.id)) {
          written = announcedRows(run, requested.approval.id, rows);
          events.push({ type: 'tool.unknown.requested', approvalId: requested.approval.id, callIds: input.callIds, options, subjectDigest });
        }
        if (events.length > 0) writeRun(appendPayloads(run, events));
        return { kind: 'ok', approval: requested.approval, rows: written.written, dropped: written.dropped };
      });
    },

    resolveApproval: async (approvalId, optionId, resolvedBy, resolution) => {
      const approval = approvalOps.store.get(approvalId);
      if (approval === undefined) return { kind: 'not_found' };
      return derivedReads.write({ runTree: approval.runId }, () => resolveInTransaction(approvalId, optionId, clock.now(), resolvedBy, resolution?.message));
    },

    answerApprovalFromHook: async (rowId, optionId, resolution) => {
      const row = hookRows.store.get(rowId);
      if (row === undefined) throw new Error(`hook row ${rowId} does not exist`);
      if (row.kind !== 'permission' || row.approvalId === undefined) throw new Error(`hook row ${rowId} is not a PermissionRequest row with an approval`);
      const { approvalId } = row;
      const approval = approvalOps.store.get(approvalId);
      if (approval === undefined) return { kind: 'not_found' };
      return derivedReads.write<HookApprovalAnswerResult>({ runTree: approval.runId }, () => {
        if (!hookRows.store.conditionHolds(rowId)) return { kind: 'condition_ended' };
        const resolved = resolveInTransaction(approvalId, optionId, clock.now(), 'hook', resolution?.message);
        return resolved.kind === 'ok' ? { kind: 'applied', approval: resolved.approval, run: resolved.run } : resolved;
      });
    },

    requestElicitation: async (claim, input, rows = []) => {
      refusePermissionRows(rows, 'a request for input');
      return derivedReads.write<RequestApprovalResult>({ runTree: claim.runId }, () => {
        const run = fenced(claim);
        if (run === undefined) return leaseLost;
        if (run.cancelRequested) return runCancelled;
        const requested = requestApprovalRow({
          runId: run.id,
          callId: input.callId,
          options: [],
          subjectDigest: sha256Hex(canonicalJson({ server: input.server, requests: input.requests })),
          kind: 'elicitation',
          elicitation: { server: input.server, requests: input.requests, expiresAt: input.expiresAt },
        });
        const events: RunEventPayload[] = [];
        let written: HostRowsWritten = { written: [], dropped: [] };
        if (requested.superseded !== undefined && approvalAnnounced(run.id, requested.superseded.id)) {
          events.push(cancelledEvent(requested.superseded, 'superseded'));
        }
        if (requested.created || !approvalAnnounced(run.id, requested.approval.id)) {
          written = announcedRows(run, requested.approval.id, rows);
          events.push({ type: 'tool.elicitation.requested', inputId: requested.approval.id, callId: input.callId, server: input.server, requests: input.requests });
        }
        if (events.length > 0) writeRun(appendPayloads(run, events));
        return { kind: 'ok', approval: requested.approval, rows: written.written, dropped: written.dropped };
      });
    },

    resolveElicitation: async (elicitationId, responses, notices = []) => {
      const now = clock.now();
      const elicitation = approvalOps.store.get(elicitationId);
      if (elicitation === undefined) return { kind: 'not_found' };
      return operate(
        { runTree: elicitation.runId },
        () => lateInputNeed(elicitationId, now),
        (prepared) => resolveElicitationInTransaction(elicitationId, responses, notices, now, prepared),
      );
    },

    elicitationView: async (elicitationId) => {
      const approval = approvalOps.store.get(elicitationId);
      return approval === undefined || approval.kind !== 'elicitation' ? undefined : derivedReads.read({ runId: approval.runId }, () => elicitationViewOf(approval));
    },

    pendingElicitationViews: (runId) => derivedReads.read({ runId }, () => approvalOps.store.listPending(runId).filter((approval) => approval.kind === 'elicitation').map(elicitationViewOf)),

    catchUpDerived: (pages) => derivedReads.catchUp(pages),
    hasActiveRun: () => {
      const row = sql.anyActiveRunExists.get({});
      if (row === undefined) throw new Error('could not compute whether any run is active');
      return readerFor('runs', 'any', row).number('active') === 1;
    },

    terminalRunIdsWithCheckpoint: () => sql.terminalRunIdsWithCheckpoint.all({}).map((row) => readerFor('runs', 'terminal', row).string('id')),

    expireApprovals: async (nowMs, onError) => {
      const stopped: string[] = [];
      for (const row of sql.dueWaitingRuns.all({ nowMs })) {
        const runId = readerFor('runs', 'due', row).string('id');
        try {
          const didStop = await operate(
            { runTree: runId },
            () => stopNeed(runId, nowMs),
            (prepared) => stopWaitingRun(requireRun(runId), nowMs, prepared),
          );
          if (didStop) stopped.push(runId);
        } catch (error) {
          onError(error, runId);
        }
      }
      return stopped;
    },

    reaskUnshownApprovals: async (onError) => {
      const reasked: string[] = [];
      const unshownRuns = [...new Set(unshownRequestsOf(sql.pendingPermissionRequests.all()).map((request) => request.runId))];
      for (const runId of unshownRuns) {
        try {
          const didReask = await derivedReads.write({ runTree: runId }, () => {
            const ids = unshownRequestsOf(sql.pendingPermissionRequestsOfRun.all({ runId })).map((request) => request.approvalId);
            if (ids.length === 0) return false;
            const events = ids.map((id) => {
              const approval = approvalOps.store.get(id);
              if (approval === undefined) throw new Error(`approval ${id} vanished while it was asked again`);
              endApproval(id, 'superseded');
              return cancelledEvent(approval, 'superseded');
            });
            const run = requireRun(runId);
            if (run.status === 'WAITING_HUMAN' && approvalOps.store.listPending(run.id).length === 0) changeStatus(run, 'QUEUED', { edges: SERVICE_TRANSITIONS, availableAt: clock.now() }, events);
            else writeRun({ ...appendPayloads(run, events), version: run.version + 1 });
            return true;
          });
          if (didReask) reasked.push(runId);
        } catch (error) {
          onError(error, runId);
        }
      }
      return reasked;
    },

    finishCancelled: async (onError) => {
      const finished: string[] = [];
      const now = clock.now();
      for (const row of sql.listSweeperOwned.all({ now })) {
        const runId = decodeRun(row, decodeContext).id;
        try {
          const didFinish = await operate(
            { runTree: runId },
            () => (sql.sweeperOwnedById.get({ id: runId, now }) === undefined ? undefined : { runId, leading: [], expiring: [] }),
            (prepared) => {
              const current = sql.sweeperOwnedById.get({ id: runId, now });
              if (current === undefined) return false;
              changeStatus(decodeRun(current, decodeContext), 'CANCELLED', { edges: WORKER_TRANSITIONS }, [], prepared);
              return true;
            },
          );
          if (didFinish) finished.push(runId);
        } catch (error) {
          onError(error, runId);
        }
      }
      return finished;
    },

    deadLetterExhausted: async (onError) => {
      const ended: string[] = [];
      const now = clock.now();
      const exhausted = { now, maxAttempts, maxTotalAttempts };
      for (const row of sql.listExhausted.all(exhausted)) {
        const runId = decodeRun(row, decodeContext).id;
        try {
          const didEnd = await operate(
            { runTree: runId },
            () => (sql.exhaustedById.get({ id: runId, ...exhausted }) === undefined ? undefined : { runId, leading: [], expiring: [] }),
            (prepared) => {
              const current = sql.exhaustedById.get({ id: runId, ...exhausted });
              if (current === undefined) return false;
              deadLetter(decodeRun(current, decodeContext), prepared);
              return true;
            },
          );
          if (didEnd) ended.push(runId);
        } catch (error) {
          onError(error, runId);
        }
      }
      return ended;
    },

    approvalView: async (approvalId) => {
      const approval = approvalOps.store.get(approvalId);
      return approval === undefined || (approval.kind !== 'permission' && approval.kind !== 'unknown_effect') ? undefined : derivedReads.read({ runId: approval.runId }, () => viewOf(approval));
    },

    settledApprovalViews: (runId) => derivedReads.read({ runId }, () => approvalOps.listSettled(runId).map(viewOf)),
    pendingApprovalViews: (runId) => derivedReads.read({ runId }, () => approvalOps.store.listPending(runId).filter((approval) => approval.kind === 'permission' || approval.kind === 'unknown_effect').map(viewOf)),

    idempotency: createIdempotencyStore(db, clock, (fence) => fenced(fence) !== undefined, decodeContext),
    approvals: approvalOps.store,
    blobs,
    retention: { sweep: (request, signal) => retentionSweep({ db, clock, blobs }, request, signal) },
    trust,
    ruleVerdicts,
    inbox,
    peerMessages: createPeerMessagesStore(db, clock, decodeContext, {
      transaction,
      sessionEvent: { append: (sessionId, payload) => insertEvent({ runId: null, sessionId, seq: null, step: null, leaseToken: null, createdAt: clock.now(), payload }) },
    }),
    resolvePeerMessage: async (id, decision, acceptTerms) => {
      if (decision === 'reject') return store.peerMessages.resolve(id, 'reject');
      const found = store.peerMessages.get(id);
      if (found === undefined) return { kind: 'not_found' };
      if (found.state !== 'held') return { kind: 'not_held', message: found };
      if (acceptTerms === undefined) throw new Error('acceptTerms are required to accept a held peer message');
      const targetRow = sql.selectSession.get({ id: found.toSessionId });
      if (targetRow === undefined) return { kind: 'not_found' };
      const origin = await originOf(decodeSession(targetRow, decodeContext).cwd);
      return store.peerMessages.resolve(id, 'accept', (message, sender) => {
        if (inboxTable.pendingCount(message.toSessionId) >= INBOX_MAX_PENDING) return { kind: 'full' };
        insertWaiting(message.toSessionId, {
          id: uuidv7(clock, random),
          sessionId: message.toSessionId,
          delivery: message.delivery === 'queue' ? 'queue' : 'steer',
          text: message.text,
          images: undefined,
          attachments: undefined,
          peerSender: sender,
          terms: acceptTerms,
          origin,
          clientId: null,
        });
        return { kind: 'ok' };
      });
    },
    userShell,
    memories: {
      ...memories,
      save: async (input) => {
        await provenanceKeyProvider.resolve();
        return derivedReads.write({ runId: input.runId }, () => memories.save(input));
      },
    },
    executionLedger,
    warmProvenanceKeys: (signal) => provenanceKeyProvider.resolve(signal),
    sessionTouched: {
      after: (sessionId, afterEventId, limit, afterPath) => derivedReads.read({ sessionId }, (view) => view.touchedAfter(sessionId, afterEventId, limit, afterPath)),
      newest: (sessionId, limit) => derivedReads.read({ sessionId }, (view) => view.touchedNewest(sessionId, limit)),
    },
    reflection,
    warnings,
    memoryJudgements: createMemoryJudgementsStore(db, clock, decodeContext, {
      transaction,
      memories: { get: memories.get, candidates: memories.candidates, keepByClassifier },
      endedRun: { append: appendToEndedRun },
      sessionEvent: { append: (sessionId, payload) => insertEvent({ runId: null, sessionId, seq: null, step: null, leaseToken: null, createdAt: clock.now(), payload }) },
    }),
    contextCharges,
    guidelines: createGuidelineStore(db, clock),
    governing,
    issueWatch,
    search: createSearchStore(db, decodeContext, derivedReads),
    runFacts,
    permissionReviews: createPermissionReviewsStore(db, decodeContext, runFacts.calls),
    generation: options.generation,
    clients: createClientsStore({
      db,
      clock,
      table: clientTable,
      generation: options.generation ?? null,
      transaction,
      touch: (sessionId) => recordTouch(sessionId, null),
      rows: { writeRows: (sessionId, rows) => hookRows.writeRows(sessionId, rows).written, closeConditions: hookRows.closeConditions },
      sessionExists: (sessionId) => sql.selectSession.get({ id: sessionId }) !== undefined,
      announceStart,
    }),
    hookHost: hookRows.store,
    sessionFacts: createSessionFacts({
      db,
      decodeContext,
      announceStart,
      clock,
      transaction,
      takingRun,
      appendToClaim: (run, payloads) => {
        const next = appendPayloads(run, payloads);
        writeRun(next);
        derived.repairPage(next.id, next.lastSeq);
      },
      withHalt: (claim, plan, commit) =>
        operate(
          { runTree: claim.runId },
          () => {
            const row = sql.selectRun.get({ id: claim.runId });
            const run = row === undefined ? undefined : decodeRun(row, decodeContext);
            if (run === undefined || run.leaseToken !== claim.leaseToken || run.leaseOwner !== claim.workerId || !takesSessionFacts(run)) return undefined;
            const halt = plan(run);
            return halt === undefined ? undefined : { runId: run.id, leading: halt.leading, expiring: [] };
          },
          (prepared) => {
            const taking = takingRun(claim);
            return commit(taking, (halt) => {
              if (taking.kind !== 'taking') throw new Error(`run ${claim.runId} is not held by this claim, so it cannot be halted`);
              const halted = moveWorker(taking.run, ['RUNNING'], 'FAILED', { patch: { error: { code: HOOK_STOPPED_CODE, message: halt.message } } }, halt.leading, prepared);
              if (halted.kind !== 'ok') throw new Error(`run ${taking.run.id} could not be stopped by its held SessionStart outcome: ${halted.kind}`);
            });
          },
        ),
      startPending: hookRows.startPending,
    }),

    journalFacts: {
      inheritPlan: async (request, signal) => journalPreparer(preparer, 'inheritance plan').inheritPlan(request, signal),
      inheritedWindow: async (request, signal) => journalPreparer(preparer, 'inherited window').inheritedWindow(request, signal),
      verdict: async (request, signal) => journalPreparer(preparer, 'verdict').verdict(request, signal),
      evidence: async (request, signal) => journalPreparer(preparer, 'evidence').evidence(request, signal),
      reflectionInput: async (request, signal) => journalPreparer(preparer, 'reflection input').reflectionInput(request, signal),
      fidelity: async (request, signal) => journalPreparer(preparer, 'fidelity check').fidelity(request, signal),
      report: async (request, signal) => journalPreparer(preparer, 'report').report(request, signal),
      runState: async (request, signal) => journalPreparer(preparer, 'run state').runState(request, signal),
    },

    dataVersion: () => {
      const row = sql.dataVersion.get();
      if (row === undefined) throw new Error('PRAGMA data_version returned no row');
      return readerFor('pragma', 'data_version', row).number('data_version');
    },

    close: () => {
      lifetime.abort(new Error('the store is closed'));
      if (db.isOpen) db.close();
    },
  };
  return store;
};

