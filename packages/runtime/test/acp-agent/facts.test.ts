import { describe, expect, it } from 'vitest';
import { AGY_COMMANDS, agyConfigOptions, agyNewSessionResult, sessionUpdate } from '@momonga/testkit/fake-acp-agent';
import { openedFactsOf, reportedStateOf } from '../../src/acp-agent/facts.ts';

const SID = 's';

const updateOf = (update: Record<string, unknown>) => (sessionUpdate(SID, update as never) as { params: unknown }).params;

describe('the state facts an agent reports, read in one place', () => {
  it('a session/new or session/load answer yields its config options and its current mode, and nothing it does not hold', () => {
    expect(openedFactsOf(agyNewSessionResult(SID, { mode: 'plan' }))).toEqual([
      { fact: 'configOptions', configOptions: agyConfigOptions({ mode: 'plan' }) },
      { fact: 'mode', mode: 'plan' },
    ]);
    expect(openedFactsOf({ sessionId: SID })).toEqual([]);
    expect(openedFactsOf(undefined)).toEqual([]);
  });

  it('what the check reported, the answer and the updates in wire order, is the state of the program before any session: later facts win', () => {
    const reported = [
      updateOf({ sessionUpdate: 'available_commands_update', availableCommands: AGY_COMMANDS }),
      agyNewSessionResult(SID),
      updateOf({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' }),
      updateOf({ sessionUpdate: 'usage_update', used: 5, size: 100 }),
      updateOf({ sessionUpdate: 'session_info_update', title: 'ignored' }),
    ];
    const state = reportedStateOf(reported);
    expect(state.mode).toBe('plan');
    expect(state.usage).toEqual({ used: 5, size: 100 });
    expect(state.configOptions).toEqual(agyConfigOptions({}));
    expect(state.commands?.map((command) => command.name)).toContain('compact');
  });

  it('an empty report is an empty state', () => {
    expect(reportedStateOf([])).toEqual({});
  });
});
