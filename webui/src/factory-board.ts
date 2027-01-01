import { escapeHtml } from './markdown.ts';
import type {
  FactoryBotSlot,
  FactoryCategory,
  FactoryItem,
  FactoryLane,
  FactoryStage,
  FactoryStatusSnapshot,
  FactoryTrendBucket,
  FactoryVerificationCheck,
} from './types.ts';

export type FactoryLaneFilter = 'all' | FactoryLane;

export type FactoryBoardState = {
  readonly laneFilter: FactoryLaneFilter;
  readonly botFilterId: string | undefined;
  readonly selectedItemId: string | undefined;
  readonly floorCollapsed: boolean;
};

export type AndonStatus = {
  readonly kind: 'halted' | 'hold' | 'running' | 'standby';
  readonly label: string;
};

const BOT_PALETTE = [
  '#4f7df3',
  '#8b5cf6',
  '#10b981',
  '#f59e0b',
  '#ec4899',
  '#06b6d4',
  '#f97316',
  '#6366f1',
] as const;

const CATEGORY_COLORS: Record<FactoryCategory, string> = {
  tests: '#10b981',
  oracles: '#8b5cf6',
  format: '#f59e0b',
  dates: '#f97316',
  sources: '#3b82f6',
  math: '#ef4444',
  tone: '#ec4899',
  memory: '#6366f1',
  files: '#06b6d4',
  security: '#dc2626',
  other: '#64748b',
};

const CHECK_SHORT_LABELS: Record<FactoryVerificationCheck['kind'], string> = {
  oracle: 'ORACLE',
  merge_dry_run: 'MERGE-TREE',
  replay: 'REPLAY',
  rule_parse: 'RULE',
  proof: 'PROOF',
};

export const botColorFor = (name: string): string => {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return BOT_PALETTE[Math.abs(hash) % BOT_PALETTE.length] ?? '#4f7df3';
};

export const isEligibleForBatchApprove = (item: FactoryItem): boolean =>
  item.stage === 'review' && item.verificationPassed && !item.hasConflict;

export const filterFactoryItems = (
  items: readonly FactoryItem[],
  laneFilter: FactoryLaneFilter,
  botFilterId: string | undefined,
): FactoryItem[] =>
  items.filter((item) => {
    if (laneFilter !== 'all' && item.lane !== laneFilter) return false;
    if (botFilterId !== undefined && item.assignedBotId !== botFilterId) return false;
    return true;
  });

export const columnTitlesForLane = (lane: FactoryLaneFilter): Record<FactoryStage, string> => {
  if (lane === 'improve') {
    return {
      intake: 'Defect Intake',
      working: 'Rule Forge',
      review: 'QA Gate',
      live: 'Live Rules',
    };
  }
  if (lane === 'build') {
    return {
      intake: 'Work Orders',
      working: 'Worktree Bay',
      review: 'QA Gate',
      live: 'Merged',
    };
  }
  return {
    intake: 'Intake Bay',
    working: 'Assembly Line',
    review: 'QA Gate',
    live: 'Dispatch',
  };
};

export const andonStatusOf = (snapshot: FactoryStatusSnapshot): AndonStatus => {
  if (snapshot.pausedEffective) return { kind: 'halted', label: 'LINE HALTED' };
  if (snapshot.kpis.toApproveCount > 0) {
    return { kind: 'hold', label: `QA HOLD · ${snapshot.kpis.toApproveCount}` };
  }
  if (snapshot.kpis.workingCount > 0) return { kind: 'running', label: 'LINE RUNNING' };
  return { kind: 'standby', label: 'STANDBY' };
};

const subStageLabel = (item: FactoryItem): string => {
  if (item.subStage === 'finding_cause') return 'Root-cause scan';
  if (item.subStage === 'writing') return item.lane === 'improve' ? 'Forging rule' : 'Building worktree';
  if (item.subStage === 'verifying') return item.lane === 'improve' ? 'Replay check' : 'Oracle & merge check';
  if (item.subStage === 'retry_wait') return `Retry queued (${item.retryCount}/3)`;
  if (item.subStage === 'ready_for_approval') {
    return item.hasConflict ? 'HOLD · Conflict' : item.verificationPassed ? 'QA PASSED' : 'QA FAILED';
  }
  if (item.subStage === 'deployed') return item.lane === 'improve' ? 'LIVE' : 'MERGED';
  if (item.subStage === 'rejected') return 'SCRAPPED';
  if (item.subStage === 'failed') return 'FAULT';
  return 'QUEUED';
};

