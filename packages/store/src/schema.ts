import type { Migration } from '@momonga/foundation';
import { UNKNOWN_ANSWERER } from '@momonga/protocol';

const INITIAL_SCHEMA = `
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  cwd TEXT NOT NULL,
  env_json TEXT NOT NULL,
  permission_mode TEXT NOT NULL CHECK (permission_mode IN ('default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions')),
  model_alias TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX sessions_by_cwd ON sessions (cwd, created_at);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions (id),
  ordinal INTEGER NOT NULL,
  idempotency_key TEXT,
  status TEXT NOT NULL CHECK (
    status IN ('QUEUED', 'RUNNING', 'WAITING_TOOL', 'WAITING_HUMAN', 'CANCELLING', 'COMPLETED', 'STOPPED', 'FAILED', 'CANCELLED')
  ),
  stop_reason TEXT CHECK (
    stop_reason IS NULL OR stop_reason IN ('max_steps', 'budget', 'max_tokens', 'timeout', 'loop', 'approval_timeout', 'refusal')
  ),
  version INTEGER NOT NULL,
  lease_owner TEXT,
  lease_token INTEGER NOT NULL,
  lease_expires_at INTEGER,
  available_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  failed_attempts INTEGER NOT NULL,
  cancel_requested INTEGER NOT NULL CHECK (cancel_requested IN (0, 1)),
  deadline_at INTEGER NOT NULL,
  limits_json TEXT NOT NULL,
  usage_json TEXT NOT NULL,
  step INTEGER NOT NULL,
  last_seq INTEGER NOT NULL,
  pins TEXT NOT NULL,
  error_json TEXT,
  dead_letter INTEGER NOT NULL CHECK (dead_letter IN (0, 1)),
  created_at INTEGER NOT NULL,
  UNIQUE (session_id, ordinal)
);
CREATE UNIQUE INDEX runs_by_session_idempotency_key ON runs (session_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX runs_by_status_availability ON runs (status, available_at, created_at);

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs (id),
  session_id TEXT NOT NULL REFERENCES sessions (id),
  seq INTEGER NOT NULL,
  step INTEGER NOT NULL,
  lease_token INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  UNIQUE (run_id, seq)
);
CREATE INDEX events_by_session ON events (session_id, id);
CREATE TRIGGER events_reject_update BEFORE UPDATE ON events BEGIN
  SELECT RAISE(ABORT, 'events are append-only: UPDATE is not allowed');
END;
CREATE TRIGGER events_reject_delete BEFORE DELETE ON events BEGIN
  SELECT RAISE(ABORT, 'events are append-only: DELETE is not allowed');
END;

CREATE TABLE snapshots (
  run_id TEXT NOT NULL REFERENCES runs (id),
  seq INTEGER NOT NULL,
  state_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE idempotency (
  key TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('PENDING', 'COMPLETED', 'UNKNOWN')),
  meta_json TEXT NOT NULL,
  result_json TEXT,
  pgid INTEGER,
  started_at INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idempotency_by_expiry ON idempotency (expires_at);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs (id),
  call_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'resolved')),
  options_json TEXT NOT NULL,
  option_id TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  UNIQUE (run_id, call_id)
);
CREATE INDEX approvals_by_expiry ON approvals (status, expires_at);

CREATE TABLE blobs (
  sha256 TEXT PRIMARY KEY,
  byte_length INTEGER NOT NULL,
  line_count INTEGER NOT NULL,
  media_type TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE trust (
  path TEXT PRIMARY KEY,
  decision TEXT NOT NULL CHECK (decision IN ('trusted', 'untrusted')),
  decided_at INTEGER NOT NULL
);
`;

const RENEWABLE_APPROVALS = `
CREATE TABLE approvals_renewable (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs (id),
  call_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'resolved', 'superseded')),
  options_json TEXT NOT NULL,
  option_id TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  subject_digest TEXT
);
INSERT INTO approvals_renewable (id, run_id, call_id, status, options_json, option_id, expires_at, created_at, resolved_at)
  SELECT id, run_id, call_id, status, options_json, option_id, expires_at, created_at, resolved_at FROM approvals;
DROP TABLE approvals;
ALTER TABLE approvals_renewable RENAME TO approvals;
CREATE INDEX approvals_by_expiry ON approvals (status, expires_at);
CREATE INDEX approvals_by_call ON approvals (run_id, call_id, created_at);
CREATE UNIQUE INDEX approvals_one_pending_per_call ON approvals (run_id, call_id) WHERE status = 'pending';
`;

const SESSION_SCOPED_EVENTS_AND_APPROVAL_LIFECYCLE = `
CREATE TABLE events_session_scoped (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT REFERENCES runs (id),
  session_id TEXT NOT NULL REFERENCES sessions (id),
  seq INTEGER,
  step INTEGER,
  lease_token INTEGER,
  created_at INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  UNIQUE (run_id, seq),
  CHECK ((run_id IS NULL) = (seq IS NULL) AND (seq IS NULL) = (step IS NULL) AND (step IS NULL) = (lease_token IS NULL))
);
INSERT INTO events_session_scoped (id, run_id, session_id, seq, step, lease_token, created_at, type, payload_json)
  SELECT id, run_id, session_id, seq, step, lease_token, created_at, type, payload_json FROM events;
DROP TABLE events;
ALTER TABLE events_session_scoped RENAME TO events;
CREATE INDEX events_by_session ON events (session_id, id);
CREATE TRIGGER events_reject_update BEFORE UPDATE ON events BEGIN
  SELECT RAISE(ABORT, 'events are append-only: UPDATE is not allowed');
END;
CREATE TRIGGER events_reject_delete BEFORE DELETE ON events BEGIN
  SELECT RAISE(ABORT, 'events are append-only: DELETE is not allowed');
END;

CREATE TABLE approvals_lifecycle (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs (id),
  call_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'resolved', 'superseded', 'expired', 'withdrawn')),
  options_json TEXT NOT NULL,
  option_id TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  subject_digest TEXT
);
INSERT INTO approvals_lifecycle (id, run_id, call_id, status, options_json, option_id, expires_at, created_at, resolved_at, subject_digest)
  SELECT id, run_id, call_id, status, options_json, option_id, expires_at, created_at, resolved_at, subject_digest FROM approvals;
DROP TABLE approvals;
ALTER TABLE approvals_lifecycle RENAME TO approvals;
CREATE INDEX approvals_by_expiry ON approvals (status, expires_at);
CREATE INDEX approvals_by_call ON approvals (run_id, call_id, created_at);
CREATE UNIQUE INDEX approvals_one_pending_per_call ON approvals (run_id, call_id) WHERE status = 'pending';

ALTER TABLE runs ADD COLUMN request_digest TEXT;
ALTER TABLE runs ADD COLUMN previous_run_id TEXT REFERENCES runs (id);
ALTER TABLE sessions ADD COLUMN bypass_allowed INTEGER NOT NULL DEFAULT 0 CHECK (bypass_allowed IN (0, 1));
`;

const SESSION_ADDITIONAL_DIRECTORIES = `
ALTER TABLE sessions ADD COLUMN additional_directories_json TEXT NOT NULL DEFAULT '[]';
`;

const RUN_HISTORY_MODE = `
ALTER TABLE runs ADD COLUMN history_mode TEXT NOT NULL DEFAULT 'fresh' CHECK (history_mode IN ('inherit', 'fresh'));
UPDATE runs SET history_mode = 'inherit' WHERE previous_run_id IS NOT NULL AND status = 'QUEUED' AND attempts = 0;
`;

const LONG_TERM_MEMORIES = `
CREATE TABLE memories (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('user', 'project')),
  project TEXT,
  text TEXT NOT NULL,
  source_session_id TEXT NOT NULL,
  source_run_id TEXT NOT NULL,
  source_step INTEGER NOT NULL,
  source_call_id TEXT NOT NULL,
  source_seq INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  CHECK ((scope = 'project') = (project IS NOT NULL)),
  UNIQUE (source_run_id, source_call_id)
);
CREATE INDEX memories_by_project ON memories (project);
CREATE INDEX memories_by_recency ON memories (last_used_at DESC, created_at DESC);
`;

const ELICITATION_APPROVALS = `
ALTER TABLE approvals ADD COLUMN kind TEXT NOT NULL DEFAULT 'permission' CHECK (kind IN ('permission', 'elicitation'));
ALTER TABLE approvals ADD COLUMN server TEXT;
ALTER TABLE approvals ADD COLUMN requests_json TEXT;
ALTER TABLE approvals ADD COLUMN responses_json TEXT;
`;

const SUBAGENT_RUNS_AND_BACKGROUND_JOBS = `
ALTER TABLE runs ADD COLUMN parent_run_id TEXT REFERENCES runs (id);
ALTER TABLE runs ADD COLUMN parent_call_id TEXT;
CREATE UNIQUE INDEX runs_by_parent_call ON runs (parent_run_id, parent_call_id) WHERE parent_run_id IS NOT NULL;
CREATE INDEX runs_by_parent ON runs (parent_run_id) WHERE parent_run_id IS NOT NULL;

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  idem_key TEXT NOT NULL UNIQUE,
  session_id TEXT NOT NULL REFERENCES sessions (id),
  run_id TEXT NOT NULL REFERENCES runs (id),
  call_id TEXT NOT NULL,
  command TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'exited', 'killed', 'unknown')),
  pgid INTEGER,
  exit_code INTEGER,
  signal TEXT,
  output_handle TEXT,
  output_start INTEGER NOT NULL,
  output_total INTEGER NOT NULL,
  read_offset INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX jobs_by_session ON jobs (session_id, started_at);
CREATE INDEX jobs_by_status ON jobs (status);
`;

const SESSION_MCP_SERVERS = `
ALTER TABLE sessions ADD COLUMN mcp_servers_json TEXT NOT NULL DEFAULT '{}';
`;

const nearestTrustDecisionOfSession = (sessionId: string): string => `SELECT t.decision FROM sessions s JOIN trust t ON (s.cwd = t.path OR substr(s.cwd, 1, length(t.path) + 1) = t.path || '/')
     WHERE s.id = ${sessionId}
     ORDER BY length(t.path) DESC LIMIT 1`;

const MEMORY_TRUST_ORIGIN = `
ALTER TABLE memories ADD COLUMN origin TEXT NOT NULL DEFAULT 'untrusted' CHECK (origin IN ('trusted', 'untrusted'));
UPDATE memories SET origin = 'trusted'
WHERE scope = 'project'
   OR (
     ${nearestTrustDecisionOfSession('memories.source_session_id')}
   ) = 'trusted';
`;

const JOB_READ_REPLAY = `
ALTER TABLE jobs ADD COLUMN read_call TEXT;
ALTER TABLE jobs ADD COLUMN read_before INTEGER;
`;

const AUTHORISED_MARK_AND_BUDGET_RESERVATIONS = `
ALTER TABLE idempotency ADD COLUMN authorised_at INTEGER;
ALTER TABLE runs ADD COLUMN reserved_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN reserved_nano INTEGER NOT NULL DEFAULT 0;
`;

const IDEMPOTENCY_LEASE_TOKEN = `
ALTER TABLE idempotency ADD COLUMN lease_token INTEGER;
`;

const REFLECTION_DROPPED_CANDIDATES = `
ALTER TABLE reflection_jobs ADD COLUMN dropped_json TEXT;
`;

const CONTEXT_CHARGE_DETAIL = `
ALTER TABLE context_charges ADD COLUMN detail_json TEXT;
CREATE UNIQUE INDEX context_charges_by_response ON context_charges (json_extract(detail_json, '$.responseId'))
  WHERE json_extract(detail_json, '$.responseId') IS NOT NULL;
`;

