import http from 'node:http';
import { createFakeClock, createFakeTimers } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import type { SessionView } from '../../src/client/views.ts';
import type { CliPorts } from '../../src/ports.ts';
import type { TuiBackend } from '../../src/tui/backend.ts';
import { startWebUiServer } from '../../src/webui/server.ts';
import { createWebUiSessionHub } from '../../src/webui/session-hub.ts';
import type { WebUiEvent } from '../../src/webui/types.ts';
import { MAX_JSON_DEPTH } from '@momonga/foundation';
import type { MomongaPaths } from '@momonga/foundation';
import { USER_QUESTION_SERVER, userQuestionSchemaOf } from '@momonga/protocol';
import type { AutoModePort, ShellPort } from '../../src/tui/slash.ts';

type HttpReply = { status: number; headers: http.IncomingHttpHeaders; body: string };

const httpCall = (
  port: number,
  method: string,
  path: string,
  options: { headers?: Record<string, string>; body?: string } = {},
): Promise<HttpReply> =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: options.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });

const waitForHubEvent = (
  hub: ReturnType<typeof createWebUiSessionHub>,
  predicate: (event: WebUiEvent) => boolean,
): Promise<WebUiEvent> =>
  new Promise((resolve) => {
    const unsubscribe = hub.subscribe((event) => {
      if (!predicate(event)) return;
      unsubscribe();
      resolve(event);
    });
  });

