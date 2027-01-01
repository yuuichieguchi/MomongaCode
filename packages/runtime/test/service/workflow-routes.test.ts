import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { MINIMAL_CHILD_PATH, createHostExec, nodeFileSystem, sha256Hex, systemRandom } from '@momonga/foundation';
import type { McpPool } from '@momonga/mcp';
import { PERSON_CAPABILITY_HEADER } from '@momonga/protocol';
import type { RunEventPayload } from '@momonga/protocol';
import {
  createRunNotifier,
  createWorkflowService,
  parseGitWorktreePorcelain,
  parsePsPgidRss,
  registerWorkflowRoutes,
} from '@momonga/runtime';
import type { WorkflowServiceOptions } from '@momonga/runtime';
import type { Claim, RuntimeStore, Session } from '@momonga/store';
import { createFakeClock, createFakeTimers, testKernelLock, usageOf } from '@momonga/testkit';
import { ApiError, errorResponse, methodNotAllowed } from '../../src/service/errors.ts';
import { requirePersonCapability } from '../../src/service/person-capability.ts';
import { createFakeGateway, fakeViewsOf } from '../worker/fake-gateway.ts';
import { capabilitiesFor } from '../worker/harness.ts';
import { textStep } from '../worker/scripts.ts';
import { DEFAULT_LIMITS, DEFAULT_TIMEOUT_MS, MODEL_ID, OTHER_MODEL_ID, START_MS, expectSchema, makeLayout, openStore } from './helpers.ts';

const TEST_CAPABILITY = 'c'.repeat(64);
const IN_MEMORY_ORIGIN = 'http://runtime.invalid';