const EVIDENCE_BASED_CONTEXT = `
CREATE TABLE memories_rebuilt (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('user', 'project')),
  project TEXT,
  text TEXT NOT NULL,
  source_session_id TEXT,
  source_run_id TEXT,
  source_step INTEGER,
  source_call_id TEXT,
  source_seq INTEGER,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  origin TEXT NOT NULL DEFAULT 'untrusted' CHECK (origin IN ('trusted', 'untrusted')),
  kind TEXT NOT NULL DEFAULT 'fact' CHECK (kind IN ('fact', 'episode', 'procedure')),
  duplicate_of TEXT,
  state TEXT NOT NULL DEFAULT 'active' CHECK (
    state IN ('active', 'candidate', 'archived', 'duplicate', 'rejected') AND ((state = 'duplicate') = (duplicate_of IS NOT NULL))
  ),
  supersedes_json TEXT NOT NULL DEFAULT '[]',
  retired_at INTEGER,
  contributed_at INTEGER,
  source_kind TEXT NOT NULL DEFAULT 'tool',
  CHECK ((scope = 'project') = (project IS NOT NULL)),
  CHECK (
    (
      source_kind = 'command'
      AND source_session_id IS NULL AND source_run_id IS NULL AND source_step IS NULL AND source_call_id IS NULL AND source_seq IS NULL
    )
    OR (
      source_kind IN ('tool', 'reflection')
      AND source_session_id IS NOT NULL AND source_run_id IS NOT NULL AND source_step IS NOT NULL AND source_call_id IS NOT NULL AND source_seq IS NOT NULL
      AND ((source_kind = 'reflection') = (source_call_id GLOB 'reflection:[0-9]*' AND substr(source_call_id, 12) NOT GLOB '*[^0-9]*'))
    )
  ),
  UNIQUE (source_run_id, source_call_id)
);
INSERT INTO memories_rebuilt (
  id, scope, project, text, source_session_id, source_run_id, source_step, source_call_id, source_seq, created_at, last_used_at, origin
)
SELECT id, scope, project, text, source_session_id, source_run_id, source_step, source_call_id, source_seq, created_at, last_used_at, origin FROM memories;
DROP TABLE memories;
ALTER TABLE memories_rebuilt RENAME TO memories;
CREATE INDEX memories_by_project ON memories (project);
CREATE INDEX memories_by_recency ON memories (last_used_at DESC, created_at DESC);
CREATE INDEX memories_by_state ON memories (state, project);
CREATE INDEX memories_by_created ON memories (created_at, id);

CREATE TRIGGER memories_reject_replace BEFORE INSERT ON memories WHEN EXISTS (
  SELECT 1 FROM memories WHERE id = NEW.id OR (source_run_id = NEW.source_run_id AND source_call_id = NEW.source_call_id)
) BEGIN
  SELECT RAISE(ABORT, 'memories are not replaced: the row exists');
END;

CREATE TRIGGER memories_retired_at_write_once BEFORE UPDATE OF retired_at ON memories WHEN OLD.retired_at IS NOT NULL BEGIN
  SELECT RAISE(ABORT, 'memories.retired_at is write-once');
END;

CREATE VIRTUAL TABLE memories_index USING fts5(memory_id UNINDEXED, text, tokenize = 'trigram');
INSERT INTO memories_index (memory_id, text) SELECT id, text FROM memories;
CREATE TRIGGER memories_index_insert AFTER INSERT ON memories BEGIN
  INSERT INTO memories_index (memory_id, text) VALUES (NEW.id, NEW.text);
END;
CREATE TRIGGER memories_index_delete AFTER DELETE ON memories BEGIN
  DELETE FROM memories_index WHERE memory_id = OLD.id;
END;
CREATE TRIGGER memories_index_update AFTER UPDATE OF text ON memories BEGIN
  DELETE FROM memories_index WHERE memory_id = OLD.id;
  INSERT INTO memories_index (memory_id, text) VALUES (NEW.id, NEW.text);
END;

CREATE TABLE memory_replacements (
  replaced_id TEXT NOT NULL,
  successor_id TEXT NOT NULL REFERENCES memories (id) ON DELETE CASCADE,
  PRIMARY KEY (replaced_id, successor_id)
) WITHOUT ROWID;
CREATE INDEX memory_replacements_by_successor ON memory_replacements (successor_id);
CREATE TRIGGER memories_replacements_insert AFTER INSERT ON memories BEGIN
  INSERT OR IGNORE INTO memory_replacements (replaced_id, successor_id) SELECT value, NEW.id FROM json_each(NEW.supersedes_json);
END;
CREATE TRIGGER memories_replacements_update AFTER UPDATE OF supersedes_json ON memories BEGIN
  DELETE FROM memory_replacements WHERE successor_id = OLD.id;
  INSERT OR IGNORE INTO memory_replacements (replaced_id, successor_id) SELECT value, NEW.id FROM json_each(NEW.supersedes_json);
END;

CREATE TABLE memory_evidence (
  memory_id TEXT NOT NULL REFERENCES memories (id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'commit', 'check')),
  project TEXT,
  path TEXT,
  sha256 TEXT,
  sha TEXT,
  run_id TEXT,
  call_id TEXT,
  seq INTEGER,
  command TEXT,
  exit_code INTEGER,
  PRIMARY KEY (memory_id, ordinal),
  CHECK (
    kind <> 'file'
    OR (project IS NOT NULL AND path IS NOT NULL AND sha256 IS NOT NULL
      AND sha IS NULL AND run_id IS NULL AND call_id IS NULL AND seq IS NULL AND command IS NULL AND exit_code IS NULL)
  ),
  CHECK (
    kind <> 'commit'
    OR (sha IS NOT NULL
      AND project IS NULL AND path IS NULL AND sha256 IS NULL AND run_id IS NULL AND call_id IS NULL AND seq IS NULL AND command IS NULL AND exit_code IS NULL)
  ),
  CHECK (
    kind <> 'check'
    OR (run_id IS NOT NULL AND call_id IS NOT NULL AND seq IS NOT NULL AND command IS NOT NULL AND exit_code IS NOT NULL
      AND project IS NULL AND path IS NULL AND sha256 IS NULL AND sha IS NULL)
  )
);

CREATE TABLE governing_facts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('constraint', 'preference', 'commitment', 'role', 'identity')),
  target TEXT NOT NULL,
  text TEXT NOT NULL,
  scope_level TEXT NOT NULL CHECK (scope_level IN ('user', 'project')),
  project TEXT,
  paths_json TEXT NOT NULL,
  valid_from INTEGER NOT NULL,
  valid_until INTEGER,
  retired_at INTEGER,
  supersedes_json TEXT NOT NULL,
  enforcement_behavior TEXT CHECK (enforcement_behavior IS NULL OR enforcement_behavior IN ('deny', 'ask')),
  enforcement_rule TEXT,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('command', 'proposal')),
  source_at INTEGER,
  source_session_id TEXT,
  source_run_id TEXT,
  source_seq INTEGER,
  source_call_id TEXT,
  CHECK ((scope_level = 'project') = (project IS NOT NULL)),
  CHECK (scope_level = 'project' OR paths_json = '[]'),
  CHECK ((enforcement_behavior IS NULL) = (enforcement_rule IS NULL)),
  CHECK (
    source_kind <> 'command'
    OR (source_at IS NOT NULL AND source_session_id IS NULL AND source_run_id IS NULL AND source_seq IS NULL AND source_call_id IS NULL)
  ),
  CHECK (
    source_kind <> 'proposal'
    OR (source_at IS NULL AND source_session_id IS NOT NULL AND source_run_id IS NOT NULL AND source_seq IS NOT NULL AND source_call_id IS NOT NULL)
  )
);
CREATE INDEX governing_facts_by_project ON governing_facts (project);
CREATE UNIQUE INDEX governing_facts_by_source ON governing_facts (source_run_id, source_call_id) WHERE source_kind = 'proposal';
CREATE TRIGGER governing_facts_reject_replace BEFORE INSERT ON governing_facts WHEN EXISTS (SELECT 1 FROM governing_facts WHERE id = NEW.id) BEGIN
  SELECT RAISE(ABORT, 'governing_facts are append-only: the row exists');
END;
CREATE TRIGGER governing_facts_retired_at_write_once BEFORE UPDATE OF retired_at ON governing_facts WHEN OLD.retired_at IS NOT NULL BEGIN
  SELECT RAISE(ABORT, 'governing_facts.retired_at is write-once');
END;
CREATE TRIGGER governing_facts_reject_rewrite BEFORE UPDATE OF
  id, kind, target, text, scope_level, project, paths_json, valid_from, valid_until, supersedes_json,
  enforcement_behavior, enforcement_rule, source_kind, source_at, source_session_id, source_run_id, source_seq, source_call_id
ON governing_facts BEGIN
  SELECT RAISE(ABORT, 'governing_facts are append-only: only retired_at may be set');
END;
CREATE TRIGGER governing_facts_reject_delete BEFORE DELETE ON governing_facts BEGIN
  SELECT RAISE(ABORT, 'governing_facts are append-only: DELETE is not allowed');
END;

ALTER TABLE runs ADD COLUMN origin TEXT NOT NULL DEFAULT 'untrusted' CHECK (origin IN ('trusted', 'untrusted'));
UPDATE runs SET origin = 'trusted'
WHERE (
  ${nearestTrustDecisionOfSession('runs.session_id')}
) = 'trusted';

CREATE TABLE search_docs (
  id INTEGER PRIMARY KEY,
  level TEXT NOT NULL CHECK (level IN ('run', 'step')),
  session_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step INTEGER,
  project TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('trusted', 'untrusted')),
  outcome TEXT NOT NULL,
  seq_from INTEGER NOT NULL,
  seq_to INTEGER NOT NULL,
  at INTEGER NOT NULL,
  body TEXT NOT NULL,
  paths_json TEXT NOT NULL,
  CHECK ((level = 'step') = (step IS NOT NULL))
);
CREATE INDEX search_docs_by_run ON search_docs (run_id, level, seq_from);
CREATE INDEX search_docs_by_project ON search_docs (project, at DESC);
CREATE TRIGGER search_docs_reject_replace BEFORE INSERT ON search_docs WHEN EXISTS (SELECT 1 FROM search_docs WHERE id = NEW.id) BEGIN
  SELECT RAISE(ABORT, 'search_docs are not replaced: the row exists');
END;
CREATE VIRTUAL TABLE search_index USING fts5(body, content = 'search_docs', content_rowid = 'id', tokenize = 'trigram');
CREATE TRIGGER search_docs_index_insert AFTER INSERT ON search_docs BEGIN
  INSERT INTO search_index (rowid, body) VALUES (NEW.id, NEW.body);
END;
CREATE TRIGGER search_docs_index_delete AFTER DELETE ON search_docs BEGIN
  INSERT INTO search_index (search_index, rowid, body) VALUES ('delete', OLD.id, OLD.body);
END;
CREATE TRIGGER search_docs_index_update AFTER UPDATE ON search_docs BEGIN
  INSERT INTO search_index (search_index, rowid, body) VALUES ('delete', OLD.id, OLD.body);
  INSERT INTO search_index (rowid, body) VALUES (NEW.id, NEW.body);
END;
CREATE TRIGGER search_docs_session_delete AFTER DELETE ON sessions BEGIN
  DELETE FROM search_docs WHERE session_id = OLD.id;
END;

CREATE INDEX events_by_status_change ON events (id) WHERE type = 'run.status';

CREATE TABLE blob_owners (
  sha256 TEXT NOT NULL REFERENCES blobs (sha256),
  run_id TEXT NOT NULL REFERENCES runs (id),
  PRIMARY KEY (sha256, run_id)
);
CREATE INDEX blob_owners_by_run ON blob_owners (run_id);
INSERT OR IGNORE INTO blob_owners (sha256, run_id)
  SELECT json_extract(payload_json, '$.handle'), run_id FROM events
  WHERE run_id IS NOT NULL AND json_extract(payload_json, '$.handle') IN (SELECT sha256 FROM blobs);
INSERT OR IGNORE INTO blob_owners (sha256, run_id)
  SELECT output_handle, run_id FROM jobs WHERE output_handle IS NOT NULL AND output_handle IN (SELECT sha256 FROM blobs);

CREATE TABLE search_cursor (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_event_id INTEGER NOT NULL
);
INSERT INTO search_cursor (id, last_event_id) VALUES (1, 0);

CREATE TABLE reflection_jobs (
  run_id TEXT PRIMARY KEY REFERENCES runs (id),
  state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'done', 'failed')),
  attempts INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX reflection_jobs_by_state ON reflection_jobs (state, created_at);

CREATE TABLE context_charges (
  id INTEGER PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('reflection', 'guideline')),
  run_id TEXT REFERENCES runs (id),
  project TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL CHECK (input_tokens >= 0),
  output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0),
  total_tokens INTEGER NOT NULL CHECK (total_tokens >= 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX context_charges_by_run ON context_charges (run_id) WHERE run_id IS NOT NULL;

CREATE TABLE compaction_guidelines (
  version INTEGER PRIMARY KEY,
  text TEXT NOT NULL,
  parent INTEGER REFERENCES compaction_guidelines (version),
  created_at INTEGER NOT NULL,
  adopted_at INTEGER,
  report_json TEXT NOT NULL
);
`;

