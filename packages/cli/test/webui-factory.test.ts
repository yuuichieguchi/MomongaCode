import { afterEach, describe, expect, it } from 'vitest';
import type { BotStatusSnapshot, FactoryItem, FactoryStatusSnapshot } from '@momonga/protocol';
import { createTempDir, pollUntil, removeTempDir } from '@momonga/testkit';
import type { CliPorts } from '../src/ports.ts';
import { startWebUiServer } from '../src/webui/server.ts';
import type { WebUiServerHandle } from '../src/webui/server.ts';

const servers: WebUiServerHandle[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.close();
  }
  while (tempDirs.length > 0) {
    await removeTempDir(tempDirs.pop()!);
  }
});

const makePorts = (cwd: string): CliPorts =>
  ({
    version: '0.13.0',
    cwd,
    interrupt: new AbortController().signal,
    uuid: () => '22222222-2222-2222-2222-222222222222',
    timers: {
      setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms),
      clearTimeout: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
      setInterval: (cb: () => void, ms: number) => setInterval(cb, ms),
      clearInterval: (handle: unknown) => clearInterval(handle as NodeJS.Timeout),
    },
    webuiHost: {
      lanAddresses: () => [],
      randomHex: (n: number) => 'b'.repeat(n * 2),
    },
  }) as unknown as CliPorts;

const emptyBots = (): BotStatusSnapshot => ({
  pausedAll: false,
  bots: [],
  routines: [],
  runs: [],
  inbox: [],
  activeBots: 0,
  runningBotRuns: 0,
  pendingApprovals: 0,
  unreadInbox: 0,
});

