import { describe, expect, it } from 'vitest';
import { CODE_GRAPH_ORACLE_STORE_FORMAT } from '@momonga/protocol';
import {
  backtestAndPromoteOracles,
  encodeOracleStoreFile,
  evaluateOracles,
  mergeOracleRules,
  mineOracleCandidatesFromHistory,
  parseOracleStoreFile,
  recordOracleOverride,
  restoreOracleRule,
  ruleToView,
  viewToRule,
} from '@momonga/context';
import type { GraphOracleRule, HistoricalCommit } from '@momonga/context';

describe('context CodeGraph oracle store, merge, and lifecycle helpers', () => {
  const sampleRules: GraphOracleRule[] = [
    {
      id: 'co_change:src/protocol/->src/client/contract.js',
      kind: 'co_change',
      sourcePrefix: 'src/protocol/',
      targetPath: 'src/client/contract.js',
      requireExportedSignatureChange: true,
      lifecycle: 'active',
      supportCount: 3,
      falsePositiveCount: 0,
      overrideCount: 0,
      origin: 'git_history',
    },
    {
      id: 'forbid_edge:src/core/->src/ui/',
      kind: 'forbid_edge',
      fromPrefix: 'src/core/',
      toPrefix: 'src/ui/',
      lifecycle: 'active',
      supportCount: 4,
      falsePositiveCount: 0,
      overrideCount: 0,
      origin: 'git_history',
    },
    {
      id: 'impact_verified:src/',
      kind: 'impact_verified',
      scopePrefix: 'src/',
      lifecycle: 'demoted',
      supportCount: 2,
      falsePositiveCount: 1,
      overrideCount: 1,
      origin: 'failure_trace',
    },
  ];

  it('round-trips rules cleanly through encodeOracleStoreFile and parseOracleStoreFile', () => {
    const encoded = encodeOracleStoreFile(sampleRules);
    expect(encoded).toContain(CODE_GRAPH_ORACLE_STORE_FORMAT);
    const decoded = parseOracleStoreFile(encoded);
    expect(decoded).toEqual(sampleRules);
    expect(sampleRules.map(ruleToView).map((v) => viewToRule(v))).toEqual(sampleRules);
  });

  it('rejects invalid oracle store formats', () => {
    expect(() => parseOracleStoreFile(JSON.stringify({ format: 'wrong/1', rules: [] }))).toThrow(/Invalid CodeGraph oracle store format/);
    expect(() => parseOracleStoreFile(JSON.stringify({ format: CODE_GRAPH_ORACLE_STORE_FORMAT, rules: 'nope' }))).toThrow(/rules must be an array/);
  });

  it('preserves human overrides (overrideCount > 0) as demoted when merging newly mined rules, and supports restore', () => {
    const overridden = recordOracleOverride(sampleRules, 'forbid_edge:src/core/->src/ui/');
    const targetRule = overridden.find((r) => r.id === 'forbid_edge:src/core/->src/ui/')!;
    expect(targetRule.lifecycle).toBe('demoted');
    expect(targetRule.overrideCount).toBe(1);

    const freshIncoming: GraphOracleRule[] = [
      {
        id: 'forbid_edge:src/core/->src/ui/',
        kind: 'forbid_edge',
        fromPrefix: 'src/core/',
        toPrefix: 'src/ui/',
        lifecycle: 'active',
        supportCount: 8,
        falsePositiveCount: 0,
        overrideCount: 0,
        origin: 'git_history',
      },
    ];
    const merged = mergeOracleRules(overridden, freshIncoming);
    const preserved = merged.find((r) => r.id === 'forbid_edge:src/core/->src/ui/')!;
    expect(preserved.lifecycle).toBe('demoted');
    expect(preserved.overrideCount).toBe(1);
    expect(preserved.supportCount).toBe(8);

    const restored = restoreOracleRule(merged, 'forbid_edge:src/core/->src/ui/');
    expect(restored.find((r) => r.id === 'forbid_edge:src/core/->src/ui/')?.lifecycle).toBe('active');
  });

  it('mines, backtests, and evaluates rules on monorepo packages/ paths too', () => {
    const commits: HistoricalCommit[] = [
      {
        id: 'c1',
        message: 'init',
        files: {
          'packages/core/src/math.ts': 'export function add(a: number, b: number): number { return a + b; }\n',
          'packages/app/src/main.ts': "import { add } from '../../core/src/math.ts';\nexport const run = () => add(1, 2);\n",
        },
      },
      {
        id: 'c2',
        message: 'add sub',
        files: {
          'packages/core/src/math.ts': 'export function add(a: number, b: number): number { return a + b; }\nexport function sub(a: number, b: number): number { return a - b; }\n',
          'packages/app/src/main.ts': "import { add, sub } from '../../core/src/math.ts';\nexport const run = () => add(1, 2) + sub(3, 1);\n",
        },
      },
    ];

    const promoted = backtestAndPromoteOracles(mineOracleCandidatesFromHistory(commits), commits);
    const forbid = promoted.find((r) => r.kind === 'forbid_edge' && r.fromPrefix === 'packages/core/' && r.toPrefix === 'packages/app/');
    expect(forbid?.lifecycle).toBe('active');
    expect(forbid?.falsePositiveCount).toBe(0);

    const badEdit: Record<string, string> = {
      ...commits[1]!.files,
      'packages/core/src/math.ts': "import { run } from '../../app/src/main.ts';\nexport function add(a: number, b: number): number { return a + b + run(); }\n",
    };
    const report = evaluateOracles(promoted, commits[1]!.files, badEdit);
    expect(report.passed).toBe(false);
    expect(report.violations.some((v) => v.kind === 'forbid_edge')).toBe(true);
  });
});
