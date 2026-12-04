import { describe, expect, it } from 'vitest';
import type { FunctionTool, InputItem, InspectorRequestEntry, RunEvent } from '@momonga/protocol';
import { computeRequestCacheDiffs } from '../../src/service/cache-diff.ts';

const redactSecret = (text: string): string => text.replace(/SECRET_TOKEN_XYZ/g, '[REDACTED]');

const makeTool = (name: string, description = 'desc'): FunctionTool => ({
  type: 'function',
  name,
  description,
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  strict: true,
});

const requestedEvent = (
  seq: number,
  step: number,
  attempt: number,
  body: unknown,
  causes?: readonly ('compaction' | 'eviction' | 'governing_changed' | 'instructions_replaced' | 'tools_loaded')[],
): RunEvent => ({
  id: seq,
  sessionId: 'sess-1',
  runId: 'run-1',
  seq,
  leaseToken: 1,
  createdAt: 1000 + seq * 10,
  type: 'model.requested',
  step,
  attempt,
  digest: `d-${seq}`,
  body,
  ...(causes === undefined ? {} : { prefix: { preservedItems: 0, toolsChanged: false, causes: [...causes] } }),
});

const requestEntry = (step: number, attempt: number, overrides: Partial<InspectorRequestEntry> = {}): InspectorRequestEntry => ({
  id: `run-1:${step}:${attempt}`,
  runId: 'run-1',
  step,
  attempt,
  purpose: 'run',
  model: 'test-model',
  provider: 'fake',
  startedAt: 1000,
  endedAt: 1100,
  latencyMs: 100,
  firstEventMs: 20,
  inputTokens: 1000,
  outputTokens: 100,
  cachedInputTokens: 600,
  cacheWriteInputTokens: 100,
  reasoningTokens: 0,
  costUsd: 0.01,
  costEstimated: false,
  status: 'completed',
  ...overrides,
});

