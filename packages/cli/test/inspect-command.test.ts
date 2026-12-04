import http from 'node:http';
import { ensureMomongaDirs, momongaPaths } from '@momonga/foundation';
import type { MomongaPaths } from '@momonga/foundation';
import { emptyInspectorSnapshot } from '@momonga/protocol';
import type { InspectorRequestCacheDiff, InspectorSnapshot } from '@momonga/protocol';
import { firstGeneration, registerCleanup, testEndpointScope, withTempDir } from '@momonga/testkit';
import type { TestContext } from 'vitest';
import { describe, expect, it } from 'vitest';
import { NoSessionFound, formatInspectorCacheDiffReport, formatInspectorSummary, inspectSession } from '../src/commands/inspect.ts';
import type { CliPorts } from '../src/ports.ts';
import { terminalPorts } from '../src/terminal-writer.ts';
import { startFakeSupervisor, virtualClock } from './fake-supervisor.ts';

const FAKE_PERSON_CAPABILITY = 'f'.repeat(32);
const VERSION = '1.2.3';

const sessionViewOf = (id: string, cwd: string, overrides: Record<string, unknown> = {}) => ({
  id,
  cwd,
  permissionMode: 'manual',
  model: 'anthropic/claude-sonnet-4-6',
  bypassAllowed: false,
  createdAt: 1000,
  envKeys: [],
  activeRunId: null,
  activeRunAt: null,
  latestRunId: `run-${id}`,
  latestRunAt: 2000,
  additionalDirectories: [],
  lastEventId: 10,
  ...overrides,
});

const sampleSnapshot = (sessionId = 'sess-1', diffs: readonly InspectorRequestCacheDiff[] = []): InspectorSnapshot => {
  const base = emptyInspectorSnapshot({
    session: {
      id: sessionId,
      cwd: '/repo/demo',
      model: 'anthropic/claude-sonnet-4-6',
      provider: 'anthropic',
      permissionMode: 'manual',
      sandbox: 'seatbelt',
      contextWindow: 128_000,
    },
    now: 5000,
  });
  return {
    ...base,
    context: {
      ...base.context,
      currentTokens: 12_000,
      utilization: 12_000 / 128_000,
      categories: [{ key: 'system', label: 'System Prompt', tokens: 12_000, share: 1 }],
    },
    usage: {
      ...base.usage,
      totals: {
        ...base.usage.totals,
        inputTokens: 10_000,
        outputTokens: 500,
        totalTokens: 10_500,
        cacheReadTokens: 6_000,
        cacheWriteTokens: 2_000,
        uncachedInputTokens: 2_000,
      },
      cache: {
        ...base.usage.cache,
        hitRatio: 0.6,
        cacheBreaks: diffs.some((d) => d.kind === 'tools_changed') ? { tools_loaded: 1 } : {},
        diffs,
      },
    },
  };
};

const setupServer = async (context: TestContext, answer: (url: string) => { status: number; body: unknown }) => {
  const home = withTempDir(context, { asHome: true });
  const paths: MomongaPaths = momongaPaths(home, process.platform, process.env);
  await ensureMomongaDirs(paths);
  const project = withTempDir(context);
  const supervisor = await startFakeSupervisor({ paths, version: VERSION });
  const seen: string[] = [];
  const server = http.createServer((request, response) => {
    seen.push(`${request.method ?? ''} ${request.url ?? ''}`);
    const reply = answer(request.url ?? '');
    response.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve) => server.listen(firstGeneration(paths).sockets.runtime, resolve));
  registerCleanup(context, async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await supervisor.stop();
  });
  const out: string[] = [];
  const ports = {
    version: VERSION,
    env: { PATH: '/usr/bin' },
    home,
    cwd: project,
    clock: virtualClock(),
    endpointScope: testEndpointScope,
    self: { kind: 'script', execPath: '/opt/node', script: '/opt/momonga/main.js' },
    spawnDetached: () => {
      throw new Error('the daemon is already running');
    },
    stdout: { write: (text: string) => void out.push(text) },
    stderr: { write: () => undefined },
    interrupt: new AbortController().signal,
    personCapability: async (targetHome: string) => (targetHome === paths.home ? FAKE_PERSON_CAPABILITY : `no capability for ${targetHome}`),
  } as unknown as CliPorts;
  return { paths, ports: terminalPorts(ports), project, seen, out };
};