const EVENT_PINNED_DIGEST = `
ALTER TABLE events ADD COLUMN pinned_digest TEXT;
CREATE INDEX events_model_requests ON events (run_id, seq, pinned_digest) WHERE type = 'model.requested';
`;

const MODEL_CHANGE_INDEX = `
CREATE INDEX events_model_changes ON events (session_id, id) WHERE type = 'model.changed';
`;

const TOOL_OFFERED_RECORD = `
CREATE INDEX events_tool_offered ON events (run_id, seq) WHERE type = 'tool.offered';
INSERT INTO events (run_id, session_id, seq, step, lease_token, created_at, type, payload_json)
SELECT r.id, r.session_id, r.last_seq + 1, r.step, r.lease_token, r.created_at, 'tool.offered',
  json_object('type', 'tool.offered', 'names', json((
    SELECT json_group_array(offered.name) FROM (
      SELECT pinned.value AS name
        FROM json_each((SELECT s.payload_json FROM events s WHERE s.run_id = r.id AND s.type = 'run.started' ORDER BY s.seq LIMIT 1), '$.pins.token.deferred') pinned
      UNION
      SELECT json_extract(sent.value, '$.name')
        FROM events q, json_each(q.payload_json, '$.body.tools') sent
        WHERE q.run_id = r.id AND q.type = 'model.requested'
      UNION
      SELECT listed.value
        FROM events q, json_each(q.payload_json, '$.body.tools') sent, json_each(sent.value, '$.parameters.properties.names.items.enum') listed
        WHERE q.run_id = r.id AND q.type = 'model.requested' AND json_extract(sent.value, '$.name') = 'LoadTools'
      ORDER BY 1
    ) offered
  )))
FROM runs r
WHERE EXISTS (SELECT 1 FROM events s WHERE s.run_id = r.id AND s.type = 'run.started')
  AND NOT EXISTS (SELECT 1 FROM events o WHERE o.run_id = r.id AND o.type = 'tool.offered');
UPDATE runs SET last_seq = last_seq + 1
WHERE EXISTS (SELECT 1 FROM events o WHERE o.run_id = runs.id AND o.type = 'tool.offered' AND o.seq = runs.last_seq + 1);
`;

const RUN_CANCEL_ORIGIN = `
ALTER TABLE runs ADD COLUMN cancel_origin TEXT CHECK (cancel_origin IS NULL OR cancel_origin IN ('QUEUED', 'WAITING_HUMAN', 'RUNNING', 'WAITING_TOOL'));
UPDATE runs SET cancel_origin = COALESCE(
  (
    SELECT json_extract(e.payload_json, '$.from') FROM events e
    WHERE e.run_id = runs.id AND e.type = 'run.status' AND json_extract(e.payload_json, '$.to') = 'CANCELLING'
      AND json_extract(e.payload_json, '$.from') IN ('RUNNING', 'WAITING_TOOL')
    ORDER BY e.seq DESC LIMIT 1
  ),
  'RUNNING'
)
WHERE status = 'CANCELLING';
CREATE TRIGGER runs_cancelling_has_cancel_origin_insert BEFORE INSERT ON runs WHEN NEW.status = 'CANCELLING' AND NEW.cancel_origin IS NULL BEGIN
  SELECT RAISE(ABORT, 'a CANCELLING run must have a cancel origin');
END;
CREATE TRIGGER runs_cancelling_has_cancel_origin_update BEFORE UPDATE OF status, cancel_origin ON runs WHEN NEW.status = 'CANCELLING' AND NEW.cancel_origin IS NULL BEGIN
  SELECT RAISE(ABORT, 'a CANCELLING run must have a cancel origin');
END;
`;

const APPEND_TIME_RECORDS = `
ALTER TABLE events ADD COLUMN call_id TEXT;
ALTER TABLE events ADD COLUMN approval_id TEXT;
ALTER TABLE events ADD COLUMN tool_name TEXT;
ALTER TABLE events ADD COLUMN notice_code TEXT;
ALTER TABLE events ADD COLUMN model_call_json TEXT;

DROP TRIGGER events_reject_update;
UPDATE events SET call_id = json_extract(payload_json, '$.callId') WHERE type IN ('tool.call', 'tool.permission.requested', 'tool.elicitation.requested');
UPDATE events SET approval_id = json_extract(payload_json, '$.approvalId') WHERE type = 'tool.permission.requested';
UPDATE events SET approval_id = json_extract(payload_json, '$.inputId') WHERE type = 'tool.elicitation.requested';
UPDATE events SET tool_name = json_extract(payload_json, '$.name') WHERE type = 'tool.call';
UPDATE events SET notice_code = json_extract(payload_json, '$.code') WHERE type = 'notice';
UPDATE events SET model_call_json = json_object(
  'attempt', json_extract(payload_json, '$.attempt'),
  'anatomy', json(json_extract(payload_json, '$.anatomy')),
  'prefix', json(json_extract(payload_json, '$.prefix'))
) WHERE type = 'model.requested';
UPDATE events SET model_call_json = json_object(
  'attempt', json_extract(payload_json, '$.attempt'),
  'responseId', json_extract(payload_json, '$.response.id'),
  'timing', json(json_extract(payload_json, '$.response.timing'))
) WHERE type = 'model.responded';
CREATE TRIGGER events_reject_update BEFORE UPDATE ON events BEGIN
  SELECT RAISE(ABORT, 'events are append-only: UPDATE is not allowed');
END;

CREATE INDEX events_call_ids ON events (run_id, call_id) WHERE call_id IS NOT NULL;
CREATE INDEX events_approval_ids ON events (run_id, approval_id) WHERE approval_id IS NOT NULL;
CREATE INDEX events_tool_names ON events (run_id, tool_name) WHERE tool_name IS NOT NULL;
CREATE INDEX events_notice_codes ON events (run_id, notice_code) WHERE notice_code IS NOT NULL;

CREATE TABLE run_records (
  run_id TEXT PRIMARY KEY REFERENCES runs (id),
  final_text TEXT,
  in_flight_step INTEGER,
  in_flight_attempt INTEGER
);
CREATE TABLE started_calls (
  run_id TEXT NOT NULL REFERENCES runs (id),
  call_id TEXT NOT NULL,
  call_seq INTEGER NOT NULL,
  name TEXT NOT NULL,
  idem_key TEXT NOT NULL,
  PRIMARY KEY (run_id, call_id)
);
CREATE TABLE meter_records (
  session_id TEXT NOT NULL REFERENCES sessions (id),
  counter TEXT NOT NULL,
  context_window INTEGER NOT NULL,
  token_error_ratio REAL,
  token_counting TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES runs (id),
  seq INTEGER NOT NULL,
  event_json TEXT NOT NULL,
  misses_json TEXT NOT NULL
);
CREATE UNIQUE INDEX meter_records_key ON meter_records (session_id, counter, context_window, COALESCE(token_error_ratio, -1), token_counting);

INSERT INTO run_records (run_id, final_text)
WITH items AS (
  SELECT e.run_id AS run_id, e.seq AS seq, CAST(o.key AS INTEGER) AS position,
    (SELECT group_concat(json_extract(p.value, '$.text'), '') FROM json_each(o.value, '$.content') p
      WHERE json_extract(p.value, '$.type') = 'output_text' AND json_type(p.value, '$.text') = 'text') AS text
  FROM events e, json_each(e.payload_json, '$.response.output') o
  WHERE e.type = 'model.responded' AND json_extract(o.value, '$.type') = 'message' AND json_extract(o.value, '$.role') = 'assistant' AND json_type(o.value, '$.content') = 'array'
),
texted AS (
  SELECT run_id, text, ROW_NUMBER() OVER (PARTITION BY run_id ORDER BY seq DESC, position DESC) AS recency FROM items WHERE text <> ''
)
SELECT run_id, text FROM texted WHERE recency = 1;

INSERT INTO run_records (run_id, in_flight_step, in_flight_attempt)
WITH RECURSIVE
last_requested AS (
  SELECT e.run_id AS run_id, e.seq AS seq, e.step AS step, json_extract(e.payload_json, '$.attempt') AS attempt
  FROM events e
  WHERE e.type = 'model.requested' AND e.seq = (SELECT MAX(x.seq) FROM events x WHERE x.run_id = e.run_id AND x.type = 'model.requested')
),
following AS (
  SELECT l.run_id AS run_id, e.type AS type, e.step AS step, json_extract(e.payload_json, '$.attempt') AS attempt,
    ROW_NUMBER() OVER (PARTITION BY l.run_id ORDER BY e.seq) AS rn
  FROM last_requested l JOIN events e ON e.run_id = l.run_id AND e.seq > l.seq AND e.type IN ('model.responded', 'model.rejected', 'context.compaction_rejected')
),
walk(run_id, rn, step, attempt, open) AS (
  SELECT run_id, 0, step, attempt, 1 FROM last_requested
  UNION ALL
  SELECT w.run_id, f.rn, w.step,
    CASE WHEN w.open = 1 AND f.type = 'model.rejected' AND f.step = w.step AND f.attempt = w.attempt THEN w.attempt + 1 ELSE w.attempt END,
    CASE WHEN w.open = 1 AND f.step = w.step AND f.attempt = w.attempt AND f.type IN ('model.responded', 'context.compaction_rejected') THEN 0 ELSE w.open END
  FROM walk w JOIN following f ON f.run_id = w.run_id AND f.rn = w.rn + 1
)
SELECT w.run_id, w.step, w.attempt FROM walk w
WHERE w.open = 1 AND w.rn = (SELECT MAX(v.rn) FROM walk v WHERE v.run_id = w.run_id)
ON CONFLICT (run_id) DO UPDATE SET in_flight_step = excluded.in_flight_step, in_flight_attempt = excluded.in_flight_attempt;

INSERT INTO started_calls (run_id, call_id, call_seq, name, idem_key)
WITH started AS (
  SELECT run_id, json_extract(payload_json, '$.callId') AS call_id, json_extract(payload_json, '$.idemKey') AS idem_key,
    ROW_NUMBER() OVER (PARTITION BY run_id, json_extract(payload_json, '$.callId') ORDER BY seq DESC) AS recency
  FROM events WHERE type = 'tool.started'
),
finished AS (
  SELECT DISTINCT run_id, json_extract(payload_json, '$.callId') AS call_id FROM events WHERE type IN ('tool.completed', 'tool.reconciled')
)
SELECT s.run_id, s.call_id, c.seq, c.tool_name, s.idem_key
FROM started s
JOIN events c ON c.run_id = s.run_id AND c.type = 'tool.call' AND c.call_id = s.call_id
LEFT JOIN finished f ON f.run_id = s.run_id AND f.call_id = s.call_id
WHERE s.recency = 1 AND f.call_id IS NULL;

INSERT INTO meter_records (session_id, counter, context_window, token_error_ratio, token_counting, run_id, seq, event_json, misses_json)
WITH observed AS (
  SELECT e.id AS id, e.session_id AS session_id, e.run_id AS run_id, e.seq AS seq, e.payload_json AS payload_json,
    json_extract(e.payload_json, '$.counter') AS counter,
    json_extract(e.payload_json, '$.contextWindow') AS context_window,
    json_extract(e.payload_json, '$.tokenErrorRatio') AS token_error_ratio,
    json_extract(e.payload_json, '$.tokenCounting') AS token_counting,
    json_extract(e.payload_json, '$.miss') AS miss,
    json_extract(e.payload_json, '$.uncounted') AS uncounted
  FROM events e WHERE e.type = 'meter.observed'
),
ranked AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY session_id, counter, context_window, COALESCE(token_error_ratio, -1), token_counting ORDER BY id DESC) AS recency FROM observed
)
SELECT l.session_id, l.counter, l.context_window, l.token_error_ratio, l.token_counting, l.run_id, l.seq, l.payload_json,
  (SELECT json_group_array(json_object('eventId', m.id, 'miss', m.miss, 'uncounted', m.uncounted)) FROM (
    SELECT r.id AS id, r.miss AS miss, r.uncounted AS uncounted FROM ranked r
    WHERE r.session_id = l.session_id AND r.counter = l.counter AND r.context_window = l.context_window
      AND COALESCE(r.token_error_ratio, -1) = COALESCE(l.token_error_ratio, -1) AND r.token_counting = l.token_counting AND r.recency <= 20
    ORDER BY r.id
  ) m)
FROM ranked l WHERE l.recency = 1;
`;

