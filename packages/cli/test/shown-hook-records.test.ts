import { describe, expect, it } from 'vitest';
import { runView } from './fake-backend.ts';
import { acpNoticesOf, printNoticesOf, transcriptNoticesOf } from './shown-fixtures.ts';
import type { HookRecord } from './shown-fixtures.ts';

const COMPLETED = runView({ id: 'run-1', status: 'COMPLETED' });

const HIDDEN: ReadonlyArray<readonly [string, HookRecord]> = [
  ['an async hook that succeeded', { hookEvent: 'PostToolUse', command: 'notify.sh', outcome: 'success', exitCode: 0, mode: 'async' }],
  ['a rewake hook that exited 2 recorded as a success', { hookEvent: 'Stop', command: 'wake.sh', outcome: 'success', exitCode: 2, mode: 'rewake' }],
  ['a rewake hook that exited 0', { hookEvent: 'Stop', command: 'wake.sh', outcome: 'success', exitCode: 0, mode: 'rewake' }],
];

describe('hook records by mode: what is not shown (design 9.3, plan D6)', () => {
  for (const [name, record] of HIDDEN) {
    it(`TUI transcript shows no line for ${name}`, () => {
      expect(transcriptNoticesOf([record])).toEqual([]);
    });

    it(`ACP shows no notice for ${name}`, () => {
      expect(acpNoticesOf([record])).toEqual([]);
    });

    it(`-p prints no hook line for ${name}`, async (context) => {
      expect(await printNoticesOf(context, [record], COMPLETED)).not.toContain(`: ${record.command}`);
    });
  }
});
