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

const crateStrokeColor = (item: FactoryItem): string => {
  if (item.stage === 'live') return 'var(--success)';
  if (item.stage === 'review') {
    if (item.hasConflict) return 'var(--warning)';
    return item.verificationPassed ? 'var(--success)' : 'var(--error)';
  }
  return item.lane === 'improve' ? 'var(--warning)' : 'var(--user)';
};

const renderFloorCrate = (item: FactoryItem, x: number, y: number, selectedId: string | undefined, statusLed?: string): string => {
  const stroke = crateStrokeColor(item);
  const selected = selectedId === item.id;
  const laneFill = item.lane === 'improve' ? 'var(--warning)' : 'var(--user)';
  return `
    <g class="mf-floor-crate${selected ? ' selected' : ''}" data-factory-item-id="${escapeHtml(item.id)}" role="button" tabindex="0" aria-label="Item #${item.number}: ${escapeHtml(item.title)}" transform="translate(${x}, ${y})">
      <title>#${item.number} (${item.lane}) · ${escapeHtml(item.title)}</title>
      <rect x="0" y="0" width="52" height="30" rx="5" fill="var(--bg-elev)" stroke="${selected ? 'var(--accent-strong)' : stroke}" stroke-width="${selected ? '2.4' : '1.6'}"/>
      <rect x="0" y="0" width="7" height="30" rx="3" fill="${laneFill}" fill-opacity="0.9"/>
      <rect x="5" y="0" width="2" height="30" fill="${laneFill}" fill-opacity="0.9"/>
      <text x="29" y="19" text-anchor="middle" class="mf-floor-crate-text mono">#${item.number}</text>
      ${statusLed ? `<circle cx="44" cy="7" r="3" fill="${statusLed}"/>` : ''}
    </g>
  `;
};

const renderOverflowPill = (x: number, y: number, extra: number): string =>
  extra > 0
    ? `<g transform="translate(${x}, ${y})"><rect x="0" y="0" width="32" height="18" rx="9" fill="var(--bg-hover)" stroke="var(--border)" stroke-width="1"/><text x="16" y="12.5" text-anchor="middle" class="mf-floor-meta mono">+${extra}</text></g>`
    : '';