const createMockHarness = (options: { initialBootTrust?: 'trusted' | 'untrusted' | null; liveTrust?: 'trusted' | 'untrusted' | null } = {}) => {
  const clock = createFakeClock(1_700_000_000_000);
  const timers = createFakeTimers(clock);
  let seqId = 1;
  let trustDecision: 'trusted' | 'untrusted' | null = options.liveTrust === undefined ? 'trusted' : options.liveTrust;
  const bootDecision = options.initialBootTrust === undefined ? trustDecision : options.initialBootTrust;
  const session: SessionView = {
    id: 'sess-1111',
    name: 'Test Session',
    cwd: '/tmp/proj',
    permissionMode: 'manual',
    model: 'ollama/qwen3.5:4b',
    effort: 'medium',
    bypassAllowed: false,
    createdAt: 1_700_000_000_000,
    envKeys: [],
    activeRunId: null,
    activeRunAt: null,
    latestRunId: null,
    latestRunAt: null,
    additionalDirectories: [],
    lastEventId: 0,
  };
  let currentSession = session;
  const approvalsResolved: string[] = [];
  const promptCalls: string[] = [];

  const backend = {
    cwd: '/tmp/proj',
    planProfiles: {},
    boot: async () => ({ path: '/tmp/proj', decision: bootDecision }),
    trust: async () => ({ path: '/tmp/proj', decision: trustDecision }),
    decideTrust: async (decision: 'trusted' | 'untrusted') => {
      trustDecision = decision;
    },
    trustItems: async () => ({ path: '/tmp/proj', items: [] }),
    openSession: async () => currentSession,
    resumeSession: async (id: string) => {
      currentSession = { ...currentSession, id };
      return currentSession;
    },
    locateSession: async (id: string) => ({ folder: 'this' as const, session: { ...currentSession, id } }),
    sessions: async () => [{ id: currentSession.id, name: currentSession.name ?? null, createdAt: currentSession.createdAt, runs: 1, firstPrompt: 'hello' }],
    activeSessions: async () => [],
    peerMessages: async () => [],
    session: async () => currentSession,
    runs: async () => [],
    models: async () => [
      { id: 'ollama/qwen3.5:4b', kind: 'ollama', provider: 'ollama', label: 'qwen3.5:4b', chain: [], capabilities: { contextWindow: 16384, maxOutputTokens: 2048, reasoning: { kind: 'none' } } },
      { id: 'ollama/qwen3.8:27b', kind: 'ollama', provider: 'ollama', label: 'qwen3.8:27b', chain: [], capabilities: { contextWindow: 32768, maxOutputTokens: 4096, reasoning: { kind: 'none' } } },
    ],
    modelList: async () => ({ localServers: [], accounts: [], models: [] }),
    health: async () => ({ ok: true, servers: [] }),
    setMode: async (mode: SessionView['permissionMode']) => {
      currentSession = { ...currentSession, permissionMode: mode };
      return currentSession;
    },
    setModel: async (model: string) => {
      currentSession = { ...currentSession, model };
      return currentSession;
    },
    setEffort: async (effort: string | null) => {
      if (effort === null) {
        const { effort: _removed, ...rest } = currentSession;
        currentSession = rest;
      } else {
        currentSession = { ...currentSession, effort };
      }
      return currentSession;
    },
    setOutputStyle: async (outputStyle: SessionView['outputStyle'] | null | undefined) => {
      if (outputStyle === null || outputStyle === undefined) {
        const { outputStyle: _removed, ...rest } = currentSession;
        currentSession = rest;
      } else {
        currentSession = { ...currentSession, outputStyle };
      }
      return currentSession;
    },
    renameSession: async (name: string | null) => {
      currentSession = { ...currentSession, name };
      return currentSession;
    },
    undoSession: async () => ({ undone: true }),
    forkSession: async () => ({ id: 'sess-fork' }),
    startRun: async (text: string) => {
      promptCalls.push(text);
      return {
        id: 'run-1',
        sessionId: currentSession.id,
        ordinal: 1,
        status: 'RUNNING' as const,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        step: 1,
        limits: {},
        createdAt: clock.now(),
        deadlineAt: clock.now() + 60_000,
        cancelRequested: false,
        lastSeq: 1,
        previousRunId: null,
        parentRunId: null,
        parentCallId: null,
        origin: 'trusted' as const,
        history: 'inherit' as const,
      };
    },
    follow: async (_runId: string, handlers: Parameters<TuiBackend['follow']>[1]) => {
      handlers.onEvent({
        id: 1,
        event: 'agent.message.delta',
        data: { type: 'agent.message.delta', runId: 'run-1', itemId: 'm1', step: 1, attempt: 1, text: 'Hello from Web UI', seq: 1, createdAt: clock.now() },
      } as never);
      handlers.onEvent({
        id: 2,
        event: 'run.status',
        data: { type: 'run.status', runId: 'run-1', from: 'RUNNING', to: 'COMPLETED', seq: 2, createdAt: clock.now() },
      } as never);
      return {
        id: 'run-1',
        sessionId: currentSession.id,
        ordinal: 1,
        status: 'COMPLETED' as const,
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        step: 1,
        limits: {},
        createdAt: clock.now(),
        deadlineAt: clock.now() + 60_000,
        cancelRequested: false,
        lastSeq: 2,
        previousRunId: null,
        parentRunId: null,
        parentCallId: null,
        origin: 'trusted' as const,
        history: 'inherit' as const,
      };
    },
    suggest: async () => null,
    resolveApproval: async (id: string, optionId: string) => {
      approvalsResolved.push(`${id}:${optionId}`);
    },
    resolveElicitation: async () => undefined,
    inbox: {
      follow: async () => undefined,
      add: async () => undefined,
      withdraw: async () => undefined,
      list: async () => [],
      successor: async () => undefined,
    },
    userInput: {
      fileCandidates: async () => ({ files: ['src/index.ts'], truncated: false }),
      shell: async () => ({ kind: 'refused' as const, reason: 'disabled in mock' }),
      stopShell: async () => undefined,
      pendingShell: async () => [],
    },
    inspector: async () => ({ context: { categories: [], items: [], utilization: 0.2 }, usage: { totals: {}, cache: {}, cost: {}, requests: [] }, memory: { active: [] }, execution: { toolCalls: [] }, diagnostics: [] }),
    inspectorExcludeContextItem: async () => ({}),
    inspectorControlMemory: async () => ({}),
    inspectorSearchMemories: async () => ({ candidates: [], selectedCount: 0 }),
    codeGraph: async () => ({ scannedFilesCount: 1, totalSymbolsCount: 2, edgesCount: 0, tokenReductionRatio: 0.7, estimatedSkeletonTokens: 100, modules: [], delta: null }),
    listOracles: async () => ({ rules: [], activeCount: 0, candidateCount: 0, demotedCount: 0, summary: 'none' }),
    settings: async () => ({ settings: { model: 'ollama/qwen3.5:4b' } }),
    editSettings: async () => ({ ok: true }),
    memories: async () => [],
    rules: async () => [],
    addRule: async () => ({ fact: { id: 'rule-1' } }),
    retireRule: async () => ({ id: 'rule-1' }),
    mcpServers: async () => [],
    folderMcpServers: async () => [],
    skills: async () => ({ skills: [] }),
    agents: async () => ({ agents: [], errors: [] }),
    network: async () => ({ settings: undefined, env: {}, trust: { sources: [], failures: [] } }),
    terminal: {
      lookup: async () => undefined,
      open: async () => ({ location: { terminalId: 't1', socket: '/tmp/s', version: '1' } }),
      close: async () => true,
      live: async () => new Set<string>(),
      attach: async () => ({ input: () => undefined, resize: () => undefined, take: () => undefined, unsentBytes: () => 0 }),
    },
    openUrl: () => undefined,
    close: async () => undefined,
  } as unknown as TuiBackend;

  const ports = {
    version: '0.10.0',
    platform: 'darwin',
    clock,
    timers,
    uuid: () => `uuid-${seqId++}`,
    webuiHost: {
      lanAddresses: () => ['192.168.1.44'],
      randomHex: () => 'f'.repeat(64),
    },
  } as unknown as CliPorts;

  const paths = { home: '/tmp/home', settingsFile: '/tmp/home/settings.json' } as unknown as MomongaPaths;
  const shell: ShellPort = { run: async () => 0 };
  const autoMode: AutoModePort = {
    check: async () => ({ kind: 'ok' }) as never,
    status: async () => ({ kind: 'ok' }) as never,
  };

  return { backend, ports, paths, shell, autoMode, approvalsResolved, promptCalls };
};

