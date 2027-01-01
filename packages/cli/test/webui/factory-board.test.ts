import { describe, expect, it } from 'vitest';
import {
  andonStatusOf,
  columnTitlesForLane,
  filterFactoryItems,
  isEligibleForBatchApprove,
  renderFactoryBoardHtml,
  renderFactoryDrawerHtml,
  renderFactoryFloorPanelHtml,
  renderTrendSvg,
} from '../../../../webui/src/factory-board.ts';
import {
  buildIsoSceneModel,
  createIsoProjector,
  hitTestIsoTarget,
  selectIsoThemePalette,
} from '../../../../webui/src/factory-isometric-model.ts';
import type { FactoryItem, FactoryStatusSnapshot } from '../../../../webui/src/types.ts';

const makeItem = (overrides: Partial<FactoryItem>): FactoryItem => ({
  id: 'id-1',
  number: 101,
  lane: 'improve',
  stage: 'intake',
  subStage: 'queued',
  title: 'Default item',
  description: 'desc',
  category: 'tests',
  cwd: '/tmp/repo',
  occurrences: 1,
  repeatsAfterLive: 0,
  sourceBotRunIds: [],
  verificationPassed: false,
  verificationChecks: [],
  hasConflict: false,
  progressPct: 0,
  retryCount: 0,
  createdAt: '2026-12-31T09:00:00.000Z',
  updatedAt: '2026-12-31T09:00:00.000Z',
  ...overrides,
});

const makeSnapshot = (items: FactoryItem[], pausedEffective = false): FactoryStatusSnapshot => ({
  config: { autoDispatch: true, maxConcurrent: 3, paused: pausedEffective, scheduleEnabled: true },
  pausedEffective,
  kpis: {
    repeatsPerHour: 12,
    rulesLiveToday: 2,
    shippedToday: 1,
    toApproveCount: items.filter((i) => i.stage === 'review').length,
    eligibleBatchApproveCount: items.filter(isEligibleForBatchApprove).length,
    workingCount: items.filter((i) => i.stage === 'working').length,
    intakeCount: items.filter((i) => i.stage === 'intake').length,
    liveTotal: items.filter((i) => i.stage === 'live').length,
  },
  team: [
    {
      botId: 'b1',
      botName: 'Scheduler',
      role: 'specialist',
      paused: false,
      busy: true,
      activeItemId: 'w1',
      activeItemNumber: 102,
      progressPct: 70,
      completedCount: 3,
    },
    {
      botId: 'b2',
      botName: 'Coder',
      role: 'primary',
      paused: false,
      busy: false,
      progressPct: 0,
      completedCount: 1,
    },
  ],
  items,
  trend: [
    { hourKey: '2026-12-31T08', label: '08:00', repeats: 5, liveRules: 1, shippedBuilds: 0 },
    { hourKey: '2026-12-31T09', label: '09:00', repeats: 2, liveRules: 2, shippedBuilds: 1 },
  ],
  updatedAt: '2026-12-31T09:10:00.000Z',
});

