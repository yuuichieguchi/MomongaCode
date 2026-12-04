import { describe, expect, it } from 'vitest';
import type { AgentSessionView, PermissionMode } from '@momonga/protocol';
import { DEFAULT_SLASH_COMMANDS } from '../src/tui/commands/index.ts';
import { planCommand } from '../src/tui/commands/plan.ts';
import type { SlashContext } from '../src/tui/slash.ts';

const contextOf = (running = false, agent?: AgentSessionView) => {
  const modes: PermissionMode[] = [];
  const agentModes: string[] = [];
  const notices: string[] = [];
  const started: string[] = [];
  let checkedRunning = 0;
  const context = {
    model: 'antigravity/gemini-4-neon',
    shownModel: (model: string) => model,
    agent,
    info: (text: string) => void notices.push(text),
    refusedWhileRunning: () => {
      checkedRunning += 1;
      return running;
    },
    setMode: async (mode: PermissionMode) => void modes.push(mode),
    setAgentMode: async (mode: string) => void agentModes.push(mode),
    startRun: async (text: string) => void started.push(text),
  } as unknown as SlashContext;
  return { context, modes, agentModes, notices, started, checkedRunning: () => checkedRunning };
};

describe('/plan', () => {
  it('is one of the default slash commands', () => {
    expect(DEFAULT_SLASH_COMMANDS.map((command) => command.name)).toContain('plan');
  });

  it('switches to plan mode when called with no arguments', async () => {
    const { context, modes, started, checkedRunning } = contextOf();
    await planCommand.run('   ', context);
    expect(modes).toEqual(['plan']);
    expect(started).toEqual([]);
    expect(checkedRunning()).toBe(0);
  });

  it('switches to plan mode and starts a run when given a request', async () => {
    const { context, modes, started, checkedRunning } = contextOf();
    await planCommand.run('  refactor auth  ', context);
    expect(modes).toEqual(['plan']);
    expect(started).toEqual(['refactor auth']);
    expect(checkedRunning()).toBe(1);
  });

  it('does not switch mode or start a run with a request while a run is already working', async () => {
    const { context, modes, started, checkedRunning } = contextOf(true);
    await planCommand.run('refactor auth', context);
    expect(checkedRunning()).toBe(1);
    expect(modes).toEqual([]);
    expect(started).toEqual([]);
  });

  it('switches the agent mode to plan in an agent session without calling own setMode', async () => {
    const agent: AgentSessionView = {
      mode: 'default',
      configOptions: [
        { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] },
      ],
      commands: [],
    };
    const { context, modes, agentModes, notices, started } = contextOf(false, agent);
    await planCommand.run('design it', context);
    expect(modes).toEqual([]);
    expect(agentModes).toEqual(['plan']);
    expect(notices).toEqual([]);
    expect(started).toEqual(['design it']);
  });

  it('notices without starting the run when agent mode choices are unknown or lack plan', async () => {
    const missingChoices: AgentSessionView = { commands: [] };
    const first = contextOf(false, missingChoices);
    await planCommand.run('design it', first.context);
    expect(first.agentModes).toEqual([]);
    expect(first.started).toEqual([]);
    expect(first.notices[0]).toContain('modes of antigravity/gemini-4-neon are not known yet');

    const noPlan: AgentSessionView = {
      mode: 'default',
      configOptions: [
        { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] },
      ],
      commands: [],
    };
    const second = contextOf(false, noPlan);
    await planCommand.run('design it', second.context);
    expect(second.agentModes).toEqual([]);
    expect(second.started).toEqual([]);
    expect(second.notices[0]).toContain('unknown mode plan for antigravity/gemini-4-neon');
  });
});
