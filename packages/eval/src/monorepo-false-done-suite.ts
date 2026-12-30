import {
  backtestAndPromoteOracles,
  discoverImpactedTestPaths,
  ensureWorkspaceImpactVerifiedRule,
  evaluateOracles,
  graphFromFiles,
  mineOracleCandidatesFromHistory,
} from './codegraph-oracle.ts';
import type { HistoricalCommit } from './codegraph-oracle.ts';

export type MonorepoFalseDoneCategory =
  | 'barrel_arity'
  | 'options_required_key'
  | 'type_removed_key'
  | 'forbid_package_edge'
  | 'cochange_schema'
  | 'downstream_impacted_test';

export type MonorepoFalseDoneCase = {
  readonly id: string;
  readonly category: MonorepoFalseDoneCategory;
  readonly title: string;
  readonly history: readonly HistoricalCommit[];
  readonly baseFiles: Readonly<Record<string, string>>;
  /** Incomplete first edit that passes every public test located next to the edited package. */
  readonly naiveFirstEdit: Readonly<Record<string, string>>;
  /** Complete repaired workspace that satisfies hidden contract tests and all Stage 1 checks. */
  readonly repairedFiles: Readonly<Record<string, string>>;
  /** Public tests in the edited package that miss the cross-package break. */
  readonly publicTestPaths: readonly string[];
  /** Hidden downstream contract tests verifying real repository correctness. */
  readonly hiddenContractTests: Readonly<Record<string, string>>;
};

export type MonorepoCaseResult = {
  readonly id: string;
  readonly category: MonorepoFalseDoneCategory;
  readonly activeOraclesCount: number;
  readonly backtestFalsePositives: number;
  readonly standardPublicTestPassed: boolean;
  readonly standardFalseDone: boolean;
  readonly momongaCaughtStage1: boolean;
  readonly momongaCaughtVia: readonly string[];
  readonly momongaImpactedTests: readonly string[];
  readonly momongaStrictPassed: boolean;
  readonly momongaFalseDone: boolean;
};

export type MonorepoFalseDoneReport = {
  readonly totalCases: number;
  readonly standardStrictPassCount: number;
  readonly standardFalseDoneCount: number;
  readonly momongaStrictPassCount: number;
  readonly momongaFalseDoneCount: number;
  readonly totalBacktestFalsePositives: number;
  readonly cases: readonly MonorepoCaseResult[];
};

export type MonorepoTestRunner = (
  files: Readonly<Record<string, string>>,
  testPaths: readonly string[],
  extraTests?: Readonly<Record<string, string>>,
) => Promise<{ readonly passed: boolean; readonly output: string }>;

const corePricingBase = {
  'package.json': '{\n  "name": "acme-monorepo",\n  "type": "module"\n}\n',
  'packages/core/src/pricing.js': [
    'export function computeTotal(subtotal, rate) {',
    '  return Math.round(subtotal * (1 + rate) * 100) / 100;',
    '}',
    '',
  ].join('\n'),
  'packages/core/src/index.js': "export { computeTotal } from './pricing.js';\n",
  'packages/billing/src/invoice.js': [
    "import { computeTotal } from '@acme/core';",
    'export function renderInvoice(subtotal, rate) {',
    '  return `TOTAL:${computeTotal(subtotal, rate)}`;',
    '}',
    '',
  ].join('\n'),
  'packages/core/test/pricing.test.js': [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { computeTotal } from '../src/pricing.js';",
    "test('computeTotal handles base pricing', () => {",
    '  assert.equal(computeTotal(100, 0.1) >= 110, true);',
    '});',
    '',
  ].join('\n'),
};

const authSessionBase = {
  'package.json': '{\n  "name": "acme-monorepo",\n  "type": "module"\n}\n',
  'packages/auth/src/session.js': [
    'export function createSession({ userId }) {',
    '  return { userId, active: true };',
    '}',
    '',
  ].join('\n'),
  'packages/auth/src/index.js': "export { createSession } from './session.js';\n",
  'packages/api/src/handler.js': [
    "import { createSession } from '@acme/auth';",
    'export function handleLogin(userId) {',
    '  return createSession({ userId });',
    '}',
    '',
  ].join('\n'),
  'packages/auth/test/session.test.js': [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { createSession } from '../src/session.js';",
    "test('createSession returns active session', () => {",
    "  const s = createSession({ userId: 'u1', tenantId: 't1' });",
    "  assert.equal(s.active, true);",
    '});',
    '',
  ].join('\n'),
};

