import { describe, expect, it } from 'vitest';
import { DEFAULT_SLASH_COMMANDS } from '../src/tui/commands/index.ts';

const MAIN_NAMES: readonly string[] = ['help', 'mode', 'exit', 'clear', 'compact', 'undo', 'redo', 'fork', 'worktree', 'advisor', 'oracle', 'bot', 'factory', 'proof', 'computer-use', 'plan', 'delegate', 'resume', 'rename', 'sessions', 'auto-mode', 'effort', 'style', 'polish', 'markers', 'memory', 'rule', 'tui', 'webui', 'terminal', 'theme', 'keybindings', 'config', 'context', 'permissions', 'trust', 'secret', 'hooks', 'mcp', 'init', 'inspect', 'report', 'copy', 'skills', 'agents', 'network', 'cost', 'reliability', 'auth', 'status', 'jobs', 'trace', 'lsp', 'policy', 'sandbox', 'gateway', 'project-check', 'update'];

describe('the feature adds no slash command (design 16: no new subcommand)', () => {
  it('/hooks and /mcp stay registered, and /mcp keeps its subcommands', () => {
    const names = DEFAULT_SLASH_COMMANDS.map((command) => command.name);
    expect(names).toContain('hooks');
    expect(names).toContain('mcp');
    const mcp = DEFAULT_SLASH_COMMANDS.find((command) => command.name === 'mcp');
    expect(mcp?.subcommands?.map((subcommand) => subcommand.name)).toEqual(expect.arrayContaining(['list', 'login']));
  });

  it('the registry is the list of main', () => {
    expect(DEFAULT_SLASH_COMMANDS.map((command) => command.name)).toEqual(MAIN_NAMES);
  });
});
