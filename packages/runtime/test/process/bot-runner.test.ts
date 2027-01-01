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

const makeRun = (prompt = 'Run tests'): BotRunRecord => ({
  id: 'run-1',
  botId: 'bot-1',
  botName: 'Reviewer',
  triggerKind: 'manual',
  prompt,
  status: 'running',
  hopCount: 0,
  startedAt: '2026-12-31T00:00:00.000Z',
});

const makeRunner = (finalText: string | undefined, opts?: { costUsd?: number; statusOut?: string; headBefore?: string; headAfter?: string }) => {
  const session = { id: 'sess-1', cwd: '/tmp/wt-1', model: 'old/model', permissionMode: 'manual', bypassAllowed: false };
  const addPendingContext = vi.fn();
  const setModel = vi.fn((_id: string, model: string) => ({ kind: 'ok', session: { ...session, model } }));
  const setPermissionMode = vi.fn((_id: string, permissionMode: string) => ({ kind: 'ok', session: { ...session, permissionMode } }));
  const store = {
    getSession: vi.fn((id: string) => (id === 'sess-1' ? session : undefined)),
    createSession: vi.fn(() => session),
    setModel,
    setPermissionMode,
    sessionFacts: { addPendingContext },
    createRunAndEnqueue: vi.fn(async () => ({ kind: 'created', run: { id: 'rt-run-1' } })),
    getRun: vi.fn(() => ({ id: 'rt-run-1', status: 'COMPLETED' })),
    pendingApprovalViews: vi.fn(async () => []),
    finalTextOf: vi.fn(() => finalText),
    requestCancel: vi.fn(async () => undefined),
  };
  let headCall = 0;
  const execCommand = vi.fn(async (_cmd: string, args: readonly string[]) => {
    if (args.includes('status')) {
      return { exitCode: 0, stdout: opts?.statusOut ?? '', stderr: '' };
    }
    headCall += 1;
    const oid = headCall === 1 ? (opts?.headBefore ?? 'aaa') : (opts?.headAfter ?? 'aaa');
    return { exitCode: 0, stdout: `${oid}\n`, stderr: '' };
  });
  const timers = {
    setTimeout: (cb: () => void) => setTimeout(cb, 0),
    clearTimeout: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
  };
  const runner = createRuntimeBotRunner({
    store: store as never,
    timers: timers as never,
    defaultModel: async () => 'fake/model',
    readRunCost: async () => opts?.costUsd,
    execCommand: execCommand as never,
    defaults: {
      runTimeoutMs: 60_000,
      limits: { maxSteps: 20, maxTotalTokens: 100_000, approvalTtlMs: 60_000, loopThreshold: 5 },
    },
  });
  return { runner, store, addPendingContext, setModel, setPermissionMode };
};

