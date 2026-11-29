import { describe, expect, it } from 'vitest';
import { runView } from './fake-backend.ts';
import { acpNoticesOf, printNoticesOf, transcriptNoticesOf } from './shown-fixtures.ts';
import type { HookRecord } from './shown-fixtures.ts';

const COMPLETED = runView({ id: 'run-1', status: 'COMPLETED' });

const SHOWN: ReadonlyArray<readonly [string, HookRecord, string]> = [
  ['an awaited hook, as main', { hookEvent: 'PostToolUse', command: 'fmt.sh', outcome: 'success', exitCode: 0, mode: 'awaited' }, 'hook PostToolUse succeeded (exit 0): fmt.sh'],
  ['a record with no mode, as main', { hookEvent: 'PostToolUse', command: 'fmt.sh', outcome: 'success', exitCode: 0 }, 'hook PostToolUse succeeded (exit 0): fmt.sh'],
  ['an async hook that failed', { hookEvent: 'PostToolUse', command: 'notify.sh', outcome: 'error', exitCode: 1, mode: 'async' }, 'hook PostToolUse failed (exit 1): notify.sh'],
  ['an async hook that timed out', { hookEvent: 'Notification', command: 'notify.sh', outcome: 'timed_out', mode: 'async' }, 'hook Notification timed out: notify.sh'],
  ['an async hook that could not start', { hookEvent: 'Notification', command: 'notify.sh', outcome: 'error', mode: 'async', message: 'spawn failed' }, 'hook Notification failed: notify.sh\n  spawn failed'],
  ['a rewake hook that exited 1', { hookEvent: 'Stop', command: 'wake.sh', outcome: 'error', exitCode: 1, mode: 'rewake' }, 'hook Stop failed (exit 1): wake.sh'],
  ['a rewake hook that timed out', { hookEvent: 'Stop', command: 'wake.sh', outcome: 'timed_out', mode: 'rewake' }, 'hook Stop timed out: wake.sh'],
  ['a refused wake, recorded as a failure with the refusal', { hookEvent: 'Stop', command: 'wake.sh', outcome: 'error', exitCode: 2, mode: 'rewake', message: 'the inbox is full' }, 'hook Stop failed (exit 2): wake.sh\n  the inbox is full'],
  ['refused connections as the system message of a hook', { hookEvent: 'PreToolUse', command: 'net.sh', outcome: 'success', exitCode: 0, mode: 'awaited', systemMessage: '[network] refused example.test:443' }, 'hook PreToolUse succeeded (exit 0): net.sh\n  [network] refused example.test:443'],
];

describe('hook records by mode: what is shown, as main shows a hook line (design 9.3)', () => {
  for (const [name, record, line] of SHOWN) {
    it(`TUI transcript: ${name}`, () => {
      expect(transcriptNoticesOf([record])).toEqual([line]);
    });

    it(`ACP: ${name}`, () => {
      expect(acpNoticesOf([record])).toEqual([line]);
    });

    it(`-p: ${name}`, async (context) => {
      const said = await printNoticesOf(context, [record], COMPLETED);
      expect(said).toContain(`momonga: ${line}\n`);
    });
  }
});
