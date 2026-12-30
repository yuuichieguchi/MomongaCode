import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MINIMAL_CHILD_PATH, createHostExec, nodeFileSystem, systemRandom } from '@momonga/foundation';
import { createRunNotifier, createWorkflowService, fixedSandboxBindings } from '@momonga/runtime';
import { createUnsandboxed } from '@momonga/sandbox';
import type { Sandbox } from '@momonga/sandbox';
import { TEST_CHILD_UNPROTECTED, createFakeTimers, testKernelLock } from '@momonga/testkit';
import { createBuiltinTools } from '@momonga/tools';
import type { AnyTool, LspHost } from '@momonga/tools';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';

const testSandbox = (): Sandbox => {
  const inner = createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 });
  return { ...inner, kind: 'seatbelt' };
};

const nodeToolsOverride = () => ({
  sandboxes: fixedSandboxBindings(testSandbox()),
  envFor: () => ({ PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, LANG: 'C' }),
});

const REAL_FILE_TOOLS = new Set(['Read', 'Write', 'Edit']);

const withRealFileTools = (env: Env): (() => AnyTool[]) => () => [
  ...env.toolbox.tools().filter((tool) => !REAL_FILE_TOOLS.has(tool.name)),
  ...createBuiltinTools({ sandbox: 'seatbelt', sandboxNetwork: 'deny', shell: { description: '/bin/bash' } }).filter((tool) => REAL_FILE_TOOLS.has(tool.name)),
];

const commitRepo = async (
  cwd: string,
  exec: ReturnType<typeof createHostExec>,
  files: Readonly<Record<string, string>>,
  message: string,
): Promise<void> => {
  const signal = new AbortController().signal;
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(cwd, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, 'utf8');
  }
  await exec('git', ['-C', cwd, 'add', '.'], { signal });
  await exec('git', ['-C', cwd, 'commit', '-m', message], { signal });
};

const setupProjectHistory = async (projectDir: string, homeDir: string) => {
  const exec = createHostExec({
    PATH: MINIMAL_CHILD_PATH,
    HOME: homeDir,
    GIT_AUTHOR_NAME: 'Worker Tester',
    GIT_AUTHOR_EMAIL: 'worker@example.com',
    GIT_COMMITTER_NAME: 'Worker Tester',
    GIT_COMMITTER_EMAIL: 'worker@example.com',
  });
  const signal = new AbortController().signal;
  await exec('git', ['-C', projectDir, 'init', '-b', 'main'], { signal });
  await commitRepo(
    projectDir,
    exec,
    {
      'src/protocol/events.js': "export function createPingEvent() {\n  return { type: 'ping' };\n}\n",
      'src/client/contract.js': "export const SUPPORTED = ['ping'];\n",
      'src/notes.js': 'export const note = "committed";\n',
    },
    'c1: init',
  );
  await commitRepo(
    projectDir,
    exec,
    {
      'src/protocol/events.js': "export function createPingEvent() {\n  return { type: 'ping' };\n}\nexport function createLoginEvent() {\n  return { type: 'login' };\n}\n",
      'src/client/contract.js': "export const SUPPORTED = ['ping', 'login'];\n",
    },
    'c2: login',
  );
  await commitRepo(
    projectDir,
    exec,
    {
      'src/protocol/events.js': "export function createPingEvent() {\n  return { type: 'ping' };\n}\nexport function createLoginEvent() {\n  return { type: 'login' };\n}\nexport function createLogoutEvent() {\n  return { type: 'logout' };\n}\n",
      'src/client/contract.js': "export const SUPPORTED = ['ping', 'login', 'logout'];\n",
    },
    'c3: logout',
  );
  return exec;
};