describe('factory-board real-factory renderer (Option A)', () => {
  it('computes factory station titles, Andon states, and filters items accurately', () => {
    expect(columnTitlesForLane('improve')).toEqual({
      intake: 'Defect Intake',
      working: 'Rule Forge',
      review: 'QA Gate',
      live: 'Live Rules',
    });
    expect(columnTitlesForLane('build')).toEqual({
      intake: 'Work Orders',
      working: 'Worktree Bay',
      review: 'QA Gate',
      live: 'Merged',
    });
    expect(columnTitlesForLane('all')).toEqual({
      intake: 'Intake Bay',
      working: 'Assembly Line',
      review: 'QA Gate',
      live: 'Dispatch',
    });

    expect(andonStatusOf(makeSnapshot([], true))).toEqual({ kind: 'halted', label: 'LINE HALTED' });
    expect(andonStatusOf(makeSnapshot([makeItem({ stage: 'review' })]))).toEqual({ kind: 'hold', label: 'QA HOLD · 1' });
    expect(andonStatusOf(makeSnapshot([makeItem({ stage: 'working' })]))).toEqual({ kind: 'running', label: 'LINE RUNNING' });
    expect(andonStatusOf(makeSnapshot([]))).toEqual({ kind: 'standby', label: 'STANDBY' });

    const items = [
      makeItem({ id: 'a', lane: 'improve', assignedBotId: 'b1' }),
      makeItem({ id: 'b', lane: 'build', assignedBotId: 'b2' }),
    ];
    expect(filterFactoryItems(items, 'improve', undefined).map((i) => i.id)).toEqual(['a']);
    expect(filterFactoryItems(items, 'all', 'b2').map((i) => i.id)).toEqual(['b']);
  });

  it('renders 2.5D isometric floor canvas, semantic gate/belt flags, and QC proof stamps', () => {
    const items = [
      makeItem({ id: 'i1', number: 101, stage: 'intake', title: '<script>alert(1)</script>' }),
      makeItem({ id: 'w1', number: 102, stage: 'working', subStage: 'writing', progressPct: 70, assignedBotId: 'b1', assignedBotName: 'Scheduler' }),
      makeItem({
        id: 'r1',
        number: 103,
        lane: 'build',
        stage: 'review',
        subStage: 'ready_for_approval',
        branch: 'momonga/factory-103',
        verificationPassed: true,
        hasConflict: false,
        verificationChecks: [
          { kind: 'oracle', passed: true, summary: 'Oracle ok' },
          { kind: 'merge_dry_run', passed: true, summary: 'Merge clean' },
        ],
      }),
      makeItem({ id: 'r2', number: 104, stage: 'review', subStage: 'ready_for_approval', verificationPassed: true, hasConflict: true, conflictReason: 'Overlap' }),
      makeItem({ id: 'r3', number: 105, stage: 'review', subStage: 'ready_for_approval', verificationPassed: false, hasConflict: false }),
      makeItem({ id: 'l1', number: 106, stage: 'live', subStage: 'deployed', liveAt: '2026-12-31T09:05:00.000Z', repeatsAfterLive: 0 }),
    ];

    const html = renderFactoryBoardHtml(makeSnapshot(items), {
      laneFilter: 'all',
      botFilterId: undefined,
      selectedItemId: 'r1',
      floorCollapsed: false,
    });

    expect(html).toContain('MomongaFactory');
    expect(html).toContain('DEFECTS/H');
    expect(html).toContain('mf-floor-canvas');
    expect(html).toContain('data-gate-state="closed"');
    expect(html).toContain('data-active-belt="true"');
    expect(html).toContain('data-floor-halted="false"');
    expect(html).toContain('Release 1');
    expect(html).not.toContain('Release 3');
    expect(html).toContain('✓ ORACLE');
    expect(html).toContain('✓ MERGE-TREE');
    expect(html).toContain('momonga/factory-103');
    expect(html).toContain('0 DEFECTS');
    expect(html).toContain('QA HOLD · 3');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const collapsed = renderFactoryBoardHtml(makeSnapshot(items), {
      laneFilter: 'all',
      botFilterId: undefined,
      selectedItemId: undefined,
      floorCollapsed: true,
    });
    expect(collapsed).not.toContain('mf-floor-canvas');
    expect(collapsed).toContain('Show Floor');

    const openGateHtml = renderFactoryFloorPanelHtml(makeSnapshot([], false), {
      laneFilter: 'all',
      botFilterId: undefined,
      selectedItemId: undefined,
      floorCollapsed: false,
    });
    expect(openGateHtml).toContain('data-gate-state="open"');
    expect(openGateHtml).toContain('data-active-belt="false"');

    const haltedHtml = renderFactoryFloorPanelHtml(makeSnapshot(items, true), {
      laneFilter: 'all',
      botFilterId: undefined,
      selectedItemId: undefined,
      floorCollapsed: false,
    });
    expect(haltedHtml).toContain('data-floor-halted="true"');
    expect(haltedHtml).toContain('data-gate-state="closed"');
    expect(haltedHtml).toContain('data-active-belt="false"');

    const trendSvg = renderTrendSvg(makeSnapshot([]).trend);
    expect(trendSvg).toContain('<polyline');
    expect(trendSvg).toContain('<rect');
  });

  it('builds valid isometric projection, scene model, hit testing, and theme palettes', () => {
    const proj = createIsoProjector(1380, 320);
    const back = proj.p(10, 0, 0);
    const front = proj.p(10, 7, 0);
    const ground = proj.p(10, 4, 0);
    const high = proj.p(10, 4, 3);
    expect(front.y).toBeGreaterThan(back.y);
    expect(high.y).toBeLessThan(ground.y);
    expect(back.x).toBeGreaterThan(0);
    expect(back.x).toBeLessThan(1380);
    expect(front.y).toBeLessThan(320);

    const manyItems = [
      makeItem({ id: 'i1', number: 1, stage: 'intake' }),
      makeItem({ id: 'i2', number: 2, stage: 'intake' }),
      makeItem({ id: 'i3', number: 3, stage: 'intake' }),
      makeItem({ id: 'i4', number: 4, stage: 'intake' }),
      makeItem({ id: 'w1', number: 5, stage: 'working', assignedBotId: 'b1' }),
      makeItem({ id: 'r1', number: 6, stage: 'review', verificationPassed: true }),
      makeItem({ id: 'l1', number: 7, stage: 'live' }),
    ];
    const model = buildIsoSceneModel(makeSnapshot(manyItems), {
      laneFilter: 'all',
      botFilterId: 'b1',
      selectedItemId: 'w1',
      floorCollapsed: false,
    });
    expect(model.bays).toHaveLength(2);
    expect(model.bays[0]?.selected).toBe(true);
    expect(model.crates).toHaveLength(1); // filtered to b1
    expect(model.crates[0]?.selected).toBe(true);

    const unfiltered = buildIsoSceneModel(makeSnapshot(manyItems), {
      laneFilter: 'all',
      botFilterId: undefined,
      selectedItemId: 'r1',
      floorCollapsed: false,
    });
    expect(unfiltered.overflow.intake).toBe(1);
    expect(unfiltered.gateOpen).toBe(false);
    expect(unfiltered.eligibleReviewCount).toBe(1);
    expect(unfiltered.crates.find((c) => c.itemId === 'r1')?.selected).toBe(true);

    const hit = hitTestIsoTarget(
      [
        { kind: 'bay', id: 'b1', label: 'Scheduler', x: 100, y: 100, w: 100, h: 100 },
        { kind: 'crate', id: 'w1', label: '#5', x: 130, y: 130, w: 60, h: 60 },
      ],
      140,
      140,
    );
    expect(hit?.kind).toBe('crate');
    expect(hit?.id).toBe('w1');
    expect(hitTestIsoTarget([], 10, 10)).toBeUndefined();

    const dark = selectIsoThemePalette(true);
    const light = selectIsoThemePalette(false);
    expect(dark.isDark).toBe(true);
    expect(light.isDark).toBe(false);
    expect(dark.floorTop).not.toBe(light.floorTop);
  });

  it('shows Feed to Line ONLY for intake items in the detail drawer', () => {
    const team = makeSnapshot([]).team;
    const intakeDrawer = renderFactoryDrawerHtml(makeItem({ stage: 'intake' }), team);
    const workingDrawer = renderFactoryDrawerHtml(makeItem({ stage: 'working', subStage: 'writing' }), team);
    const reviewDrawer = renderFactoryDrawerHtml(makeItem({ stage: 'review', verificationPassed: false }), team);

    expect(intakeDrawer).toContain('id="mf-dispatch-btn"');
    expect(intakeDrawer).toContain('Feed to Line');
    expect(workingDrawer).not.toContain('id="mf-dispatch-btn"');
    expect(reviewDrawer).toContain('id="mf-approve-btn"');
    expect(reviewDrawer).toContain('Release');
    expect(reviewDrawer).toContain('disabled');
  });
});
