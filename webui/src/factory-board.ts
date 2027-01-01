import { escapeHtml } from './markdown.ts';
import type {
  FactoryBotSlot,
  FactoryCategory,
  FactoryItem,
  FactoryLane,
  FactoryStage,
  FactoryStatusSnapshot,
  FactoryTrendBucket,
} from './types.ts';

export type FactoryLaneFilter = 'all' | FactoryLane;

export type FactoryBoardState = {
  readonly laneFilter: FactoryLaneFilter;
  readonly botFilterId: string | undefined;
  readonly selectedItemId: string | undefined;
  readonly clockText: string;
  readonly isDaytime: boolean;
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
      intake: 'Mistakes',
      working: 'Writing the rule',
      review: 'Your yes',
      live: 'Rules live',
    };
  }
  if (lane === 'build') {
    return {
      intake: 'Backlog',
      working: 'Building & Verifying',
      review: 'Your yes',
      live: 'Shipped',
    };
  }
  return {
    intake: 'Mistakes / Backlog',
    working: 'Writing / Building',
    review: 'Your yes',
    live: 'Rules live / Shipped',
  };
};

const subStageLabel = (item: FactoryItem): string => {
  if (item.subStage === 'finding_cause') return 'Finding the cause';
  if (item.subStage === 'writing') return item.lane === 'improve' ? 'Writing the rule' : 'Implementing changes';
  if (item.subStage === 'verifying') return item.lane === 'improve' ? 'Testing on old tasks' : 'Verifying oracles & merge';
  if (item.subStage === 'retry_wait') return `Retry wait (${item.retryCount}/3)`;
  if (item.subStage === 'ready_for_approval') {
    return item.hasConflict ? 'Conflict detected' : item.verificationPassed ? 'Test passed' : 'Verification failed';
  }
  if (item.subStage === 'deployed') return item.lane === 'improve' ? 'Rule live' : 'Shipped';
  if (item.subStage === 'rejected') return 'Rejected';
  if (item.subStage === 'failed') return 'Failed';
  return 'Queued';
};

