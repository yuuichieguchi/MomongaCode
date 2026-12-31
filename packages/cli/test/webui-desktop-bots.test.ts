import { afterEach, describe, expect, it } from 'vitest';
import { startWebUiServer } from '../src/webui/server.ts';
import type { WebUiServerHandle } from '../src/webui/server.ts';
import type { CliPorts } from '../src/ports.ts';
import type { BotStatusSnapshot } from '@momonga/protocol';

const servers: WebUiServerHandle[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.close();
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

const makeMinimalPorts = (): CliPorts =>
  ({
    version: '0.13.0',
    cwd: '/tmp/folder-a',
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
  it('serves /api/desktop/health, status, folder switch, shutdown, and bot routes', async () => {
    let activeCwd = '/tmp/folder-a';
    let recentFolders = ['/tmp/folder-a'];
    let shutdownCalled = false;
    const status = emptyBotStatus();
    const webhookCalls: { slug: string; bearer: string | undefined }[] = [];

    const handle = await startWebUiServer({
      ports: makeMinimalPorts(),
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
    expect(await statusRes.json()).toMatchObject({ desktopMode: true, cwd: '/tmp/folder-a', activeBots: 0 });

    const switchRes = await fetch(`${url}api/desktop/folder`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ folder: '/tmp/folder-b' }),
    });
    expect(switchRes.status).toBe(200);
    expect(await switchRes.json()).toMatchObject({ ok: true, cwd: '/tmp/folder-b' });

    const createRes = await fetch(`${url}api/bots`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'reviewer', cwd: '/tmp/folder-b' }),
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
    await new Promise((r) => setTimeout(r, 90));
    expect(shutdownCalled).toBe(true);
  });
});