describe('WebUI /api/factory routes and SSE', () => {
  it('proxies all Factory actions, broadcasts factory.status SSE, and scopes /api/proof/changes to active Factory worktrees', async () => {
    const repo = createTempDir({ prefix: 'momonga-wf-repo-' });
    const wtDir = createTempDir({ prefix: 'momonga-wf-wt-' });
    const outsideDir = createTempDir({ prefix: 'momonga-wf-out-' });
    tempDirs.push(repo, wtDir, outsideDir);

    const item: FactoryItem = {
      id: 'fit-1',
      number: 101,
      lane: 'build',
      stage: 'review',
      subStage: 'ready_for_approval',
      title: 'Split PR helper',
      description: 'Keep changes focused.',
      category: 'tests',
      cwd: repo,
      worktreePath: wtDir,
      occurrences: 1,
      repeatsAfterLive: 0,
      sourceBotRunIds: [],
      verificationPassed: true,
      verificationChecks: [{ kind: 'oracle', passed: true, summary: 'ok' }],
      hasConflict: false,
      progressPct: 100,
      retryCount: 0,
      createdAt: '2026-12-31T00:00:00.000Z',
      updatedAt: '2026-12-31T00:00:00.000Z',
    };

    const snap: FactoryStatusSnapshot = {
      config: { autoDispatch: true, maxConcurrent: 3, paused: false, scheduleEnabled: true },
      pausedEffective: false,
      kpis: {
        repeatsPerHour: 1,
        rulesLiveToday: 0,
        shippedToday: 0,
        toApproveCount: 1,
        eligibleBatchApproveCount: 1,
        workingCount: 0,
        intakeCount: 0,
        liveTotal: 0,
      },
      team: [],
      items: [item],
      trend: [],
      updatedAt: '2026-12-31T00:00:00.000Z',
    };

    let pushFactory: ((next: FactoryStatusSnapshot) => void) | undefined;
    const proofCwds: string[] = [];

    const client = {
      botStatus: async () => emptyBots(),
      streamBotEvents: async (_cb: unknown, signal: AbortSignal) => {
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      },
      factoryStatus: async () => snap,
      streamFactoryEvents: async (cb: (next: FactoryStatusSnapshot) => void, signal: AbortSignal) => {
        pushFactory = cb;
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      },
      getFactoryItem: async () => ({ item }),
      createFactoryItem: async (body: Record<string, unknown>) => ({ item: { ...item, title: String(body['title']) }, message: 'created' }),
      deleteFactoryItem: async () => undefined,
      dispatchFactoryItem: async () => ({ item: { ...item, stage: 'working' as const }, message: 'dispatched' }),
      approveFactoryItem: async () => ({ item: { ...item, stage: 'live' as const }, message: 'approved' }),
      rejectFactoryItem: async () => ({ item: { ...item, stage: 'intake' as const, subStage: 'rejected' as const }, message: 'rejected' }),
      approveAllFactoryItems: async () => ({ approved: [item], skipped: [] }),
      pauseFactory: async () => ({ ...snap, pausedEffective: true }),
      resumeFactory: async () => snap,
      updateFactoryConfig: async (body: Record<string, unknown>) => ({ ...snap.config, ...body }),
      workspaceChanges: async (req: { cwd: string }) => {
        proofCwds.push(req.cwd);
        return { root: req.cwd, files: [], summary: 'ok' };
      },
    };

    const server = await startWebUiServer({
      ports: makePorts(repo),
      backend: {} as never,
      hub: { snapshot: () => ({ cwd: repo, sessionId: undefined, model: undefined }), subscribe: () => () => undefined } as never,
      lan: false,
      port: 0,
      desktop: {
        desktopMode: true,
        cwd: () => repo,
        recentFolders: () => [repo],
        switchFolder: async (cwd) => ({ backend: {} as never, hub: {} as never, cwd }),
        shutdown: () => undefined,
        withBotClient: async (use) => use(client as never),
      },
    });
    servers.push(server);

    const info = server.info();
    const token = info.tokenizedUrl.split('#token=')[1]!;
    const authRes = await fetch(`${info.url}api/auth/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const cookie = authRes.headers.get('set-cookie')!.split(';')[0]!;
    const headers = { 'content-type': 'application/json', cookie, origin: info.url.slice(0, -1) };

    // SSE receives factory.status
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${info.url}api/events`, { headers: { cookie }, signal: sseAbort.signal });
    expect(sseRes.status).toBe(200);
    await pollUntil(() => typeof pushFactory === 'function', { description: 'streamFactoryEvents connected', boundMs: 5_000 });
    const reader = sseRes.body!.getReader();
    pushFactory!({ ...snap, kpis: { ...snap.kpis, rulesLiveToday: 4 } });
    let collected = '';
    await pollUntil(
      async () => {
        const res = await reader.read();
        collected += new TextDecoder().decode(res.value);
        return collected.includes('event: factory.status');
      },
      { description: 'factory.status SSE frame received', boundMs: 5_000 },
    );
    expect(collected).toContain('"rulesLiveToday":4');
    sseAbort.abort();
    await reader.cancel().catch(() => undefined);

    expect((await fetch(`${info.url}api/factory/status`, { headers })).status).toBe(200);
    expect((await fetch(`${info.url}api/factory/items`, { method: 'POST', headers, body: JSON.stringify({ lane: 'build', title: 'New', cwd: repo }) })).status).toBe(201);
    expect((await fetch(`${info.url}api/factory/items/fit-1`, { headers })).status).toBe(200);
    expect((await fetch(`${info.url}api/factory/items/fit-1/dispatch`, { method: 'POST', headers, body: '{}' })).status).toBe(202);
    expect((await fetch(`${info.url}api/factory/items/fit-1/approve`, { method: 'POST', headers, body: '{}' })).status).toBe(200);
    expect((await fetch(`${info.url}api/factory/items/fit-1/reject`, { method: 'POST', headers, body: '{}' })).status).toBe(200);
    expect((await fetch(`${info.url}api/factory/approve-all`, { method: 'POST', headers, body: JSON.stringify({ lane: 'build' }) })).status).toBe(200);
    expect((await fetch(`${info.url}api/factory/approve-all`, { method: 'POST', headers, body: JSON.stringify({ lane: 'bad' }) })).status).toBe(400);
    expect((await fetch(`${info.url}api/factory/pause`, { method: 'POST', headers, body: '{}' })).status).toBe(200);
    expect((await fetch(`${info.url}api/factory/resume`, { method: 'POST', headers, body: '{}' })).status).toBe(200);
    expect((await fetch(`${info.url}api/factory/config`, { method: 'PATCH', headers, body: JSON.stringify({ maxConcurrent: 4 }) })).status).toBe(200);
    expect((await fetch(`${info.url}api/factory/items/fit-1`, { method: 'DELETE', headers })).status).toBe(200);

    // Proof changes allows active Factory item worktreePath and denies unrelated folder
    const okProof = await fetch(`${info.url}api/proof/changes?cwd=${encodeURIComponent(wtDir)}`, { headers });
    expect(okProof.status).toBe(200);
    expect(proofCwds).toHaveLength(1);
    const badProof = await fetch(`${info.url}api/proof/changes?cwd=${encodeURIComponent(outsideDir)}`, { headers });
    expect(badProof.status).toBe(403);
  });
});
