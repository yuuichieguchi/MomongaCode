import { escapeHtml } from './markdown.ts';
import type { BotInboxItem, BotRecord, BotRunRecord } from './types.ts';

export const OPEN_OUT_ICON = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10V2.8M5.2 5.4L8 2.6l2.8 2.8M3 10.2v2.1a1 1 0 001 1h8a1 1 0 001-1v-2.1"/></svg>`;
export const DIFF_FILE_ICON = `<svg width="20" height="20" viewBox="0 0 20 20" fill="none"><rect x="3" y="2" width="14" height="16" rx="3" fill="var(--accent)" opacity="0.18"/><rect x="3" y="2" width="14" height="16" rx="3" stroke="var(--accent)" stroke-width="1.3"/><path d="M7 7.5h6M7 10.5h6M7 13.5h3.5" stroke="var(--accent)" stroke-width="1.4" stroke-linecap="round"/></svg>`;

const DIVIDER_GAP_MS = 30 * 60 * 1000;

export const formatTime12h = (hour: number, minute: number): string => {
  const period = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${String(minute).padStart(2, '0')} ${period}`;
};

export const formatShortTime = (iso?: string): string => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return formatTime12h(date.getHours(), date.getMinutes());
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: 'short' });
};

export const folderBaseName = (fullPath: string): string => {
  const parts = fullPath.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || fullPath;
};

export type BotThreadRenderInput = {
  readonly bot: BotRecord;
  readonly runs: readonly BotRunRecord[];
  readonly pendingApprovals: readonly BotInboxItem[];
  readonly systemItems?: readonly BotInboxItem[];
  readonly pendingOptimisticPrompt?: { readonly botId: string; readonly text: string };
};

export const sortRunsChronological = (runs: readonly BotRunRecord[]): BotRunRecord[] =>
  [...runs].sort((a, b) => {
    const cmp = a.startedAt.localeCompare(b.startedAt);
    return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
  });

export const latestRunOf = (runs: readonly BotRunRecord[]): BotRunRecord | undefined => {
  const ordered = sortRunsChronological(runs);
  return ordered[ordered.length - 1];
};

export const latestInboxOf = (inbox: readonly BotInboxItem[]): BotInboxItem | undefined => {
  if (inbox.length === 0) return undefined;
  const ordered = [...inbox].sort((a, b) => {
    const cmp = a.createdAt.localeCompare(b.createdAt);
    return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
  });
  return ordered[ordered.length - 1];
};

type TimelineEntry =
  | { readonly kind: 'run'; readonly time: string; readonly id: string; readonly run: BotRunRecord }
  | { readonly kind: 'system'; readonly time: string; readonly id: string; readonly item: BotInboxItem };

const shouldInsertDivider = (prevIso: string | undefined, nextIso: string): boolean => {
  if (prevIso === undefined) return true;
  const prevMs = Date.parse(prevIso);
  const nextMs = Date.parse(nextIso);
  if (Number.isNaN(prevMs) || Number.isNaN(nextMs)) return false;
  const prevDate = new Date(prevMs).toDateString();
  const nextDate = new Date(nextMs).toDateString();
  if (prevDate !== nextDate) return true;
  return nextMs - prevMs >= DIVIDER_GAP_MS;
};

const renderProofCard = (worktreePath: string, diffSummary: string): string => `
  <div class="mbot-msg-row bot">
    <button type="button" class="mbot-attachment-card" data-open-proof="${escapeHtml(worktreePath)}">
      <span class="mbot-attachment-icon">${DIFF_FILE_ICON}</span>
      <span class="mbot-attachment-body">
        <span class="mbot-attachment-title">Changes &amp; Proof</span>
        <span class="mbot-attachment-meta mono">${escapeHtml(diffSummary)} · ${escapeHtml(folderBaseName(worktreePath))}</span>
      </span>
      <span class="mbot-attachment-action" aria-hidden="true">${OPEN_OUT_ICON}</span>
    </button>
  </div>
`;

const renderSystemCard = (item: BotInboxItem): string => {
  const kindClass = item.kind === 'error' ? 'error' : item.kind === 'handoff' ? 'handoff' : 'alert';
  const kindLabel = item.kind === 'error' ? 'Error' : item.kind === 'handoff' ? 'Handoff' : 'Alert';
  const proofAction =
    item.worktreePath && item.diffSummary
      ? `<button type="button" class="btn btn-sm" data-open-proof="${escapeHtml(item.worktreePath)}">Inspect Changes &amp; Proof</button>`
      : '';
  return `
    <div class="mbot-msg-row system">
      <div class="mbot-system-card ${kindClass}">
        <div class="mbot-system-card-head">
          <span class="mbot-system-card-badge">${kindLabel}</span>
          <span class="mbot-system-card-title">${escapeHtml(item.title)}</span>
        </div>
        <div class="mbot-system-card-detail">${escapeHtml(item.detail)}</div>
        ${proofAction ? `<div class="action-row">${proofAction}</div>` : ''}
      </div>
    </div>
  `;
};

export const buildBotThreadHtml = ({
  bot,
  runs,
  pendingApprovals,
  systemItems = [],
  pendingOptimisticPrompt,
}: BotThreadRenderInput): string => {
  const orderedRuns = sortRunsChronological(runs);
  const timeline: TimelineEntry[] = [
    ...orderedRuns.map((run): TimelineEntry => ({ kind: 'run', time: run.startedAt, id: run.id, run })),
    ...systemItems.map((item): TimelineEntry => ({ kind: 'system', time: item.createdAt, id: item.id, item })),
  ].sort((a, b) => {
    const cmp = a.time.localeCompare(b.time);
    return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
  });

  const hasOptimistic = pendingOptimisticPrompt !== undefined && pendingOptimisticPrompt.botId === bot.id;
  const hasThreadContent = timeline.length > 0 || hasOptimistic || pendingApprovals.length > 0;

  if (!hasThreadContent) {
    const instructionsBlock = bot.instructions.trim()
      ? `
        <details class="mbot-empty-instructions">
          <summary>System instructions</summary>
          <div class="mbot-empty-instructions-body">${escapeHtml(bot.instructions.trim())}</div>
        </details>
      `
      : '';
    return `
      <div class="mbot-empty-thread-card">
        <div class="mbot-empty-thread-title">${escapeHtml(bot.name)} is ready</div>
        <div class="mbot-empty-thread-meta mono">${escapeHtml(bot.worktreeMode)} · ${escapeHtml(bot.permissionMode)} · ${escapeHtml(folderBaseName(bot.cwd))}</div>
        ${instructionsBlock}
        <p class="mbot-empty-thread-hint">Send a message below to start, or add a Routine in the right panel.</p>
      </div>
    `;
  }

  const messageBlocks: string[] = [];
  let prevTime: string | undefined;

  for (const entry of timeline) {
    if (shouldInsertDivider(prevTime, entry.time)) {
      messageBlocks.push(`<div class="mbot-time-divider">${escapeHtml(formatShortTime(entry.time) || 'Today')}</div>`);
    }
    prevTime = entry.time;

    if (entry.kind === 'system') {
      messageBlocks.push(renderSystemCard(entry.item));
      continue;
    }

    const { run } = entry;
    messageBlocks.push(`<div class="mbot-msg-row user"><div class="mbot-bubble mbot-bubble-user">${escapeHtml(run.prompt)}</div></div>`);
    if (run.status === 'running' || run.status === 'queued') {
      messageBlocks.push(`<div class="mbot-msg-row bot"><div class="mbot-bubble mbot-bubble-bot mbot-typing" aria-label="Running"><span></span><span></span><span></span></div></div>`);
    } else if (run.status === 'completed') {
      const replyText = run.summary?.trim() || 'Completed.';
      messageBlocks.push(`<div class="mbot-msg-row bot"><div class="mbot-bubble mbot-bubble-bot">${escapeHtml(replyText)}</div></div>`);
      if (run.worktreePath && run.diffSummary && run.diffSummary.trim() !== '') {
        messageBlocks.push(renderProofCard(run.worktreePath, run.diffSummary));
      }
    } else if (run.status === 'cancelled') {
      messageBlocks.push(`<div class="mbot-msg-row bot"><div class="mbot-bubble mbot-bubble-bot muted">${escapeHtml(run.summary || 'Run cancelled.')}</div></div>`);
    } else if (run.status === 'skipped') {
      messageBlocks.push(`<div class="mbot-msg-row bot"><div class="mbot-bubble mbot-bubble-bot mbot-bubble-skipped">${escapeHtml(run.summary || 'Run skipped.')}</div></div>`);
    } else {
      messageBlocks.push(`<div class="mbot-msg-row bot"><div class="mbot-bubble mbot-bubble-bot mbot-bubble-error">${escapeHtml(run.error || 'Run failed.')}</div></div>`);
    }
  }

  if (hasOptimistic) {
    messageBlocks.push(`<div class="mbot-msg-row user"><div class="mbot-bubble mbot-bubble-user">${escapeHtml(pendingOptimisticPrompt.text)}</div></div>`);
    messageBlocks.push(`<div class="mbot-msg-row bot"><div class="mbot-bubble mbot-bubble-bot mbot-typing" aria-label="Starting"><span></span><span></span><span></span></div></div>`);
  }

  for (const card of pendingApprovals) {
    messageBlocks.push(`
      <div class="mbot-msg-row bot">
        <div class="mbot-approval-card">
          <div class="mbot-approval-title">${escapeHtml(card.title)}</div>
          <div class="mbot-approval-detail">${escapeHtml(card.detail)}</div>
          <div class="action-row">
            <button type="button" class="btn btn-primary btn-sm" data-resolve-id="${escapeHtml(card.id)}" data-decision="allow_once">Allow once</button>
            <button type="button" class="btn btn-sm" data-resolve-id="${escapeHtml(card.id)}" data-decision="always_allow">Always allow</button>
            <button type="button" class="btn btn-danger btn-sm" data-resolve-id="${escapeHtml(card.id)}" data-decision="deny">Deny</button>
          </div>
        </div>
      </div>
    `);
  }

  return messageBlocks.join('');
};
