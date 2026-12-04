import { describe, expect, it, vi } from 'vitest';
import { render } from 'ink-testing-library';
import { emptyInspectorSnapshot } from '@momonga/protocol';
import type { InspectorRequestCacheDiff, InspectorSnapshot, InspectorTab, MemoryView } from '@momonga/protocol';
import { DEFAULT_KEY_TABLE } from '../../src/tui/keys/table.ts';
import { INITIAL_INSPECTOR_UI_STATE } from '../../src/tui/inspector/state.ts';
import type { InspectorUiState } from '../../src/tui/inspector/state.ts';
import { InspectorView } from '../../src/tui/inspector/view.tsx';
import { truncateText } from '../../src/tui/inspector/format.ts';
import { inspectorFooterHints } from '../../src/tui/inspector/view.tsx';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame } from '../ink-helpers.ts';
import { start, type } from '../tui-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const READY = '◇ manual';
const CLOSED = (text: string): boolean => !text.includes('AGENT INSPECTOR') && text.includes(READY);

const memView = (fields: Partial<MemoryView> & { id: string; text: string }): MemoryView => ({
  scope: 'user',
  origin: 'trusted',
  project: null,
  source: { kind: 'command', at: 500 },
  createdAt: 500,
  keptAt: 500,
  kind: 'fact',
  state: 'active',
  duplicateOf: null,
  supersedes: [],
  supersededBy: [],
  retiredAt: null,
  evidence: [],
  contributedAt: null,
  keptByClassifier: null,
  status: 'verified',
  ...fields,
});

