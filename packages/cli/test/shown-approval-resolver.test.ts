import { describe, expect, it } from 'vitest';
import type { TestContext } from 'vitest';
import { settledApprovalText, settledLine } from '../src/commands/runs.ts';
import type { ApprovalView } from '../src/client/views.ts';
import { runView } from './fake-backend.ts';
import { OPTIONS, askedFrame, callFrame, completedFrame, printWatch, printed, printedChild, resolvedFrame } from './shown-fixtures.ts';

const answered: ApprovalView = {
  id: 'ap-1',
  kind: 'permission',
  runId: 'run-1',
  callId: 'c1',
  status: 'resolved',
  options: OPTIONS,
  optionId: 'o2',
  createdAt: 1,
  resolvedAt: 2,
  resolvedBy: 'hook' as const,
  reason: 'shell commands require approval',
  toolCall: { callId: 'c1', name: 'Bash', title: 'Bash npm test', kind: 'execute' },
};

const printedRoot = async (context: TestContext, resolvedBy: string): Promise<string> => {
  const run = printed(context, [callFrame(1), askedFrame(2, { hooksMayAnswer: true }), resolvedFrame(3, resolvedBy, 'o2'), completedFrame(4)], runView({ id: 'run-1', status: 'COMPLETED' }), false);
  await printWatch(run, { onInterrupt: 'detach' });
  return run.stderr.join('');
};

describe('the resolver name on every screen that prints the ending of an approval (design 6.3)', () => {
  it('-p names a PermissionRequest hook as the resolver', async (context) => {
    expect(await printedRoot(context, 'hook')).toContain('momonga: approval ap-1 resolved by a PermissionRequest hook: reject_once (Reject once); it takes no other answer');
  });

  it('-p names a PermissionRequest hook after the id and the subagent of a child run', async (context) => {
    expect(await printedChild(context, 'hook')).toContain('momonga: approval ap-1 (subagent explore) resolved by a PermissionRequest hook: reject_once (Reject once); it takes no other answer');
  });

  it('momonga runs lists the approval as resolved by a PermissionRequest hook', () => {
    expect(settledLine(1, answered)).toBe('  approval ap-1  Bash npm test  resolved by a PermissionRequest hook: reject_once (Reject once)');
  });

  it('answering afterwards on the command line names the hook and changes nothing', () => {
    expect(settledApprovalText(answered)).toBe('approval ap-1 is not pending: it was resolved by a PermissionRequest hook: reject_once (Reject once); nothing was changed');
  });
});