describe('computeRequestCacheDiffs', () => {
  it('returns an empty array when there are no model.requested events', () => {
    expect(computeRequestCacheDiffs([], [], redactSecret)).toEqual([]);
  });

  it('classifies warmup, preserved prefix, tool additions/removals/modifications/reordering, item divergence with redaction & truncation, and missing body', () => {
    const sys: InputItem = { type: 'message', role: 'system', content: 'System instructions' };
    const usr1: InputItem = { type: 'message', role: 'user', content: 'First prompt' };
    const call1: InputItem = { type: 'function_call', call_id: 'c1', name: 'Read', arguments: '{"path":"a.ts"}' };
    const out1: InputItem = { type: 'function_call_output', call_id: 'c1', output: 'file contents' };
    const longText = `prefix ${'x'.repeat(220)} SECRET_TOKEN_XYZ`;

    const toolsBase = [makeTool('Read'), makeTool('Edit')];
    const toolsAdded = [makeTool('Read'), makeTool('Edit', 'updated'), makeTool('Bash')];
    const toolsReordered = [...toolsAdded].reverse();

    const events: RunEvent[] = [
      // 1: warmup
      requestedEvent(1, 1, 1, { input: [sys, usr1], tools: toolsBase }),
      // 2: preserved (prefix 0..1 kept, call+output appended)
      requestedEvent(2, 2, 1, { input: [sys, usr1, call1, out1], tools: toolsBase }),
      // 3: item_changed at index 2 (SECRET_TOKEN_XYZ replaced and truncated)
      requestedEvent(
        3,
        3,
        1,
        {
          input: [
            sys,
            usr1,
            { type: 'function_call', call_id: 'c1', name: 'Read', arguments: `{"path":"SECRET_TOKEN_XYZ"}` },
            { type: 'function_call_output', call_id: 'c1', output: longText },
          ],
          tools: toolsBase,
        },
        ['eviction'],
      ),
      // 4: tools_changed (Edit modified, Bash added)
      requestedEvent(4, 4, 1, { input: [sys, usr1], tools: toolsAdded }, ['tools_loaded']),
      // 5: tools reordered (still tools_changed, reported as order changed)
      requestedEvent(5, 5, 1, { input: [sys, usr1], tools: toolsReordered }),
      // 6: legacy missing body -> unavailable
      requestedEvent(6, 6, 1, {}),
      // 7: string input after unavailable -> starts warmup again
      requestedEvent(7, 7, 1, { input: 'string prompt only' }),
    ];

    const entries: InspectorRequestEntry[] = [
      requestEntry(1, 1, { inputTokens: 200, cachedInputTokens: 0, cacheWriteInputTokens: 200 }),
      requestEntry(2, 1, { inputTokens: 500, cachedInputTokens: 400, cacheWriteInputTokens: 50 }),
      requestEntry(3, 1, { inputTokens: 600, cachedInputTokens: null, cacheWriteInputTokens: null }),
    ];

    const diffs = computeRequestCacheDiffs(events, entries, redactSecret);
    expect(diffs).toHaveLength(7);

    expect(diffs[0]).toMatchObject({
      requestId: 'run-1:1:1',
      kind: 'warmup',
      previousRequestId: null,
      preservedItems: 0,
      currentTotalItems: 2,
      currentToolCount: 2,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 200,
      uncachedInputTokens: 0,
    });

    expect(diffs[1]).toMatchObject({
      requestId: 'run-1:2:1',
      kind: 'preserved',
      previousRequestId: 'run-1:1:1',
      preservedItems: 2,
      previousTotalItems: 2,
      currentTotalItems: 4,
      invalidatedEstimatedTokens: 0,
      cachedInputTokens: 400,
      cacheWriteInputTokens: 50,
      uncachedInputTokens: 50,
    });
    expect(diffs[1]!.preservedEstimatedTokens).toBeGreaterThan(0);

    expect(diffs[2]).toMatchObject({
      requestId: 'run-1:3:1',
      kind: 'item_changed',
      causes: ['eviction'],
      preservedItems: 2,
      cachedInputTokens: null,
      itemDiff: {
        index: 2,
        previousLabel: 'function_call:Read',
        currentLabel: 'function_call:Read',
        previousToolName: 'Read',
        currentToolName: 'Read',
        previousPreview: 'Read({"path":"a.ts"})',
        currentPreview: 'Read({"path":"[REDACTED]"})',
      },
    });
    expect(diffs[2]!.invalidatedEstimatedTokens).toBeGreaterThan(0);

    expect(diffs[3]).toMatchObject({
      requestId: 'run-1:4:1',
      kind: 'tools_changed',
      causes: ['tools_loaded'],
      preservedItems: 0,
      toolDiff: { added: ['Bash'], removed: [], modified: ['Edit'] },
    });
    expect(diffs[3]!.invalidatedEstimatedTokens).toBeGreaterThan(0);

    // Step 5 has no prefix causes on the event -> falls back to unexplained
    expect(diffs[4]).toMatchObject({
      requestId: 'run-1:5:1',
      kind: 'tools_changed',
      causes: ['unexplained'],
      toolDiff: { added: [], removed: [], modified: ['(tool order changed)'] },
    });

    expect(diffs[5]).toMatchObject({
      requestId: 'run-1:6:1',
      kind: 'unavailable',
      previousRequestId: 'run-1:5:1',
    });

    expect(diffs[6]).toMatchObject({
      requestId: 'run-1:7:1',
      kind: 'warmup',
      previousRequestId: null,
      currentTotalItems: 1,
      currentToolCount: 0,
    });
  });

  it('truncates long preview text cleanly and redacts secrets', () => {
    const longPrev = `before ${'a'.repeat(300)} SECRET_TOKEN_XYZ`;
    const longCurr = `after ${'b'.repeat(300)} SECRET_TOKEN_XYZ`;
    const diffs = computeRequestCacheDiffs(
      [
        requestedEvent(1, 1, 1, { input: [{ type: 'message', role: 'user', content: longPrev }], tools: [] }),
        requestedEvent(2, 2, 1, { input: [{ type: 'message', role: 'user', content: longCurr }], tools: [] }),
      ],
      [],
      redactSecret,
    );
    expect(diffs[1]!.kind).toBe('item_changed');
    expect(diffs[1]!.causes).toEqual(['unexplained']);
    expect(diffs[1]!.itemDiff!.previousPreview!.length).toBeLessThanOrEqual(140);
    expect(diffs[1]!.itemDiff!.currentPreview!.length).toBeLessThanOrEqual(140);
    expect(diffs[1]!.itemDiff!.previousPreview).toMatch(/…$/);
    expect(diffs[1]!.itemDiff!.previousPreview).not.toContain('SECRET_TOKEN_XYZ');
    expect(diffs[1]!.itemDiff!.previousToolName).toBeUndefined();
    expect(diffs[1]!.itemDiff!.currentToolName).toBeUndefined();
  });

  it('populates previousToolName and currentToolName for function_call_output divergence from same-request calls or fallback map while preserving labels', () => {
    const sys: InputItem = { type: 'message', role: 'system', content: 'sys' };
    const callRead: InputItem = { type: 'function_call', call_id: 'c1', name: 'Read', arguments: '{"path":"a.ts"}' };
    const outRead1: InputItem = { type: 'function_call_output', call_id: 'c1', output: 'body-1' };
    const outRead2: InputItem = { type: 'function_call_output', call_id: 'c1', output: 'body-2' };
    const outFallback: InputItem = { type: 'function_call_output', call_id: 'c-compacted', output: 'old' };
    const outOther: InputItem = { type: 'function_call_output', call_id: 'c-bash-SECRET_TOKEN_XYZ', output: 'new' };

    const diffs = computeRequestCacheDiffs(
      [
        requestedEvent(1, 1, 1, { input: [sys, callRead, outRead1], tools: [] }),
        requestedEvent(2, 2, 1, { input: [sys, callRead, outRead2], tools: [] }, ['eviction']),
        requestedEvent(3, 3, 1, { input: [sys, outFallback], tools: [] }),
        requestedEvent(4, 4, 1, { input: [sys, outOther], tools: [] }),
      ],
      [],
      redactSecret,
      new Map([
        ['c-compacted', 'Grep'],
        ['c-bash-SECRET_TOKEN_XYZ', 'Bash-SECRET_TOKEN_XYZ'],
      ]),
    );

    expect(diffs[1]!.itemDiff).toMatchObject({
      index: 2,
      previousLabel: 'function_call_output:c1',
      currentLabel: 'function_call_output:c1',
      previousToolName: 'Read',
      currentToolName: 'Read',
    });

    expect(diffs[3]!.itemDiff).toMatchObject({
      index: 1,
      previousLabel: 'function_call_output:c-compacted',
      currentLabel: 'function_call_output:c-bash-[REDACTED]',
      previousToolName: 'Grep',
      currentToolName: 'Bash-[REDACTED]',
    });
  });
});
