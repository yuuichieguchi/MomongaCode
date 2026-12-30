import { describe, expect, it } from 'vitest';
import {
  backtestAndPromoteOracles,
  discoverImpactedTestPaths,
  graphFromFiles,
  inspectSingleFileBlastRadius,
  mineOracleCandidatesFromHistory,
  resolveEffectiveSymbolConsumers,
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

describe('barrel re-exports, options-object contracts, and intra-package layers', () => {
  it('follows multi-hop barrel re-exports and aliases across @scope/pkg without flagging pure barrel files', async () => {
    const preTax = 'export function computeTotal(subtotal, rate) {\n  return subtotal * (1 + rate);\n}\n';
    const postTax = 'export function computeTotal(subtotal, rate, currency) {\n  return currency ? subtotal * (1 + rate) : 0;\n}\n';
    const files: Record<string, string> = {
      'packages/core/src/tax.ts': preTax,
      'packages/core/src/index.ts': "export { computeTotal as calcTotal } from './tax.ts';\n",
      'packages/billing/src/index.ts': "export { calcTotal } from '@acme/core';\n",
      'packages/orders/src/receipt.ts': "import { calcTotal as bill } from '@acme/billing';\nexport const render = (s: number, r: number) => bill(s, r);\n",
    };
    const graph = graphFromFiles(files);
    const consumers = resolveEffectiveSymbolConsumers(graph, files, 'packages/core/src/tax.ts', 'computeTotal');
    expect(consumers.find((c) => c.modulePath === 'packages/core/src/index.ts')?.isPureBarrel).toBe(true);
    expect(consumers.find((c) => c.modulePath === 'packages/orders/src/receipt.ts')).toMatchObject({
      localName: 'bill',
      viaBarrel: true,
      hasBodyReference: true,
      isPureBarrel: false,
    });

    const report = await inspectSingleFileBlastRadius({
      relPath: 'packages/core/src/tax.ts',
      preContent: preTax,
      postContent: postTax,
      loadWorkspaceAndRules: async () => ({ workspaceFiles: files, activeRules: [] }),
    });
    expect(report?.referencingCallers).toEqual(['packages/orders/src/receipt.ts']);
    expect(report?.staticViolations.some((v) => v.affectedPaths.includes('packages/orders/src/receipt.ts'))).toBe(true);
  });

  it('catches newly required destructured options-object keys and removed interface keys across barrel callers', async () => {
    const preSession = 'export function createSession({ userId }: { userId: string }) {\n  return { userId };\n}\n';
    const postSession = 'export function createSession({ userId, tenantId }: { userId: string; tenantId: string }) {\n  return { userId, tenantId };\n}\n';
    const sessionFiles: Record<string, string> = {
      'packages/auth/src/session.ts': preSession,
      'packages/auth/src/index.ts': "export * from './session.ts';\n",
      'packages/api/src/handler.ts': "import { createSession } from '@acme/auth';\nexport const login = (userId: string) => createSession({ userId });\n",
    };
    const reqReport = await inspectSingleFileBlastRadius({
      relPath: 'packages/auth/src/session.ts',
      preContent: preSession,
      postContent: postSession,
      loadWorkspaceAndRules: async () => ({ workspaceFiles: sessionFiles, activeRules: [] }),
    });
    expect(reqReport?.staticViolations.some((v) => v.message.includes("missing newly required property 'tenantId'"))).toBe(true);

    const preCache = 'export interface CacheConfig {\n  ttlMs: number;\n  legacyTtl?: number;\n}\nexport function createCache(config: CacheConfig) {\n  return config.ttlMs;\n}\n';
    const postCache = 'export interface CacheConfig {\n  ttlMs: number;\n}\nexport function createCache(config: CacheConfig) {\n  return config.ttlMs;\n}\n';
    const cacheFiles: Record<string, string> = {
      'packages/core/src/cache.ts': preCache,
      'packages/core/src/index.ts': "export { createCache } from './cache.ts';\nexport type { CacheConfig } from './cache.ts';\n",
      'packages/sync/src/worker.ts': "import { createCache } from '@acme/core';\nexport const run = () => createCache({ ttlMs: 100, legacyTtl: 10 });\n",
    };
    const remReport = await inspectSingleFileBlastRadius({
      relPath: 'packages/core/src/cache.ts',
      preContent: preCache,
      postContent: postCache,
      loadWorkspaceAndRules: async () => ({ workspaceFiles: cacheFiles, activeRules: [] }),
    });
    expect(remReport?.staticViolations.some((v) => v.message.includes("removed property 'legacyTtl'"))).toBe(true);
  });

  it('mines intra-package forbid_edge rules within packages/<pkg>/src/<layer>/', () => {
    const c1 = {
      'packages/app/src/domain/order.ts': 'export function calc(n: number) { return n; }\n',
      'packages/app/src/ui/page.ts': "import { calc } from '../domain/order.ts';\nexport const view = (n: number) => calc(n);\n",
    };
    const c2 = {
      'packages/app/src/domain/order.ts': 'export function calc(n: number) { return n + 1; }\n',
      'packages/app/src/ui/page.ts': "import { calc } from '../domain/order.ts';\nexport const view = (n: number) => calc(n);\n",
    };
    const history = [
      { id: 'c1', message: 'init', files: c1 },
      { id: 'c2', message: 'update', files: c2 },
    ];
    const promoted = backtestAndPromoteOracles(mineOracleCandidatesFromHistory(history), history);
    const intra = promoted.find(
      (r) => r.kind === 'forbid_edge' && r.fromPrefix === 'packages/app/src/domain/' && r.toPrefix === 'packages/app/src/ui/',
    );
    expect(intra).toBeDefined();
    expect(intra?.lifecycle).toBe('active');
    expect(intra?.falsePositiveCount).toBe(0);
  });
});
