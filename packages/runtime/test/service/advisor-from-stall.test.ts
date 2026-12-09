import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { MINIMAL_CHILD_PATH, createHostExec, nodeFileSystem, systemRandom } from '@momonga/foundation';
import { createRunNotifier, createWorkflowService, registerWorkflowRoutes } from '@momonga/runtime';
import type { WorkflowServiceOptions } from '@momonga/runtime';
import type { Session } from '@momonga/store';
import { createFakeClock, createFakeTimers, testKernelLock, usageOf } from '@momonga/testkit';
import { ApiError, errorResponse } from '../../src/service/errors.ts';
import { createFakeGateway, fakeViewsOf } from '../worker/fake-gateway.ts';
import { capabilitiesFor } from '../worker/harness.ts';
import { textStep } from '../worker/scripts.ts';
import { DEFAULT_LIMITS, DEFAULT_TIMEOUT_MS, MODEL_ID, OTHER_MODEL_ID, START_MS, makeLayout, openStore } from './helpers.ts';

const setupHarness = (options?: Partial<WorkflowServiceOptions>) => {
  const layout = makeLayout();
  const clock = createFakeClock(START_MS);
  const timers = createFakeTimers(clock);
  const notifier = createRunNotifier();
  const store = openStore(layout.dbPath, clock, { notifier, generation: 1 });
  const gitEnv: Record<string, string> = { PATH: MINIMAL_CHILD_PATH, HOME: layout.home };
  const workflow = createWorkflowService({
    store,
    clock,
    timers,
    files: nodeFileSystem,
    random: systemRandom,
    lock: testKernelLock(),
    notifier,
    env: gitEnv,
    execCommand: createHostExec(gitEnv),
    defaults: { runTimeoutMs: DEFAULT_TIMEOUT_MS, limits: { ...DEFAULT_LIMITS } },
    ...options,
  });
  const app = new Hono();
  registerWorkflowRoutes(
    (routePath, handlers) => {
      app.all(routePath, (context) => {
        const handler = handlers[context.req.method];
        if (handler === undefined) return new Response('Method Not Allowed', { status: 405 });
        return handler(context);
      });
    },
    {
      workflow,
      maxBodyBytes: 2 * 1024 * 1024,
      closeSignal: new AbortController().signal,
      refuseWhileRetiring: () => undefined,
    },
  );
  app.onError((err) => {
    if (err instanceof ApiError) return errorResponse(err);
    throw err;
  });

  const postAdvisor = async (sessionId: string, body: unknown) => {
    const res = await app.fetch(
      new Request(new URL(`/v1/sessions/${sessionId}/advisor`, 'http://runtime.invalid'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, json: (await res.json()) as any };
  };

  const createSession = (): Session =>
    store.createSession({
      cwd: layout.projectReal,
      env: { LANG: 'C' },
      permissionMode: 'manual',
      model: MODEL_ID,
      bypassAllowed: false,
      additionalDirectories: [],
      mcpServers: {},
    });

  const seedStalledRun = async (sessionId: string): Promise<string> => {
    const created = await store.createRunAndEnqueue(sessionId, {
      input: 'Fix failing test',
      timeoutMs: DEFAULT_TIMEOUT_MS,
      limits: { ...DEFAULT_LIMITS },
      pins: {},
      history: 'inherit',
    });
    if (created.kind !== 'created') throw new Error('expected created run');
    const claim = store.claim('worker-1');
    if (claim === null) throw new Error('expected claim');
    const vitestFailure = [
      ' RUN  v5.0.5 /repo',
      ' ❯ test/calc.test.ts (2)',
      '   ✓ adds numbers 2ms',
      '   × divides safely 5ms',
      ' FAIL  test/calc.test.ts > divides safely',
      'Error: division by zero in computeRatio',
      ' ❯ src/calc.ts:12:5',
      'Test Files 1 failed (1)',
    ].join('\n');
    const appended = store.append(claim, [
      {
        type: 'tool.call',
        callId: 'call_edit_1',
        providerCallId: 'fc_1',
        name: 'Edit',
        kind: 'edit',
        title: 'Edit src/calc.ts',
        rawInput: { file_path: path.join(layout.projectReal, 'src/calc.ts'), old_string: 'a', new_string: 'b' },
        locations: [{ path: path.join(layout.projectReal, 'src/calc.ts') }],
      },
      {
        type: 'tool.completed',
        callId: 'call_edit_1',
        status: 'completed',
        output: 'Updated src/calc.ts',
        files: [{ path: 'src/calc.ts', access: 'write' }],
      },
      {
        type: 'tool.call',
        callId: 'call_bash_1',
        providerCallId: 'fc_2',
        name: 'Bash',
        kind: 'execute',
        title: 'npx vitest run',
        rawInput: { command: 'npx vitest run' },
      },
      {
        type: 'tool.completed',
        callId: 'call_bash_1',
        status: 'failed',
        output: vitestFailure,
        exitCode: 1,
      },
      {
        type: 'notice',
        level: 'warning',
        code: 'tool_stall_warned',
        message: 'The model hit the same failure outcome 3 times in a row.',
      },
    ]);
    if (appended.kind !== 'ok') throw new Error('append failed');
    await store.release(claim, 'QUEUED');
    return created.run.id;
  };

  return { layout, store, workflow, postAdvisor, createSession, seedStalledRun };
};

describe('workflow advisor --from-stall escalation', () => {
  it('auto-attaches compressed failures, touched files, and L0 outlines in dry-run preview (plain and sovereign)', async () => {
    const h = setupHarness();
    fs.mkdirSync(path.join(h.layout.projectReal, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(h.layout.projectReal, 'src/calc.ts'),
      'export function computeRatio(a: number, b: number): number {\n  return a / b;\n}\n',
    );
    const session = h.createSession();
    await h.seedStalledRun(session.id);

    const plainDry = await h.postAdvisor(session.id, { fromStall: true, dryRun: true, sovereign: false });
    expect(plainDry.status).toBe(200);
    expect(plainDry.json.dryRun).toBe(true);
    expect(plainDry.json.attachedFiles).toEqual(['src/calc.ts']);
    expect(plainDry.json.advice).toContain('Diagnose the root cause of the repeated failure below');
    expect(plainDry.json.advice).toContain('tool_stall_warned');
    expect(plainDry.json.advice).toContain('Error: division by zero in computeRatio');
    expect(plainDry.json.advice).toContain('L0 Outline: src/calc.ts');
    expect(plainDry.json.advice).toContain('export function computeRatio');

    const sovereignDry = await h.postAdvisor(session.id, { fromStall: true, dryRun: true, sovereign: true });
    expect(sovereignDry.status).toBe(200);
    expect(sovereignDry.json.sovereign).toBe(true);
    expect(sovereignDry.json.sovereignReceipt?.status).toBe('proved');
    expect(sovereignDry.json.attachedFiles).toEqual(['src/calc.ts']);
  });

  it('requires models.roles.analysis when fromStall is true and dryRun is false, and consults it when configured', async () => {
    const gatewayNoRole = createFakeGateway(capabilitiesFor(100_000));
    gatewayNoRole.listed.push(MODEL_ID);
    const hMissing = setupHarness({
      gateway: gatewayNoRole as unknown as NonNullable<WorkflowServiceOptions['gateway']>,
      modelListing: async () => ({ views: fakeViewsOf([MODEL_ID]), roles: {} }),
    });
    fs.mkdirSync(path.join(hMissing.layout.projectReal, 'src'), { recursive: true });
    fs.writeFileSync(path.join(hMissing.layout.projectReal, 'src/calc.ts'), 'export const x = 1;\n');
    const sMissing = hMissing.createSession();
    await hMissing.seedStalledRun(sMissing.id);

    const missingRoleRes = await hMissing.postAdvisor(sMissing.id, { fromStall: true });
    expect(missingRoleRes.status).toBe(409);
    expect(missingRoleRes.json.error.code).toBe('advisor_role_unconfigured');

    const gateway = createFakeGateway(capabilitiesFor(100_000));
    gateway.listed.push(MODEL_ID, OTHER_MODEL_ID);
    gateway.roles = { analysis: OTHER_MODEL_ID };
    gateway.script.push(textStep('Guard b === 0 before dividing in computeRatio.', { usage: usageOf(80, 20) }));

    const hConfigured = setupHarness({
      gateway: gateway as unknown as NonNullable<WorkflowServiceOptions['gateway']>,
      modelListing: async () => ({ views: fakeViewsOf([MODEL_ID, OTHER_MODEL_ID]), roles: { analysis: OTHER_MODEL_ID } }),
    });
    fs.mkdirSync(path.join(hConfigured.layout.projectReal, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(hConfigured.layout.projectReal, 'src/calc.ts'),
      'export function computeRatio(a: number, b: number): number {\n  return a / b;\n}\n',
    );
    const sConfigured = hConfigured.createSession();
    await hConfigured.seedStalledRun(sConfigured.id);

    const res = await hConfigured.postAdvisor(sConfigured.id, { fromStall: true });
    expect(res.status).toBe(200);
    expect(res.json.advice).toContain('Guard b === 0');
    expect(res.json.attachedFiles).toEqual(['src/calc.ts']);
  });

  it('rejects fromStall when the session has no failed tool calls or stall notices', async () => {
    const h = setupHarness();
    const session = h.createSession();
    const res = await h.postAdvisor(session.id, { fromStall: true, dryRun: true });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('invalid_request');
  });
});