const heavySnapshot = (): InspectorSnapshot => {
  const base = emptyInspectorSnapshot({
    session: {
      id: 'sess-heavy',
      cwd: '/repo',
      model: 'ollama/qwen3.5:4b',
      provider: 'ollama',
      permissionMode: 'manual',
      sandbox: 'seatbelt',
      contextWindow: 128000,
    },
    now: 2000,
  });

  const diffs: InspectorRequestCacheDiff[] = Array.from({ length: 42 }, (_, i) => {
    const step = i + 1;
    if (i === 0) {
      return {
        requestId: `run-1:${step}:1`,
        runId: 'run-1',
        step,
        attempt: 1,
        previousRequestId: null,
        kind: 'warmup',
        causes: [],
        preservedItems: 0,
        previousTotalItems: 0,
        currentTotalItems: 11,
        currentToolCount: 8,
        preservedEstimatedTokens: 0,
        invalidatedEstimatedTokens: 0,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 0,
        uncachedInputTokens: 5289,
      };
    }
    if (step === 25) {
      return {
        requestId: `run-1:${step}:1`,
        runId: 'run-1',
        step,
        attempt: 1,
        previousRequestId: `run-1:${step - 1}:1`,
        kind: 'tools_changed',
        causes: ['unexplained'],
        preservedItems: 23,
        previousTotalItems: 24,
        currentTotalItems: 25,
        currentToolCount: 7,
        preservedEstimatedTokens: 5000,
        invalidatedEstimatedTokens: 7131,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 0,
        uncachedInputTokens: 5300,
        toolDiff: { added: [], removed: ['SendMessage'], modified: ['LoadTools'] },
      };
    }
    return {
      requestId: `run-1:${step}:1`,
      runId: 'run-1',
      step,
      attempt: 1,
      previousRequestId: `run-1:${step - 1}:1`,
      kind: 'preserved',
      causes: [],
      preservedItems: 10 + step,
      previousTotalItems: 10 + step,
      currentTotalItems: 11 + step,
      currentToolCount: 8,
      preservedEstimatedTokens: 5000 + step * 150,
      invalidatedEstimatedTokens: 0,
      cachedInputTokens: 5000 + step * 80,
      cacheWriteInputTokens: 0,
      uncachedInputTokens: 40 + (step % 7) * 10,
    };
  });

  const requests = diffs.map((diff, i) => ({
    id: diff.requestId,
    runId: 'run-1',
    step: diff.step,
    attempt: diff.attempt,
    purpose: 'main' as const,
    model: 'ollama/qwen3.5:4b',
    provider: 'ollama',
    startedAt: 1000 + i * 1000,
    endedAt: 1500 + i * 1000,
    latencyMs: 1200 + (i % 5) * 300,
    firstEventMs: 150,
    inputTokens: 5000 + i * 120,
    outputTokens: 100 + i * 10,
    cachedInputTokens: diff.cachedInputTokens ?? 0,
    cacheWriteInputTokens: diff.cacheWriteInputTokens ?? 0,
    reasoningTokens: null,
    costUsd: 0,
    costEstimated: false,
    status: 'completed' as const,
    cacheDiff: diff,
  }));

  return {
    ...base,
    agent: { ...base.agent, runId: 'run-1', status: 'RUNNING', phase: 'step 42', step: 42, updatedAt: 2000 },
    meta: { ...base.meta, liveConnected: true, droppedEvents: 1645 },
    context: {
      ...base.context,
      currentTokens: 64000,
      utilization: 0.5,
      categories: [
        { key: 'system', label: 'System Prompt', tokens: 2000, share: 0.03 },
        { key: 'memories', label: 'Retrieved Memories', tokens: 1200, share: 0.02 },
        { key: 'history.toolOutputs', label: 'Tool Results', tokens: 40800, share: 0.64 },
        { key: 'history.user', label: 'User Messages', tokens: 20000, share: 0.31 },
      ],
      items: Array.from({ length: 40 }, (_, i) => ({
        id: `ctx-item-${i}`,
        category: i % 2 === 0 ? 'history.toolOutputs' : 'history.user',
        label: `item #${i + 1} with a moderately long descriptive label`,
        tokens: 1000 + i * 50,
        share: 0.02,
        seq: i + 1,
        source: i % 2 === 0 ? `tool:call-${i}` : 'user',
        cached: 'dynamic' as const,
        preview: `Preview text for item ${i + 1} `.repeat(4),
        ...(i % 2 === 0 ? { callId: `call-${i}` } : {}),
        excludable: i % 2 === 0,
        evicted: false,
      })),
      compactions: Array.from({ length: 25 }, (_, i) => ({
        id: `comp-${i}`,
        seq: i + 1,
        reason: 'auto' as const,
        source: 'model' as const,
        tokensBefore: 90000,
        tokensAfter: 30000,
        savedTokens: 60000,
        ratio: 60000 / 90000,
        durationMs: 1400,
        replacedThroughSeq: (i + 1) * 4,
        summaryPreview: `Preserved design decision #${i + 1} `.repeat(3),
        preservedInfo: ['src/auth.ts'],
        rejected: false,
        createdAt: 1000 + i * 100,
        costUsd: 0.012,
      })),
      suggestions: [{ id: 'sug-1', message: 'Consider compacting old tool outputs.', action: 'compact' as const }],
    },
    memory: {
      active: Array.from({ length: 30 }, (_, i) => ({
        id: `mem-${i}`,
        kind: 'fact' as const,
        scope: 'user' as const,
        origin: 'trusted' as const,
        state: 'active' as const,
        status: 'verified' as const,
        summary: `Active memory #${i + 1} about repository architecture`,
        text: `Active memory #${i + 1} full text`,
        tokens: 120,
        createdAt: 500,
        keptAt: 500,
        contributedAt: 900,
        evidence: { files: ['src/auth.ts'], checks: 0 },
        adoptionReason: 'query_match',
        pinned: i === 0,
        excluded: false,
      })),
      retrievalTrace: {
        query: 'architecture',
        terms: ['architecture'],
        executedAt: 900,
        latencyMs: 5,
        budgetTokens: 4000,
        usedTokens: 600,
        matchCapped: false,
        touchedCap: null,
        moreAvailable: false,
        candidateCount: 30,
        selectedCount: 10,
        candidates: Array.from({ length: 30 }, (_, i) => ({
          id: `mem-${i}`,
          summary: `Candidate memory #${i + 1} about repository architecture`,
          kind: 'fact' as const,
          status: 'verified' as const,
          matched: true,
          tier: 1 as const,
          rank: i + 1,
          tokens: 120,
          decision: i < 10 ? ('included' as const) : ('excluded' as const),
          reason: i < 10 ? 'query_match' : 'budget_full',
          pinned: false,
          sessionExcluded: false,
        })),
      },
      lifecycle: Array.from({ length: 30 }, (_, i) => ({
        id: `ev-${i}`,
        at: 1000 + i * 50,
        kind: 'recalled' as const,
        memoryId: `mem-${i}`,
        summary: `Recalled memory #${i + 1}`,
        detail: 'Matched query',
      })),
      sessionControls: { excludedIds: [], pinnedIds: ['mem-0'] },
      allMemories: Array.from({ length: 35 }, (_, i) => memView({ id: `mem-${i}`, text: `Stored memory #${i + 1} with long description text` })),
    },
    usage: {
      totals: {
        inputTokens: 125000,
        outputTokens: 10230,
        totalTokens: 135230,
        cachedInputTokens: 78651,
        cacheReadTokens: 78651,
        cacheWriteTokens: 0,
        uncachedInputTokens: 46349,
        reasoningTokens: 0,
      },
      cache: {
        hitRatio: 0.602,
        cacheReadNotReportedCalls: 0,
        inconsistentUsageCalls: 0,
        cacheBreaks: { claim: 4 },
        cacheMissCauses: { unexplained: 4 },
        estimatedSavingsUsd: null,
        savingsBasis: 'unavailable',
        diffs,
      },
      cost: {
        totalUsd: 0,
        isEstimated: false,
        unpricedCalls: 4,
        unpricedReasons: ['local model pricing unavailable'],
        compactionCostUsd: 0,
        byModel: Array.from({ length: 20 }, (_, i) => ({
          model: `model-${i + 1}`,
          provider: 'ollama',
          calls: i + 1,
          inputTokens: 5000,
          outputTokens: 400,
          cachedInputTokens: 2000,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          costUsd: 0,
          costEstimated: false,
          unpricedCalls: 1,
        })),
        byPurpose: [{ purpose: 'main', calls: 42, inputTokens: 125000, outputTokens: 10230, costUsd: 0 }],
      },
      requests,
    },
    execution: {
      toolCalls: Array.from({ length: 40 }, (_, i) => ({
        callId: `call-${i}`,
        runId: 'run-1',
        step: i + 1,
        name: 'Grep',
        title: 'Grep',
        kind: 'search' as const,
        status: 'completed' as const,
        startedAt: 1000 + i * 100,
        endedAt: 1050 + i * 100,
        durationMs: 50,
        argsSummary: `{"pattern":"query-${i}"}`,
        outputSummary: 'ok',
        outputBytes: 128,
        truncated: false,
        permission: { basis: 'default' as const, decision: 'allow' as const },
        sandbox: 'seatbelt',
      })),
      toolSummary: { total: 40, succeeded: 40, failed: 0, running: 0, awaitingApproval: 0, denied: 0 },
      completionConditions: Array.from({ length: 20 }, (_, i) => ({
        id: `cond-${i}`,
        command: `npm run check-${i + 1}`,
        state: 'passed' as const,
        rounds: 1,
        exitCode: 0,
        durationMs: 320,
      })),
      requirements: ['All tests pass', 'No lint errors'],
      plan: Array.from({ length: 25 }, (_, i) => ({
        content: `Plan step #${i + 1} with details`,
        priority: 'high' as const,
        status: i === 0 ? ('in_progress' as const) : ('pending' as const),
      })),
    },
  };
};

