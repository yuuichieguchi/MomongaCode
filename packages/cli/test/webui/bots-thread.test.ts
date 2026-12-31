import { describe, expect, it } from 'vitest';
import { buildBotThreadHtml } from '../../../../webui/src/bot-thread.ts';
import type { BotRecord, BotRunRecord } from '../../../../webui/src/types.ts';

const makeBot = (instructions: string): BotRecord => ({
  id: 'bot-1',
  name: 'Reviewer',
  role: 'specialist',
  description: '',
  instructions,
  cwd: '/tmp/repo',
  permissionMode: 'auto',
  worktreeMode: 'isolated',
  overlapPolicy: 'skip',
  skills: [],
  mcpServers: [],
  maxHandoffHops: 5,
  approvalTimeoutHours: 24,
  paused: false,
  dailySpendUsd: 0,
  createdAt: '2026-12-31T12:00:00.000Z',
  updatedAt: '2026-12-31T12:00:00.000Z',
});

const makeRun = (overrides: Partial<BotRunRecord> = {}): BotRunRecord => ({
  id: 'run-1',
  botId: 'bot-1',
  botName: 'Reviewer',
  triggerKind: 'manual',
  prompt: 'Run the test suite in an isolated worktree and check for regressions.',
  status: 'completed',
  summary: 'All 2 tests passed in isolated worktree.',
  worktreePath: '/tmp/wt-reviewer',
  startedAt: '2026-12-31T12:01:00.000Z',
  finishedAt: '2026-12-31T12:01:05.000Z',
  ...overrides,
});

const rowsOf = (html: string): string[] => [...html.matchAll(/<div class="mbot-msg-row (user|bot)">[\s\S]*?<\/div>\s*<\/div>/g)].map((m) => m[0]);

describe('MomongaBot thread rendering', () => {
  it('renders bot instructions immediately as the first user bubble on the right with zero bot bubbles', () => {
    const html = buildBotThreadHtml({
      bot: makeBot('Run tests in an isolated git worktree and report regressions.'),
      runs: [],
      pendingApprovals: [],
    });

    expect(html).toContain('mbot-time-divider');
    const rows = rowsOf(html);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('mbot-msg-row user');
    expect(rows[0]).toContain('Run tests in an isolated git worktree and report regressions.');
    expect(html).not.toContain('mbot-msg-row bot');
  });

  it('keeps the initial instructions user bubble when a follow-up message is optimistically pending', () => {
    const html = buildBotThreadHtml({
      bot: makeBot('Run tests in an isolated git worktree and report regressions.'),
      runs: [],
      pendingApprovals: [],
      pendingOptimisticPrompt: {
        botId: 'bot-1',
        text: 'Check src/app.test.mjs now.',
      },
    });

    const rows = rowsOf(html);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('mbot-msg-row user');
    expect(rows[0]).toContain('Run tests in an isolated git worktree and report regressions.');
    expect(rows[1]).toContain('mbot-msg-row user');
    expect(rows[1]).toContain('Check src/app.test.mjs now.');
    expect(rows[2]).toContain('mbot-msg-row bot');
    expect(rows[2]).toContain('mbot-typing');
  });

  it('keeps the initial instructions user bubble after the bot finishes replying and shows Changes & Proof', () => {
    const html = buildBotThreadHtml({
      bot: makeBot('Run tests in an isolated git worktree and report regressions.'),
      runs: [makeRun()],
      pendingApprovals: [],
    });

    const userMatches = [...html.matchAll(/<div class="mbot-msg-row user"><div class="mbot-bubble mbot-bubble-user">([^<]*)<\/div><\/div>/g)].map((m) => m[1]);
    expect(userMatches).toEqual([
      'Run tests in an isolated git worktree and report regressions.',
      'Run the test suite in an isolated worktree and check for regressions.',
    ]);
    expect(html).toContain('All 2 tests passed in isolated worktree.');
    expect(html).toContain('Changes &amp; Proof');
    const firstUserIdx = html.indexOf('Run tests in an isolated git worktree and report regressions.');
    const secondUserIdx = html.indexOf('Run the test suite in an isolated worktree and check for regressions.');
    const botReplyIdx = html.indexOf('All 2 tests passed in isolated worktree.');
    expect(firstUserIdx).toBeGreaterThan(-1);
    expect(firstUserIdx).toBeLessThan(secondUserIdx);
    expect(secondUserIdx).toBeLessThan(botReplyIdx);
  });

  it('renders an empty thread when instructions are blank and there are no runs', () => {
    const html = buildBotThreadHtml({
      bot: makeBot('   '),
      runs: [],
      pendingApprovals: [],
    });
    expect(html).toBe('');
  });
});
