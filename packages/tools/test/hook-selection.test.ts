import { describe, expect, it } from 'vitest';
import type { HooksSettings } from '@momonga/protocol';
import { hookStdinOf, permissionRequestAnswerOf, selectHookCommands } from '@momonga/tools';

describe('selecting the items of one event by command and way of running', () => {
  it('runs both an awaited and an async item of the same command', () => {
    const hooks: HooksSettings = { Stop: [{ hooks: [{ type: 'command', command: 'notify.sh' }] }, { hooks: [{ type: 'command', command: 'notify.sh', async: true }] }] };
    expect(selectHookCommands(hooks, 'Stop', undefined)).toEqual([
      { type: 'command', command: 'notify.sh' },
      { type: 'command', command: 'notify.sh', async: true },
    ]);
  });

  it('runs an async and an asyncRewake item of the same command', () => {
    const hooks: HooksSettings = { Stop: [{ hooks: [{ type: 'command', command: 'notify.sh', async: true }, { type: 'command', command: 'notify.sh', asyncRewake: true }] }] };
    expect(selectHookCommands(hooks, 'Stop', undefined)).toHaveLength(2);
  });

  it('keeps the first of two async items of the same command, with its own timeout', () => {
    const hooks: HooksSettings = { Stop: [{ hooks: [{ type: 'command', command: 'notify.sh', async: true, timeout: 5 }] }, { hooks: [{ type: 'command', command: 'notify.sh', async: true, timeout: 9 }] }] };
    expect(selectHookCommands(hooks, 'Stop', undefined)).toEqual([{ type: 'command', command: 'notify.sh', async: true, timeout: 5 }]);
  });
});

describe('matching the value of each new event', () => {
  const group = (event: keyof HooksSettings): HooksSettings => ({ [event]: [{ matcher: 'wanted', hooks: [{ type: 'command', command: 'notify.sh' }] }] });

  for (const event of ['PostToolUseFailure', 'PermissionRequest', 'SessionEnd', 'Notification', 'SubagentStart', 'SubagentStop', 'StopFailure', 'StopCancelled'] as const) {
    it(`applies the matcher of ${event}`, () => {
      expect(selectHookCommands(group(event), event, 'wanted')).toHaveLength(1);
      expect(selectHookCommands(group(event), event, 'other')).toEqual([]);
    });
  }
});

describe('the answer of a PermissionRequest hook', () => {
  const output = (decision: unknown): string => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });

  it('allows once on allow', () => {
    expect(permissionRequestAnswerOf(output({ behavior: 'allow' }))).toEqual({ answer: 'allow_once' });
  });

  it('rejects once on deny, with its message', () => {
    expect(permissionRequestAnswerOf(output({ behavior: 'deny', message: 'not on main' }))).toEqual({ answer: 'reject_once', message: 'not on main' });
    expect(permissionRequestAnswerOf(output({ behavior: 'deny' }))).toEqual({ answer: 'reject_once' });
  });

  it.each([
    ['deny', { behavior: 'deny', message: 7 }],
    ['deny with null', { behavior: 'deny', message: null }],
    ['deny with an array', { behavior: 'deny', message: ['not on main'] }],
    ['allow', { behavior: 'allow', message: 7 }],
    ['ask', { behavior: 'ask', message: false }],
    ['an unknown behavior', { behavior: 'maybe', message: {} }],
    ['no behavior', { message: 7 }],
  ])('makes the output invalid for %s whose message is not a string, before looking at the behavior', (_label, decision) => {
    expect(permissionRequestAnswerOf(output(decision))).toEqual({ invalid: 'hookSpecificOutput.decision.message must be a string' });
  });

  it('keeps a string message on a behavior that gives no answer as no answer', () => {
    expect(permissionRequestAnswerOf(output({ behavior: 'ask', message: 'later' }))).toBeUndefined();
    expect(permissionRequestAnswerOf(output({ behavior: 'allow', message: 'fine' }))).toEqual({ answer: 'allow_once' });
  });

  it('gives no answer for anything else', () => {
    expect(permissionRequestAnswerOf(output({ behavior: 'ask' }))).toBeUndefined();
    expect(permissionRequestAnswerOf(output(undefined))).toBeUndefined();
    expect(permissionRequestAnswerOf('{}')).toBeUndefined();
    expect(permissionRequestAnswerOf('')).toBeUndefined();
    expect(permissionRequestAnswerOf('allow')).toBeUndefined();
  });
});

describe('the stdin of a hook', () => {
  it('carries the session folder as project_dir beside the current folder as cwd', () => {
    expect(hookStdinOf({ sessionId: 's1', cwd: '/work/sub', projectDir: '/work', permissionMode: 'manual' }, 'Stop', { stop_hook_active: false })).toEqual({
      session_id: 's1',
      cwd: '/work/sub',
      project_dir: '/work',
      permission_mode: 'manual',
      hook_event_name: 'Stop',
      stop_hook_active: false,
    });
  });

  it('carries the agent of a child run beside the root session id', () => {
    expect(hookStdinOf({ sessionId: 'root-session', cwd: '/work', projectDir: '/work', permissionMode: 'manual', agent: { id: 'child-session', type: 'reviewer' } }, 'PreToolUse', { tool_name: 'Bash' })).toEqual({
      session_id: 'root-session',
      cwd: '/work',
      project_dir: '/work',
      permission_mode: 'manual',
      hook_event_name: 'PreToolUse',
      agent_id: 'child-session',
      agent_type: 'reviewer',
      tool_name: 'Bash',
    });
  });
});
