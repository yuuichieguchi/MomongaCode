import { describe, expect, it } from 'vitest';
import {
  andonStatusOf,
  columnTitlesForLane,
  filterFactoryItems,
  isEligibleForBatchApprove,
  renderFactoryBoardHtml,
  renderFactoryDrawerHtml,
  renderFactoryFloorPanelHtml,
  renderFactoryHoverCardHtml,
  renderTrendSvg,
} from '../../../../webui/src/factory-board.ts';
import {
  buildIsoSceneModel,
  createIsoProjector,
  hitTestIsoTarget,
  matchesFactorySearch,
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

const makeTeam = (count: number) =>
  Array.from({ length: count }, (_, idx) => ({
    botId: `b${idx + 1}`,
    botName: `Bot${idx + 1}`,
    role: idx === 0 ? ('primary' as const) : ('specialist' as const),
    paused: false,
    busy: idx % 2 === 0,
    ...(idx % 2 === 0 ? { activeItemId: `w${idx + 1}`, activeItemNumber: 200 + idx } : {}),
    progressPct: idx % 2 === 0 ? 55 : 0,
    completedCount: idx,
  }));

const makeSnapshot = (items: FactoryItem[], pausedEffective = false, teamCount = 2): FactoryStatusSnapshot => ({
  config: { autoDispatch: true, maxConcurrent: 4, paused: pausedEffective, scheduleEnabled: true },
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
  team: makeTeam(teamCount),
  items,
  trend: [
    { hourKey: '2026-12-31T08', label: '08:00', repeats: 5, liveRules: 1, shippedBuilds: 0 },
    { hourKey: '2026-12-31T09', label: '09:00', repeats: 2, liveRules: 2, shippedBuilds: 1 },
  ],
  updatedAt: '2026-12-31T09:10:00.000Z',
});

describe('factory-board full-screen isometric factory UI (Option A)', () => {
  it('computes station titles, Andon states, and filters accurately', () => {
    expect(columnTitlesForLane('improve').intake).toBe('Defect Intake');
    expect(columnTitlesForLane('build').live).toBe('Merged');
    expect(columnTitlesForLane('all').review).toBe('QA Cleanroom');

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

  it('renders 100% full-screen factory with zero Kanban board, in-world Release N switch, search, and camera controls', () => {
    const items = [
      makeItem({ id: 'r1', number: 103, lane: 'build', stage: 'review', subStage: 'ready_for_approval', branch: 'momonga/factory-103', verificationPassed: true, hasConflict: false, verificationChecks: [{ kind: 'oracle', passed: true, summary: 'ok' }, { kind: 'merge_dry_run', passed: true, summary: 'clean' }] }),
      makeItem({ id: 'r2', number: 104, stage: 'review', subStage: 'ready_for_approval', verificationPassed: true, hasConflict: true, conflictReason: 'Overlap' }),
      makeItem({ id: 'r3', number: 105, stage: 'review', subStage: 'ready_for_approval', verificationPassed: false, hasConflict: false }),
    ];
    const html = renderFactoryBoardHtml(makeSnapshot(items), {
      laneFilter: 'all',
      botFilterId: undefined,
      selectedItemId: 'r1',
      searchQuery: '',
    });

    expect(html).not.toContain('mf-kanban');
    expect(html).not.toContain('mf-col');
    expect(html).not.toContain('Hide Floor');
    expect(html).toContain('mf-floor-canvas');
    expect(html).toContain('id="mf-approve-all-btn"');
    expect(html).toContain('Release 1');
    expect(html).toContain('id="mf-search-input"');
    expect(html).toContain('id="mf-cam-in"');
    expect(html).toContain('id="mf-cam-fit"');
    expect(html).toContain('data-gate-state="closed"');

    const haltedHtml = renderFactoryFloorPanelHtml(makeSnapshot(items, true), {
      laneFilter: 'all',
      botFilterId: undefined,
      selectedItemId: undefined,
      searchQuery: '',
    });
    expect(haltedHtml).toContain('data-floor-halted="true"');
    expect(haltedHtml).toContain('data-active-belt="false"');

    const trendSvg = renderTrendSvg(makeSnapshot([]).trend);
    expect(trendSvg).toContain('<polyline');
    expect(trendSvg).toContain('<rect');
  });

  it('escapes untrusted text and renders QC stamps inside hover cards', () => {
    const hover = renderFactoryHoverCardHtml(
      makeItem({
        number: 108,
        lane: 'build',
        stage: 'review',
        subStage: 'ready_for_approval',
        title: '<script>alert(1)</script>',
        branch: 'momonga/f-108',
        verificationPassed: true,
        verificationChecks: [
          { kind: 'oracle', passed: true, summary: 'Oracle ok' },
          { kind: 'merge_dry_run', passed: true, summary: 'Merge clean' },
        ],
      }),
    );
    expect(hover).not.toContain('<script>alert(1)</script>');
    expect(hover).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(hover).toContain('✓ ORACLE');
    expect(hover).toContain('✓ MERGE-TREE');
    expect(hover).toContain('momonga/f-108');
    expect(hover).toContain('click →');
  });

  it('supports camera pan/zoom projection, 16 double-sided Momonga bays, 20+ crates without 3-item cap, and search matching', () => {
    const rest = createIsoProjector(1390, 620);
    const zoomed = createIsoProjector(1390, 620, { zoom: 1.5, panX: 40, panY: -25 });
    expect(zoomed.scale).toBeGreaterThan(rest.scale);
    expect(zoomed.originX).not.toBe(rest.originX);
    expect(rest.p(10, 12, 0).y).toBeGreaterThan(rest.p(10, 2, 0).y);
    expect(rest.p(10, 6, 3).y).toBeLessThan(rest.p(10, 6, 0).y);

    const manyItems: FactoryItem[] = [];
    for (let i = 0; i < 8; i += 1) manyItems.push(makeItem({ id: `in-${i}`, number: 10 + i, stage: 'intake', title: i === 2 ? 'Timezone bug' : `Intake ${i}` }));
    for (let i = 0; i < 6; i += 1) manyItems.push(makeItem({ id: `wk-${i}`, number: 30 + i, stage: 'working', assignedBotId: `b${i + 1}`, title: `Work ${i}` }));
    for (let i = 0; i < 8; i += 1) manyItems.push(makeItem({ id: `rv-${i}`, number: 50 + i, stage: 'review', verificationPassed: true, title: `Review ${i}` }));
    for (let i = 0; i < 8; i += 1) manyItems.push(makeItem({ id: `lv-${i}`, number: 70 + i, stage: 'live', title: `Live ${i}` }));

    const model = buildIsoSceneModel(makeSnapshot(manyItems, false, 16), {
      laneFilter: 'all',
      botFilterId: undefined,
      selectedItemId: 'rv-0',
      searchQuery: 'timezone',
    });

    expect(model.bays).toHaveLength(16);
    expect(model.bays.filter((b) => b.row === 'back')).toHaveLength(8);
    expect(model.bays.filter((b) => b.row === 'front')).toHaveLength(8);
    expect(model.crates.length).toBe(30); // ALL 30 items physically rendered — zero 3-crate cap!
    expect(model.crates.filter((c) => c.stage === 'intake' && c.zone === 'rack').length).toBe(5);
    expect(model.crates.filter((c) => c.stage === 'review' && c.zone === 'table').length).toBe(5);
    expect(model.crates.filter((c) => c.stage === 'live' && c.zone === 'pallet').length).toBe(5);
    expect(model.searchActive).toBe(true);
    expect(model.matchCount).toBe(1);
    expect(model.crates.find((c) => c.itemId === 'in-2')?.matched).toBe(true);
    expect(model.crates.find((c) => c.itemId === 'in-0')?.matched).toBe(false);
    expect(matchesFactorySearch(manyItems[2]!, '#12')).toBe(true);

    const hit = hitTestIsoTarget(
      [
        { kind: 'bay', id: 'b1', label: 'Bot1', x: 10, y: 10, w: 100, h: 100 },
        { kind: 'crate', id: 'c1', label: '#10', x: 40, y: 40, w: 40, h: 40 },
      ],
      50,
      50,
    );
    expect(hit?.kind).toBe('crate');
    expect(selectIsoThemePalette(true).floorTop).not.toBe(selectIsoThemePalette(false).floorTop);
  });

  it('shows Feed to Line ONLY for intake items in the detail drawer', () => {
    const team = makeSnapshot([]).team;
    expect(renderFactoryDrawerHtml(makeItem({ stage: 'intake' }), team)).toContain('id="mf-dispatch-btn"');
    expect(renderFactoryDrawerHtml(makeItem({ stage: 'working', subStage: 'writing' }), team)).not.toContain('id="mf-dispatch-btn"');
    const review = renderFactoryDrawerHtml(makeItem({ stage: 'review', verificationPassed: false }), team);
    expect(review).toContain('id="mf-approve-btn"');
    expect(review).toContain('disabled');
  });
});