const setupCallerAndTestRepo = async (projectDir: string, homeDir: string) => {
  const exec = createHostExec({
    PATH: MINIMAL_CHILD_PATH,
    HOME: homeDir,
    GIT_AUTHOR_NAME: 'Worker Tester',
    GIT_AUTHOR_EMAIL: 'worker@example.com',
    GIT_COMMITTER_NAME: 'Worker Tester',
    GIT_COMMITTER_EMAIL: 'worker@example.com',
  });
  const signal = new AbortController().signal;
  await exec('git', ['-C', projectDir, 'init', '-b', 'main'], { signal });
  await commitRepo(
    projectDir,
    exec,
    {
      'package.json': '{\n  "name": "caller-repo",\n  "type": "module"\n}\n',
      'src/pricing/tax.js': 'export function computeTotal(subtotal, rate) {\n  return Math.round(subtotal * (1 + rate) * 100) / 100;\n}\n',
      'src/orders/receipt.js': "import { computeTotal } from '../pricing/tax.js';\nexport function formatReceipt(subtotal, rate) {\n  return `total=${computeTotal(subtotal, rate)}`;\n}\n",
      'test/receipt.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { formatReceipt } from '../src/orders/receipt.js';\ntest('formatReceipt works', () => {\n  assert.equal(formatReceipt(100, 0.1), 'total=110');\n});\n",
    },
    'c1: init pricing and receipt',
  );
  return exec;
};

