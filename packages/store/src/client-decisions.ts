export const HOOK_QUEUE_MAX_WAITING = 256;

export const CLIENT_STATES = ['open', 'awaiting', 'closed'] as const;

export type ClientState = (typeof CLIENT_STATES)[number];

export const HOST_ROW_KINDS = ['queue', 'event', 'permission', 'wake'] as const;

export type HostRowKind = (typeof HOST_ROW_KINDS)[number];

export const HOST_ROW_STATUSES = ['waiting', 'running', 'done', 'dropped'] as const;

export type HostRowStatus = (typeof HOST_ROW_STATUSES)[number];

export type ClientRefusal = { kind: 'refused'; code: 'client_closed' | 'client_attached' | 'client_unknown' };

export type ClientEndingKind = 'detach' | 'stream_ended' | 'holder_ended' | 'holder_gone' | 'bound_passed';

const SERIES_RANDOM_BYTES = 10;

const MAX_SERIES_TIME_MS = 2 ** 48 - 1;

const seriesTimeOf = (id: string): number => {
  const hex = id.replaceAll('-', '').slice(0, 12);
  if (!/^[0-9a-f]{12}$/.test(hex)) throw new RangeError(`the series id ${JSON.stringify(id)} has no time part`);
  return Number.parseInt(hex, 16);
};

const hexOf = (value: number, width: number): string => value.toString(16).padStart(width, '0');

const byteAt = (bytes: Uint8Array, index: number): number => {
  const value = bytes[index];
  if (value === undefined) throw new RangeError(`a series id takes ${SERIES_RANDOM_BYTES} random bytes, got ${bytes.length}`);
  return value;
};

export const nextSeriesId = (last: string | null, nowMs: number, random: Uint8Array): string => {
  if (random.length !== SERIES_RANDOM_BYTES) throw new RangeError(`a series id takes ${SERIES_RANDOM_BYTES} random bytes, got ${random.length}`);
  const time = last === null ? Math.trunc(nowMs) : Math.max(Math.trunc(nowMs), seriesTimeOf(last) + 1);
  if (!(time >= 0 && time <= MAX_SERIES_TIME_MS)) throw new RangeError(`the time part ${time} of a series id does not fit in 48 bits`);
  const timeHex = hexOf(time, 12);
  const randA = hexOf(((byteAt(random, 0) & 0x0f) << 8) | byteAt(random, 1), 3);
  const variant = hexOf((byteAt(random, 2) & 0x3f) | 0x80, 2);
  const tail = Array.from({ length: 7 }, (_, index) => hexOf(byteAt(random, index + 3), 2)).join('');
  const randB = `${variant}${tail}`;
  return `${timeHex.slice(0, 8)}-${timeHex.slice(8)}-7${randA}-${randB.slice(0, 4)}-${randB.slice(4)}`;
};

export const reconnectAnswer = (state: ClientState | undefined): { kind: 'reopen' } | ClientRefusal => {
  switch (state) {
    case 'awaiting':
      return { kind: 'reopen' };
    case 'open':
      return { kind: 'refused', code: 'client_attached' };
    case 'closed':
      return { kind: 'refused', code: 'client_closed' };
    case undefined:
      return { kind: 'refused', code: 'client_unknown' };
  }
};

export const clientRequestAnswer = (state: ClientState | undefined): { kind: 'served' } | { kind: 'refused'; code: 'client_closed' | 'client_unknown' } => {
  switch (state) {
    case 'open':
    case 'awaiting':
      return { kind: 'served' };
    case 'closed':
      return { kind: 'refused', code: 'client_closed' };
    case undefined:
      return { kind: 'refused', code: 'client_unknown' };
  }
};

export const detachAnswer = (state: ClientState | undefined): 'close' | 'unchanged' => (state === 'open' || state === 'awaiting' ? 'close' : 'unchanged');

export const clientEnding = (state: ClientState, flags: { moving: boolean }, ending: ClientEndingKind): { state: ClientState; sessionEnd: boolean } => {
  if (state === 'closed') return { state: 'closed', sessionEnd: false };
  switch (ending) {
    case 'detach':
      return { state: 'closed', sessionEnd: true };
    case 'stream_ended':
      return flags.moving ? { state: 'awaiting', sessionEnd: false } : { state: 'closed', sessionEnd: true };
    case 'holder_ended':
    case 'holder_gone':
      return { state: 'awaiting', sessionEnd: false };
    case 'bound_passed':
      return state === 'awaiting' ? { state: 'closed', sessionEnd: true } : { state, sessionEnd: false };
  }
};

export type ClientChoiceCandidate = { clientId: string; follows: boolean; state: ClientState; lastAct: number };

export const clientlessChoice = (records: readonly ClientChoiceCandidate[]): string | null => {
  let chosen: ClientChoiceCandidate | null = null;
  for (const record of records) {
    if (!record.follows || record.state === 'closed') continue;
    if (chosen === null || record.lastAct > chosen.lastAct) chosen = record;
  }
  return chosen === null ? null : chosen.clientId;
};

export const carriesClientValues = (state: ClientState | undefined): boolean => state === 'open' || state === 'awaiting';

export const wakeRowHolds = (record: { follows: boolean; state: ClientState } | undefined): boolean => record !== undefined && record.follows && record.state !== 'closed';

export const permissionRowHolds = (facts: { approvalPending: boolean; clientAtAnnouncement: ClientState | undefined; clientNow: ClientState | undefined }): boolean =>
  facts.approvalPending && (!carriesClientValues(facts.clientAtAnnouncement) || facts.clientNow !== 'closed');

export const queueAdmission = (waitingIds: readonly string[]): { drop: string | null } => {
  if (waitingIds.length < HOOK_QUEUE_MAX_WAITING) return { drop: null };
  const [oldest] = waitingIds;
  return { drop: oldest ?? null };
};

export const queueDropWarning = (command: string, event: string): string => `Dropped a queued async hook "${command}" (${event}): the queue of ${HOOK_QUEUE_MAX_WAITING} is full.`;

export type QueueDropWarningScope = { runId: string; clientId: null } | { runId: null; clientId: string };

export const queueDropWarningScope = (row: { runId: string | null; clientId: string | null }): QueueDropWarningScope | null => {
  if (row.runId !== null) return { runId: row.runId, clientId: null };
  if (row.clientId !== null) return { runId: null, clientId: row.clientId };
  return null;
};

export const orphanedRowFate = (kind: HostRowKind): 'drop' | 'rerun' => (kind === 'queue' ? 'drop' : 'rerun');

export const daemonStart = (startedBefore: boolean, othersLive: readonly boolean[]): boolean => !startedBefore && othersLive.every((live) => !live);

export const boundPassed = (state: ClientState, awaitingSince: number | null, now: number, boundMs: number): boolean => state === 'awaiting' && awaitingSince !== null && now - awaitingSince > boundMs;

export const coldStartRowFate = (kind: HostRowKind, _status: 'waiting' | 'running'): 'drop' | 'keep' => (kind === 'queue' ? 'drop' : 'keep');