export const renderFactoryFloorSvg = (
  snapshot: FactoryStatusSnapshot,
  state: FactoryBoardState,
  byStage: Record<FactoryStage, readonly FactoryItem[]>,
): string => {
  const halted = snapshot.pausedEffective;
  const activeBelt = !halted && (byStage.intake.length > 0 || byStage.working.length > 0 || byStage.live.length > 0);
  const gateOpen = byStage.review.length === 0;
  const eligibleCount = byStage.review.filter(isEligibleForBatchApprove).length;
  const titles = columnTitlesForLane(state.laneFilter);

  const chevrons: string[] = [];
  for (let cx = 24; cx < 1260; cx += 44) {
    chevrons.push(`<path d="M${cx} 124 L${cx + 8} 131 L${cx} 138" fill="none" stroke="var(--text-muted)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.45"/>`);
  }

  const rollers: string[] = [];
  for (let rx = 38; rx <= 1246; rx += 56) {
    rollers.push(`<circle cx="${rx}" cy="145" r="3.4" fill="var(--bg-elev)" stroke="var(--border)" stroke-width="1.4"/>`);
  }

  // 01 INTAKE crates (left-to-right near hopper)
  const intakeShown = byStage.intake.slice(0, 3);
  const intakeExtra = byStage.intake.length - intakeShown.length;
  const intakeCrates = intakeShown
    .map((it, idx) => renderFloorCrate(it, 174 - idx * 60, 91, state.selectedItemId))
    .join('');

  // 02 ASSEMBLY Operator Bays (up to 4)
  const visibleBots = snapshot.team.slice(0, 4);
  const extraBots = Math.max(0, snapshot.team.length - visibleBots.length);
  const bayAreaX = 278;
  const bayAreaW = 456;
  const bayCount = Math.max(1, visibleBots.length);
  const bayGap = 10;
  const bayW = Math.min(118, Math.floor((bayAreaW - bayGap * (bayCount - 1)) / bayCount));
  const totalBaysW = bayW * visibleBots.length + bayGap * Math.max(0, visibleBots.length - 1);
  const bayStartX = bayAreaX + Math.floor((bayAreaW - totalBaysW) / 2);

  const operatorBays =
    visibleBots.length === 0
      ? `<text x="506" y="72" text-anchor="middle" class="mf-floor-meta">No operator bays assigned — add a bot in MomongaBot</text>`
      : visibleBots
          .map((slot, idx) => {
            const x = bayStartX + idx * (bayW + bayGap);
            const selected = state.botFilterId === slot.botId;
            const color = botColorFor(slot.botName);
            const led = slot.paused ? 'var(--warning)' : slot.busy ? 'var(--accent-strong)' : 'var(--success)';
            const pct = Math.max(0, Math.min(100, slot.progressPct));
            const barW = Math.max(0, bayW - 18);
            const fillW = Math.round((barW * pct) / 100);
            const label = shortText(slot.botName, 11);
            const armX = x + Math.floor(bayW / 2);
            const arm = slot.busy
              ? `<g class="mf-gantry-arm${halted ? '' : ' active'}">
                   <line x1="${armX}" y1="84" x2="${armX}" y2="108" stroke="${color}" stroke-width="3" stroke-linecap="round"/>
                   <rect x="${armX - 7}" y="103" width="14" height="6" rx="2" fill="${color}"/>
                   <circle cx="${armX}" cy="111" r="2.6" fill="var(--accent-strong)"/>
                 </g>`
              : `<line x1="${armX}" y1="84" x2="${armX}" y2="96" stroke="var(--border)" stroke-width="2" stroke-dasharray="3 2"/>`;
            const statusText = slot.paused
              ? 'PAUSED'
              : slot.activeItemNumber !== undefined
                ? `#${slot.activeItemNumber} · ${pct}%`
                : slot.busy
                  ? 'ACTIVE'
                  : 'READY';
            return `
              <g class="mf-bay-slot${selected ? ' selected' : ''}${slot.paused ? ' paused' : ''}" data-factory-bot-filter="${escapeHtml(slot.botId)}" role="button" tabindex="0" aria-label="Filter by bot ${escapeHtml(slot.botName)}">
                <title>${escapeHtml(slot.botName)} (${slot.role}) · ${statusText} · ${slot.completedCount} done</title>
                <rect x="${x}" y="38" width="${bayW}" height="46" rx="7" fill="var(--bg-elev)" stroke="${selected ? 'var(--accent-strong)' : slot.busy ? color : 'var(--border)'}" stroke-width="${selected ? '2.2' : '1.4'}"/>
                <circle cx="${x + 12}" cy="52" r="3.6" fill="${led}" class="${slot.busy && !halted ? 'mf-led-pulse' : ''}"/>
                <text x="${x + 21}" y="55" class="mf-floor-bay-name">${escapeHtml(label)}</text>
                <text x="${x + 9}" y="70" class="mf-floor-bay-status mono">${escapeHtml(statusText)}</text>
                <rect x="${x + 9}" y="75" width="${barW}" height="4" rx="2" fill="var(--bg-hover)"/>
                <rect x="${x + 9}" y="75" width="${slot.busy ? Math.max(4, fillW) : 0}" height="4" rx="2" fill="${color}"/>
                ${arm}
              </g>
            `;
          })
          .join('');

  // Working crates centered beneath assembly gantry
  const workingShown = byStage.working.slice(0, 4);
  const workingExtra = byStage.working.length - workingShown.length;
  const workingCrates = workingShown
    .map((it, idx) => {
      const slotIdx = visibleBots.findIndex((b) => b.botId === it.assignedBotId);
      const cx =
        slotIdx >= 0
          ? bayStartX + slotIdx * (bayW + bayGap) + Math.floor((bayW - 52) / 2)
          : 310 + idx * 96;
      return renderFloorCrate(it, cx, 91, state.selectedItemId, halted ? 'var(--warning)' : 'var(--accent-strong)');
    })
    .join('');

  // 03 QA GATE inspected crates + vertical drop-gate
  const reviewShown = byStage.review.slice(0, 3);
  const reviewExtra = byStage.review.length - reviewShown.length;
  const reviewCrates = reviewShown
    .map((it, idx) => {
      const led = it.hasConflict ? 'var(--warning)' : it.verificationPassed ? 'var(--success)' : 'var(--error)';
      return renderFloorCrate(it, 888 - idx * 58, 91, state.selectedItemId, led);
    })
    .join('');

  const barrierStateClass = gateOpen ? 'open' : 'closed';
  const gateLamp = gateOpen ? 'var(--success)' : eligibleCount > 0 ? 'var(--warning)' : 'var(--error)';

  // 04 DISPATCH outbound crates
  const liveShown = byStage.live.slice(0, 3);
  const liveExtra = byStage.live.length - liveShown.length;
  const liveCrates = liveShown
    .map((it, idx) => renderFloorCrate(it, 1026 + idx * 58, 91, state.selectedItemId, 'var(--success)'))
    .join('');

  return `
    <svg class="mf-floor-svg${halted ? ' halted' : ''}" viewBox="0 0 1280 180" role="img" aria-label="MomongaFactory live production floor">
      <defs>
        <pattern id="mf-dot-grid" width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="1" fill="var(--border)" fill-opacity="0.6"/>
        </pattern>
        <pattern id="mf-hazard-stripe" width="16" height="16" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="8" height="16" fill="var(--warning)" fill-opacity="0.32"/>
          <rect x="8" width="8" height="16" fill="var(--bg-elev-2)"/>
        </pattern>
        <pattern id="mf-barrier-stripe" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="5" height="10" fill="var(--warning)"/>
          <rect x="5" width="5" height="10" fill="#1f2328"/>
        </pattern>
        <clipPath id="mf-belt-clip">
          <rect x="18" y="121" width="1244" height="20" rx="5"/>
        </clipPath>
      </defs>

      <!-- Floor blueprint grid -->
      <rect x="0" y="0" width="1280" height="180" rx="10" fill="var(--bg-elev-2)"/>
      <rect x="0" y="0" width="1280" height="180" rx="10" fill="url(#mf-dot-grid)"/>

      <!-- 4 Station Bay Zones -->
      <rect x="14" y="10" width="234" height="160" rx="8" fill="none" stroke="var(--border)" stroke-dasharray="4 4"/>
      <rect x="262" y="10" width="486" height="160" rx="8" fill="none" stroke="var(--border)" stroke-dasharray="4 4"/>
      <rect x="762" y="10" width="236" height="160" rx="8" fill="none" stroke="${gateOpen ? 'var(--border)' : 'var(--warning)'}" stroke-opacity="${gateOpen ? '1' : '0.65'}" stroke-dasharray="4 4"/>
      <rect x="1012" y="10" width="254" height="160" rx="8" fill="none" stroke="var(--success)" stroke-opacity="0.45" stroke-dasharray="4 4"/>

      <!-- Zone Labels -->
      <text x="26" y="26" class="mf-floor-zone mono">01 · ${escapeHtml(titles.intake.toUpperCase())}</text>
      <text x="236" y="26" text-anchor="end" class="mf-floor-zone-count mono">${byStage.intake.length}</text>

      <text x="274" y="26" class="mf-floor-zone mono">02 · ${escapeHtml(titles.working.toUpperCase())}</text>
      <text x="736" y="26" text-anchor="end" class="mf-floor-zone-count mono">${byStage.working.length}${extraBots > 0 ? ` (+${extraBots} bay)` : ''}</text>

      <text x="774" y="26" class="mf-floor-zone mono">03 · ${escapeHtml(titles.review.toUpperCase())}</text>
      <text x="986" y="26" text-anchor="end" class="mf-floor-zone-count mono">${byStage.review.length}</text>

      <text x="1024" y="26" class="mf-floor-zone mono">04 · ${escapeHtml(titles.live.toUpperCase())}</text>
      <text x="1254" y="26" text-anchor="end" class="mf-floor-zone-count mono">${byStage.live.length}</text>

      <!-- 01 Intake Hopper Chute -->
      <path d="M40 38 L108 38 L92 66 L56 66 Z" fill="var(--bg-elev)" stroke="var(--border)" stroke-width="1.5"/>
      <line x1="60" y1="66" x2="60" y2="82" stroke="var(--border)" stroke-width="1.4" stroke-dasharray="2 2"/>
      <line x1="88" y1="66" x2="88" y2="82" stroke="var(--border)" stroke-width="1.4" stroke-dasharray="2 2"/>
      <text x="74" y="56" text-anchor="middle" class="mf-floor-meta mono">FEED</text>

      <!-- 02 Overhead Gantry Rail -->
      <rect x="276" y="31" width="458" height="4" rx="2" fill="var(--border)"/>

      <!-- 03 QA Scanner Arch -->
      <rect x="962" y="34" width="22" height="10" rx="3" fill="var(--bg-elev)" stroke="var(--border)" stroke-width="1.5"/>
      <rect x="969" y="44" width="8" height="77" rx="2" fill="var(--bg-elev)" stroke="var(--border)" stroke-width="1.2"/>
      <circle cx="973" cy="39" r="3" fill="${gateLamp}" class="${!gateOpen && !halted ? 'mf-led-pulse' : ''}"/>
      <rect x="944" y="44" width="25" height="76" fill="${gateLamp}" fill-opacity="${gateOpen ? '0.04' : '0.09'}"/>

      <!-- 04 Dispatch Outbound Arch -->
      <rect x="1216" y="52" width="36" height="68" rx="6" fill="var(--success-bg)" stroke="var(--success)" stroke-width="1.5" stroke-opacity="0.7"/>
      <text x="1234" y="74" text-anchor="middle" class="mf-floor-out mono">OUT</text>
      <path d="M1227 90 L1232 95 L1242 84" fill="none" stroke="var(--success)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>

      <!-- Conveyor Belt Deck -->
      <rect x="18" y="121" width="1244" height="20" rx="5" fill="${halted ? 'url(#mf-hazard-stripe)' : 'var(--bg-hover)'}" stroke="${halted ? 'var(--warning)' : 'var(--border)'}" stroke-width="1.5"/>
      <g clip-path="url(#mf-belt-clip)">
        <g class="${activeBelt ? 'mf-belt-moving' : ''}">
          ${chevrons.join('')}
        </g>
      </g>
      <rect x="18" y="142" width="1244" height="7" rx="3" fill="var(--bg-elev)" stroke="var(--border)" stroke-width="1.2"/>
      ${rollers.join('')}

      <!-- Operator Bays & Crates -->
      ${operatorBays}
      ${intakeCrates}
      ${renderOverflowPill(208, 66, intakeExtra)}
      ${workingCrates}
      ${renderOverflowPill(706, 66, workingExtra)}
      ${reviewCrates}
      ${renderOverflowPill(772, 66, reviewExtra)}
      ${liveCrates}
      ${renderOverflowPill(1176, 66, liveExtra)}

      <!-- QA Gate Physical Drop-Barrier -->
      <g class="mf-barrier-arm ${barrierStateClass}">
        <rect x="958" y="64" width="10" height="57" rx="2.5" fill="url(#mf-barrier-stripe)" stroke="var(--border)" stroke-width="1.2"/>
        <rect x="955" y="114" width="16" height="7" rx="2" fill="var(--warning)" stroke="var(--border)" stroke-width="1"/>
      </g>

      <!-- Floor Footer Caption -->
      <text x="26" y="162" class="mf-floor-meta mono">${halted ? 'CONVEYOR STOPPED · CLICK RESUME LINE TO FEED' : 'CLICK ANY BAY OR CRATE TO FILTER / INSPECT'}</text>
      <text x="1254" y="162" text-anchor="end" class="mf-floor-meta mono">${gateOpen ? 'QA GATE: OPEN' : `QA GATE: ${eligibleCount}/${byStage.review.length} READY`}</text>

      ${
        halted
          ? `<g transform="translate(532, 118)">
               <rect x="0" y="0" width="216" height="26" rx="5" fill="var(--bg-elev)" stroke="var(--warning)" stroke-width="1.8"/>
               <text x="108" y="17" text-anchor="middle" class="mf-floor-halted-text mono">⚠ LINE HALTED</text>
             </g>`
          : ''
      }
    </svg>
  `;
};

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
  const andon = andonStatusOf(snapshot);
  const releaseLabel = `Release ${eligibleInView.length}`;

  const laneTab = (id: FactoryLaneFilter, label: string): string =>
    `<button type="button" class="mf-lane-btn${state.laneFilter === id ? ' active' : ''}" data-factory-lane="${id}">${label}</button>`;

  const stationDot: Record<FactoryStage, string> = {
    intake: 'var(--error)',
    working: 'var(--accent-strong)',
    review: 'var(--warning)',
    live: 'var(--success)',
  };

  return `
    <div class="mf-shell${snapshot.pausedEffective ? ' mf-halted' : ''}">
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

      ${
        state.floorCollapsed
          ? ''
          : `<section class="mf-floor-panel" aria-label="Live factory floor">${renderFactoryFloorSvg(snapshot, state, byStage)}</section>`
      }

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
    </div>
  `;
};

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