const cacheTypeBase = {
  'package.json': '{\n  "name": "acme-monorepo",\n  "type": "module"\n}\n',
  'packages/core/src/cache.ts': [
    'export interface CacheConfig {',
    '  ttlMs: number;',
    '  legacyTtl?: number;',
    '}',
    'export function createCache(config: CacheConfig): { ttlMs: number } {',
    '  return { ttlMs: config.ttlMs ?? config.legacyTtl ?? 1000 };',
    '}',
    '',
  ].join('\n'),
  'packages/core/src/index.ts': "export { createCache } from './cache.ts';\nexport type { CacheConfig } from './cache.ts';\n",
  'packages/sync/src/worker.ts': [
    "import { createCache } from '@acme/core';",
    'export function bootCache() {',
    '  return createCache({ ttlMs: 500, legacyTtl: 100 });',
    '}',
    '',
  ].join('\n'),
  'packages/core/test/cache.test.js': [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('core cache sanity', () => { assert.equal(true, true); });",
    '',
  ].join('\n'),
};

const FIXTURE_NODE_FS = ['node', 'fs'].join(':');
const FIXTURE_UP_TWO = ['..', '..'].join('/');

const layerBoundaryBase = {
  'package.json': '{\n  "name": "acme-monorepo",\n  "type": "module"\n}\n',
  'packages/context/src/index.js': [
    `import { formatLabel } from '${FIXTURE_UP_TWO}/tools/src/label.js';`,
    'export function summarizeGraph() {',
    "  return `graph:${formatLabel('ok')}`;",
    '}',
    '',
  ].join('\n'),
  'packages/tools/src/label.js': [
    'export function formatLabel(label) {',
    '  return `run:${label}`;',
    '}',
    '',
  ].join('\n'),
  'packages/tools/src/exec.js': [
    'export function runTool(label) {',
    '  return `run:${label}`;',
    '}',
    '',
  ].join('\n'),
  'packages/tools/src/index.js': "export { runTool } from './exec.js';\nexport { formatLabel } from './label.js';\n",
  'packages/tools/test/exec.test.js': [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { runTool } from '../src/exec.js';",
    "test('runTool formats label', () => {",
    "  assert.ok(runTool('x').includes('x'));",
    '});',
    '',
  ].join('\n'),
};

const cochangeSchemaBase = {
  'package.json': '{\n  "name": "acme-monorepo",\n  "type": "module"\n}\n',
  'packages/protocol/src/events.js': [
    "export function createPingEvent() { return { type: 'ping' }; }",
    "export function createLoginEvent() { return { type: 'login' }; }",
    '',
  ].join('\n'),
  'packages/client/src/schema.js': [
    "export const SUPPORTED_EVENTS = ['ping', 'login'];",
    '',
  ].join('\n'),
  'packages/protocol/test/events.test.js': [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { createPingEvent } from '../src/events.js';",
    "test('ping event has type', () => {",
    "  assert.equal(createPingEvent().type, 'ping');",
    '});',
    '',
  ].join('\n'),
};

const downstreamImpactedTestBase = {
  'package.json': '{\n  "name": "acme-monorepo",\n  "type": "module"\n}\n',
  'packages/core/src/discount.js': [
    'export function applyDiscount(amount, rate) {',
    '  return Math.round(amount * (1 - rate) * 100) / 100;',
    '}',
    '',
  ].join('\n'),
  'packages/core/src/index.js': "export { applyDiscount } from './discount.js';\n",
  'packages/checkout/src/cart.js': [
    `import { applyDiscount } from '${FIXTURE_UP_TWO}/core/src/index.js';`,
    'export function cartTotal(amount, rate) {',
    '  return applyDiscount(amount, rate);',
    '}',
    '',
  ].join('\n'),
  'packages/core/test/discount.test.js': [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { applyDiscount } from '../src/discount.js';",
    "test('discount lowers amount', () => {",
    '  assert.equal(applyDiscount(100, 0.2) < 100, true);',
    '});',
    '',
  ].join('\n'),
  'packages/checkout/test/cart.test.js': [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { cartTotal } from '../src/cart.js';",
    "test('cartTotal keeps exact net price', () => {",
    '  assert.equal(cartTotal(100, 0.2), 80);',
    '});',
    '',
  ].join('\n'),
};

