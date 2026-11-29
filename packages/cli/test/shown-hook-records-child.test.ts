import { describe, expect, it } from 'vitest';
import { printChildNoticesOf } from './shown-fixtures.ts';
import type { HookRecord } from './shown-fixtures.ts';

const SHOWN: ReadonlyArray<readonly [string, HookRecord, string]> = [
  ['an awaited hook, as main', { hookEvent: 'PostToolUse', command: 'fmt.sh', outcome: 'success', exitCode: 0, mode: 'awaited' }, 'hook PostToolUse of subagent explore succeeded (exit 0): fmt.sh'],
  ['an async hook that failed', { hookEvent: 'PostToolUse', command: 'notify.sh', outcome: 'error', exitCode: 1, mode: 'async' }, 'hook PostToolUse of subagent explore failed (exit 1): notify.sh'],
  ['an async hook that timed out', { hookEvent: 'Notification', command: 'notify.sh', outcome: 'timed_out', mode: 'async' }, 'hook Notification of subagent explore timed out: notify.sh'],
  ['a rewake hook that exited 1', { hookEvent: 'Stop', command: 'wake.sh', outcome: 'error', exitCode: 1, mode: 'rewake' }, 'hook Stop of subagent explore failed (exit 1): wake.sh'],
  ['a refused wake, recorded as a failure with the refusal', { hookEvent: 'Stop', command: 'wake.sh', outcome: 'error', exitCode: 2, mode: 'rewake', message: 'the inbox is full' }, 'hook Stop of subagent explore failed (exit 2): wake.sh\n  the inbox is full'],
];

const HIDDEN: ReadonlyArray<readonly [string, HookRecord]> = [
  ['an async hook that succeeded', { hookEvent: 'PostToolUse', command: 'notify.sh', outcome: 'success', exitCode: 0, mode: 'async' }],
  ['an accepted wake, recorded as a success with exit 2', { hookEvent: 'Stop', command: 'wake.sh', outcome: 'success', exitCode: 2, mode: 'rewake' }],
  ['a rewake hook that exited 0', { hookEvent: 'Stop', command: 'wake.sh', outcome: 'success', exitCode: 0, mode: 'rewake' }],
];

describe('hook records by mode of a child run in -p (design 9.3)', () => {
  for (const [name, record, line] of SHOWN) {
    it(`prints ${name}`, async (context) => {
      expect(await printChildNoticesOf(context, [record])).toContain(`momonga: ${line}\n`);
    });
  }

  for (const [name, record] of HIDDEN) {
    it(`prints no hook line for ${name}`, async (context) => {
      expect(await printChildNoticesOf(context, [record])).not.toContain(`: ${record.command}`);
    });
  }
});
