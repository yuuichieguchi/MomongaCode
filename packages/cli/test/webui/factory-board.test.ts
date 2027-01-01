import { describe, expect, it } from 'vitest';
import {
  columnTitlesForLane,
  filterFactoryItems,
  isEligibleForBatchApprove,
  renderFactoryBoardHtml,
  renderFactoryDrawerHtml,
  renderTrendSvg,
} from '../../../../webui/src/factory-board.ts';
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

const makeSnapshot = (items: FactoryItem[]): FactoryStatusSnapshot => ({
  config: { autoDispatch: true, maxConcurrent: 3, paused: false, scheduleEnabled: true },
  pausedEffective: false,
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

describe('factory-board pure renderer', () => {
  it('computes lane titles and filters items accurately', () => {
    expect(columnTitlesForLane('improve')).toEqual({
      intake: 'Mistakes',
      working: 'Writing the rule',
      review: 'Your yes',
      live: 'Rules live',
    });
    expect(columnTitlesForLane('build')).toEqual({
      intake: 'Backlog',
      working: 'Building & Verifying',
      review: 'Your yes',
      live: 'Shipped',
    });

    const items = [
      makeItem({ id: 'a', lane: 'improve', assignedBotId: 'b1' }),
      makeItem({ id: 'b', lane: 'build', assignedBotId: 'b2' }),
    ];
    expect(filterFactoryItems(items, 'improve', undefined).map((i) => i.id)).toEqual(['a']);
    expect(filterFactoryItems(items, 'all', 'b2').map((i) => i.id)).toEqual(['b']);
  });

  it('renders KPIs, Team SVG progress rings, Trend SVG, Approve N excluding conflicts, and escapes HTML', () => {
    const items = [
      makeItem({ id: 'i1', number: 101, stage: 'intake', title: '<script>alert(1)</script>' }),
      makeItem({ id: 'w1', number: 102, stage: 'working', subStage: 'writing', progressPct: 70, assignedBotId: 'b1', assignedBotName: 'Scheduler' }),
      makeItem({ id: 'r1', number: 103, stage: 'review', subStage: 'ready_for_approval', verificationPassed: true, hasConflict: false }),
      makeItem({ id: 'r2', number: 104, stage: 'review', subStage: 'ready_for_approval', verificationPassed: true, hasConflict: true, conflictReason: 'Overlap' }),
      makeItem({ id: 'r3', number: 105, stage: 'review', subStage: 'ready_for_approval', verificationPassed: false, hasConflict: false }),
      makeItem({ id: 'l1', number: 106, stage: 'live', subStage: 'deployed', liveAt: '2026-12-31T09:05:00.000Z', repeatsAfterLive: 0 }),
    ];
    const html = renderFactoryBoardHtml(makeSnapshot(items), {
      laneFilter: 'all',
      botFilterId: undefined,
      selectedItemId: 'r1',
      clockText: '09:10',
      isDaytime: true,
    });

    expect(html).toContain('MomongaFactory');
    expect(html).toContain('Repeats/hour');
    expect(html).toContain('12');
    expect(html).toContain('Approve 1');
    expect(html).not.toContain('Approve 3');
    expect(html).toContain('mf-ring-svg');
    expect(html).toContain('#102');
    expect(html).toContain('0 repeats');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const trendSvg = renderTrendSvg(makeSnapshot([]).trend);
    expect(trendSvg).toContain('<polyline');
    expect(trendSvg).toContain('<rect');
  });

  it('shows Dispatch now ONLY for intake items in the detail drawer', () => {
    const team = makeSnapshot([]).team;
    const intakeDrawer = renderFactoryDrawerHtml(makeItem({ stage: 'intake' }), team);
    const workingDrawer = renderFactoryDrawerHtml(makeItem({ stage: 'working', subStage: 'writing' }), team);
    const reviewDrawer = renderFactoryDrawerHtml(makeItem({ stage: 'review', verificationPassed: false }), team);

    expect(intakeDrawer).toContain('id="mf-dispatch-btn"');
    expect(workingDrawer).not.toContain('id="mf-dispatch-btn"');
    expect(reviewDrawer).toContain('id="mf-approve-btn"');
    expect(reviewDrawer).toContain('disabled');
  });
});
