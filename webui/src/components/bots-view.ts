import { api } from '../api.ts';
import {
  OPEN_OUT_ICON,
  buildBotThreadHtml,
  folderBaseName,
  formatShortTime,
  formatTime12h,
  latestInboxOf,
  latestRunOf,
} from '../bot-thread.ts';
import { createImeGuard } from '../format.ts';
import { escapeHtml } from '../markdown.ts';
import type { BotInboxItem, BotRecord, BotRoutineRecord, BotRunRecord, BotStatusSnapshot } from '../types.ts';

export type BotsController = {
  destroy(): void;
  onBotStatus(): void;
};

export type MountBotsOptions = {
  readonly defaultCwd: string;
  readonly toast: (text: string) => void;
  readonly onOpenProof: (worktreePath?: string) => void;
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
const GEAR_ICON = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="2.1"/><path d="M8 2.1v1.4M8 12.5v1.4M2.1 8h1.4M12.5 8h1.4M3.8 3.8l1 1M11.2 11.2l1 1M12.2 3.8l-1 1M4.8 11.2l-1 1" stroke-linecap="round"/></svg>`;
const CLOSE_ICON = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>`;
const CLOCK_GREEN_ICON = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="var(--success)" stroke-width="1.5"><circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const PAUSED_ICON = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="var(--text-muted)" stroke-width="1.5"><circle cx="8" cy="8" r="6"/><path d="M6.4 5.7v4.6M9.6 5.7v4.6" stroke-linecap="round"/></svg>`;
const PLUGINS_ICON = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M6.5 2.5h3v3h3v3h-3v5h-3v-5h-3v-3h3z"/></svg>`;
const BACK_ICON = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.5L5.5 8 10 12.5"/></svg>`;
const LIST_ICON = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2.5 4h11M2.5 8h11M2.5 12h11"/></svg>`;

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

const botStateLabel = (bot: BotRecord, pausedAll: boolean): string => {
  if (pausedAll) return 'Paused';
  if (bot.paused) return 'Paused';
  if (bot.activeRunId) return 'Running';
  return 'Ready';
};

const previewForBot = (bot: BotRecord, runs: readonly BotRunRecord[], inbox: readonly BotInboxItem[]): { text: string; timeIso?: string; unread: boolean } => {
  const botRuns = runs.filter((r) => r.botId === bot.id);
  const lastRun = latestRunOf(botRuns);
  const botInbox = inbox.filter((item) => item.botId === bot.id);
  const unread = botInbox.some((item) => !item.read || (item.kind === 'approval' && item.resolution === undefined));
  if (lastRun) {
    const text =
      lastRun.status === 'running' || lastRun.status === 'queued'
        ? 'Working on your request…'
        : lastRun.summary ?? lastRun.error ?? lastRun.prompt;
    return { text, timeIso: lastRun.finishedAt ?? lastRun.startedAt, unread };
  }
  const latestInbox = latestInboxOf(botInbox);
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
  let rightOpen = typeof window === 'undefined' ? true : window.innerWidth > 960;
  let leftDrawerOpen = false;
  let revealedWebhookToken: string | undefined;
  let pendingOptimisticPrompt: { botId: string; text: string; runId?: string } | undefined;
  let lastRenderSig = '';
  let pollHandle: number | undefined;
  let modalMode: 'none' | 'create-bot' | 'add-routine' | 'bot-settings' = 'none';
  let confirmDeleteBot = false;
  let confirmDeleteRoutineId: string | undefined;
  const markedReadIds = new Set<string>();

  container.innerHTML = `
    <div class="mbot-root" id="mbot-root">
      <div class="mbot-shell" id="mbot-shell">
        <div class="mbot-drawer-backdrop" id="mbot-drawer-backdrop"></div>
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
  const drawerBackdropEl = container.querySelector('#mbot-drawer-backdrop') as HTMLElement;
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
    const toMark = snap.inbox.filter((item) => item.botId === botId && !item.read && item.kind !== 'approval' && !markedReadIds.has(item.id));
    if (toMark.length === 0) return;
    const ids = new Set(toMark.map((item) => item.id));
    for (const item of toMark) {
      markedReadIds.add(item.id);
      void api.markBotInboxRead(item.id).catch(() => {
        markedReadIds.delete(item.id);
      });
    }
    const nextInbox = snap.inbox.map((item) => (ids.has(item.id) ? { ...item, read: true } : item));
    snap = {
      ...snap,
      inbox: nextInbox,
      unreadInbox: nextInbox.filter((item) => !item.read).length,
    };
    options.onStatusUpdated(snap);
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
    const botSystemItems = snap.inbox.filter(
      (item) => item.botId === activeBot.id && (item.kind === 'alert' || item.kind === 'error' || item.kind === 'handoff'),
    );
    const systemAlerts = snap.inbox.filter((item) => item.botId === 'system' && !item.read);
    const stateText = botStateLabel(activeBot, snap.pausedAll);

    const systemBannerHtml = systemAlerts
      .slice(0, 3)
      .map(
        (alert) => `
          <div class="mbot-system-banner">
            <div class="mbot-system-banner-body">
              <strong>${escapeHtml(alert.title)}</strong>
              <span>${escapeHtml(alert.detail)}</span>
            </div>
            <button type="button" class="btn btn-sm" data-dismiss-system-id="${escapeHtml(alert.id)}">Dismiss</button>
          </div>
        `,
      )
      .join('');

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

    const threadHtml = buildBotThreadHtml({
      bot: activeBot,
      runs: botRuns,
      pendingApprovals,
      systemItems: botSystemItems,
      ...(pendingOptimisticPrompt === undefined ? {} : { pendingOptimisticPrompt }),
    });

    centerEl.innerHTML = `
      <header class="mbot-center-header">
        <div class="mbot-center-identity">
          <button type="button" class="mbot-icon-btn mbot-mobile-list-btn" id="mbot-toggle-left-btn" title="Show MomongaBot list" aria-label="Show MomongaBot list">${LIST_ICON}</button>
          ${renderBotAvatar(activeBot.name, 28)}
          <span class="mbot-center-name">${escapeHtml(activeBot.name)}</span>
          ${stateText !== 'Ready' ? `<span class="mbot-state-pill ${stateText.toLowerCase()}">${escapeHtml(stateText)}</span>` : ''}
        </div>
        <button type="button" class="mbot-icon-btn${rightOpen ? ' active' : ''}" id="mbot-toggle-right-btn" title="Toggle workspace &amp; routines" aria-label="Toggle workspace panel">${MONITOR_ICON}</button>
      </header>
      ${systemBannerHtml}
      ${tokenBanner}
      <div class="mbot-thread" id="mbot-thread">
        ${threadHtml}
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
    shellEl.classList.toggle('left-open', leftDrawerOpen);
    if (!snap || !activeBot || !rightOpen) {
      rightEl.innerHTML = '';
      return;
    }

    const routines = snap.routines.filter((r) => r.botId === activeBot.id);
    const botRuns = snap.runs.filter((r) => r.botId === activeBot.id);
    const lastRun = latestRunOf(botRuns);
    const stateText = botStateLabel(activeBot, snap.pausedAll);
    const previewLine =
      lastRun?.status === 'running'
        ? 'Executing task…'
        : lastRun?.summary ?? lastRun?.error ?? (activeBot.instructions || 'Waiting for next task or schedule');

    const routinesHtml =
      routines.length === 0
        ? `<div class="mbot-routines-empty">No routines yet. Click + to schedule one.</div>`
        : routines
            .map((routine) => {
              const active = routine.enabled && !routine.paused && !snap!.pausedAll;
              const isConfirming = confirmDeleteRoutineId === routine.id;
              return `
                <div class="mbot-routine-row">
                  <button type="button" class="mbot-routine-icon-btn" data-toggle-routine="${escapeHtml(routine.id)}" data-paused="${routine.paused ? '1' : '0'}" title="${routine.paused ? 'Resume routine' : 'Pause routine'}" aria-label="${routine.paused ? 'Resume routine' : 'Pause routine'}">
                    ${active ? CLOCK_GREEN_ICON : PAUSED_ICON}
                  </button>
                  <div class="mbot-routine-body">
                    <div class="mbot-routine-name">${escapeHtml(routine.name)}</div>
                    <div class="mbot-routine-sched">${escapeHtml(formatHumanSchedule(routine))}</div>
                  </div>
                  <button type="button" class="mbot-routine-del${isConfirming ? ' confirming' : ''}" data-delete-routine="${escapeHtml(routine.id)}" title="${isConfirming ? 'Click again to delete' : 'Delete routine'}" aria-label="${isConfirming ? 'Confirm delete routine' : 'Delete routine'}">${isConfirming ? 'Del?' : CLOSE_ICON}</button>
                </div>
              `;
            })
            .join('');

    rightEl.innerHTML = `
      <div class="mbot-right-header">
        <span class="mbot-right-title">Workspace</span>
        <div class="mbot-right-actions">
          <button type="button" class="mbot-icon-btn" id="mbot-right-proof" data-proof-path="${escapeHtml(activeBot.worktreePath ?? '')}" title="Open Changes &amp; Proof" aria-label="Open Changes and Proof">${OPEN_OUT_ICON}</button>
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
      const permSel = modalRootEl.querySelector<HTMLSelectElement>('select[name="permissionMode"]');
      const wtSel = modalRootEl.querySelector<HTMLSelectElement>('select[name="worktreeMode"]');
      permSel?.addEventListener('change', () => {
        if (!wtSel) return;
        wtSel.value = permSel.value === 'plan' ? 'shared' : 'isolated';
      });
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
                <label id="mbot-trigger-value-wrap">
                  <span id="mbot-trigger-value-label">Cron expression</span>
                  <input name="triggerValue" class="input-field mono" value="0 9 * * *" placeholder="0 9 * * *" />
                </label>
              </div>
              <label id="mbot-missed-policy-wrap">Missed schedule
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
      const kindSel = modalRootEl.querySelector<HTMLSelectElement>('select[name="triggerKind"]');
      const valueWrap = modalRootEl.querySelector<HTMLElement>('#mbot-trigger-value-wrap');
      const valueLabel = modalRootEl.querySelector<HTMLElement>('#mbot-trigger-value-label');
      const valueInput = modalRootEl.querySelector<HTMLInputElement>('input[name="triggerValue"]');
      const missedWrap = modalRootEl.querySelector<HTMLElement>('#mbot-missed-policy-wrap');
      const syncTriggerFields = (): void => {
        if (!kindSel || !valueWrap || !valueLabel || !valueInput || !missedWrap) return;
        const kind = kindSel.value;
        const isSchedule = kind === 'cron' || kind === 'every' || kind === 'at';
        missedWrap.style.display = isSchedule ? '' : 'none';
        valueWrap.style.display = kind === 'manual' ? 'none' : '';
        if (kind === 'cron') {
          valueLabel.textContent = 'Cron expression';
          valueInput.placeholder = '0 9 * * *';
          valueInput.value = '0 9 * * *';
        } else if (kind === 'every') {
          valueLabel.textContent = 'Interval (seconds, >=10)';
          valueInput.placeholder = '300';
          valueInput.value = '300';
        } else if (kind === 'at') {
          valueLabel.textContent = 'ISO-8601 timestamp';
          valueInput.placeholder = '2027-01-02T09:00:00Z';
          valueInput.value = '';
        } else if (kind === 'file_watch') {
          valueLabel.textContent = 'Relative paths (comma-separated)';
          valueInput.placeholder = 'src, package.json';
          valueInput.value = 'src';
        } else if (kind === 'git_watch') {
          valueLabel.textContent = 'Git ref';
          valueInput.placeholder = 'HEAD';
          valueInput.value = 'HEAD';
        } else if (kind === 'webhook') {
          valueLabel.textContent = 'Webhook slug';
          valueInput.placeholder = 'ci-hook';
          valueInput.value = 'ci-hook';
        }
      };
      kindSel?.addEventListener('change', syncTriggerFields);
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
              <label>Daily budget (USD, leave blank to clear)
                <input name="maxCostPerDayUsd" class="input-field" type="number" step="0.01" min="0.01" value="${activeBot.maxCostPerDayUsd === undefined ? '' : escapeHtml(String(activeBot.maxCostPerDayUsd))}" placeholder="optional" />
              </label>
              <div class="action-row" style="justify-content:space-between;margin-top:8px;">
                <div class="action-row">
                  <button type="button" class="btn btn-sm" id="mbot-settings-toggle-pause">${activeBot.paused ? 'Resume Bot' : 'Pause Bot'}</button>
                  <button type="button" class="btn btn-danger btn-sm" id="mbot-settings-delete">${confirmDeleteBot ? 'Confirm Delete' : 'Delete Bot'}</button>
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
      leftDrawerOpen,
      revealedWebhookToken,
      pendingOptimisticPrompt,
      confirmDeleteRoutineId,
    });
    if (!force && sig === lastRenderSig) return;
    lastRenderSig = sig;
    if (activeBot) markBotReadQuietly(activeBot.id);
    renderLeftPane(activeBot);
    renderCenterPane(activeBot);
    renderRightPane(activeBot);
    syncPolling();
  };

  const closeModal = (): void => {
    modalMode = 'none';
    confirmDeleteBot = false;
    renderModal();
  };

  const refreshStatus = async (): Promise<void> => {
    if (destroyed) return;
    try {
      const next = await api.botStatus();
      if (destroyed) return;
      snap = next;
      options.onStatusUpdated(next);
      if (pendingOptimisticPrompt?.runId !== undefined) {
        if (next.runs.some((r) => r.id === pendingOptimisticPrompt!.runId)) {
          pendingOptimisticPrompt = undefined;
        }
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

  drawerBackdropEl.addEventListener('click', () => {
    leftDrawerOpen = false;
    if (typeof window !== 'undefined' && window.innerWidth <= 960) rightOpen = false;
    renderAll(true);
  });

  listEl.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-select-bot]');
    if (!btn) return;
    selectedBotId = btn.dataset['selectBot']!;
    botImeGuard.reset();
    leftDrawerOpen = false;
    confirmDeleteRoutineId = undefined;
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
    } else if (target.id === 'mbot-toggle-left-btn') {
      leftDrawerOpen = !leftDrawerOpen;
      if (leftDrawerOpen && typeof window !== 'undefined' && window.innerWidth <= 960) rightOpen = false;
      renderAll(true);
    } else if (target.id === 'mbot-toggle-right-btn') {
      rightOpen = !rightOpen;
      if (rightOpen) leftDrawerOpen = false;
      renderAll(true);
    } else if (target.id === 'mbot-composer-add-routine') {
      modalMode = 'add-routine';
      renderModal();
    } else if (target.dataset['openProof']) {
      options.onOpenProof(target.dataset['openProof']);
    } else if (target.dataset['dismissSystemId']) {
      const id = target.dataset['dismissSystemId']!;
      void api
        .markBotInboxRead(id)
        .then(() => refreshStatus())
        .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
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

  const botImeGuard = createImeGuard();

  centerEl.addEventListener('compositionstart', (ev) => {
    if ((ev.target as HTMLElement | null)?.id === 'mbot-message-input') botImeGuard.onCompositionStart();
  });

  centerEl.addEventListener('compositionend', (ev) => {
    if ((ev.target as HTMLElement | null)?.id === 'mbot-message-input') botImeGuard.onCompositionEnd();
  });

  centerEl.addEventListener('focusout', (ev) => {
    if ((ev.target as HTMLElement | null)?.id === 'mbot-message-input') botImeGuard.onBlur();
  });

  centerEl.addEventListener('keydown', (ev) => {
    if ((ev.target as HTMLElement | null)?.id !== 'mbot-message-input') return;
    const ime = botImeGuard.handleKeydown(ev);
    if (ime.ignore) {
      if (ime.preventDefault) ev.preventDefault();
      return;
    }
  });

  centerEl.addEventListener('submit', (ev) => {
    const form = ev.target as HTMLFormElement;
    if (form.id !== 'mbot-message-form') return;
    ev.preventDefault();
    if (botImeGuard.isComposing()) return;
    const activeBot = ensureSelectedBot();
    if (!activeBot) return;
    const input = form.querySelector<HTMLInputElement>('#mbot-message-input');
    const prompt = input?.value.trim() ?? '';
    if (prompt === '') return;
    if (input) {
      const wasFocused = document.activeElement === input;
      botImeGuard.reset();
      input.value = '';
      if (wasFocused) {
        input.blur();
        input.focus();
      }
    }
    pendingOptimisticPrompt = { botId: activeBot.id, text: prompt };
    renderAll(true);
    void api
      .triggerBot(activeBot.id, { prompt })
      .then((res) => {
        if (!res.accepted) {
          pendingOptimisticPrompt = undefined;
          options.toast(res.message);
          return refreshStatus();
        }
        if (pendingOptimisticPrompt && res.run?.id) {
          pendingOptimisticPrompt = { ...pendingOptimisticPrompt, runId: res.run.id };
        }
        return refreshStatus();
      })
      .catch((err) => {
        pendingOptimisticPrompt = undefined;
        options.toast(err instanceof Error ? err.message : String(err));
        renderAll(true);
      });
  });

  rightEl.addEventListener('click', (ev) => {
    const target = (ev.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!target) return;
    if (target.id === 'mbot-right-close') {
      rightOpen = false;
      renderAll(true);
    } else if (target.id === 'mbot-right-proof') {
      const worktreePath = target.dataset['proofPath']?.trim();
      options.onOpenProof(worktreePath || undefined);
    } else if (target.id === 'mbot-bot-settings-btn') {
      confirmDeleteBot = false;
      modalMode = 'bot-settings';
      renderModal();
    } else if (target.id === 'mbot-add-routine-btn') {
      modalMode = 'add-routine';
      renderModal();
    } else if (target.dataset['toggleRoutine']) {
      const id = target.dataset['toggleRoutine']!;
      const paused = target.dataset['paused'] === '1';
      confirmDeleteRoutineId = undefined;
      void api
        .updateBotRoutine(id, { paused: !paused })
        .then(() => refreshStatus())
        .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
    } else if (target.dataset['deleteRoutine']) {
      const id = target.dataset['deleteRoutine']!;
      if (confirmDeleteRoutineId !== id) {
        confirmDeleteRoutineId = id;
        renderAll(true);
        return;
      }
      confirmDeleteRoutineId = undefined;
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
      if (!confirmDeleteBot) {
        confirmDeleteBot = true;
        renderModal();
        return;
      }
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
      const instructions = String(fd.get('instructions') ?? '').trim();
      const payload: Record<string, unknown> = {
        name: String(fd.get('name') ?? '').trim(),
        role: 'specialist',
        permissionMode: String(fd.get('permissionMode') ?? 'auto'),
        worktreeMode: String(fd.get('worktreeMode') ?? 'isolated'),
        cwd: String(fd.get('cwd') ?? options.defaultCwd).trim(),
        instructions,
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
      else if (kind === 'file_watch') trigger = { kind: 'file_watch', paths: val ? val.split(',').map((s) => s.trim()).filter(Boolean) : ['src'] };
      else if (kind === 'git_watch') trigger = { kind: 'git_watch', ...(val ? { refs: [val] } : {}) };
      else if (kind === 'webhook') trigger = { kind: 'webhook', pathSlug: val || 'ci-hook', enabled: true };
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
        maxCostPerDayUsd: budgetRaw === '' ? null : Number(budgetRaw),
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
    onBotStatus() {
      if (!destroyed) void refreshStatus();
    },
  };
};