const formatClockTime = (iso: string | undefined): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const renderTeamSlot = (slot: FactoryBotSlot, activeFilterId: string | undefined): string => {
  const color = botColorFor(slot.botName);
  const selected = activeFilterId === slot.botId;
  const radius = 19;
  const circumference = 2 * Math.PI * radius;
  const pct = Math.max(0, Math.min(100, slot.progressPct));
  const dashOffset = circumference * (1 - pct / 100);
  const shortLabel = slot.botName.length > 10 ? `${slot.botName.slice(0, 9)}…` : slot.botName;
  const badge = slot.busy
    ? `
      <span class="mf-ring-wrap" aria-label="${escapeHtml(slot.botName)} working on item #${slot.activeItemNumber ?? ''} (${pct}%)">
        <svg class="mf-ring-svg" viewBox="0 0 46 46" aria-hidden="true">
          <circle cx="23" cy="23" r="${radius}" fill="var(--bg-elev-2)" stroke="var(--border)" stroke-width="3.2"/>
          <circle cx="23" cy="23" r="${radius}" fill="none" stroke="${color}" stroke-width="3.2" stroke-linecap="round"
            stroke-dasharray="${circumference.toFixed(2)}" stroke-dashoffset="${dashOffset.toFixed(2)}"
            transform="rotate(-90 23 23)"/>
        </svg>
        <span class="mf-ring-num mono">${slot.activeItemNumber !== undefined ? `#${slot.activeItemNumber}` : `${pct}%`}</span>
      </span>
    `
    : `
      <span class="mf-bot-avatar" style="--mf-bot-color:${color}" aria-hidden="true">
        <svg viewBox="0 0 36 36" width="32" height="32">
          <rect x="4" y="6" width="28" height="24" rx="10" fill="${color}" fill-opacity="0.92"/>
          <circle cx="13.5" cy="17.5" r="2.2" fill="#ffffff"/>
          <circle cx="22.5" cy="17.5" r="2.2" fill="#ffffff"/>
          <path d="M14 23.2c2 1.3 6 1.3 8 0" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-opacity="0.9"/>
        </svg>
        ${slot.paused ? '<span class="mf-bot-pause-dot" title="Paused"></span>' : ''}
      </span>
    `;
  return `
    <button type="button" class="mf-team-slot${selected ? ' selected' : ''}${slot.paused ? ' paused' : ''}" data-factory-bot-filter="${escapeHtml(slot.botId)}" title="${escapeHtml(slot.botName)} · ${slot.busy ? `working #${slot.activeItemNumber ?? ''}` : slot.paused ? 'paused' : 'idle'} · ${slot.completedCount} done">
      ${badge}
      <span class="mf-team-name">${escapeHtml(shortLabel)}</span>
    </button>
  `;
};

export const renderTrendSvg = (trend: readonly FactoryTrendBucket[]): string => {
  const buckets = trend.length > 0 ? trend.slice(-12) : [{ hourKey: '0', label: '00:00', repeats: 0, liveRules: 0, shippedBuilds: 0 }];
  const w = 248;
  const h = 92;
  const padL = 8;
  const padR = 8;
  const padT = 10;
  const padB = 22;
  const chartW = w - padL - padR;
  const chartH = h - padT - padB;
  const maxBar = Math.max(1, ...buckets.map((b) => b.repeats));
  const maxLine = Math.max(1, ...buckets.map((b) => b.liveRules + b.shippedBuilds));
  const step = chartW / buckets.length;
  const barW = Math.max(4, Math.min(14, step - 4));

  const bars = buckets
    .map((b, i) => {
      const bh = (b.repeats / maxBar) * chartH;
      const x = padL + i * step + (step - barW) / 2;
      const y = padT + (chartH - bh);
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(bh, b.repeats > 0 ? 2 : 1).toFixed(1)}" rx="2" fill="var(--error)" fill-opacity="${b.repeats > 0 ? '0.62' : '0.18'}"><title>${escapeHtml(b.label)}: ${b.repeats} repeats</title></rect>`;
    })
    .join('');

  const points = buckets
    .map((b, i) => {
      const total = b.liveRules + b.shippedBuilds;
      const x = padL + i * step + step / 2;
      const y = padT + chartH - (total / maxLine) * chartH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const labelIndices =
    buckets.length === 1
      ? [0]
      : buckets.length === 2
        ? [0, 1]
        : [0, Math.floor(buckets.length / 2), buckets.length - 1];
  const xLabels = labelIndices
    .map((bucketIdx) => {
      const b = buckets[bucketIdx]!;
      const x =
        buckets.length === 1
          ? w / 2
          : bucketIdx === 0
            ? padL
            : bucketIdx === buckets.length - 1
              ? w - padR
              : w / 2;
      const anchor =
        buckets.length === 1
          ? 'middle'
          : bucketIdx === 0
            ? 'start'
            : bucketIdx === buckets.length - 1
              ? 'end'
              : 'middle';
      return `<text x="${x}" y="${h - 4}" text-anchor="${anchor}" class="mf-chart-label">${escapeHtml(b.label.slice(0, 2))}</text>`;
    })
    .join('');

  return `
    <svg class="mf-trend-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Repeat mistakes and live rules trend">
      <line x1="${padL}" y1="${padT + chartH}" x2="${w - padR}" y2="${padT + chartH}" stroke="var(--border)" stroke-width="1"/>
      ${bars}
      <polyline points="${points}" fill="none" stroke="var(--text)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.82"/>
      ${xLabels}
    </svg>
  `;
};

const renderCard = (item: FactoryItem, selectedId: string | undefined): string => {
  const catColor = CATEGORY_COLORS[item.category] ?? '#64748b';
  const lanePill = `<span class="mf-lane-tag mf-lane-${item.lane}">${item.lane === 'improve' ? 'Improve' : 'Build'}</span>`;
  const catBadge = `<span class="mf-cat-tag"><span class="mf-cat-dot" style="background:${catColor}"></span>${escapeHtml(item.category)}</span>`;
  const botColor = item.assignedBotName ? botColorFor(item.assignedBotName) : undefined;
  const botMini = item.assignedBotName
    ? `<span class="mf-card-bot-dot" style="background:${botColor}" title="${escapeHtml(item.assignedBotName)}">${escapeHtml(item.assignedBotName.slice(0, 1).toUpperCase())}</span>`
    : '';
  const selected = selectedId === item.id;

  let footer = '';
  if (item.stage === 'intake') {
    const label = item.lane === 'improve'
      ? `Seen ${item.occurrences} ${item.occurrences === 1 ? 'time' : 'times'}`
      : item.assignedBotName
        ? `Assigned: ${item.assignedBotName}`
        : 'Waiting for bot';
    footer = `<div class="mf-card-foot"><span class="mf-foot-warn">${escapeHtml(label)}</span>${botMini}</div>`;
  } else if (item.stage === 'working') {
    const pct = Math.max(4, Math.min(100, item.progressPct));
    footer = `
      <div class="mf-card-progress-text">${escapeHtml(subStageLabel(item))}</div>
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
    const linkLabel = item.lane === 'improve' ? 'view rule' : 'view diff';
    footer = `
      <div class="mf-card-foot">
        <span class="mf-status-pill ${statusClass}">${statusIcon} ${escapeHtml(statusLabel)}</span>
        <span class="mf-card-link">${linkLabel}</span>
      </div>
    `;
  } else {
    const liveTime = formatClockTime(item.liveAt ?? item.updatedAt);
    const liveVerb = item.lane === 'improve' ? 'Live' : 'Shipped';
    const repeatLabel = item.repeatsAfterLive === 0 ? '0 repeats' : `${item.repeatsAfterLive} repeats`;
    const repeatClass = item.repeatsAfterLive === 0 ? 'mf-repeat-zero' : 'mf-repeat-nonzero';
    footer = `
      <div class="mf-card-foot">
        <span class="mf-status-pill mf-status-pass">✓ ${liveVerb}${liveTime ? ` ${liveTime}` : ''}</span>
        <span class="${repeatClass}">${repeatLabel}</span>
      </div>
    `;
  }

  return `
    <button type="button" class="mf-card mf-card-${item.stage}${item.hasConflict ? ' has-conflict' : ''}${selected ? ' selected' : ''}" data-factory-item-id="${escapeHtml(item.id)}">
      <div class="mf-card-top">
        <span class="mf-card-num mono">#${item.number}</span>
        ${lanePill}
        ${catBadge}
      </div>
      <div class="mf-card-title">${escapeHtml(item.title)}</div>
      ${footer}
    </button>
  `;
};

export const renderFactoryBoardHtml = (snapshot: FactoryStatusSnapshot, state: FactoryBoardState): string => {
  const { config, kpis, team, trend } = snapshot;
  const titles = columnTitlesForLane(state.laneFilter);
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
  const eligibleInView = byStage.review.filter(isEligibleForBatchApprove);
  const liveToday = kpis.rulesLiveToday + kpis.shippedToday;
  const activeBotFilter = state.botFilterId ? team.find((s) => s.botId === state.botFilterId) : undefined;
  const approveLabel = eligibleInView.length > 0 ? `Approve ${eligibleInView.length}` : 'Approve 0';

  const laneTab = (id: FactoryLaneFilter, label: string): string =>
    `<button type="button" class="mf-lane-btn${state.laneFilter === id ? ' active' : ''}" data-factory-lane="${id}">${label}</button>`;

  const colHeaderDot: Record<FactoryStage, string> = {
    intake: 'var(--error)',
    working: 'var(--accent-strong)',
    review: 'var(--warning)',
    live: 'var(--success)',
  };

  return `
    <div class="mf-shell">
      <div class="mf-header">
        <div class="mf-header-left">
          <div class="mf-title-row">
            <h1 class="mf-title">MomongaFactory</h1>
            ${snapshot.pausedEffective ? `<span class="mf-paused-badge">Paused${config.pausedReason ? `: ${escapeHtml(config.pausedReason)}` : ''}</span>` : ''}
            ${activeBotFilter ? `<button type="button" class="mf-filter-chip" id="mf-clear-bot-filter">Bot: ${escapeHtml(activeBotFilter.botName)} ×</button>` : ''}
          </div>
          <div class="mf-subtitle">
            <span>${team.length} bots</span>
            <span>·</span>
            <span>Shared rules</span>
            <span>·</span>
            <span>${config.autoDispatch ? `Auto-dispatch (${config.maxConcurrent})` : 'Manual dispatch'}</span>
          </div>
        </div>
        <div class="mf-header-right">
          <div class="mf-lane-switch" role="group" aria-label="Factory lane filter">
            ${laneTab('all', 'All')}
            ${laneTab('improve', 'Improve')}
            ${laneTab('build', 'Build')}
          </div>
          <button type="button" class="btn btn-sm" id="mf-add-mistake-btn">+ Log Mistake</button>
          <button type="button" class="btn btn-sm btn-primary" id="mf-add-task-btn">+ Add Task</button>
          <button type="button" class="btn btn-sm" id="mf-toggle-auto-btn" title="Toggle automatic dispatch">
            Auto: ${config.autoDispatch ? 'ON' : 'OFF'}
          </button>
          <button type="button" class="btn btn-sm${snapshot.pausedEffective ? ' btn-primary' : ''}" id="mf-pause-btn">
            ${snapshot.pausedEffective ? 'Resume' : 'Pause'}
          </button>
          <div class="mf-clock mono" title="Local clock">
            <span aria-hidden="true">${state.isDaytime ? '☀' : '☾'}</span>
            <span>${escapeHtml(state.clockText)}</span>
          </div>
        </div>
      </div>

      <div class="mf-body">
        <aside class="mf-rail">
          <div class="mf-kpi-row">
            <div class="mf-kpi-card">
              <div class="mf-kpi-label">Repeats/hour</div>
              <div class="mf-kpi-value mf-kpi-repeats">${kpis.repeatsPerHour}</div>
            </div>
            <div class="mf-kpi-card">
              <div class="mf-kpi-label">Live today</div>
              <div class="mf-kpi-value mf-kpi-live">${liveToday}</div>
              <div class="mf-kpi-sub">${kpis.rulesLiveToday}r · ${kpis.shippedToday}b</div>
            </div>
            <div class="mf-kpi-card">
              <div class="mf-kpi-label">To approve</div>
              <div class="mf-kpi-value${kpis.toApproveCount > 0 ? ' mf-kpi-approve' : ''}">${kpis.toApproveCount}</div>
            </div>
          </div>

          <section class="mf-panel">
            <div class="mf-panel-head">
              <span class="mf-panel-title">Team</span>
              <span class="mf-panel-sub">each bot fixes its own mistakes</span>
            </div>
            ${
              team.length === 0
                ? '<div class="mf-empty-hint">No bots yet. Create bots in MomongaBot to staff the factory.</div>'
                : `<div class="mf-team-grid">${team.map((slot) => renderTeamSlot(slot, state.botFilterId)).join('')}</div>`
            }
          </section>

          <section class="mf-panel">
            <div class="mf-panel-head">
              <span class="mf-panel-title">Repeat mistakes</span>
              <span class="mf-chart-legend">
                <span class="mf-legend-item"><i class="mf-dot-bar"></i>per hour</span>
                <span class="mf-legend-item"><i class="mf-dot-line"></i>rules live</span>
              </span>
            </div>
            ${renderTrendSvg(trend)}
          </section>

          <section class="mf-panel mf-concurrency-panel">
            <label class="mf-concurrency-label" for="mf-max-concurrent-select">Max parallel workers</label>
            <select id="mf-max-concurrent-select" class="pill-select">
              ${[1, 2, 3, 4, 6, 8, 12]
                .map((n) => `<option value="${n}"${config.maxConcurrent === n ? ' selected' : ''}>${n}</option>`)
                .join('')}
            </select>
          </section>
        </aside>

        <div class="mf-kanban">
          <section class="mf-col">
            <div class="mf-col-head">
              <span class="mf-col-dot" style="background:${colHeaderDot.intake}"></span>
              <span class="mf-col-title">${escapeHtml(titles.intake)}</span>
              <span class="mf-col-count mono">${byStage.intake.length}</span>
            </div>
            <div class="mf-col-list">
              ${byStage.intake.length === 0 ? '<div class="mf-col-empty">Nothing queued.</div>' : byStage.intake.map((it) => renderCard(it, state.selectedItemId)).join('')}
            </div>
          </section>

          <section class="mf-col">
            <div class="mf-col-head">
              <span class="mf-col-dot" style="background:${colHeaderDot.working}"></span>
              <span class="mf-col-title">${escapeHtml(titles.working)}</span>
              <span class="mf-col-count mono">${byStage.working.length}</span>
            </div>
            <div class="mf-col-list">
              ${byStage.working.length === 0 ? '<div class="mf-col-empty">Idle.</div>' : byStage.working.map((it) => renderCard(it, state.selectedItemId)).join('')}
            </div>
          </section>

          <section class="mf-col mf-col-review">
            <div class="mf-col-head">
              <span class="mf-col-dot" style="background:${colHeaderDot.review}"></span>
              <span class="mf-col-title">${escapeHtml(titles.review)}</span>
              <button type="button" class="mf-approve-all-btn" id="mf-approve-all-btn" ${eligibleInView.length === 0 ? 'disabled' : ''}>
                ${approveLabel}
              </button>
            </div>
            <div class="mf-col-list">
              ${byStage.review.length === 0 ? '<div class="mf-col-empty">All caught up.</div>' : byStage.review.map((it) => renderCard(it, state.selectedItemId)).join('')}
            </div>
          </section>

          <section class="mf-col">
            <div class="mf-col-head">
              <span class="mf-col-dot" style="background:${colHeaderDot.live}"></span>
              <span class="mf-col-title">${escapeHtml(titles.live)}</span>
              <span class="mf-col-today mono">+${liveToday} today</span>
            </div>
            <div class="mf-col-list">
              ${byStage.live.length === 0 ? '<div class="mf-col-empty">Nothing shipped yet.</div>' : byStage.live.map((it) => renderCard(it, state.selectedItemId)).join('')}
            </div>
          </section>
        </div>
      </div>
    </div>
  `;
};

export const renderFactoryDrawerHtml = (item: FactoryItem, team: readonly FactoryBotSlot[]): string => {
  const canApprove = item.stage === 'review' && item.verificationPassed && !item.hasConflict;
  const botOptions = [
    '<option value="">Auto-assign bot</option>',
    ...team.map((s) => `<option value="${escapeHtml(s.botId)}"${item.assignedBotId === s.botId ? ' selected' : ''}>${escapeHtml(s.botName)}</option>`),
  ].join('');
  return `
    <div class="mf-drawer-backdrop" id="mf-drawer-backdrop"></div>
    <aside class="mf-drawer" role="dialog" aria-label="Factory item #${item.number}">
      <div class="mf-drawer-head">
        <div>
          <div class="mf-drawer-eyebrow">
            <span class="mono">#${item.number}</span>
            <span class="mf-lane-tag mf-lane-${item.lane}">${item.lane === 'improve' ? 'Improve' : 'Build'}</span>
            <span class="mf-cat-tag">${escapeHtml(item.category)}</span>
          </div>
          <h2 class="mf-drawer-title">${escapeHtml(item.title)}</h2>
        </div>
        <button type="button" class="btn btn-sm" id="mf-drawer-close">Close</button>
      </div>

      <div class="mf-drawer-body">
        <div class="mf-detail-meta">
          <div><span class="mf-meta-k">Stage</span><span class="mf-meta-v">${escapeHtml(item.stage)} / ${escapeHtml(subStageLabel(item))}</span></div>
          <div><span class="mf-meta-k">Bot</span><span class="mf-meta-v">${escapeHtml(item.assignedBotName ?? 'Unassigned')}</span></div>
          <div><span class="mf-meta-k">Occurrences</span><span class="mf-meta-v mono">${item.occurrences}</span></div>
          <div><span class="mf-meta-k">Folder</span><span class="mf-meta-v mono mf-truncate" title="${escapeHtml(item.cwd)}">${escapeHtml(item.cwd)}</span></div>
          ${item.branch ? `<div><span class="mf-meta-k">Branch</span><span class="mf-meta-v mono">${escapeHtml(item.branch)}</span></div>` : ''}
          ${item.appliedRuleId ? `<div><span class="mf-meta-k">Live rule</span><span class="mf-meta-v mono">${escapeHtml(item.appliedRuleId)}</span></div>` : ''}
        </div>

        ${item.hasConflict ? `<div class="mf-alert mf-alert-warn"><strong>Conflict:</strong> ${escapeHtml(item.conflictReason ?? 'Merge or rule conflict detected.')}</div>` : ''}
        ${item.lastError ? `<div class="mf-alert mf-alert-err"><strong>Last error:</strong> ${escapeHtml(item.lastError)}</div>` : ''}

        <div class="mf-detail-section">
          <h3>Description</h3>
          <p class="mf-detail-text">${escapeHtml(item.description || 'No additional description.')}</p>
        </div>

        ${
          item.draftRule
            ? `<div class="mf-detail-section"><h3>Draft rule (${escapeHtml(item.draftRule.scope)})</h3><div class="mf-code-box mf-rule-box mono"><div class="mf-rule-target">target: ${escapeHtml(item.draftRule.target)}</div><div>${escapeHtml(item.draftRule.text)}</div></div></div>`
            : ''
        }

        ${
          item.diffSummary
            ? `
          <div class="mf-detail-section">
            <h3>Diff summary</h3>
            <pre class="mf-code-box mono">${escapeHtml(item.diffSummary)}</pre>
          </div>
        `
            : ''
        }

        <div class="mf-detail-section">
          <h3>Verification checks</h3>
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
          <button type="button" class="btn btn-sm btn-primary" id="mf-dispatch-btn">Dispatch now</button>
        `
            : ''
        }
        ${
          item.stage === 'review'
            ? `
          <button type="button" class="btn btn-sm btn-primary" id="mf-approve-btn" ${canApprove ? '' : 'disabled title="Item must pass verification with no conflicts before approval."'}>Approve</button>
          <button type="button" class="btn btn-sm" id="mf-requeue-btn">Request revision</button>
          <button type="button" class="btn btn-sm mf-btn-danger" id="mf-reject-btn">Reject</button>
        `
            : ''
        }
        <button type="button" class="btn btn-sm mf-btn-danger-ghost" id="mf-delete-btn">Delete</button>
      </div>
    </aside>
  `;
};