const formatClockTime = (iso: string | undefined): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const shortText = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

export const renderTrendSvg = (trend: readonly FactoryTrendBucket[]): string => {
  const buckets =
    trend.length > 0
      ? trend.slice(-10)
      : [{ hourKey: '0', label: '00:00', repeats: 0, liveRules: 0, shippedBuilds: 0 }];
  const w = 88;
  const h = 28;
  const padX = 2;
  const padY = 3;
  const chartW = w - padX * 2;
  const chartH = h - padY * 2;
  const maxBar = Math.max(1, ...buckets.map((b) => b.repeats));
  const maxLine = Math.max(1, ...buckets.map((b) => b.liveRules + b.shippedBuilds));
  const step = chartW / buckets.length;
  const barW = Math.max(3, Math.min(7, step - 2));

  const bars = buckets
    .map((b, i) => {
      const bh = (b.repeats / maxBar) * chartH;
      const x = padX + i * step + (step - barW) / 2;
      const y = padY + (chartH - bh);
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(bh, b.repeats > 0 ? 2 : 1).toFixed(1)}" rx="1" fill="var(--error)" fill-opacity="${b.repeats > 0 ? '0.68' : '0.18'}"><title>${escapeHtml(b.label)}: ${b.repeats} defect(s)</title></rect>`;
    })
    .join('');

  const points = buckets
    .map((b, i) => {
      const total = b.liveRules + b.shippedBuilds;
      const x = padX + i * step + step / 2;
      const y = padY + chartH - (total / maxLine) * chartH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return `
    <svg class="mf-spark-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Defect rate and deployed output sparkline">
      <line x1="${padX}" y1="${padY + chartH}" x2="${w - padX}" y2="${padY + chartH}" stroke="var(--border)" stroke-width="1"/>
      ${bars}
      <polyline points="${points}" fill="none" stroke="var(--success)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.88"/>
    </svg>
  `;
};

const renderCheckStamps = (item: FactoryItem): string => {
  if (item.verificationChecks.length === 0 && !item.branch) return '';
  const stamps = item.verificationChecks.map((check) => {
    const label = CHECK_SHORT_LABELS[check.kind] ?? check.kind.toUpperCase();
    const cls = check.passed ? 'pass' : 'fail';
    const mark = check.passed ? '✓' : '✕';
    return `<span class="mf-qc-stamp ${cls}" title="${escapeHtml(check.summary)}">${mark} ${label}</span>`;
  });
  if (item.branch) {
    stamps.push(`<span class="mf-qc-stamp branch mono" title="${escapeHtml(item.branch)}">⑂ ${escapeHtml(shortText(item.branch, 22))}</span>`);
  }
  return `<div class="mf-qc-row">${stamps.join('')}</div>`;
};

const renderCard = (item: FactoryItem, selectedId: string | undefined): string => {
  const catColor = CATEGORY_COLORS[item.category] ?? '#64748b';
  const laneLabel = item.lane === 'improve' ? 'IMPROVE' : 'BUILD';
  const lanePill = `<span class="mf-lane-tag mf-lane-${item.lane}">${laneLabel}</span>`;
  const catBadge = `<span class="mf-cat-tag"><span class="mf-cat-dot" style="background:${catColor}"></span>${escapeHtml(item.category)}</span>`;
  const botColor = item.assignedBotName ? botColorFor(item.assignedBotName) : undefined;
  const botMini = item.assignedBotName
    ? `<span class="mf-card-bot-dot" style="background:${botColor}" title="${escapeHtml(item.assignedBotName)}">${escapeHtml(item.assignedBotName.slice(0, 1).toUpperCase())}</span>`
    : '';
  const selected = selectedId === item.id;
  const stamps = renderCheckStamps(item);

  let footer = '';
  if (item.stage === 'intake') {
    const label =
      item.lane === 'improve'
        ? `Seen ${item.occurrences}x`
        : item.assignedBotName
          ? `Bay: ${item.assignedBotName}`
          : 'Awaiting bay';
    footer = `<div class="mf-card-foot"><span class="mf-foot-warn mono">${escapeHtml(label)}</span>${botMini}</div>`;
  } else if (item.stage === 'working') {
    const pct = Math.max(4, Math.min(100, item.progressPct));
    footer = `
      <div class="mf-card-progress-text mono">${escapeHtml(subStageLabel(item))}</div>
      <div class="mf-card-progress-track">
        <div class="mf-card-progress-fill" style="width:${pct}%"></div>
      </div>
      <div class="mf-card-foot">
        <span class="mono mf-foot-muted">${pct}%</span>
        ${botMini}
      </div>
    `;
  } else if (item.stage === 'review') {
    const statusClass = item.hasConflict ? 'mf-status-conflict' : item.verificationPassed ? 'mf-status-pass' : 'mf-status-fail';
    const statusIcon = item.hasConflict ? '⚠' : item.verificationPassed ? '✓' : '✕';
    const statusLabel = subStageLabel(item);
    footer = `
      <div class="mf-card-foot">
        <span class="mf-status-pill mono ${statusClass}">${statusIcon} ${escapeHtml(statusLabel)}</span>
        <span class="mf-card-link mono">inspect →</span>
      </div>
    `;
  } else {
    const liveTime = formatClockTime(item.liveAt ?? item.updatedAt);
    const liveVerb = item.lane === 'improve' ? 'LIVE' : 'MERGED';
    const repeatLabel = item.repeatsAfterLive === 0 ? '0 DEFECTS' : `${item.repeatsAfterLive} RECURRENCES`;
    const repeatClass = item.repeatsAfterLive === 0 ? 'mf-repeat-zero' : 'mf-repeat-nonzero';
    footer = `
      <div class="mf-card-foot">
        <span class="mf-status-pill mono mf-status-pass">✓ ${liveVerb}${liveTime ? ` ${liveTime}` : ''}</span>
        <span class="mono ${repeatClass}">${repeatLabel}</span>
      </div>
    `;
  }

  return `
    <button type="button" class="mf-card mf-card-${item.stage} mf-card-lane-${item.lane}${item.hasConflict ? ' has-conflict' : ''}${selected ? ' selected' : ''}" data-factory-item-id="${escapeHtml(item.id)}">
      <div class="mf-card-top">
        <span class="mf-card-num mono">#${item.number}</span>
        ${lanePill}
        ${catBadge}
      </div>
      <div class="mf-card-title">${escapeHtml(item.title)}</div>
      ${stamps}
      ${footer}
    </button>
  `;
};

const splitByStage = (
  snapshot: FactoryStatusSnapshot,
  state: FactoryBoardState,
): Record<FactoryStage, FactoryItem[]> => {
  const filtered = filterFactoryItems(snapshot.items, state.laneFilter, state.botFilterId);
  const byStage: Record<FactoryStage, FactoryItem[]> = {
    intake: [],
    working: [],
    review: [],
    live: [],
  };
  for (const item of filtered) {
    byStage[item.stage].push(item);
  }
  return byStage;
};

export const renderFactoryConsoleHtml = (snapshot: FactoryStatusSnapshot, state: FactoryBoardState): string => {
  const { config, kpis, team, trend } = snapshot;
  const byStage = splitByStage(snapshot, state);
  const eligibleInView = byStage.review.filter(isEligibleForBatchApprove);
  const liveToday = kpis.rulesLiveToday + kpis.shippedToday;
  const activeBotFilter = state.botFilterId ? team.find((s) => s.botId === state.botFilterId) : undefined;
  const andon = andonStatusOf(snapshot);

  const laneTab = (id: FactoryLaneFilter, label: string): string =>
    `<button type="button" class="mf-lane-btn${state.laneFilter === id ? ' active' : ''}" data-factory-lane="${id}">${label}</button>`;

  return `
      <header class="mf-console">
        <div class="mf-console-brand">
          <div class="mf-andon mf-andon-${andon.kind}" title="${escapeHtml(andon.label)}">
            <span class="mf-andon-led"></span>
            <span class="mono">${escapeHtml(andon.label)}</span>
          </div>
          <div class="mf-title-group">
            <h1 class="mf-title">MomongaFactory</h1>
            <div class="mf-subtitle mono">
              <span>${team.length} BAYS</span>
              <span>·</span>
              <span>${config.autoDispatch ? `AUTO-FEED (${config.maxConcurrent})` : 'MANUAL FEED'}</span>
              ${activeBotFilter ? `<button type="button" class="mf-filter-chip" id="mf-clear-bot-filter">BAY: ${escapeHtml(activeBotFilter.botName)} ×</button>` : ''}
            </div>
          </div>
        </div>

        <div class="mf-gauges">
          <div class="mf-gauge">
            <div class="mf-gauge-meta">
              <span class="mf-gauge-label mono">DEFECTS/H</span>
              <span class="mf-gauge-val mf-kpi-repeats mono">${kpis.repeatsPerHour}</span>
            </div>
            ${renderTrendSvg(trend)}
          </div>
          <div class="mf-gauge">
            <span class="mf-gauge-label mono">SHIPPED</span>
            <span class="mf-gauge-val mf-kpi-live mono">${liveToday}</span>
            <span class="mf-gauge-sub mono">${kpis.rulesLiveToday}r · ${kpis.shippedToday}b</span>
          </div>
          <div class="mf-gauge">
            <span class="mf-gauge-label mono">AT QA GATE</span>
            <span class="mf-gauge-val${kpis.toApproveCount > 0 ? ' mf-kpi-approve' : ''} mono">${kpis.toApproveCount}</span>
            <span class="mf-gauge-sub mono">${eligibleInView.length} ready</span>
          </div>
          <div class="mf-gauge mf-gauge-cap">
            <label class="mf-gauge-label mono" for="mf-max-concurrent-select">LINE CAP</label>
            <select id="mf-max-concurrent-select" class="pill-select mono">
              ${[1, 2, 3, 4, 6, 8, 12]
                .map((n) => `<option value="${n}"${config.maxConcurrent === n ? ' selected' : ''}>${n}</option>`)
                .join('')}
            </select>
          </div>
        </div>

        <div class="mf-console-actions">
          <div class="mf-lane-switch" role="group" aria-label="Factory lane filter">
            ${laneTab('all', 'All')}
            ${laneTab('improve', 'Improve')}
            ${laneTab('build', 'Build')}
          </div>
          <button type="button" class="btn btn-sm" id="mf-add-mistake-btn">+ Defect</button>
          <button type="button" class="btn btn-sm btn-primary" id="mf-add-task-btn">+ Work Order</button>
          <button type="button" class="btn btn-sm" id="mf-toggle-auto-btn" title="Toggle automatic conveyor feed">
            Auto-Feed: ${config.autoDispatch ? 'ON' : 'OFF'}
          </button>
          <button type="button" class="btn btn-sm mf-halt-btn${snapshot.pausedEffective ? ' halted' : ''}" id="mf-pause-btn">
            ${snapshot.pausedEffective ? 'RESUME LINE' : 'HALT LINE'}
          </button>
          <button type="button" class="btn btn-sm" id="mf-toggle-floor-btn" aria-expanded="${state.floorCollapsed ? 'false' : 'true'}">
            ${state.floorCollapsed ? 'Show Floor' : 'Hide Floor'}
          </button>
        </div>
      </header>
  `;
};

export const renderFactoryFloorPanelHtml = (snapshot: FactoryStatusSnapshot, state: FactoryBoardState): string => {
  const byStage = splitByStage(snapshot, state);
  const halted = snapshot.pausedEffective;
  const gateOpen = byStage.review.length === 0 && !halted;
  const activeBelt = !halted && (byStage.intake.length > 0 || byStage.working.length > 0 || byStage.live.length > 0);
  return `
    <section
      class="mf-floor-panel"
      aria-label="Live 2.5D isometric factory floor"
      data-floor-halted="${halted ? 'true' : 'false'}"
      data-gate-state="${gateOpen ? 'open' : 'closed'}"
      data-active-belt="${activeBelt ? 'true' : 'false'}"
      data-intake-count="${byStage.intake.length}"
      data-working-count="${byStage.working.length}"
      data-review-count="${byStage.review.length}"
      data-live-count="${byStage.live.length}"
    >
      <canvas class="mf-floor-canvas" role="img" aria-label="MomongaFactory live 2.5D isometric production floor"></canvas>
    </section>
  `;
};

export const renderFactoryKanbanHtml = (snapshot: FactoryStatusSnapshot, state: FactoryBoardState): string => {
  const { kpis } = snapshot;
  const titles = columnTitlesForLane(state.laneFilter);
  const byStage = splitByStage(snapshot, state);
  const eligibleInView = byStage.review.filter(isEligibleForBatchApprove);
  const liveToday = kpis.rulesLiveToday + kpis.shippedToday;
  const releaseLabel = `Release ${eligibleInView.length}`;

  const stationDot: Record<FactoryStage, string> = {
    intake: 'var(--error)',
    working: 'var(--accent-strong)',
    review: 'var(--warning)',
    live: 'var(--success)',
  };

  return `
      <div class="mf-kanban">
        <section class="mf-col">
          <div class="mf-col-head">
            <span class="mf-station-num mono">01</span>
            <span class="mf-col-dot" style="background:${stationDot.intake}"></span>
            <span class="mf-col-title">${escapeHtml(titles.intake)}</span>
            <span class="mf-col-count mono">${byStage.intake.length}</span>
          </div>
          <div class="mf-col-list">
            ${byStage.intake.length === 0 ? '<div class="mf-col-empty mono">Bay empty</div>' : byStage.intake.map((it) => renderCard(it, state.selectedItemId)).join('')}
          </div>
        </section>

        <section class="mf-col">
          <div class="mf-col-head">
            <span class="mf-station-num mono">02</span>
            <span class="mf-col-dot" style="background:${stationDot.working}"></span>
            <span class="mf-col-title">${escapeHtml(titles.working)}</span>
            <span class="mf-col-count mono">${byStage.working.length}</span>
          </div>
          <div class="mf-col-list">
            ${byStage.working.length === 0 ? '<div class="mf-col-empty mono">Line idle</div>' : byStage.working.map((it) => renderCard(it, state.selectedItemId)).join('')}
          </div>
        </section>

        <section class="mf-col mf-col-review">
          <div class="mf-col-head">
            <span class="mf-station-num mono">03</span>
            <span class="mf-col-dot" style="background:${stationDot.review}"></span>
            <span class="mf-col-title">${escapeHtml(titles.review)}</span>
            <button type="button" class="mf-approve-all-btn mono" id="mf-approve-all-btn" ${eligibleInView.length === 0 ? 'disabled' : ''}>
              ${releaseLabel}
            </button>
          </div>
          <div class="mf-col-list">
            ${byStage.review.length === 0 ? '<div class="mf-col-empty mono">Gate clear</div>' : byStage.review.map((it) => renderCard(it, state.selectedItemId)).join('')}
          </div>
        </section>

        <section class="mf-col">
          <div class="mf-col-head">
            <span class="mf-station-num mono">04</span>
            <span class="mf-col-dot" style="background:${stationDot.live}"></span>
            <span class="mf-col-title">${escapeHtml(titles.live)}</span>
            <span class="mf-col-today mono">+${liveToday} today</span>
          </div>
          <div class="mf-col-list">
            ${byStage.live.length === 0 ? '<div class="mf-col-empty mono">No dispatches yet</div>' : byStage.live.map((it) => renderCard(it, state.selectedItemId)).join('')}
          </div>
        </section>
      </div>
  `;
};

export const renderFactoryBoardHtml = (snapshot: FactoryStatusSnapshot, state: FactoryBoardState): string => `
    <div class="mf-shell${snapshot.pausedEffective ? ' mf-halted' : ''}">
      ${renderFactoryConsoleHtml(snapshot, state)}
      ${state.floorCollapsed ? '' : renderFactoryFloorPanelHtml(snapshot, state)}
      ${renderFactoryKanbanHtml(snapshot, state)}
    </div>
  `;

export const renderFactoryDrawerHtml = (item: FactoryItem, team: readonly FactoryBotSlot[]): string => {
  const canApprove = item.stage === 'review' && item.verificationPassed && !item.hasConflict;
  const botOptions = [
    '<option value="">Auto-assign bay</option>',
    ...team.map((s) => `<option value="${escapeHtml(s.botId)}"${item.assignedBotId === s.botId ? ' selected' : ''}>${escapeHtml(s.botName)}</option>`),
  ].join('');
  return `
    <div class="mf-drawer-backdrop" id="mf-drawer-backdrop"></div>
    <aside class="mf-drawer" role="dialog" aria-label="Work ticket #${item.number}">
      <div class="mf-drawer-head">
        <div>
          <div class="mf-drawer-eyebrow">
            <span class="mono">#${item.number}</span>
            <span class="mf-lane-tag mf-lane-${item.lane}">${item.lane === 'improve' ? 'IMPROVE' : 'BUILD'}</span>
            <span class="mf-cat-tag">${escapeHtml(item.category)}</span>
          </div>
          <h2 class="mf-drawer-title">${escapeHtml(item.title)}</h2>
        </div>
        <button type="button" class="btn btn-sm" id="mf-drawer-close">Close</button>
      </div>

      <div class="mf-drawer-body">
        <div class="mf-detail-meta">
          <div><span class="mf-meta-k">Station</span><span class="mf-meta-v mono">${escapeHtml(item.stage.toUpperCase())} / ${escapeHtml(subStageLabel(item))}</span></div>
          <div><span class="mf-meta-k">Operator Bay</span><span class="mf-meta-v">${escapeHtml(item.assignedBotName ?? 'Unassigned')}</span></div>
          <div><span class="mf-meta-k">Occurrences</span><span class="mf-meta-v mono">${item.occurrences}</span></div>
          <div><span class="mf-meta-k">Folder</span><span class="mf-meta-v mono mf-truncate" title="${escapeHtml(item.cwd)}">${escapeHtml(item.cwd)}</span></div>
          ${item.branch ? `<div><span class="mf-meta-k">Branch</span><span class="mf-meta-v mono">${escapeHtml(item.branch)}</span></div>` : ''}
          ${item.appliedRuleId ? `<div><span class="mf-meta-k">Live Rule</span><span class="mf-meta-v mono">${escapeHtml(item.appliedRuleId)}</span></div>` : ''}
        </div>

        ${item.hasConflict ? `<div class="mf-alert mf-alert-warn"><strong>QA Hold (Conflict):</strong> ${escapeHtml(item.conflictReason ?? 'Merge or rule conflict detected.')}</div>` : ''}
        ${item.lastError ? `<div class="mf-alert mf-alert-err"><strong>Fault:</strong> ${escapeHtml(item.lastError)}</div>` : ''}

        <div class="mf-detail-section">
          <h3>Specification</h3>
          <p class="mf-detail-text">${escapeHtml(item.description || 'No additional description.')}</p>
        </div>

        ${
          item.draftRule
            ? `<div class="mf-detail-section"><h3>Draft rule (${escapeHtml(item.draftRule.scope)})</h3><div class="mf-code-box mf-rule-box mono"><div class="mf-rule-target">target: ${escapeHtml(item.draftRule.target)}</div><div>${escapeHtml(item.draftRule.text)}</div></div></div>`
            : ''
        }

        ${
          item.diffSummary
            ? `<div class="mf-detail-section"><h3>Diff summary</h3><pre class="mf-code-box mono">${escapeHtml(item.diffSummary)}</pre></div>`
            : ''
        }

        <div class="mf-detail-section">
          <h3>QC Checks</h3>
          ${
            item.verificationChecks.length === 0
              ? '<div class="mf-empty-hint">No checks recorded yet.</div>'
              : `<ul class="mf-checks-list">${item.verificationChecks
                  .map(
                    (c) => `
                <li class="mf-check-row ${c.passed ? 'pass' : 'fail'}">
                  <span class="mf-check-mark">${c.passed ? '✓' : '✕'}</span>
                  <div>
                    <div class="mf-check-name">${escapeHtml(c.kind)}: ${escapeHtml(c.summary)}</div>
                    ${c.detail ? `<div class="mf-check-detail mono">${escapeHtml(c.detail)}</div>` : ''}
                  </div>
                </li>
              `,
                  )
                  .join('')}</ul>`
          }
        </div>

        ${
          item.worktreePath
            ? `<button type="button" class="btn btn-sm" id="mf-open-proof-btn">Open Changes &amp; Proof</button>`
            : ''
        }
      </div>

      <div class="mf-drawer-foot">
        ${
          item.stage === 'intake'
            ? `
          <select id="mf-dispatch-bot-select" class="pill-select">${botOptions}</select>
          <button type="button" class="btn btn-sm btn-primary" id="mf-dispatch-btn">Feed to Line</button>
        `
            : ''
        }
        ${
          item.stage === 'review'
            ? `
          <button type="button" class="btn btn-sm btn-primary" id="mf-approve-btn" ${canApprove ? '' : 'disabled title="Item must pass QC checks with no conflicts before release."'}>Release</button>
          <button type="button" class="btn btn-sm" id="mf-requeue-btn">Rework</button>
          <button type="button" class="btn btn-sm mf-btn-danger" id="mf-reject-btn">Scrap</button>
        `
            : ''
        }
        <button type="button" class="btn btn-sm mf-btn-danger-ghost" id="mf-delete-btn">Delete</button>
      </div>
    </aside>
  `;
};
