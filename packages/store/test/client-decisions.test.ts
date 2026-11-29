import { describe, expect, it } from 'vitest';
import {
  HOOK_QUEUE_MAX_WAITING,
  carriesClientValues,
  clientEnding,
  clientRequestAnswer,
  clientlessChoice,
  coldStartRowFate,
  detachAnswer,
  nextSeriesId,
  orphanedRowFate,
  permissionRowHolds,
  queueAdmission,
  queueDropWarning,
  queueDropWarningScope,
  reconnectAnswer,
  wakeRowHolds,
} from '@momonga/store';

const T = 1_800_000_000_000;
const ZERO_BYTES = new Uint8Array(10);
const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const timeOf = (id: string): number => Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16);

const idAt = (ms: number): string => {
  const hex = ms.toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000000`;
};

describe('§6.5 the next id of a series from the last id and now', () => {
  it('takes now as the time part when the series has no last id', () => {
    const id = nextSeriesId(null, T, ZERO_BYTES);
    expect(id).toMatch(UUIDV7);
    expect(timeOf(id)).toBe(T);
  });

  it('takes the last time part plus 1 ms when now equals it', () => {
    expect(timeOf(nextSeriesId(idAt(T), T, ZERO_BYTES))).toBe(T + 1);
  });

  it('takes the last time part plus 1 ms when the clock was set back', () => {
    expect(timeOf(nextSeriesId(idAt(T), T - 60_000, ZERO_BYTES))).toBe(T + 1);
  });

  it('takes now when now is later than the last time part plus 1 ms', () => {
    expect(timeOf(nextSeriesId(idAt(T), T + 10, ZERO_BYTES))).toBe(T + 10);
  });

  it('gives a lowercase id that is larger as a string than the last one, whatever the random bytes', () => {
    const last = `${idAt(T).slice(0, 13)}-7fff-bfff-ffffffffffff`;
    const next = nextSeriesId(last, T, new Uint8Array(10));
    expect(next).toMatch(UUIDV7);
    expect(next > last).toBe(true);
  });

  it('throws a RangeError for a NaN time when the series has no last id', () => {
    expect(() => nextSeriesId(null, Number.NaN, ZERO_BYTES)).toThrow(RangeError);
  });

  it('throws a RangeError for a NaN time when the series has a readable last id', () => {
    expect(() => nextSeriesId(idAt(T), Number.NaN, ZERO_BYTES)).toThrow(RangeError);
  });

  it('is a pure function of its arguments', () => {
    const bytes = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(nextSeriesId(idAt(T), T, bytes)).toBe(nextSeriesId(idAt(T), T, bytes));
  });
});

describe('§3.3 the answer to a reconnect', () => {
  it('reopens an awaiting record', () => {
    expect(reconnectAnswer('awaiting')).toEqual({ kind: 'reopen' });
  });

  it('refuses a closed record with client_closed', () => {
    expect(reconnectAnswer('closed')).toEqual({ kind: 'refused', code: 'client_closed' });
  });

  it('refuses an open record with client_attached', () => {
    expect(reconnectAnswer('open')).toEqual({ kind: 'refused', code: 'client_attached' });
  });

  it('refuses a clientId never issued with client_unknown', () => {
    expect(reconnectAnswer(undefined)).toEqual({ kind: 'refused', code: 'client_unknown' });
  });
});

describe('§3.3 the answer to any other request that names a record', () => {
  it('serves an open record', () => {
    expect(clientRequestAnswer('open')).toEqual({ kind: 'served' });
  });

  it('serves an awaiting record, because it is not closed', () => {
    expect(clientRequestAnswer('awaiting')).toEqual({ kind: 'served' });
  });

  it('refuses a closed record with client_closed', () => {
    expect(clientRequestAnswer('closed')).toEqual({ kind: 'refused', code: 'client_closed' });
  });

  it('refuses a clientId never issued with client_unknown', () => {
    expect(clientRequestAnswer(undefined)).toEqual({ kind: 'refused', code: 'client_unknown' });
  });
});

describe('§3.3 a detach request and replaces', () => {
  it.each([
    ['open', 'close'],
    ['awaiting', 'close'],
    ['closed', 'unchanged'],
    [undefined, 'unchanged'],
  ] as const)('a record that is %s: %s', (state, answer) => {
    expect(detachAnswer(state)).toBe(answer);
  });
});

describe('§3.3 endings (a) to (e) of a record', () => {
  it('(a) a detach request closes an open record and owes its SessionEnd', () => {
    expect(clientEnding('open', { moving: false }, 'detach')).toEqual({ state: 'closed', sessionEnd: true });
  });

  it('(a) a detach request closes an awaiting record and owes its SessionEnd', () => {
    expect(clientEnding('awaiting', { moving: false }, 'detach')).toEqual({ state: 'closed', sessionEnd: true });
  });

  it('(b) the stream ending by itself closes the record', () => {
    expect(clientEnding('open', { moving: false }, 'stream_ended')).toEqual({ state: 'closed', sessionEnd: true });
  });

  it('(c) the holder ending the stream marks the record awaiting and owes nothing', () => {
    expect(clientEnding('open', { moving: false }, 'holder_ended')).toEqual({ state: 'awaiting', sessionEnd: false });
  });

  it('(d) the holder found gone marks the record awaiting and owes nothing', () => {
    expect(clientEnding('open', { moving: false }, 'holder_gone')).toEqual({ state: 'awaiting', sessionEnd: false });
  });

  it('(e) the stream of a client that announced a move ending is (c)', () => {
    expect(clientEnding('open', { moving: true }, 'stream_ended')).toEqual({ state: 'awaiting', sessionEnd: false });
  });

  it('an awaiting record whose bound passed becomes closed and owes its SessionEnd', () => {
    expect(clientEnding('awaiting', { moving: false }, 'bound_passed')).toEqual({ state: 'closed', sessionEnd: true });
  });

  it('an open record is not closed by the bound', () => {
    expect(clientEnding('open', { moving: false }, 'bound_passed')).toEqual({ state: 'open', sessionEnd: false });
  });

  it.each(['detach', 'stream_ended', 'holder_ended', 'holder_gone', 'bound_passed'] as const)('a closed record stays closed and owes no second SessionEnd on %s', (ending) => {
    expect(clientEnding('closed', { moving: false }, ending)).toEqual({ state: 'closed', sessionEnd: false });
  });
});

describe('§3.1 the record a clientless root run takes', () => {
  const record = (clientId: string, follows: boolean, state: 'open' | 'awaiting' | 'closed', lastAct: number) => ({ clientId, follows, state, lastAct });

  it('takes the record that follows, is not closed and acted most recently', () => {
    expect(clientlessChoice([record('a', true, 'open', 1), record('b', true, 'open', 2)])).toBe('b');
  });

  it('takes an awaiting record, because it is not closed', () => {
    expect(clientlessChoice([record('a', true, 'open', 1), record('b', true, 'awaiting', 2)])).toBe('b');
  });

  it('passes over a closed record that acted later', () => {
    expect(clientlessChoice([record('a', true, 'open', 1), record('b', true, 'closed', 2)])).toBe('a');
  });

  it('passes over a record that does not follow', () => {
    expect(clientlessChoice([record('a', true, 'open', 1), record('b', false, 'open', 2)])).toBe('a');
  });

  it('takes none when no record follows and is not closed', () => {
    expect(clientlessChoice([record('a', false, 'open', 1), record('b', true, 'closed', 2)])).toBeNull();
    expect(clientlessChoice([])).toBeNull();
  });
});

describe('§3.2 whether a hook of an event carries the record values', () => {
  it.each([
    ['open', true],
    ['awaiting', true],
    ['closed', false],
    [undefined, false],
  ] as const)('the record was %s at the event: %s', (state, carries) => {
    expect(carriesClientValues(state)).toBe(carries);
  });
});

describe('§5.2 and §8 the condition of a wake row', () => {
  it.each([
    [{ follows: true, state: 'open' }, true],
    [{ follows: true, state: 'awaiting' }, true],
    [{ follows: true, state: 'closed' }, false],
    [{ follows: false, state: 'open' }, false],
    [undefined, false],
  ] as const)('%j holds: %s', (record, holds) => {
    expect(wakeRowHolds(record)).toBe(holds);
  });
});

describe('§5.2 and §6.3 the condition of a permission row (plan C1)', () => {
  it('holds while the approval is pending and the run client is not closed', () => {
    expect(permissionRowHolds({ approvalPending: true, clientAtAnnouncement: 'open', clientNow: 'awaiting' })).toBe(true);
  });

  it('ends when the run client closes after the announcement', () => {
    expect(permissionRowHolds({ approvalPending: true, clientAtAnnouncement: 'open', clientNow: 'closed' })).toBe(false);
  });

  it('ends when the approval is no longer pending', () => {
    expect(permissionRowHolds({ approvalPending: false, clientAtAnnouncement: 'open', clientNow: 'open' })).toBe(false);
  });

  it('holds for a run with no client while the approval is pending', () => {
    expect(permissionRowHolds({ approvalPending: true, clientAtAnnouncement: undefined, clientNow: undefined })).toBe(true);
  });

  it('holds for a run whose client was already closed at the announcement while the approval is pending', () => {
    expect(permissionRowHolds({ approvalPending: true, clientAtAnnouncement: 'closed', clientNow: 'closed' })).toBe(true);
  });
});

describe('§7 the async queue bound', () => {
  const waiting = (count: number): string[] => Array.from({ length: count }, (_, index) => `row-${index}`);

  it('is 256 waiting rows', () => {
    expect(HOOK_QUEUE_MAX_WAITING).toBe(256);
  });

  it('drops nothing below the bound', () => {
    expect(queueAdmission(waiting(255))).toEqual({ drop: null });
  });

  it('drops the oldest waiting row when 256 already wait', () => {
    expect(queueAdmission(waiting(256))).toEqual({ drop: 'row-0' });
  });

  it('writes the one warning text', () => {
    expect(queueDropWarning('notify.sh', 'Stop')).toBe('Dropped a queued async hook "notify.sh" (Stop): the queue of 256 is full.');
  });

  it('counts warnings per run for rows of a run', () => {
    expect(queueDropWarningScope({ runId: 'r1', clientId: 'c1' })).toEqual({ runId: 'r1', clientId: null });
  });

  it('counts warnings per client record for rows of session events', () => {
    expect(queueDropWarningScope({ runId: null, clientId: 'c1' })).toEqual({ runId: null, clientId: 'c1' });
  });
});

describe('§5.2 the fate of a row', () => {
  it.each([
    ['queue', 'drop'],
    ['event', 'rerun'],
    ['permission', 'rerun'],
    ['wake', 'rerun'],
  ] as const)('a running %s row whose generation is gone: %s', (kind, fate) => {
    expect(orphanedRowFate(kind)).toBe(fate);
  });

  it.each([
    ['queue', 'waiting', 'drop'],
    ['queue', 'running', 'drop'],
    ['event', 'waiting', 'keep'],
    ['event', 'running', 'keep'],
    ['permission', 'waiting', 'keep'],
    ['wake', 'running', 'keep'],
  ] as const)('a %s row that is %s when a generation starts after a daemon stop: %s', (kind, status, fate) => {
    expect(coldStartRowFate(kind, status)).toBe(fate);
  });
});