describe('Web UI HTTP & SSE server', () => {
  it('enforces authentication, Host checks, CSRF checks, and serves full API + SSE', async () => {
    const h = createMockHarness();
    const hub = createWebUiSessionHub({ ports: h.ports, paths: h.paths, backend: h.backend, shell: h.shell, autoMode: h.autoMode });
    await hub.boot();
    const server = await startWebUiServer({ ports: h.ports, backend: h.backend, hub, lan: true, port: 0 });
    const info = server.info();

    try {
      expect(info.lan).toBe(true);
      expect(info.tokenizedLanUrls).toEqual([`http://192.168.1.44:${info.port}/#token=${'f'.repeat(64)}`]);
      expect(info.primaryQrSvg).toContain('<svg');

      // Static HTML served with strict CSP
      const homeRes = await httpCall(info.port, 'GET', '/');
      expect(homeRes.status).toBe(200);
      expect(homeRes.headers['x-frame-options']).toBe('DENY');

      // Spoofed Host rejected
      const badHost = await httpCall(info.port, 'GET', '/api/state', { headers: { host: `evil.example:${info.port}` } });
      expect(badHost.status).toBe(403);

      // Unauthenticated /api/state rejected
      const unauth = await httpCall(info.port, 'GET', '/api/state');
      expect(unauth.status).toBe(401);

      // Token exchange sets HttpOnly cookie
      const badAuth = await httpCall(info.port, 'POST', '/api/auth/session', { body: JSON.stringify({ token: 'wrong' }) });
      expect(badAuth.status).toBe(401);

      const goodAuth = await httpCall(info.port, 'POST', '/api/auth/session', { body: JSON.stringify({ token: 'f'.repeat(64) }) });
      expect(goodAuth.status).toBe(200);
      const setCookie = String(goodAuth.headers['set-cookie']?.[0] ?? '');
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Strict');
      const cookiePair = setCookie.split(';')[0]!;

      // Cross-origin POST rejected
      const badOrigin = await httpCall(info.port, 'POST', '/api/mode', {
        headers: { cookie: cookiePair, origin: 'http://evil.example' },
        body: JSON.stringify({ mode: 'acceptEdits' }),
      });
      expect(badOrigin.status).toBe(403);

      // Open SSE stream and close cleanly
      const sseFirstChunk = await new Promise<string>((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: info.port, method: 'GET', path: '/api/events', headers: { cookie: cookiePair } }, (res) => {
          res.once('data', (chunk) => {
            req.destroy();
            resolve(chunk.toString('utf8'));
          });
        });
        req.on('error', reject);
        req.end();
      });
      expect(sseFirstChunk).toContain('event: snapshot');

      // Prompt runs and populates transcript
      const promptRes = await httpCall(info.port, 'POST', '/api/prompt', {
        headers: { cookie: cookiePair },
        body: JSON.stringify({ text: 'explain this' }),
      });
      expect(promptRes.status).toBe(200);
      expect(h.promptCalls).toEqual(['explain this']);

      // Wait for async follow promise microtasks
      await Promise.resolve();
      await Promise.resolve();

      const stateAfter = await httpCall(info.port, 'GET', '/api/state', { headers: { cookie: cookiePair } });
      expect(stateAfter.status).toBe(200);
      expect(stateAfter.body).toContain('Hello from Web UI');

      // Deep routes work
      for (const route of ['/api/inspect', '/api/oracles', '/api/settings', '/api/memories', '/api/extensions', '/api/sessions', '/api/models']) {
        const r = await httpCall(info.port, 'GET', route, { headers: { cookie: cookiePair } });
        expect(r.status).toBe(200);
      }

      const cg = await httpCall(info.port, 'POST', '/api/codegraph', { headers: { cookie: cookiePair }, body: '{}' });
      expect(cg.status).toBe(200);
      expect(JSON.parse(cg.body).tokenReductionRatio).toBe(0.7);
    } finally {
      await server.close();
      hub.dispose();
    }
  });

  it('bridges interactive overlay prompts (choose & promptText) cleanly', async () => {
    const h = createMockHarness();
    const hub = createWebUiSessionHub({ ports: h.ports, paths: h.paths, backend: h.backend, shell: h.shell, autoMode: h.autoMode });
    await hub.boot();
    const server = await startWebUiServer({ ports: h.ports, backend: h.backend, hub, lan: false, port: 0 });
    const port = server.info().port;
    const authHeaders = { authorization: `Bearer ${'f'.repeat(64)}` };

    try {
      // Trigger /mode picker (no args opens choose overlay)
      await httpCall(port, 'POST', '/api/slash', { headers: authHeaders, body: JSON.stringify({ input: '/mode' }) });
      await Promise.resolve();

      const snapRes = await httpCall(port, 'GET', '/api/state', { headers: authHeaders });
      const snap = JSON.parse(snapRes.body) as { overlay?: { id: string; kind: string; rows: { label: string }[] } };
      expect(snap.overlay?.kind).toBe('choose');
      const acceptIdx = snap.overlay!.rows.findIndex((r) => r.label.startsWith('acceptEdits'));
      expect(acceptIdx).toBeGreaterThanOrEqual(0);

      const ansRes = await httpCall(port, 'POST', `/api/overlays/${snap.overlay!.id}`, {
        headers: authHeaders,
        body: JSON.stringify({ index: acceptIdx }),
      });
      expect(ansRes.status).toBe(200);
      await Promise.resolve();

      // Bad JSON nesting depth is rejected cleanly with 400
      let deep = '[]';
      for (let i = 1; i <= MAX_JSON_DEPTH + 1; i += 1) deep = `[${deep}]`;
      const deepRes = await httpCall(port, 'POST', '/api/prompt', { headers: authHeaders, body: `{"nested":${deep}}` });
      expect(deepRes.status).toBe(400);
      expect(deepRes.body).toContain('nesting depth');

      const afterRes = await httpCall(port, 'GET', '/api/state', { headers: authHeaders });
      const after = JSON.parse(afterRes.body) as { mode: string; overlay?: unknown };
      expect(after.mode).toBe('acceptEdits');
      expect(after.overlay).toBeUndefined();
    } finally {
      await server.close();
      hub.dispose();
    }
  });

  it('reads live trust status via backend.trust() when attaching to an existing TUI session or after decideTrust', async () => {
    // TUI booted when folder was pending (null), then user approved trust inside TUI
    const attachHarness = createMockHarness({ initialBootTrust: null, liveTrust: 'trusted' });
    const attachHub = createWebUiSessionHub({
      ports: attachHarness.ports,
      paths: attachHarness.paths,
      backend: attachHarness.backend,
      shell: attachHarness.shell,
      autoMode: attachHarness.autoMode,
      attachExisting: true,
    });
    try {
      await attachHub.boot();
      expect(attachHub.snapshot().trust.decision).toBe('trusted');
      expect(attachHub.snapshot().sessionId).toBe('sess-1111');
    } finally {
      attachHub.dispose();
    }

    // Standalone mode starts pending (null), then user decides trust via decideTrust
    const standaloneHarness = createMockHarness({ initialBootTrust: null, liveTrust: null });
    const standaloneHub = createWebUiSessionHub({
      ports: standaloneHarness.ports,
      paths: standaloneHarness.paths,
      backend: standaloneHarness.backend,
      shell: standaloneHarness.shell,
      autoMode: standaloneHarness.autoMode,
    });
    try {
      await standaloneHub.boot();
      expect(standaloneHub.snapshot().trust.decision).toBe('pending');
      await standaloneHub.decideTrust('trusted');
      expect(standaloneHub.snapshot().trust.decision).toBe('trusted');
      expect(standaloneHub.snapshot().sessionId).toBe('sess-1111');
    } finally {
      standaloneHub.dispose();
    }
  });

  it('supports toggling LAN mode for QR access, model add actions, and separator overlay headings', async () => {
    const h = createMockHarness();
    let fakeLanIps: string[] = [];
    const customPorts = {
      ...h.ports,
      webuiHost: {
        lanAddresses: () => fakeLanIps,
        randomHex: () => 'e'.repeat(64),
      },
    } as typeof h.ports;
    const hub = createWebUiSessionHub({ ports: customPorts, paths: h.paths, backend: h.backend, shell: h.shell, autoMode: h.autoMode });
    await hub.boot();
    const server = await startWebUiServer({ ports: customPorts, backend: h.backend, hub, lan: false, port: 0 });
    const port = server.info().port;
    const authHeaders = { authorization: `Bearer ${'e'.repeat(64)}` };

    try {
      expect(server.info().lan).toBe(false);
      expect(server.info().lanToggleable).toBe(true);

      // No interface available -> 400
      const emptyLan = await httpCall(port, 'POST', '/api/server/lan', { headers: authHeaders, body: JSON.stringify({ enabled: true }) });
      expect(emptyLan.status).toBe(400);

      // With bindable loopback v6 address -> dynamically enables LAN & emits QR SVG, then disables
      fakeLanIps = ['::1'];
      const enabledRes = await httpCall(port, 'POST', '/api/server/lan', { headers: authHeaders, body: JSON.stringify({ enabled: true }) });
      expect(enabledRes.status).toBe(200);
      const enabledInfo = JSON.parse(enabledRes.body) as { lan: boolean; primaryQrSvg?: string; lanQrSvgs: { url: string; qrSvg: string }[] };
      expect(enabledInfo.lan).toBe(true);
      expect(enabledInfo.primaryQrSvg).toContain('<svg');
      expect(enabledInfo.lanQrSvgs.length).toBe(1);

      const disabledRes = await httpCall(port, 'POST', '/api/server/lan', { headers: authHeaders, body: JSON.stringify({ enabled: false }) });
      expect(disabledRes.status).toBe(200);
      expect(JSON.parse(disabledRes.body).lan).toBe(false);

      // /api/models/add validates input and accepts hub & search actions
      const badAdd = await httpCall(port, 'POST', '/api/models/add', { headers: authHeaders, body: JSON.stringify({ kind: 'unknown' }) });
      expect(badAdd.status).toBe(400);
      const okAdd = await httpCall(port, 'POST', '/api/models/add', { headers: authHeaders, body: JSON.stringify({ kind: 'hub' }) });
      expect(okAdd.status).toBe(200);

      // Two-pane model dropdown lists '+ Add a model' and configured providers/models
      const ddRes = await httpCall(port, 'GET', '/api/models/dropdown', { headers: authHeaders });
      expect(ddRes.status).toBe(200);
      const dd = JSON.parse(ddRes.body) as { providers: { id: string; label: string; models: { id: string; actionId?: string }[] }[]; initialProviderIndex: number };
      const addProvider = dd.providers.find((p) => p.label === 'Add a model');
      expect(addProvider).toBeDefined();
      expect(addProvider!.models.some((m) => m.id === 'add:search' && m.actionId !== undefined)).toBe(true);
      const ollamaProvider = dd.providers.find((p) => p.id.startsWith('configured:ollama'));
      expect(ollamaProvider).toBeDefined();
      const targetModel = ollamaProvider!.models.find((m) => m.id === 'ollama/qwen3.8:27b');
      expect(targetModel?.actionId).toBeDefined();

      const switchRes = await httpCall(port, 'POST', '/api/models/dropdown/action', {
        headers: authHeaders,
        body: JSON.stringify({ actionId: targetModel!.actionId }),
      });
      expect(switchRes.status).toBe(200);
      const switchedBody = JSON.parse(switchRes.body) as { ok: boolean; state?: { model?: string; contextWindow?: number } };
      expect(switchedBody.state?.model).toBe('ollama/qwen3.8:27b');
      expect(switchedBody.state?.contextWindow).toBe(32768);
    } finally {
      await server.close();
      hub.dispose();
    }
  });

  it('serves parity endpoints for agent selection, settings metadata, history, queue delivery, and trust review', async () => {
    const h = createMockHarness();
    let booted = false;
    const inboxAdded: string[] = [];
    const inboxWithdrawn: string[] = [];
    const backendExt = Object.assign({}, h.backend, {
      boot: async () => {
        booted = true;
        return h.backend.boot();
      },
      skills: () => {
        if (!booted) throw new Error('the daemon connection is not open yet');
        return Promise.resolve({ skills: [] });
      },
      loadHistory: async () => ['first prompt', 'second prompt'],
      recordHistory: async () => undefined,
      projectMandate: async () => ({ found: true, file: '.momonga/mandate.json', approval: 'approved', document: { allow: ['read'] } }),
      writeProjectMandate: async () => undefined,
      approveProjectItems: async () => undefined,
      inbox: {
        ...h.backend.inbox,
        add: async (delivery: string, text: string) => {
          inboxAdded.push(`${delivery}:${text}`);
          return { id: 'inb-1' } as never;
        },
        withdraw: async (id: string) => {
          inboxWithdrawn.push(id);
          return {} as never;
        },
      },
    }) as unknown as TuiBackend;

    const hub = createWebUiSessionHub({ ports: h.ports, paths: h.paths, backend: backendExt, shell: h.shell, autoMode: h.autoMode });
    await hub.boot();
    const server = await startWebUiServer({ ports: h.ports, backend: backendExt, hub, lan: false, port: 0 });
    const port = server.info().port;
    const authHeaders = { authorization: `Bearer ${'f'.repeat(64)}` };

    try {
      const historyRes = await httpCall(port, 'GET', '/api/history', { headers: authHeaders });
      expect(historyRes.status).toBe(200);
      expect(JSON.parse(historyRes.body).history).toEqual(['first prompt', 'second prompt']);

      const settingsRes = await httpCall(port, 'GET', '/api/settings', { headers: authHeaders });
      expect(settingsRes.status).toBe(200);
      const settingsJson = JSON.parse(settingsRes.body) as {
        sections?: string[];
        rows?: { key: string; label: string; section: string }[];
        mandate?: { found: boolean; approval: string };
      };
      expect(settingsJson.sections).toContain('Display');
      expect(settingsJson.rows?.some((r) => r.key === 'tui.theme')).toBe(true);
      expect(settingsJson.mandate?.approval).toBe('approved');

      const mandateRes = await httpCall(port, 'POST', '/api/settings/mandate', {
        headers: authHeaders,
        body: JSON.stringify({ document: { allow: ['read', 'test'] } }),
      });
      expect(mandateRes.status).toBe(200);

      const agentRes = await httpCall(port, 'POST', '/api/agents/select', {
        headers: authHeaders,
        body: JSON.stringify({ runId: null }),
      });
      expect(agentRes.status).toBe(200);
      expect(JSON.parse(agentRes.body).shownAgent).toBeUndefined();

      const withdrawRes = await httpCall(port, 'POST', '/api/inbox/inb-1/withdraw', {
        headers: authHeaders,
        body: '{}',
      });
      expect(withdrawRes.status).toBe(200);
      expect(inboxWithdrawn).toEqual(['inb-1']);

      const trustReviewRes = await httpCall(port, 'POST', '/api/trust/review', {
        headers: authHeaders,
        body: '{}',
      });
      expect(trustReviewRes.status).toBe(200);
      expect(inboxAdded).toEqual([]);
    } finally {
      await server.close();
      hub.dispose();
    }
  });

  it('respects promptSuggestions setting, plan mode, and exposes shellStartedAt during user shell runs', async () => {
    const h = createMockHarness();
    let promptSuggestions = true;
    let releaseShell!: () => void;
    const shellGate = new Promise<void>((resolve) => {
      releaseShell = resolve;
    });
    const suggestCalls: string[] = [];

    const backendExt = Object.assign({}, h.backend, {
      suggest: async (runId: string) => {
        suggestCalls.push(runId);
        return 'Next suggested command';
      },
      settings: async () => ({
        defaults: { tui: { promptSuggestions } },
        layers: [],
      }),
      editSettings: async (_layer: string, operation: { key?: string; value?: unknown }) => {
        if (operation.key === 'tui.promptSuggestions' && typeof operation.value === 'boolean') {
          promptSuggestions = operation.value;
        }
        return { ok: true };
      },
      userInput: {
        ...h.backend.userInput,
        shell: async () => {
          await shellGate;
          return { kind: 'completed' as const, exitCode: 0, timedOut: false, output: 'ok', truncated: false };
        },
      },
    }) as unknown as TuiBackend;

    const hub = createWebUiSessionHub({ ports: h.ports, paths: h.paths, backend: backendExt, shell: h.shell, autoMode: h.autoMode });
    await hub.boot();
    const server = await startWebUiServer({ ports: h.ports, backend: backendExt, hub, lan: false, port: 0 });
    const port = server.info().port;
    const authHeaders = { authorization: `Bearer ${'f'.repeat(64)}` };

    try {
      const firstSettled = waitForHubEvent(hub, (event) => event.type === 'sessions.changed');
      const firstPrompt = await httpCall(port, 'POST', '/api/prompt', {
        headers: authHeaders,
        body: JSON.stringify({ text: 'hello' }),
      });
      expect(firstPrompt.status).toBe(200);
      await firstSettled;
      expect(suggestCalls).toEqual(['run-1']);
      expect(hub.snapshot().suggestion).toBe('Next suggested command');

      // Plan mode suppresses suggestion exposure
      await httpCall(port, 'POST', '/api/mode', {
        headers: authHeaders,
        body: JSON.stringify({ mode: 'plan' }),
      });
      expect(hub.snapshot().suggestion).toBeNull();

      await httpCall(port, 'POST', '/api/mode', {
        headers: authHeaders,
        body: JSON.stringify({ mode: 'manual' }),
      });
      expect(hub.snapshot().suggestion).toBe('Next suggested command');

      // Disabling tui.promptSuggestions via POST /api/settings immediately clears active suggestion and skips future suggest() calls
      const disableRes = await httpCall(port, 'POST', '/api/settings', {
        headers: authHeaders,
        body: JSON.stringify({ layer: 'user', operation: { kind: 'set', key: 'tui.promptSuggestions', value: false } }),
      });
      expect(disableRes.status).toBe(200);
      expect(hub.snapshot().suggestion).toBeNull();

      const secondSettled = waitForHubEvent(hub, (event) => event.type === 'sessions.changed');
      await httpCall(port, 'POST', '/api/prompt', {
        headers: authHeaders,
        body: JSON.stringify({ text: 'second' }),
      });
      await secondSettled;
      expect(suggestCalls).toEqual(['run-1']);
      expect(hub.snapshot().suggestion).toBeNull();

      // Exposes shellStartedAt while a user shell command is running
      const shellStarted = waitForHubEvent(hub, (event) => event.type === 'snapshot' && event.state.shellRunning);
      const shellPromise = hub.runUserShell('echo hi', false);
      await shellStarted;
      expect(hub.snapshot().shellRunning).toBe(true);
      expect(typeof hub.snapshot().shellStartedAt).toBe('number');
      releaseShell();
      await shellPromise;
      expect(hub.snapshot().shellRunning).toBe(false);
      expect(hub.snapshot().shellStartedAt).toBeUndefined();
    } finally {
      releaseShell();
      await server.close();
      hub.dispose();
    }
  });

  it('forwards header and otherLabel metadata in AskUserQuestion snapshots', async () => {
    const h = createMockHarness();
    let releaseRun!: () => void;
    const runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });

    const backendExt = Object.assign({}, h.backend, {
      follow: async (_runId: string, handlers: Parameters<TuiBackend['follow']>[1]) => {
        handlers.onEvent({
          id: 1,
          event: 'tool.elicitation.requested',
          data: {
            type: 'tool.elicitation.requested',
            runId: 'run-1',
            seq: 1,
            createdAt: 1_700_000_000_000,
            inputId: 'in-uq',
            callId: 'call-uq',
            server: USER_QUESTION_SERVER,
            requests: [
              {
                key: 'q1',
                mode: 'form',
                message: 'Choose deployment target',
                requestedSchema: userQuestionSchemaOf({
                  header: 'Deploy',
                  question: 'Choose deployment target',
                  multiSelect: false,
                  otherLabel: 'Custom target',
                  options: [
                    { label: 'Local', description: 'Run on this machine' },
                    { label: 'Staging', description: 'Deploy to staging' },
                  ],
                }),
              },
            ],
          },
        } as never);
        await runGate;
        return h.backend.follow(_runId, handlers);
      },
    }) as unknown as TuiBackend;

    const hub = createWebUiSessionHub({ ports: h.ports, paths: h.paths, backend: backendExt, shell: h.shell, autoMode: h.autoMode });
    await hub.boot();
    const server = await startWebUiServer({ ports: h.ports, backend: backendExt, hub, lan: false, port: 0 });
    const port = server.info().port;
    const authHeaders = { authorization: `Bearer ${'f'.repeat(64)}` };

    try {
      const elicitationReady = waitForHubEvent(
        hub,
        (event) => event.type === 'snapshot' && event.state.elicitation?.userQuestions !== undefined,
      );
      await httpCall(port, 'POST', '/api/prompt', {
        headers: authHeaders,
        body: JSON.stringify({ text: 'ask me' }),
      });
      await elicitationReady;
      const uq = hub.snapshot().elicitation?.userQuestions;
      expect(uq).toEqual([
        {
          key: 'q1',
          header: 'Deploy',
          question: 'Choose deployment target',
          multiSelect: false,
          otherLabel: 'Custom target',
          options: [
            { label: 'Local', description: 'Run on this machine' },
            { label: 'Staging', description: 'Deploy to staging' },
          ],
        },
      ]);
    } finally {
      releaseRun();
      await server.close();
      hub.dispose();
    }
  });
});
