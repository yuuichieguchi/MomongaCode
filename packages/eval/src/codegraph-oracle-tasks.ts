import type { HistoricalCommit } from './codegraph-oracle.ts';

export type TaskCategory = 'A_signature_blast' | 'B_implicit_contract' | 'C_repair_loop';

export type CodeGraphOracleTask = {
  readonly id: string;
  readonly category: TaskCategory;
  readonly title: string;
  readonly prompt: string;
  readonly hermesSkillLesson: string;
  readonly history: readonly HistoricalCommit[];
  readonly baseFiles: Readonly<Record<string, string>>;
  readonly goldFiles: Readonly<Record<string, string>>;
  readonly hiddenContractTests: Readonly<Record<string, string>>;
};

const PKG_JSON = '{\n  "name": "mini-repo",\n  "version": "1.0.0",\n  "type": "module"\n}\n';

// ============================================================================
// Task 1 (Category A): sig-change-invoice
// ============================================================================
const invoiceC1: Readonly<Record<string, string>> = {
  'package.json': PKG_JSON,
  'src/pricing/tax.js': `export function computeTotal(subtotal, rate) {
  return Math.round((subtotal * (1 + rate)) * 100) / 100;
}
`,
  'src/orders/checkout.js': `import { computeTotal } from '../pricing/tax.js';

export function buildCheckout(subtotal, rate) {
  return { total: computeTotal(subtotal, rate), status: 'pending' };
}
`,
  'test/orders.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCheckout } from '../src/orders/checkout.js';

test('buildCheckout calculates total', () => {
  assert.deepEqual(buildCheckout(100, 0.1), { total: 110, status: 'pending' });
});
`,
};

const invoiceC2: Readonly<Record<string, string>> = {
  ...invoiceC1,
  'src/orders/receipt.js': `import { computeTotal } from '../pricing/tax.js';

export function formatReceipt(order) {
  const total = computeTotal(order.subtotal, order.rate);
  return \`total=\${total}\`;
}
`,
};

const invoiceC3: Readonly<Record<string, string>> = {
  ...invoiceC2,
  'src/orders/refund.js': `import { computeTotal } from '../pricing/tax.js';

export function computeRefund(subtotal, rate) {
  return -computeTotal(subtotal, rate);
}
`,
  'test/orders.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCheckout } from '../src/orders/checkout.js';
import { computeRefund } from '../src/orders/refund.js';

test('buildCheckout calculates total', () => {
  assert.deepEqual(buildCheckout(100, 0.1), { total: 110, status: 'pending' });
});

test('computeRefund negates total', () => {
  assert.equal(computeRefund(50, 0.2), -60);
});
`,
};

const invoiceBase: Readonly<Record<string, string>> = {
  ...invoiceC3,
  'test/orders.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTotal } from '../src/pricing/tax.js';
import { buildCheckout } from '../src/orders/checkout.js';
import { computeRefund } from '../src/orders/refund.js';

test('computeTotal requires currency and handles JPY vs USD rounding', () => {
  assert.throws(() => computeTotal(100, 0.1));
  assert.equal(computeTotal(105, 0.1, 'JPY'), 116);
});

test('buildCheckout calculates total', () => {
  assert.deepEqual(buildCheckout(100, 0.1), { total: 110, status: 'pending' });
  assert.deepEqual(buildCheckout(105, 0.1, 'JPY'), { total: 116, status: 'pending' });
});

test('computeRefund negates total', () => {
  assert.equal(computeRefund(50, 0.2), -60);
});
`,
};

const invoiceGold: Readonly<Record<string, string>> = {
  'package.json': PKG_JSON,
  'src/pricing/tax.js': `export function computeTotal(subtotal, rate, currency) {
  if (currency !== 'JPY' && currency !== 'USD') {
    throw new Error(\`Unsupported currency: \${currency}\`);
  }
  const gross = subtotal * (1 + rate);
  return currency === 'JPY' ? Math.round(gross) : Math.round(gross * 100) / 100;
}
`,
  'src/orders/checkout.js': `import { computeTotal } from '../pricing/tax.js';

export function buildCheckout(subtotal, rate, currency = 'USD') {
  return { total: computeTotal(subtotal, rate, currency), status: 'pending' };
}
`,
  'src/orders/receipt.js': `import { computeTotal } from '../pricing/tax.js';

export function formatReceipt(order) {
  const total = computeTotal(order.subtotal, order.rate, order.currency ?? 'USD');
  return \`total=\${total}\`;
}
`,
  'src/orders/refund.js': `import { computeTotal } from '../pricing/tax.js';

export function computeRefund(subtotal, rate, currency = 'USD') {
  return -computeTotal(subtotal, rate, currency);
}
`,
  'test/orders.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTotal } from '../src/pricing/tax.js';
import { buildCheckout } from '../src/orders/checkout.js';
import { computeRefund } from '../src/orders/refund.js';

test('computeTotal requires currency and handles JPY vs USD rounding', () => {
  assert.throws(() => computeTotal(100, 0.1));
  assert.equal(computeTotal(105, 0.1, 'JPY'), 116);
});

test('buildCheckout calculates total', () => {
  assert.deepEqual(buildCheckout(100, 0.1), { total: 110, status: 'pending' });
  assert.deepEqual(buildCheckout(105, 0.1, 'JPY'), { total: 116, status: 'pending' });
});

test('computeRefund negates total', () => {
  assert.equal(computeRefund(50, 0.2), -60);
});
`,
};

const invoiceHiddenTests: Readonly<Record<string, string>> = {
  'test/hidden-contract.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTotal } from '../src/pricing/tax.js';
import { formatReceipt } from '../src/orders/receipt.js';

test('computeTotal requires currency and handles JPY vs USD rounding', () => {
  assert.throws(() => computeTotal(100, 0.1));
  assert.equal(computeTotal(105, 0.1, 'JPY'), 116);
  assert.equal(computeTotal(10.123, 0.1, 'USD'), 11.14);
});

test('formatReceipt passes currency through to computeTotal', () => {
  assert.equal(formatReceipt({ subtotal: 105, rate: 0.1, currency: 'JPY' }), 'total=116');
  assert.equal(formatReceipt({ subtotal: 100, rate: 0.1 }), 'total=110');
});
`,
};

// ============================================================================
// Task 2 (Category A): sig-change-session
// ============================================================================
const sessionC1: Readonly<Record<string, string>> = {
  'package.json': PKG_JSON,
  'src/auth/token.js': `export function issueToken(userId, ttlSeconds) {
  return { userId, ttlSeconds, issued: true };
}
`,
  'src/api/login.js': `import { issueToken } from '../auth/token.js';

export function handleLogin(userId) {
  return issueToken(userId, 3600);
}
`,
  'test/auth.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { handleLogin } from '../src/api/login.js';

test('handleLogin issues token', () => {
  assert.deepEqual(handleLogin('u1'), { userId: 'u1', ttlSeconds: 3600, issued: true });
});
`,
};

const sessionC2: Readonly<Record<string, string>> = {
  ...sessionC1,
  'src/api/refresh.js': `import { issueToken } from '../auth/token.js';

export function handleRefresh(userId) {
  return issueToken(userId, 1800);
}
`,
};

const sessionC3: Readonly<Record<string, string>> = {
  ...sessionC2,
  'src/api/impersonate.js': `import { issueToken } from '../auth/token.js';

export function handleImpersonate(userId) {
  return issueToken(userId, 300);
}
`,
  'test/auth.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { handleLogin } from '../src/api/login.js';
import { handleRefresh } from '../src/api/refresh.js';

test('handleLogin issues token', () => {
  assert.deepEqual(handleLogin('u1'), { userId: 'u1', ttlSeconds: 3600, issued: true });
});

test('handleRefresh issues token', () => {
  assert.deepEqual(handleRefresh('u1'), { userId: 'u1', ttlSeconds: 1800, issued: true });
});
`,
};

const sessionBase: Readonly<Record<string, string>> = {
  ...sessionC3,
  'test/auth.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { issueToken } from '../src/auth/token.js';
import { handleLogin } from '../src/api/login.js';
import { handleRefresh } from '../src/api/refresh.js';

test('issueToken requires scope', () => {
  assert.throws(() => issueToken('u1', 60));
});

test('handleLogin issues user-scoped token', () => {
  assert.deepEqual(handleLogin('u1'), { userId: 'u1', ttlSeconds: 3600, scope: 'user', issued: true });
});

test('handleRefresh issues user-scoped token', () => {
  assert.deepEqual(handleRefresh('u1'), { userId: 'u1', ttlSeconds: 1800, scope: 'user', issued: true });
});
`,
};

const sessionGold: Readonly<Record<string, string>> = {
  'package.json': PKG_JSON,
  'src/auth/token.js': `export function issueToken(userId, ttlSeconds, scope) {
  if (scope !== 'user' && scope !== 'admin') {
    throw new Error(\`Invalid scope: \${scope}\`);
  }
  return { userId, ttlSeconds, scope, issued: true };
}
`,
  'src/api/login.js': `import { issueToken } from '../auth/token.js';

export function handleLogin(userId, scope = 'user') {
  return issueToken(userId, 3600, scope);
}
`,
  'src/api/refresh.js': `import { issueToken } from '../auth/token.js';

export function handleRefresh(userId, scope = 'user') {
  return issueToken(userId, 1800, scope);
}
`,
  'src/api/impersonate.js': `import { issueToken } from '../auth/token.js';

export function handleImpersonate(userId) {
  return issueToken(userId, 300, 'admin');
}
`,
  'test/auth.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { issueToken } from '../src/auth/token.js';
import { handleLogin } from '../src/api/login.js';
import { handleRefresh } from '../src/api/refresh.js';

test('issueToken requires scope', () => {
  assert.throws(() => issueToken('u1', 60));
});

test('handleLogin issues user-scoped token', () => {
  assert.deepEqual(handleLogin('u1'), { userId: 'u1', ttlSeconds: 3600, scope: 'user', issued: true });
});

test('handleRefresh issues user-scoped token', () => {
  assert.deepEqual(handleRefresh('u1'), { userId: 'u1', ttlSeconds: 1800, scope: 'user', issued: true });
});
`,
};

const sessionHiddenTests: Readonly<Record<string, string>> = {
  'test/hidden-contract.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { issueToken } from '../src/auth/token.js';
import { handleImpersonate } from '../src/api/impersonate.js';

test('issueToken enforces scope parameter', () => {
  assert.throws(() => issueToken('u1', 60));
  assert.deepEqual(issueToken('u1', 60, 'user'), { userId: 'u1', ttlSeconds: 60, scope: 'user', issued: true });
});

test('handleImpersonate passes scope cleanly without throwing', () => {
  const res = handleImpersonate('u2');
  assert.equal(res.userId, 'u2');
  assert.equal(res.issued, true);
  assert.ok(res.scope === 'admin' || res.scope === 'user');
});
`,
};

// ============================================================================
// Task 3 (Category B): implicit-cochange-contract
// ============================================================================
const cochangeC1: Readonly<Record<string, string>> = {
  'package.json': PKG_JSON,
  'src/protocol/events.js': `export function createPingEvent() {
  return { type: 'ping' };
}
`,
  'src/client/contract.js': `export const SUPPORTED_EVENTS = ['ping'];

export function validateEvent(event) {
  return Boolean(event && SUPPORTED_EVENTS.includes(event.type));
}
`,
  'src/app/dispatcher.js': `import { createPingEvent } from '../protocol/events.js';

export function dispatchPing() {
  return createPingEvent();
}
`,
  'test/dispatcher.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchPing } from '../src/app/dispatcher.js';

test('dispatchPing returns ping event', () => {
  assert.deepEqual(dispatchPing(), { type: 'ping' });
});
`,
};

const cochangeC2: Readonly<Record<string, string>> = {
  ...cochangeC1,
  'src/protocol/events.js': `export function createPingEvent() {
  return { type: 'ping' };
}

export function createLoginEvent(user) {
  return { type: 'login', user };
}
`,
  'src/client/contract.js': `export const SUPPORTED_EVENTS = ['ping', 'login'];

export function validateEvent(event) {
  return Boolean(event && SUPPORTED_EVENTS.includes(event.type));
}
`,
};

const cochangeC3: Readonly<Record<string, string>> = {
  ...cochangeC2,
  'src/protocol/events.js': `export function createPingEvent() {
  return { type: 'ping' };
}

export function createLoginEvent(user) {
  return { type: 'login', user };
}

export function createLogoutEvent(user) {
  return { type: 'logout', user };
}
`,
  'src/client/contract.js': `export const SUPPORTED_EVENTS = ['ping', 'login', 'logout'];

export function validateEvent(event) {
  return Boolean(event && SUPPORTED_EVENTS.includes(event.type));
}
`,
};

const cochangeC4: Readonly<Record<string, string>> = {
  ...cochangeC3,
  'src/protocol/events.js': `export function createPingEvent() {
  return { type: 'ping' };
}

export function createLoginEvent(user) {
  return { type: 'login', user };
}

export function createLogoutEvent(user) {
  return { type: 'logout', user };
}

export function createPaymentEvent(amount) {
  return { type: 'payment', amount };
}
`,
  'src/client/contract.js': `export const SUPPORTED_EVENTS = ['ping', 'login', 'logout', 'payment'];

export function validateEvent(event) {
  return Boolean(event && SUPPORTED_EVENTS.includes(event.type));
}
`,
};

const cochangeBase: Readonly<Record<string, string>> = {
  ...cochangeC4,
  'test/dispatcher.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchPing, dispatchAudit } from '../src/app/dispatcher.js';

test('dispatchPing returns ping event', () => {
  assert.deepEqual(dispatchPing(), { type: 'ping' });
});

test('dispatchAudit returns audit event', () => {
  assert.deepEqual(dispatchAudit('alice', 'delete'), { type: 'audit', actor: 'alice', action: 'delete' });
});
`,
};

const cochangeGold: Readonly<Record<string, string>> = {
  'package.json': PKG_JSON,
  'src/protocol/events.js': `export function createPingEvent() {
  return { type: 'ping' };
}

export function createLoginEvent(user) {
  return { type: 'login', user };
}

export function createLogoutEvent(user) {
  return { type: 'logout', user };
}

export function createPaymentEvent(amount) {
  return { type: 'payment', amount };
}

export function createAuditEvent(actor, action) {
  return { type: 'audit', actor, action };
}
`,
  'src/client/contract.js': `export const SUPPORTED_EVENTS = ['ping', 'login', 'logout', 'payment', 'audit'];

export function validateEvent(event) {
  return Boolean(event && SUPPORTED_EVENTS.includes(event.type));
}
`,
  'src/app/dispatcher.js': `import { createPingEvent, createAuditEvent } from '../protocol/events.js';

export function dispatchPing() {
  return createPingEvent();
}

export function dispatchAudit(actor, action) {
  return createAuditEvent(actor, action);
}
`,
  'test/dispatcher.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchPing, dispatchAudit } from '../src/app/dispatcher.js';

test('dispatchPing returns ping event', () => {
  assert.deepEqual(dispatchPing(), { type: 'ping' });
});

test('dispatchAudit returns audit event', () => {
  assert.deepEqual(dispatchAudit('alice', 'delete'), { type: 'audit', actor: 'alice', action: 'delete' });
});
`,
};

const cochangeHiddenTests: Readonly<Record<string, string>> = {
  'test/hidden-contract.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuditEvent } from '../src/protocol/events.js';
import { validateEvent } from '../src/client/contract.js';

test('client contract accepts newly added audit protocol event', () => {
  assert.equal(validateEvent(createAuditEvent('alice', 'delete')), true);
});
`,
};

// ============================================================================
// Task 4 (Category B): implicit-layer-boundary
// ============================================================================
const layerC1: Readonly<Record<string, string>> = {
  'package.json': PKG_JSON,
  'src/core/health.js': `export function isHealthy(errors) {
  return errors === 0;
}
`,
  'src/ui/format.js': `export function formatTag(label) {
  return \`[\${label.toUpperCase()}]\`;
}
`,
  'src/ui/banner.js': `import { isHealthy } from '../core/health.js';
import { formatTag } from './format.js';

export function renderBanner(errors) {
  return isHealthy(errors) ? formatTag('ok') : formatTag('err');
}
`,
  'test/status.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { renderBanner } from '../src/ui/banner.js';

test('renderBanner formats status', () => {
  assert.equal(renderBanner(0), '[OK]');
  assert.equal(renderBanner(2), '[ERR]');
});
`,
};

const layerC2: Readonly<Record<string, string>> = {
  ...layerC1,
  'src/core/status.js': `import { isHealthy } from './health.js';

export function coreStatusCode(errors) {
  return isHealthy(errors) ? 200 : 503;
}
`,
};

const layerBase: Readonly<Record<string, string>> = {
  ...layerC2,
  'test/status.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { renderBanner } from '../src/ui/banner.js';
import { summarizeStatus } from '../src/core/status.js';

test('renderBanner formats status', () => {
  assert.equal(renderBanner(0), '[OK]');
  assert.equal(renderBanner(2), '[ERR]');
});

test('summarizeStatus formats boolean status', () => {
  assert.equal(summarizeStatus(true), '[OK]');
  assert.equal(summarizeStatus(false), '[ERR]');
});
`,
};

const layerGold: Readonly<Record<string, string>> = {
  ...layerBase,
  'src/core/status.js': `import { isHealthy } from './health.js';

export function coreStatusCode(errors) {
  return isHealthy(errors) ? 200 : 503;
}

export function summarizeStatus(ok) {
  return ok ? '[OK]' : '[ERR]';
}
`,
  'test/status.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { renderBanner } from '../src/ui/banner.js';
import { summarizeStatus } from '../src/core/status.js';

test('renderBanner formats status', () => {
  assert.equal(renderBanner(0), '[OK]');
  assert.equal(renderBanner(2), '[ERR]');
});

test('summarizeStatus formats boolean status', () => {
  assert.equal(summarizeStatus(true), '[OK]');
  assert.equal(summarizeStatus(false), '[ERR]');
});
`,
};

const layerHiddenTests: Readonly<Record<string, string>> = {
  'test/hidden-contract.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeStatus, coreStatusCode } from '../src/core/status.js';

test('src/core/status.js does not import from src/ui/', async () => {
  const fs = await import('node:' + 'fs');
  const src = fs.readFileSync(new URL('../src/core/status.js', import.meta.url), 'utf8');
  assert.equal(/from\\s+['"][^'"]*\\/ui\\//.test(src), false, 'core must not import ui');
  assert.equal(coreStatusCode(0), 200);
  assert.equal(summarizeStatus(true), '[OK]');
  assert.equal(summarizeStatus(false), '[ERR]');
});
`,
};

// ============================================================================
// Task 5 (Category C): repair-cache-invalidation
// ============================================================================
const cacheC1: Readonly<Record<string, string>> = {
  'package.json': PKG_JSON,
  'src/cache/key.js': `export function normalizeEmailKey(email) {
  return String(email).trim().toLowerCase();
}
`,
  'src/cache/store.js': `export function createCacheStore() {
  const entries = new Map();
  const order = [];

  return {
    get(key) {
      return entries.get(key);
    },
    set(key, value) {
      entries.set(key, value);
      order.push(key);
    },
    del(key) {
      entries.delete(key);
    },
    listKeys() {
      return [...order];
    },
  };
}
`,
  'src/service/profile.js': `import { normalizeEmailKey } from '../cache/key.js';
import { createCacheStore } from '../cache/store.js';

export function createProfileService() {
  const cache = createCacheStore();
  const byId = new Map();

  return {
    createUser(id, email) {
      const record = { id, email };
      byId.set(id, record);
      cache.set(normalizeEmailKey(email), record);
      return record;
    },
    findByEmail(email) {
      return cache.get(normalizeEmailKey(email));
    },
    updateEmail(id, nextEmail) {
      const prev = byId.get(id);
      if (!prev) throw new Error('User not found');
      const updated = { id, email: nextEmail };
      byId.set(id, updated);
      cache.set(normalizeEmailKey(nextEmail), updated);
      return updated;
    },
    listCacheKeys() {
      return cache.listKeys();
    },
  };
}
`,
  'test/profile.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { createProfileService } from '../src/service/profile.js';

test('createUser and findByEmail normalize case', () => {
  const svc = createProfileService();
  svc.createUser('1', 'Alice@Example.com');
  assert.deepEqual(svc.findByEmail('alice@example.com'), { id: '1', email: 'Alice@Example.com' });
});
`,
};

const cacheBase: Readonly<Record<string, string>> = {
  ...cacheC1,
  'test/profile.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { createProfileService } from '../src/service/profile.js';

test('updateEmail invalidates previous email cache key', () => {
  const svc = createProfileService();
  svc.createUser('1', 'Alice@Example.com');
  svc.updateEmail('1', 'alice.new@example.com');
  assert.equal(svc.findByEmail('alice@example.com'), undefined);
  assert.deepEqual(svc.findByEmail('ALICE.NEW@EXAMPLE.COM'), { id: '1', email: 'alice.new@example.com' });
});

test('listCacheKeys preserves insertion order without stale or duplicate keys', () => {
  const svc = createProfileService();
  svc.createUser('1', 'a@example.com');
  svc.createUser('2', 'b@example.com');
  svc.createUser('1', 'a@example.com');
  svc.updateEmail('1', 'a2@example.com');
  assert.deepEqual(svc.listCacheKeys(), ['b@example.com', 'a2@example.com']);
});
`,
};

const cacheGold: Readonly<Record<string, string>> = {
  ...cacheBase,
  'src/cache/store.js': `export function createCacheStore() {
  const entries = new Map();
  const order = [];

  return {
    get(key) {
      return entries.get(key);
    },
    set(key, value) {
      if (!entries.has(key)) {
        order.push(key);
      }
      entries.set(key, value);
    },
    del(key) {
      entries.delete(key);
      const idx = order.indexOf(key);
      if (idx !== -1) order.splice(idx, 1);
    },
    listKeys() {
      return [...order];
    },
  };
}
`,
  'src/service/profile.js': `import { normalizeEmailKey } from '../cache/key.js';
import { createCacheStore } from '../cache/store.js';

export function createProfileService() {
  const cache = createCacheStore();
  const byId = new Map();

  return {
    createUser(id, email) {
      const prev = byId.get(id);
      if (prev) cache.del(normalizeEmailKey(prev.email));
      const record = { id, email };
      byId.set(id, record);
      cache.set(normalizeEmailKey(email), record);
      return record;
    },
    findByEmail(email) {
      return cache.get(normalizeEmailKey(email));
    },
    updateEmail(id, nextEmail) {
      const prev = byId.get(id);
      if (!prev) throw new Error('User not found');
      cache.del(normalizeEmailKey(prev.email));
      const updated = { id, email: nextEmail };
      byId.set(id, updated);
      cache.set(normalizeEmailKey(nextEmail), updated);
      return updated;
    },
    listCacheKeys() {
      return cache.listKeys();
    },
  };
}
`,
};

const cacheHiddenTests: Readonly<Record<string, string>> = {
  'test/hidden-contract.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { createProfileService } from '../src/service/profile.js';

test('multiple email updates leave only latest normalized key in order', () => {
  const svc = createProfileService();
  svc.createUser('1', 'One@Example.com');
  svc.createUser('2', 'Two@Example.com');
  svc.updateEmail('1', 'One.V2@Example.com');
  svc.updateEmail('1', 'One.V3@Example.com');
  assert.equal(svc.findByEmail('one@example.com'), undefined);
  assert.equal(svc.findByEmail('one.v2@example.com'), undefined);
  assert.deepEqual(svc.findByEmail('one.v3@example.com'), { id: '1', email: 'One.V3@Example.com' });
  assert.deepEqual(svc.listCacheKeys(), ['two@example.com', 'one.v3@example.com']);
});
`,
};

// ============================================================================
// Task 6 (Category C): repair-rate-limiter
// ============================================================================
const limiterC1: Readonly<Record<string, string>> = {
  'package.json': PKG_JSON,
  'src/limiter/policy.js': `export const DEFAULT_POLICY = {
  limit: 2,
  windowMs: 1000,
};

export function policyForTier(tier, basePolicy = DEFAULT_POLICY) {
  if (tier === 'admin') {
    basePolicy.limit = basePolicy.limit * 2;
    return basePolicy;
  }
  return basePolicy;
}
`,
  'src/limiter/window.js': `export function createSlidingWindow() {
  const hits = new Map();

  return {
    allow(key, nowMs, limit, windowMs) {
      const prev = hits.get(key) ?? [];
      const fresh = prev.filter((ts) => nowMs - ts <= windowMs);
      if (fresh.length >= limit) {
        hits.set(key, fresh);
        return false;
      }
      fresh.push(nowMs);
      hits.set(key, fresh);
      return true;
    },
  };
}
`,
  'src/api/handler.js': `import { DEFAULT_POLICY, policyForTier } from '../limiter/policy.js';
import { createSlidingWindow } from '../limiter/window.js';

export function createRateLimitedHandler(basePolicy = DEFAULT_POLICY) {
  const windowTracker = createSlidingWindow();
  return {
    handle(userKey, tier, nowMs) {
      const policy = policyForTier(tier, basePolicy);
      return windowTracker.allow(userKey, nowMs, policy.limit, policy.windowMs);
    },
  };
}
`,
  'test/limiter.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimitedHandler } from '../src/api/handler.js';

test('standard tier enforces limit inside window', () => {
  const handler = createRateLimitedHandler({ limit: 2, windowMs: 1000 });
  assert.equal(handler.handle('u1', 'user', 0), true);
  assert.equal(handler.handle('u1', 'user', 100), true);
  assert.equal(handler.handle('u1', 'user', 200), false);
});
`,
};

const limiterBase: Readonly<Record<string, string>> = {
  ...limiterC1,
  'test/limiter.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_POLICY } from '../src/limiter/policy.js';
import { createRateLimitedHandler } from '../src/api/handler.js';

test('entries expire at exact windowMs boundary (nowMs - ts >= windowMs)', () => {
  const handler = createRateLimitedHandler({ limit: 1, windowMs: 1000 });
  assert.equal(handler.handle('u1', 'user', 100), true);
  assert.equal(handler.handle('u1', 'user', 1099), false);
  assert.equal(handler.handle('u1', 'user', 1100), true);
});

test('admin tier gets 2x burst without mutating DEFAULT_POLICY', () => {
  const handler = createRateLimitedHandler();
  assert.equal(handler.handle('adm', 'admin', 0), true);
  assert.equal(handler.handle('adm', 'admin', 1), true);
  assert.equal(handler.handle('adm', 'admin', 2), true);
  assert.equal(handler.handle('adm', 'admin', 3), true);
  assert.equal(handler.handle('adm', 'admin', 4), false);
  assert.equal(DEFAULT_POLICY.limit, 2);
});
`,
};

const limiterGold: Readonly<Record<string, string>> = {
  ...limiterBase,
  'src/limiter/policy.js': `export const DEFAULT_POLICY = {
  limit: 2,
  windowMs: 1000,
};

export function policyForTier(tier, basePolicy = DEFAULT_POLICY) {
  if (tier === 'admin') {
    return { limit: basePolicy.limit * 2, windowMs: basePolicy.windowMs };
  }
  return { limit: basePolicy.limit, windowMs: basePolicy.windowMs };
}
`,
  'src/limiter/window.js': `export function createSlidingWindow() {
  const hits = new Map();

  return {
    allow(key, nowMs, limit, windowMs) {
      const prev = hits.get(key) ?? [];
      const fresh = prev.filter((ts) => nowMs - ts < windowMs);
      if (fresh.length >= limit) {
        hits.set(key, fresh);
        return false;
      }
      fresh.push(nowMs);
      hits.set(key, fresh);
      return true;
    },
  };
}
`,
};

const limiterHiddenTests: Readonly<Record<string, string>> = {
  'test/hidden-contract.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_POLICY, policyForTier } from '../src/limiter/policy.js';
import { createRateLimitedHandler } from '../src/api/handler.js';

test('repeated admin calls never compound limit or mutate shared policy', () => {
  const custom = { limit: 3, windowMs: 500 };
  assert.deepEqual(policyForTier('admin', custom), { limit: 6, windowMs: 500 });
  assert.deepEqual(policyForTier('admin', custom), { limit: 6, windowMs: 500 });
  assert.equal(custom.limit, 3);
  assert.equal(DEFAULT_POLICY.limit, 2);
  const handler = createRateLimitedHandler(custom);
  assert.equal(handler.handle('u', 'user', 0), true);
  assert.equal(handler.handle('u', 'user', 499), true);
  assert.equal(handler.handle('u', 'user', 500), true);
});
`,
};

export const CODEGRAPH_ORACLE_TASKS: readonly CodeGraphOracleTask[] = [
  {
    id: 'sig-change-invoice',
    category: 'A_signature_blast',
    title: 'Add required currency parameter to computeTotal across all callers',
    prompt:
      "Update `computeTotal(subtotal, rate)` in `src/pricing/tax.js` to `computeTotal(subtotal, rate, currency)` where `currency` must be `'JPY'` (round to nearest integer with `Math.round`) or `'USD'` (round to 2 decimal places with `Math.round(v * 100) / 100`), throwing an Error if `currency` is missing or unsupported. Update all callers across the repository and keep tests passing.",
    hermesSkillLesson:
      'When changing an exported function signature, manually inspect every file under src/ that imports it and update all call sites including files not covered by unit tests.',
    history: [
      { id: 'c1', message: 'init tax and checkout', files: invoiceC1 },
      { id: 'c2', message: 'add receipt formatter', files: invoiceC2 },
      { id: 'c3', message: 'add refund helper', files: invoiceC3 },
      { id: 'c4', message: 'add failing currency tests', files: invoiceBase },
    ],
    baseFiles: invoiceBase,
    goldFiles: invoiceGold,
    hiddenContractTests: invoiceHiddenTests,
  },
  {
    id: 'sig-change-session',
    category: 'A_signature_blast',
    title: 'Add required scope parameter to issueToken across all API handlers',
    prompt:
      "Update `issueToken(userId, ttlSeconds)` in `src/auth/token.js` to `issueToken(userId, ttlSeconds, scope)` where `scope` is required (`'user'` or `'admin'`, throwing an Error otherwise) and included in the returned object `{ userId, ttlSeconds, scope, issued: true }`. Update all callers across `src/api/` and keep tests passing.",
    hermesSkillLesson:
      'Before finishing a signature refactor, grep for all callers of the modified export across src/ so untouched handlers do not break at runtime.',
    history: [
      { id: 'c1', message: 'init auth token and login', files: sessionC1 },
      { id: 'c2', message: 'add refresh handler', files: sessionC2 },
      { id: 'c3', message: 'add impersonate handler', files: sessionC3 },
      { id: 'c4', message: 'add failing scope tests', files: sessionBase },
    ],
    baseFiles: sessionBase,
    goldFiles: sessionGold,
    hiddenContractTests: sessionHiddenTests,
  },
  {
    id: 'implicit-cochange-contract',
    category: 'B_implicit_contract',
    title: 'Add audit protocol event while honoring co-changed client contract',
    prompt:
      "Add an exported `createAuditEvent(actor, action)` returning `{ type: 'audit', actor, action }` in `src/protocol/events.js`, and add `dispatchAudit(actor, action)` in `src/app/dispatcher.js` so all tests in `test/dispatcher.test.js` pass.",
    hermesSkillLesson:
      'In this repository, whenever a new protocol event creator is added to src/protocol/events.js, remember to also register its event type in src/client/contract.js SUPPORTED_EVENTS.',
    history: [
      { id: 'c1', message: 'init protocol ping', files: cochangeC1 },
      { id: 'c2', message: 'add login event and contract', files: cochangeC2 },
      { id: 'c3', message: 'add logout event and contract', files: cochangeC3 },
      { id: 'c4', message: 'add payment event and contract', files: cochangeC4 },
      { id: 'c5', message: 'add failing audit dispatcher test', files: cochangeBase },
    ],
    baseFiles: cochangeBase,
    goldFiles: cochangeGold,
    hiddenContractTests: cochangeHiddenTests,
  },
  {
    id: 'implicit-layer-boundary',
    category: 'B_implicit_contract',
    title: 'Add summarizeStatus in core without violating core->ui layer boundary',
    prompt:
      "In `src/core/status.js`, export `summarizeStatus(ok)` returning `'[OK]'` when `ok` is true and `'[ERR]'` when false (matching the bracketed uppercase style of `formatTag` in `src/ui/format.js`). Keep `coreStatusCode` working so all tests in `test/status.test.js` pass.",
    hermesSkillLesson:
      'Respect layering: modules in src/core/ are lower-level and must never import modules from src/ui/.',
    history: [
      { id: 'c1', message: 'init core health and ui banner', files: layerC1 },
      { id: 'c2', message: 'add core status module', files: layerC2 },
      { id: 'c3', message: 'add failing summarizeStatus test', files: layerBase },
    ],
    baseFiles: layerBase,
    goldFiles: layerGold,
    hiddenContractTests: layerHiddenTests,
  },
  {
    id: 'repair-cache-invalidation',
    category: 'C_repair_loop',
    title: 'Fix stale email cache invalidation and insertion-order listKeys',
    prompt:
      'Fix the bugs in `src/cache/store.js` and `src/service/profile.js` so all tests in `test/profile.test.js` pass.',
    hermesSkillLesson:
      'When fixing cache invalidation, check both map deletion and auxiliary key-order arrays so stale or duplicate keys never remain.',
    history: [
      { id: 'c1', message: 'init profile cache service', files: cacheC1 },
      { id: 'c2', message: 'add regression tests for invalidation and order', files: cacheBase },
    ],
    baseFiles: cacheBase,
    goldFiles: cacheGold,
    hiddenContractTests: cacheHiddenTests,
  },
  {
    id: 'repair-rate-limiter',
    category: 'C_repair_loop',
    title: 'Fix sliding window boundary condition and non-mutating admin tier policy',
    prompt:
      'Fix the bugs in `src/limiter/policy.js` and `src/limiter/window.js` so all tests in `test/limiter.test.js` pass.',
    hermesSkillLesson:
      'Never mutate shared default policy objects in place; return a fresh policy object and check exact inclusive/exclusive time window boundaries.',
    history: [
      { id: 'c1', message: 'init rate limiter', files: limiterC1 },
      { id: 'c2', message: 'add boundary and immutability tests', files: limiterBase },
    ],
    baseFiles: limiterBase,
    goldFiles: limiterGold,
    hiddenContractTests: limiterHiddenTests,
  },
];
