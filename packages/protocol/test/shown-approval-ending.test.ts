import { describe, expect, it } from 'vitest';
import { approvalEndingText } from '../src/approval-ending.ts';
import type { ApprovalEndingFacts } from '../src/approval-ending.ts';

const OPTIONS = [
  { optionId: 'o1', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'o2', name: 'reject_once', kind: 'reject_once' },
] as const;

const resolvedBy = (resolver: string, optionId: string): ApprovalEndingFacts => ({ status: 'resolved', options: OPTIONS, optionId, resolvedBy: resolver });

describe('the ending of an approval a PermissionRequest hook answered (design 6.3, plan D9)', () => {
  it('names the hook as the resolver with the answer', () => {
    expect(approvalEndingText(resolvedBy('hook', 'o2'))).toBe('resolved by a PermissionRequest hook: reject_once');
    expect(approvalEndingText(resolvedBy('hook', 'o1'))).toBe('resolved by a PermissionRequest hook: allow_once (Allow once)');
  });
});

describe('the ending of an approval a surface answered, unchanged', () => {
  it.each([
    ['tui', 'resolved by the terminal UI: reject_once'],
    ['cli', 'resolved by the command line: reject_once'],
    ['acp', 'resolved by an ACP client: reject_once'],
    ['gateway', 'resolved by the model server: reject_once'],
  ])('%s', (resolver, text) => {
    expect(approvalEndingText(resolvedBy(resolver, 'o2'))).toBe(text);
  });

  it('without a resolver', () => {
    expect(approvalEndingText({ status: 'resolved', options: OPTIONS, optionId: 'o2' })).toBe('resolved: reject_once');
  });
});
