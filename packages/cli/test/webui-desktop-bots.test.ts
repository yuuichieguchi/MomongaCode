import { afterEach, describe, expect, it } from 'vitest';
import { createTempDir, pollUntil, removeTempDir } from '@momonga/testkit';
import { startWebUiServer } from '../src/webui/server.ts';
import type { WebUiServerHandle } from '../src/webui/server.ts';
import type { CliPorts } from '../src/ports.ts';
import type { BotStatusSnapshot } from '@momonga/protocol';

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

const emptyBotStatus = (): BotStatusSnapshot => ({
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

const makeMinimalPorts = (cwd: string): CliPorts =>
  ({
    version: '0.13.0',
    cwd,
    interrupt: new AbortController().signal,
    uuid: () => '11111111-1111-1111-1111-111111111111',
    timers: {
      setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms),
      clearTimeout: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
      setInterval: (cb: () => void, ms: number) => setInterval(cb, ms),
      clearInterval: (handle: unknown) => clearInterval(handle as NodeJS.Timeout),
    },
    webuiHost: {
      lanAddresses: () => [],
      randomHex: (n: number) => 'a'.repeat(n * 2),
    },
  }) as unknown as CliPorts;

const makeFakeHub = (cwd: string) =>
  ({
    snapshot: () => ({ cwd, sessionId: undefined, model: undefined }),
    subscribe: () => () => undefined,
  }) as never;

describe('WebUI desktop & bot routes', () => {
  it('serves /api/desktop/health, status, folder switch, shutdown, malformed URL 400, scoped proof changes, and bot routes', async () => {
    const folderA = createTempDir({ prefix: 'momonga-wu-a-' });
    const folderB = createTempDir({ prefix: 'momonga-wu-b-' });
    const wtDir = createTempDir({ prefix: 'momonga-wu-wt-' });
    const outsideDir = createTempDir({ prefix: 'momonga-wu-out-' });
    tempDirs.push(folderA, folderB, wtDir, outsideDir);

    let activeCwd = folderA;
    let recentFolders = [folderA];
    let shutdownCalled = false;
    const status: BotStatusSnapshot = {
      ...emptyBotStatus(),
      bots: [
        {
          id: 'b1',
          name: 'reviewer',
          role: 'specialist',
          description: '',
          instructions: '',
          cwd: folderA,
          worktreePath: wtDir,
          permissionMode: 'auto',
          worktreeMode: 'isolated',
          overlapPolicy: 'skip',
          skills: [],
          mcpServers: [],
          maxHandoffHops: 5,
          approvalTimeoutHours: 24,
          paused: false,
          dailySpendUsd: 0,
          dailySpendDate: '2026-12-31',
          createdAt: '2026-12-31T00:00:00.000Z',
          updatedAt: '2026-12-31T00:00:00.000Z',
        },
      ],
    };
    const webhookCalls: { slug: string; bearer: string | undefined }[] = [];

    const handle = await startWebUiServer({
      ports: makeMinimalPorts(folderA),
      backend: {} as never,
      hub: makeFakeHub(activeCwd),
      lan: false,
      port: 0,
      token: 'tok-secret',
      assets: { html: '<html/>', js: '', css: '', faviconSvg: '<svg/>' },
      desktop: {
        desktopMode: true,
        cwd: () => activeCwd,
        recentFolders: () => recentFolders,
        switchFolder: async (folder: string) => {
          activeCwd = folder;
          recentFolders = [folder, ...recentFolders.filter((f) => f !== folder)];
          return { backend: {} as never, hub: makeFakeHub(folder), cwd: folder };
        },
        shutdown: () => {
          shutdownCalled = true;
        },
        withBotClient: async (use) =>
          use({
            botStatus: async () => status,
            createBot: async (req: { name: string }) => ({ id: 'b1', name: req.name }),
            deleteBot: async () => undefined,
            workspaceChanges: async (req: { cwd: string }) => ({ cwd: req.cwd, files: [] }),
            triggerBotWebhook: async (slug: string, bearer: string | undefined) => {
              webhookCalls.push({ slug, bearer });
              return bearer === 'ok-hook'
                ? { ok: true, accepted: true, status: 202, message: 'accepted' }
                : { ok: false, accepted: false, status: 401, message: 'unauthorized' };
            },
          } as never),
      },
    });
    servers.push(handle);
    const { url } = handle.info();
    const authHeaders = { authorization: 'Bearer tok-secret', 'content-type': 'application/json' };

    const healthRes = await fetch(`${url}api/desktop/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({ ok: true, desktopMode: true });

    const unauthStatus = await fetch(`${url}api/desktop/status`);
    expect(unauthStatus.status).toBe(401);

    const statusRes = await fetch(`${url}api/desktop/status`, { headers: authHeaders });
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toMatchObject({ desktopMode: true, cwd: folderA, activeBots: 0 });

    const switchRes = await fetch(`${url}api/desktop/folder`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ folder: folderB }),
    });
    expect(switchRes.status).toBe(200);
    expect(await switchRes.json()).toMatchObject({ ok: true, cwd: folderB });

    const badPct = await fetch(`${url}api/bots/%ZZ`, { headers: authHeaders });
    expect(badPct.status).toBe(400);

    const allowedProof = await fetch(`${url}api/proof/changes?cwd=${encodeURIComponent(wtDir)}`, { headers: authHeaders });
    expect(allowedProof.status).toBe(200);
    const deniedProof = await fetch(`${url}api/proof/changes?cwd=${encodeURIComponent(outsideDir)}`, { headers: authHeaders });
    expect(deniedProof.status).toBe(403);

    const createRes = await fetch(`${url}api/bots`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'reviewer', cwd: folderB }),
    });
    expect(createRes.status).toBe(201);
    expect(await createRes.json()).toMatchObject({ id: 'b1', name: 'reviewer' });

    const hookUnauth = await fetch(`${url}api/bots/webhook/gh`, { method: 'POST', body: '{}' });
    expect(hookUnauth.status).toBe(401);
    const hookOk = await fetch(`${url}api/bots/webhook/gh`, {
      method: 'POST',
      headers: { authorization: 'Bearer ok-hook', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(hookOk.status).toBe(202);
    expect(webhookCalls).toEqual([
      { slug: 'gh', bearer: undefined },
      { slug: 'gh', bearer: 'ok-hook' },
    ]);

    const shutdownRes = await fetch(`${url}api/desktop/shutdown`, { method: 'POST', headers: authHeaders, body: '{}' });
    expect(shutdownRes.status).toBe(200);
    await pollUntil(() => shutdownCalled, { description: 'shutdown callback', boundMs: 5_000 });
    expect(shutdownCalled).toBe(true);
  });

  it('fans out daemon bot.status SSE events to connected WebUI SSE clients', async () => {
    const folderA = createTempDir({ prefix: 'momonga-wu-sse-' });
    tempDirs.push(folderA);
    let pushSnap!: (snap: BotStatusSnapshot) => void;
    const handle = await startWebUiServer({
      ports: makeMinimalPorts(folderA),
      backend: {} as never,
      hub: makeFakeHub(folderA),
      lan: false,
      port: 0,
      token: 'tok-sse',
      assets: { html: '<html/>', js: '', css: '', faviconSvg: '<svg/>' },
      desktop: {
        desktopMode: true,
        cwd: () => folderA,
        recentFolders: () => [folderA],
        switchFolder: async () => ({ backend: {} as never, hub: makeFakeHub(folderA), cwd: folderA }),
        shutdown: () => undefined,
        withBotClient: async (use) =>
          use({
            botStatus: async () => emptyBotStatus(),
            streamBotEvents: async (onSnap: (snap: BotStatusSnapshot) => void, signal: AbortSignal) => {
              pushSnap = onSnap;
              await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
            },
          } as never),
      },
    });
    servers.push(handle);
    const { url } = handle.info();
    const ac = new AbortController();
    const res = await fetch(`${url}api/events`, { headers: { authorization: 'Bearer tok-sse' }, signal: ac.signal });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let collected = '';
    const first = await reader.read();
    collected += decoder.decode(first.value, { stream: true });
    await pollUntil(() => typeof pushSnap === 'function', { description: 'streamBotEvents started', boundMs: 5_000 });
    pushSnap({ ...emptyBotStatus(), activeBots: 2, unreadInbox: 3 });
    await pollUntil(async () => {
      const next = await reader.read();
      if (next.done) return false;
      collected += decoder.decode(next.value, { stream: true });
      return collected.includes('event: bot.status') && collected.includes('"activeBots":2');
    }, { description: 'bot.status SSE fanout', boundMs: 5_000 });
    ac.abort();
    expect(collected).toContain('"unreadInbox":3');
  });
});
