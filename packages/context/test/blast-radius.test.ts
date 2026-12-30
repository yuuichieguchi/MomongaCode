import { describe, expect, it } from 'vitest';
import {
  discoverImpactedTestPaths,
  graphFromFiles,
  inspectSingleFileBlastRadius,
} from '../src/index.ts';
import type { CoChangeOracleRule } from '../src/index.ts';

describe('inspectSingleFileBlastRadius', () => {
  it('skips loading the workspace when only a function body changes', async () => {
    let loaded = false;
    const report = await inspectSingleFileBlastRadius({
      relPath: 'src/pricing/tax.js',
      preContent: 'export function computeTotal(subtotal, rate) {\n  return subtotal * (1 + rate);\n}\n',
      postContent: 'export function computeTotal(subtotal, rate) {\n  return Math.round(subtotal * (1 + rate));\n}\n',
      loadWorkspaceAndRules: async () => {
        loaded = true;
        return { workspaceFiles: {}, activeRules: [] };
      },
    });
    expect(report).toBeNull();
    expect(loaded).toBe(false);
  });

  it('reports referencing callers, co-change targets, and arity mismatches when an export signature changes', async () => {
    const preTax = 'export function computeTotal(subtotal, rate) {\n  return subtotal * (1 + rate);\n}\n';
    const postTax = 'export function computeTotal(subtotal, rate, currency) {\n  return currency === "JPY" ? Math.round(subtotal * (1 + rate)) : subtotal * (1 + rate);\n}\n';
    const coChangeRule: CoChangeOracleRule = {
      id: 'co_change:src/pricing/->src/contracts/api.js',
      kind: 'co_change',
      sourcePrefix: 'src/pricing/',
      targetPath: 'src/contracts/api.js',
      requireExportedSignatureChange: true,
      lifecycle: 'active',
      supportCount: 2,
      falsePositiveCount: 0,
      overrideCount: 0,
      origin: 'git_history',
    };
    const report = await inspectSingleFileBlastRadius({
      relPath: 'src/pricing/tax.js',
      preContent: preTax,
      postContent: postTax,
      loadWorkspaceAndRules: async () => ({
        workspaceFiles: {
          'src/pricing/tax.js': preTax,
          'src/orders/receipt.js': "import { computeTotal } from '../pricing/tax.js';\nexport const render = (s, r) => computeTotal(s, r);\n",
          'src/orders/other.js': "import '../pricing/tax.js';\nexport const unrelated = 1;\n",
          'src/contracts/api.js': 'export const VERSION = 1;\n',
        },
        activeRules: [coChangeRule],
      }),
    });
    expect(report).not.toBeNull();
    expect(report?.referencingCallers).toEqual(['src/orders/receipt.js']);
    expect(report?.otherDirectImporters).toEqual(['src/orders/other.js']);
    expect(report?.coChangeTargets).toEqual(['src/contracts/api.js']);
    expect(report?.staticViolations.some((v) => v.kind === 'impact_verified' && v.affectedPaths.includes('src/orders/receipt.js'))).toBe(true);
  });

  it('catches removed export references in direct importers', async () => {
    const preAuth = 'export function verifyToken(token) {\n  return Boolean(token);\n}\nexport function signToken(id) {\n  return id;\n}\n';
    const postAuth = 'export function signToken(id) {\n  return id;\n}\n';
    const report = await inspectSingleFileBlastRadius({
      relPath: 'src/auth/token.js',
      preContent: preAuth,
      postContent: postAuth,
      loadWorkspaceAndRules: async () => ({
        workspaceFiles: {
          'src/auth/token.js': preAuth,
          'src/api/middleware.js': "import { verifyToken } from '../auth/token.js';\nexport const check = (t) => verifyToken(t);\n",
        },
        activeRules: [],
      }),
    });
    expect(report?.referencingCallers).toEqual(['src/api/middleware.js']);
    expect(report?.staticViolations.some((v) => v.message.includes("removed export 'verifyToken'"))).toBe(true);
  });
});

describe('discoverImpactedTestPaths', () => {
  it('finds tests via transitive reverse importers and matching filename stems', () => {
    const files = {
      'src/pricing/tax.js': 'export function computeTotal(a, b) { return a + b; }\n',
      'src/orders/checkout.js': "import { computeTotal } from '../pricing/tax.js';\nexport const total = (a, b) => computeTotal(a, b);\n",
      'test/checkout.test.js': "import { total } from '../src/orders/checkout.js';\nconsole.log(total(1, 2));\n",
      'test/tax.spec.js': 'console.log("stem test");\n',
      'test/unrelated.test.js': 'console.log("other");\n',
    };
    const graph = graphFromFiles(files);
    const impacted = discoverImpactedTestPaths(graph, ['src/pricing/tax.js'], Object.keys(files));
    expect(impacted).toEqual(['test/checkout.test.js', 'test/tax.spec.js']);
  });
});
