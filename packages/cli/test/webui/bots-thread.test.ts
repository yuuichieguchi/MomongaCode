import { describe, expect, it } from 'vitest';
import { buildBotThreadHtml, latestRunOf } from '../../../../webui/src/bot-thread.ts';
import type { BotInboxItem, BotRecord, BotRunRecord } from '../../../../webui/src/types.ts';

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
  diffSummary: '1 modified file(s)',
  startedAt: '2026-12-31T12:01:00.000Z',
  finishedAt: '2026-12-31T12:01:05.000Z',
  ...overrides,
});

const rowsOf = (html: string): string[] => [...html.matchAll(/<div class="mbot-msg-row (user|bot)">[\s\S]*?<\/div>\s*<\/div>/g)].map((m) => m[0]);

describe('MomongaBot thread rendering', () => {
  it('shows ready card with collapsible system instructions when no runs exist (1A)', () => {
    const html = buildBotThreadHtml({
      bot: makeBot('Report test regressions concisely.'),
      runs: [],
      pendingApprovals: [],
    });

    expect(html).toContain('mbot-empty-thread-card');
    expect(html).toContain('Reviewer is ready');
    expect(html).toContain('System instructions');
    expect(html).toContain('Report test regressions concisely.');
    expect(html).not.toContain('mbot-bubble-user');
    expect(html).not.toContain('mbot-bubble-bot');
  });

  it('shows the optimistic prompt with typing dots immediately after send', () => {
    const html = buildBotThreadHtml({
      bot: makeBot('Check tests.'),
      runs: [],
      pendingApprovals: [],
      pendingOptimisticPrompt: {
        botId: 'bot-1',
        text: 'Run tests in an isolated git worktree and report regressions.',
      },
    });

    const rows = rowsOf(html);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('mbot-msg-row user');
    expect(rows[1]).toContain('mbot-typing');
  });

  it('shows Changes & Proof card only when diffSummary is non-empty', () => {
    const withDiff = buildBotThreadHtml({
      bot: makeBot('Check tests.'),
      runs: [makeRun({ diffSummary: '2 modified file(s)' })],
      pendingApprovals: [],
    });
    expect(withDiff).toContain('Changes &amp; Proof');
    expect(withDiff).toContain('2 modified file(s)');

    const base = makeRun();
    delete (base as { diffSummary?: string }).diffSummary;
    const noDiff = buildBotThreadHtml({
      bot: makeBot('Check tests.'),
      runs: [base],
      pendingApprovals: [],
    });
    expect(noDiff).not.toContain('Changes &amp; Proof');
  });

  it('renders alert, error, and handoff inbox items inline chronologically (3A) and skipped runs neutrally', () => {
    const systemItems: BotInboxItem[] = [
      {
        id: 'sys-1',
        kind: 'alert',
        botId: 'bot-1',
        botName: 'Reviewer',
        title: 'Routine auto-paused',
        detail: '3 consecutive failures',
        read: false,
        createdAt: '2026-12-31T12:01:30.000Z',
      },
      {
        id: 'sys-2',
        kind: 'handoff',
        botId: 'bot-1',
        botName: 'Reviewer',
        title: 'Handoff from Planner',
        detail: 'Check PR',
        read: false,
        createdAt: '2026-12-31T12:02:30.000Z',
      },
    ];
    const skippedRun = makeRun({ id: 'run-2', status: 'skipped', summary: 'Daily budget reached', startedAt: '2026-12-31T12:02:00.000Z' });
    delete (skippedRun as { diffSummary?: string }).diffSummary;
    const html = buildBotThreadHtml({
      bot: makeBot('Check tests.'),
      runs: [
        makeRun({ id: 'run-1', startedAt: '2026-12-31T12:01:00.000Z' }),
        skippedRun,
      ],
      pendingApprovals: [],
      systemItems,
    });

    const i1 = html.indexOf('All 2 tests passed');
    const s1 = html.indexOf('Routine auto-paused');
    const i2 = html.indexOf('Daily budget reached');
    const s2 = html.indexOf('Handoff from Planner');
    expect(i1).toBeGreaterThan(-1);
    expect(i1).toBeLessThan(s1);
    expect(s1).toBeLessThan(i2);
    expect(i2).toBeLessThan(s2);
    expect(html).toContain('mbot-bubble-skipped');
    expect(html).toContain('mbot-system-card alert');
    expect(html).toContain('mbot-system-card handoff');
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
    const html = buildBotThreadHtml({
      bot: makeBot('Check tests.'),
      runs: [second, first],
      pendingApprovals: [],
    });

    const r1 = html.indexOf('All 2 tests passed in isolated worktree.');
    const u2 = html.indexOf('Summarize what changed and confirm we are ready to ship.');
    const r2 = html.indexOf('Isolated worktree is clean and ready to ship.');
    expect(r1).toBeGreaterThan(-1);
    expect(r1).toBeLessThan(u2);
    expect(u2).toBeLessThan(r2);
    expect(latestRunOf([second, first])?.id).toBe('run-2');
  });
});
