import { describe, expect, it } from 'vitest';
import type { FactoryItem, FactoryStatusSnapshot } from '@momonga/protocol';
import { FACTORY_MANAGE_ACTIONS, FACTORY_MANAGE_TOOL_NAME, createFactoryTools } from '../../src/factory/tools.ts';

const sampleItem = (overrides?: Partial<FactoryItem>): FactoryItem => ({
  id: 'it-1',
  number: 101,
  lane: 'build',
  stage: 'intake',
  subStage: 'queued',
  title: 'Split oversized diff',
  description: 'Keep patches small.',
  category: 'tests',
  cwd: '/tmp/repo',
  worktreeMode: 'isolated',
  occurrences: 1,
  repeatsAfterLive: 0,
  sourceBotRunIds: [],
  verificationPassed: false,
  verificationChecks: [],
  hasConflict: false,
  progressPct: 0,
  retryCount: 0,
  createdAt: '2026-12-31T00:00:00.000Z',
  updatedAt: '2026-12-31T00:00:00.000Z',
  ...overrides,
});

const sampleSnapshot = (): FactoryStatusSnapshot => ({
  config: { autoDispatch: true, maxConcurrent: 3, paused: false, scheduleEnabled: true },
  pausedEffective: false,
  kpis: {
    repeatsPerHour: 2,
    rulesLiveToday: 1,
    shippedToday: 0,
    toApproveCount: 1,
    eligibleBatchApproveCount: 1,
    workingCount: 0,
    intakeCount: 1,
    liveTotal: 1,
  },
  team: [],
  items: [sampleItem()],
  trend: [],
  updatedAt: '2026-12-31T00:00:00.000Z',
});

const stubPort = () => ({
  status: () => sampleSnapshot(),
  listItems: (filter?: { lane?: string; stage?: string }) =>
    [sampleItem()].filter((it) => (!filter?.lane || it.lane === filter.lane) && (!filter?.stage || it.stage === filter.stage)),
  getItem: (idOrNumber: string) => (idOrNumber === '101' || idOrNumber === 'it-1' ? sampleItem() : undefined),
  createItem: async (req: Record<string, unknown>) => ({
    item: sampleItem({ lane: req['lane'] as 'build' | 'improve', title: String(req['title']) }),
    dryRun: req['dryRun'] === true,
    message: req['dryRun'] === true ? 'dry run ok' : 'created',
  }),
  dispatchItem: async (_id: string, req: Record<string, unknown>) => ({
    item: sampleItem({ stage: req['dryRun'] === true ? 'intake' : 'working' }),
    dryRun: req['dryRun'] === true,
    message: req['dryRun'] === true ? 'would dispatch' : 'dispatched',
  }),
});

describe('FactoryManage tool', () => {
  it('is optional, deferred by default, write side-effect, planModePerCall, harness output, with concise descriptions', () => {
    const [tool] = createFactoryTools({ port: stubPort(), currentCwd: '/tmp/repo' });
    expect(tool?.name).toBe(FACTORY_MANAGE_TOOL_NAME);
    expect(tool?.tier).toBe('optional');
    expect(tool?.deferByDefault).toBe(true);
    expect(tool?.sideEffect).toBe('write');
    expect(tool?.planModePerCall).toBe(true);
    expect(tool?.output).toBe('harness');
    expect(tool?.conciseDescription).toBeTruthy();
    expect(tool?.conciseParameterDescriptions?.['action']).toBeTruthy();
  });

  it('strictly excludes human-only governance actions', () => {
    const [tool] = createFactoryTools({ port: stubPort(), currentCwd: '/tmp/repo' });
    for (const forbidden of ['approve', 'approve_all', 'reject', 'delete_item', 'pause', 'resume', 'update_config']) {
      expect(FACTORY_MANAGE_ACTIONS).not.toContain(forbidden);
    }
    const ctx = { signal: new AbortController().signal } as never;
    return Promise.all(
      ['approve', 'approve_all', 'reject', 'delete_item', 'resume', 'update_config'].map((action) =>
        expect(tool!.execute({ action } as never, ctx, undefined)).rejects.toThrow(/unsupported/i),
      ),
    );
  });

  it('executes all 6 safe actions including dryRun and validates required inputs', async () => {
    const [tool] = createFactoryTools({ port: stubPort(), currentCwd: '/tmp/repo' });
    const ctx = { signal: new AbortController().signal } as never;

    const status = await tool!.execute({ action: 'status' } as never, ctx, undefined);
    expect(status.status).toBe('completed');
    if (status.status === 'completed') expect(status.output).toContain('"maxConcurrent": 3');

    const listed = await tool!.execute({ action: 'list_items', lane: 'build', stage: 'intake' } as never, ctx, undefined);
    expect(listed.status).toBe('completed');

    const inspected = await tool!.execute({ action: 'inspect_item', itemId: '101' } as never, ctx, undefined);
    expect(inspected.status).toBe('completed');

    const missing = await tool!.execute({ action: 'inspect_item', itemId: '999' } as never, ctx, undefined);
    expect(missing.status).toBe('failed');

    const created = await tool!.execute(
      { action: 'create_task', title: 'Add helper', dryRun: true } as never,
      ctx,
      undefined,
    );
    expect(created.status).toBe('completed');
    if (created.status === 'completed') expect(created.output).toContain('"dryRun": true');

    const mistake = await tool!.execute(
      { action: 'record_mistake', title: 'Wrong timezone', category: 'dates', dryRun: true } as never,
      ctx,
      undefined,
    );
    expect(mistake.status).toBe('completed');

    const dispatched = await tool!.execute(
      { action: 'dispatch', itemId: '101', dryRun: true } as never,
      ctx,
      undefined,
    );
    expect(dispatched.status).toBe('completed');

    await expect(tool!.execute({ action: 'create_task' } as never, ctx, undefined)).rejects.toThrow(/title/i);
    await expect(tool!.execute({ action: 'inspect_item' } as never, ctx, undefined)).rejects.toThrow(/itemId/i);
    await expect(tool!.execute({ action: 'dispatch' } as never, ctx, undefined)).rejects.toThrow(/itemId/i);
  });
});
