import { describe, expect, it } from 'vitest';
import type { HooksSettings } from '@momonga/protocol';
import { selectHookCommands } from '@momonga/tools';

describe('selection for settings that use no new key stays as main', () => {
  it('keeps the first item of a command, with its own timeout', () => {
    const hooks: HooksSettings = { PreToolUse: [{ hooks: [{ type: 'command', command: 'check.sh', timeout: 5 }] }, { hooks: [{ type: 'command', command: 'check.sh', timeout: 9 }, { type: 'command', command: 'other.sh' }] }] };
    expect(selectHookCommands(hooks, 'PreToolUse', 'Bash')).toEqual([
      { type: 'command', command: 'check.sh', timeout: 5 },
      { type: 'command', command: 'other.sh' },
    ]);
  });

  it('applies the matcher to the tool name and to the SessionStart source', () => {
    const hooks: HooksSettings = { PreToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'check.sh' }] }], SessionStart: [{ matcher: 'resume', hooks: [{ type: 'command', command: 'start.sh' }] }] };
    expect(selectHookCommands(hooks, 'PreToolUse', 'Bash')).toEqual([]);
    expect(selectHookCommands(hooks, 'PreToolUse', 'Write')).toHaveLength(1);
    expect(selectHookCommands(hooks, 'SessionStart', 'startup')).toEqual([]);
    expect(selectHookCommands(hooks, 'SessionStart', 'resume')).toHaveLength(1);
  });

  it('ignores a matcher on Stop and UserPromptSubmit', () => {
    const hooks: HooksSettings = { Stop: [{ matcher: 'nothing', hooks: [{ type: 'command', command: 'stop.sh' }] }], UserPromptSubmit: [{ matcher: 'nothing', hooks: [{ type: 'command', command: 'prompt.sh' }] }] };
    expect(selectHookCommands(hooks, 'Stop', 'x')).toHaveLength(1);
    expect(selectHookCommands(hooks, 'UserPromptSubmit', 'x')).toHaveLength(1);
  });
});
