import { describe, expect, it } from 'vitest';
import {
  APPROVAL_RESOLVERS,
  HOOK_EVENTS,
  HOOK_MATCH_TARGETS,
  HOOK_RUN_MODES,
  RUN_API_SCHEMAS,
  SURFACES,
  approvalEndingText,
  hookDisplayOf,
  hookNotificationOf,
  hookWakeText,
  permissionRequestDeniedText,
} from '@momonga/protocol';
import type { PermissionOption } from '@momonga/protocol';

const OPTIONS: PermissionOption[] = [
  { optionId: 'allow_once', name: 'allow_once', kind: 'allow_once' },
  { optionId: 'reject_once', name: 'reject_once', kind: 'reject_once' },
];

describe('the supported hook events', () => {
  it('are exactly the thirteen events', () => {
    expect([...HOOK_EVENTS].sort()).toEqual(
      [
        'PreToolUse',
        'PostToolUse',
        'PostToolUseFailure',
        'PermissionRequest',
        'UserPromptSubmit',
        'Stop',
        'StopFailure',
        'StopCancelled',
        'SubagentStart',
        'SubagentStop',
        'SessionStart',
        'SessionEnd',
        'Notification',
      ].sort(),
    );
  });
});

describe('what a matcher is matched against', () => {
  it('names the value of each event, and none for Stop and UserPromptSubmit', () => {
    expect(HOOK_MATCH_TARGETS).toEqual({
      PreToolUse: 'tool_name',
      PostToolUse: 'tool_name',
      PostToolUseFailure: 'tool_name',
      PermissionRequest: 'tool_name',
      SessionStart: 'source',
      SessionEnd: 'reason',
      StopFailure: 'reason',
      StopCancelled: 'reason',
      Notification: 'notification_type',
      SubagentStart: 'agent_type',
      SubagentStop: 'agent_type',
      Stop: undefined,
      UserPromptSubmit: undefined,
    });
  });
});

describe('the text of a wake', () => {
  it('takes stderr with white space removed at both ends', () => {
    expect(hookWakeText({ command: 'notify.sh', stdout: 'out\n', stderr: '\n  two messages\n\n' })).toBe('Hook "notify.sh" woke the session:\ntwo messages');
    expect(hookWakeText({ command: 'notify.sh', stdout: 'out', stderr: '\t first\n second \n' })).toBe('Hook "notify.sh" woke the session:\nfirst\n second');
  });

  it('takes stdout with white space removed at both ends when stderr is empty', () => {
    expect(hookWakeText({ command: 'notify.sh', stdout: '\n line one\nline two\n', stderr: '' })).toBe('Hook "notify.sh" woke the session:\nline one\nline two');
  });

  it('takes stdout when stderr is only white space', () => {
    expect(hookWakeText({ command: 'notify.sh', stdout: '  from stdout \n', stderr: ' \n\t\n' })).toBe('Hook "notify.sh" woke the session:\nfrom stdout');
  });
});

describe('what is shown for a hook record, by mode', () => {
  it('shows one line for every awaited ending, with an absent mode as awaited', () => {
    expect(hookDisplayOf({ outcome: 'success', exitCode: 0 })).toBe('line');
    expect(hookDisplayOf({ mode: 'awaited', outcome: 'error', exitCode: 1 })).toBe('line');
    expect(hookDisplayOf({ mode: 'awaited', outcome: 'blocked', exitCode: 2 })).toBe('line');
  });

  it('shows nothing for an async success and the failure line for its failures', () => {
    expect(hookDisplayOf({ mode: 'async', outcome: 'success', exitCode: 0 })).toBe('none');
    expect(hookDisplayOf({ mode: 'async', outcome: 'error', exitCode: 1 })).toBe('failure');
    expect(hookDisplayOf({ mode: 'async', outcome: 'timed_out' })).toBe('failure');
    expect(hookDisplayOf({ mode: 'async', outcome: 'error' })).toBe('failure');
  });

  it('shows no hook line for an accepted wake (exit 2) or exit 0, and the failure line for a refused wake and any other failure', () => {
    expect(hookDisplayOf({ mode: 'rewake', outcome: 'success', exitCode: 2 })).toBe('none');
    expect(hookDisplayOf({ mode: 'rewake', outcome: 'error', exitCode: 2 })).toBe('failure');
    expect(hookDisplayOf({ mode: 'rewake', outcome: 'success', exitCode: 0 })).toBe('none');
    expect(hookDisplayOf({ mode: 'rewake', outcome: 'error', exitCode: 1 })).toBe('failure');
    expect(hookDisplayOf({ mode: 'rewake', outcome: 'timed_out' })).toBe('failure');
  });

  it('shows nothing for a host command MomongaCode stopped', () => {
    expect(hookDisplayOf({ mode: 'async', outcome: 'cancelled' })).toBe('none');
    expect(hookDisplayOf({ mode: 'rewake', outcome: 'cancelled' })).toBe('none');
  });

  it('names the three modes', () => {
    expect(HOOK_RUN_MODES).toEqual(['awaited', 'async', 'rewake']);
  });
});

