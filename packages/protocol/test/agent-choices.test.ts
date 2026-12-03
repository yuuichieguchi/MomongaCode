import { describe, expect, it } from 'vitest';
import { agentChoicesOf, agentModeOf, agentViewOf, agentViewWithFact } from '../src/agent-events.ts';

const options = (id: string, category: string, current: string, values: readonly unknown[]) => ({ id, name: id, category, type: 'select', currentValue: current, options: values });

const STATE = {
  configOptions: [
    options('model', 'model', 'a', [{ value: 'a', name: 'A' }, { value: 'b', name: 'B', description: 'second' }]),
    options('thought_level', 'thought_level', 'high', [{ value: 'low', name: 'Low' }, { group: 'deep', name: 'Deep', options: [{ value: 'high', name: 'High' }, { value: 'xhigh', name: 'Extra' }] }]),
    options('mode', 'mode', 'default', [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan', description: 'plan first' }]),
  ],
};

describe('the choices an agent reports, read by the category of its config options', () => {
  it('lists the options of a category with their ids, names and descriptions, flattening groups, and names the config id to set', () => {
    expect(agentChoicesOf(STATE, 'model')).toEqual({ configId: 'model', current: 'a', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B', description: 'second' }] });
    expect(agentChoicesOf(STATE, 'thought_level')?.options.map((option) => option.value)).toEqual(['low', 'high', 'xhigh']);
    expect(agentChoicesOf(STATE, 'mode')?.options.map((option) => option.value)).toEqual(['default', 'plan']);
  });

  it('is undefined while no option of the category is reported, and ignores options that are not selects with listed values', () => {
    expect(agentChoicesOf({}, 'mode')).toBeUndefined();
    expect(agentChoicesOf({ configOptions: [{ id: 'x', name: 'x', category: 'mode', type: 'text' }] }, 'mode')).toBeUndefined();
    expect(agentChoicesOf({ configOptions: [options('m', 'mode', 'a', [{ nonsense: true }])] }, 'mode')).toBeUndefined();
  });

  it('the mode in force is the pending choice, else the mode fact, else the current value of the mode option', () => {
    expect(agentModeOf({ ...STATE, mode: 'plan' })).toBe('plan');
    expect(agentModeOf(STATE)).toBe('default');
    expect(agentModeOf({ ...STATE, mode: 'plan', pendingMode: 'default' })).toBe('default');
    expect(agentModeOf({})).toBeUndefined();
  });
});

describe('the view of an agent session composes its own facts over the kept facts of the check, fact by fact', () => {
  it('shows the check facts until the session reports its own, and the pending mode beside them', () => {
    const checked = { configOptions: STATE.configOptions, mode: 'default' };
    expect(agentViewOf({}, checked, null)).toEqual(checked);
    expect(agentViewOf({ mode: 'plan', usage: { used: 1, size: 2 } }, checked, 'accept-edits')).toEqual({ configOptions: STATE.configOptions, mode: 'plan', usage: { used: 1, size: 2 }, pendingMode: 'accept-edits' });
    expect(agentViewOf({}, undefined, null)).toEqual({});
  });
});

describe('a fact the agent reports changes the view of a session the way the store changes it', () => {
  it('a mode fact replaces the mode and clears the pending mode only when it is that mode', () => {
    const view = { mode: 'default', pendingMode: 'plan' };
    expect(agentViewWithFact(view, { fact: 'mode', mode: 'accept-edits' })).toEqual({ mode: 'accept-edits', pendingMode: 'plan' });
    expect(agentViewWithFact(view, { fact: 'mode', mode: 'plan' })).toEqual({ mode: 'plan' });
  });

  it('commands, options and usage replace what was there', () => {
    expect(agentViewWithFact({ usage: { used: 1, size: 2 } }, { fact: 'usage', used: 5, size: 10 })).toEqual({ usage: { used: 5, size: 10 } });
    expect(agentViewWithFact({}, { fact: 'commands', commands: [{ name: 'compact', description: 'd' }] }).commands?.[0]?.name).toBe('compact');
  });
});
