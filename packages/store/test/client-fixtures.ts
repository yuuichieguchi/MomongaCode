import type { AttachClientInput, AttachClientRows, ClientRecord, HostRowInput, RuntimeStore } from '@momonga/store';

export const STARTED_AT = '2026-11-28T11:34:59.845Z';

export const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const timeOf = (id: string): number => Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16);

export const attachInput = (sessionId: string | undefined, overrides: Partial<AttachClientInput> = {}): AttachClientInput => ({
  ...(sessionId === undefined ? {} : { sessionId }),
  kind: 'tui',
  source: 'startup',
  follows: true,
  values: { SURFACE_ID: 'surface-1' },
  pid: 4242,
  startedAt: STARTED_AT,
  ...overrides,
});

export const attach = (store: RuntimeStore, sessionId: string | undefined, overrides: Partial<AttachClientInput> = {}, rows: AttachClientRows = {}): ClientRecord => {
  const result = store.clients.attach(attachInput(sessionId, overrides), rows);
  if (result.kind !== 'attached') throw new Error(`expected the client to attach, got ${result.kind}`);
  return result.record;
};

export const rowsOfEvent = (store: RuntimeStore, sessionId: string, event: string) => store.hookHost.rowsOf(sessionId).filter((candidate) => candidate.event === event);

export const row = (overrides: Partial<HostRowInput> & Pick<HostRowInput, 'kind'>): HostRowInput => ({
  event: 'Notification',
  command: 'notify.sh',
  payload: {},
  runId: null,
  clientId: null,
  cwd: '/work/a',
  permissionMode: 'manual',
  ...overrides,
});

export const endRow = (clientId: string, reason: string): HostRowInput => row({ kind: 'event', event: 'SessionEnd', command: 'end.sh', payload: { reason }, clientId });

export const startRow = (source: string): HostRowInput => row({ kind: 'event', event: 'SessionStart', command: 'start.sh', payload: { source }, clientId: null });

export const closeEveryExpired = (store: RuntimeStore, boundMs: number, rowsOf?: (record: ClientRecord) => readonly HostRowInput[]): string[] =>
  store.clients
    .expired(boundMs)
    .filter((record) => store.clients.closeExpiredOne(record.clientId, boundMs, rowsOf === undefined ? [] : rowsOf(record)))
    .map((record) => record.clientId);