describe('momonga inspect formatters and command', () => {
  it('formats all five cacheDiff kinds cleanly for --cache-diff and summary', () => {
    const empty = sampleSnapshot('sess-empty', []);
    expect(formatInspectorCacheDiffReport(empty)).toContain('No cache breaks recorded (0 requests)');

    const diffs: InspectorRequestCacheDiff[] = [
      {
        requestId: 'r1:1:1',
        runId: 'r1',
        step: 1,
        attempt: 1,
        previousRequestId: null,
        kind: 'warmup',
        causes: [],
        preservedItems: 0,
        previousTotalItems: 0,
        currentTotalItems: 2,
        currentToolCount: 3,
        preservedEstimatedTokens: 0,
        invalidatedEstimatedTokens: 0,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 1000,
        uncachedInputTokens: 0,
      },
      {
        requestId: 'r1:2:1',
        runId: 'r1',
        step: 2,
        attempt: 1,
        previousRequestId: 'r1:1:1',
        kind: 'preserved',
        causes: [],
        preservedItems: 2,
        previousTotalItems: 2,
        currentTotalItems: 4,
        currentToolCount: 3,
        preservedEstimatedTokens: 900,
        invalidatedEstimatedTokens: 0,
        cachedInputTokens: 900,
        cacheWriteInputTokens: 300,
        uncachedInputTokens: 0,
      },
      {
        requestId: 'r1:3:1',
        runId: 'r1',
        step: 3,
        attempt: 1,
        previousRequestId: 'r1:2:1',
        kind: 'tools_changed',
        causes: ['tools_loaded'],
        preservedItems: 0,
        previousTotalItems: 4,
        currentTotalItems: 4,
        currentToolCount: 4,
        preservedEstimatedTokens: 0,
        invalidatedEstimatedTokens: 1200,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 1500,
        uncachedInputTokens: 0,
        toolDiff: { added: ['Grep'], removed: [], modified: [] },
      },
      {
        requestId: 'r1:4:1',
        runId: 'r1',
        step: 4,
        attempt: 1,
        previousRequestId: 'r1:3:1',
        kind: 'item_changed',
        causes: ['eviction'],
        preservedItems: 2,
        previousTotalItems: 4,
        currentTotalItems: 4,
        currentToolCount: 4,
        preservedEstimatedTokens: 600,
        invalidatedEstimatedTokens: 700,
        cachedInputTokens: null,
        cacheWriteInputTokens: null,
        uncachedInputTokens: null,
        itemDiff: {
          index: 2,
          previousLabel: 'function_call_output:c1',
          currentLabel: 'function_call_output:c1',
          previousToolName: 'Read',
          currentToolName: 'Read',
          previousPreview: 'full file body',
          currentPreview: '[omitted]',
        },
      },
      {
        requestId: 'r1:5:1',
        runId: 'r1',
        step: 5,
        attempt: 1,
        previousRequestId: 'r1:4:1',
        kind: 'unavailable',
        causes: [],
        preservedItems: 0,
        previousTotalItems: 4,
        currentTotalItems: 0,
        currentToolCount: 0,
        preservedEstimatedTokens: 0,
        invalidatedEstimatedTokens: 0,
        cachedInputTokens: null,
        cacheWriteInputTokens: null,
        uncachedInputTokens: null,
      },
    ];

    const snap = sampleSnapshot('sess-rich', diffs);
    const cacheReport = formatInspectorCacheDiffReport(snap);
    expect(cacheReport).toContain('--- warmup request (no previous request; 2 items, 3 tools) ---');
    expect(cacheReport).toContain('--- cached prefix: preserved 2/2 items (~900 tok) ---');
    expect(cacheReport).toContain('--- DIVERGED AT TOOLS (before item #0) ---');
    expect(cacheReport).toContain('Added    : Grep');
    expect(cacheReport).toContain('--- DIVERGED AT item #2 (function_call_output:c1 -> function_call_output:c1) ---');
    expect(cacheReport).toContain('Tool     : Read');
    expect(cacheReport).toContain('Cache    : read=not reported');
    expect(cacheReport).toContain('Wire boundary unavailable (request body not recorded)');

    const summary = formatInspectorSummary(snap);
    expect(summary).toContain('Session : sess-rich');
    expect(summary).toContain('Cache diffs (5):');
    expect(summary).toContain('[BREAK] tools (+Grep)');
    expect(summary).toContain('[BREAK] item #2 (function_call_output:c1, tool=Read)');

    const changedToolSnap = sampleSnapshot('sess-diff-tool', [
      {
        ...diffs[3]!,
        itemDiff: {
          index: 2,
          previousLabel: 'function_call_output:c1',
          currentLabel: 'function_call_output:c2',
          previousToolName: 'Read',
          currentToolName: 'Bash',
          previousPreview: 'prev',
          currentPreview: 'curr',
        },
      },
    ]);
    expect(formatInspectorCacheDiffReport(changedToolSnap)).toContain('Tool     : Read -> Bash');
    expect(formatInspectorSummary(changedToolSnap)).toContain('[BREAK] item #2 (function_call_output:c1, tool=Read->Bash)');
  });

  it('resolves latest session of cwd and supports default, --cache-diff, --json, explicit sessionId, and missing-session error', async (context) => {
    const snap = sampleSnapshot('sess-latest', [
      {
        requestId: 'run-sess-latest:1:1',
        runId: 'run-sess-latest',
        step: 1,
        attempt: 1,
        previousRequestId: null,
        kind: 'warmup',
        causes: [],
        preservedItems: 0,
        previousTotalItems: 0,
        currentTotalItems: 2,
        currentToolCount: 1,
        preservedEstimatedTokens: 0,
        invalidatedEstimatedTokens: 0,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 500,
        uncachedInputTokens: 0,
      },
    ]);
    const { paths, ports, project, out } = await setupServer(context, (url) => {
      if (url.startsWith('/v1/sessions?')) {
        return {
          status: 200,
          body: {
            sessions: [
              sessionViewOf('sess-old', project, { latestRunAt: 1000 }),
              sessionViewOf('sess-latest', project, { latestRunAt: 3000 }),
            ],
            next: null,
          },
        };
      }
      if (url === '/v1/sessions/sess-latest/inspector' || url === '/v1/sessions/sess-explicit/inspector') {
        const id = url.includes('sess-explicit') ? 'sess-explicit' : 'sess-latest';
        return { status: 200, body: { ...snap, session: { ...snap.session, id } } };
      }
      return { status: 404, body: { error: { code: 'not_found', message: 'not found' } } };
    });

    expect(await inspectSession(ports, paths, undefined, { cacheDiff: false, json: false })).toBe(0);
    expect(out.join('')).toContain('Session : sess-latest');

    out.length = 0;
    expect(await inspectSession(ports, paths, 'sess-explicit', { cacheDiff: true, json: false })).toBe(0);
    expect(out.join('')).toContain('Session: sess-explicit');
    expect(out.join('')).toContain('--- warmup request');

    out.length = 0;
    expect(await inspectSession(ports, paths, undefined, { cacheDiff: false, json: true })).toBe(0);
    expect(JSON.parse(out.join('')).session.id).toBe('sess-latest');

    const emptyServer = await setupServer(context, () => ({ status: 200, body: { sessions: [], next: null } }));
    await expect(inspectSession(emptyServer.ports, emptyServer.paths, undefined, { cacheDiff: false, json: false })).rejects.toBeInstanceOf(NoSessionFound);
  });
});
