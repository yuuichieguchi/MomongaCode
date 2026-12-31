import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';
import type { BotInboxItem, BotRecord, BotRoutineRecord, BotRunRecord, BotStatusSnapshot } from '../types.ts';

export type BotsController = {
  destroy(): void;
};

export type MountBotsOptions = {
  readonly defaultCwd: string;
  readonly toast: (text: string) => void;
  readonly onOpenProof: () => void;
  readonly onOpenPlugins: () => void;
  readonly onBackToCode: () => void;
  readonly onStatusUpdated: (snap: BotStatusSnapshot) => void;
  readonly initialTab?: string;
};

const AVATAR_PALETTES: readonly { readonly bg: string; readonly ear: string; readonly cheek: string }[] = [
  { bg: '#7c5cfc', ear: '#5b3fd9', cheek: '#b4a1ff' },
  { bg: '#2f80ed', ear: '#1e5fb8', cheek: '#90c2ff' },
  { bg: '#34b56a', ear: '#22874c', cheek: '#8ee6b1' },
  { bg: '#f2994a', ear: '#c9742a', cheek: '#ffd0a6' },
  { bg: '#eb5757', ear: '#c03939', cheek: '#ffaaaa' },
  { bg: '#e85d9e', ear: '#b83c76', cheek: '#ffb0d5' },
  { bg: '#16a3a6', ear: '#0f787a', cheek: '#7ce5e7' },
  { bg: '#5c6bc0', ear: '#3f4ca1', cheek: '#aab3f0' },
];

const paletteFor = (name: string) => {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_PALETTES[hash % AVATAR_PALETTES.length]!;
};

const renderBotAvatar = (name: string, size = 40): string => {
  const p = paletteFor(name);
  return `
    <span class="mbot-avatar" style="width:${size}px;height:${size}px;background:${p.bg};" aria-hidden="true">
      <svg viewBox="0 0 40 40" width="${size}" height="${size}">
        <path d="M9 14l4-6 4 5M31 14l-4-6-4 5" fill="${p.ear}" stroke="${p.ear}" stroke-width="1.8" stroke-linejoin="round"/>
        <ellipse cx="20" cy="21" rx="13" ry="11.5" fill="${p.bg}"/>
        <circle cx="15" cy="20" r="2.2" fill="#ffffff"/>
        <circle cx="25" cy="20" r="2.2" fill="#ffffff"/>
        <circle cx="15.5" cy="20" r="1.1" fill="#161b22"/>
        <circle cx="25.5" cy="20" r="1.1" fill="#161b22"/>
        <ellipse cx="11.5" cy="23.5" rx="2" ry="1.1" fill="${p.cheek}" opacity="0.65"/>
        <ellipse cx="28.5" cy="23.5" rx="2" ry="1.1" fill="${p.cheek}" opacity="0.65"/>
        <path d="M17.8 24c1.2 1.2 3.2 1.2 4.4 0" fill="none" stroke="#ffffff" stroke-width="1.7" stroke-linecap="round"/>
      </svg>
    </span>
  `;
};

const MONITOR_ICON = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><rect x="1.8" y="2.5" width="12.4" height="8.5" rx="1.6"/><path d="M5.5 13.5h5M8 11v2.5" stroke-linecap="round"/></svg>`;
const PLUS_ICON = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M8 3.2v9.6M3.2 8h9.6"/></svg>`;
const SEARCH_ICON = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L13.8 13.8"/></svg>`;
const SEND_ICON = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M8 12.6V3.6M4.2 7.2L8 3.4l3.8 3.8"/></svg>`;
const CHEVRON_LEFT_ICON = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.5L5.5 8 10 12.5"/></svg>`;
const OPEN_OUT_ICON = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10V2.8M5.2 5.4L8 2.6l2.8 2.8M3 10.2v2.1a1 1 0 001 1h8a1 1 0 001-1v-2.1"/></svg>`;
const GEAR_ICON = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="2.1"/><path d="M8 2.1v1.4M8 12.5v1.4M2.1 8h1.4M12.5 8h1.4M3.8 3.8l1 1M11.2 11.2l1 1M12.2 3.8l-1 1M4.8 11.2l-1 1" stroke-linecap="round"/></svg>`;
const CLOSE_ICON = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>`;
const CLOCK_GREEN_ICON = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="var(--success)" stroke-width="1.5"><circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const PAUSED_ICON = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="var(--text-muted)" stroke-width="1.5"><circle cx="8" cy="8" r="6"/><path d="M6.4 5.7v4.6M9.6 5.7v4.6" stroke-linecap="round"/></svg>`;
const DIFF_FILE_ICON = `<svg width="20" height="20" viewBox="0 0 20 20" fill="none"><rect x="3" y="2" width="14" height="16" rx="3" fill="var(--accent)" opacity="0.18"/><rect x="3" y="2" width="14" height="16" rx="3" stroke="var(--accent)" stroke-width="1.3"/><path d="M7 7.5h6M7 10.5h6M7 13.5h3.5" stroke="var(--accent)" stroke-width="1.4" stroke-linecap="round"/></svg>`;
const PLUGINS_ICON = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M6.5 2.5h3v3h3v3h-3v5h-3v-5h-3v-3h3z"/></svg>`;
const BACK_ICON = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.5L5.5 8 10 12.5"/></svg>`;