const renderInspectorFrame = (
  snapshot: InspectorSnapshot,
  uiOverrides: Partial<InspectorUiState>,
  size: { columns: number; rows: number },
  fullscreen = true,
): string => {
  const ui: InspectorUiState = { ...INITIAL_INSPECTOR_UI_STATE, open: true, ...uiOverrides };
  const { lastFrame, unmount } = render(
    <InspectorView
      snapshot={snapshot}
      ui={ui}
      keys={DEFAULT_KEY_TABLE}
      columns={size.columns}
      rows={size.rows}
      fullscreen={fullscreen}
    />,
  );
  const frame = lastFrame() ?? '';
  unmount();
  return frame;
};

const assertCleanChromeAndBounds = (
  frame: string,
  size: { columns: number; rows: number },
  expected: { tabMarker: string; sectionMarker?: string; detail?: boolean; ui: InspectorUiState },
) => {
  const lines = frame.split('\n');
  const innerWidth = Math.max(1, size.columns - 4);
  expect(lines.length).toBeLessThanOrEqual(size.rows);
  for (const line of lines) {
    expect(line.length).toBeLessThanOrEqual(size.columns);
  }

  const topIdx = lines.findIndex((l) => l.startsWith('╭'));
  const titleIdx = lines.findIndex((l) => l.includes('MOMONGACODE / AGENT INSPECTOR'));
  const tabIdx = lines.findIndex((l) => l.includes(expected.tabMarker));
  const dividerIdx = lines.findIndex((l) => l.startsWith('│ ─'));
  const footerIdx = lines.length - 2;
  const bottomIdx = lines.findIndex((l) => l.startsWith('╰'));

  expect(topIdx).toBe(0);
  expect(titleIdx).toBe(1);
  expect(tabIdx).toBe(2);
  expect(dividerIdx).toBe(3);
  expect(footerIdx).toBeGreaterThan(dividerIdx);
  expect(lines[footerIdx]).toContain(truncateText(inspectorFooterHints(DEFAULT_KEY_TABLE, expected.ui), innerWidth));
  expect(bottomIdx).toBe(footerIdx + 1);

  if (expected.detail) {
    const detailIdx = lines.findIndex((l) => l.includes('DETAIL VIEW'));
    expect(detailIdx).toBeGreaterThan(dividerIdx);
    expect(detailIdx).toBeLessThan(footerIdx);
  } else if (expected.sectionMarker !== undefined && size.rows >= 9) {
    const sectionIdx = lines.findIndex((l) => l.includes('Section:'));
    expect(sectionIdx).toBeGreaterThan(dividerIdx);
    expect(sectionIdx).toBeLessThan(footerIdx);
    expect(lines[sectionIdx]).toContain(expected.sectionMarker);
    // Ensure the section row was never merged with body lines.
    expect(lines[sectionIdx]).not.toContain('Cache hit ratio');
    expect(lines[sectionIdx]).not.toContain('completed');
    expect(lines[sectionIdx]).not.toContain('Explorer (');
  }
};