const TYPED_READ_INDEX = `
CREATE INDEX events_by_run_type ON events (run_id, type, seq);
`;

const MEMORY_RECORD_OF_FINDINGS = `
ALTER TABLE memories RENAME COLUMN last_used_at TO kept_at;
DROP INDEX memories_by_recency;
ALTER TABLE memories ADD COLUMN observed_status TEXT CHECK (observed_status IS NULL OR observed_status IN ('verified', 'unbound', 'unverifiable', 'stale'));

CREATE TRIGGER memories_reject_delete BEFORE DELETE ON memories BEGIN
  SELECT RAISE(ABORT, 'memories are retired, not deleted');
END;

CREATE TABLE memory_observations (
  memory_id TEXT NOT NULL REFERENCES memories (id),
  ordinal INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('verified', 'unbound', 'unverifiable', 'stale')),
  observed_at INTEGER NOT NULL,
  PRIMARY KEY (memory_id, ordinal)
) WITHOUT ROWID;
CREATE TRIGGER memory_observations_reject_update BEFORE UPDATE ON memory_observations BEGIN
  SELECT RAISE(ABORT, 'memory_observations is an append-only record: UPDATE is not allowed');
END;
CREATE TRIGGER memory_observations_reject_delete BEFORE DELETE ON memory_observations BEGIN
  SELECT RAISE(ABORT, 'memory_observations is an append-only record: DELETE is not allowed');
END;
CREATE TRIGGER memory_observations_index AFTER INSERT ON memory_observations BEGIN
  UPDATE memories SET observed_status = NEW.status WHERE id = NEW.memory_id;
END;

CREATE INDEX memories_by_recall ON memories (
  (CASE WHEN scope = 'user' THEN 'user:' || origin ELSE 'project:' || project END),
  (CASE observed_status WHEN 'verified' THEN 0 WHEN 'unbound' THEN 1 WHEN 'unverifiable' THEN 2 WHEN 'stale' THEN 3 ELSE 4 END),
  (-COALESCE(contributed_at, -1)),
  (-kept_at),
  id
) WHERE state = 'active' AND retired_at IS NULL;
`;

const SESSION_TOUCHED_RECORD = `
CREATE TABLE session_touched (
  session_id TEXT NOT NULL REFERENCES sessions (id),
  path TEXT NOT NULL,
  first_event_id INTEGER NOT NULL,
  PRIMARY KEY (session_id, path)
) WITHOUT ROWID;
CREATE INDEX session_touched_by_first_event ON session_touched (session_id, first_event_id, path);

INSERT OR IGNORE INTO session_touched (session_id, path, first_event_id)
SELECT e.session_id, json_extract(l.value, '$.path'), MIN(e.id)
FROM events e, json_each(e.payload_json, '$.locations') l
WHERE e.type = 'tool.call' AND json_type(l.value, '$.path') = 'text'
GROUP BY e.session_id, json_extract(l.value, '$.path');
`;

const RUN_ANSWERERS_RECORD = `
CREATE TABLE run_answerers (
  run_id TEXT NOT NULL REFERENCES runs (id),
  target TEXT NOT NULL,
  PRIMARY KEY (run_id, target)
) WITHOUT ROWID;

INSERT OR IGNORE INTO run_answerers (run_id, target)
SELECT r.run_id, COALESCE(
  json_extract(r.payload_json, '$.target'),
  (SELECT json_extract(o.payload_json, '$.target') FROM events o
    WHERE o.run_id = r.run_id AND o.type = 'meter.observed' AND o.seq > r.seq
      AND o.seq < COALESCE((SELECT MIN(q.seq) FROM events q WHERE q.run_id = r.run_id AND q.type = 'model.requested' AND q.seq > r.seq), 9223372036854775807)
    ORDER BY o.seq LIMIT 1),
  '${UNKNOWN_ANSWERER}'
)
FROM events r WHERE r.type = 'model.responded' AND r.run_id IS NOT NULL;

INSERT OR IGNORE INTO run_answerers (run_id, target)
SELECT run_id, COALESCE(json_extract(payload_json, '$.target'), '${UNKNOWN_ANSWERER}')
FROM events WHERE type IN ('model.rejected', 'usage.charged') AND run_id IS NOT NULL;
`;

const RUN_FACTS_RECORD = `
CREATE TABLE run_facts (
  run_id TEXT PRIMARY KEY REFERENCES runs (id),
  unavailable INTEGER NOT NULL CHECK (unavailable IN (0, 1)),
  definitions_version INTEGER NOT NULL,
  root_run_id TEXT,
  session_id TEXT,
  model_alias TEXT,
  mode TEXT,
  agent TEXT,
  origin TEXT,
  status TEXT,
  stop_reason TEXT,
  created_at INTEGER,
  ended_at INTEGER,
  elapsed_ms INTEGER,
  human_wait_ms INTEGER,
  tokens_total INTEGER,
  steps INTEGER,
  max_steps INTEGER,
  max_total_tokens INTEGER,
  deadline_at INTEGER,
  asked INTEGER,
  elicited INTEGER,
  authorization_required INTEGER,
  side_effecting_calls INTEGER,
  repeated_starts INTEGER,
  reconciled_already_applied INTEGER,
  reconciled_not_applied INTEGER,
  reconciled_unknown INTEGER,
  basis_read_only INTEGER,
  basis_rule INTEGER,
  basis_mode INTEGER,
  basis_hook INTEGER,
  basis_classifier INTEGER,
  basis_person INTEGER,
  declared INTEGER,
  met INTEGER
);

CREATE TABLE run_recoveries (
  run_id TEXT NOT NULL REFERENCES runs (id),
  ordinal INTEGER NOT NULL,
  cause TEXT NOT NULL CHECK (cause IN ('worker_failure', 'process_lost')),
  failed_at INTEGER NOT NULL,
  progress_at INTEGER,
  outcome TEXT NOT NULL CHECK (outcome IN ('recovered', 'unknown_effect', 'failed', 'stopped')),
  started_seq INTEGER NOT NULL,
  progress_seq INTEGER,
  PRIMARY KEY (run_id, ordinal)
) WITHOUT ROWID;

CREATE TABLE run_calls (
  run_id TEXT NOT NULL REFERENCES runs (id),
  call_id TEXT NOT NULL,
  basis TEXT CHECK (basis IS NULL OR basis IN ('read_only', 'rule', 'mode', 'hook', 'classifier', 'person')),
  side_effect TEXT CHECK (side_effect IS NULL OR side_effect IN ('read_only', 'write', 'exec')),
  asked INTEGER NOT NULL CHECK (asked IN (0, 1)),
  PRIMARY KEY (run_id, call_id)
) WITHOUT ROWID;

CREATE TABLE facts_cursor (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  definitions_version INTEGER NOT NULL,
  after_event_id INTEGER NOT NULL
);
INSERT INTO facts_cursor (id, definitions_version, after_event_id) VALUES (1, 0, 0);

CREATE TABLE permission_reviews (
  run_id TEXT NOT NULL REFERENCES runs (id),
  call_id TEXT NOT NULL,
  label TEXT NOT NULL CHECK (label IN ('correct', 'unneeded_ask', 'missed_ask')),
  reviewed_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, call_id)
) WITHOUT ROWID;
`;

const FIDELITY_VERDICTS_MEMO = `
CREATE TABLE fidelity_verdicts (
  run_id TEXT NOT NULL REFERENCES runs (id),
  cwd TEXT NOT NULL,
  fold_version INTEGER NOT NULL,
  token TEXT NOT NULL,
  inh TEXT NOT NULL CHECK (inh IN ('none', 'stated', 'executed')),
  inh_deps TEXT NOT NULL,
  task_stated INTEGER NOT NULL CHECK (task_stated IN (0, 1)),
  stated_at INTEGER,
  executed_at INTEGER,
  own_deps TEXT NOT NULL,
  checked_through INTEGER NOT NULL,
  PRIMARY KEY (run_id, cwd, fold_version, token)
) WITHOUT ROWID;
CREATE TRIGGER fidelity_verdicts_session_delete AFTER DELETE ON sessions BEGIN
  DELETE FROM fidelity_verdicts WHERE run_id IN (SELECT id FROM runs WHERE session_id = OLD.id);
END;
`;

const GENERATION_OWNERSHIP = `
ALTER TABLE runs ADD COLUMN lease_generation INTEGER;
ALTER TABLE jobs ADD COLUMN owner_generation INTEGER;
ALTER TABLE jobs ADD COLUMN kill_requested_at INTEGER;
ALTER TABLE jobs ADD COLUMN output_path TEXT;
`;

const STORE_COMPATIBILITY = `
CREATE TABLE store_compat (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  min_reader INTEGER NOT NULL,
  min_reader_release TEXT NOT NULL
);

CREATE TABLE derived_through (
  run_id TEXT NOT NULL REFERENCES runs (id),
  derivation INTEGER NOT NULL,
  through_seq INTEGER NOT NULL,
  PRIMARY KEY (run_id, derivation)
) WITHOUT ROWID;
INSERT INTO derived_through (run_id, derivation, through_seq)
  SELECT r.id, d.derivation, r.last_seq FROM runs r, (SELECT 14 AS derivation UNION ALL SELECT 20 UNION ALL SELECT 23 UNION ALL SELECT 24) d;

DROP TRIGGER events_reject_update;
CREATE TRIGGER events_reject_update BEFORE UPDATE ON events
WHEN NOT (
  NEW.id IS OLD.id AND NEW.run_id IS OLD.run_id AND NEW.session_id IS OLD.session_id AND NEW.seq IS OLD.seq AND NEW.step IS OLD.step
  AND NEW.lease_token IS OLD.lease_token AND NEW.created_at IS OLD.created_at AND NEW.type IS OLD.type AND NEW.payload_json IS OLD.payload_json
  AND (OLD.pinned_digest IS NULL OR NEW.pinned_digest IS OLD.pinned_digest)
  AND (OLD.call_id IS NULL OR NEW.call_id IS OLD.call_id)
  AND (OLD.approval_id IS NULL OR NEW.approval_id IS OLD.approval_id)
  AND (OLD.tool_name IS NULL OR NEW.tool_name IS OLD.tool_name)
  AND (OLD.notice_code IS NULL OR NEW.notice_code IS OLD.notice_code)
  AND (OLD.model_call_json IS NULL OR NEW.model_call_json IS OLD.model_call_json)
)
BEGIN
  SELECT RAISE(ABORT, 'events are append-only: UPDATE is not allowed');
END;
`;

