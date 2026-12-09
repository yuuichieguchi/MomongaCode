import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { MINIMAL_CHILD_PATH, createHostExec, nodeFileSystem, systemRandom } from '@momonga/foundation';
import { ORACLE_CHECK_TOOL_NAME, PERSON_CAPABILITY_HEADER } from '@momonga/protocol';
import { createDiagnosticsPort, createRunNotifier, createWorkflowService, registerWorkflowRoutes } from '@momonga/runtime';
import { createDiagnosticsTools } from '@momonga/tools';
import type { ToolContext } from '@momonga/tools';
import { createFakeClock, createFakeTimers, testKernelLock } from '@momonga/testkit';
import { ApiError, errorResponse } from '../../src/service/errors.ts';
import { requirePersonCapability } from '../../src/service/person-capability.ts';
import { DEFAULT_LIMITS, DEFAULT_TIMEOUT_MS, START_MS, expectSchema, makeLayout, openStore } from './helpers.ts';

const TEST_CAPABILITY = 'd'.repeat(64);
const IN_MEMORY_ORIGIN = 'http://runtime.invalid';

const gitEnvOf = (home: string): Record<string, string> => ({
  PATH: MINIMAL_CHILD_PATH,
  HOME: home,
  GIT_AUTHOR_NAME: 'Oracle Tester',
  GIT_AUTHOR_EMAIL: 'oracle@example.com',
  GIT_COMMITTER_NAME: 'Oracle Tester',
  GIT_COMMITTER_EMAIL: 'oracle@example.com',
});

