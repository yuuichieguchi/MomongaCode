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
  readonly searchQuery: string;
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
    intake: 'Intake Yard',
    working: 'Assembly Hall',
    review: 'QA Cleanroom',
    live: 'Dispatch Dock',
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
  const w = 68;
  const h = 24;
  const padX = 2;
  const padY = 2;
  const chartW = w - padX * 2;
  const chartH = h - padY * 2;
  const maxBar = Math.max(1, ...buckets.map((b) => b.repeats));
  const maxLine = Math.max(1, ...buckets.map((b) => b.liveRules + b.shippedBuilds));
  const step = chartW / buckets.length;
  const barW = Math.max(2.5, Math.min(6, step - 1.5));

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

export const renderFactoryHoverCardHtml = (item: FactoryItem): string => {
  const catColor = CATEGORY_COLORS[item.category] ?? '#64748b';
  const laneLabel = item.lane === 'improve' ? 'IMPROVE' : 'BUILD';
  const stamps = renderCheckStamps(item);
  const liveTime = formatClockTime(item.liveAt ?? item.updatedAt);

  let statusHtml = '';
  if (item.stage === 'intake') {
    statusHtml = `<span class="mf-status-pill mono mf-status-conflict">${escapeHtml(item.lane === 'improve' ? `SEEN ${item.occurrences}x` : 'QUEUED')}</span>`;
  } else if (item.stage === 'working') {
    statusHtml = `<span class="mf-status-pill mono mf-status-pass">${escapeHtml(subStageLabel(item))} · ${Math.max(0, Math.min(100, item.progressPct))}%</span>`;
  } else if (item.stage === 'review') {
    const cls = item.hasConflict ? 'mf-status-conflict' : item.verificationPassed ? 'mf-status-pass' : 'mf-status-fail';
    const icon = item.hasConflict ? '⚠' : item.verificationPassed ? '✓' : '✕';
    statusHtml = `<span class="mf-status-pill mono ${cls}">${icon} ${escapeHtml(subStageLabel(item))}</span>`;
  } else {
    const verb = item.lane === 'improve' ? 'LIVE' : 'MERGED';
    const repeatLabel = item.repeatsAfterLive === 0 ? '0 DEFECTS' : `${item.repeatsAfterLive} RECURRENCES`;
    statusHtml = `<span class="mf-status-pill mono mf-status-pass">✓ ${verb}${liveTime ? ` ${liveTime}` : ''}</span><span class="mono ${item.repeatsAfterLive === 0 ? 'mf-hover-ok' : 'mf-hover-err'}">${repeatLabel}</span>`;
  }

  return `
    <div class="mf-hover-top">
      <span class="mf-hover-num mono">#${item.number}</span>
      <span class="mf-lane-tag mf-lane-${item.lane}">${laneLabel}</span>
      <span class="mf-cat-tag"><span class="mf-cat-dot" style="background:${catColor}"></span>${escapeHtml(item.category)}</span>
    </div>
    <div class="mf-hover-title">${escapeHtml(item.title)}</div>
    ${stamps}
    ${item.assignedBotName ? `<div class="mf-hover-meta mono">Operator: ${escapeHtml(item.assignedBotName)}</div>` : ''}
    ${item.hasConflict && item.conflictReason ? `<div class="mf-hover-warn">${escapeHtml(item.conflictReason)}</div>` : ''}
    <div class="mf-hover-foot">
      <div class="mf-hover-statuses">${statusHtml}</div>
      <span class="mf-hover-cta mono">click →</span>
    </div>
  `;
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
        <div class="mf-console-left">
          <div class="mf-andon mf-andon-${andon.kind}" title="${escapeHtml(andon.label)}">
            <span class="mf-andon-led"></span>
            <span class="mono">${escapeHtml(andon.label)}</span>
          </div>
          <h1 class="mf-title">MomongaFactory</h1>
          <span class="mf-chip-stat mono" title="Active Momonga operator bays">${team.length} BAYS</span>
          <span class="mf-chip-stat mono" title="Defects per hour">DEF <strong class="mf-kpi-repeats">${kpis.repeatsPerHour}</strong></span>
          ${renderTrendSvg(trend)}
          <span class="mf-chip-stat mono" title="Shipped today">SHIPPED <strong class="mf-kpi-live">${liveToday}</strong></span>
          <span class="mf-chip-stat mono" title="Tickets at QA Gate">QA <strong class="${kpis.toApproveCount > 0 ? 'mf-kpi-approve' : ''}">${kpis.toApproveCount}</strong> (${eligibleInView.length})</span>
          ${activeBotFilter ? `<button type="button" class="mf-filter-chip" id="mf-clear-bot-filter">BAY: ${escapeHtml(activeBotFilter.botName)} ×</button>` : ''}
        </div>

        <div class="mf-console-actions">
          <input type="search" id="mf-search-input" class="mf-search-input mono" placeholder="Search #id / title…" value="${escapeHtml(state.searchQuery)}" aria-label="Search factory tickets" autocomplete="off" />
          <div class="mf-lane-switch" role="group" aria-label="Factory lane filter">
            ${laneTab('all', 'All')}
            ${laneTab('improve', 'Improve')}
            ${laneTab('build', 'Build')}
          </div>
          <select id="mf-max-concurrent-select" class="pill-select mono" title="Line concurrency cap">
            ${[1, 2, 3, 4, 6, 8, 12]
              .map((n) => `<option value="${n}"${config.maxConcurrent === n ? ' selected' : ''}>CAP ${n}</option>`)
              .join('')}
          </select>
          <button type="button" class="btn btn-sm" id="mf-add-mistake-btn">+ Defect</button>
          <button type="button" class="btn btn-sm btn-primary" id="mf-add-task-btn">+ Work Order</button>
          <button type="button" class="btn btn-sm" id="mf-toggle-auto-btn" title="Toggle automatic conveyor feed">
            Auto: ${config.autoDispatch ? 'ON' : 'OFF'}
          </button>
          <button type="button" class="btn btn-sm mf-halt-btn${snapshot.pausedEffective ? ' halted' : ''}" id="mf-pause-btn">
            ${snapshot.pausedEffective ? 'RESUME' : 'HALT LINE'}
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
  const eligibleCount = byStage.review.filter(isEligibleForBatchApprove).length;
  return `
    <section
      class="mf-floor-panel"
      aria-label="Full-screen 2.5D isometric software factory"
      data-floor-halted="${halted ? 'true' : 'false'}"
      data-gate-state="${gateOpen ? 'open' : 'closed'}"
      data-active-belt="${activeBelt ? 'true' : 'false'}"
      data-intake-count="${byStage.intake.length}"
      data-working-count="${byStage.working.length}"
      data-review-count="${byStage.review.length}"
      data-live-count="${byStage.live.length}"
    >
      <canvas class="mf-floor-canvas" role="img" aria-label="MomongaFactory live 2.5D isometric production floor"></canvas>
      <div class="mf-world-overlay">
        <button type="button" class="mf-gate-release-btn mono${eligibleCount > 0 && !halted ? ' ready' : ''}" id="mf-approve-all-btn" title="Release verified tickets at QA Gate" ${eligibleCount === 0 ? 'disabled' : ''}>
          Release ${eligibleCount}
        </button>
      </div>
      <div class="mf-hover-card hidden" role="tooltip"></div>
      <div class="mf-cam-controls" role="group" aria-label="Camera zoom controls">
        <button type="button" class="mf-cam-btn mono" id="mf-cam-out" title="Zoom out">−</button>
        <span class="mf-cam-pct mono" id="mf-cam-pct">100%</span>
        <button type="button" class="mf-cam-btn mono" id="mf-cam-in" title="Zoom in">+</button>
        <button type="button" class="mf-cam-btn mono" id="mf-cam-fit" title="Reset view">Fit</button>
      </div>
    </section>
  `;
};

export const renderFactoryBoardHtml = (snapshot: FactoryStatusSnapshot, state: FactoryBoardState): string => `
    <div class="mf-shell${snapshot.pausedEffective ? ' mf-halted' : ''}">
      ${renderFactoryConsoleHtml(snapshot, state)}
      ${renderFactoryFloorPanelHtml(snapshot, state)}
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
