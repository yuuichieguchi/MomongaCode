import { describe, expect, it } from 'vitest';
import { SURFACE_NAMES, approvalEndingText, hookMatcherMatches } from '@momonga/protocol';
import type { PermissionOption } from '@momonga/protocol';

const OPTIONS: PermissionOption[] = [{ optionId: 'o1', name: 'allow_once', kind: 'allow_once' }];

describe('the matcher syntax stays as main has it', () => {
  it('matches an exact list, a regular expression and everything', () => {
    expect(hookMatcherMatches('startup|resume', 'resume')).toBe(true);
    expect(hookMatcherMatches('startup|resume', 'clear')).toBe(false);
    expect(hookMatcherMatches('permission_.*', 'permission_prompt')).toBe(true);
    expect(hookMatcherMatches('permission_.*', 'elicitation_dialog')).toBe(false);
    expect(hookMatcherMatches('*', 'anything')).toBe(true);
  });
});

describe('the endings of approvals resolved by a surface stay as they are', () => {
  it('names each surface', () => {
    expect(SURFACE_NAMES).toEqual({ tui: 'the terminal UI', cli: 'the command line', acp: 'an ACP client', gateway: 'the model server' });
    expect(approvalEndingText({ status: 'resolved', options: OPTIONS, optionId: 'o1', resolvedBy: 'tui' })).toBe('resolved by the terminal UI: allow_once');
    expect(approvalEndingText({ status: 'resolved', options: OPTIONS, optionId: 'o1', resolvedBy: 'cli' })).toBe('resolved by the command line: allow_once');
    expect(approvalEndingText({ status: 'resolved', options: OPTIONS, optionId: 'o1', resolvedBy: 'acp' })).toBe('resolved by an ACP client: allow_once');
    expect(approvalEndingText({ status: 'resolved', options: OPTIONS, optionId: 'o1', resolvedBy: 'gateway' })).toBe('resolved by the model server: allow_once');
  });

  it('names no resolver when none is recorded', () => {
    expect(approvalEndingText({ status: 'resolved', options: OPTIONS, optionId: 'o1' })).toBe('resolved: allow_once');
  });
});