describe('createRuntimeBotRunner', () => {
  it('injects system instructions once per digest via SessionStart and sends only run.prompt as input (1A)', async () => {
    const { runner, store, addPendingContext } = makeRunner('  All 2 tests passed in isolated worktree.  ', {
      costUsd: 0.12,
      statusOut: 'M src/app.ts\n',
    });
    const bot = makeBot({ sessionId: 'sess-1', approvalTimeoutHours: 2 });
    const result = await runner.run(
      { bot, run: makeRun('Run tests'), memory: 'remember lint', worktreePath: '/tmp/wt-1', signal: new AbortController().signal },
      { onRunStarted: vi.fn(), onApprovalRequested: vi.fn(async () => undefined) },
    );

    expect(result.status).toBe('completed');
    expect(result.summary).toBe('All 2 tests passed in isolated worktree.');
    expect(result.costUsd).toBe(0.12);
    expect(result.worktreePath).toBe('/tmp/wt-1');
    expect(result.diffSummary).toBe('1 modified file(s)');

    expect(addPendingContext).toHaveBeenCalledTimes(1);
    expect(addPendingContext).toHaveBeenCalledWith('sess-1', expect.objectContaining({ event: 'SessionStart' }));
    const enqueueArgs = store.createRunAndEnqueue.mock.calls[0] as unknown as [string, { input: string; limits: { approvalTtlMs: number } }];
    expect(enqueueArgs[1].input).toBe('Run tests');
    expect(enqueueArgs[1].input).not.toContain('Check tests.');
    expect(enqueueArgs[1].limits.approvalTtlMs).toBe(2 * 3_600_000);

    // Second run with identical instructions/memory skips duplicate injection.
    await runner.run(
      { bot, run: makeRun('Follow up'), memory: 'remember lint', worktreePath: '/tmp/wt-1', signal: new AbortController().signal },
      { onRunStarted: vi.fn(), onApprovalRequested: vi.fn(async () => undefined) },
    );
    expect(addPendingContext).toHaveBeenCalledTimes(1);
  });

  it('syncs session model and permissionMode when bot settings change', async () => {
    const { runner, setModel, setPermissionMode } = makeRunner('ok');
    const bot = makeBot({ sessionId: 'sess-1', model: 'new/model', permissionMode: 'auto' });
    await runner.run(
      { bot, run: makeRun('ping'), memory: '', worktreePath: '/tmp/wt-1', signal: new AbortController().signal },
      { onRunStarted: vi.fn(), onApprovalRequested: vi.fn(async () => undefined) },
    );
    expect(setModel).toHaveBeenCalledWith('sess-1', 'new/model');
    expect(setPermissionMode).toHaveBeenCalledWith('sess-1', 'auto');
  });

  it('falls back to a completion message when finalTextOf is empty or undefined', async () => {
    const { runner: runnerEmpty } = makeRunner('   ');
    const resultEmpty = await runnerEmpty.run(
      { bot: makeBot(), run: makeRun(), memory: '', signal: new AbortController().signal },
      { onRunStarted: vi.fn(), onApprovalRequested: vi.fn(async () => undefined) },
    );
    expect(resultEmpty.summary).toBe('Bot "Reviewer" run completed (rt-run-1).');

    const { runner: runnerMissing } = makeRunner(undefined);
    const resultMissing = await runnerMissing.run(
      { bot: makeBot(), run: makeRun(), memory: '', signal: new AbortController().signal },
      { onRunStarted: vi.fn(), onApprovalRequested: vi.fn(async () => undefined) },
    );
    expect(resultMissing.summary).toBe('Bot "Reviewer" run completed (rt-run-1).');
  });

  it('cancels promptly without spinning when aborted while the runtime run is still RUNNING', async () => {
    const controller = new AbortController();
    const requestCancel = vi.fn(async () => undefined);
    const getRun = vi.fn(() => {
      if (getRun.mock.calls.length > 5) throw new Error('poll loop spun after abort');
      return { id: 'rt-run-1', status: 'RUNNING' };
    });
    const store = {
      getSession: vi.fn(() => undefined),
      createSession: vi.fn(() => ({ id: 'sess-1', cwd: '/tmp/repo', bypassAllowed: false })),
      createRunAndEnqueue: vi.fn(async () => ({ kind: 'created', run: { id: 'rt-run-1' } })),
      getRun,
      pendingApprovalViews: vi.fn(async () => []),
      finalTextOf: vi.fn(() => undefined),
      requestCancel,
    };
    const timers = {
      setTimeout: (cb: () => void) => {
        controller.abort();
        return setTimeout(cb, 10);
      },
      clearTimeout: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
    };
    const runner = createRuntimeBotRunner({
      store: store as never,
      timers: timers as never,
      defaultModel: async () => 'fake/model',
      defaults: {
        runTimeoutMs: 60_000,
        limits: { maxSteps: 20, maxTotalTokens: 100_000, approvalTtlMs: 60_000, loopThreshold: 5 },
      },
    });
    const result = await runner.run(
      { bot: makeBot(), run: makeRun('cancel me'), memory: '', signal: controller.signal },
      { onRunStarted: vi.fn(), onApprovalRequested: vi.fn(async () => undefined) },
    );
    expect(result.status).toBe('cancelled');
    expect(requestCancel).toHaveBeenCalledWith('rt-run-1');
    expect(getRun.mock.calls.length).toBeLessThanOrEqual(3);
  });
});
