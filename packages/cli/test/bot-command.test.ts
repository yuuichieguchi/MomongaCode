import { describe, expect, it } from 'vitest';
import {
  botCreateCommand,
  botPauseCommand,
  botResumeCommand,
  botRoutineAddCommand,
  formatBotInbox,
  formatBotStatus,
  formatBotTriggerResponse,
} from '../src/commands/bot.ts';
import type { CliPorts } from '../src/ports.ts';
import { DEFAULT_SLASH_COMMANDS } from '../src/tui/commands/index.ts';

const makePorts = (): { ports: CliPorts; err: () => string } => {
  const errChunks: string[] = [];
  const ports = {
    cwd: '/tmp/repo',
    interrupt: new AbortController().signal,
    writeStderr: (s: string) => errChunks.push(s),
    writeStdout: () => undefined,
  } as unknown as CliPorts;
  return { ports, err: () => errChunks.join('') };
};

describe('bot CLI & TUI command', () => {
  it('registers /bot slash command with remove, routine, inbox, approve, and deny subcommands', () => {
    const cmd = DEFAULT_SLASH_COMMANDS.find((c) => c.name === 'bot');
    expect(cmd).toBeDefined();
    const names = cmd?.subcommands?.map((s) => s.name) ?? [];
    expect(names).toContain('remove');
    expect(names).toContain('routine');
    expect(names).toContain('inbox');
    expect(names).toContain('approve');
    expect(names).toContain('deny');
  });

  it('refuses bare pause/resume, invalid budgets, and mutually exclusive routine trigger flags', async () => {
    const { ports } = makePorts();
    const paths = {} as never;
    expect(() => botPauseCommand(ports, paths, undefined, false, false)).toThrow(/--all/);
    expect(() => botResumeCommand(ports, paths, undefined, false, false)).toThrow(/--all/);
    expect(() => botCreateCommand(ports, paths, { name: 'bad', maxCostPerDayUsd: Number.NaN, json: false })).toThrow(/positive finite/);
    expect(() =>
      botRoutineAddCommand(
        ports,
        paths,
        { bot: 'b', name: 'r', prompt: 'p', cron: '0 9 * * *', every: 60, dryRun: false, json: false },
      ),
    ).toThrow(/only one trigger/);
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