const APPROVALS_WITHOUT_EXPIRY = `
CREATE TABLE approvals_unbounded (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs (id),
  call_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'resolved', 'superseded', 'expired', 'withdrawn')),
  options_json TEXT NOT NULL,
  option_id TEXT,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  subject_digest TEXT,
  kind TEXT NOT NULL DEFAULT 'permission' CHECK (kind IN ('permission', 'elicitation')),
  server TEXT,
  requests_json TEXT,
  responses_json TEXT,
  CHECK ((kind = 'elicitation') = (expires_at IS NOT NULL))
);
INSERT INTO approvals_unbounded (id, run_id, call_id, status, options_json, option_id, expires_at, created_at, resolved_at, subject_digest, kind, server, requests_json, responses_json)
  SELECT id, run_id, call_id, status, options_json, option_id, CASE kind WHEN 'permission' THEN NULL ELSE expires_at END, created_at, resolved_at, subject_digest, kind, server, requests_json, responses_json
  FROM approvals ORDER BY rowid;
DROP TABLE approvals;
ALTER TABLE approvals_unbounded RENAME TO approvals;
CREATE INDEX approvals_by_expiry ON approvals (status, expires_at);
CREATE INDEX approvals_by_call ON approvals (run_id, call_id, created_at);
CREATE UNIQUE INDEX approvals_one_pending_per_call ON approvals (run_id, call_id) WHERE status = 'pending';
`;

const RUNS_STOP_REASONS_WIDENED = `
CREATE TABLE runs_widened (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions (id),
  ordinal INTEGER NOT NULL,
  idempotency_key TEXT,
  status TEXT NOT NULL CHECK (
    status IN ('QUEUED', 'RUNNING', 'WAITING_TOOL', 'WAITING_HUMAN', 'CANCELLING', 'COMPLETED', 'STOPPED', 'FAILED', 'CANCELLED')
  ),
  stop_reason TEXT CHECK (
    stop_reason IS NULL OR stop_reason IN ('max_steps', 'budget', 'max_tokens', 'timeout', 'loop', 'approval_timeout', 'refusal', 'usage_limit', 'conditions_unmet')
  ),
  version INTEGER NOT NULL,
  lease_owner TEXT,
  lease_token INTEGER NOT NULL,
  lease_expires_at INTEGER,
  available_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  failed_attempts INTEGER NOT NULL,
  cancel_requested INTEGER NOT NULL CHECK (cancel_requested IN (0, 1)),
  deadline_at INTEGER NOT NULL,
  limits_json TEXT NOT NULL,
  usage_json TEXT NOT NULL,
  step INTEGER NOT NULL,
  last_seq INTEGER NOT NULL,
  pins TEXT NOT NULL,
  error_json TEXT,
  dead_letter INTEGER NOT NULL CHECK (dead_letter IN (0, 1)),
  created_at INTEGER NOT NULL,
  request_digest TEXT,
  previous_run_id TEXT REFERENCES runs (id),
  history_mode TEXT NOT NULL DEFAULT 'fresh' CHECK (history_mode IN ('inherit', 'fresh')),
  parent_run_id TEXT REFERENCES runs (id),
  parent_call_id TEXT,
  origin TEXT NOT NULL DEFAULT 'untrusted' CHECK (origin IN ('trusted', 'untrusted')),
  cancel_origin TEXT CHECK (cancel_origin IS NULL OR cancel_origin IN ('QUEUED', 'WAITING_HUMAN', 'RUNNING', 'WAITING_TOOL')),
  UNIQUE (session_id, ordinal)
);
INSERT INTO runs_widened SELECT * FROM runs;
DROP TRIGGER fidelity_verdicts_session_delete;
DROP TABLE runs;
ALTER TABLE runs_widened RENAME TO runs;
CREATE TRIGGER fidelity_verdicts_session_delete AFTER DELETE ON sessions BEGIN
  DELETE FROM fidelity_verdicts WHERE run_id IN (SELECT id FROM runs WHERE session_id = OLD.id);
END;
CREATE UNIQUE INDEX runs_by_session_idempotency_key ON runs (session_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX runs_by_status_availability ON runs (status, available_at, created_at);
CREATE UNIQUE INDEX runs_by_parent_call ON runs (parent_run_id, parent_call_id) WHERE parent_run_id IS NOT NULL;
CREATE INDEX runs_by_parent ON runs (parent_run_id) WHERE parent_run_id IS NOT NULL;
CREATE TRIGGER runs_cancelling_has_cancel_origin_insert BEFORE INSERT ON runs WHEN NEW.status = 'CANCELLING' AND NEW.cancel_origin IS NULL BEGIN
  SELECT RAISE(ABORT, 'a CANCELLING run must have a cancel origin');
END;
CREATE TRIGGER runs_cancelling_has_cancel_origin_update BEFORE UPDATE OF status, cancel_origin ON runs WHEN NEW.status = 'CANCELLING' AND NEW.cancel_origin IS NULL BEGIN
  SELECT RAISE(ABORT, 'a CANCELLING run must have a cancel origin');
END;
`;

const SESSIONS_MODE_MANUAL = `
CREATE TABLE sessions_manual (
  id TEXT PRIMARY KEY,
  cwd TEXT NOT NULL,
  env_json TEXT NOT NULL,
  permission_mode TEXT NOT NULL CHECK (permission_mode IN ('manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions')),
  model_alias TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  bypass_allowed INTEGER NOT NULL DEFAULT 0 CHECK (bypass_allowed IN (0, 1)),
  additional_directories_json TEXT NOT NULL DEFAULT '[]',
  mcp_servers_json TEXT NOT NULL DEFAULT '{}'
);
INSERT INTO sessions_manual (rowid, id, cwd, env_json, permission_mode, model_alias, created_at, bypass_allowed, additional_directories_json, mcp_servers_json)
  SELECT rowid, id, cwd, env_json, CASE permission_mode WHEN 'default' THEN 'manual' ELSE permission_mode END, model_alias, created_at, bypass_allowed, additional_directories_json, mcp_servers_json
  FROM sessions ORDER BY rowid;
DROP TABLE sessions;
ALTER TABLE sessions_manual RENAME TO sessions;
CREATE INDEX sessions_by_cwd ON sessions (cwd, created_at);
CREATE TRIGGER search_docs_session_delete AFTER DELETE ON sessions BEGIN
  DELETE FROM search_docs WHERE session_id = OLD.id;
END;
CREATE TRIGGER fidelity_verdicts_session_delete AFTER DELETE ON sessions BEGIN
  DELETE FROM fidelity_verdicts WHERE run_id IN (SELECT id FROM runs WHERE session_id = OLD.id);
END;
`;

const RUN_INBOX = `
CREATE TABLE run_inbox (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  delivery TEXT NOT NULL CHECK (delivery IN ('steer', 'queue')),
  text TEXT NOT NULL,
  attachments TEXT NOT NULL DEFAULT '[]',
  seq INTEGER NOT NULL CHECK (seq >= 1),
  state TEXT NOT NULL CHECK (state IN ('pending', 'delivered', 'withdrawn')),
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  UNIQUE (session_id, seq),
  CHECK ((state = 'pending') = (settled_at IS NULL))
);
CREATE INDEX run_inbox_pending ON run_inbox (session_id, seq) WHERE state = 'pending';
`;

const MODEL_BY_ITS_OWN_NAME = `
ALTER TABLE sessions RENAME COLUMN model_alias TO model;
ALTER TABLE run_facts RENAME COLUMN model_alias TO model;
UPDATE facts_cursor SET definitions_version = 0, after_event_id = 0 WHERE id = 1;
`;

const UNKNOWN_EFFECT_APPROVALS_AND_RULE_VERDICTS = `
CREATE TABLE approvals_with_unknown_effect (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs (id),
  call_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'resolved', 'superseded', 'expired', 'withdrawn')),
  options_json TEXT NOT NULL,
  option_id TEXT,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  subject_digest TEXT,
  kind TEXT NOT NULL DEFAULT 'permission' CHECK (kind IN ('permission', 'elicitation', 'unknown_effect')),
  server TEXT,
  requests_json TEXT,
  responses_json TEXT,
  CHECK ((kind = 'elicitation') = (expires_at IS NOT NULL))
);
INSERT INTO approvals_with_unknown_effect (id, run_id, call_id, status, options_json, option_id, expires_at, created_at, resolved_at, subject_digest, kind, server, requests_json, responses_json)
  SELECT id, run_id, call_id, status, options_json, option_id, expires_at, created_at, resolved_at, subject_digest, kind, server, requests_json, responses_json
  FROM approvals ORDER BY rowid;
DROP TABLE approvals;
ALTER TABLE approvals_with_unknown_effect RENAME TO approvals;
CREATE INDEX approvals_by_expiry ON approvals (status, expires_at);
CREATE INDEX approvals_by_call ON approvals (run_id, call_id, created_at);
CREATE UNIQUE INDEX approvals_one_pending_per_call ON approvals (run_id, call_id) WHERE status = 'pending';
CREATE TABLE rule_verdicts (
  fingerprint TEXT PRIMARY KEY,
  verdict_json TEXT NOT NULL,
  solver_version TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`;

const RUN_INDEXED_CHARS_RECORD = `
CREATE TABLE run_indexed_chars (
  run_id TEXT PRIMARY KEY REFERENCES runs (id),
  chars INTEGER NOT NULL
) WITHOUT ROWID;

INSERT INTO run_indexed_chars (run_id, chars)
SELECT run_id, SUM(length(payload_json)) FROM events
WHERE run_id IS NOT NULL AND type IN ('user.message', 'model.responded', 'tool.call', 'tool.completed')
GROUP BY run_id;

INSERT INTO derived_through (run_id, derivation, through_seq) SELECT id, 35, last_seq FROM runs;
`;

const SEARCH_DOCUMENT_DRAFT = `
CREATE TABLE search_draft_runs (
  run_id TEXT PRIMARY KEY REFERENCES runs (id),
  task TEXT NOT NULL,
  final_text TEXT NOT NULL
);

CREATE TABLE search_draft_steps (
  run_id TEXT NOT NULL REFERENCES runs (id),
  step INTEGER NOT NULL,
  seq_from INTEGER NOT NULL,
  seq_to INTEGER NOT NULL,
  chars INTEGER NOT NULL,
  PRIMARY KEY (run_id, step)
) WITHOUT ROWID;
CREATE INDEX search_draft_steps_by_seq ON search_draft_steps (run_id, seq_from);

CREATE TABLE search_draft_parts (
  run_id TEXT NOT NULL REFERENCES runs (id),
  step INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('text', 'call', 'output')),
  body TEXT NOT NULL,
  paths_json TEXT NOT NULL,
  PRIMARY KEY (run_id, step, seq)
);

CREATE TABLE search_draft_paths (
  run_id TEXT NOT NULL REFERENCES runs (id),
  path TEXT NOT NULL,
  seq INTEGER NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (run_id, path)
) WITHOUT ROWID;

INSERT INTO derived_through (run_id, derivation, through_seq)
SELECT r.id, 36, r.last_seq FROM runs r WHERE EXISTS (SELECT 1 FROM search_docs d WHERE d.run_id = r.id AND d.level = 'run');
`;