const findSchemaWith = (node: unknown, key: string): Record<string, unknown> | undefined => {
  if (typeof node !== 'object' || node === null) return undefined;
  const record = node as Record<string, unknown>;
  const properties = record['properties'];
  if (typeof properties === 'object' && properties !== null && key in properties && 'durationMs' in properties) return properties as Record<string, unknown>;
  for (const value of Object.values(record)) {
    const found = findSchemaWith(value, key);
    if (found !== undefined) return found;
  }
  return undefined;
};

describe('the hook record schema', () => {
  it('carries an optional mode of the three modes', () => {
    const properties = findSchemaWith(RUN_API_SCHEMAS, 'hookEvent');
    expect(properties?.['mode']).toEqual({ type: 'string', enum: ['awaited', 'async', 'rewake'] });
  });
});

describe('a PermissionRequest hook as a resolver', () => {
  it('adds hook after the surfaces, which stay as they are', () => {
    expect(APPROVAL_RESOLVERS).toEqual([...SURFACES, 'hook']);
    expect(SURFACES).toEqual(['cli', 'tui', 'acp', 'gateway']);
  });

  it('names the hook in the ending of a resolved approval', () => {
    expect(approvalEndingText({ status: 'resolved', options: OPTIONS, optionId: 'allow_once', resolvedBy: 'hook' })).toBe('resolved by a PermissionRequest hook: allow_once');
    expect(approvalEndingText({ status: 'resolved', options: OPTIONS, optionId: 'reject_once', resolvedBy: 'hook' })).toBe('resolved by a PermissionRequest hook: reject_once');
  });
});

describe('the text the model gets on a hook deny', () => {
  it('is the sentence alone without a message', () => {
    expect(permissionRequestDeniedText(undefined)).toBe('A PermissionRequest hook rejected this call, so it was not run.');
  });

  it('adds the message on a new line', () => {
    expect(permissionRequestDeniedText('not on main')).toBe('A PermissionRequest hook rejected this call, so it was not run.\nnot on main');
  });
});

describe('the one Notification text of every wait (6.4)', () => {
  it('asks permission to use the tool of a permission wait', () => {
    expect(hookNotificationOf({ kind: 'permission', toolName: 'Bash' } as never)).toEqual({ notification_type: 'permission_prompt', message: 'MomongaCode needs your permission to use Bash' });
  });

  it.each([
    [0, 'MomongaCode needs your permission to continue Bash'],
    [1, 'MomongaCode needs your permission to continue Bash and 1 more'],
    [2, 'MomongaCode needs your permission to continue Bash and 2 more'],
  ])('asks permission to continue an unknown effect with %i other calls', (others, message) => {
    expect(hookNotificationOf({ kind: 'unknown_effect', toolName: 'Bash', others } as never)).toEqual({ notification_type: 'permission_prompt', message });
  });

  it('waits for input for an elicitation form', () => {
    expect(hookNotificationOf({ kind: 'elicitation', server: 'tools-a', url: false } as never)).toEqual({ notification_type: 'elicitation_dialog', message: 'MomongaCode is waiting for your input for tools-a' });
  });

  it('waits for input for an elicitation URL', () => {
    expect(hookNotificationOf({ kind: 'elicitation', server: 'tools-a', url: true } as never)).toEqual({ notification_type: 'elicitation_url_dialog', message: 'MomongaCode is waiting for your input for tools-a' });
  });
});
