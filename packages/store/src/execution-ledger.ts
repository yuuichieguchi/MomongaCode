import type { DatabaseSync } from 'node:sqlite';
import { canonicalJson, computeChainMac, immediateTx, joinedTx, parseOutsideJson, readTx, sha256Hex, verifyChainMac } from '@momonga/foundation';
import type { Clock, ProvenanceKeyProvider, ProvenanceKeyStatus } from '@momonga/foundation';
import type { LedgerEntryKind, LedgerVerificationStatus, TraceLedgerVerificationFinding, TraceLedgerVerificationReport } from '@momonga/protocol';
import { readerFor } from './rows.ts';
import type { Row } from './rows.ts';

export type LedgerAppendInput = {
  eventSeq: number;
  kind: LedgerEntryKind;
  payload: Record<string, unknown>;
};

export type LedgerAppendResult = {
  entrySeq: number;
  mac: string | null;
  seal: 'sealed' | 'unsealed';
};

export type ExecutionLedgerEntry = {
  runId: string;
  entrySeq: number;
  eventSeq: number;
  kind: string;
  payloadJson: string;
  payloadSha256: string;
  seal: 'sealed' | 'unsealed';
  keyId: string | null;
  prevMac: string | null;
  mac: string | null;
  createdAt: number;
};

export type VerifiedLedgerCheck = {
  conditionId: string;
  command: string;
  exitCode: number | undefined;
  outcome: string;
  screenshotSha256?: string;
  eventSeq: number;
  mutationSeq: number;
  ledgerSeq: number;
  ledgerMac: string | null;
};

export type VerifiedLedgerChecksResult = {
  ok: boolean;
  status: LedgerVerificationStatus;
  entries: number;
  tailMac: string | null;
  findings: readonly TraceLedgerVerificationFinding[];
  lastMutationSeq: number;
  checks: readonly VerifiedLedgerCheck[];
};

export type ExecutionLedgerStore = {
  append(runId: string, input: LedgerAppendInput): Promise<LedgerAppendResult>;
  appendSync(runId: string, input: LedgerAppendInput): LedgerAppendResult;
  entriesOf(runId: string): ExecutionLedgerEntry[];
  verifyRun(runId: string, signal?: AbortSignal): Promise<TraceLedgerVerificationReport>;
  verifiedChecksAfterLastMutation(runId: string, signal?: AbortSignal): Promise<VerifiedLedgerChecksResult>;
};

const CROSS_CHECKED_TYPES: readonly LedgerEntryKind[] = ['verification.completed', 'tool.completed', 'tool.reconciled'];

const ledgerCanonicalPayload = (runId: string, entrySeq: number, eventSeq: number, kind: string, payloadSha256: string): string =>
  canonicalJson({ runId, entrySeq, eventSeq, kind, payloadSha256 });

const parsedPayloadOf = (payloadJson: string): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = parseOutsideJson(payloadJson);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

const mutatesFromPayload = (kind: string, payload: Record<string, unknown>): boolean => {
  if (kind !== 'tool.completed' && kind !== 'tool.reconciled') return false;
  if (typeof payload['mutates'] === 'boolean') return payload['mutates'];
  if (kind === 'tool.reconciled') return payload['outcome'] === 'already_applied' || payload['outcome'] === 'unknown';
  return payload['mutated'] === true || payload['workspaceUnchanged'] === false;
};