const CHECK_EVIDENCE_CONDITION = `
CREATE TABLE memory_evidence_with_condition (
  memory_id TEXT NOT NULL REFERENCES memories (id),
  ordinal INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'commit', 'check')),
  project TEXT,
  path TEXT,
  sha256 TEXT,
  sha TEXT,
  run_id TEXT,
  call_id TEXT,
  condition_id TEXT,
  seq INTEGER,
  command TEXT,
  exit_code INTEGER,
  PRIMARY KEY (memory_id, ordinal),
  CHECK (
    kind <> 'file'
    OR (project IS NOT NULL AND path IS NOT NULL AND sha256 IS NOT NULL
      AND sha IS NULL AND run_id IS NULL AND call_id IS NULL AND condition_id IS NULL AND seq IS NULL AND command IS NULL AND exit_code IS NULL)
  ),
  CHECK (
    kind <> 'commit'
    OR (sha IS NOT NULL
      AND project IS NULL AND path IS NULL AND sha256 IS NULL AND run_id IS NULL AND call_id IS NULL AND condition_id IS NULL AND seq IS NULL AND command IS NULL AND exit_code IS NULL)
  ),
  CHECK (
    kind <> 'check'
    OR (run_id IS NOT NULL AND seq IS NOT NULL AND command IS NOT NULL AND exit_code IS NOT NULL AND (call_id IS NULL) <> (condition_id IS NULL)
      AND project IS NULL AND path IS NULL AND sha256 IS NULL AND sha IS NULL)
  )
);
INSERT INTO memory_evidence_with_condition (memory_id, ordinal, kind, project, path, sha256, sha, run_id, call_id, seq, command, exit_code)
  SELECT memory_id, ordinal, kind, project, path, sha256, sha, run_id, call_id, seq, command, exit_code FROM memory_evidence;
DROP TABLE memory_evidence;
ALTER TABLE memory_evidence_with_condition RENAME TO memory_evidence;
`;

const SESSION_SANDBOX_NETWORK = `
ALTER TABLE sessions ADD COLUMN sandbox_network TEXT CHECK (sandbox_network IS NULL OR sandbox_network IN ('deny', 'ask', 'allow'));
`;

const ISSUE_WATCH = `
CREATE TABLE issue_watch_starts (
  folder_key TEXT NOT NULL,
  reference TEXT NOT NULL,
  started_run_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (folder_key, reference)
) WITHOUT ROWID;
`;

const SESSION_FENCE_NONCE = `
ALTER TABLE sessions ADD COLUMN fence_nonce TEXT;
UPDATE sessions SET fence_nonce = lower(replace(id, '-', '')) WHERE fence_nonce IS NULL;
`;

const SESSION_PAGES_AND_QUEUED_TERMS = `
CREATE INDEX sessions_by_created ON sessions (created_at, id);
CREATE INDEX sessions_by_cwd_created ON sessions (cwd, created_at, id);
ALTER TABLE run_inbox ADD COLUMN run_terms_json TEXT;
ALTER TABLE run_inbox ADD COLUMN origin TEXT;
`;

const INHERITED_COMPACTED_RECORDED = `
SELECT 'event type: context.inherited_compacted';
`;

const INBOX_MENTION_ATTACHMENTS = `
ALTER TABLE run_inbox ADD COLUMN mention_attachments TEXT NOT NULL DEFAULT '[]';
`;

const BACKGROUND_COMMANDS_TABLE = 'jobs';

const JOB_OUTPUT_INCOMPLETE = `
ALTER TABLE ${BACKGROUND_COMMANDS_TABLE} ADD COLUMN output_incomplete INTEGER NOT NULL DEFAULT 0 CHECK (output_incomplete IN (0, 1));
`;

const IDEMPOTENCY_GROUP_NAME = `
ALTER TABLE idempotency ADD COLUMN group_name TEXT;
`;

const APPROVAL_RESOLVED_BY = `
ALTER TABLE approvals ADD COLUMN resolved_by TEXT;
`;

const SESSION_REASONING_EFFORT = `
ALTER TABLE sessions ADD COLUMN reasoning_effort TEXT;
`;

const MEMORY_JUDGEMENTS = `
CREATE TABLE memory_judgements (
  memory_id TEXT PRIMARY KEY REFERENCES memories (id),
  outcome TEXT NOT NULL CHECK (outcome IN ('kept', 'left')),
  classifier TEXT,
  verdict TEXT CHECK (verdict IS NULL OR verdict IN ('safe', 'unsafe')),
  confidence TEXT CHECK (confidence IS NULL OR confidence IN ('high', 'medium', 'low')),
  failure TEXT,
  judged_at INTEGER NOT NULL,
  shown_at INTEGER,
  closed_at INTEGER
) WITHOUT ROWID;
ALTER TABLE memories ADD COLUMN kept_by_classifier TEXT;
`;

const SESSION_OUTPUT_STYLE = `
ALTER TABLE sessions ADD COLUMN output_style TEXT;
`;

const POEM_AND_TMA_NM = `
ALTER TABLE memories ADD COLUMN authority TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE memories ADD COLUMN seal TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE memories ADD COLUMN seal_key_id TEXT;
ALTER TABLE memories ADD COLUMN seal_mac TEXT;
ALTER TABLE memories ADD COLUMN seal_prev_mac TEXT;
ALTER TABLE memories ADD COLUMN taint_reason TEXT;
ALTER TABLE memories ADD COLUMN corroborated_by_run_id TEXT;
ALTER TABLE memory_evidence ADD COLUMN ledger_seq INTEGER;
ALTER TABLE memory_evidence ADD COLUMN ledger_mac TEXT;
CREATE TABLE execution_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  entry_seq INTEGER NOT NULL,
  event_seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  seal TEXT NOT NULL CHECK (seal IN ('sealed', 'unsealed')),
  key_id TEXT,
  prev_mac TEXT,
  mac TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (run_id, entry_seq)
);
CREATE INDEX execution_ledger_by_run ON execution_ledger (run_id, entry_seq);
CREATE TABLE memory_authority_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  memory_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  from_authority TEXT,
  to_authority TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT,
  run_id TEXT,
  seal TEXT NOT NULL CHECK (seal IN ('sealed', 'unsealed')),
  key_id TEXT,
  prev_mac TEXT,
  mac TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (memory_id, ordinal)
);
CREATE INDEX memory_authority_events_by_memory ON memory_authority_events (memory_id, ordinal);
`;

const EVENT_SHOWN_FLAG = `
ALTER TABLE events ADD COLUMN shown INTEGER;
UPDATE events SET shown = 1 WHERE type = 'tool.permission.requested' AND json_extract(payload_json, '$.shown') IS NOT NULL;
`;

const RETENTION_SWEEPS = `
CREATE TABLE retention_sweeps (
  session_id TEXT PRIMARY KEY,
  run_ids_json TEXT NOT NULL,
  cutoff_ms INTEGER NOT NULL,
  started_at INTEGER NOT NULL
) WITHOUT ROWID;
DROP TRIGGER events_reject_delete;
CREATE TRIGGER events_reject_delete BEFORE DELETE ON events
WHEN NOT EXISTS (SELECT 1 FROM retention_sweeps WHERE session_id = OLD.session_id) BEGIN
  SELECT RAISE(ABORT, 'events are append-only: DELETE is not allowed');
END;
DROP TRIGGER search_docs_session_delete;
DROP TRIGGER fidelity_verdicts_session_delete;
`;

const STORED_SETS_RECORDED = `
SELECT 'event type: user_shell; inbox delivery: steer, queue; inbox state: pending, delivered, withdrawn';
`;

const MODEL_BY_ITS_OWN_NAME_MIGRATION: Migration = {
  version: 33,
  name: 'call the model of a session and of a run by its own name',
  sql: MODEL_BY_ITS_OWN_NAME,
};

const RUN_FACTS_MONEY_AND_MANDATE = `
ALTER TABLE run_facts ADD COLUMN cost_nano INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN max_cost_nano INTEGER;
ALTER TABLE run_facts ADD COLUMN mandate INTEGER NOT NULL DEFAULT 0 CHECK (mandate IN (0, 1));
ALTER TABLE run_facts ADD COLUMN held INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN held_resolved INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN mandate_denied INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN quiescent INTEGER NOT NULL DEFAULT 0 CHECK (quiescent IN (0, 1));
`;

const RUN_FACTS_VERIFICATION = `
ALTER TABLE run_facts ADD COLUMN mutated INTEGER NOT NULL DEFAULT 0 CHECK (mutated IN (0, 1));
ALTER TABLE run_facts ADD COLUMN owed INTEGER NOT NULL DEFAULT 0 CHECK (owed IN (0, 1));
ALTER TABLE run_facts ADD COLUMN verification_rounds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN first_round_passed INTEGER CHECK (first_round_passed IN (0, 1));
ALTER TABLE run_facts ADD COLUMN failed_rounds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN check_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN fix_round_tokens INTEGER NOT NULL DEFAULT 0;
`;

const RUN_FACTS_PERMISSIONS_AND_HOLDS = `
ALTER TABLE run_facts ADD COLUMN answers_allow_once INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN answers_allow_always INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN answers_reject_once INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN answers_reject_always INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN denials_sandbox INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN denials_rule INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN denials_mode INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN denials_setting INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN denials_hook INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN denials_mandate INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN denials_superseded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN denials_held INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN hold_latency_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN hold_model_steps INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_facts ADD COLUMN hold_tool_calls INTEGER NOT NULL DEFAULT 0;
`;

const MEMORY_ROWS_WITHOUT_DELETE_RULES = `
DROP TRIGGER memories_index_delete;
DROP TRIGGER memories_replacements_insert;
DROP TRIGGER memories_replacements_update;

CREATE TABLE memory_replacements_kept (
  replaced_id TEXT NOT NULL,
  successor_id TEXT NOT NULL REFERENCES memories (id),
  PRIMARY KEY (replaced_id, successor_id)
) WITHOUT ROWID;
INSERT INTO memory_replacements_kept (replaced_id, successor_id) SELECT replaced_id, successor_id FROM memory_replacements;
DROP TABLE memory_replacements;
ALTER TABLE memory_replacements_kept RENAME TO memory_replacements;
CREATE INDEX memory_replacements_by_successor ON memory_replacements (successor_id);
CREATE TRIGGER memories_replacements_insert AFTER INSERT ON memories BEGIN
  INSERT OR IGNORE INTO memory_replacements (replaced_id, successor_id) SELECT value, NEW.id FROM json_each(NEW.supersedes_json);
END;
CREATE TRIGGER memories_replacements_update AFTER UPDATE OF supersedes_json ON memories BEGIN
  DELETE FROM memory_replacements WHERE successor_id = OLD.id;
  INSERT OR IGNORE INTO memory_replacements (replaced_id, successor_id) SELECT value, NEW.id FROM json_each(NEW.supersedes_json);
END;

CREATE TABLE memory_evidence_kept (
  memory_id TEXT NOT NULL REFERENCES memories (id),
  ordinal INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'commit', 'check')),
  project TEXT,
  path TEXT,
  sha256 TEXT,
  sha TEXT,
  run_id TEXT,
  call_id TEXT,
  seq INTEGER,
  command TEXT,
  exit_code INTEGER,
  PRIMARY KEY (memory_id, ordinal),
  CHECK (
    kind <> 'file'
    OR (project IS NOT NULL AND path IS NOT NULL AND sha256 IS NOT NULL
      AND sha IS NULL AND run_id IS NULL AND call_id IS NULL AND seq IS NULL AND command IS NULL AND exit_code IS NULL)
  ),
  CHECK (
    kind <> 'commit'
    OR (sha IS NOT NULL
      AND project IS NULL AND path IS NULL AND sha256 IS NULL AND run_id IS NULL AND call_id IS NULL AND seq IS NULL AND command IS NULL AND exit_code IS NULL)
  ),
  CHECK (
    kind <> 'check'
    OR (run_id IS NOT NULL AND call_id IS NOT NULL AND seq IS NOT NULL AND command IS NOT NULL AND exit_code IS NOT NULL
      AND project IS NULL AND path IS NULL AND sha256 IS NULL AND sha IS NULL)
  )
);
INSERT INTO memory_evidence_kept (memory_id, ordinal, kind, project, path, sha256, sha, run_id, call_id, seq, command, exit_code)
  SELECT memory_id, ordinal, kind, project, path, sha256, sha, run_id, call_id, seq, command, exit_code FROM memory_evidence;
DROP TABLE memory_evidence;
ALTER TABLE memory_evidence_kept RENAME TO memory_evidence;
`;

