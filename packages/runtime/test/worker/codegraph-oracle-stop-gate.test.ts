import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MINIMAL_CHILD_PATH, createHostExec, nodeFileSystem, systemRandom } from '@momonga/foundation';
import { createRunNotifier, createWorkflowService } from '@momonga/runtime';
import { createFakeTimers, testKernelLock } from '@momonga/testkit';
import { createBuiltinTools } from '@momonga/tools';
import type { AnyTool } from '@momonga/tools';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';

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

describe('worker stopGate Stage 1 CodeGraph oracle auto-rollback and retry', () => {
  it('rolls back only the run edits on Stage 1 violation (preserving unstaged user edits) and completes on retry', async () => {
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

    // Pre-existing unstaged hand edit by the user must NEVER be clobbered by rollback
    const userNotesPath = path.join(env.project, 'src/notes.js');
    fs.writeFileSync(userNotesPath, 'export const note = "unstaged user hand-edit";\n', 'utf8');

    const eventsPath = path.join(env.project, 'src/protocol/events.js');
    const contractPath = path.join(env.project, 'src/client/contract.js');
    const origEvents = fs.readFileSync(eventsPath, 'utf8');
    const origContract = fs.readFileSync(contractPath, 'utf8');

    // Attempt 1: edits only events.js (misses contract.js) -> declares done -> Stage 1 rejects & rolls back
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
    // Attempt 2: re-reads rolled-back events.js, re-applies events.js AND updates contract.js -> Stage 1 passes
      callsStep([{ callId: 'r3', name: 'Read', args: { file_path: eventsPath } }]),
      callsStep([
        {
          callId: 'c2',
          name: 'Edit',
          args: {
            file_path: eventsPath,
            old_string: "export function createLogoutEvent() {\n  return { type: 'logout' };\n}",
            new_string: "export function createLogoutEvent() {\n  return { type: 'logout' };\n}\nexport function createAuditEvent() {\n  return { type: 'audit' };\n}",
          },
        },
        {
          callId: 'c3',
          name: 'Edit',
          args: {
            file_path: contractPath,
            old_string: "export const SUPPORTED = ['ping', 'login', 'logout'];",
            new_string: "export const SUPPORTED = ['ping', 'login', 'logout', 'audit'];",
          },
        },
      ]),
      textStep('Added createAuditEvent and updated contract.'),
    );

    const run = await env.enqueue('Add createAuditEvent');
    const worker = env.worker('w-oracle-retry', {
      toolList: withRealFileTools(env),
      codeGraphOracle: { checkStopGate: (input, signal) => workflow.checkStopGateOracles(input, signal) },
    });
    await env.runOnce(worker);

    expect(env.run(run.id).status).toBe('COMPLETED');
    const notices = env.ofType(run.id, 'notice');
    expect(notices.some((n) => n.code === 'codegraph_oracle_rejected')).toBe(true);
    expect(fs.readFileSync(eventsPath, 'utf8')).not.toBe(origEvents);
    expect(fs.readFileSync(contractPath, 'utf8')).not.toBe(origContract);
    expect(fs.readFileSync(contractPath, 'utf8')).toContain("'audit'");
    expect(fs.readFileSync(userNotesPath, 'utf8')).toBe('export const note = "unstaged user hand-edit";\n');
  }, 15_000);

  it('stops with conditions_unmet after maxRetries when violation persists, keeping rollback clean', async () => {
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
    const badEdit = () =>
      callsStep([
        {
          callId: `c_${Math.random().toString(36).slice(2, 8)}`,
          name: 'Edit',
          args: {
            file_path: eventsPath,
            old_string: "export function createLogoutEvent() {\n  return { type: 'logout' };\n}",
            new_string: "export function createLogoutEvent() {\n  return { type: 'logout' };\n}\nexport function createAuditEvent() {\n  return { type: 'audit' };\n}",
          },
        },
      ]);

    // 3 consecutive violating attempts (maxRetries = 2 -> 3 attempts)
    env.gateway.script.push(
      callsStep([{ callId: 'r1', name: 'Read', args: { file_path: eventsPath } }]),
      badEdit(),
      textStep('Done 1.'),
      callsStep([{ callId: 'r2', name: 'Read', args: { file_path: eventsPath } }]),
      badEdit(),
      textStep('Done 2.'),
      callsStep([{ callId: 'r3', name: 'Read', args: { file_path: eventsPath } }]),
      badEdit(),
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

  it('does not falsely pass when retry has only failed or no edits after Stage 1 rollback', async () => {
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
      // Retry fails Edit due to stale read (no completed edit since rollback) and immediately declares Done
      callsStep([
        {
          callId: 'c2',
          name: 'Edit',
          args: {
            file_path: eventsPath,
            old_string: "export function createLogoutEvent() {\n  return { type: 'logout' };\n}",
            new_string: "export function createLogoutEvent() {\n  return { type: 'logout' };\n}\nexport function createAuditEvent() {\n  return { type: 'audit' };\n}",
          },
        },
      ]),
      textStep('Done 2.'),
      textStep('Done 3.'),
    );

    const run = await env.enqueue('Add createAuditEvent with stale retry');
    const worker = env.worker('w-oracle-empty-retry', {
      toolList: withRealFileTools(env),
      codeGraphOracle: { checkStopGate: (input, signal) => workflow.checkStopGateOracles(input, signal) },
    });
    await env.runOnce(worker);

    expect(env.run(run.id).status).toBe('STOPPED');
    expect(env.run(run.id).stopReason).toBe('conditions_unmet');
    const notices = env.ofType(run.id, 'notice');
    expect(notices.filter((n) => n.code === 'codegraph_oracle_rejected')).toHaveLength(2);
    expect(notices.some((n) => n.code === 'codegraph_oracle_exhausted')).toBe(true);
  }, 15_000);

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
});
