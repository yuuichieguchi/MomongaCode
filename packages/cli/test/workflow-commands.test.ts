import { describe, expect, it, vi } from 'vitest';
import {
  advisorConsultCommand,
  formatAdvisorResponse,
  formatForkResponse,
  formatUndoResponse,
  formatWorktreeResponse,
  parseUndoScope,
} from '../src/commands/workflow.ts';
import { formatMcpQuotaStatus } from '../src/commands/mcp.ts';
import { formatJobWatch } from '../src/commands/jobs.ts';
import { contextGraph, formatCodeGraphResponse } from '../src/commands/context.ts';
import { createSlashRegistry } from '../src/tui/slash.ts';
import { DEFAULT_SLASH_COMMANDS } from '../src/tui/commands/index.ts';
import { contextOf } from './tui/slash-context.ts';

describe('Workflow CLI formatters and TUI slash commands (/undo, /fork, /worktree, /advisor, /delegate --worktree)', () => {
  it('formats undo, fork, worktree, advisor, mcp status, and job watch outputs cleanly', () => {
    expect(parseUndoScope('both')).toBe('both');
    expect(() => parseUndoScope('invalid')).toThrow(/--scope must be one of/);

    const undoText = formatUndoResponse({
      dryRun: false,
      scope: 'both',
      turns: 1,
      targetRunIds: ['run_2'],
      preservedRunsCount: 1,
      revertedFiles: [{ path: 'src/a.ts', action: 'restored' }],
      newSessionId: 'sess_rewound',
      summary: 'Undid 1 turn(s).',
    });
    expect(undoText).toContain('Undid 1 turn(s).');
    expect(undoText).toContain('restored  src/a.ts');
    expect(undoText).toContain('momonga --resume sess_rewound');

    const forkText = formatForkResponse({
      dryRun: false,
      sourceSessionId: 'sess_1',
      forkedSessionId: 'sess_fork_2',
      keptRunsCount: 2,
      droppedRunsCount: 1,
      branchSummary: 'Condensed summary of 1 dropped exploratory turn(s)',
      summary: 'Created forked session sess_fork_2.',
    });
    expect(forkText).toContain('sess_fork_2');
    expect(forkText).toContain('Condensed summary');

    const wtText = formatWorktreeResponse({
      action: 'list',
      root: '/repo',
      worktrees: [
        {
          path: '/repo/.momonga/worktrees/feat-1',
          branch: 'momonga/feat-1',
          head: 'abcdef1234567890',
          bare: false,
          detached: false,
          dirty: false,
          managed: true,
          activeSessionIds: ['s1'],
          pr: { number: 19, state: 'open', title: 'Feat 1', url: 'https://github.com/acme/repo/pull/19' },
        },
      ],
      summary: '1 worktree(s) in /repo.',
    });
    expect(wtText).toContain('momonga/feat-1');
    expect(wtText).toContain('PR #19 [open]');

    const advText = formatAdvisorResponse({
      model: 'claude-opus-advisor',
      advice: 'Check lock ordering.',
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      costUsd: 0.0025,
      sovereign: true,
      sovereignReceipt: {
        status: 'proved',
        solver: 'z3 4.13',
        payloadSha256: '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
        checkedConfidentialCount: 14,
        redactedLiteralsCount: 5,
        alphaRenamedSymbolsCount: 9,
        anonymizedModulesCount: 2,
        rawBytes: 2000,
        declassifiedBytes: 900,
        tokenReductionRatio: 0.55,
      },
    });
    expect(advText).toContain('[Advisor: claude-opus-advisor (120 tokens, $0.0025)]');
    expect(advText).toContain('[Sovereign Z3 proved: 14 confidential term(s) checked, 9 symbol(s) alpha-renamed');

    const mcpText = formatMcpQuotaStatus({
      maxMemoryMb: 2048,
      idleReapMs: 1_800_000,
      totalRssMb: 512.4,
      servers: [
        {
          name: 'ts-mcp',
          poolSessionKey: 'pool_abc',
          transport: 'stdio',
          connected: true,
          pid: 1234,
          rssMb: 512.4,
          maxMemoryMb: 2048,
          overMemoryBound: false,
          idleMs: 5000,
          idleReapMs: 1_800_000,
          idleEligible: false,
          lastActivityAt: 1000,
        },
      ],
    });
    expect(mcpText).toContain('ts-mcp');
    expect(mcpText).toContain('512.4 MB');

    const watchText = formatJobWatch({
      jobId: 'bash_1',
      outcome: 'matched',
      status: 'running',
      matches: ['Server listening on 3000'],
      nextOffset: 64,
      totalBytes: 64,
      summary: 'Job bash_1 matched 1 line(s).',
    });
    expect(watchText).toContain('outcome=matched');
    expect(watchText).toContain('Server listening on 3000');

    const graphText = formatCodeGraphResponse(
      {
        root: '/repo',
        graphDigest: 'deadbeef1234',
        scannedFilesCount: 2,
        totalSymbolsCount: 5,
        exportedSymbolsCount: 3,
        edgesCount: 1,
        rawBytes: 4000,
        skeletonBytes: 800,
        estimatedRawTokens: 1000,
        estimatedSkeletonTokens: 200,
        tokenReductionRatio: 0.8,
        modules: [],
        edges: [],
        delta: {
          baselineLabel: 'HEAD (abc123)',
          addedModules: [],
          removedModules: [],
          modifiedModules: ['src/core.ts'],
          unchangedModulesCount: 1,
          mutatedSymbols: [
            {
              modulePath: 'src/core.ts',
              symbolName: 'computeScore',
              kind: 'function',
              exported: true,
              change: 'signature_changed',
            },
          ],
          impactedModules: ['src/core.ts', 'src/api.ts'],
          cachedSymbolsReusedCount: 4,
        },
        skeleton: '## src/core.ts (typescript #12345678)',
        summary: 'Indexed 2 module(s).',
      },
      true,
    );
    expect(graphText).toContain('80% reduction');
    expect(graphText).toContain('[signature_changed] src/core.ts#computeScore');
    expect(graphText).toContain('## src/core.ts (typescript #12345678)');
  });

  it('executes /undo, /fork, /worktree, /advisor, and /delegate --worktree in the TUI slash registry', async () => {
    const registry = createSlashRegistry(DEFAULT_SLASH_COMMANDS);
    const resumed: string[] = [];
    const startedRuns: Array<{ text: string; options: unknown }> = [];
    const infos: string[] = [];

    const { context: base } = contextOf({
      info: (text) => void infos.push(text),
      startRun: async (text, options) => {
        startedRuns.push({ text, options });
      },
    });
    const ctx = {
      ...base,
      sessions: {
        ...base.sessions,
        current: () => 'sess_current',
        resume: async (id: string) => {
          resumed.push(id);
        },
      },
      backend: {
        ...base.backend,
        undoSession: vi.fn(async () => ({
          dryRun: false,
          scope: 'both' as const,
          turns: 1,
          targetRunIds: ['r2'],
          preservedRunsCount: 1,
          revertedFiles: [],
          newSessionId: 'sess_after_undo',
          summary: 'Undid 1 turn(s).',
        })),
        forkSession: vi.fn(async () => ({
          dryRun: false,
          sourceSessionId: 'sess_current',
          forkedSessionId: 'sess_forked',
          keptRunsCount: 1,
          droppedRunsCount: 1,
          branchSummary: 'Dropped 1 turn.',
          summary: 'Created forked session sess_forked.',
        })),
        manageWorktree: vi.fn(async (req) => ({
          action: req.action,
          root: '/repo',
          ...(req.action === 'create' ? { createdPath: `/repo/.momonga/worktrees/${req.name}` } : {}),
          worktrees: [],
          summary: req.action === 'create' ? `Created worktree /repo/.momonga/worktrees/${req.name}.` : '0 worktree(s).',
        })),
        consultAdvisor: vi.fn(async (req) => ({
          model: 'advisor-pro',
          advice: `Answer to: ${req.question}`,
          inputTokens: 50,
          outputTokens: 25,
          totalTokens: 75,
          costUsd: null,
        })),
      },
    };

    await registry.find('undo')!.run('1', ctx);
    expect(resumed).toContain('sess_after_undo');

    await registry.find('fork')!.run('--keep-turns 1', ctx);
    expect(resumed).toContain('sess_forked');

    await registry.find('worktree')!.run('', ctx);
    expect(ctx.backend.manageWorktree).toHaveBeenCalledWith({ action: 'list', includePullRequests: true }, expect.any(AbortSignal));

    await registry.find('advisor')!.run('--sovereign --file src/index.ts Why is lock contention high?', ctx);
    expect(ctx.backend.consultAdvisor).toHaveBeenCalledWith(
      { question: 'Why is lock contention high?', focusFiles: ['src/index.ts'], sovereign: true },
      expect.any(AbortSignal),
    );
    expect(infos.some((line) => line.includes('Answer to: Why is lock contention high?'))).toBe(true);

    await registry.find('delegate')!.run('--worktree=iso-fix autonomous Fix flaky test', ctx);
    expect(ctx.backend.manageWorktree).toHaveBeenCalledWith(
      { action: 'create', name: 'iso-fix', includePullRequests: false },
      expect.any(AbortSignal),
    );
    expect(startedRuns).toHaveLength(1);
    expect(startedRuns[0]?.text).toContain('/repo/.momonga/worktrees/iso-fix');
    expect(startedRuns[0]?.options).toEqual({ mandate: { profile: 'autonomous' } });
  });

  it('surfaces 0-module guidance notes in formatCodeGraphResponse and rejects unknown or excess /advisor flags cleanly', async () => {
    const emptyGraphText = formatCodeGraphResponse(
      {
        root: '/repo/docs-only',
        graphDigest: 'e3b0c44298fc1c14',
        scannedFilesCount: 0,
        totalSymbolsCount: 0,
        exportedSymbolsCount: 0,
        edgesCount: 0,
        rawBytes: 0,
        skeletonBytes: 0,
        estimatedRawTokens: 0,
        estimatedSkeletonTokens: 0,
        tokenReductionRatio: 0,
        modules: [],
        edges: [],
        delta: null,
        skeleton: null,
        summary: 'No supported source files were found in /repo/docs-only (found only unsupported extension(s): .md). Supported languages: typescript, javascript, python.',
      },
      false,
    );
    expect(emptyGraphText).toContain('note: No supported source files were found in /repo/docs-only');
    expect(emptyGraphText).toContain('Supported languages:');

    const registry = createSlashRegistry(DEFAULT_SLASH_COMMANDS);
    const infos: string[] = [];
    const { context: base } = contextOf({
      info: (text) => void infos.push(text),
    });
    const consultAdvisor = vi.fn(async (req) => ({
      model: 'advisor-pro',
      advice: `OK:${req.question}`,
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      costUsd: null,
    }));
    const ctx = {
      ...base,
      sessions: { ...base.sessions, current: () => 'sess_1' },
      backend: { ...base.backend, consultAdvisor },
    };

    await registry.find('advisor')!.run('--soverign Why is this failing?', ctx);
    expect(consultAdvisor).not.toHaveBeenCalled();
    expect(infos.at(-1)).toContain('unknown option "--soverign"');

    await registry.find('advisor')!.run(
      '--file a.ts --file b.ts --file c.ts --file d.ts --file e.ts --file f.ts Check all six',
      ctx,
    );
    expect(consultAdvisor).not.toHaveBeenCalled();
    expect(infos.at(-1)).toContain('at most 5 --file arguments');

    await registry.find('advisor')!.run(
      '--dry-run --file=src/a.ts --context="strict SLA" -- --unknown-flag-is-question',
      ctx,
    );
    expect(consultAdvisor).toHaveBeenCalledWith(
      {
        question: '--unknown-flag-is-question',
        context: 'strict SLA',
        focusFiles: ['src/a.ts'],
        dryRun: true,
      },
      expect.any(AbortSignal),
    );

    await registry.find('advisor')!.run('--from-stall', ctx);
    expect(consultAdvisor).toHaveBeenLastCalledWith(
      {
        fromStall: true,
      },
      expect.any(AbortSignal),
    );

    await registry.find('advisor')!.run('--from-stall --dry-run Why is this stuck?', ctx);
    expect(consultAdvisor).toHaveBeenLastCalledWith(
      {
        question: 'Why is this stuck?',
        fromStall: true,
        dryRun: true,
      },
      expect.any(AbortSignal),
    );

    await expect(
      advisorConsultCommand({} as never, {} as never, '   ', { focusFiles: [], json: false }),
    ).rejects.toThrow(/pass a question for the advisor model/);
    await expect(
      advisorConsultCommand({} as never, {} as never, 'check', {
        focusFiles: ['a', 'b', 'c', 'd', 'e', 'f'],
        json: false,
      }),
    ).rejects.toThrow(/at most 5 --file arguments/);
    await expect(
      advisorConsultCommand({} as never, {} as never, 'check', { focusFiles: ['  '], json: false }),
    ).rejects.toThrow(/--file path must not be empty/);
    await expect(
      contextGraph({} as never, {} as never, { focusPaths: ['  '] }),
    ).rejects.toThrow(/--focus path must not be empty/);
  });
});