const RECONCILED_CALL_IDS = `
UPDATE events SET call_id = json_extract(payload_json, '$.callId') WHERE type = 'tool.reconciled' AND call_id IS NULL;
`;

const GENERATION_STARTS = `
CREATE TABLE generation_starts (
  generation INTEGER PRIMARY KEY
);
`;

const EVENT_IDS = `
CREATE TABLE event_id_series (
  series TEXT PRIMARY KEY CHECK (series = 'event'),
  last_id TEXT NOT NULL
) WITHOUT ROWID;
ALTER TABLE hook_rows ADD COLUMN event_id TEXT;
ALTER TABLE hook_occurrences ADD COLUMN event_id TEXT;
`;

const SUGGESTION_CHARGE_RECORDED = `
SELECT 'charge purpose: suggestion';
`;

const TOOL_UNCLASSIFIED_RECORDED = `
SELECT 'run event type: tool.unclassified';
`;

const WARNING_STATE_INDEXES = `
CREATE INDEX events_warning_states ON events (session_id, id) WHERE type = 'warnings.state';
CREATE INDEX events_notices ON events (session_id, id) WHERE type = 'notice';
`;

const AGENT_CONVERSATION_RECORDED = `
SELECT 'event types: agent.tool.call, agent.tool.started, agent.tool.updated, agent.tool.completed, agent.state, agent.session';
`;

const AGENT_SESSION_CHOICES = `
ALTER TABLE sessions ADD COLUMN agent_mode TEXT;
CREATE INDEX events_agent_states ON events (id) WHERE type = 'agent.state';
CREATE INDEX events_agent_states_by_session ON events (session_id, id) WHERE type = 'agent.state';
CREATE INDEX events_agent_sessions ON events (session_id, id) WHERE type = 'agent.session';
`;

const SESSION_MESSAGING = `
ALTER TABLE sessions ADD COLUMN name TEXT;
ALTER TABLE sessions ADD COLUMN inbound_policy TEXT CHECK (inbound_policy IS NULL OR inbound_policy IN ('auto', 'accept', 'hold', 'refuse'));
ALTER TABLE run_inbox ADD COLUMN peer_sender_json TEXT;
CREATE TABLE peer_messages (
  id TEXT PRIMARY KEY,
  from_session_id TEXT,
  from_name TEXT,
  from_cwd TEXT NOT NULL,
  from_run_id TEXT,
  to_session_id TEXT NOT NULL REFERENCES sessions (id),
  delivery TEXT NOT NULL CHECK (delivery IN ('steer', 'queue')),
  text TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('held', 'delivered', 'rejected', 'expired')),
  tainted INTEGER NOT NULL CHECK (tainted IN (0, 1)),
  trusted INTEGER NOT NULL CHECK (trusted IN (0, 1)),
  reason TEXT,
  created_at INTEGER NOT NULL,
  settled_at INTEGER
);
CREATE INDEX peer_messages_by_recipient ON peer_messages (to_session_id, state, created_at);
CREATE INDEX peer_messages_by_sender_run ON peer_messages (from_run_id);
`;

