import { escapeHtml } from './markdown.ts';
import type { BotInboxItem, BotRecord, BotRunRecord } from './types.ts';

export const OPEN_OUT_ICON = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10V2.8M5.2 5.4L8 2.6l2.8 2.8M3 10.2v2.1a1 1 0 001 1h8a1 1 0 001-1v-2.1"/></svg>`;
export const DIFF_FILE_ICON = `<svg width="20" height="20" viewBox="0 0 20 20" fill="none"><rect x="3" y="2" width="14" height="16" rx="3" fill="var(--accent)" opacity="0.18"/><rect x="3" y="2" width="14" height="16" rx="3" stroke="var(--accent)" stroke-width="1.3"/><path d="M7 7.5h6M7 10.5h6M7 13.5h3.5" stroke="var(--accent)" stroke-width="1.4" stroke-linecap="round"/></svg>`;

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

export const buildBotThreadHtml = ({
  bot,
  runs,
  pendingApprovals,
  pendingOptimisticPrompt,
}: BotThreadRenderInput): string => {
  const orderedRuns = sortRunsChronological(runs);
  const messageBlocks: string[] = [];
  const hasOptimistic = pendingOptimisticPrompt !== undefined && pendingOptimisticPrompt.botId === bot.id;
  const hasThreadContent = orderedRuns.length > 0 || hasOptimistic || pendingApprovals.length > 0;
  if (hasThreadContent) {
    const dividerTime = orderedRuns[0]?.startedAt ?? pendingApprovals[0]?.createdAt ?? bot.createdAt;
    messageBlocks.push(`<div class="mbot-time-divider">${escapeHtml(formatShortTime(dividerTime) || 'Today')}</div>`);
  }

  for (const run of orderedRuns) {
    messageBlocks.push(`<div class="mbot-msg-row user"><div class="mbot-bubble mbot-bubble-user">${escapeHtml(run.prompt)}</div></div>`);
    if (run.status === 'running' || run.status === 'queued') {
      messageBlocks.push(`<div class="mbot-msg-row bot"><div class="mbot-bubble mbot-bubble-bot mbot-typing" aria-label="Running"><span></span><span></span><span></span></div></div>`);
    } else if (run.status === 'completed') {
      const replyText = run.summary?.trim() || 'Completed.';
      messageBlocks.push(`<div class="mbot-msg-row bot"><div class="mbot-bubble mbot-bubble-bot">${escapeHtml(replyText)}</div></div>`);
      if (run.worktreePath) {
        messageBlocks.push(`
          <div class="mbot-msg-row bot">
            <button type="button" class="mbot-attachment-card" data-open-proof="${escapeHtml(run.worktreePath)}">
              <span class="mbot-attachment-icon">${DIFF_FILE_ICON}</span>
              <span class="mbot-attachment-body">
                <span class="mbot-attachment-title">Changes &amp; Proof</span>
                <span class="mbot-attachment-meta mono">Isolated worktree · ${escapeHtml(folderBaseName(run.worktreePath))}</span>
              </span>
              <span class="mbot-attachment-action" aria-hidden="true">${OPEN_OUT_ICON}</span>
            </button>
          </div>
        `);
      }
    } else if (run.status === 'cancelled') {
      messageBlocks.push(`<div class="mbot-msg-row bot"><div class="mbot-bubble mbot-bubble-bot muted">${escapeHtml(run.summary || 'Run cancelled.')}</div></div>`);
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
