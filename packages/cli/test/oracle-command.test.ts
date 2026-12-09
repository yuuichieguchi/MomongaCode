import { describe, expect, it, vi } from 'vitest';
import {
  formatOracleCheckResponse,
  formatOracleEvolveResponse,
  formatOracleListResponse,
  formatOracleMutateResponse,
} from '../src/commands/oracle.ts';
import { createSlashRegistry } from '../src/tui/slash.ts';
import { DEFAULT_SLASH_COMMANDS } from '../src/tui/commands/index.ts';
import { contextOf } from './tui/slash-context.ts';

describe('/oracle slash command and CLI formatters', () => {
  it('formats list, evolve, check, and mutate responses cleanly', () => {
    const listText = formatOracleListResponse({
      root: '/repo',
      storePath: '/repo/.momonga/oracles.json',
      activeCount: 1,
      demotedCount: 0,
      candidateCount: 0,
      summary: 'CodeGraph oracles: 1 active, 0 demoted, 0 candidate (1 total).',
      rules: [
        {
          id: 'co_change:src/protocol/->src/client/contract.js',
          kind: 'co_change',
          lifecycle: 'active',
          origin: 'git_history',
          supportCount: 3,
          falsePositiveCount: 0,
          overrideCount: 0,
          sourcePrefix: 'src/protocol/',
          targetPath: 'src/client/contract.js',
        },
      ],
    });
    expect(listText).toContain('co_change:src/protocol/->src/client/contract.js');
    expect(listText).toContain('[active]');

    const evolveText = formatOracleEvolveResponse({
      root: '/repo',
      storePath: '/repo/.momonga/oracles.json',
      dryRun: true,
      commitsScanned: 5,
      candidatesMined: 2,
      promotedCount: 1,
      demotedCount: 1,
      rules: [],
      summary: '[dry-run] Scanned 5 commit(s): mined 2 candidate(s), promoted 1 (FP=0), demoted 1; stored 1 rule(s).',
    });
    expect(evolveText).toContain('[dry-run]');

    const checkText = formatOracleCheckResponse({
      root: '/repo',
      passed: false,
      activeRulesCount: 1,
      violations: [
        {
          ruleId: 'forbid_edge:src/core/->src/ui/',
          kind: 'forbid_edge',
          message: '[ORACLE forbid_edge] Forbidden edge',
          affectedPaths: ['src/core/a.js'],
        },
      ],
      delta: null,
      summary: 'OracleCheck found 1 violation(s).',
    });
    expect(checkText).toContain('forbid_edge:src/core/->src/ui/');
    expect(checkText).toContain('src/core/a.js');

    const mutateText = formatOracleMutateResponse({
      root: '/repo',
      storePath: '/repo/.momonga/oracles.json',
      summary: 'Overrode oracle "forbid_edge:src/core/->src/ui/" -> demoted (overrideCount=1).',
      rule: {
        id: 'forbid_edge:src/core/->src/ui/',
        kind: 'forbid_edge',
        lifecycle: 'demoted',
        origin: 'git_history',
        supportCount: 2,
        falsePositiveCount: 0,
        overrideCount: 1,
        fromPrefix: 'src/core/',
        toPrefix: 'src/ui/',
      },
    });
    expect(mutateText).toContain('override=1');
  });

  it('routes /oracle subcommands through TuiBackend cleanly', async () => {
    const registry = createSlashRegistry(DEFAULT_SLASH_COMMANDS);
    const listOracles = vi.fn(async () => ({
      root: '/repo',
      storePath: '/repo/.momonga/oracles.json',
      rules: [],
      activeCount: 0,
      demotedCount: 0,
      candidateCount: 0,
      summary: 'No CodeGraph oracles stored.',
    }));
    const evolveOracles = vi.fn(async () => ({
      root: '/repo',
      storePath: '/repo/.momonga/oracles.json',
      dryRun: true,
      commitsScanned: 4,
      candidatesMined: 1,
      promotedCount: 1,
      demotedCount: 0,
      rules: [],
      summary: '[dry-run] Scanned 4 commit(s).',
    }));
    const checkOracles = vi.fn(async () => ({
      root: '/repo',
      passed: true,
      activeRulesCount: 1,
      violations: [],
      delta: null,
      summary: 'OracleCheck passed.',
    }));
    const mutateOracle = vi.fn(async () => ({
      root: '/repo',
      storePath: '/repo/.momonga/oracles.json',
      rule: {
        id: 'impact_verified:src/',
        kind: 'impact_verified' as const,
        lifecycle: 'demoted' as const,
        origin: 'git_history' as const,
        supportCount: 2,
        falsePositiveCount: 0,
        overrideCount: 1,
        scopePrefix: 'src/',
      },
      summary: 'Overrode oracle "impact_verified:src/".',
    }));

    const infos: string[] = [];
    const { context: base } = contextOf({ info: (text) => void infos.push(text) });
    const ctx = { ...base, backend: { ...base.backend, listOracles, evolveOracles, checkOracles, mutateOracle } };
    const oracleCommand = registry.find('oracle')!;

    await oracleCommand.run('', ctx);
    expect(listOracles).toHaveBeenCalledTimes(1);

    await oracleCommand.run('evolve --commits 10 --dry-run', ctx);
    expect(evolveOracles).toHaveBeenCalledWith({ maxCommits: 10, dryRun: true }, expect.any(AbortSignal));

    await oracleCommand.run('check --include-inactive', ctx);
    expect(checkOracles).toHaveBeenCalledWith({ sinceHead: true, includeInactive: true }, expect.any(AbortSignal));

    await oracleCommand.run('override impact_verified:src/', ctx);
    expect(mutateOracle).toHaveBeenCalledWith({ ruleId: 'impact_verified:src/', action: 'override' }, expect.any(AbortSignal));

    expect(infos.some((line) => line.includes('No CodeGraph oracles stored'))).toBe(true);
    expect(infos.some((line) => line.includes('OracleCheck passed'))).toBe(true);
  });
});