const CLIENT_RECORDS_AND_HOOK_HOST = `
ALTER TABLE sessions ADD COLUMN start_announced INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN client_id TEXT;
ALTER TABLE run_inbox ADD COLUMN client_id TEXT;
ALTER TABLE approvals ADD COLUMN human_only INTEGER NOT NULL DEFAULT 0;
ALTER TABLE approvals ADD COLUMN resolution_message TEXT;
CREATE TABLE id_series (
  series TEXT PRIMARY KEY CHECK (series IN ('client', 'run')),
  last_id TEXT NOT NULL
) WITHOUT ROWID;
INSERT INTO id_series (series, last_id)
  SELECT 'run', MAX(id) FROM runs WHERE id GLOB '????????-????-7???-????-????????????' AND NOT id GLOB '*[^0-9a-f-]*'
  HAVING COUNT(*) > 0;
CREATE TABLE client_records (
  client_id TEXT PRIMARY KEY,
  session_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('tui', 'print', 'acp', 'command')),
  source TEXT NOT NULL CHECK (source IN ('startup', 'resume', 'clear', 'command')),
  follows INTEGER NOT NULL CHECK (follows IN (0, 1)),
  values_json TEXT,
  pid INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'awaiting', 'closed')),
  holder INTEGER,
  moving INTEGER NOT NULL CHECK (moving IN (0, 1)),
  awaiting_since INTEGER,
  last_act INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX client_records_by_session ON client_records (session_id, state);
CREATE INDEX client_records_by_holder ON client_records (holder, state);
CREATE TABLE hook_occurrences (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  event TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  run_id TEXT NOT NULL,
  subject_run_id TEXT NOT NULL,
  client_id TEXT,
  client_state TEXT CHECK (client_state IS NULL OR client_state IN ('open', 'awaiting', 'closed')),
  client_pid INTEGER,
  client_started_at TEXT,
  values_json TEXT,
  reached INTEGER NOT NULL CHECK (reached IN (0, 1)),
  queue_dropped INTEGER NOT NULL CHECK (queue_dropped IN (0, 1)),
  created_at INTEGER NOT NULL,
  UNIQUE (session_id, seq)
) WITHOUT ROWID;
CREATE INDEX hook_occurrences_unreached ON hook_occurrences (reached, session_id, seq);
CREATE INDEX hook_occurrences_by_subject ON hook_occurrences (subject_run_id, event);
CREATE TABLE hook_rows (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  position INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('queue', 'event', 'permission', 'wake')),
  event TEXT NOT NULL,
  command TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  run_id TEXT,
  client_id TEXT,
  approval_id TEXT,
  timeout INTEGER,
  hosts_json TEXT,
  keep_env_json TEXT,
  cwd TEXT NOT NULL,
  permission_mode TEXT NOT NULL,
  client_state TEXT CHECK (client_state IS NULL OR client_state IN ('open', 'awaiting', 'closed')),
  client_pid INTEGER,
  client_started_at TEXT,
  values_json TEXT,
  occurrence_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('waiting', 'running', 'done', 'dropped')),
  generation INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (session_id, seq, position)
) WITHOUT ROWID;
CREATE INDEX hook_rows_unfinished ON hook_rows (status, session_id, seq, position);
CREATE INDEX hook_rows_by_client ON hook_rows (client_id, status);
CREATE INDEX hook_rows_by_approval ON hook_rows (approval_id, kind, status);
CREATE INDEX hook_rows_by_occurrence ON hook_rows (occurrence_id, status);
CREATE INDEX hook_rows_by_generation ON hook_rows (generation, status);
CREATE TABLE hook_queue_warnings (
  session_id TEXT NOT NULL,
  run_id TEXT,
  client_id TEXT,
  CHECK ((run_id IS NULL) <> (client_id IS NULL))
);
CREATE UNIQUE INDEX hook_queue_warnings_by_run ON hook_queue_warnings (run_id) WHERE run_id IS NOT NULL;
CREATE UNIQUE INDEX hook_queue_warnings_by_client ON hook_queue_warnings (client_id) WHERE client_id IS NOT NULL;
CREATE TABLE held_start_outcomes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  context TEXT,
  halt_reason TEXT,
  execution_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX held_start_outcomes_by_session ON held_start_outcomes (session_id, client_id, id);
CREATE TABLE hook_event_writes (
  run_id TEXT NOT NULL,
  event TEXT NOT NULL,
  key TEXT NOT NULL,
  PRIMARY KEY (run_id, event, key)
) WITHOUT ROWID;
CREATE TABLE pending_contexts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  event TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX pending_contexts_by_session ON pending_contexts (session_id, id);
CREATE TABLE warned_servers (
  session_id TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (session_id, name)
) WITHOUT ROWID;
`;

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'initial schema', sql: INITIAL_SCHEMA },
  { version: 2, name: 'allow a new approval once the previous one for the call is resolved or superseded, and bind approvals to a subject digest', sql: RENEWABLE_APPROVALS },
  {
    version: 3,
    name: 'allow session-scoped events, add the expired and withdrawn approval statuses, record the request digest and previous run, and mark sessions that may use bypass',
    sql: SESSION_SCOPED_EVENTS_AND_APPROVAL_LIFECYCLE,
  },
  { version: 4, name: 'snapshot the additional directories of a session', sql: SESSION_ADDITIONAL_DIRECTORIES },
  { version: 5, name: 'record whether a run inherits the history of its predecessor', sql: RUN_HISTORY_MODE },
  { version: 6, name: 'store long-term memories with their scope, source and use times', sql: LONG_TERM_MEMORIES },
  { version: 7, name: 'let an approval carry an MCP elicitation and its answers', sql: ELICITATION_APPROVALS },
  { version: 8, name: 'link subagent runs to the run and tool call that spawned them, and record background jobs', sql: SUBAGENT_RUNS_AND_BACKGROUND_JOBS },
  { version: 9, name: 'let a session carry the MCP servers its client passed', sql: SESSION_MCP_SERVERS },
  { version: 10, name: 'record whether a memory was saved in a trusted folder', sql: MEMORY_TRUST_ORIGIN },
  { version: 11, name: 'remember which call last read a job and where its read began, so a replayed read returns the same bytes', sql: JOB_READ_REPLAY },
  { version: 12, name: 'record the lease token under which an idempotency record was begun or adopted', sql: IDEMPOTENCY_LEASE_TOKEN },
  {
    version: 13,
    name: 'add governing facts, memory evidence and lifecycle, the hierarchical search index, reflection jobs and compaction guidelines',
    sql: EVIDENCE_BASED_CONTEXT,
  },
  { version: 14, name: 'copy the pinned-layer digest of a recorded model request into a column, so a terminal can find the distinct layers without reading the bodies', sql: EVENT_PINNED_DIGEST },
  { version: 15, name: 'record the candidates a reflection dropped and why', sql: REFLECTION_DROPPED_CANDIDATES },
  { version: 16, name: 'record the cache, cost and timing of a context charge', sql: CONTEXT_CHARGE_DETAIL },
  { version: 17, name: 'index the model switches of a session, so a resume reads them without scanning the events of the session', sql: MODEL_CHANGE_INDEX },
  { version: 18, name: 'record, for each run written before the offered-names record, the tool names it offered, derived once from its pinned deferred set and its recorded requests', sql: TOOL_OFFERED_RECORD },
  { version: 19, name: 'record the status a cancelled run had when it became CANCELLING, so a run that never ran is finished by the sweeper and not claimed', sql: RUN_CANCEL_ORIGIN },
  {
    version: 20,
    name: 'write the facts readers need at append: call, approval and tool-name columns, the model-call detail, notice codes, the final text, the in-flight request and the started calls of a run, and the meter of a session; derived once for runs written before',
    sql: APPEND_TIME_RECORDS,
  },
  { version: 21, name: 'index the events of a run by type and seq, so every read of a run\'s events of some types seeks to the matches without stepping over the others', sql: TYPED_READ_INDEX },
  {
    version: 22,
    name: 'record each evidence check of a memory as an append-only finding indexed by its newest value, rename the last-used time to the time a person kept the note, order recall by an index, and refuse to delete a memory row',
    sql: MEMORY_RECORD_OF_FINDINGS,
  },
  {
    version: 23,
    name: 'record the locations the tool calls of a session declared, once per path and in the order first seen, derived once for sessions written before',
    sql: SESSION_TOUCHED_RECORD,
  },
  {
    version: 24,
    name: 'record the targets that answered each run in run_answerers, once per target, from the target of every paid answer; derived once for runs written before by pairing each response with its meter observation, and unknown where no pairing is exact',
    sql: RUN_ANSWERERS_RECORD,
  },
  {
    version: 25,
    name: 'record the reliability facts of each terminal run as columns, its recovery episodes, the cursor of the sweeper that computes them, and the labels of reviewed permission decisions',
    sql: RUN_FACTS_RECORD,
  },
  { version: 26, name: 'memoise the attestation verdicts of the summary fidelity check per run, cwd, fold version and token', sql: FIDELITY_VERDICTS_MEMO },
  { version: 27, name: 'let an approval wait for its answer with no expiry of its own, keeping the expiry of a request for input', sql: APPROVALS_WITHOUT_EXPIRY },
  {
    version: 28,
    name: 'let a previous release run beside this one: a reader floor in store_compat, a watermark per run and derivation of the records filled at append, and an events trigger that lets only an empty derived column be filled',
    sql: STORE_COMPATIBILITY,
  },
  {
    version: 29,
    name: 'widen the runs.stop_reason CHECK list to every stop reason, usage_limit and conditions_unmet included, by rebuilding runs with its indexes and triggers and re-creating the sessions trigger that reads runs',
    sql: RUNS_STOP_REASONS_WIDENED,
    rebuildsReferencedTable: true,
  },
  {
    version: 30,
    name: 'record the generation that holds a run lease, and for a background job the generation that owns it, the time a kill was requested and the file its owner writes the output to',
    sql: GENERATION_OWNERSHIP,
  },
  {
    version: 31,
    name: "name the asking mode manual: rebuild sessions with a permission_mode CHECK list that holds 'manual' in place of 'default', rewrite each stored 'default' to 'manual', and re-create the index and the two triggers of sessions",
    sql: SESSIONS_MODE_MANUAL,
    rebuildsReferencedTable: true,
  },
  {
    version: 32,
    name: 'hold the messages typed while a run works in run_inbox, each to steer the run or queued as the next run, pending until delivered or withdrawn',
    sql: RUN_INBOX,
  },
  MODEL_BY_ITS_OWN_NAME_MIGRATION,
  {
    version: 34,
    name: 'let an approval ask a person about a tool call whose effect is unknown, by rebuilding approvals with the kind unknown_effect in its CHECK list, and store the verdict of a rule set under the fingerprint of its input in rule_verdicts',
    sql: UNKNOWN_EFFECT_APPROVALS_AND_RULE_VERDICTS,
  },
  {
    version: 35,
    name: 'add up, per run, the characters of the events the history index reads, at append and once for the runs written before, so the indexing batch reads one number and scans no payload to learn the size of a run',
    sql: RUN_INDEXED_CHARS_RECORD,
  },
  {
    version: 36,
    name: 'keep the search document of a run as it is written: the task, the last answer, the touched paths and the parts of each step, added one appended event at a time and consumed when the run is indexed; a run already indexed is current, and a run not yet indexed is brought up by the paged repair',
    sql: SEARCH_DOCUMENT_DRAFT,
  },
  {
    version: 37,
    name: 'record when an idempotency record was authorised, so a recovery can tell an effect that never started from one that may have, and hold what an admitted model request of a run reserves of the budget of its run tree, in tokens and in nano-USD',
    sql: AUTHORISED_MARK_AND_BUDGET_RESERVATIONS,
  },
  {
    version: 38,
    name: 'record in the facts of a run the money its tree spent, its money limit, and for a run under a mandate its held calls, the holds a person resolved, its denials outside the mandate and whether it waited for a person',
    sql: RUN_FACTS_MONEY_AND_MANDATE,
  },
  {
    version: 39,
    name: 'remove what served the delete of a memory, which the database refuses: the trigger that cleared its index row and the cascades of memory_replacements and memory_evidence, by rebuilding the two tables with every row kept',
    sql: MEMORY_ROWS_WITHOUT_DELETE_RULES,
  },
  {
    version: 40,
    name: 'record that this build writes the session event type user_shell and the deliveries and states of the inbox, so that a build without this migration reads them with tolerance: no table changes',
    sql: STORED_SETS_RECORDED,
  },
  {
    version: 41,
    name: 'record the condition of a check in the evidence of a memory in condition_id, by rebuilding memory_evidence with every row kept: a row written before keeps the model call it named in call_id, and a check row holds exactly one of the two',
    sql: CHECK_EVIDENCE_CONDITION,
  },
  {
    version: 42,
    name: 'read the sessions a page at a time through an index in the order of the page, and keep with a waiting message the terms and the origin of the run it starts, so a queued run takes them from the request that queued it and never from the run that ended',
    sql: SESSION_PAGES_AND_QUEUED_TERMS,
  },
  {
    version: 43,
    name: 'keep with a session the network of a sandboxed command the command line gave (deny, ask or allow), which wins over the user setting; a session without one leaves it to the user setting',
    sql: SESSION_SANDBOX_NETWORK,
  },
  {
    version: 44,
    name: 'record the call id of every tool.reconciled event in the call_id column of its row, so the reconciliation of a call is found through the index of call ids and not by reading the JSON of every reconciliation of the run',
    sql: RECONCILED_CALL_IDS,
  },
  {
    version: 45,
    name: 'record in the facts of a run whether it mutated the work tree, whether it owed a completion condition, and its verification rounds: how many ran, whether the first passed, how many failed, the time its checks took and the tokens of the rounds that fixed a failed check',
    sql: RUN_FACTS_VERIFICATION,
  },
  {
    version: 46,
    name: 'record in the facts of a run the answer kinds of its asks, its denials by source, and for a run under a mandate the time a person took to resolve its holds and the model steps and tool calls completed while a call was held',
    sql: RUN_FACTS_PERMISSIONS_AND_HOLDS,
  },
  {
    version: 47,
    name: 'keep with every session the boundary that fences the untrusted text of its prompts, drawn once when the session is created; a session created before keeps the hex digits of its id as its boundary',
    sql: SESSION_FENCE_NONCE,
  },
  {
    version: 48,
    name: 'record for every folder the issues the issue watch has started, one row per issue reference written before its run starts, so a restart never starts an issue twice; and mark the build that writes the run event of a request for a compaction, which a compaction run writes first, so that a build without this migration reads it with tolerance',
    sql: ISSUE_WATCH,
  },
  {
    version: 49,
    name: 'record that this build writes the run event type context.inherited_compacted, which a run writes once before its first model request when it inherits the summary of a compaction it did not do itself, so that a build without this migration reads it with tolerance: no table changes',
    sql: INHERITED_COMPACTED_RECORDED,
  },
  {
    version: 50,
    name: 'let retention delete the rows of an expired session closure: record each session being deleted in retention_sweeps with its run ids until every store has let them go, allow a delete of events only for a session recorded there, and drop the two delete triggers of sessions, whose tables the retention registry deletes from',
    sql: RETENTION_SWEEPS,
  },
  {
    version: 51,
    name: 'keep with a waiting message the files it names with @ that the runtime attached when it was added, so the message carries them into the run as a run request does',
    sql: INBOX_MENTION_ATTACHMENTS,
  },
  {
    version: 52,
    name: 'keep on the row of a command run in the background whether the output read after the command ended stopped before the output ended, so its view says so; a row finished before keeps 0',
    sql: JOB_OUTPUT_INCOMPLETE,
  },
  {
    version: 53,
    name: 'keep on an idempotency record the name of the process group its command attached, so a recovery reads the group the same way for a tool as for a background job',
    sql: IDEMPOTENCY_GROUP_NAME,
  },
  {
    version: 54,
    name: 'keep on each permission request row whether the request carries the content it shows, so the pending requests are read from the column and no payload is decoded',
    sql: EVENT_SHOWN_FLAG,
  },
  {
    version: 55,
    name: 'keep on a resolved approval the surface whose client answered it (the command line, the terminal UI or an ACP client), so every surface can say who answered; a row resolved before keeps NULL, read as not recorded',
    sql: APPROVAL_RESOLVED_BY,
  },
  {
    version: 56,
    name: 'keep on a session the reasoning effort chosen for it, which its runs send to a model that declares a reasoning control; a session made before keeps NULL, read as no effort chosen',
    sql: SESSION_REASONING_EFFORT,
  },
  {
    version: 57,
    name: 'keep on a session the output style chosen for it, which its runs apply to the system prompt Edit Policy; a session made before keeps NULL, read as no session override',
    sql: SESSION_OUTPUT_STYLE,
  },
  {
    version: 58,
    name: 'record what auto mode judged of a memory candidate in memory_judgements, one row per memory with the time a terminal showed it and the time a person closed it, and keep on a memory the classifier that kept it; and record that this build writes the session event type memory.judged and the charge purpose memory_classifier, so that a build without this migration reads them with tolerance',
    sql: MEMORY_JUDGEMENTS,
  },
  {
    version: 59,
    name: 'record execution ledger entries in execution_ledger, memory authority transitions in memory_authority_events, and write-time authority and HMAC seal columns on memories and memory_evidence',
    sql: POEM_AND_TMA_NM,
  },
  {
    version: 60,
    name: 'add session name and inbound policy, inbox peer_sender_json, peer_messages table, and record the session event types peer.message.held, peer.message.resolved and session.updated',
    sql: SESSION_MESSAGING,
  },
  {
    version: 61,
    name: 'keep the records of the clients of a session with their declared values, the two series of client and root run ids, the hook commands the hook host runs with the copy of the values of their event, the run-end occurrences, the held SessionStart outcomes and pending context of a session, whether its start was announced, the clients of runs and waiting messages, and whether only a person may answer an approval and the message of its answer; and record the run event type tool.permission.hooks_ended and the session event types hook.completed and notice, so that a build without this migration reads them with tolerance',
    sql: CLIENT_RECORDS_AND_HOOK_HOST,
  },
  {
    version: 62,
    name: 'record that this build writes the charge purpose suggestion, which a session writes when it asks the model for the next line the person will type after a run ends, so that a build without this migration reads it with tolerance: no table changes',
    sql: SUGGESTION_CHARGE_RECORDED,
  },
  {
    version: 63,
    name: 'keep the third series of the home, the event ids, in its own table, and give the hook rows and the run-end occurrences the event id of their firing; a row or occurrence written before keeps NULL and is run with no event id',
    sql: EVENT_IDS,
  },
  {
    version: 64,
    name: 'record the generations whose start was handled, so that a later process of a generation already started is not taken for a daemon start and drops no waiting async hook',
    sql: GENERATION_STARTS,
  },
  {
    version: 65,
    name: 'record the run event type tool.unclassified, which a run writes after the tool.call of a tool whose effect on the workspace the product cannot classify, so that a build without this migration reads it with tolerance: no table changes',
    sql: TOOL_UNCLASSIFIED_RECORDED,
  },
  {
    version: 66,
    name: 'index the warnings.state and notice events of a session, so the warning state of a screen is folded without scanning the events of the session; and record the session event type warnings.state, which a session writes when its screen begins and when a writer shows a warning of the session, so that a build without this migration reads it with tolerance',
    sql: WARNING_STATE_INDEXES,
  },
  {
    version: 67,
    name: "record the event types of a session an agent program runs: the run event types agent.tool.call, agent.tool.started, agent.tool.updated, agent.tool.completed, which a run writes for the agent's own tool calls, kinds of their own so that a build without this migration leaves them out of its fold and never takes them for calls it should run, and the session event types agent.state, agent.session, which a session writes for the state and the session the agent reports, so that a build without this migration reads them with tolerance: no table changes",
    sql: AGENT_CONVERSATION_RECORDED,
  },
  {
    version: 68,
    name: "keep on a session the mode of an agent program chosen for it while the program did not run, which is sent before the next prompt and cleared once the program reports that mode (a session made before keeps NULL, read as no mode chosen); index the agent.state and agent.session events, so the window an agent last reported for its plan is read without scanning the events",
    sql: AGENT_SESSION_CHOICES,
  },
];