const formatTime12h = (hour: number, minute: number): string => {
  const period = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${String(minute).padStart(2, '0')} ${period}`;
};

const formatHumanSchedule = (routine: BotRoutineRecord): string => {
  if (routine.paused) return 'Paused';
  if (!routine.enabled) return 'Disabled';
  const t = routine.trigger;
  if (t.kind === 'schedule') {
    if (t.schedule.mode === 'cron') {
      const parts = t.schedule.expression.trim().split(/\s+/);
      if (parts.length === 5) {
        const [minStr, hrStr, dom, mon, dow] = parts;
        const minute = Number(minStr);
        const hour = Number(hrStr);
        if (dom === '*' && mon === '*' && /^\d+$/.test(minStr!) && /^\d+$/.test(hrStr!) && minute >= 0 && minute <= 59 && hour >= 0 && hour <= 23) {
          const clock = formatTime12h(hour, minute);
          if (dow === '*') return `Every day at ${clock}`;
          if (dow === '1-5') return `Weekdays at ${clock}`;
          if (dow === '0,6' || dow === '6,0') return `Weekends at ${clock}`;
          const dayNames: Record<string, string> = { '0': 'Sundays', '1': 'Mondays', '2': 'Tuesdays', '3': 'Wednesdays', '4': 'Thursdays', '5': 'Fridays', '6': 'Saturdays', '7': 'Sundays' };
          if (dow !== undefined && dayNames[dow] !== undefined) return `${dayNames[dow]} at ${clock}`;
        }
        if (minStr?.startsWith('*/') && hrStr === '*' && dom === '*' && mon === '*' && dow === '*') {
          return `Every ${minStr.slice(2)} minutes`;
        }
        if (minStr === '0' && hrStr === '*' && dom === '*' && mon === '*' && dow === '*') {
          return 'Every hour';
        }
      }
      return `Cron: ${t.schedule.expression}`;
    }
    if (t.schedule.mode === 'every') {
      const secs = t.schedule.intervalSeconds;
      if (secs % 3600 === 0) return secs === 3600 ? 'Every hour' : `Every ${secs / 3600} hours`;
      if (secs % 60 === 0) return secs === 60 ? 'Every minute' : `Every ${secs / 60} minutes`;
      return `Every ${secs}s`;
    }
    return `At ${t.schedule.isoTime.slice(0, 16).replace('T', ' ')}`;
  }
  if (t.kind === 'file_watch') return `File watch · ${t.paths.join(', ')}`;
  if (t.kind === 'git_watch') return `Git watch · ${(t.refs ?? ['HEAD']).join(', ')}`;
  if (t.kind === 'webhook') return `Webhook · /${t.pathSlug}`;
  if (t.kind === 'handoff') return 'On bot handoff';
  return 'Manual trigger';
};

const formatShortTime = (iso?: string): string => {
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

const folderBaseName = (fullPath: string): string => {
  const parts = fullPath.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || fullPath;
};

const botStateLabel = (bot: BotRecord, pausedAll: boolean): string => {
  if (pausedAll) return 'Paused';
  if (bot.paused) return 'Paused';
  if (bot.activeRunId) return 'Running';
  return 'Ready';
};

const previewForBot = (bot: BotRecord, runs: readonly BotRunRecord[], inbox: readonly BotInboxItem[]): { text: string; timeIso?: string; unread: boolean } => {
  const botRuns = runs.filter((r) => r.botId === bot.id);
  const lastRun = botRuns[botRuns.length - 1];
  const botInbox = inbox.filter((item) => item.botId === bot.id);
  const unread = botInbox.some((item) => !item.read || (item.kind === 'approval' && item.resolution === undefined));
  if (lastRun) {
    const text =
      lastRun.status === 'running' || lastRun.status === 'queued'
        ? 'Working on your request…'
        : lastRun.summary ?? lastRun.error ?? lastRun.prompt;
    return { text, timeIso: lastRun.finishedAt ?? lastRun.startedAt, unread };
  }
  const latestInbox = botInbox[botInbox.length - 1];
  if (latestInbox) {
    return { text: latestInbox.detail || latestInbox.title, timeIso: latestInbox.createdAt, unread };
  }
  return {
    text: bot.instructions || bot.description || 'Ready to chat',
    ...(bot.updatedAt === undefined ? {} : { timeIso: bot.updatedAt }),
    unread,
  };
};

export const mountBotsView = (container: HTMLElement, options: MountBotsOptions): BotsController => {
  let destroyed = false;
  let snap: BotStatusSnapshot | undefined;
  let selectedBotId: string | undefined;
  let searchQuery = '';
  let rightOpen = true;
  let revealedWebhookToken: string | undefined;
  let pendingOptimisticPrompt: { botId: string; text: string; prevRunCount: number } | undefined;
  let lastRenderSig = '';
  let pollHandle: number | undefined;
  let modalMode: 'none' | 'create-bot' | 'add-routine' | 'bot-settings' = 'none';
  const markedReadIds = new Set<string>();

  container.innerHTML = `
    <div class="mbot-root" id="mbot-root">
      <div class="mbot-shell" id="mbot-shell">
        <aside class="mbot-left" aria-label="MomongaBot list">
          <div class="mbot-left-header">
            <span class="mbot-left-title">MomongaBot</span>
            <button type="button" class="mbot-icon-btn" id="mbot-new-btn" title="New MomongaBot" aria-label="New MomongaBot">${PLUS_ICON}</button>
          </div>
          <div class="mbot-search-wrap">
            <span class="mbot-search-icon" aria-hidden="true">${SEARCH_ICON}</span>
            <input type="search" id="mbot-search" class="mbot-search-input" placeholder="Search" autocomplete="off" />
          </div>
          <div class="mbot-list" id="mbot-list"></div>
          <div class="mbot-left-footer" id="mbot-left-footer"></div>
        </aside>
        <section class="mbot-center" id="mbot-center"></section>
        <aside class="mbot-right" id="mbot-right" aria-label="Bot workspace and routines"></aside>
      </div>
      <div id="mbot-modal-root"></div>
    </div>
  `;

  const shellEl = container.querySelector('#mbot-shell') as HTMLElement;
  const listEl = container.querySelector('#mbot-list') as HTMLElement;
  const footerEl = container.querySelector('#mbot-left-footer') as HTMLElement;
  const centerEl = container.querySelector('#mbot-center') as HTMLElement;
  const rightEl = container.querySelector('#mbot-right') as HTMLElement;
  const modalRootEl = container.querySelector('#mbot-modal-root') as HTMLElement;
  const searchInput = container.querySelector('#mbot-search') as HTMLInputElement;
  const newBotBtn = container.querySelector('#mbot-new-btn') as HTMLButtonElement;

  const ensureSelectedBot = (): BotRecord | undefined => {
    if (!snap || snap.bots.length === 0) {
      selectedBotId = undefined;
      return undefined;
    }
    const found = selectedBotId ? snap.bots.find((b) => b.id === selectedBotId) : undefined;
    if (found) return found;
    selectedBotId = snap.bots[0]!.id;
    return snap.bots[0]!;
  };

  const stopPolling = (): void => {
    if (pollHandle !== undefined) {
      window.clearInterval(pollHandle);
      pollHandle = undefined;
    }
  };

  const syncPolling = (): void => {
    const shouldPoll = !destroyed && ((snap?.runningBotRuns ?? 0) > 0 || pendingOptimisticPrompt !== undefined);
    if (shouldPoll && pollHandle === undefined) {
      pollHandle = window.setInterval(() => {
        void refreshStatus();
      }, 800);
    } else if (!shouldPoll) {
      stopPolling();
    }
  };

  const markBotReadQuietly = (botId: string): void => {
    if (!snap) return;
    for (const item of snap.inbox) {
      if (item.botId !== botId || item.read || item.kind === 'approval') continue;
      if (markedReadIds.has(item.id)) continue;
      markedReadIds.add(item.id);
      void api.markBotInboxRead(item.id).catch(() => undefined);
    }
  };

  const renderLeftPane = (activeBot: BotRecord | undefined): void => {
    if (!snap) {
      listEl.innerHTML = `<div class="mbot-list-empty">Loading…</div>`;
      footerEl.innerHTML = '';
      return;
    }
    const q = searchQuery.trim().toLowerCase();
    const visibleBots = q === '' ? snap.bots : snap.bots.filter((b) => b.name.toLowerCase().includes(q) || b.instructions.toLowerCase().includes(q));
    if (visibleBots.length === 0) {
      listEl.innerHTML = `<div class="mbot-list-empty">${snap.bots.length === 0 ? 'No MomongaBots yet' : 'No matches'}</div>`;
    } else {
      listEl.innerHTML = visibleBots
        .map((bot) => {
          const prev = previewForBot(bot, snap!.runs, snap!.inbox);
          const isActive = activeBot?.id === bot.id;
          const statusDot =
            bot.activeRunId
              ? `<span class="mbot-avatar-status running" title="Running"></span>`
              : snap!.pausedAll || bot.paused
                ? `<span class="mbot-avatar-status paused" title="Paused"></span>`
                : '';
          return `
            <button type="button" class="mbot-row${isActive ? ' active' : ''}" data-select-bot="${escapeHtml(bot.id)}">
              <span class="mbot-avatar-wrap">
                ${renderBotAvatar(bot.name, 40)}
                ${statusDot}
              </span>
              <span class="mbot-row-body">
                <span class="mbot-row-top">
                  <span class="mbot-row-name">${escapeHtml(bot.name)}</span>
                  <span class="mbot-row-time">${escapeHtml(formatShortTime(prev.timeIso))}</span>
                </span>
                <span class="mbot-row-bottom">
                  <span class="mbot-row-preview">${escapeHtml(prev.text)}</span>
                  ${prev.unread && !isActive ? '<span class="mbot-unread-dot" aria-label="Unread"></span>' : ''}
                </span>
              </span>
            </button>
          `;
        })
        .join('');
    }

    footerEl.innerHTML = `
      <button type="button" class="mbot-footer-btn" id="mbot-plugins-btn">${PLUGINS_ICON}<span>Plugins</span></button>
      ${
        snap.bots.length > 0
          ? `<button type="button" class="mbot-footer-btn${snap.pausedAll ? ' is-warning' : ''}" id="mbot-pause-all-btn">${snap.pausedAll ? CLOCK_GREEN_ICON : PAUSED_ICON}<span>${snap.pausedAll ? 'Resume All' : 'Pause All'}</span></button>`
          : ''
      }
      <button type="button" class="mbot-footer-btn" id="mbot-back-code-btn">${BACK_ICON}<span>MomongaCode</span></button>
    `;
  };

  const renderCenterPane = (activeBot: BotRecord | undefined): void => {
    if (!snap) {
      centerEl.innerHTML = `<div class="mbot-empty-center"><p class="muted">Loading MomongaBot…</p></div>`;
      return;
    }
    if (!activeBot) {
      centerEl.innerHTML = `
        <div class="mbot-empty-center">
          <div class="mbot-empty-icon">${renderBotAvatar('MomongaBot', 64)}</div>
          <h2>MomongaBot</h2>
          <p>Persistent autonomous bots that work in isolated git worktrees and run on your schedule.</p>
          <button type="button" class="btn btn-primary" id="mbot-empty-create-btn">+ New MomongaBot</button>
        </div>
      `;
      return;
    }

    const existingInput = centerEl.querySelector<HTMLInputElement>('#mbot-message-input');
    const draftValue = existingInput?.dataset['botId'] === activeBot.id ? existingInput.value : '';
    const hadFocus = document.activeElement === existingInput;

    const botRuns = snap.runs.filter((r) => r.botId === activeBot.id);
    const pendingApprovals = snap.inbox.filter((item) => item.botId === activeBot.id && item.kind === 'approval' && item.resolution === undefined);
    const stateText = botStateLabel(activeBot, snap.pausedAll);

    const tokenBanner = revealedWebhookToken
      ? `
        <div class="mbot-token-banner">
          <div>
            <strong>Webhook Bearer token (shown once):</strong>
            <code class="mono">${escapeHtml(revealedWebhookToken)}</code>
          </div>
          <div class="action-row">
            <button type="button" class="btn btn-sm" id="mbot-copy-webhook">Copy</button>
            <button type="button" class="btn btn-sm" id="mbot-dismiss-webhook">Dismiss</button>
          </div>
        </div>
      `
      : '';

    const messageBlocks: string[] = [];
    const dividerTime = botRuns[0]?.startedAt ?? activeBot.createdAt;
    messageBlocks.push(`<div class="mbot-time-divider">${escapeHtml(formatShortTime(dividerTime) || 'Today')}</div>`);

    if (botRuns.length === 0 && !(pendingOptimisticPrompt?.botId === activeBot.id)) {
      const intro = activeBot.instructions.trim() || `I'm ready to work in ${folderBaseName(activeBot.cwd)}. Send me a task below or add a routine on the right.`;
      messageBlocks.push(`<div class="mbot-msg-row bot"><div class="mbot-bubble mbot-bubble-bot">${escapeHtml(intro)}</div></div>`);
    }

    for (const run of botRuns) {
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

    if (pendingOptimisticPrompt && pendingOptimisticPrompt.botId === activeBot.id) {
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

    centerEl.innerHTML = `
      <header class="mbot-center-header">
        <div class="mbot-center-identity">
          ${renderBotAvatar(activeBot.name, 28)}
          <span class="mbot-center-name">${escapeHtml(activeBot.name)}</span>
          ${stateText !== 'Ready' ? `<span class="mbot-state-pill ${stateText.toLowerCase()}">${escapeHtml(stateText)}</span>` : ''}
        </div>
        <button type="button" class="mbot-icon-btn${rightOpen ? ' active' : ''}" id="mbot-toggle-right-btn" title="Toggle workspace &amp; routines" aria-label="Toggle workspace panel">${MONITOR_ICON}</button>
      </header>
      ${tokenBanner}
      <div class="mbot-thread" id="mbot-thread">
        ${messageBlocks.join('')}
      </div>
      <div class="mbot-composer-wrap">
        <form class="mbot-composer-pill" id="mbot-message-form">
          <button type="button" class="mbot-composer-plus" id="mbot-composer-add-routine" title="Add routine" aria-label="Add routine">${PLUS_ICON}</button>
          <input type="text" id="mbot-message-input" data-bot-id="${escapeHtml(activeBot.id)}" placeholder="Message ${escapeHtml(activeBot.name)}" autocomplete="off" />
          <button type="submit" class="mbot-send-btn" id="mbot-send-btn" title="Send" aria-label="Send">${SEND_ICON}</button>
        </form>
      </div>
    `;

    const nextInput = centerEl.querySelector<HTMLInputElement>('#mbot-message-input');
    if (nextInput) {
      nextInput.value = draftValue;
      if (hadFocus) nextInput.focus();
    }
    const threadEl = centerEl.querySelector<HTMLElement>('#mbot-thread');
    if (threadEl) threadEl.scrollTop = threadEl.scrollHeight;
  };

  const renderRightPane = (activeBot: BotRecord | undefined): void => {
    shellEl.classList.toggle('right-closed', !rightOpen || !activeBot);
    if (!snap || !activeBot || !rightOpen) {
      rightEl.innerHTML = '';
      return;
    }

    const routines = snap.routines.filter((r) => r.botId === activeBot.id);
    const botRuns = snap.runs.filter((r) => r.botId === activeBot.id);
    const lastRun = botRuns[botRuns.length - 1];
    const stateText = botStateLabel(activeBot, snap.pausedAll);
    const previewLine =
      lastRun?.status === 'running'
        ? 'Executing task in isolated worktree…'
        : lastRun?.summary ?? (activeBot.instructions || 'Waiting for next task or schedule');

    const routinesHtml =
      routines.length === 0
        ? `<div class="mbot-routines-empty">No routines yet. Click + to schedule one.</div>`
        : routines
            .map((routine) => {
              const active = routine.enabled && !routine.paused && !snap!.pausedAll;
              return `
                <div class="mbot-routine-row">
                  <button type="button" class="mbot-routine-icon-btn" data-toggle-routine="${escapeHtml(routine.id)}" data-paused="${routine.paused ? '1' : '0'}" title="${routine.paused ? 'Resume routine' : 'Pause routine'}" aria-label="${routine.paused ? 'Resume routine' : 'Pause routine'}">
                    ${active ? CLOCK_GREEN_ICON : PAUSED_ICON}
                  </button>
                  <div class="mbot-routine-body">
                    <div class="mbot-routine-name">${escapeHtml(routine.name)}</div>
                    <div class="mbot-routine-sched">${escapeHtml(formatHumanSchedule(routine))}</div>
                  </div>
                  <button type="button" class="mbot-routine-del" data-delete-routine="${escapeHtml(routine.id)}" title="Delete routine" aria-label="Delete routine">${CLOSE_ICON}</button>
                </div>
              `;
            })
            .join('');

    rightEl.innerHTML = `
      <div class="mbot-right-header">
        <button type="button" class="mbot-icon-btn" id="mbot-right-collapse" title="Collapse panel" aria-label="Collapse panel">${CHEVRON_LEFT_ICON}</button>
        <div class="mbot-right-actions">
          <button type="button" class="mbot-icon-btn" id="mbot-right-proof" title="Open Changes &amp; Proof" aria-label="Open Changes and Proof">${OPEN_OUT_ICON}</button>
          <button type="button" class="mbot-icon-btn" id="mbot-bot-settings-btn" title="Bot settings" aria-label="Bot settings">${GEAR_ICON}</button>
          <button type="button" class="mbot-icon-btn" id="mbot-right-close" title="Close panel" aria-label="Close panel">${CLOSE_ICON}</button>
        </div>
      </div>
      <div class="mbot-right-scroll">
        <div class="mbot-screen-wrap">
          <div class="mbot-screen-card">
            <div class="mbot-screen-chrome">
              <span class="mbot-screen-dots"><i></i><i></i><i></i></span>
              <span class="mbot-screen-badge mono">${escapeHtml(activeBot.worktreeMode)} · ${escapeHtml(activeBot.permissionMode)}</span>
            </div>
            <div class="mbot-screen-body">
              <div class="mbot-screen-status">
                <span class="mbot-screen-dot ${stateText.toLowerCase()}"></span>
                <span class="mono">${escapeHtml(folderBaseName(activeBot.cwd))}</span>
              </div>
              <div class="mbot-screen-output">${escapeHtml(previewLine)}</div>
            </div>
          </div>
          <div class="mbot-screen-caption">${escapeHtml(activeBot.name)}'s workspace</div>
        </div>
        <div class="mbot-routines-section">
          <div class="mbot-routines-header">
            <span>Routines</span>
            <button type="button" class="mbot-icon-btn" id="mbot-add-routine-btn" title="Add routine" aria-label="Add routine">${PLUS_ICON}</button>
          </div>
          <div class="mbot-routines-list">${routinesHtml}</div>
        </div>
      </div>
    `;
  };

  const renderModal = (): void => {
    const activeBot = ensureSelectedBot();
    if (modalMode === 'none') {
      modalRootEl.innerHTML = '';
      return;
    }

    if (modalMode === 'create-bot') {
      modalRootEl.innerHTML = `
        <div class="modal-backdrop" id="mbot-modal-backdrop">
          <div class="modal-card mbot-modal" role="dialog" aria-modal="true" aria-label="New MomongaBot">
            <div class="modal-header">
              <h3>New MomongaBot</h3>
              <button type="button" class="btn btn-sm" id="mbot-modal-close">Close</button>
            </div>
            <form id="mbot-create-form" class="modal-body mbot-modal-form">
              <label>Name
                <input name="name" class="input-field" required placeholder="Reviewer" autocomplete="off" />
              </label>
              <label>Instructions
                <textarea name="instructions" class="input-field" rows="3" placeholder="Run tests in an isolated git worktree and report regressions."></textarea>
              </label>
              <div class="mbot-form-row">
                <label>Permission mode
                  <select name="permissionMode" class="select-field">
                    <option value="auto" selected>auto (Auto-Review)</option>
                    <option value="manual">manual</option>
                    <option value="acceptEdits">acceptEdits</option>
                    <option value="plan">plan</option>
                  </select>
                </label>
                <label>Worktree mode
                  <select name="worktreeMode" class="select-field">
                    <option value="isolated" selected>isolated (safe git worktree)</option>
                    <option value="shared">shared</option>
                  </select>
                </label>
              </div>
              <div class="mbot-form-row">
                <label>Folder (cwd)
                  <input name="cwd" class="input-field mono" required value="${escapeHtml(options.defaultCwd)}" />
                </label>
                <label>Daily budget (USD)
                  <input name="maxCostPerDayUsd" class="input-field" type="number" step="0.01" min="0" placeholder="optional" />
                </label>
              </div>
              <div class="action-row" style="justify-content:flex-end;margin-top:6px;">
                <button type="button" class="btn" id="mbot-modal-cancel">Cancel</button>
                <button type="submit" class="btn btn-primary">Create Bot</button>
              </div>
            </form>
          </div>
        </div>
      `;
      modalRootEl.querySelector<HTMLInputElement>('input[name="name"]')?.focus();
      return;
    }

    if (modalMode === 'add-routine' && activeBot) {
      modalRootEl.innerHTML = `
        <div class="modal-backdrop" id="mbot-modal-backdrop">
          <div class="modal-card mbot-modal" role="dialog" aria-modal="true" aria-label="Add routine">
            <div class="modal-header">
              <h3>Add Routine · ${escapeHtml(activeBot.name)}</h3>
              <button type="button" class="btn btn-sm" id="mbot-modal-close">Close</button>
            </div>
            <form id="mbot-routine-form" class="modal-body mbot-modal-form">
              <label>Name
                <input name="name" class="input-field" required placeholder="Nightly test check" autocomplete="off" />
              </label>
              <div class="mbot-form-row">
                <label>Trigger
                  <select name="triggerKind" class="select-field">
                    <option value="cron" selected>schedule (cron)</option>
                    <option value="every">schedule (every N seconds)</option>
                    <option value="at">schedule (at ISO time)</option>
                    <option value="file_watch">file watch</option>
                    <option value="git_watch">git watch (HEAD)</option>
                    <option value="webhook">loopback webhook</option>
                    <option value="manual">manual</option>
                  </select>
                </label>
                <label>Schedule / value
                  <input name="triggerValue" class="input-field mono" value="0 9 * * *" placeholder="0 9 * * *" />
                </label>
              </div>
              <label>Missed schedule
                <select name="missedPolicy" class="select-field">
                  <option value="skip" selected>skip (advance to next slot)</option>
                  <option value="coalesce">coalesce (run latest once)</option>
                </select>
              </label>
              <label>Prompt
                <textarea name="prompt" class="input-field" required rows="3" placeholder="Run node --test and summarize any regressions."></textarea>
              </label>
              <div class="action-row" style="justify-content:flex-end;margin-top:6px;">
                <button type="button" class="btn" id="mbot-modal-cancel">Cancel</button>
                <button type="submit" class="btn btn-primary">Add Routine</button>
              </div>
            </form>
          </div>
        </div>
      `;
      modalRootEl.querySelector<HTMLInputElement>('input[name="name"]')?.focus();
      return;
    }

    if (modalMode === 'bot-settings' && activeBot) {
      modalRootEl.innerHTML = `
        <div class="modal-backdrop" id="mbot-modal-backdrop">
          <div class="modal-card mbot-modal" role="dialog" aria-modal="true" aria-label="Bot settings">
            <div class="modal-header">
              <h3>${escapeHtml(activeBot.name)} Settings</h3>
              <button type="button" class="btn btn-sm" id="mbot-modal-close">Close</button>
            </div>
            <form id="mbot-settings-form" class="modal-body mbot-modal-form">
              <label>Instructions
                <textarea name="instructions" class="input-field" rows="3">${escapeHtml(activeBot.instructions)}</textarea>
              </label>
              <div class="mbot-form-row">
                <label>Permission mode
                  <select name="permissionMode" class="select-field">
                    <option value="auto" ${activeBot.permissionMode === 'auto' ? 'selected' : ''}>auto (Auto-Review)</option>
                    <option value="manual" ${activeBot.permissionMode === 'manual' ? 'selected' : ''}>manual</option>
                    <option value="acceptEdits" ${activeBot.permissionMode === 'acceptEdits' ? 'selected' : ''}>acceptEdits</option>
                    <option value="plan" ${activeBot.permissionMode === 'plan' ? 'selected' : ''}>plan</option>
                  </select>
                </label>
                <label>Worktree mode
                  <select name="worktreeMode" class="select-field">
                    <option value="isolated" ${activeBot.worktreeMode === 'isolated' ? 'selected' : ''}>isolated (safe git worktree)</option>
                    <option value="shared" ${activeBot.worktreeMode === 'shared' ? 'selected' : ''}>shared</option>
                  </select>
                </label>
              </div>
              <label>Daily budget (USD)
                <input name="maxCostPerDayUsd" class="input-field" type="number" step="0.01" min="0" value="${activeBot.maxCostPerDayUsd === undefined ? '' : escapeHtml(String(activeBot.maxCostPerDayUsd))}" placeholder="optional" />
              </label>
              <div class="action-row" style="justify-content:space-between;margin-top:8px;">
                <div class="action-row">
                  <button type="button" class="btn btn-sm" id="mbot-settings-toggle-pause">${activeBot.paused ? 'Resume Bot' : 'Pause Bot'}</button>
                  <button type="button" class="btn btn-danger btn-sm" id="mbot-settings-delete">Delete Bot</button>
                </div>
                <div class="action-row">
                  <button type="button" class="btn" id="mbot-modal-cancel">Cancel</button>
                  <button type="submit" class="btn btn-primary">Save</button>
                </div>
              </div>
            </form>
          </div>
        </div>
      `;
    }
  };

  const renderAll = (force = false): void => {
    if (destroyed) return;
    const activeBot = ensureSelectedBot();
    const sig = JSON.stringify({
      snap,
      selectedBotId,
      searchQuery,
      rightOpen,
      revealedWebhookToken,
      pendingOptimisticPrompt,
    });
    if (!force && sig === lastRenderSig) return;
    lastRenderSig = sig;
    renderLeftPane(activeBot);
    renderCenterPane(activeBot);
    renderRightPane(activeBot);
    if (activeBot) markBotReadQuietly(activeBot.id);
    syncPolling();
  };

  const closeModal = (): void => {
    modalMode = 'none';
    renderModal();
  };

  const refreshStatus = async (): Promise<void> => {
    if (destroyed) return;
    try {
      const next = await api.botStatus();
      if (destroyed) return;
      snap = next;
      options.onStatusUpdated(next);
      if (pendingOptimisticPrompt) {
        const botRuns = next.runs.filter((r) => r.botId === pendingOptimisticPrompt!.botId);
        if (botRuns.length > pendingOptimisticPrompt.prevRunCount) pendingOptimisticPrompt = undefined;
      }
      renderAll();
    } catch (err) {
      if (!snap && !destroyed) {
        centerEl.innerHTML = `<div class="mbot-empty-center"><p class="error-text">${escapeHtml(err instanceof Error ? err.message : String(err))}</p></div>`;
      }
    }
  };

  // Event delegation (survives re-renders cleanly).
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    renderAll(true);
  });

  newBotBtn.addEventListener('click', () => {
    modalMode = 'create-bot';
    renderModal();
  });

  listEl.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-select-bot]');
    if (!btn) return;
    selectedBotId = btn.dataset['selectBot']!;
    renderAll(true);
  });

  footerEl.addEventListener('click', (ev) => {
    const target = (ev.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!target) return;
    if (target.id === 'mbot-plugins-btn') options.onOpenPlugins();
    else if (target.id === 'mbot-back-code-btn') options.onBackToCode();
    else if (target.id === 'mbot-pause-all-btn' && snap) {
      const call = snap.pausedAll ? api.resumeAllBots() : api.pauseAllBots('Paused from MomongaBot');
      void call
        .then((next) => {
          snap = next;
          options.onStatusUpdated(next);
          options.toast(next.pausedAll ? 'All bots paused.' : 'Bots resumed.');
          renderAll(true);
        })
        .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
    }
  });

  centerEl.addEventListener('click', (ev) => {
    const target = (ev.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!target) return;
    if (target.id === 'mbot-empty-create-btn') {
      modalMode = 'create-bot';
      renderModal();
    } else if (target.id === 'mbot-toggle-right-btn') {
      rightOpen = !rightOpen;
      renderAll(true);
    } else if (target.id === 'mbot-composer-add-routine') {
      modalMode = 'add-routine';
      renderModal();
    } else if (target.dataset['openProof']) {
      options.onOpenProof();
    } else if (target.dataset['resolveId']) {
      const id = target.dataset['resolveId']!;
      const decision = target.dataset['decision'] as 'allow_once' | 'always_allow' | 'deny';
      void api
        .resolveBotInbox(id, decision)
        .then(() => {
          options.toast(`Resolved as ${decision}.`);
          return refreshStatus();
        })
        .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
    } else if (target.id === 'mbot-copy-webhook' && revealedWebhookToken) {
      if (window.momongaDesktop?.copyText(revealedWebhookToken)) options.toast('Copied webhook token.');
      else void navigator.clipboard?.writeText(revealedWebhookToken).then(() => options.toast('Copied webhook token.'));
    } else if (target.id === 'mbot-dismiss-webhook') {
      revealedWebhookToken = undefined;
      renderAll(true);
    }
  });

  centerEl.addEventListener('submit', (ev) => {
    const form = ev.target as HTMLFormElement;
    if (form.id !== 'mbot-message-form') return;
    ev.preventDefault();
    const activeBot = ensureSelectedBot();
    if (!activeBot) return;
    const input = form.querySelector<HTMLInputElement>('#mbot-message-input');
    const prompt = input?.value.trim() ?? '';
    if (prompt === '') return;
    if (input) input.value = '';
    const prevRunCount = snap ? snap.runs.filter((r) => r.botId === activeBot.id).length : 0;
    pendingOptimisticPrompt = { botId: activeBot.id, text: prompt, prevRunCount };
    renderAll(true);
    void api
      .triggerBot(activeBot.id, { prompt })
      .then(() => refreshStatus())
      .catch((err) => {
        pendingOptimisticPrompt = undefined;
        options.toast(err instanceof Error ? err.message : String(err));
        renderAll(true);
      });
  });

  rightEl.addEventListener('click', (ev) => {
    const target = (ev.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!target) return;
    if (target.id === 'mbot-right-collapse' || target.id === 'mbot-right-close') {
      rightOpen = false;
      renderAll(true);
    } else if (target.id === 'mbot-right-proof') {
      options.onOpenProof();
    } else if (target.id === 'mbot-bot-settings-btn') {
      modalMode = 'bot-settings';
      renderModal();
    } else if (target.id === 'mbot-add-routine-btn') {
      modalMode = 'add-routine';
      renderModal();
    } else if (target.dataset['toggleRoutine']) {
      const id = target.dataset['toggleRoutine']!;
      const paused = target.dataset['paused'] === '1';
      void api
        .updateBotRoutine(id, { paused: !paused })
        .then(() => refreshStatus())
        .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
    } else if (target.dataset['deleteRoutine']) {
      const id = target.dataset['deleteRoutine']!;
      void api
        .deleteBotRoutine(id)
        .then(() => refreshStatus())
        .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
    }
  });

  modalRootEl.addEventListener('click', (ev) => {
    const raw = ev.target as HTMLElement;
    if (raw.id === 'mbot-modal-backdrop' || raw.id === 'mbot-modal-close' || raw.id === 'mbot-modal-cancel') {
      closeModal();
      return;
    }
    const activeBot = ensureSelectedBot();
    if (!activeBot) return;
    if (raw.id === 'mbot-settings-toggle-pause') {
      void api
        .updateBot(activeBot.id, { paused: !activeBot.paused })
        .then(() => {
          closeModal();
          return refreshStatus();
        })
        .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
    } else if (raw.id === 'mbot-settings-delete') {
      void api
        .deleteBot(activeBot.id)
        .then(() => {
          selectedBotId = undefined;
          closeModal();
          return refreshStatus();
        })
        .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
    }
  });

  modalRootEl.addEventListener('submit', (ev) => {
    const form = ev.target as HTMLFormElement;
    ev.preventDefault();
    const fd = new FormData(form);
    if (form.id === 'mbot-create-form') {
      const budgetRaw = String(fd.get('maxCostPerDayUsd') ?? '').trim();
      const payload: Record<string, unknown> = {
        name: String(fd.get('name') ?? '').trim(),
        role: 'specialist',
        permissionMode: String(fd.get('permissionMode') ?? 'auto'),
        worktreeMode: String(fd.get('worktreeMode') ?? 'isolated'),
        cwd: String(fd.get('cwd') ?? options.defaultCwd).trim(),
        instructions: String(fd.get('instructions') ?? '').trim(),
      };
      if (budgetRaw !== '') payload['maxCostPerDayUsd'] = Number(budgetRaw);
      void api
        .createBot(payload)
        .then((created) => {
          selectedBotId = created.id;
          closeModal();
          options.toast(`${created.name} created.`);
          return refreshStatus();
        })
        .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
    } else if (form.id === 'mbot-routine-form') {
      const activeBot = ensureSelectedBot();
      if (!activeBot) return;
      const kind = String(fd.get('triggerKind') ?? 'cron');
      const val = String(fd.get('triggerValue') ?? '').trim();
      const missedPolicy = String(fd.get('missedPolicy') ?? 'skip');
      let trigger: Record<string, unknown> = { kind: 'manual' };
      if (kind === 'cron') trigger = { kind: 'schedule', schedule: { mode: 'cron', expression: val || '0 9 * * *' }, missedPolicy };
      else if (kind === 'every') trigger = { kind: 'schedule', schedule: { mode: 'every', intervalSeconds: Number(val || '300') }, missedPolicy };
      else if (kind === 'at') trigger = { kind: 'schedule', schedule: { mode: 'at', isoTime: val }, missedPolicy };
      else if (kind === 'file_watch') trigger = { kind: 'file_watch', paths: val ? val.split(',').map((s) => s.trim()).filter(Boolean) : ['.'] };
      else if (kind === 'git_watch') trigger = { kind: 'git_watch', ...(val ? { refs: [val] } : {}) };
      else if (kind === 'webhook') trigger = { kind: 'webhook', pathSlug: val || 'hook', enabled: true };
      void api
        .createBotRoutine({
          botId: activeBot.id,
          name: String(fd.get('name') ?? '').trim(),
          prompt: String(fd.get('prompt') ?? '').trim(),
          trigger,
        })
        .then((res) => {
          if (res.webhookToken) revealedWebhookToken = res.webhookToken;
          closeModal();
          options.toast('Routine added.');
          return refreshStatus();
        })
        .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
    } else if (form.id === 'mbot-settings-form') {
      const activeBot = ensureSelectedBot();
      if (!activeBot) return;
      const budgetRaw = String(fd.get('maxCostPerDayUsd') ?? '').trim();
      const patch: Record<string, unknown> = {
        instructions: String(fd.get('instructions') ?? '').trim(),
        permissionMode: String(fd.get('permissionMode') ?? 'auto'),
        worktreeMode: String(fd.get('worktreeMode') ?? 'isolated'),
        ...(budgetRaw === '' ? {} : { maxCostPerDayUsd: Number(budgetRaw) }),
      };
      void api
        .updateBot(activeBot.id, patch)
        .then(() => {
          closeModal();
          options.toast('Settings saved.');
          return refreshStatus();
        })
        .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
    }
  });

  if (options.initialTab === 'bots') {
    modalMode = 'create-bot';
    renderModal();
  }
  void refreshStatus();

  return {
    destroy() {
      destroyed = true;
      stopPolling();
    },
  };
};