const commitFileSet = async (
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

const setupOracleWorkflowApp = async () => {
  const layout = makeLayout();
  const clock = createFakeClock(START_MS);
  const timers = createFakeTimers(clock);
  const notifier = createRunNotifier();
  const store = openStore(layout.dbPath, clock, { notifier, generation: 1 });
  const gitEnv = gitEnvOf(layout.home);
  const exec = createHostExec(gitEnv);
  const signal = new AbortController().signal;

  await exec('git', ['-C', layout.project, 'init', '-b', 'main'], { signal });
  await commitFileSet(
    layout.project,
    exec,
    {
      'src/protocol/events.js': "export function createPingEvent() {\n  return { type: 'ping' };\n}\n",
      'src/client/contract.js': "export const SUPPORTED = ['ping'];\n",
      'src/app/dispatcher.js': "import { createPingEvent } from '../protocol/events.js';\nexport function dispatch() {\n  return createPingEvent();\n}\n",
    },
    'c1: init',
  );
  await commitFileSet(
    layout.project,
    exec,
    {
      'src/protocol/events.js': "export function createPingEvent() {\n  return { type: 'ping' };\n}\nexport function createLoginEvent() {\n  return { type: 'login' };\n}\n",
      'src/client/contract.js': "export const SUPPORTED = ['ping', 'login'];\n",
    },
    'c2: login event',
  );
  await commitFileSet(
    layout.project,
    exec,
    {
      'src/protocol/events.js': "export function createPingEvent() {\n  return { type: 'ping' };\n}\nexport function createLoginEvent() {\n  return { type: 'login' };\n}\nexport function createLogoutEvent() {\n  return { type: 'logout' };\n}\n",
      'src/client/contract.js': "export const SUPPORTED = ['ping', 'login', 'logout'];\n",
    },
    'c3: logout event',
  );

  const workflow = createWorkflowService({
    store,
    clock,
    timers,
    files: nodeFileSystem,
    random: systemRandom,
    lock: testKernelLock(),
    notifier,
    env: gitEnv,
    execCommand: exec,
    defaults: { runTimeoutMs: DEFAULT_TIMEOUT_MS, limits: { ...DEFAULT_LIMITS } },
  });

  const app = new Hono();
  app.onError((err) => {
    if (err instanceof ApiError) return errorResponse(err);
    throw err;
  });
  registerWorkflowRoutes(
    (routePath, methods, routeOptions) => {
      for (const [method, handler] of Object.entries(methods)) {
        app.on(method, routePath, async (context) => {
          if (routeOptions?.person?.includes(method as 'POST')) {
            requirePersonCapability(context.req.raw, TEST_CAPABILITY);
          }
          return await handler(context);
        });
      }
    },
    {
      workflow,
      maxBodyBytes: 1024 * 1024,
      closeSignal: new AbortController().signal,
      refuseWhileRetiring: () => undefined,
    },
  );

  const post = async (routePath: string, body: unknown, withPerson = false) => {
    const res = await app.request(`${IN_MEMORY_ORIGIN}${routePath}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(withPerson ? { [PERSON_CAPABILITY_HEADER]: TEST_CAPABILITY } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  return { layout, store, workflow, post };
};

describe('Workflow /v1/oracles/* routes and OracleCheck tool', () => {
  it('evolves from real git history, persists .momonga/oracles.json, detects violations, and enforces human override/restore', async () => {
    const { layout, store, workflow, post } = await setupOracleWorkflowApp();

    // 1. Initial list is empty
    const initialList = await post('/v1/oracles/list', { cwd: layout.project });
    expect(initialList.status).toBe(200);
    expectSchema('OracleListResponse', initialList.json);
    expect(initialList.json['activeCount']).toBe(0);

    // 2. Dry-run evolve does not write .momonga/oracles.json
    const dryEvolve = await post('/v1/oracles/evolve', { cwd: layout.project, dryRun: true }, true);
    expect(dryEvolve.status).toBe(200);
    expectSchema('OracleEvolveResponse', dryEvolve.json);
    expect(fs.existsSync(path.join(layout.project, '.momonga', 'oracles.json'))).toBe(false);
    expect((dryEvolve.json['promotedCount'] as number) > 0).toBe(true);

    // 3. Real evolve persists .momonga/oracles.json
    const evolve = await post('/v1/oracles/evolve', { cwd: layout.project }, true);
    expect(evolve.status).toBe(200);
    expectSchema('OracleEvolveResponse', evolve.json);
    expect(fs.existsSync(path.join(layout.project, '.momonga', 'oracles.json'))).toBe(true);

    const coRuleId = 'co_change:src/protocol/->src/client/contract.js';
    expect((evolve.json['rules'] as Array<{ id: string; lifecycle: string }>).some((r) => r.id === coRuleId && r.lifecycle === 'active')).toBe(true);

    // 4. Clean workspace passes /v1/oracles/check
    const cleanCheck = await post('/v1/oracles/check', { cwd: layout.project });
    expect(cleanCheck.status).toBe(200);
    expectSchema('OracleCheckResponse', cleanCheck.json);
    expect(cleanCheck.json['passed']).toBe(true);

    // 5. Modify src/protocol/events.js without updating src/client/contract.js -> violation caught by route & OracleCheck tool
    fs.writeFileSync(
      path.join(layout.project, 'src/protocol/events.js'),
      "export function createPingEvent() {\n  return { type: 'ping' };\n}\nexport function createLoginEvent() {\n  return { type: 'login' };\n}\nexport function createLogoutEvent() {\n  return { type: 'logout' };\n}\nexport function createAuditEvent() {\n  return { type: 'audit' };\n}\n",
      'utf8',
    );
    const badCheck = await post('/v1/oracles/check', { cwd: layout.project });
    expect(badCheck.status).toBe(200);
    expectSchema('OracleCheckResponse', badCheck.json);
    expect(badCheck.json['passed']).toBe(false);
    expect((badCheck.json['violations'] as Array<{ ruleId: string }>).some((v) => v.ruleId === coRuleId)).toBe(true);

    // Exercise OracleCheck AI tool via DiagnosticsPort
    const diag = createDiagnosticsPort({
      store,
      home: layout.home,
      platform: process.platform,
      clock: createFakeClock(START_MS),
      files: nodeFileSystem,
      random: systemRandom,
      lock: testKernelLock(),
      helperSelf: { execPath: process.execPath },
      tmpdir: layout.home,
      env: { PATH: MINIMAL_CHILD_PATH },
      sandboxKind: async () => 'seatbelt',
      skills: { list: async () => [] } as never,
      settings: { effective: async () => ({}), load: async () => ({}) } as never,
      policyVerification: async () => ({ fingerprint: 'fp', stored: true, exitCode: 0, text: 'ok', findings: { exitCode: 0 } }),
      runTrace: async () => undefined,
      runCost: async () => ({ report: {} as never, text: '$0.00' }),
      runCostBreakdown: async () => ({ breakdown: {} as never, text: '$0.00' }),
      workflow,
    });
    const session = store.createSession({ cwd: layout.project, env: {}, permissionMode: 'manual', model: 'fm' });
    const loaded = await diag.load(session, 'run_oracle_tool', new AbortController().signal);
    const oracleTool = loaded.tools.find((t) => t.name === ORACLE_CHECK_TOOL_NAME)!;
    expect(oracleTool.sideEffect).toBe('read_only');
    const toolRes = await oracleTool.execute(
      { sinceHead: true },
      { signal: new AbortController().signal, session: { cwd: layout.project }, interactive: false } as unknown as ToolContext,
      undefined,
    );
    expect(toolRes.status).toBe('failed');
    if (toolRes.status !== 'pending') {
      expect(toolRes.output).toContain(coRuleId);
    }

    // 6. Person capability required for evolve/mutate
    const unauthMutate = await post('/v1/oracles/mutate', { cwd: layout.project, ruleId: coRuleId, action: 'override' }, false);
    expect(unauthMutate.status).toBe(403);

    // 7. Override demotes rule -> check now passes; restore reactivates -> check fails again
    const overridden = await post('/v1/oracles/mutate', { cwd: layout.project, ruleId: coRuleId, action: 'override' }, true);
    expect(overridden.status).toBe(200);
    expectSchema('OracleMutateResponse', overridden.json);
    expect((overridden.json['rule'] as { lifecycle: string; overrideCount: number }).lifecycle).toBe('demoted');
    expect((overridden.json['rule'] as { lifecycle: string; overrideCount: number }).overrideCount).toBe(1);

    const afterOverrideCheck = await post('/v1/oracles/check', { cwd: layout.project });
    expect(afterOverrideCheck.json['passed']).toBe(true);

    // Re-evolving preserves the human override as demoted
    const reEvolve = await post('/v1/oracles/evolve', { cwd: layout.project }, true);
    expect((reEvolve.json['rules'] as Array<{ id: string; lifecycle: string; overrideCount: number }>).find((r) => r.id === coRuleId)).toMatchObject({
      lifecycle: 'demoted',
      overrideCount: 1,
    });

    const restored = await post('/v1/oracles/mutate', { cwd: layout.project, ruleId: coRuleId, action: 'restore' }, true);
    expect(restored.status).toBe(200);
    expect((restored.json['rule'] as { lifecycle: string }).lifecycle).toBe('active');
    const afterRestoreCheck = await post('/v1/oracles/check', { cwd: layout.project });
    expect(afterRestoreCheck.json['passed']).toBe(false);
  }, 15_000);
});