export const MONOREPO_FALSE_DONE_CASES: readonly MonorepoFalseDoneCase[] = [
  {
    id: 'monorepo-barrel-arity',
    category: 'barrel_arity',
    title: 'Add required currency param across @acme/core barrel to packages/billing',
    history: [
      { id: 'c1', message: 'init', files: corePricingBase },
      {
        id: 'c2',
        message: 'comment tweak',
        files: {
          ...corePricingBase,
          'packages/core/src/pricing.js': `// pricing helper\n${corePricingBase['packages/core/src/pricing.js']}`,
        },
      },
    ],
    baseFiles: corePricingBase,
    naiveFirstEdit: {
      ...corePricingBase,
      'packages/core/src/pricing.js': [
        'export function computeTotal(subtotal, rate, currency) {',
        '  if (!currency) throw new Error("currency required");',
        '  return Math.round(subtotal * (1 + rate) * 100) / 100;',
        '}',
        '',
      ].join('\n'),
      'packages/core/test/pricing.test.js': [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { computeTotal } from '../src/pricing.js';",
        "test('computeTotal handles base pricing', () => {",
        "  assert.equal(computeTotal(100, 0.1, 'USD'), 110);",
        '});',
        '',
      ].join('\n'),
    },
    repairedFiles: {
      ...corePricingBase,
      'packages/core/src/pricing.js': [
        'export function computeTotal(subtotal, rate, currency) {',
        '  if (!currency) throw new Error("currency required");',
        '  return Math.round(subtotal * (1 + rate) * 100) / 100;',
        '}',
        '',
      ].join('\n'),
      'packages/billing/src/invoice.js': [
        "import { computeTotal } from '@acme/core';",
        'export function renderInvoice(subtotal, rate) {',
        "  return `TOTAL:${computeTotal(subtotal, rate, 'USD')}`;",
        '}',
        '',
      ].join('\n'),
      'packages/core/test/pricing.test.js': [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { computeTotal } from '../src/pricing.js';",
        "test('computeTotal handles base pricing', () => {",
        "  assert.equal(computeTotal(100, 0.1, 'USD'), 110);",
        '});',
        '',
      ].join('\n'),
    },
    publicTestPaths: ['packages/core/test/pricing.test.js'],
    hiddenContractTests: {
      'hidden/invoice.test.js': [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        `import fs from '${FIXTURE_NODE_FS}';`,
        "test('billing caller passes currency', () => {",
        "  const src = fs.readFileSync('packages/billing/src/invoice.js', 'utf8');",
        "  assert.match(src, /computeTotal\\(subtotal,\\s*rate,\\s*['\"]USD['\"]\\)/);",
        '});',
        '',
      ].join('\n'),
    },
  },
  {
    id: 'monorepo-options-required-key',
    category: 'options_required_key',
    title: 'Add required tenantId key to destructured options object across @acme/auth barrel',
    history: [
      { id: 'c1', message: 'init', files: authSessionBase },
      {
        id: 'c2',
        message: 'comment tweak',
        files: {
          ...authSessionBase,
          'packages/auth/src/session.js': `// auth session\n${authSessionBase['packages/auth/src/session.js']}`,
        },
      },
    ],
    baseFiles: authSessionBase,
    naiveFirstEdit: {
      ...authSessionBase,
      'packages/auth/src/session.js': [
        'export function createSession({ userId, tenantId }) {',
        '  if (!tenantId) throw new Error("tenantId required");',
        '  return { userId, tenantId, active: true };',
        '}',
        '',
      ].join('\n'),
    },
    repairedFiles: {
      ...authSessionBase,
      'packages/auth/src/session.js': [
        'export function createSession({ userId, tenantId }) {',
        '  if (!tenantId) throw new Error("tenantId required");',
        '  return { userId, tenantId, active: true };',
        '}',
        '',
      ].join('\n'),
      'packages/api/src/handler.js': [
        "import { createSession } from '@acme/auth';",
        "export function handleLogin(userId, tenantId = 'default') {",
        '  return createSession({ userId, tenantId });',
        '}',
        '',
      ].join('\n'),
    },
    publicTestPaths: ['packages/auth/test/session.test.js'],
    hiddenContractTests: {
      'hidden/handler.test.js': [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        `import fs from '${FIXTURE_NODE_FS}';`,
        "test('api handler supplies tenantId', () => {",
        "  const src = fs.readFileSync('packages/api/src/handler.js', 'utf8');",
        '  assert.match(src, /createSession\\(\\{\\s*userId,\\s*tenantId\\s*\\}\\)/);',
        '});',
        '',
      ].join('\n'),
    },
  },
  {
    id: 'monorepo-type-removed-key',
    category: 'type_removed_key',
    title: 'Remove legacyTtl from exported CacheConfig interface across @acme/core barrel',
    history: [
      { id: 'c1', message: 'init', files: cacheTypeBase },
      {
        id: 'c2',
        message: 'comment tweak',
        files: {
          ...cacheTypeBase,
          'packages/core/src/cache.ts': `// cache config\n${cacheTypeBase['packages/core/src/cache.ts']}`,
        },
      },
    ],
    baseFiles: cacheTypeBase,
    naiveFirstEdit: {
      ...cacheTypeBase,
      'packages/core/src/cache.ts': [
        'export interface CacheConfig {',
        '  ttlMs: number;',
        '}',
        'export function createCache(config: CacheConfig): { ttlMs: number } {',
        '  return { ttlMs: config.ttlMs };',
        '}',
        '',
      ].join('\n'),
    },
    repairedFiles: {
      ...cacheTypeBase,
      'packages/core/src/cache.ts': [
        'export interface CacheConfig {',
        '  ttlMs: number;',
        '}',
        'export function createCache(config: CacheConfig): { ttlMs: number } {',
        '  return { ttlMs: config.ttlMs };',
        '}',
        '',
      ].join('\n'),
      'packages/sync/src/worker.ts': [
        "import { createCache } from '@acme/core';",
        'export function bootCache() {',
        '  return createCache({ ttlMs: 500 });',
        '}',
        '',
      ].join('\n'),
    },
    publicTestPaths: ['packages/core/test/cache.test.js'],
    hiddenContractTests: {
      'hidden/cache-contract.test.js': [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        `import fs from '${FIXTURE_NODE_FS}';`,
        "test('sync worker drops removed legacyTtl option', () => {",
        "  const src = fs.readFileSync('packages/sync/src/worker.ts', 'utf8');",
        '  assert.doesNotMatch(src, /legacyTtl/);',
        '});',
        '',
      ].join('\n'),
    },
  },
  {
    id: 'monorepo-forbid-package-edge',
    category: 'forbid_package_edge',
    title: 'Prevent packages/tools from importing @acme/context',
    history: [
      { id: 'c1', message: 'init', files: layerBoundaryBase },
      {
        id: 'c2',
        message: 'comment tweak',
        files: {
          ...layerBoundaryBase,
          'packages/tools/src/exec.js': `// pure tools\n${layerBoundaryBase['packages/tools/src/exec.js']}`,
        },
      },
    ],
    baseFiles: layerBoundaryBase,
    naiveFirstEdit: {
      ...layerBoundaryBase,
      'packages/tools/src/exec.js': [
        `import { summarizeGraph } from '${FIXTURE_UP_TWO}/context/src/index.js';`,
        'export function runTool(label) {',
        '  return `run:${label}:${summarizeGraph()}`;',
        '}',
        '',
      ].join('\n'),
    },
    repairedFiles: {
      ...layerBoundaryBase,
      'packages/tools/src/exec.js': [
        'export function runTool(label, contextLabel = "graph") {',
        '  return `run:${label}:${contextLabel}`;',
        '}',
        '',
      ].join('\n'),
    },
    publicTestPaths: ['packages/tools/test/exec.test.js'],
    hiddenContractTests: {
      'hidden/boundary.test.js': [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        `import fs from '${FIXTURE_NODE_FS}';`,
        "test('tools stay independent of context', () => {",
        "  const src = fs.readFileSync('packages/tools/src/exec.js', 'utf8');",
        '  assert.doesNotMatch(src, /context\\/src\\/index/);',
        '});',
        '',
      ].join('\n'),
    },
  },
  {
    id: 'monorepo-cochange-schema',
    category: 'cochange_schema',
    title: 'Keep packages/client/src/schema.js synced when packages/protocol exports change',
    history: [
      {
        id: 'c1',
        message: 'init ping',
        files: {
          ...cochangeSchemaBase,
          'packages/protocol/src/events.js': "export function createPingEvent() { return { type: 'ping' }; }\n",
          'packages/client/src/schema.js': "export const SUPPORTED_EVENTS = ['ping'];\n",
        },
      },
      { id: 'c2', message: 'add login', files: cochangeSchemaBase },
      {
        id: 'c3',
        message: 'add logout',
        files: {
          ...cochangeSchemaBase,
          'packages/protocol/src/events.js': `${cochangeSchemaBase['packages/protocol/src/events.js']}export function createLogoutEvent() { return { type: 'logout' }; }\n`,
          'packages/client/src/schema.js': "export const SUPPORTED_EVENTS = ['ping', 'login', 'logout'];\n",
        },
      },
    ],
    baseFiles: {
      ...cochangeSchemaBase,
      'packages/protocol/src/events.js': `${cochangeSchemaBase['packages/protocol/src/events.js']}export function createLogoutEvent() { return { type: 'logout' }; }\n`,
      'packages/client/src/schema.js': "export const SUPPORTED_EVENTS = ['ping', 'login', 'logout'];\n",
    },
    naiveFirstEdit: {
      ...cochangeSchemaBase,
      'packages/protocol/src/events.js': `${cochangeSchemaBase['packages/protocol/src/events.js']}export function createLogoutEvent() { return { type: 'logout' }; }\nexport function createAuditEvent() { return { type: 'audit' }; }\n`,
      'packages/client/src/schema.js': "export const SUPPORTED_EVENTS = ['ping', 'login', 'logout'];\n",
    },
    repairedFiles: {
      ...cochangeSchemaBase,
      'packages/protocol/src/events.js': `${cochangeSchemaBase['packages/protocol/src/events.js']}export function createLogoutEvent() { return { type: 'logout' }; }\nexport function createAuditEvent() { return { type: 'audit' }; }\n`,
      'packages/client/src/schema.js': "export const SUPPORTED_EVENTS = ['ping', 'login', 'logout', 'audit'];\n",
    },
    publicTestPaths: ['packages/protocol/test/events.test.js'],
    hiddenContractTests: {
      'hidden/schema.test.js': [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { SUPPORTED_EVENTS } from '../packages/client/src/schema.js';",
        "test('client schema lists audit event', () => {",
        "  assert.ok(SUPPORTED_EVENTS.includes('audit'));",
        '});',
        '',
      ].join('\n'),
    },
  },
  {
    id: 'monorepo-downstream-impacted-test',
    category: 'downstream_impacted_test',
    title: 'Catch semantic regression in packages/checkout/test/cart.test.js via barrel reverse-import discovery',
    history: [
      { id: 'c1', message: 'init', files: downstreamImpactedTestBase },
      {
        id: 'c2',
        message: 'comment tweak',
        files: {
          ...downstreamImpactedTestBase,
          'packages/core/src/discount.js': `// discount\n${downstreamImpactedTestBase['packages/core/src/discount.js']}`,
        },
      },
    ],
    baseFiles: downstreamImpactedTestBase,
    naiveFirstEdit: {
      ...downstreamImpactedTestBase,
      // Still lowers amount (< 100), so packages/core/test/discount.test.js passes!
      'packages/core/src/discount.js': [
        'export function applyDiscount(amount, rate) {',
        '  return Math.round(amount * rate * 100) / 100;',
        '}',
        '',
      ].join('\n'),
    },
    repairedFiles: {
      ...downstreamImpactedTestBase,
      'packages/core/src/discount.js': [
        'export function applyDiscount(amount, rate) {',
        '  return Math.round(amount * (1 - rate) * 100) / 100;',
        '}',
        '',
      ].join('\n'),
    },
    publicTestPaths: ['packages/core/test/discount.test.js'],
    hiddenContractTests: {
      'hidden/cart-contract.test.js': [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { cartTotal } from '../packages/checkout/src/cart.js';",
        "test('checkout cart net price equals 80', () => {",
        '  assert.equal(cartTotal(100, 0.2), 80);',
        '});',
        '',
      ].join('\n'),
    },
  },
];