describe('worker stopGate non-destructive false-done prevention', () => {
  it('keeps good edits intact on Stage 1 violation for incremental repair and emits false_done_prevented summary', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const exec = await setupProjectHistory(env.project, env.home);
    const workflow = createWorkflowService({
      store: env.store,
      clock: env.clock,
      timers: createFakeTimers(env.clock),
      files: nodeFileSystem,
      random: systemRandom,
      lock: testKernelLock(),
      notifier: createRunNotifier(),
      execCommand: exec,
      defaults: { runTimeoutMs: 60_000, limits: { maxSteps: 20, maxTotalTokens: 100_000, approvalTtlMs: 30_000, loopThreshold: 4 } },
    });
    await workflow.evolveOracles({ cwd: env.project }, new AbortController().signal);

    // Pre-existing unstaged hand edit by the user must remain untouched
    const userNotesPath = path.join(env.project, 'src/notes.js');
    fs.writeFileSync(userNotesPath, 'export const note = "unstaged user hand-edit";\n', 'utf8');

    const eventsPath = path.join(env.project, 'src/protocol/events.js');
    const contractPath = path.join(env.project, 'src/client/contract.js');
    const origEvents = fs.readFileSync(eventsPath, 'utf8');
    const origContract = fs.readFileSync(contractPath, 'utf8');

    // Attempt 1: edits only events.js (misses contract.js) -> declares done -> Stage 1 rejects WITHOUT rolling back events.js
    env.gateway.script.push(
      callsStep([
        { callId: 'r1', name: 'Read', args: { file_path: eventsPath } },
        { callId: 'r2', name: 'Read', args: { file_path: contractPath } },
      ]),
      callsStep([
        {
          callId: 'c1',
          name: 'Edit',
          args: {
            file_path: eventsPath,
            old_string: "export function createLogoutEvent() {\n  return { type: 'logout' };\n}",
            new_string: "export function createLogoutEvent() {\n  return { type: 'logout' };\n}\nexport function createAuditEvent() {\n  return { type: 'audit' };\n}",
          },
        },
      ]),
      textStep('Added createAuditEvent.'),
      // Attempt 2: incrementally updates ONLY contract.js because events.js was kept on disk
      callsStep([
        {
          callId: 'c2',
          name: 'Edit',
          args: {
            file_path: contractPath,
            old_string: "export const SUPPORTED = ['ping', 'login', 'logout'];",
            new_string: "export const SUPPORTED = ['ping', 'login', 'logout', 'audit'];",
          },
        },
      ]),
      textStep('Updated contract.'),
    );

    const run = await env.enqueue('Add createAuditEvent');
    const worker = env.worker('w-oracle-incremental', {
      toolList: withRealFileTools(env),
      codeGraphOracle: {
        inspectPostWrite: (input) => workflow.inspectPostWriteBlastRadius(input),
        checkStopGate: (input, signal) => workflow.checkStopGateOracles(input, signal),
      },
    });
    await env.runOnce(worker);

    expect(env.run(run.id).status).toBe('COMPLETED');
    const notices = env.ofType(run.id, 'notice');
    expect(notices.some((n) => n.code === 'codegraph_oracle_rejected' && n.message.includes('keeping edits for incremental fix'))).toBe(true);
    expect(notices.some((n) => n.code === 'false_done_prevented' && n.message.includes('Caught before completion:'))).toBe(true);
    expect(fs.readFileSync(eventsPath, 'utf8')).not.toBe(origEvents);
    expect(fs.readFileSync(eventsPath, 'utf8')).toContain('createAuditEvent');
    expect(fs.readFileSync(contractPath, 'utf8')).not.toBe(origContract);
    expect(fs.readFileSync(contractPath, 'utf8')).toContain("'audit'");
    expect(fs.readFileSync(userNotesPath, 'utf8')).toBe('export const note = "unstaged user hand-edit";\n');

    // Edit output on events.js included the co-change contract target immediately
    const c1Done = env.ofType(run.id, 'tool.completed').find((e) => e.output.includes('events.js'));
    expect(c1Done?.output).toContain('Blast radius');
    expect(c1Done?.output).toContain('src/client/contract.js');
  }, 15_000);

  it('stops with conditions_unmet after maxRetries when violation persists', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const exec = await setupProjectHistory(env.project, env.home);
    const workflow = createWorkflowService({
      store: env.store,
      clock: env.clock,
      timers: createFakeTimers(env.clock),
      files: nodeFileSystem,
      random: systemRandom,
      lock: testKernelLock(),
      notifier: createRunNotifier(),
      execCommand: exec,
      defaults: { runTimeoutMs: 60_000, limits: { maxSteps: 20, maxTotalTokens: 100_000, approvalTtlMs: 30_000, loopThreshold: 4 } },
    });
    await workflow.evolveOracles({ cwd: env.project }, new AbortController().signal);

    const eventsPath = path.join(env.project, 'src/protocol/events.js');
    env.gateway.script.push(
      callsStep([{ callId: 'r1', name: 'Read', args: { file_path: eventsPath } }]),
      callsStep([
        {
          callId: 'c1',
          name: 'Edit',
          args: {
            file_path: eventsPath,
            old_string: "export function createLogoutEvent() {\n  return { type: 'logout' };\n}",
            new_string: "export function createLogoutEvent() {\n  return { type: 'logout' };\n}\nexport function createAuditEvent() {\n  return { type: 'audit' };\n}",
          },
        },
      ]),
      textStep('Done 1.'),
      textStep('Done 2.'),
      textStep('Done 3.'),
    );

    const run = await env.enqueue('Add createAuditEvent without contract');
    const worker = env.worker('w-oracle-exhaust', {
      toolList: withRealFileTools(env),
      codeGraphOracle: { checkStopGate: (input, signal) => workflow.checkStopGateOracles(input, signal) },
    });
    await env.runOnce(worker);

    expect(env.run(run.id).status).toBe('STOPPED');
    expect(env.run(run.id).stopReason).toBe('conditions_unmet');
    const notices = env.ofType(run.id, 'notice');
    expect(notices.filter((n) => n.code === 'codegraph_oracle_rejected')).toHaveLength(2);
    expect(notices.some((n) => n.code === 'codegraph_oracle_exhausted' && n.message.includes('/oracle override'))).toBe(true);
  }, 15_000);

  it('injects post-write blast radius and caller LSP errors directly into Edit output', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const exec = await setupCallerAndTestRepo(env.project, env.home);
    const workflow = createWorkflowService({
      store: env.store,
      clock: env.clock,
      timers: createFakeTimers(env.clock),
      files: nodeFileSystem,
      random: systemRandom,
      lock: testKernelLock(),
      notifier: createRunNotifier(),
      execCommand: exec,
      defaults: { runTimeoutMs: 60_000, limits: { maxSteps: 20, maxTotalTokens: 100_000, approvalTtlMs: 30_000, loopThreshold: 4 } },
    });

    const taxPath = path.join(env.project, 'src/pricing/tax.js');
    const receiptPath = path.join(env.project, 'src/orders/receipt.js');
    const fakeLsp: LspHost = {
      query: async () => ({ operation: 'diagnostics', diagnostics: [] }),
      diagnosticsAfterWrite: async (filePath, text) => {
        if (filePath.endsWith('receipt.js') && text.includes('computeTotal(subtotal, rate)')) {
          return [
            {
              uri: `file://${filePath}`,
              range: { start: { line: 2, character: 18 }, end: { line: 2, character: 44 } },
              severity: 'error',
              message: 'Expected 3 arguments, but got 2.',
            },
          ];
        }
        return [];
      },
    };

    env.gateway.script.push(
      callsStep([
        { callId: 'r1', name: 'Read', args: { file_path: taxPath } },
        { callId: 'r2', name: 'Read', args: { file_path: receiptPath } },
      ]),
      callsStep([
        {
          callId: 'e1',
          name: 'Edit',
          args: {
            file_path: taxPath,
            old_string: 'export function computeTotal(subtotal, rate) {',
            new_string: 'export function computeTotal(subtotal, rate, currency) {',
          },
        },
      ]),
      callsStep([
        {
          callId: 'e2',
          name: 'Edit',
          args: {
            file_path: receiptPath,
            old_string: 'computeTotal(subtotal, rate)',
            new_string: "computeTotal(subtotal, rate, 'USD')",
          },
        },
      ]),
      textStep('Updated computeTotal and receipt caller.'),
    );

    const run = await env.enqueue('Add required currency parameter');
    const worker = env.worker('w-blast-lsp', {
      toolList: withRealFileTools(env),
      tools: { ...nodeToolsOverride(), lspHost: () => fakeLsp },
      codeGraphOracle: {
        inspectPostWrite: (input) => workflow.inspectPostWriteBlastRadius(input),
        checkStopGate: (input, signal) => workflow.checkStopGateOracles(input, signal),
      },
    });
    await env.runOnce(worker);

    expect(env.run(run.id).status, JSON.stringify(env.run(run.id).error)).toBe('COMPLETED');
    const e1Done = env.ofType(run.id, 'tool.completed').find((e) => e.output.includes('has been updated') && e.output.includes('tax.js'));
    expect(e1Done?.output).toContain('Blast radius');
    expect(e1Done?.output).toContain('src/orders/receipt.js');
    expect(e1Done?.output).toContain('[LSP error] src/orders/receipt.js:3:19 [error] Expected 3 arguments, but got 2.');
  }, 15_000);

  it('auto-warms oracles on first run, catches broken callers and runs impacted node:test without manual config', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const exec = await setupCallerAndTestRepo(env.project, env.home);
    const workflow = createWorkflowService({
      store: env.store,
      clock: env.clock,
      timers: createFakeTimers(env.clock),
      files: nodeFileSystem,
      random: systemRandom,
      lock: testKernelLock(),
      notifier: createRunNotifier(),
      execCommand: exec,
      defaults: { runTimeoutMs: 60_000, limits: { maxSteps: 20, maxTotalTokens: 100_000, approvalTtlMs: 30_000, loopThreshold: 4 } },
    });

    const taxPath = path.join(env.project, 'src/pricing/tax.js');
    const receiptPath = path.join(env.project, 'src/orders/receipt.js');
    expect(fs.existsSync(path.join(env.project, '.momonga/oracles.json'))).toBe(false);

    env.gateway.script.push(
      callsStep([
        { callId: 'r1', name: 'Read', args: { file_path: taxPath } },
        { callId: 'r2', name: 'Read', args: { file_path: receiptPath } },
      ]),
      callsStep([
        {
          callId: 'e1',
          name: 'Edit',
          args: {
            file_path: taxPath,
            old_string: 'export function computeTotal(subtotal, rate) {\n  return Math.round(subtotal * (1 + rate) * 100) / 100;\n}',
            new_string: "export function computeTotal(subtotal, rate, currency) {\n  if (currency !== 'USD') throw new Error('missing currency');\n  return Math.round(subtotal * (1 + rate) * 100) / 100;\n}",
          },
        },
      ]),
      textStep('Updated computeTotal.'),
      // Incremental fix after Stage 1 catches broken caller receipt.js
      callsStep([
        {
          callId: 'e2',
          name: 'Edit',
          args: {
            file_path: receiptPath,
            old_string: 'computeTotal(subtotal, rate)',
            new_string: "computeTotal(subtotal, rate, 'USD')",
          },
        },
      ]),
      textStep('Fixed receipt caller.'),
    );

    const run = await env.enqueue('Require currency in computeTotal');
    const worker = env.worker('w-zero-config-test', {
      toolList: withRealFileTools(env),
      tools: nodeToolsOverride(),
      codeGraphOracle: {
        inspectPostWrite: (input) => workflow.inspectPostWriteBlastRadius(input),
        checkStopGate: (input, signal) => workflow.checkStopGateOracles(input, signal),
      },
    });
    await env.runOnce(worker);

    expect(env.run(run.id).status, JSON.stringify(env.run(run.id).error)).toBe('COMPLETED');
    const notices = env.ofType(run.id, 'notice');
    expect(notices.some((n) => n.code === 'codegraph_oracle_rejected')).toBe(true);
    const summary = notices.find((n) => n.code === 'false_done_prevented');
    expect(summary?.message).toContain('Caught before completion:');
    expect(summary?.message).toContain('src/orders/receipt.js');
    expect(summary?.message).toContain('test/receipt.test.js');
  }, 20_000);

  it('catches failing impacted node:test assertion even when arity matches, keeps edits on disk, and passes on retry', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const exec = await setupCallerAndTestRepo(env.project, env.home);
    const workflow = createWorkflowService({
      store: env.store,
      clock: env.clock,
      timers: createFakeTimers(env.clock),
      files: nodeFileSystem,
      random: systemRandom,
      lock: testKernelLock(),
      notifier: createRunNotifier(),
      execCommand: exec,
      defaults: { runTimeoutMs: 60_000, limits: { maxSteps: 20, maxTotalTokens: 100_000, approvalTtlMs: 30_000, loopThreshold: 4 } },
    });

    const taxPath = path.join(env.project, 'src/pricing/tax.js');

    env.gateway.script.push(
      callsStep([{ callId: 'r1', name: 'Read', args: { file_path: taxPath } }]),
      // Attempt 1: same arity (2 args), but breaks math logic -> test/receipt.test.js fails assertion
      callsStep([
        {
          callId: 'e1',
          name: 'Edit',
          args: {
            file_path: taxPath,
            old_string: 'return Math.round(subtotal * (1 + rate) * 100) / 100;',
            new_string: 'return Math.round(subtotal * rate * 100) / 100;',
          },
        },
      ]),
      textStep('Updated computeTotal calculation.'),
      // Attempt 2: fixes calculation incrementally on disk
      callsStep([
        {
          callId: 'e2',
          name: 'Edit',
          args: {
            file_path: taxPath,
            old_string: 'return Math.round(subtotal * rate * 100) / 100;',
            new_string: 'return Math.round(subtotal * (1 + rate) * 100) / 100;',
          },
        },
      ]),
      textStep('Fixed computeTotal calculation.'),
    );

    const run = await env.enqueue('Adjust computeTotal');
    const worker = env.worker('w-impacted-test-fail', {
      toolList: withRealFileTools(env),
      tools: nodeToolsOverride(),
      codeGraphOracle: {
        inspectPostWrite: (input) => workflow.inspectPostWriteBlastRadius(input),
        checkStopGate: (input, signal) => workflow.checkStopGateOracles(input, signal),
      },
    });
    await env.runOnce(worker);

    expect(env.run(run.id).status, JSON.stringify(env.run(run.id).error)).toBe('COMPLETED');
    const notices = env.ofType(run.id, 'notice');
    expect(notices.some((n) => n.code === 'codegraph_oracle_rejected' && n.message.includes('[Impacted test failed]'))).toBe(true);
    const summary = notices.find((n) => n.code === 'false_done_prevented');
    expect(summary?.message).toContain('Caught before completion:');
    expect(summary?.message).toContain('test/receipt.test.js');
  }, 20_000);

  it('skips oracle gate silently on read-only runs with no mutations', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    await setupProjectHistory(env.project, env.home);
    let called = false;

    env.gateway.script.push(textStep('Answered without editing.'));
    const run = await env.enqueue('Explain events.js');
    const worker = env.worker('w-oracle-readonly', {
      codeGraphOracle: {
        checkStopGate: async () => {
          called = true;
          return { kind: 'passed', activeRulesCount: 1 };
        },
      },
    });
    await env.runOnce(worker);

    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(called).toBe(false);
  });

  it('catches 2-hop barrel options-object required key on Edit and stopGate without wiping valid edits', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const exec = createHostExec({
      PATH: MINIMAL_CHILD_PATH,
      HOME: env.home,
      GIT_AUTHOR_NAME: 'Worker Tester',
      GIT_AUTHOR_EMAIL: 'worker@example.com',
      GIT_COMMITTER_NAME: 'Worker Tester',
      GIT_COMMITTER_EMAIL: 'worker@example.com',
    });
    const signal = new AbortController().signal;
    await exec('git', ['-C', env.project, 'init', '-b', 'main'], { signal });
    await commitRepo(
      env.project,
      exec,
      {
        'package.json': '{\n  "name": "acme-mono",\n  "type": "module"\n}\n',
        'packages/core/src/tax.js': 'export function computeTotal({ subtotal, rate }) {\n  return Math.round(subtotal * (1 + rate) * 100) / 100;\n}\n',
        'packages/core/src/index.js': "export { computeTotal } from './tax.js';\n",
        'packages/orders/src/receipt.js': "import { computeTotal } from '@acme/core';\nexport function formatReceipt(subtotal, rate) {\n  return `total=${computeTotal({ subtotal, rate })}`;\n}\n",
      },
      'c1: init monorepo barrel options',
    );

    const taxPath = path.join(env.project, 'packages/core/src/tax.js');
    const receiptPath = path.join(env.project, 'packages/orders/src/receipt.js');

    env.gateway.script.push(
      callsStep([
        { callId: 'r1', name: 'Read', args: { file_path: taxPath } },
        { callId: 'r2', name: 'Read', args: { file_path: receiptPath } },
      ]),
      callsStep([
        {
          callId: 'e1',
          name: 'Edit',
          args: {
            file_path: taxPath,
            old_string: 'export function computeTotal({ subtotal, rate }) {',
            new_string: 'export function computeTotal({ subtotal, rate, currency }) {\n  if (!currency) throw new Error("currency required");',
          },
        },
      ]),
      textStep('Updated computeTotal options.'),
      callsStep([
        {
          callId: 'e2',
          name: 'Edit',
          args: {
            file_path: receiptPath,
            old_string: 'computeTotal({ subtotal, rate })',
            new_string: "computeTotal({ subtotal, rate, currency: 'USD' })",
          },
        },
      ]),
      textStep('Updated receipt caller.'),
    );

    const workflow = workflowCreateHelper(env, exec);
    const run = await env.enqueue('Require currency option');
    const worker = env.worker('w-barrel-options', {
      toolList: withRealFileTools(env),
      tools: nodeToolsOverride(),
      codeGraphOracle: {
        inspectPostWrite: (input) => workflow.inspectPostWriteBlastRadius(input),
        checkStopGate: (input, sig) => workflow.checkStopGateOracles(input, sig),
      },
    });
    await env.runOnce(worker);

    expect(env.run(run.id).status, JSON.stringify(env.run(run.id).error)).toBe('COMPLETED');
    const e1Done = env.ofType(run.id, 'tool.completed').find((e) => e.output.includes('tax.js'));
    expect(e1Done?.output).toContain('packages/orders/src/receipt.js');
    expect(e1Done?.output).toContain("missing newly required property 'currency'");
    const notices = env.ofType(run.id, 'notice');
    expect(notices.some((n) => n.code === 'codegraph_oracle_rejected')).toBe(true);
    expect(notices.some((n) => n.code === 'false_done_prevented')).toBe(true);
  }, 20_000);

  it('runs zero-config tsc --noEmit gate on modified TypeScript files when no LSP server is configured', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const exec = createHostExec({
      PATH: MINIMAL_CHILD_PATH,
      HOME: env.home,
      GIT_AUTHOR_NAME: 'Worker Tester',
      GIT_AUTHOR_EMAIL: 'worker@example.com',
      GIT_COMMITTER_NAME: 'Worker Tester',
      GIT_COMMITTER_EMAIL: 'worker@example.com',
    });
    const signal = new AbortController().signal;
    await exec('git', ['-C', env.project, 'init', '-b', 'main'], { signal });
    await commitRepo(
      env.project,
      exec,
      {
        'package.json': '{\n  "name": "ts-gate-repo",\n  "type": "module"\n}\n',
        'tsconfig.json': JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2022',
              module: 'NodeNext',
              moduleResolution: 'NodeNext',
              allowImportingTsExtensions: true,
              noEmit: true,
              strict: true,
              skipLibCheck: true,
              types: [],
            },
            include: ['src/**/*.ts'],
          },
          null,
          2,
        ),
        'src/math.ts': 'export function add(a: number, b: number): number {\n  return a + b;\n}\n',
        'src/app.ts': "import { add } from './math.ts';\nexport const sum: number = add(1, 2);\n",
      },
      'c1: init ts repo',
    );

    const binDir = path.join(env.project, 'node_modules', '.bin');
    fs.mkdirSync(binDir, { recursive: true });
    const realTsc = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsc');
    fs.symlinkSync(realTsc, path.join(binDir, 'tsc'));

    const workflow = workflowCreateHelper(env, exec);
    const mathPath = path.join(env.project, 'src/math.ts');

    env.gateway.script.push(
      callsStep([{ callId: 'r1', name: 'Read', args: { file_path: mathPath } }]),
      // Return type changed from number -> string (arity unchanged, breaks src/app.ts!)
      callsStep([
        {
          callId: 'e1',
          name: 'Edit',
          args: {
            file_path: mathPath,
            old_string: 'export function add(a: number, b: number): number {\n  return a + b;\n}',
            new_string: 'export function add(a: number, b: number): string {\n  return String(a + b);\n}',
          },
        },
      ]),
      textStep('Changed add return type.'),
      // Incremental fix restores number return type
      callsStep([
        {
          callId: 'e2',
          name: 'Edit',
          args: {
            file_path: mathPath,
            old_string: 'export function add(a: number, b: number): string {\n  return String(a + b);\n}',
            new_string: 'export function add(a: number, b: number): number {\n  return a + b;\n}',
          },
        },
      ]),
      textStep('Restored add return type.'),
    );

    const run = await env.enqueue('Update add return type');
    const worker = env.worker('w-tsc-gate', {
      toolList: withRealFileTools(env),
      tools: nodeToolsOverride(),
      codeGraphOracle: {
        inspectPostWrite: (input) => workflow.inspectPostWriteBlastRadius(input),
        checkStopGate: (input, sig) => workflow.checkStopGateOracles(input, sig),
      },
    });
    await env.runOnce(worker);

    expect(env.run(run.id).status, JSON.stringify(env.run(run.id).error)).toBe('COMPLETED');
    const notices = env.ofType(run.id, 'notice');
    expect(notices.some((n) => n.code === 'codegraph_oracle_rejected' && n.message.includes('[TypeScript check failed]'))).toBe(true);
    expect(notices.some((n) => n.code === 'false_done_prevented')).toBe(true);
  }, 25_000);
});

const workflowCreateHelper = (env: Env, exec: ReturnType<typeof createHostExec>) =>
  createWorkflowService({
    store: env.store,
    clock: env.clock,
    timers: createFakeTimers(env.clock),
    files: nodeFileSystem,
    random: systemRandom,
    lock: testKernelLock(),
    notifier: createRunNotifier(),
    execCommand: exec,
    defaults: { runTimeoutMs: 60_000, limits: { maxSteps: 20, maxTotalTokens: 100_000, approvalTtlMs: 30_000, loopThreshold: 4 } },
  });
