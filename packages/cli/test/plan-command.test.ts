import { describe, expect, it } from 'vitest';
import type { PermissionMode } from '@momonga/protocol';
import { DEFAULT_SLASH_COMMANDS } from '../src/tui/commands/index.ts';
import { planCommand } from '../src/tui/commands/plan.ts';
import type { SlashContext } from '../src/tui/slash.ts';

const contextOf = (running = false) => {
  const modes: PermissionMode[] = [];
  const started: string[] = [];
  let checkedRunning = 0;
  const context = {
    refusedWhileRunning: () => {
      checkedRunning += 1;
      return running;
    },
    setMode: async (mode: PermissionMode) => void modes.push(mode),
    startRun: async (text: string) => void started.push(text),
  } as unknown as SlashContext;
  return { context, modes, started, checkedRunning: () => checkedRunning };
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
});
