import { describe, expect, it } from 'vitest';
import { replayedNoticesOf } from './shown-fixtures.ts';
import type { HookRecord } from './shown-fixtures.ts';

const SHOWN: ReadonlyArray<readonly [string, HookRecord, string]> = [
  ['an awaited hook, as main', { hookEvent: 'PostToolUse', command: 'fmt.sh', outcome: 'success', exitCode: 0, mode: 'awaited' }, 'hook PostToolUse succeeded (exit 0): fmt.sh'],
  ['a record with no mode, as main', { hookEvent: 'PostToolUse', command: 'fmt.sh', outcome: 'success', exitCode: 0 }, 'hook PostToolUse succeeded (exit 0): fmt.sh'],
  ['an async hook that failed', { hookEvent: 'PostToolUse', command: 'notify.sh', outcome: 'error', exitCode: 1, mode: 'async' }, 'hook PostToolUse failed (exit 1): notify.sh'],
  ['an async hook that timed out', { hookEvent: 'Notification', command: 'notify.sh', outcome: 'timed_out', mode: 'async' }, 'hook Notification timed out: notify.sh'],
  ['an async hook that could not start', { hookEvent: 'Notification', command: 'notify.sh', outcome: 'error', mode: 'async', message: 'spawn failed' }, 'hook Notification failed: notify.sh\n  spawn failed'],
  ['a rewake hook that exited 1', { hookEvent: 'Stop', command: 'wake.sh', outcome: 'error', exitCode: 1, mode: 'rewake' }, 'hook Stop failed (exit 1): wake.sh'],
  ['a rewake hook that timed out', { hookEvent: 'Stop', command: 'wake.sh', outcome: 'timed_out', mode: 'rewake' }, 'hook Stop timed out: wake.sh'],
  ['a refused wake, recorded as a failure with the refusal', { hookEvent: 'Stop', command: 'wake.sh', outcome: 'error', exitCode: 2, mode: 'rewake', message: 'the inbox is full' }, 'hook Stop failed (exit 2): wake.sh\n  the inbox is full'],
];

const HIDDEN: ReadonlyArray<readonly [string, HookRecord]> = [
  ['an async hook that succeeded', { hookEvent: 'PostToolUse', command: 'notify.sh', outcome: 'success', exitCode: 0, mode: 'async' }],
  ['an accepted wake, recorded as a success with exit 2', { hookEvent: 'Stop', command: 'wake.sh', outcome: 'success', exitCode: 2, mode: 'rewake' }],
  ['a rewake hook that exited 0', { hookEvent: 'Stop', command: 'wake.sh', outcome: 'success', exitCode: 0, mode: 'rewake' }],
  ['an async hook MomongaCode stopped', { hookEvent: 'PostToolUse', command: 'notify.sh', outcome: 'cancelled', mode: 'async' }],
];

describe('hook records by mode in a replayed TUI session, as in the live fold (design 9.3)', () => {
  for (const [name, record, line] of SHOWN) {
    it(`shows ${name}`, () => {
      expect(replayedNoticesOf([record])).toEqual([line]);
    });
  }

  for (const [name, record] of HIDDEN) {
    it(`shows no line for ${name}`, () => {
      expect(replayedNoticesOf([record])).toEqual([]);
    });
  }
});
