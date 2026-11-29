import { describe, expect, it } from 'vitest';
import { hookTimeoutMs } from '@momonga/protocol';
import type { HooksSettings } from '@momonga/protocol';
import { selectHookCommands } from '@momonga/tools';
import { harness, newSession } from '../../../store/test/helpers.ts';
import { pendingApproval } from './hook-host-fixtures.ts';

const claimEvents = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'] as const;

describe('§6.1 hooks awaited in the claim are untouched by the hook host', () => {
  it.each(claimEvents)('selects the awaited items of %s as main does', (event) => {
    const hooks: HooksSettings = { [event]: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'a.sh', timeout: 5 }, { type: 'command', command: 'b.sh' }] }, { hooks: [{ type: 'command', command: 'a.sh', timeout: 9 }] }] };
    expect(selectHookCommands(hooks, event, 'Bash')).toEqual([
      { type: 'command', command: 'a.sh', timeout: 5 },
      { type: 'command', command: 'b.sh' },
    ]);
  });

  it('leaves out a PreToolUse group whose matcher leaves the tool out', () => {
    const hooks: HooksSettings = { PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'a.sh' }] }] };
    expect(selectHookCommands(hooks, 'PreToolUse', 'Bash')).toEqual([]);
  });

  it.each([
    ['UserPromptSubmit', 30_000],
    ['PreToolUse', 600_000],
    ['PostToolUse', 600_000],
    ['Stop', 600_000],
  ] as const)('bounds an awaited %s item by main default timeout', (event, ms) => {
    expect(hookTimeoutMs(event, {})).toBe(ms);
  });
});

describe('§6.3 a run waiting on an approval ends as main ends it', () => {
  it('is failed by its claim holder while its approval is pending', async () => {
    const { store } = harness({ generation: 1 });
    const session = newSession(store);
    const { run, claim } = await pendingApproval(store, session.id, undefined);
    expect(store.getRun(run.id)?.status).toBe('RUNNING');
    expect((await store.transition(claim, ['RUNNING'], 'FAILED', { error: { code: 'server_error', message: 'x' } })).kind).toBe('ok');
    expect(store.getRun(run.id)?.status).toBe('FAILED');
  });
});
