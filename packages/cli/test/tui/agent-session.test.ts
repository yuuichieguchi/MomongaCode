import { describe, expect, it } from 'vitest';
import type { AgentSessionView } from '@momonga/protocol';
import { agentAdaptedCommands, agentChoiceLabel, agentChoiceNamed, agentChoicesNotKnownText, agentContextPercent, agentPillText, agentSlashCommands, nextAgentMode, unknownAgentChoiceText } from '../../src/tui/agent-session.ts';
import type { SlashCommand } from '../../src/tui/slash.ts';

const MODES = [{ value: 'default', name: 'Default', description: 'asks first' }, { value: 'plan', name: 'Plan' }, { value: 'yolo', name: 'Yolo' }];

const view = (patch: Partial<AgentSessionView> = {}): AgentSessionView => ({
  configOptions: [
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: MODES },
    { id: 'effort', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
  ],
  ...patch,
});

describe('the choices of an agent session as the terminal shows them', () => {
  it('cycles the modes in the order the agent reported, from the one the report holds, and follows a pending choice', () => {
    expect(nextAgentMode(view())).toBe('plan');
    expect(nextAgentMode(view({ mode: 'plan' }))).toBe('yolo');
    expect(nextAgentMode(view({ mode: 'yolo' }))).toBe('default');
    expect(nextAgentMode(view({ mode: 'plan', pendingMode: 'yolo' }))).toBe('default');
    expect(nextAgentMode({})).toBeUndefined();
  });

  it('shows the pill as the name the agent gave the mode, and no pill while no mode is known', () => {
    expect(agentPillText(view({ mode: 'plan' }))).toBe('Plan');
    expect(agentPillText(view())).toBe('Default');
    expect(agentPillText(view({ mode: 'custom-mode' }))).toBe('custom-mode');
    expect(agentPillText({})).toBeUndefined();
    expect(agentChoiceLabel({ value: 'default', name: 'Default', description: 'asks first' })).toBe('Default  asks first');
    expect(agentChoiceLabel({ value: 'plan', name: 'Plan' })).toBe('Plan');
  });

  it('finds a choice by the id or by the name the agent gave it', () => {
    const choices = { configId: 'mode', current: 'default', options: MODES };
    expect(agentChoiceNamed(choices, 'plan')?.value).toBe('plan');
    expect(agentChoiceNamed(choices, 'Yolo')?.value).toBe('yolo');
    expect(agentChoiceNamed(choices, 'nope')).toBeUndefined();
  });

  it('words what is not known and what was not reported after the existing sentences of the effort command', () => {
    expect(agentChoicesNotKnownText('mode', 'fm')).toBe('the modes of fm are not known yet, so none can be chosen; try again when the agent has reported them');
    expect(unknownAgentChoiceText('effort', 'max', 'fm', ['low', 'high'])).toBe('unknown effort max for fm; available: low, high');
  });

  it('shows the percent of the window the agent last reported, and nothing before it reported', () => {
    expect(agentContextPercent(view({ usage: { used: 250, size: 1000 } }))).toBe(25);
    expect(agentContextPercent(view())).toBeUndefined();
    expect(agentContextPercent(view({ usage: { used: 1, size: 0 } }))).toBeUndefined();
  });

  it('lists the commands of the agent with their hint, leaves out one that an own name shadows, and names the others it left out', () => {
    const listed = agentSlashCommands(
      view({ commands: [{ name: 'review', description: 'review the diff', input: { hint: 'path' } }, { name: 'mode', description: 'x' }, { name: 'compact', description: 'y' }] }),
      new Set(['mode', 'compact', 'help']),
    );
    expect(listed.commands.map((command) => [command.name, command.usage, command.description])).toEqual([['review', 'path', 'review the diff']]);
    expect(listed.shadowed).toEqual(['mode']);
  });

  it('runs a command of the agent as an ordinary prompt of its name and arguments', async () => {
    const [review] = agentSlashCommands(view({ commands: [{ name: 'review', description: 'd' }] }), new Set()).commands;
    const started: string[] = [];
    await review?.run('', { startRun: async (text: string) => void started.push(text) } as never);
    await review?.run('src', { startRun: async (text: string) => void started.push(text) } as never);
    expect(started).toEqual(['/review', '/review src']);
  });

  it('adapts /mode and /effort subcommands to the reported choices of the agent (T3)', () => {
    const base: SlashCommand[] = [
      { name: 'mode', description: 'm', standalone: true, subcommands: [{ name: 'manual', description: 'own' }], run: async () => undefined },
      { name: 'effort', description: 'e', standalone: true, subcommands: [{ name: 'minimal', description: 'own' }], run: async () => undefined },
      { name: 'help', description: 'h', run: async () => undefined },
    ];
    expect(agentAdaptedCommands(base, undefined)).toBe(base);
    const adapted = agentAdaptedCommands(base, view());
    expect(adapted.find((c) => c.name === 'mode')?.subcommands?.map((s) => s.name)).toEqual(['default', 'plan', 'yolo']);
    expect(adapted.find((c) => c.name === 'effort')?.subcommands?.map((s) => s.name)).toEqual(['low', 'high', 'reset']);
    const emptyAdapted = agentAdaptedCommands(base, {});
    expect(emptyAdapted.find((c) => c.name === 'mode')?.subcommands).toEqual([]);
    expect(emptyAdapted.find((c) => c.name === 'effort')?.subcommands?.map((s) => s.name)).toEqual(['reset']);
  });
});
