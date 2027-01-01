import { describe, expect, it } from 'vitest';
import { buildBotThreadHtml, latestRunOf } from '../../../../webui/src/bot-thread.ts';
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
  prompt: 'Run tests in an isolated git worktree and report regressions.',
  status: 'completed',
  summary: 'All 2 tests passed in isolated worktree.',
  worktreePath: '/tmp/wt-reviewer',
  startedAt: '2026-12-31T12:01:00.000Z',
  finishedAt: '2026-12-31T12:01:05.000Z',
  ...overrides,
});

const rowsOf = (html: string): string[] => [...html.matchAll(/<div class="mbot-msg-row (user|bot)">[\s\S]*?<\/div>\s*<\/div>/g)].map((m) => m[0]);

describe('MomongaBot thread rendering', () => {
  it('shows the optimistic initial prompt with typing dots immediately after Create Bot', () => {
    const html = buildBotThreadHtml({
      bot: makeBot('Run tests in an isolated git worktree and report regressions.'),
      runs: [],
      pendingApprovals: [],
      pendingOptimisticPrompt: {
        botId: 'bot-1',
        text: 'Run tests in an isolated git worktree and report regressions.',
      },
    });

    expect(html).toContain('mbot-time-divider');
    const rows = rowsOf(html);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('mbot-msg-row user');
    expect(rows[0]).toContain('Run tests in an isolated git worktree and report regressions.');
    expect(rows[1]).toContain('mbot-msg-row bot');
    expect(rows[1]).toContain('mbot-typing');
  });

  it('shows the completed initial run once with real bot reply and Changes & Proof (no duplicate instruction bubble)', () => {
    const html = buildBotThreadHtml({
      bot: makeBot('Run tests in an isolated git worktree and report regressions.'),
      runs: [makeRun()],
      pendingApprovals: [],
    });

    const userMatches = [...html.matchAll(/<div class="mbot-msg-row user"><div class="mbot-bubble mbot-bubble-user">([^<]*)<\/div><\/div>/g)].map((m) => m[1]);
    expect(userMatches).toEqual(['Run tests in an isolated git worktree and report regressions.']);
    expect(html).toContain('All 2 tests passed in isolated worktree.');
    expect(html).toContain('Changes &amp; Proof');
  });

  it('preserves chronological order even when API returns runs newest-first', () => {
    const first = makeRun();
    const second = makeRun({
      id: 'run-2',
      prompt: 'Summarize what changed and confirm we are ready to ship.',
      summary: 'Isolated worktree is clean and ready to ship.',
      startedAt: '2026-12-31T12:02:00.000Z',
      finishedAt: '2026-12-31T12:02:05.000Z',
    });
    // bot-service.ts returns runs newest-first via .reverse().
    const html = buildBotThreadHtml({
      bot: makeBot('Run tests in an isolated git worktree and report regressions.'),
      runs: [second, first],
      pendingApprovals: [],
    });

    const userMatches = [...html.matchAll(/<div class="mbot-msg-row user"><div class="mbot-bubble mbot-bubble-user">([^<]*)<\/div><\/div>/g)].map((m) => m[1]);
    expect(userMatches).toEqual([
      'Run tests in an isolated git worktree and report regressions.',
      'Summarize what changed and confirm we are ready to ship.',
    ]);
    const r1 = html.indexOf('All 2 tests passed in isolated worktree.');
    const u2 = html.indexOf('Summarize what changed and confirm we are ready to ship.');
    const r2 = html.indexOf('Isolated worktree is clean and ready to ship.');
    expect(r1).toBeGreaterThan(-1);
    expect(r1).toBeLessThan(u2);
    expect(u2).toBeLessThan(r2);
    expect(latestRunOf([second, first])?.id).toBe('run-2');
  });

  it('renders an empty thread when there are no runs and no optimistic prompt even if instructions are set', () => {
    const html = buildBotThreadHtml({
      bot: makeBot('Run tests in an isolated git worktree and report regressions.'),
      runs: [],
      pendingApprovals: [],
    });
    expect(html).toBe('');
  });
});