export const createExecutionLedgerStore = (db: DatabaseSync, clock: Clock, keyProvider: ProvenanceKeyProvider): ExecutionLedgerStore => {
  const tailOfRun = db.prepare('SELECT entry_seq, mac, seal FROM execution_ledger WHERE run_id = :runId ORDER BY entry_seq DESC LIMIT 1');
  const existingEntry = db.prepare(
    'SELECT entry_seq, mac, seal FROM execution_ledger WHERE run_id = :runId AND event_seq = :eventSeq AND kind = :kind',
  );
  const insertEntry = db.prepare(
    `INSERT INTO execution_ledger (run_id, entry_seq, event_seq, kind, payload_json, payload_sha256, seal, key_id, prev_mac, mac, created_at)
     VALUES (:runId, :entrySeq, :eventSeq, :kind, :payloadJson, :payloadSha256, :seal, :keyId, :prevMac, :mac, :createdAt)`,
  );
  const byRun = db.prepare('SELECT * FROM execution_ledger WHERE run_id = :runId ORDER BY entry_seq ASC');
  const eventsOfRun = db.prepare("SELECT seq, type FROM events WHERE run_id = :runId AND type IN ('verification.completed', 'tool.completed', 'tool.reconciled')");

  const decodeEntry = (row: Row, runId: string): ExecutionLedgerEntry => {
    const reader = readerFor('execution_ledger', runId, row);
    const seal = reader.string('seal');
    if (seal !== 'sealed' && seal !== 'unsealed') {
      throw new Error(`execution_ledger row for run ${runId} has invalid seal ${JSON.stringify(seal)}`);
    }
    return {
      runId: reader.string('run_id'),
      entrySeq: reader.number('entry_seq'),
      eventSeq: reader.number('event_seq'),
      kind: reader.string('kind'),
      payloadJson: reader.string('payload_json'),
      payloadSha256: reader.string('payload_sha256'),
      seal,
      keyId: reader.nullableString('key_id'),
      prevMac: reader.nullableString('prev_mac'),
      mac: reader.nullableString('mac'),
      createdAt: reader.number('created_at'),
    };
  };

  const entriesOf = (runId: string): ExecutionLedgerEntry[] => readTx(db, () => byRun.all({ runId }).map((row) => decodeEntry(row, runId)));

  const insertLedgerRow = (runId: string, input: LedgerAppendInput, keyStatus: ProvenanceKeyStatus): LedgerAppendResult => {
    const existing = existingEntry.get({ runId, eventSeq: input.eventSeq, kind: input.kind });
    if (existing !== undefined) {
      const reader = readerFor('execution_ledger', runId, existing);
      return {
        entrySeq: reader.number('entry_seq'),
        mac: reader.nullableString('mac'),
        seal: reader.string('seal') === 'sealed' ? 'sealed' : 'unsealed',
      };
    }
    const tail = tailOfRun.get({ runId });
    const prevSeq = tail === undefined ? 0 : readerFor('execution_ledger', runId, tail).number('entry_seq');
    const prevMac = tail === undefined ? null : readerFor('execution_ledger', runId, tail).nullableString('mac');
    const entrySeq = prevSeq + 1;
    const payloadJson = canonicalJson(input.payload);
    const payloadSha256 = sha256Hex(payloadJson);
    const canonical = ledgerCanonicalPayload(runId, entrySeq, input.eventSeq, input.kind, payloadSha256);

    const sealed = keyStatus.kind === 'ready';
    const seal: 'sealed' | 'unsealed' = sealed ? 'sealed' : 'unsealed';
    const keyId = sealed ? keyStatus.keyId : null;
    const mac = sealed ? computeChainMac(keyStatus.ledgerKey, prevMac, canonical) : null;

    insertEntry.run({
      runId,
      entrySeq,
      eventSeq: input.eventSeq,
      kind: input.kind,
      payloadJson,
      payloadSha256,
      seal,
      keyId,
      prevMac,
      mac,
      createdAt: clock.now(),
    });
    return { entrySeq, mac, seal };
  };

  const appendSync = (runId: string, input: LedgerAppendInput): LedgerAppendResult => {
    const keyStatus = keyProvider.peek() ?? { kind: 'unsealed', reason: 'provenance key not warmed' };
    return joinedTx(db, () => insertLedgerRow(runId, input, keyStatus));
  };

  const append = async (runId: string, input: LedgerAppendInput): Promise<LedgerAppendResult> => {
    const keyStatus = await keyProvider.resolve();
    return immediateTx(db, () => insertLedgerRow(runId, input, keyStatus));
  };

  const verifyEntries = async (runId: string, entries: readonly ExecutionLedgerEntry[], signal?: AbortSignal): Promise<TraceLedgerVerificationReport> => {
    const runEvents = readTx(db, () =>
      eventsOfRun.all({ runId }).map((row) => {
        const reader = readerFor('events', runId, row);
        return { seq: reader.number('seq'), type: reader.string('type') };
      }),
    );

    if (entries.length === 0) {
      const status: LedgerVerificationStatus = runEvents.length > 0 ? 'legacy' : 'valid';
      return { runId, status, entries: 0, findings: [] };
    }

    const keyCache = new Map<string, ProvenanceKeyStatus>();
    for (const entry of entries) {
      if (entry.keyId !== null && !keyCache.has(entry.keyId)) {
        keyCache.set(entry.keyId, await keyProvider.resolveForKeyId(entry.keyId, signal));
      }
    }

    const findings: TraceLedgerVerificationFinding[] = [];
    let hasKeyMissing = false;
    let hasUnsealed = false;
    let expectedPrevMac: string | null = null;

    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index] as ExecutionLedgerEntry;
      const expectedSeq = index + 1;
      if (entry.entrySeq !== expectedSeq) {
        findings.push({ entrySeq: entry.entrySeq, eventSeq: entry.eventSeq, reason: `expected entry_seq ${expectedSeq}, found ${entry.entrySeq}` });
      }
      const computedSha = sha256Hex(entry.payloadJson);
      if (computedSha !== entry.payloadSha256) {
        findings.push({ entrySeq: entry.entrySeq, eventSeq: entry.eventSeq, reason: 'payload SHA-256 mismatch' });
      }
      if (entry.prevMac !== expectedPrevMac) {
        findings.push({ entrySeq: entry.entrySeq, eventSeq: entry.eventSeq, reason: 'prev_mac chain mismatch' });
      }
      if (entry.seal === 'unsealed') {
        hasUnsealed = true;
        if (entry.mac !== null) {
          findings.push({ entrySeq: entry.entrySeq, eventSeq: entry.eventSeq, reason: 'unsealed entry carries an unexpected MAC' });
        }
        expectedPrevMac = entry.mac;
        continue;
      }

      if (entry.keyId === null || entry.mac === null) {
        findings.push({ entrySeq: entry.entrySeq, eventSeq: entry.eventSeq, reason: 'sealed entry is missing key_id or mac' });
        expectedPrevMac = entry.mac;
        continue;
      }
      const keyStatus = keyCache.get(entry.keyId);
      if (keyStatus === undefined || keyStatus.kind !== 'ready') {
        hasKeyMissing = true;
        findings.push({
          entrySeq: entry.entrySeq,
          eventSeq: entry.eventSeq,
          reason: keyStatus?.kind === 'key_missing' ? `key missing (${entry.keyId}): ${keyStatus.reason}` : `key ${entry.keyId} unavailable`,
        });
        expectedPrevMac = entry.mac;
        continue;
      }
      const canonical = ledgerCanonicalPayload(entry.runId, entry.entrySeq, entry.eventSeq, entry.kind, entry.payloadSha256);
      if (!verifyChainMac(keyStatus.ledgerKey, entry.prevMac, canonical, entry.mac)) {
        findings.push({ entrySeq: entry.entrySeq, eventSeq: entry.eventSeq, reason: 'HMAC verification failed' });
      }
      expectedPrevMac = entry.mac;
    }

    const ledgerKeys = new Set(entries.map((entry) => `${entry.eventSeq}:${entry.kind}`));
    for (const event of runEvents) {
      if (CROSS_CHECKED_TYPES.includes(event.type as LedgerEntryKind) && !ledgerKeys.has(`${event.seq}:${event.type}`)) {
        findings.push({ entrySeq: null, eventSeq: event.seq, reason: `run event ${event.type} at seq ${event.seq} is missing from execution_ledger` });
      }
    }

    const tamperedCount = findings.filter((finding) => !finding.reason.startsWith('key missing')).length;
    const status: LedgerVerificationStatus =
      tamperedCount > 0 ? 'tampered' : hasKeyMissing ? 'key_missing' : hasUnsealed ? 'unsealed' : 'valid';

    return { runId, status, entries: entries.length, findings };
  };

  const verifyRun = async (runId: string, signal?: AbortSignal): Promise<TraceLedgerVerificationReport> => verifyEntries(runId, entriesOf(runId), signal);

  const verifiedChecksAfterLastMutation = async (runId: string, signal?: AbortSignal): Promise<VerifiedLedgerChecksResult> => {
    const entries = entriesOf(runId);
    const tailMac = entries.at(-1)?.mac ?? null;
    const report = await verifyEntries(runId, entries, signal);
    if (report.status === 'tampered' || report.status === 'key_missing') {
      return {
        ok: false,
        status: report.status,
        entries: report.entries,
        tailMac,
        findings: report.findings,
        lastMutationSeq: 0,
        checks: [],
      };
    }
    let lastMutationSeq = 0;
    const checks: VerifiedLedgerCheck[] = [];
    for (const entry of entries) {
      if (entry.kind !== 'tool.completed' && entry.kind !== 'tool.reconciled') continue;
      const payload = parsedPayloadOf(entry.payloadJson);
      if (payload === undefined) continue;
      if (mutatesFromPayload(entry.kind, payload)) {
        lastMutationSeq = entry.eventSeq;
      }
    }
    for (const entry of entries) {
      if (entry.kind !== 'verification.completed') continue;
      const payload = parsedPayloadOf(entry.payloadJson);
      if (payload === undefined) continue;
      const outcome = typeof payload['outcome'] === 'string' ? payload['outcome'] : '';
      const mutationSeq = typeof payload['mutationSeq'] === 'number' ? payload['mutationSeq'] : -1;
      const conditionId = typeof payload['conditionId'] === 'string' ? payload['conditionId'] : '';
      const command = typeof payload['command'] === 'string' ? payload['command'] : '';
      const exitCode = typeof payload['exitCode'] === 'number' ? payload['exitCode'] : undefined;
      const screenshotSha256 = typeof payload['screenshotSha256'] === 'string' ? payload['screenshotSha256'] : undefined;
      if (outcome === 'passed' && mutationSeq === lastMutationSeq) {
        checks.push({
          conditionId,
          command,
          exitCode,
          outcome,
          ...(screenshotSha256 === undefined ? {} : { screenshotSha256 }),
          eventSeq: entry.eventSeq,
          mutationSeq,
          ledgerSeq: entry.entrySeq,
          ledgerMac: entry.mac,
        });
      }
    }
    return {
      ok: true,
      status: report.status,
      entries: report.entries,
      tailMac,
      findings: report.findings,
      lastMutationSeq,
      checks,
    };
  };

  return { append, appendSync, entriesOf, verifyRun, verifiedChecksAfterLastMutation };
};
