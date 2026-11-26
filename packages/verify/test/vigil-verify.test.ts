import { describe, expect, it } from 'vitest';
import { protectedSetFor, ruleEnforcementOf } from '@momonga/foundation';
import { NEVER_CANCELLED, testSecretLocations } from '@momonga/testkit';
import { formatReport, verdictOfReport, verifyPermissions, verifyVigilAndSkillGuard } from '../src/index.ts';
import type { Z3Api } from '../src/index.ts';
import { SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS, caseSensitiveFs, makeLayout, rulesOf, useZ3 } from './harness.ts';
import { hostFilesystemOf } from '@momonga/testkit';

const z3 = useZ3();

describe('Z3 verification of VIGIL contracts and SkillGuard reachability', () => {
  it('proves vigil-contracts and skill-guard-reach when security is enabled and contracts are valid', async () => {
    const layout = makeLayout();
    const rules = rulesOf(layout, [
      ['allow', 'Read(src/**)'],
      ['deny', 'Bash(curl:*)'],
    ]);
    const results = await verifyVigilAndSkillGuard(z3.engine().api, {
      rules,
      skills: [
        {
          name: 'safe-edit',
          policy: {
            tools: ['Read', 'Edit', 'Bash'],
            network: 'deny',
            trace: [
              { kind: 'forbid_flow', from: 'secret', to: 'network' },
              { kind: 'require_before', action: 'Edit', required: 'Read' },
            ],
          },
        },
      ],
      tracePolicies: [{ kind: 'forbid_flow', from: 'secret', to: 'external_sink' }],
      security: { vigil: true, skillGuard: 'fractional' },
      budgetMs: SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS,
      signal: NEVER_CANCELLED,
    });

    expect(results.map((r) => [r.id, r.verdict.status])).toEqual([
      ['vigil-contracts', 'proved'],
      ['skill-guard-reach', 'proved'],
    ]);
  });

  it('refutes skill-guard-reach when security.skillGuard is off', async () => {
    const layout = makeLayout();
    const results = await verifyVigilAndSkillGuard(z3.engine().api, {
      rules: rulesOf(layout, [['allow', 'Read(src/**)']]),
      skills: [],
      tracePolicies: [],
      security: { vigil: true, skillGuard: 'off' },
      budgetMs: SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS,
      signal: NEVER_CANCELLED,
    });
    const guard = results.find((r) => r.id === 'skill-guard-reach')!;
    expect(guard.verdict.status).toBe('refuted');
  });

  it('refutes vigil-contracts when a skill has policyError, vigil is off with contracts, or require_before is unsatisfiable', async () => {
    const layout = makeLayout();
    const badPolicy = await verifyVigilAndSkillGuard(z3.engine().api, {
      rules: [],
      skills: [{ name: 'bad', policyError: 'policy cannot declare allow' }],
      tracePolicies: [],
      security: { vigil: true, skillGuard: 'fractional' },
      budgetMs: SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS,
      signal: NEVER_CANCELLED,
    });
    expect(badPolicy[0]!.verdict.status).toBe('refuted');

    const vigilOff = await verifyVigilAndSkillGuard(z3.engine().api, {
      rules: [],
      skills: [],
      tracePolicies: [{ kind: 'forbid_flow', from: 'secret', to: 'network' }],
      security: { vigil: false, skillGuard: 'fractional' },
      budgetMs: SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS,
      signal: NEVER_CANCELLED,
    });
    expect(vigilOff[0]!.verdict.status).toBe('refuted');

    const unsatisfiableReq = await verifyVigilAndSkillGuard(z3.engine().api, {
      rules: [],
      skills: [
        {
          name: 'broken-req',
          policy: {
            tools: ['Bash'],
            trace: [{ kind: 'require_before', action: 'Bash', required: 'Read' }],
          },
        },
      ],
      tracePolicies: [],
      security: { vigil: true, skillGuard: 'fractional' },
      budgetMs: SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS,
      signal: NEVER_CANCELLED,
    });
    expect(unsatisfiableReq[0]!.verdict.status).toBe('refuted');
  });

  it('maps Z3 unknown result to unknown verdict fail-closed', async () => {
    const fakeSolver = {
      set: () => {},
      add: () => {},
      push: () => {},
      pop: () => {},
      check: async () => 'unknown',
      reasonUnknown: () => 'timeout',
    };
    const boolSort = {
      const: (name: string) => ({ eq: () => name }),
      val: (v: boolean) => v,
    };
    const fakeApi = {
      Context: class {
        Bool = boolSort;
        Solver = class {
          set = fakeSolver.set;
          add = fakeSolver.add;
          push = fakeSolver.push;
          pop = fakeSolver.pop;
          check = fakeSolver.check;
          reasonUnknown = fakeSolver.reasonUnknown;
        };
        Implies = () => 'imp';
        Not = () => 'not';
        And = () => 'and';
        Or = () => 'or';
      },
    } as unknown as Z3Api;

    const results = await verifyVigilAndSkillGuard(fakeApi, {
      rules: [],
      tracePolicies: [{ kind: 'forbid_flow', from: 'secret', to: 'network' }],
      security: { vigil: true, skillGuard: 'fractional' },
      budgetMs: 50,
    });
    expect(results[0]!.verdict.status).toBe('unknown');
    expect(results[1]!.verdict.status).toBe('unknown');
  });

  it('integrates vigil-contracts and skill-guard-reach into verifyPermissions, formatReport, and verdictOfReport', async () => {
    const layout = makeLayout();
    const fs = caseSensitiveFs();
    const rules = rulesOf(layout, [['allow', 'Read(src/**)']]);
    const report = await verifyPermissions(z3.engine().api, {
      rules,
      roots: [layout.project],
      mode: 'manual',
      home: layout.home,
      cwd: layout.project,
      protectedSet: await protectedSetFor([layout.project], fs),
      fs: hostFilesystemOf(fs),
      secretLocations: testSecretLocations(layout.home),
      deniedLocations: testSecretLocations(layout.home),
      exemptDirectory: null,
      enforcement: ruleEnforcementOf('none'),
      budgetMs: SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS,
      signal: NEVER_CANCELLED,
      unixSockets: { kind: 'not_limited' },
      skills: [{ name: 'ok', policy: { tools: ['Read'], network: 'deny' } }],
      tracePolicies: [{ kind: 'forbid_flow', from: 'secret', to: 'network' }],
      security: { vigil: true, skillGuard: 'fractional' },
    });

    expect(report.exitCode).toBe(0);
    expect(report.results.some((r) => r.id === 'vigil-contracts' && r.verdict.status === 'proved')).toBe(true);
    expect(report.results.some((r) => r.id === 'skill-guard-reach' && r.verdict.status === 'proved')).toBe(true);
    expect(formatReport(report)).toContain('vigil');
    expect(verdictOfReport(report, 'z3').verdict).toBe('proved');
  });
});
