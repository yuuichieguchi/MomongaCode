import { describe, expect, it } from 'vitest';
import { formatBotInbox, formatBotStatus, formatBotTriggerResponse } from '../src/commands/bot.ts';
import { DEFAULT_SLASH_COMMANDS } from '../src/tui/commands/index.ts';

describe('bot CLI & TUI command', () => {
  it('registers /bot slash command with subcommands', () => {
    const cmd = DEFAULT_SLASH_COMMANDS.find((c) => c.name === 'bot');
    expect(cmd).toBeDefined();
    expect(cmd?.subcommands?.map((s) => s.name)).toContain('inbox');
    expect(cmd?.subcommands?.map((s) => s.name)).toContain('approve');
  });

  it('formats bot status, inbox, and trigger responses cleanly', () => {
    const statusText = formatBotStatus({
      pausedAll: false,
      activeBots: 1,
      runningBotRuns: 0,
      pendingApprovals: 1,
      unreadInbox: 1,
      bots: [
        {
          id: 'b1',
          name: 'reviewer',
          role: 'specialist',
          description: '',
          instructions: '',
          cwd: '/tmp/proj',
          permissionMode: 'auto',
          worktreeMode: 'isolated',
          overlapPolicy: 'skip',
          skills: [],
          mcpServers: [],
          maxHandoffHops: 5,
          approvalTimeoutHours: 24,
          paused: false,
          dailySpendUsd: 0.01,
          dailySpendDate: '2026-12-31',
          createdAt: '2026-12-31T00:00:00.000Z',
          updatedAt: '2026-12-31T00:00:00.000Z',
        },
      ],
      routines: [],
      runs: [],
      inbox: [],
    });
    expect(statusText).toContain('reviewer (specialist)');
    expect(statusText).toContain('mode=auto');
    expect(formatBotInbox([])).toBe('Bot inbox is empty.');
    expect(formatBotTriggerResponse({ accepted: true, dryRun: true, status: 'dry_run', message: 'ok' })).toBe('[dry-run] dry_run: ok');
  });
});