const assistantReplyEvent = (text: string): RunEventPayload => ({
  type: 'model.responded',
  step: 1,
  attempt: 1,
  response: {
    status: 'completed',
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    output: [
      {
        type: 'message',
        id: 'msg_1',
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
  },
});

const gitEnvOf = (home: string): Record<string, string> => ({
  PATH: MINIMAL_CHILD_PATH,
  HOME: home,
  GIT_AUTHOR_NAME: 'Test Author',
  GIT_AUTHOR_EMAIL: 'author@example.com',
  GIT_COMMITTER_NAME: 'Test Author',
  GIT_COMMITTER_EMAIL: 'author@example.com',
});

const initGitRepo = async (cwd: string, home: string): Promise<void> => {
  const exec = createHostExec(gitEnvOf(home));
  const signal = new AbortController().signal;
  fs.writeFileSync(path.join(cwd, 'app.ts'), 'export const value = 1;\nexport const keep = true;\n');
  await exec('git', ['-C', cwd, 'init', '-b', 'main'], { signal });
  await exec('git', ['-C', cwd, 'add', 'app.ts'], { signal });
  await exec('git', ['-C', cwd, 'commit', '-m', 'init'], { signal });
};

const createInMemoryWorkflowHarness = (
  extra?: (ctx: { layout: ReturnType<typeof makeLayout>; store: RuntimeStore; clock: ReturnType<typeof createFakeClock> }) => Partial<WorkflowServiceOptions>,
) => {
  const layout = makeLayout();
  const clock = createFakeClock(START_MS);
  const timers = createFakeTimers(clock);
  const notifier = createRunNotifier();
  const store = openStore(layout.dbPath, clock, { notifier, generation: 1 });
  const gitEnv = gitEnvOf(layout.home);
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
    ...(extra === undefined ? {} : extra({ layout, store, clock })),
  });

  const app = new Hono();
  registerWorkflowRoutes(
    (routePath, handlers, access) => {
      app.all(routePath, (context) => {
        const method = context.req.method;
        const handler = method === 'HEAD' ? handlers['GET'] : handlers[method];
        if (handler === undefined) throw methodNotAllowed(Object.keys(handlers));
        if (access?.person.includes(method) === true) requirePersonCapability(context.req.raw, TEST_CAPABILITY);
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

  const http = async (
    method: string,
    target: string,
    options: { body?: unknown; person?: boolean } = {},
  ): Promise<{ status: number; json: any }> => {
    const headers: Record<string, string> = {};
    if (options.person !== false) headers[PERSON_CAPABILITY_HEADER] = TEST_CAPABILITY;
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    const res = await app.fetch(
      new Request(new URL(target, IN_MEMORY_ORIGIN), {
        method,
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      }),
    );
    const json = await res.json();
    if (res.status >= 400) expectSchema('ErrorBody', json);
    return { status: res.status, json };
  };

  const createSession = (name?: string): Session =>
    store.createSession({
      cwd: layout.projectReal,
      env: { LANG: 'C' },
      permissionMode: 'manual',
      model: MODEL_ID,
      ...(name === undefined ? {} : { name }),
      bypassAllowed: false,
      additionalDirectories: [],
      mcpServers: {},
    });

  const createClaimedRun = async (sessionId: string, input: string, workerId = 'w1'): Promise<{ runId: string; claim: Claim }> => {
    const created = await store.createRunAndEnqueue(sessionId, {
      input,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      limits: { ...DEFAULT_LIMITS },
      pins: {},
      history: 'inherit',
    });
    if (created.kind !== 'created') throw new Error(`unexpected run result: ${created.kind}`);
    const claim = store.claim(workerId);
    if (claim === null || claim.runId !== created.run.id) throw new Error(`could not claim ${created.run.id}`);
    return { runId: created.run.id, claim };
  };

  return { layout, clock, timers, notifier, store, workflow, http, createSession, createClaimedRun };
};

describe('workflow service & HTTP routes', () => {
  it('enforces 403 person_only on mutating workflow routes without person capability while allowing read/advisory routes', async () => {
    const h = createInMemoryWorkflowHarness();
    const session = h.createSession();
    const wtRoute = `/${['v1', `worktrees?cwd=${encodeURIComponent(h.layout.projectReal)}`].join('/')}`;

    for (const [method, target, body] of [
      ['POST', `/v1/sessions/${session.id}/undo`, {}],
      ['POST', `/v1/sessions/${session.id}/fork`, {}],
      ['POST', wtRoute, { action: 'prune' }],
      ['POST', `/${['v1', 'mcp', 'reap'].join('/')}`, {}],
    ] as const) {
      const denied = await h.http(method, target, { body, person: false });
      expect({ status: denied.status, code: denied.json?.error?.code }).toEqual({ status: 403, code: 'person_only' });
    }

    const mcpStatus = await h.http('GET', `/${['v1', 'mcp', 'status'].join('/')}`, { person: false });
    expect(mcpStatus.status).toBe(200);
  });

  it('selectively undoes file hunks, skips post-run edits, and preserves the original PoEM ledger', async () => {
    const h = createInMemoryWorkflowHarness();
    await initGitRepo(h.layout.projectReal, h.layout.home);
    const session = h.createSession();

    const r1 = await h.createClaimedRun(session.id, 'Explain app.ts', 'w1');
    h.store.append(r1.claim, [
      { type: 'run.started', attempt: r1.claim.attempt, now: h.clock.now(), pins: { model: MODEL_ID } },
      { type: 'user.message', text: 'Explain app.ts' },
      assistantReplyEvent('app.ts exports value = 1.'),
    ]);
    await h.store.transition(r1.claim, ['RUNNING'], 'COMPLETED');

    const appPath = path.join(h.layout.projectReal, 'app.ts');
    const createdPath = path.join(h.layout.projectReal, 'created.ts');
    const manualPath = path.join(h.layout.projectReal, 'manual.ts');

    const newAppContent = 'export const value = 2;\nexport const keep = true;\n';
    const createdContent = 'export const temp = 42;\n';
    const agentManualContent = 'export const stage = "agent";\n';
    fs.writeFileSync(appPath, newAppContent);
    fs.writeFileSync(createdPath, createdContent);
    fs.writeFileSync(manualPath, agentManualContent);

    const r2 = await h.createClaimedRun(session.id, 'Update files', 'w2');
    h.store.append(r2.claim, [
      { type: 'run.started', attempt: r2.claim.attempt, now: h.clock.now(), pins: { model: MODEL_ID } },
      { type: 'user.message', text: 'Update files' },
      {
        type: 'tool.completed',
        callId: 'c_edit',
        status: 'completed',
        output: 'Updated app.ts',
        files: [{ path: appPath, access: 'write', sha256: sha256Hex(new TextEncoder().encode(newAppContent)) }],
        hunks: [{ oldStart: 1, newStart: 1, lines: ['-export const value = 1;', '+export const value = 2;', ' export const keep = true;'] }],
      },
      {
        type: 'tool.completed',
        callId: 'c_create',
        status: 'completed',
        output: 'Created created.ts',
        files: [{ path: createdPath, access: 'write', sha256: sha256Hex(new TextEncoder().encode(createdContent)) }],
      },
      {
        type: 'tool.completed',
        callId: 'c_manual',
        status: 'completed',
        output: 'Created manual.ts',
        files: [{ path: manualPath, access: 'write', sha256: sha256Hex(new TextEncoder().encode(agentManualContent)) }],
      },
      assistantReplyEvent('Updated all files.'),
    ]);
    await h.store.transition(r2.claim, ['RUNNING'], 'COMPLETED');

    fs.writeFileSync(manualPath, 'export const stage = "user-edited";\n');

    const undoEndpoint = `/v1/sessions/${session.id}/undo`;
    const preview = await h.http('POST', undoEndpoint, { body: { turns: 1, scope: 'both', dryRun: true } });
    expect(preview.status).toBe(200);
    expectSchema('SessionUndoResponse', preview.json);
    expect(preview.json.dryRun).toBe(true);
    expect(preview.json.newSessionId).toBeNull();
    expect(fs.readFileSync(appPath, 'utf8')).toBe(newAppContent);
    expect(fs.existsSync(createdPath)).toBe(true);

    const undone = await h.http('POST', undoEndpoint, { body: { turns: 1, scope: 'both' } });
    expect(undone.status).toBe(200);
    expectSchema('SessionUndoResponse', undone.json);
    expect(undone.json.targetRunIds).toEqual([r2.runId]);
    expect(undone.json.preservedRunsCount).toBe(1);
    expect(typeof undone.json.newSessionId).toBe('string');

    expect(fs.readFileSync(appPath, 'utf8')).toBe('export const value = 1;\nexport const keep = true;\n');
    expect(fs.existsSync(createdPath)).toBe(false);
    expect(fs.readFileSync(manualPath, 'utf8')).toBe('export const stage = "user-edited";\n');
    expect(undone.json.revertedFiles).toEqual(
      expect.arrayContaining([
        { path: 'app.ts', action: 'restored' },
        { path: 'created.ts', action: 'removed' },
        { path: 'manual.ts', action: 'skipped', reason: 'modified after the run completed' },
      ]),
    );
    expect(h.store.listRuns(session.id).map((r) => r.id)).toEqual([r1.runId, r2.runId]);
  });

  it('forks a session from an earlier turn and injects a condensed summary of dropped exploratory turns', async () => {
    const h = createInMemoryWorkflowHarness();
    const session = h.createSession();

    const makeCompletedTurn = async (prompt: string, reply: string, touchedPath?: string) => {
      const { runId, claim } = await h.createClaimedRun(session.id, prompt);
      h.store.append(claim, [
        { type: 'run.started', attempt: claim.attempt, now: h.clock.now(), pins: { model: MODEL_ID } },
        { type: 'user.message', text: prompt },
        ...(touchedPath === undefined
          ? []
          : [
              {
                type: 'tool.completed' as const,
                callId: 'c1',
                status: 'completed' as const,
                output: 'wrote file',
                files: [{ path: touchedPath, access: 'write' as const }],
              },
            ]),
        assistantReplyEvent(reply),
      ]);
      await h.store.transition(claim, ['RUNNING'], 'COMPLETED');
      return runId;
    };

    const r1Id = await makeCompletedTurn('Design schema', 'Schema uses SQLite WAL.');
    await makeCompletedTurn('Try Redis spike', 'Redis added extra operational complexity.', path.join(h.layout.projectReal, 'redis-spike.ts'));

    const forkEndpoint = `/v1/sessions/${session.id}/fork`;
    const dryRes = await h.http('POST', forkEndpoint, { body: { fromRunId: r1Id, dryRun: true } });
    expect(dryRes.status).toBe(200);
    expectSchema('SessionForkResponse', dryRes.json);
    expect(dryRes.json.forkedSessionId).toBeNull();
    expect(dryRes.json.keptRunsCount).toBe(1);
    expect(dryRes.json.droppedRunsCount).toBe(1);
    expect(dryRes.json.branchSummary).toContain('redis-spike.ts');
    expect(dryRes.json.branchSummary).toContain('Redis added extra operational complexity.');

    const forkRes = await h.http('POST', forkEndpoint, { body: { keepTurns: 1, name: 'sqlite-clean-branch' } });
    expect(forkRes.status).toBe(201);
    expectSchema('SessionForkResponse', forkRes.json);
    expect(typeof forkRes.json.forkedSessionId).toBe('string');
    expect(h.store.getSession(forkRes.json.forkedSessionId)?.name).toBe('sqlite-clean-branch');
  });

  it('manages git worktrees, surfaces Forge PR badges, guards dirty removal, and cleans up clean subagent worktrees', async () => {
    const h = createInMemoryWorkflowHarness(() => ({
      forgeLookup: {
        forges: () => [{ id: 'gh', descriptor: 'github', hosts: ['github.com'], apiBaseUrl: 'https://api.github.com' }],
        forgeAccess: () => ({
          request: async ({ args }) =>
            args?.['head'] === 'momonga/auth-fix'
              ? {
                  status: 'success' as const,
                  message: 'ok',
                  fields: {},
                  items: [{ number: '128', state: 'open', title: 'Fix auth token refresh', url: 'https://github.com/acme/repo/pull/128' }],
                }
              : { status: 'success' as const, message: 'ok', fields: {}, items: [] },
        }),
      },
    }));

    await initGitRepo(h.layout.projectReal, h.layout.home);
    const exec = createHostExec(gitEnvOf(h.layout.home));
    await exec('git', ['-C', h.layout.projectReal, 'remote', 'add', 'origin', 'https://github.com/acme/repo.git'], {
      signal: new AbortController().signal,
    });

    const wtRoute = `/${['v1', `worktrees?cwd=${encodeURIComponent(h.layout.projectReal)}`].join('/')}`;
    const created = await h.http('POST', wtRoute, { body: { action: 'create', name: 'auth-fix' } });
    expect(created.status).toBe(200);
    expectSchema('WorktreeActionResponse', created.json);
    expect(created.json.createdPath).toContain('auth-fix');

    const listed = await h.http('GET', wtRoute, { person: false });
    expect(listed.status).toBe(200);
    expectSchema('WorktreeActionResponse', listed.json);
    const authWt = listed.json.worktrees.find((wt: { branch: string | null }) => wt.branch === 'momonga/auth-fix');
    expect(authWt).toMatchObject({
      managed: true,
      dirty: false,
      pr: { number: 128, state: 'open', url: 'https://github.com/acme/repo/pull/128' },
    });

    fs.writeFileSync(path.join(created.json.createdPath, 'uncommitted.txt'), 'wip\n');
    const dirtyRemove = await h.http('POST', wtRoute, { body: { action: 'remove', path: 'auth-fix' } });
    expect({ status: dirtyRemove.status, code: dirtyRemove.json?.error?.code }).toEqual({ status: 409, code: 'worktree_dirty' });

    const forcedRemove = await h.http('POST', wtRoute, { body: { action: 'remove', path: 'auth-fix', force: true } });
    expect(forcedRemove.status).toBe(200);
    expect(forcedRemove.json.removedPath).toBe(created.json.createdPath);

    const signal = new AbortController().signal;
    const subClean = await h.workflow.provisionSubagentWorktree(h.layout.projectReal, 'sub-clean', signal);
    expect(await h.workflow.cleanupSubagentWorktreeIfClean(h.layout.projectReal, subClean.path, subClean.initialHead, signal)).toBe(true);

    const subDirty = await h.workflow.provisionSubagentWorktree(h.layout.projectReal, 'sub-dirty', signal);
    fs.writeFileSync(path.join(subDirty.path, 'result.txt'), 'important artifact\n');
    expect(await h.workflow.cleanupSubagentWorktreeIfClean(h.layout.projectReal, subDirty.path, subDirty.initialHead, signal)).toBe(false);
    expect(fs.existsSync(path.join(subDirty.path, 'result.txt'))).toBe(true);

    const samplePath = h.layout.projectReal;
    const porcelain = parseGitWorktreePorcelain(`worktree ${samplePath}\nHEAD abc123\nbranch refs/heads/main\n`);
    expect(porcelain).toEqual([{ path: samplePath, head: 'abc123', branch: 'main', bare: false, detached: false }]);
  });

  it('tracks MCP server RSS/idle quotas and reaps idle or over-memory servers without disturbing active runs', async () => {
    const reapedServers: string[] = [];
    const fakePool = {
      diagnostics: () => [
        { server: 'heavy-lsp', state: 'connected' as const, pgid: 7100, lastActivityAt: START_MS - 10_000 },
        { server: 'stale-docs', state: 'connected' as const, pgid: 7200, lastActivityAt: START_MS - 3_600_000 },
      ],
      reapServer: async (server: string) => {
        reapedServers.push(server);
        return true;
      },
    } as unknown as McpPool;

    let activeRuns = 0;
    const h = createInMemoryWorkflowHarness(() => ({
      mcpPools: () => [{ key: 'session-pool-key-1234', pool: fakePool, activeRuns }],
      mcpLimits: () => ({ maxMemoryMb: 512, idleReapMs: 1_800_000, closeGraceMs: 500 }),
      execCommand: (async (cmd: string) =>
        cmd === 'ps'
          ? { stdout: ' 7100 7101 614400\n 7100 7102 102400\n 7200 7201 65536\n', stderr: '', exitCode: 0 }
          : { stdout: '', stderr: '', exitCode: 1 }) as ReturnType<typeof createHostExec>,
    }));

    expect(parsePsPgidRss(' 7100 7101 614400\n 7100 7102 102400\n').get(7100)).toEqual({ pid: 7101, rssKb: 716800 });

    const statusRes = await h.http('GET', `/${['v1', 'mcp', 'status'].join('/')}`, { person: false });
    expect(statusRes.status).toBe(200);
    expectSchema('McpQuotaStatusResponse', statusRes.json);
    expect(statusRes.json.maxMemoryMb).toBe(512);
    expect(statusRes.json.servers).toEqual([
      expect.objectContaining({ name: 'heavy-lsp', rssMb: 700, overMemoryBound: true, idleEligible: false }),
      expect.objectContaining({ name: 'stale-docs', rssMb: 64, overMemoryBound: false, idleEligible: true }),
    ]);

    activeRuns = 1;
    const skippedSweep = await h.workflow.reapMcpServers({ reason: 'all' }, new AbortController().signal, { backgroundSweep: true });
    expect(skippedSweep.reaped).toEqual([]);

    activeRuns = 0;
    const reapRes = await h.http('POST', `/${['v1', 'mcp', 'reap'].join('/')}`, { body: { reason: 'memory' } });
    expect(reapRes.status).toBe(200);
    expectSchema('McpReapResponse', reapRes.json);
    expect(reapRes.json.reaped).toEqual([expect.objectContaining({ name: 'heavy-lsp' })]);
    expect(reapedServers).toEqual(['heavy-lsp']);
  });

  it('consults the analysis role model on focusFiles and blocks traversal outside the workspace', async () => {
    const gateway = createFakeGateway(capabilitiesFor(100_000));
    gateway.listed.push(MODEL_ID, OTHER_MODEL_ID);
    gateway.roles = { analysis: OTHER_MODEL_ID };

    const h = createInMemoryWorkflowHarness(() => ({
      gateway: gateway as unknown as NonNullable<WorkflowServiceOptions['gateway']>,
      modelListing: async () => ({
        views: fakeViewsOf([MODEL_ID, OTHER_MODEL_ID]),
        roles: { analysis: OTHER_MODEL_ID },
      }),
    }));
    fs.writeFileSync(path.join(h.layout.projectReal, 'retry.ts'), 'export const maxRetries = 3;\n');
    const session = h.createSession();

    const advisorRoute = `/${['v1', 'sessions', session.id, 'advisor'].join('/')}`;
    const escapeRel = ['..', 'escape.txt'].join('/');
    const traversal = await h.http('POST', advisorRoute, {
      person: false,
      body: { question: 'Check secret', focusFiles: [escapeRel] },
    });
    expect({ status: traversal.status, code: traversal.json?.error?.code }).toEqual({ status: 400, code: 'invalid_request' });

    gateway.script.push(textStep('Add exponential jitter before retrying.', { usage: usageOf(120, 25) }));
    const res = await h.http('POST', advisorRoute, {
      person: false,
      body: {
        question: 'How should we harden retry backoff?',
        context: 'Seeing thundering herd on reconnect.',
        focusFiles: ['retry.ts'],
      },
    });
    expect(res.status).toBe(200);
    expectSchema('AdvisorConsultResponse', res.json);
    expect(res.json).toMatchObject({
      model: OTHER_MODEL_ID,
      advice: 'Add exponential jitter before retrying.',
      inputTokens: 120,
      outputTokens: 25,
      totalTokens: 145,
    });
    expect(gateway.streams.at(-1)?.body.model).toBe(OTHER_MODEL_ID);
  });

  it('watches background jobs non-destructively for regex matches and process exit', async () => {
    let peekCount = 0;
    const h = createInMemoryWorkflowHarness(() => ({
      jobPeeker: {
        peekSession: async (_sid, jobId) => {
          peekCount += 1;
          if (peekCount === 1) {
            return {
              job: { id: jobId, status: 'running' as const },
              text: 'Compiling modules...\nServer ready on port 4321\n',
              nextOffset: 47,
              totalBytes: 47,
            };
          }
          return {
            job: { id: jobId, status: 'exited' as const, exitCode: 0 },
            text: 'All 42 tests passed.\n',
            nextOffset: 68,
            totalBytes: 68,
          };
        },
      },
    }));

    const session = h.createSession();
    const { runId } = await h.createClaimedRun(session.id, 'start dev server');
    h.store.jobs.start({
      id: 'job_dev_1',
      idemKey: 'idem_job_1',
      sessionId: session.id,
      runId,
      callId: 'call_bash_1',
      command: 'npm run dev',
    });

    const watchRoute = `/${['v1', 'sessions', session.id, 'jobs', 'job_dev_1', 'watch'].join('/')}`;
    const matched = await h.http('POST', watchRoute, {
      person: false,
      body: { pattern: 'Server ready on port [0-9]+', timeoutMs: 5000 },
    });
    expect(matched.status).toBe(200);
    expectSchema('JobWatchResponse', matched.json);
    expect(matched.json).toMatchObject({
      jobId: 'job_dev_1',
      outcome: 'matched',
      status: 'running',
      matches: ['Server ready on port 4321'],
      nextOffset: 47,
    });

    const exited = await h.http('POST', watchRoute, {
      person: false,
      body: { timeoutMs: 5000, fromOffset: 47 },
    });
    expect(exited.status).toBe(200);
    expectSchema('JobWatchResponse', exited.json);
    expect(exited.json).toMatchObject({
      jobId: 'job_dev_1',
      outcome: 'exited',
      status: 'exited',
      exitCode: 0,
      matches: ['All 42 tests passed.'],
    });
  });

  it('builds a hierarchical code graph over HTTP with git HEAD symbol delta and blocks focus traversal', async () => {
    const h = createInMemoryWorkflowHarness();
    await initGitRepo(h.layout.projectReal, h.layout.home);
    const exec = createHostExec(gitEnvOf(h.layout.home));
    const signal = new AbortController().signal;

    fs.writeFileSync(
      path.join(h.layout.projectReal, 'app.ts'),
      'export function baseCalc(n: number): number {\n  return n + 1;\n}\nexport const keep = true;\n',
    );
    fs.writeFileSync(
      path.join(h.layout.projectReal, 'consumer.ts'),
      "import { baseCalc } from './app.ts';\nexport function runConsumer(v: number): number {\n  return baseCalc(v) * 2;\n}\n",
    );
    await exec('git', ['-C', h.layout.projectReal, 'add', 'app.ts', 'consumer.ts'], { signal });
    await exec('git', ['-C', h.layout.projectReal, 'commit', '-m', 'add consumer'], { signal });

    fs.writeFileSync(
      path.join(h.layout.projectReal, 'app.ts'),
      'export function baseCalc(n: number, scale: number): number {\n  return (n + 1) * scale;\n}\nexport const keep = true;\n',
    );

    const graphRoute = `/${['v1', 'code-graph'].join('/')}`;
    const traversal = await h.http('POST', graphRoute, {
      person: false,
      body: { cwd: h.layout.projectReal, focusPaths: [['..', 'outside'].join('/')] },
    });
    expect({ status: traversal.status, code: traversal.json?.error?.code }).toEqual({ status: 400, code: 'invalid_request' });

    const res = await h.http('POST', graphRoute, {
      person: false,
      body: { cwd: h.layout.projectReal, sinceHead: true, includeSkeleton: true },
    });
    expect(res.status).toBe(200);
    expectSchema('CodeGraphResponse', res.json);
    expect(res.json.scannedFilesCount).toBe(2);
    expect(res.json.edgesCount).toBe(1);
    expect(res.json.skeleton).toContain('## consumer.ts');
    expect(res.json.delta).toMatchObject({
      modifiedModules: ['app.ts'],
      unchangedModulesCount: 1,
      impactedModules: ['app.ts', 'consumer.ts'],
      cachedSymbolsReusedCount: 2,
    });
    expect(res.json.delta.mutatedSymbols).toContainEqual({
      modulePath: 'app.ts',
      symbolName: 'baseCalc',
      kind: 'function',
      exported: true,
      change: 'signature_changed',
    });
  });

  it('proves Z3 non-interference in sovereign advisor consultations, rehydrates advice locally, and fails closed on refutation', async () => {
    const gateway = createFakeGateway(capabilitiesFor(100_000));
    gateway.listed.push(MODEL_ID, OTHER_MODEL_ID);
    gateway.roles = { analysis: OTHER_MODEL_ID };

    const h = createInMemoryWorkflowHarness(() => ({
      gateway: gateway as unknown as NonNullable<WorkflowServiceOptions['gateway']>,
      modelListing: async () => ({
        views: fakeViewsOf([MODEL_ID, OTHER_MODEL_ID]),
        roles: { analysis: OTHER_MODEL_ID },
      }),
    }));

    fs.writeFileSync(
      path.join(h.layout.projectReal, 'proprietary-margin.ts'),
      [
        '// Top secret key sk-live-99887766554433221100',
        'const PROPRIETARY_REBATE_FLOOR = 4250;',
        'export function computeEnterpriseRebate(invoiceCents: number): number {',
        '  return invoiceCents * PROPRIETARY_REBATE_FLOOR;',
        '}',
      ].join('\n'),
    );

    const session = h.store.createSession({
      cwd: h.layout.projectReal,
      env: { LANG: 'C', INTERNAL_API_SECRET: 'super-secret-env-value-777' },
      permissionMode: 'manual',
      model: MODEL_ID,
      bypassAllowed: false,
      additionalDirectories: [],
      mcpServers: {},
    });

    gateway.script.push(
      textStep('In MOD_001, SYM_002 multiplies SYM_003 by SYM_001 without overflow clamping.', {
        usage: usageOf(90, 22),
      }),
    );

    const advisorRoute = `/${['v1', 'sessions', session.id, 'advisor'].join('/')}`;
    const res = await h.http('POST', advisorRoute, {
      person: false,
      body: {
        question: 'Why does computeEnterpriseRebate overflow on invoiceCents in proprietary-margin.ts?',
        context: 'Running with INTERNAL_API_SECRET super-secret-env-value-777',
        focusFiles: ['proprietary-margin.ts'],
        sovereign: true,
      },
    });

    expect(res.status).toBe(200);
    expectSchema('AdvisorConsultResponse', res.json);
    expect(res.json.sovereign).toBe(true);
    expect(res.json.sovereignReceipt).toMatchObject({
      status: 'proved',
      anonymizedModulesCount: 1,
    });
    expect(res.json.advice).toContain('proprietary-margin.ts');
    expect(res.json.advice).toContain('computeEnterpriseRebate');
    expect(res.json.advice).toContain('invoiceCents');
    expect(res.json.advice).toContain('PROPRIETARY_REBATE_FLOOR');

    const sentText = JSON.stringify(gateway.streams.at(-1)?.body.input ?? []);
    expect(sentText).not.toContain('computeEnterpriseRebate');
    expect(sentText).not.toContain('PROPRIETARY_REBATE_FLOOR');
    expect(sentText).not.toContain('sk-live-99887766554433221100');
    expect(sentText).not.toContain('super-secret-env-value-777');
    expect(sentText).not.toContain('4250');
    expect(sentText).toContain('MOD_001');

    const failGateway = createFakeGateway(capabilitiesFor(100_000));
    failGateway.listed.push(MODEL_ID);
    const hRefuted = createInMemoryWorkflowHarness(() => ({
      gateway: failGateway as unknown as NonNullable<WorkflowServiceOptions['gateway']>,
      sovereignVerifier: async () => ({
        outboundPayload: 'leaked',
        receipt: {
          status: 'refuted',
          solver: 'z3-test',
          payloadSha256: 'a'.repeat(64),
          checkedConfidentialCount: 3,
          redactedLiteralsCount: 1,
          alphaRenamedSymbolsCount: 2,
          anonymizedModulesCount: 1,
          rawBytes: 100,
          declassifiedBytes: 80,
          tokenReductionRatio: 0.2,
          leakedWitness: 'sk-live-secret',
        },
        rehydrate: (s) => s,
      }),
    }));
    const refutedSession = hRefuted.createSession();
    const refused = await hRefuted.http('POST', `/v1/sessions/${refutedSession.id}/advisor`, {
      person: false,
      body: { question: 'Analyze leak', sovereign: true },
    });
    expect({ status: refused.status, code: refused.json?.error?.code }).toEqual({
      status: 409,
      code: 'sovereign_proof_failed',
    });
    expect(failGateway.streams).toHaveLength(0);

    const hOffline = createInMemoryWorkflowHarness();
    fs.writeFileSync(
      path.join(hOffline.layout.projectReal, 'offline-secret.ts'),
      'const OFFLINE_KEY = "sk-offline-secret-7788";\nexport function verifyOfflineOrder(amount: number): number {\n  return amount + OFFLINE_KEY.length;\n}\n',
    );
    const offlineSession = hOffline.createSession();
    const dryHttp = await hOffline.http('POST', `/v1/sessions/${offlineSession.id}/advisor`, {
      person: false,
      body: {
        question: 'Audit verifyOfflineOrder overflow bounds in offline-secret.ts',
        focusFiles: ['offline-secret.ts'],
        dryRun: true,
      },
    });
    expect(dryHttp.status).toBe(200);
    expectSchema('AdvisorConsultResponse', dryHttp.json);
    expect(dryHttp.json).toMatchObject({
      model: 'z3-sovereign-dry-run',
      dryRun: true,
      sovereign: true,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      costUsd: null,
      sovereignReceipt: { status: 'proved', anonymizedModulesCount: 1 },
    });
    expect(dryHttp.json.advice).not.toContain('sk-offline-secret-7788');
    expect(dryHttp.json.advice).not.toContain('verifyOfflineOrder');
    expect(dryHttp.json.advice).toContain('MOD_001');
  });

  it('rejects nonexistent, directory, unsupported, binary, excess, and non-git inputs on code-graph and advisor with explicit 400 errors', async () => {
    const h = createInMemoryWorkflowHarness();
    const graphRoute = `/${['v1', 'code-graph'].join('/')}`;

    fs.writeFileSync(path.join(h.layout.projectReal, 'README.md'), '# Docs only\n');
    fs.mkdirSync(path.join(h.layout.projectReal, 'docs-only'), { recursive: true });
    fs.writeFileSync(path.join(h.layout.projectReal, 'docs-only', 'notes.md'), 'notes\n');
    fs.writeFileSync(path.join(h.layout.projectReal, 'docs-only', 'table.csv'), 'a,b\n1,2\n');
    fs.writeFileSync(path.join(h.layout.projectReal, 'blob.bin'), Buffer.from([0x89, 0x50, 0x00, 0x0d]));

    const unfocusedDocsOnly = await h.http('POST', graphRoute, {
      person: false,
      body: { cwd: h.layout.projectReal },
    });
    expect(unfocusedDocsOnly.status).toBe(200);
    expectSchema('CodeGraphResponse', unfocusedDocsOnly.json);
    expect(unfocusedDocsOnly.json.scannedFilesCount).toBe(0);
    expect(unfocusedDocsOnly.json.summary).toContain('No supported source files were found');
    expect(unfocusedDocsOnly.json.summary).toContain('.csv');
    expect(unfocusedDocsOnly.json.summary).toContain('.md');
    expect(unfocusedDocsOnly.json.summary).toContain('Supported languages:');

    const nonGitSinceHead = await h.http('POST', graphRoute, {
      person: false,
      body: { cwd: h.layout.projectReal, sinceHead: true },
    });
    expect({ status: nonGitSinceHead.status, code: nonGitSinceHead.json?.error?.code }).toEqual({
      status: 400,
      code: 'invalid_request',
    });
    expect(nonGitSinceHead.json.error.message).toContain('not inside a git repository with a HEAD commit');

    const missingCwd = await h.http('POST', graphRoute, {
      person: false,
      body: { cwd: path.join(h.layout.projectReal, 'no-such-workspace') },
    });
    expect({ status: missingCwd.status, code: missingCwd.json?.error?.code }).toEqual({
      status: 400,
      code: 'invalid_request',
    });
    expect(missingCwd.json.error.message).toContain('does not exist');

    const missingFocus = await h.http('POST', graphRoute, {
      person: false,
      body: { cwd: h.layout.projectReal, focusPaths: ['packages/verify'] },
    });
    expect({ status: missingFocus.status, code: missingFocus.json?.error?.code }).toEqual({
      status: 400,
      code: 'invalid_request',
    });
    expect(missingFocus.json.error.message).toContain('Focus path "packages/verify" does not exist');

    const unsupportedFocusFile = await h.http('POST', graphRoute, {
      person: false,
      body: { cwd: h.layout.projectReal, focusPaths: ['README.md'] },
    });
    expect({ status: unsupportedFocusFile.status, code: unsupportedFocusFile.json?.error?.code }).toEqual({
      status: 400,
      code: 'invalid_request',
    });
    expect(unsupportedFocusFile.json.error.message).toContain('has unsupported extension ".md"');
    expect(unsupportedFocusFile.json.error.message).toContain('supported languages:');

    const emptyFocusedDir = await h.http('POST', graphRoute, {
      person: false,
      body: { cwd: h.layout.projectReal, focusPaths: ['docs-only'] },
    });
    expect({ status: emptyFocusedDir.status, code: emptyFocusedDir.json?.error?.code }).toEqual({
      status: 400,
      code: 'invalid_request',
    });
    expect(emptyFocusedDir.json.error.message).toContain('contain no supported source files');
    expect(emptyFocusedDir.json.error.message).toContain('.csv');
    expect(emptyFocusedDir.json.error.message).toContain('.md');

    const session = h.createSession();
    const advisorRoute = `/v1/sessions/${session.id}/advisor`;

    const missingAdvisorFile = await h.http('POST', advisorRoute, {
      person: false,
      body: {
        question: 'Check edge cases',
        focusFiles: ['packages/verify/src/declassify-verify.ts'],
        dryRun: true,
      },
    });
    expect({ status: missingAdvisorFile.status, code: missingAdvisorFile.json?.error?.code }).toEqual({
      status: 400,
      code: 'invalid_request',
    });
    expect(missingAdvisorFile.json.error.message).toContain('Focus file "packages/verify/src/declassify-verify.ts" does not exist');

    const dirAdvisorFile = await h.http('POST', advisorRoute, {
      person: false,
      body: {
        question: 'Check folder',
        focusFiles: ['docs-only'],
        dryRun: true,
      },
    });
    expect({ status: dirAdvisorFile.status, code: dirAdvisorFile.json?.error?.code }).toEqual({
      status: 400,
      code: 'invalid_request',
    });
    expect(dirAdvisorFile.json.error.message).toContain('is not a regular file');

    const binaryAdvisorFile = await h.http('POST', advisorRoute, {
      person: false,
      body: {
        question: 'Check binary',
        focusFiles: ['blob.bin'],
        dryRun: true,
      },
    });
    expect({ status: binaryAdvisorFile.status, code: binaryAdvisorFile.json?.error?.code }).toEqual({
      status: 400,
      code: 'invalid_request',
    });
    expect(binaryAdvisorFile.json.error.message).toContain('binary file');

    const excessAdvisorFiles = await h.http('POST', advisorRoute, {
      person: false,
      body: {
        question: 'Too many files',
        focusFiles: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'],
        dryRun: true,
      },
    });
    expect({ status: excessAdvisorFiles.status, code: excessAdvisorFiles.json?.error?.code }).toEqual({
      status: 400,
      code: 'invalid_request',
    });

    await initGitRepo(h.layout.projectReal, h.layout.home);
    const exec = createHostExec(gitEnvOf(h.layout.home));
    const signal = new AbortController().signal;
    const removedPath = path.join(h.layout.projectReal, 'removed.ts');
    fs.writeFileSync(removedPath, 'export function legacyFn(): number { return 1; }\n');
    await exec('git', ['-C', h.layout.projectReal, 'add', 'removed.ts'], { signal });
    await exec('git', ['-C', h.layout.projectReal, 'commit', '-m', 'add removed.ts'], { signal });
    fs.unlinkSync(removedPath);

    const deletedSinceHead = await h.http('POST', graphRoute, {
      person: false,
      body: { cwd: h.layout.projectReal, focusPaths: ['removed.ts'], sinceHead: true },
    });
    expect(deletedSinceHead.status).toBe(200);
    expectSchema('CodeGraphResponse', deletedSinceHead.json);
    expect(deletedSinceHead.json.delta.removedModules).toEqual(['removed.ts']);
  });

  it('applies a clean worktree branch even when untracked .momonga/ exists, while still rejecting real dirty files', async () => {
    const h = createInMemoryWorkflowHarness();
    await initGitRepo(h.layout.projectReal, h.layout.home);
    const exec = createHostExec(gitEnvOf(h.layout.home));
    const signal = new AbortController().signal;

    const wtRoute = `/${['v1', `worktrees?cwd=${encodeURIComponent(h.layout.projectReal)}`].join('/')}`;
    const created = await h.http('POST', wtRoute, { body: { action: 'create', name: 'factory-apply' } });
    expect(created.status).toBe(200);
    const wtPath = created.json.createdPath as string;

    fs.writeFileSync(path.join(wtPath, 'feature.ts'), 'export const ok = true;\n');
    await exec('git', ['-C', wtPath, 'add', 'feature.ts'], { signal });
    await exec('git', ['-C', wtPath, 'commit', '-m', 'add feature'], { signal });

    // Real dirty file in primary repo must still be rejected with 409 root_dirty
    const scratchPath = path.join(h.layout.projectReal, 'scratch.txt');
    fs.writeFileSync(scratchPath, 'dirty\n');
    const dirtyApply = await h.http('POST', wtRoute, { body: { action: 'apply', path: wtPath, dryRun: false } });
    expect({ status: dirtyApply.status, code: dirtyApply.json?.error?.code }).toEqual({ status: 409, code: 'root_dirty' });
    fs.unlinkSync(scratchPath);

    // Untracked .momonga/ (containing the managed worktree itself) must NOT block apply
    const cleanApply = await h.http('POST', wtRoute, { body: { action: 'apply', path: wtPath, dryRun: false } });
    expect(cleanApply.status).toBe(200);
    expect(fs.existsSync(path.join(h.layout.projectReal, 'feature.ts'))).toBe(true);
  });
});
