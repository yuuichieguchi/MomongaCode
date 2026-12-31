import { describe, expect, it, vi } from 'vitest';
import type { BotRecord, BotRunRecord } from '@momonga/protocol';
import { createRuntimeBotRunner } from '../../src/process/bot-runner.ts';

const makeBot = (overrides: Partial<BotRecord> = {}): BotRecord => ({
  id: 'bot-1',
  name: 'Reviewer',
  role: 'specialist',
  description: '',
  instructions: 'Check tests.',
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
  dailySpendDate: '2026-12-31',
  createdAt: '2026-12-31T00:00:00.000Z',
  updatedAt: '2026-12-31T00:00:00.000Z',
  ...overrides,
});

const makeRun = (): BotRunRecord => ({
  id: 'run-1',
  botId: 'bot-1',
  botName: 'Reviewer',
  triggerKind: 'manual',
  prompt: 'Run tests',
  status: 'running',
  hopCount: 0,
  startedAt: '2026-12-31T00:00:00.000Z',
});

const makeRunner = (finalText: string | undefined) => {
  const store = {
    getSession: vi.fn(() => undefined),
    createSession: vi.fn(() => ({ id: 'sess-1', cwd: '/tmp/repo' })),
    createRunAndEnqueue: vi.fn(async () => ({ kind: 'created', run: { id: 'rt-run-1' } })),
    getRun: vi.fn(() => ({ id: 'rt-run-1', status: 'COMPLETED' })),
    pendingApprovalViews: vi.fn(async () => []),
    finalTextOf: vi.fn(() => finalText),
    requestCancel: vi.fn(async () => undefined),
  };
  const timers = {
    setTimeout: (cb: () => void) => setTimeout(cb, 0),
    clearTimeout: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
  };
  return createRuntimeBotRunner({
    store: store as never,
    timers: timers as never,
    defaultModel: async () => 'fake/model',
    defaults: {
      runTimeoutMs: 60_000,
      limits: { maxSteps: 20, maxTotalTokens: 100_000, approvalTtlMs: 60_000, loopThreshold: 5 },
    },
  });
};

describe('createRuntimeBotRunner summary text', () => {
  it('returns the final assistant reply text when present', async () => {
    const runner = makeRunner('  All 2 tests passed in isolated worktree.  ');
    const result = await runner.run(
      {
        bot: makeBot(),
        run: makeRun(),
        memory: '',
        worktreePath: '/tmp/wt-1',
        signal: new AbortController().signal,
      },
      {
        onRunStarted: vi.fn(),
        onApprovalRequested: vi.fn(async () => undefined),
      },
    );

    expect(result.status).toBe('completed');
    expect(result.summary).toBe('All 2 tests passed in isolated worktree.');
    expect(result.worktreePath).toBe('/tmp/wt-1');
  });

  it('falls back to a completion message when finalTextOf is empty or undefined', async () => {
    const runnerEmpty = makeRunner('   ');
    const resultEmpty = await runnerEmpty.run(
      { bot: makeBot(), run: makeRun(), memory: '', signal: new AbortController().signal },
      { onRunStarted: vi.fn(), onApprovalRequested: vi.fn(async () => undefined) },
    );
    expect(resultEmpty.summary).toBe('Bot "Reviewer" run completed (rt-run-1).');

    const runnerMissing = makeRunner(undefined);
    const resultMissing = await runnerMissing.run(
      { bot: makeBot(), run: makeRun(), memory: '', signal: new AbortController().signal },
      { onRunStarted: vi.fn(), onApprovalRequested: vi.fn(async () => undefined) },
    );
    expect(resultMissing.summary).toBe('Bot "Reviewer" run completed (rt-run-1).');
  });
});