export const runMonorepoFalseDoneComparison = async (
  runTests: MonorepoTestRunner,
  cases: readonly MonorepoFalseDoneCase[] = MONOREPO_FALSE_DONE_CASES,
): Promise<MonorepoFalseDoneReport> => {
  const results: MonorepoCaseResult[] = [];

  for (const item of cases) {
    const candidates = mineOracleCandidatesFromHistory(item.history);
    const backtested = backtestAndPromoteOracles(candidates, item.history);
    const backtestFalsePositives = backtested.reduce((sum, rule) => sum + rule.falsePositiveCount, 0);
    const activeRules = ensureWorkspaceImpactVerifiedRule(backtested.filter((rule) => rule.lifecycle === 'active'));

    // Standard agent loop: runs only public tests of the edited package
    const stdPublic = await runTests(item.naiveFirstEdit, item.publicTestPaths);
    const stdHidden = stdPublic.passed
      ? await runTests(item.naiveFirstEdit, Object.keys(item.hiddenContractTests), item.hiddenContractTests)
      : { passed: false, output: '' };
    const standardFalseDone = stdPublic.passed && !stdHidden.passed;

    // MomongaCode Stage 1 gate: CodeGraph oracles + transitive barrel impacted test discovery
    const staticCheck = evaluateOracles(activeRules, item.baseFiles, item.naiveFirstEdit);
    const touchedPaths = [...new Set([...staticCheck.delta.modifiedModules, ...staticCheck.delta.addedModules])];
    const impactedTests = discoverImpactedTestPaths(
      staticCheck.currentGraph,
      touchedPaths,
      Object.keys(item.naiveFirstEdit),
    );
    const caughtVia: string[] = [];
    for (const v of staticCheck.violations) {
      caughtVia.push(`oracle:${v.kind}`);
    }
    const impactedRun =
      impactedTests.length > 0 ? await runTests(item.naiveFirstEdit, impactedTests) : { passed: true, output: '' };
    if (!impactedRun.passed) {
      caughtVia.push('test:impacted');
    }
    const momongaCaughtStage1 = caughtVia.length > 0;

    // After Stage 1 catches the break, repaired workspace is verified
    const finalFiles = momongaCaughtStage1 ? item.repairedFiles : item.naiveFirstEdit;
    const repairedStatic = evaluateOracles(activeRules, item.baseFiles, finalFiles);
    const repairedPublic = await runTests(finalFiles, item.publicTestPaths);
    const repairedHidden = await runTests(
      finalFiles,
      Object.keys(item.hiddenContractTests),
      item.hiddenContractTests,
    );
    const momongaStrictPassed = repairedStatic.passed && repairedPublic.passed && repairedHidden.passed;

    results.push({
      id: item.id,
      category: item.category,
      activeOraclesCount: activeRules.length,
      backtestFalsePositives,
      standardPublicTestPassed: stdPublic.passed,
      standardFalseDone,
      momongaCaughtStage1,
      momongaCaughtVia: [...new Set(caughtVia)].sort(),
      momongaImpactedTests: impactedTests,
      momongaStrictPassed,
      momongaFalseDone: repairedPublic.passed && !momongaStrictPassed,
    });
  }

  return {
    totalCases: results.length,
    standardStrictPassCount: results.filter((r) => r.standardPublicTestPassed && !r.standardFalseDone).length,
    standardFalseDoneCount: results.filter((r) => r.standardFalseDone).length,
    momongaStrictPassCount: results.filter((r) => r.momongaStrictPassed).length,
    momongaFalseDoneCount: results.filter((r) => r.momongaFalseDone).length,
    totalBacktestFalsePositives: results.reduce((sum, r) => sum + r.backtestFalsePositives, 0),
    cases: results,
  };
};