describe('Agent Inspector layout across all tabs, subviews, and terminal sizes', () => {
  it('reproduces Usage > cache and Usage > requests in full app without collapsing tabBar or Section bar', async () => {
    const started = await start({ inspectorSnapshot: heavySnapshot() }, {}, { columns: 84, rows: 34 });
    await untilFrame(started.app, READY);

    await type(started.app, '/inspect usage', '/inspect usage');
    started.app.stdin.write(KEYS.enter);
    await untilFrame(started.app, '[4:Usage]');

    // Enter section bar -> move to cache (40+ diffs)
    started.app.stdin.write(KEYS.down);
    await untilFrame(started.app, '> Section: [tokens]');
    started.app.stdin.write(KEYS.right);
    const cacheFrame = await untilFrame(started.app, 'Prompt-cache prefix diffs');

    const cacheLines = cacheFrame.split('\n');
    expect(cacheLines.some((l) => l.includes('[4:Usage]') && !l.includes('────'))).toBe(true);
    expect(cacheLines.some((l) => l.includes('> Section: tokens  [cache]  cost  requests') && !l.includes('Cache hit ratio'))).toBe(true);
    const ratioLine = cacheLines.find((l) => l.includes('Cache hit ratio'));
    expect(ratioLine).toBeDefined();
    expect(ratioLine).not.toContain(']  cost  requests');
    expect(cacheFrame).toContain('[esc] Close');

    // Move to requests (42 requests)
    started.app.stdin.write(KEYS.right);
    await untilFrame(started.app, '[cost]');
    started.app.stdin.write(KEYS.right);
    const reqFrame = await untilFrame(started.app, '> Section: tokens  cache  cost  [requests]');

    const reqLines = reqFrame.split('\n');
    expect(reqLines.some((l) => l.includes('[4:Usage]') && !l.includes('────'))).toBe(true);
    expect(reqLines.some((l) => l.includes('> Section: tokens  cache  cost  [requests]') && !l.includes('completed'))).toBe(true);
    const firstReqLine = reqLines.find((l) => l.includes('s42.1 completed'));
    expect(firstReqLine).toBeDefined();
    expect(firstReqLine).not.toContain('st: $0.000');
    expect(reqFrame).toContain('[esc] Close');

    // Scroll down repeatedly inside Usage > requests; headers and footer remain intact.
    started.app.stdin.write(KEYS.down);
    await untilFrame(started.app, '> s42.1');
    for (let i = 0; i < 20; i += 1) started.app.stdin.write(KEYS.down);
    const scrolled = await untilFrame(started.app, '> s22.1');
    const scrolledLines = scrolled.split('\n');
    expect(scrolledLines.some((l) => l.includes('[4:Usage]'))).toBe(true);
    expect(scrolledLines.some((l) => l.includes('Section: tokens  cache  cost  [requests]'))).toBe(true);
    expect(scrolled).toContain('[esc] Close');

    started.app.stdin.write(KEYS.escape);
    await untilFrame(started.app, CLOSED);
  });

  it('keeps inspector chrome intact when an overlay opens on an empty session', async () => {
    const started = await start({ inspectorSnapshot: heavySnapshot() }, {}, { columns: 84, rows: 30 });
    await untilFrame(started.app, READY);

    await type(started.app, '/inspect memory', '/inspect memory');
    started.app.stdin.write(KEYS.enter);
    await untilFrame(started.app, '[3:Memory]');

    // Open memory search overlay while inspector is open on an otherwise empty session.
    started.app.stdin.write('/');
    const withOverlay = await untilFrame(started.app, 'Search long-term memory');
    expect(withOverlay).toContain('MOMONGACODE / AGENT INSPECTOR');
    expect(withOverlay).toContain('[3:Memory]');
    expect(withOverlay).toContain('Section: [active]');

    started.app.stdin.write(KEYS.escape);
    await untilFrame(started.app, (frame) => !frame.includes('Search long-term memory'));
    started.app.stdin.write(KEYS.escape);
    await untilFrame(started.app, CLOSED);
  });

  const viewCases: ReadonlyArray<{
    name: string;
    ui: Partial<InspectorUiState>;
    tabMarker: string;
    sectionMarker?: string;
    detail?: boolean;
  }> = [
    { name: 'overview', ui: { tab: 'overview' }, tabMarker: '[1:Overview]' },
    { name: 'context:breakdown', ui: { tab: 'context', contextSubView: 'breakdown', focus: 'section' }, tabMarker: '[2:Context]', sectionMarker: '[breakdown]' },
    { name: 'context:explorer', ui: { tab: 'context', contextSubView: 'explorer', focus: 'list' }, tabMarker: '[2:Context]', sectionMarker: '[explorer]' },
    { name: 'context:compactions', ui: { tab: 'context', contextSubView: 'compactions', focus: 'list' }, tabMarker: '[2:Context]', sectionMarker: '[compactions]' },
    { name: 'memory:active', ui: { tab: 'memory', memorySubView: 'active', focus: 'list' }, tabMarker: '[3:Memory]', sectionMarker: '[active]' },
    { name: 'memory:trace', ui: { tab: 'memory', memorySubView: 'trace', focus: 'list' }, tabMarker: '[3:Memory]', sectionMarker: '[trace]' },
    { name: 'memory:lifecycle', ui: { tab: 'memory', memorySubView: 'lifecycle', focus: 'list' }, tabMarker: '[3:Memory]', sectionMarker: '[lifecycle]' },
    { name: 'memory:all', ui: { tab: 'memory', memorySubView: 'all', focus: 'list' }, tabMarker: '[3:Memory]', sectionMarker: '[all]' },
    { name: 'usage:tokens', ui: { tab: 'usage', usageSubView: 'tokens', focus: 'section' }, tabMarker: '[4:Usage]', sectionMarker: '[tokens]' },
    { name: 'usage:cache', ui: { tab: 'usage', usageSubView: 'cache', focus: 'list' }, tabMarker: '[4:Usage]', sectionMarker: '[cache]' },
    { name: 'usage:cost', ui: { tab: 'usage', usageSubView: 'cost', focus: 'list' }, tabMarker: '[4:Usage]', sectionMarker: '[cost]' },
    { name: 'usage:requests', ui: { tab: 'usage', usageSubView: 'requests', focus: 'list' }, tabMarker: '[4:Usage]', sectionMarker: '[requests]' },
    { name: 'execution:tools', ui: { tab: 'execution', executionSubView: 'tools', focus: 'list' }, tabMarker: '[5:Execution]', sectionMarker: '[tools]' },
    { name: 'execution:verification', ui: { tab: 'execution', executionSubView: 'verification', focus: 'list' }, tabMarker: '[5:Execution]', sectionMarker: '[verification]' },
    { name: 'execution:plan', ui: { tab: 'execution', executionSubView: 'plan', focus: 'list' }, tabMarker: '[5:Execution]', sectionMarker: '[plan]' },
    { name: 'detail:cache_diff', ui: { tab: 'usage', usageSubView: 'cache', detail: { kind: 'cache_diff', id: 'run-1:25:1' } }, tabMarker: '[4:Usage]', detail: true },
    { name: 'detail:request', ui: { tab: 'usage', usageSubView: 'requests', detail: { kind: 'request', id: 'run-1:42:1' } }, tabMarker: '[4:Usage]', detail: true },
    { name: 'detail:context_item', ui: { tab: 'context', contextSubView: 'explorer', detail: { kind: 'context_item', id: 'ctx-item-0' } }, tabMarker: '[2:Context]', detail: true },
    { name: 'detail:compaction', ui: { tab: 'context', contextSubView: 'compactions', detail: { kind: 'compaction', id: 'comp-0' } }, tabMarker: '[2:Context]', detail: true },
    { name: 'detail:memory', ui: { tab: 'memory', memorySubView: 'active', detail: { kind: 'memory', id: 'mem-0' } }, tabMarker: '[3:Memory]', detail: true },
    { name: 'detail:tool', ui: { tab: 'execution', executionSubView: 'tools', detail: { kind: 'tool', id: 'call-0' } }, tabMarker: '[5:Execution]', detail: true },
  ];

  const sizes = [
    { columns: 120, rows: 38 },
    { columns: 84, rows: 28 },
    { columns: 80, rows: 20 },
    { columns: 84, rows: 10 },
    { columns: 60, rows: 24 },
    { columns: 50, rows: 14 },
  ];

  it.each(sizes)('renders every view cleanly within bounds at $columns x $rows', (size) => {
    const snap = heavySnapshot();
    for (const entry of viewCases) {
      const frame = renderInspectorFrame(snap, entry.ui, size, true);
      const fullUi: InspectorUiState = { ...INITIAL_INSPECTOR_UI_STATE, open: true, ...entry.ui };
      assertCleanChromeAndBounds(frame, size, {
        tabMarker: entry.tabMarker,
        ...(entry.sectionMarker === undefined ? {} : { sectionMarker: entry.sectionMarker }),
        ...(entry.detail === undefined ? {} : { detail: entry.detail }),
        ui: fullUi,
      });
    }
  });

  it('handles empty snapshot and active error/status banners without wrapping or clipping chrome', () => {
    const empty = emptyInspectorSnapshot({ now: 1000 });
    const tabs: readonly { tab: InspectorTab; marker: string; extra: Partial<InspectorUiState> }[] = [
      { tab: 'overview', marker: '[1:Overview]', extra: {} },
      { tab: 'context', marker: '[2:Context]', extra: { contextSubView: 'explorer' } },
      { tab: 'memory', marker: '[3:Memory]', extra: { memorySubView: 'trace' } },
      { tab: 'usage', marker: '[4:Usage]', extra: { usageSubView: 'cache' } },
      { tab: 'execution', marker: '[5:Execution]', extra: { executionSubView: 'verification' } },
    ];
    for (const size of [{ columns: 50, rows: 14 }, { columns: 84, rows: 24 }]) {
      for (const item of tabs) {
        const ui: InspectorUiState = {
          ...INITIAL_INSPECTOR_UI_STATE,
          open: true,
          tab: item.tab,
          ...item.extra,
          error: 'A very long error message that should be truncated cleanly on one line',
          statusMessage: 'A very long status message that should also stay single line',
        };
        const frame = renderInspectorFrame(empty, ui, size, true);
        const lines = frame.split('\n');
        const innerWidth = Math.max(1, size.columns - 4);
        expect(lines.length).toBeLessThanOrEqual(size.rows);
        for (const line of lines) expect(line.length).toBeLessThanOrEqual(size.columns);
        expect(lines[0]?.startsWith('╭')).toBe(true);
        expect(lines[1]).toContain('MOMONGACODE / AGENT INSPECTOR');
        expect(lines[2]).toContain(item.marker);
        expect(lines[3]?.startsWith('│ ─')).toBe(true);
        expect(lines.some((l) => l.includes('Error:'))).toBe(true);
        expect(lines.some((l) => l.includes('status message'))).toBe(true);
        expect(lines.at(-2)).toContain(truncateText(inspectorFooterHints(DEFAULT_KEY_TABLE, ui), innerWidth));
        expect(lines.at(-1)?.startsWith('╰')).toBe(true);
      }
    }
  });
});
