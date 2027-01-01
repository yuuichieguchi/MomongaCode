import { api, subscribeEvents, UnauthorizedError } from './api.ts';
import { renderAuthScreen } from './components/auth-screen.ts';
import { mountChatView } from './components/chat-view.ts';
import type { ChatController } from './components/chat-view.ts';
import { renderChangesProofView } from './components/changes-proof-view.ts';
import { mountBotsView } from './components/bots-view.ts';
import type { BotsController } from './components/bots-view.ts';
import { mountFactoryView } from './components/factory-view.ts';
import type { FactoryBadgeState, FactoryController } from './components/factory-view.ts';
import { renderOnboardingBanner } from './components/onboarding-view.ts';
import { renderCodeGraphView } from './components/codegraph-view.ts';
import { renderExtensionsView } from './components/extensions-view.ts';
import { renderInspectView } from './components/inspect-view.ts';
import { openLanModal } from './components/lan-modal.ts';
import { renderMemoryRulesView } from './components/memory-rules-view.ts';
import { mountModelDropdown } from './components/model-dropdown.ts';
import { renderModelsView } from './components/models-view.ts';
import { renderOraclesView } from './components/oracles-view.ts';
import { renderOverlayModal } from './components/overlay-modal.ts';
import { renderSettingsView } from './components/settings-view.ts';
import { mountTerminalView } from './components/terminal-view.ts';
import type { TerminalController } from './components/terminal-view.ts';
import { isImeComposingKey, resolveEffectiveTheme } from './format.ts';
import { escapeHtml } from './markdown.ts';
import type { ServerInfo, SessionSummary, ThemeId, WebUiEvent, WebUiPanel, WebUiSnapshot } from './types.ts';

const THEMES: readonly { readonly id: ThemeId; readonly label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
  { id: 'dark-colorblind', label: 'Dark CB' },
  { id: 'light-colorblind', label: 'Light CB' },
];
const THEME_STORAGE_KEY = 'momonga.webui.theme';

const BRAND_SVG = `
  <svg class="brand-mark" viewBox="0 0 64 64" aria-hidden="true">
    <rect width="64" height="64" rx="14" fill="var(--bg-elev-2)"/>
    <path d="M12 28c2-11 10-16 20-16s18 5 20 16c1 7-2 15-8 19-4 3-8 4-12 4s-8-1-12-4c-6-4-9-12-8-19z" fill="var(--membrane)" opacity="0.28"/>
    <path d="M21 15l4 7M43 15l-4 7" stroke="var(--fur)" stroke-width="4" stroke-linecap="round"/>
    <ellipse cx="32" cy="30" rx="14" ry="12" fill="var(--face)"/>
    <circle cx="27" cy="29" r="2.3" fill="#1b1f24"/>
    <circle cx="37" cy="29" r="2.3" fill="#1b1f24"/>
    <path d="M29.5 33.5c1.5 1.4 3.5 1.4 5 0" fill="none" stroke="var(--fur)" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M10 27c4-7 11-10 22-10s18 3 22 10c2 4 0 11-5 15" fill="none" stroke="var(--membrane)" stroke-width="3" stroke-linecap="round"/>
    <path class="brand-tail" d="M32 42v6c0 4 4 6 8 4" fill="none" stroke="var(--fur)" stroke-width="3.2" stroke-linecap="round"/>
  </svg>
`;

const QR_ICON_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="2" width="4.5" height="4.5" rx="0.8"/><rect x="9.5" y="2" width="4.5" height="4.5" rx="0.8"/><rect x="2" y="9.5" width="4.5" height="4.5" rx="0.8"/><path d="M10 10h1.5v1.5H10zM12.5 10H14v2.5h-1.5zM10 12.5h2V14h-2zM13.2 13.2h.8v.8h-.8z" fill="currentColor" stroke="none"/></svg>`;
const MORE_ICON_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>`;
const TOOLS_ICON_SVG = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/></svg>`;
const TOOLS_CHEVRON_SVG = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>`;
const AGENT_ACTIVE_SVG = `<svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2L14 8L8 14L2 8Z" fill="currentColor"/></svg>`;
const AGENT_INACTIVE_SVG = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.4L13.6 8L8 13.6L2.4 8Z"/></svg>`;

const TOOLS_NAV: readonly { readonly id: WebUiPanel; readonly label: string; readonly icon: string }[] = [
  {
    id: 'proof',
    label: 'Changes & Proof',
    icon: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="2.5" width="12" height="9" rx="1.5"/><path d="M5 13.5h6M5.5 7.2l1.8 1.8 3.2-3.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  },
  {
    id: 'inspect',
    label: 'Inspect',
    icon: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'codegraph',
    label: 'CodeGraph',
    icon: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="3.5" cy="8" r="2"/><circle cx="12.5" cy="4" r="2"/><circle cx="12.5" cy="12" r="2"/><path d="M5.4 7.2L10.6 4.8M5.4 8.8l5.2 2.4"/></svg>`,
  },
  {
    id: 'oracles',
    label: 'Oracles',
    icon: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 2l5.5 3v6L8 14l-5.5-3V5L8 2z"/><path d="M8 8l5.5-3M8 8v6M8 8L2.5 5"/></svg>`,
  },
  {
    id: 'memory',
    label: 'Memory & Rules',
    icon: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 3.5h10v9H3z"/><path d="M5.5 6.5h5M5.5 9.5h3.5" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'extensions',
    label: 'MCP & Skills',
    icon: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6.5 2.5h3v3h3v3h-3v5h-3v-5h-3v-3h3z" stroke-linejoin="round"/></svg>`,
  },
  {
    id: 'terminal',
    label: 'Terminal',
    icon: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M4.5 6l2.5 2-2.5 2M8.2 10.5h3.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  },
];

const SETTINGS_NAV_ITEM: { readonly id: WebUiPanel; readonly label: string; readonly icon: string } = {
  id: 'settings',
  label: 'Settings',
  icon: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="2.2"/><path d="M8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1" stroke-linecap="round"/></svg>`,
};

const readStoredTheme = (): ThemeId => {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved !== null && THEMES.some((t) => t.id === saved)) return saved as ThemeId;
  } catch {
    // ignore storage errors
  }
  return 'auto';
};

const applyTheme = (theme: ThemeId): void => {
  const prefersLight =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: light)').matches;
  document.documentElement.dataset['theme'] = resolveEffectiveTheme(theme, prefersLight);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // ignore storage errors
  }
};

const folderNameOf = (cwd: string): string => {
  const parts = cwd.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || cwd;
};

const hashToken = (): string | undefined => {
  const hash = window.location.hash;
  if (!hash.startsWith('#')) return undefined;
  const params = new URLSearchParams(hash.slice(1));
  const tok = params.get('token');
  return tok === null || tok.trim() === '' ? undefined : tok.trim();
};

const stripHashToken = (): void => {
  if (window.location.hash.includes('token=')) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
};

const bootstrap = async (): Promise<void> => {
  const appEl = document.getElementById('app');
  if (appEl === null) return;

  let currentTheme = readStoredTheme();
  applyTheme(currentTheme);

  const initialToken = hashToken();
  if (initialToken !== undefined) {
    try {
      await api.loginWithToken(initialToken);
      stripHashToken();
    } catch {
      // Fall through to auth check / auth screen
    }
  }

  try {
    await api.checkAuth();
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      renderAuthScreen(appEl, () => bootstrap());
      return;
    }
    throw err;
  }

  let snapshot = await api.state();
  if (THEMES.some((t) => t.id === snapshot.theme)) {
    currentTheme = snapshot.theme;
    applyTheme(currentTheme);
  }
  const colorSchemeMedia = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: light)') : undefined;
  colorSchemeMedia?.addEventListener?.('change', () => {
    if (currentTheme === 'auto') applyTheme('auto');
  });
  let sessions: SessionSummary[] = [];
  let activePanel: WebUiPanel = 'chat';
  let chatCtrl: ChatController | undefined;
  let botsCtrl: BotsController | undefined;
  let factoryCtrl: FactoryController | undefined;
  let terminalCtrl: TerminalController | undefined;
  let unsubscribeSse: (() => void) | undefined;
  let moreMenuOpen = false;
  let toolsExpanded = false;
  let botBadge = { pausedAll: false, activeBots: 0, runningBotRuns: 0, pendingApprovals: 0, unreadInbox: 0 };
  let factoryBadge: FactoryBadgeState = { pausedEffective: false, toApproveCount: 0, eligibleBatchApproveCount: 0, workingCount: 0, rulesLiveToday: 0, shippedToday: 0, repeatsPerHour: 0 };
  let prevPendingApprovals = 0;
  let recentFolders: readonly string[] = [snapshot.cwd];

  appEl.innerHTML = `
    <div class="app-shell" id="app-shell">
      <header class="topbar">
        <div class="topbar-left">
          <button type="button" class="btn btn-sm menu-btn" id="menu-toggle-btn" aria-label="Menu">☰</button>
          <button type="button" class="brand-btn wagging" id="brand-home-btn" title="Back to chat">
            ${BRAND_SVG}
            <span class="brand-name">MomongaCode</span>
          </button>
          <div class="mode-switch" role="tablist" aria-label="Workspace mode">
            <button type="button" class="mode-switch-btn active" id="mode-code-btn" data-mode="code" role="tab" aria-selected="true">Code</button>
            <button type="button" class="mode-switch-btn" id="mode-bot-btn" data-mode="bot" role="tab" aria-selected="false">
              MomongaBot<span class="mode-switch-dot hidden" id="mode-bot-dot"></span>
            </button>
            <button type="button" class="mode-switch-btn" id="mode-factory-btn" data-mode="factory" role="tab" aria-selected="false">
              Factory<span class="mode-switch-dot mf-mode-dot hidden" id="mode-factory-dot"></span>
            </button>
          </div>
          <button type="button" class="cwd-pill mono" id="cwd-pill" title="Switch folder"></button>
        </div>
        <div class="topbar-right">
          <span class="status-dot" id="conn-dot" title="Connected"></span>
          <button type="button" class="topbar-pill hidden" id="topbar-bots-pause-btn" title="Emergency pause or resume all bots"></button>
          <button type="button" class="topbar-pill topbar-proof-btn" id="topbar-proof-btn" title="Open Changes &amp; Visual Proof">
            <span>Changes &amp; Proof</span>
          </button>
          <div class="dropdown-anchor" id="model-anchor">
            <button type="button" class="topbar-pill" id="model-pill-btn" aria-haspopup="menu" aria-expanded="false" title="Switch or add model">
              <span id="model-pill-label"></span>
              <span class="chevron">▾</span>
            </button>
            <div id="model-dropdown-root"></div>
          </div>
          <select class="pill-select" id="mode-select" title="Permission mode"></select>
          <select class="pill-select" id="effort-select" title="Reasoning effort"></select>
          <button type="button" class="icon-btn lan-icon-btn" id="lan-btn" title="Connect &amp; LAN QR code" aria-label="Connect and LAN QR code">
            ${QR_ICON_SVG}
            <span class="lan-active-dot hidden" id="lan-active-dot"></span>
          </button>
          <div class="dropdown-anchor" id="more-anchor">
            <button type="button" class="icon-btn" id="more-menu-btn" title="Session &amp; display actions" aria-label="More actions" aria-haspopup="menu" aria-expanded="false">${MORE_ICON_SVG}</button>
            <div id="more-menu-root"></div>
          </div>
        </div>
      </header>
      <div class="sidebar-backdrop" id="sidebar-backdrop"></div>
      <aside class="sidebar" id="sidebar">
        <div class="sidebar-top">
          <button type="button" class="btn btn-primary new-convo-btn" id="new-session-btn">+ New conversation</button>
        </div>
        <div class="sidebar-sessions-header">
          <span id="sidebar-sessions-title">Sessions</span>
        </div>
        <input id="session-search" class="session-search" type="search" placeholder="Search sessions…" />
        <div class="sidebar-middle">
          <div class="sessions-list" id="sessions-list"></div>
          <div class="sidebar-agents" id="sidebar-agents"></div>
        </div>
        <nav class="sidebar-footer" id="sidebar-nav" aria-label="Workspace tools"></nav>
        <div class="sidebar-version mono" id="sidebar-version"></div>
      </aside>
      <main class="main-area" id="main-area"></main>
    </div>
    <div id="overlay-root"></div>
    <div id="lan-modal-root"></div>
    <div class="toast-container" id="toast-root"></div>
  `;

  const shellEl = appEl.querySelector('#app-shell') as HTMLElement;
  const brandBtn = appEl.querySelector('#brand-home-btn') as HTMLButtonElement;
  const modeCodeBtn = appEl.querySelector('#mode-code-btn') as HTMLButtonElement;
  const modeBotBtn = appEl.querySelector('#mode-bot-btn') as HTMLButtonElement;
  const modeBotDot = appEl.querySelector('#mode-bot-dot') as HTMLElement;
  const modeFactoryBtn = appEl.querySelector('#mode-factory-btn') as HTMLButtonElement;
  const modeFactoryDot = appEl.querySelector('#mode-factory-dot') as HTMLElement;
  const cwdPill = appEl.querySelector('#cwd-pill') as HTMLButtonElement;
  const botsPauseBtn = appEl.querySelector('#topbar-bots-pause-btn') as HTMLButtonElement;
  const connDot = appEl.querySelector('#conn-dot') as HTMLElement;
  const modelPillBtn = appEl.querySelector('#model-pill-btn') as HTMLButtonElement;
  const modelPillLabel = appEl.querySelector('#model-pill-label') as HTMLElement;
  const modelDropdownRoot = appEl.querySelector('#model-dropdown-root') as HTMLElement;
  const effortSelect = appEl.querySelector('#effort-select') as HTMLSelectElement;
  const modeSelect = appEl.querySelector('#mode-select') as HTMLSelectElement;
  const lanActiveDot = appEl.querySelector('#lan-active-dot') as HTMLElement;
  const moreBtn = appEl.querySelector('#more-menu-btn') as HTMLButtonElement;
  const moreMenuRoot = appEl.querySelector('#more-menu-root') as HTMLElement;
  const sidebarEl = appEl.querySelector('#sidebar') as HTMLElement;
  const backdropEl = appEl.querySelector('#sidebar-backdrop') as HTMLElement;
  const navEl = appEl.querySelector('#sidebar-nav') as HTMLElement;
  const sessionsTitleEl = appEl.querySelector('#sidebar-sessions-title') as HTMLElement;
  const sessionSearchEl = appEl.querySelector('#session-search') as HTMLInputElement;
  const sessionsListEl = appEl.querySelector('#sessions-list') as HTMLElement;
  const agentsListEl = appEl.querySelector('#sidebar-agents') as HTMLElement;
  const sidebarVersionEl = appEl.querySelector('#sidebar-version') as HTMLElement;
  const mainAreaEl = appEl.querySelector('#main-area') as HTMLElement;
  const overlayRootEl = appEl.querySelector('#overlay-root') as HTMLElement;
  const lanRootEl = appEl.querySelector('#lan-modal-root') as HTMLElement;
  const toastRootEl = appEl.querySelector('#toast-root') as HTMLElement;

  const toast = (text: string): void => {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    toastRootEl.appendChild(el);
    window.setTimeout(() => el.remove(), 3500);
  };

  const closeSidebarMobile = (): void => {
    sidebarEl.classList.remove('open');
    backdropEl.classList.remove('open');
  };

  appEl.querySelector('#menu-toggle-btn')?.addEventListener('click', () => {
    const open = !sidebarEl.classList.contains('open');
    sidebarEl.classList.toggle('open', open);
    backdropEl.classList.toggle('open', open);
  });
  appEl.querySelector('#topbar-proof-btn')?.addEventListener('click', () => {
    toolsExpanded = true;
    switchPanel('proof');
  });
  backdropEl.addEventListener('click', closeSidebarMobile);

  const updateBotBadge = (next: { pausedAll: boolean; activeBots: number; runningBotRuns: number; pendingApprovals: number; unreadInbox: number }): void => {
    const newApprovals = next.pendingApprovals > prevPendingApprovals;
    prevPendingApprovals = next.pendingApprovals;
    botBadge = next;
    window.momongaDesktop?.setBotBadge(next.activeBots, next.pendingApprovals);
    if (newApprovals) {
      window.momongaDesktop?.notify('MomongaCode Bot Approval', `${next.pendingApprovals} pending approval card(s) require review.`);
    }
    const showPause = next.activeBots > 0 || next.runningBotRuns > 0 || next.pausedAll;
    botsPauseBtn.classList.toggle('hidden', !showPause);
    botsPauseBtn.textContent = next.pausedAll ? 'Resume Bots' : 'Pause All Bots';
    botsPauseBtn.classList.toggle('bot-pause-active', next.pausedAll);
    modeBotDot.classList.toggle('hidden', next.pendingApprovals === 0 && next.unreadInbox === 0);
    renderNav();
  };

  const updateFactoryBadge = (next: FactoryBadgeState): void => {
    factoryBadge = next;
    modeFactoryDot.classList.toggle('hidden', next.toApproveCount === 0);
    renderNav();
  };

  void api.factoryStatus().then((snap) => {
    updateFactoryBadge({
      pausedEffective: snap.pausedEffective,
      toApproveCount: snap.kpis.toApproveCount,
      eligibleBatchApproveCount: snap.kpis.eligibleBatchApproveCount,
      workingCount: snap.kpis.workingCount,
      rulesLiveToday: snap.kpis.rulesLiveToday,
      shippedToday: snap.kpis.shippedToday,
      repeatsPerHour: snap.kpis.repeatsPerHour,
    });
  }).catch(() => undefined);

  void api.desktopStatus().then((st) => {
    recentFolders = st.recentFolders;
    updateBotBadge(st);
  }).catch(() => undefined);

  botsPauseBtn.addEventListener('click', () => {
    const call = botBadge.pausedAll ? api.resumeAllBots() : api.pauseAllBots('Paused from top bar');
    void call
      .then((snap) => {
        updateBotBadge(snap);
        toast(snap.pausedAll ? 'All bots paused.' : 'Bots resumed.');
      })
      .catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });

  cwdPill.addEventListener('click', () => {
    const openPicker = async (): Promise<void> => {
      if (window.momongaDesktop?.isDesktop) {
        const picked = await window.momongaDesktop.pickFolder(snapshot.cwd);
        if (!picked) return;
        const switched = await api.switchFolder(picked);
        recentFolders = switched.recentFolders;
        const nextSnap = await api.state();
        applySnapshot(nextSnap);
        void refreshSessions();
        toast(`Switched folder to ${switched.cwd}`);
        return;
      }
      const typed = window.prompt(`Switch folder (recent: ${recentFolders.slice(0, 3).join(', ')}):`, snapshot.cwd);
      if (!typed || typed.trim() === '' || typed.trim() === snapshot.cwd) return;
      const switched = await api.switchFolder(typed.trim());
      recentFolders = switched.recentFolders;
      const nextSnap = await api.state();
      applySnapshot(nextSnap);
      void refreshSessions();
      toast(`Switched folder to ${switched.cwd}`);
    };
    void openPicker().catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });

  const renderNav = (): void => {
    const activeTool = TOOLS_NAV.find((item) => item.id === activePanel);
    const toolButtons = TOOLS_NAV.map(
      (item) =>
        `<button type="button" class="nav-btn${item.id === activePanel ? ' active' : ''}" data-panel="${item.id}">${item.icon}<span>${escapeHtml(item.label)}</span></button>`,
    ).join('');
    const botCountText =
      botBadge.pendingApprovals > 0
        ? `<span class="badge badge-awaiting">${botBadge.pendingApprovals}</span>`
        : botBadge.activeBots > 0
          ? `<span class="sidebar-agents-count">${botBadge.activeBots}</span>`
          : '';
    const factoryCountText =
      factoryBadge.toApproveCount > 0
        ? `<span class="badge badge-awaiting">${factoryBadge.toApproveCount}</span>`
        : factoryBadge.workingCount > 0
          ? `<span class="sidebar-agents-count">${factoryBadge.workingCount}</span>`
          : '';
    navEl.innerHTML = `
      <button type="button" class="nav-btn${activePanel === 'bots' ? ' active' : ''}" data-panel="bots">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="4.5" width="10" height="8" rx="2"/><circle cx="6.2" cy="8.5" r="1"/><circle cx="9.8" cy="8.5" r="1"/><path d="M8 2v2.5M5.5 14h5" stroke-linecap="round"/></svg>
        <span>MomongaBot</span>
        <span class="sidebar-tools-right">${botCountText}</span>
      </button>
      <button type="button" class="nav-btn${activePanel === 'factory' ? ' active' : ''}" data-panel="factory">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M2 13V7l4 2V7l4 2V4h4v9H2z"/></svg>
        <span>MomongaFactory</span>
        <span class="sidebar-tools-right">${factoryCountText}</span>
      </button>
      <button type="button" class="nav-btn sidebar-tools-toggle${!toolsExpanded && activeTool !== undefined ? ' active' : ''}" id="sidebar-tools-toggle" aria-expanded="${toolsExpanded ? 'true' : 'false'}">
        ${TOOLS_ICON_SVG}
        <span>Tools</span>
        <span class="sidebar-tools-right">
          ${!toolsExpanded && activeTool !== undefined ? `<span class="sidebar-tools-active-hint">${escapeHtml(activeTool.label)}</span>` : ''}
          <span class="sidebar-tools-chevron${toolsExpanded ? ' open' : ''}">${TOOLS_CHEVRON_SVG}</span>
        </span>
      </button>
      <div class="sidebar-tools-list${toolsExpanded ? '' : ' hidden'}" id="sidebar-tools-list">
        ${toolButtons}
      </div>
      <button type="button" class="nav-btn${SETTINGS_NAV_ITEM.id === activePanel ? ' active' : ''}" data-panel="${SETTINGS_NAV_ITEM.id}">${SETTINGS_NAV_ITEM.icon}<span>${escapeHtml(SETTINGS_NAV_ITEM.label)}</span></button>
    `;
  };

  const renderSessions = (): void => {
    const q = sessionSearchEl.value.trim().toLowerCase();
    const filtered = q === '' ? sessions : sessions.filter((s) => (s.name ?? s.firstPrompt ?? s.id).toLowerCase().includes(q));
    sessionsListEl.innerHTML =
      filtered.length === 0
        ? '<div style="padding:8px;color:var(--text-muted);font-size:12px;">No conversations yet.</div>'
        : filtered
            .map((s) => {
              const title = s.name || s.firstPrompt || s.id.slice(0, 8);
              const active = s.id === snapshot.sessionId;
              const activity = snapshot.sessionActivity[s.id] ?? s.activity;
              const activityMark =
                activity === 'waiting'
                  ? `<span class="session-activity waiting" title="Waiting for approval/input">!</span>`
                  : activity === 'running'
                    ? `<span class="session-activity running" title="Running in background">●</span>`
                    : '';
              return `
                <button type="button" class="session-item${active ? ' active' : ''}" data-session-id="${escapeHtml(s.id)}">
                  <span class="session-item-top">
                    <span class="session-title">${escapeHtml(title)}</span>
                    ${activityMark}
                  </span>
                  <span class="session-meta"><span>${s.runs} runs</span><span>${escapeHtml(s.id.slice(0, 8))}</span></span>
                </button>
              `;
            })
            .join('');
  };

  const refreshSessions = async (): Promise<void> => {
    try {
      const res = await api.sessions();
      sessions = res.sessions;
      renderSessions();
    } catch {
      // ignore transient error
    }
  };

  const updateLanIndicator = (info: ServerInfo): void => {
    lanActiveDot.classList.toggle('hidden', !info.lan);
  };
  void api.serverInfo().then(updateLanIndicator).catch(() => undefined);

  const switchPanel = (panel: WebUiPanel, tab?: string): void => {
    activePanel = panel;
    const isBotMode = panel === 'bots';
    const isFactoryMode = panel === 'factory';
    const isCodeMode = !isBotMode && !isFactoryMode;
    shellEl.classList.toggle('momongabot-mode', isBotMode);
    shellEl.classList.toggle('factory-mode', isFactoryMode);
    modeCodeBtn.classList.toggle('active', isCodeMode);
    modeCodeBtn.setAttribute('aria-selected', isCodeMode ? 'true' : 'false');
    modeBotBtn.classList.toggle('active', isBotMode);
    modeBotBtn.setAttribute('aria-selected', isBotMode ? 'true' : 'false');
    modeFactoryBtn.classList.toggle('active', isFactoryMode);
    modeFactoryBtn.setAttribute('aria-selected', isFactoryMode ? 'true' : 'false');
    closeSidebarMobile();
    renderNav();
    chatCtrl?.destroy();
    chatCtrl = undefined;
    botsCtrl?.destroy();
    botsCtrl = undefined;
    factoryCtrl?.destroy();
    factoryCtrl = undefined;
    terminalCtrl = undefined;
    if (panel === 'chat') {
      chatCtrl = mountChatView(mainAreaEl, toast);
      chatCtrl.update(snapshot);
      if (!snapshot.model && !snapshot.shownModel) {
        renderOnboardingBanner(mainAreaEl, toast, () => switchPanel('models'));
      }
    } else if (panel === 'factory') {
      factoryCtrl = mountFactoryView(mainAreaEl, {
        defaultCwd: snapshot.cwd,
        toast,
        onOpenProof: (worktreePath?: string) => {
          toolsExpanded = true;
          activePanel = 'proof';
          shellEl.classList.remove('factory-mode');
          modeCodeBtn.classList.add('active');
          modeCodeBtn.setAttribute('aria-selected', 'true');
          modeFactoryBtn.classList.remove('active');
          modeFactoryBtn.setAttribute('aria-selected', 'false');
          closeSidebarMobile();
          renderNav();
          factoryCtrl?.destroy();
          factoryCtrl = undefined;
          void renderChangesProofView(mainAreaEl, toast, worktreePath, () => switchPanel('factory'));
        },
        onStatusUpdated: updateFactoryBadge,
      });
    } else if (panel === 'bots') {
      botsCtrl = mountBotsView(mainAreaEl, {
        defaultCwd: snapshot.cwd,
        toast,
        onOpenProof: (worktreePath?: string) => {
          toolsExpanded = true;
          activePanel = 'proof';
          shellEl.classList.remove('momongabot-mode');
          modeCodeBtn.classList.add('active');
          modeCodeBtn.setAttribute('aria-selected', 'true');
          modeBotBtn.classList.remove('active');
          modeBotBtn.setAttribute('aria-selected', 'false');
          closeSidebarMobile();
          renderNav();
          chatCtrl?.destroy();
          chatCtrl = undefined;
          botsCtrl?.destroy();
          botsCtrl = undefined;
          terminalCtrl = undefined;
          void renderChangesProofView(mainAreaEl, toast, worktreePath, () => switchPanel('bots'));
        },
        onOpenPlugins: () => {
          toolsExpanded = true;
          switchPanel('extensions');
        },
        onBackToCode: () => switchPanel('chat'),
        onStatusUpdated: updateBotBadge,
        ...(tab === undefined ? {} : { initialTab: tab }),
      });
    } else if (panel === 'proof') {
      void renderChangesProofView(mainAreaEl, toast);
    } else if (panel === 'inspect') {
      void renderInspectView(mainAreaEl, toast, tab);
    } else if (panel === 'codegraph') {
      void renderCodeGraphView(mainAreaEl, toast);
    } else if (panel === 'oracles') {
      void renderOraclesView(mainAreaEl, toast);
    } else if (panel === 'models') {
      void renderModelsView(mainAreaEl, snapshot, toast);
    } else if (panel === 'settings') {
      void renderSettingsView(
        mainAreaEl,
        snapshot,
        currentTheme,
        (next) => {
          currentTheme = next;
          applyTheme(next);
          void api.slash(`/theme ${next}`).catch(() => undefined);
          toast(`Theme: ${next}`);
        },
        toast,
        () => switchPanel('models'),
      );
    } else if (panel === 'memory') {
      void renderMemoryRulesView(mainAreaEl, toast);
    } else if (panel === 'extensions') {
      void renderExtensionsView(
        mainAreaEl,
        (skillName) => {
          switchPanel('chat');
          chatCtrl?.setDraftText(`/${skillName} `);
        },
        toast,
      );
    } else if (panel === 'terminal') {
      terminalCtrl = mountTerminalView(mainAreaEl, snapshot.terminal, toast);
    }
  };

  const renderSidebarMeta = (): void => {
    sessionsTitleEl.textContent = `Sessions in ${folderNameOf(snapshot.cwd)}`;
    const upd = snapshot.updateStatus;
    const updText =
      upd === undefined
        ? ''
        : upd.kind === 'downloading'
          ? `updating v${upd.version}${upd.percent === undefined ? '' : ` ${upd.percent}%`}`
          : upd.kind === 'installing'
            ? `installing v${upd.version}`
            : `v${upd.version} ready`;
    sidebarVersionEl.innerHTML = `<span>v${escapeHtml(snapshot.version)}</span>${updText ? `<span class="sidebar-update-pill" title="Update status">${escapeHtml(updText)}</span>` : ''}`;

    const shownRunId = snapshot.shownAgent?.runId;
    const mainActive = shownRunId === undefined;
    const agentRows = [
      `<button type="button" class="agent-row${mainActive ? ' active' : ''}" data-agent-run-id="" title="Main agent transcript">${mainActive ? AGENT_ACTIVE_SVG : AGENT_INACTIVE_SVG}<span class="agent-row-name">main</span></button>`,
      ...snapshot.subagents.map((sub) => {
        const isShown = shownRunId === sub.runId;
        const label = sub.title ? `${sub.agent}: ${sub.title}` : sub.agent;
        return `<button type="button" class="agent-row${isShown ? ' active' : ''}${sub.awaitingApproval ? ' waiting' : ''}" data-agent-run-id="${escapeHtml(sub.runId)}" title="${escapeHtml(label)}">${isShown ? AGENT_ACTIVE_SVG : AGENT_INACTIVE_SVG}<span class="agent-row-name">${escapeHtml(label)}</span>${sub.awaitingApproval ? '<span class="badge badge-awaiting">wait</span>' : ''}</button>`;
      }),
    ];
    const countBadge =
      snapshot.subagents.length > 0 ? `<span class="sidebar-agents-count">${snapshot.subagents.length + 1}</span>` : '';
    agentsListEl.innerHTML = `
      <div class="sidebar-agents-title"><span>Agents</span>${countBadge}</div>
      <div class="sidebar-agents-list">${agentRows.join('')}</div>
    `;
  };

  const renderTopbarFromSnapshot = (): void => {
    const folder = folderNameOf(snapshot.cwd);
    cwdPill.textContent = snapshot.gitBranch ? `${folder} · ⑂ ${snapshot.gitBranch}` : folder;
    cwdPill.title = snapshot.cwd;
    connDot.classList.toggle('busy', snapshot.busy);
    shellEl.classList.toggle('busy', snapshot.busy);
    modelPillLabel.textContent = snapshot.shownModel ?? snapshot.model ?? 'Connect model';

    if (snapshot.availableAgentEfforts !== undefined && snapshot.availableAgentEfforts.length > 0) {
      effortSelect.classList.remove('hidden');
      effortSelect.innerHTML = snapshot.availableAgentEfforts
        .map((eff) => `<option value="${escapeHtml(eff.value)}" ${eff.value === snapshot.agentEffort ? 'selected' : ''}>effort: ${escapeHtml(eff.name)}</option>`)
        .join('');
    } else if (snapshot.availableEfforts.length === 0) {
      effortSelect.classList.add('hidden');
    } else {
      effortSelect.classList.remove('hidden');
      effortSelect.innerHTML = [
        '<option value="">effort: default</option>',
        ...snapshot.availableEfforts.map((eff) => `<option value="${escapeHtml(eff)}" ${eff === snapshot.effort ? 'selected' : ''}>effort: ${escapeHtml(eff)}</option>`),
      ].join('');
    }

    if (snapshot.availableAgentModes !== undefined && snapshot.availableAgentModes.length > 0) {
      modeSelect.innerHTML = snapshot.availableAgentModes
        .map((m) => `<option value="${escapeHtml(m.value)}" ${m.value === snapshot.agentMode ? 'selected' : ''}>${escapeHtml(m.name)}</option>`)
        .join('');
    } else {
      modeSelect.innerHTML = snapshot.availableModes
        .map((m) => `<option value="${escapeHtml(m)}" ${m === snapshot.mode ? 'selected' : ''}>${escapeHtml(m)}</option>`)
        .join('');
    }
    renderSidebarMeta();
  };

  const applySnapshot = (next: WebUiSnapshot): void => {
    const prevOverlayJson = JSON.stringify(snapshot.overlay);
    const nextOverlayJson = JSON.stringify(next.overlay);
    const prevSessionId = snapshot.sessionId;
    const prevActivityJson = JSON.stringify(snapshot.sessionActivity);
    snapshot = next;
    renderTopbarFromSnapshot();
    if (prevSessionId !== next.sessionId || prevActivityJson !== JSON.stringify(next.sessionActivity)) renderSessions();
    if (prevOverlayJson !== nextOverlayJson) renderOverlayModal(overlayRootEl, next.overlay, toast);
    chatCtrl?.update(next);
    if (next.model || next.shownModel) {
      mainAreaEl.querySelector('.onboarding-card')?.remove();
    }
    terminalCtrl?.update(next.terminal);
  };

  const modelDropdown = mountModelDropdown(
    modelPillBtn,
    modelDropdownRoot,
    () => snapshot,
    (next) => {
      applySnapshot(next);
      toast(`Model: ${next.shownModel ?? next.model ?? ''}`);
    },
    toast,
    () => switchPanel('models'),
  );

  const openRenameDialog = (): void => {
    const sid = snapshot.sessionId;
    if (!sid) {
      toast('No active session to rename.');
      return;
    }
    const currentName = snapshot.sessionName ?? '';
    lanRootEl.innerHTML = `
      <div class="modal-backdrop" id="rename-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" style="max-width:420px;">
          <div class="modal-header">
            <h3>Rename Current Session</h3>
            <button type="button" class="btn btn-sm" id="rename-close">Close</button>
          </div>
          <form id="rename-form" class="modal-body">
            <input id="rename-input" class="input-field" type="text" value="${escapeHtml(currentName)}" placeholder="Session name (blank to clear)" autocomplete="off" />
            <div class="action-row" style="justify-content:flex-end;">
              <button type="button" class="btn" id="rename-cancel">Cancel</button>
              <button type="submit" class="btn btn-primary">Save</button>
            </div>
          </form>
        </div>
      </div>
    `;
    const closeRename = (): void => {
      lanRootEl.innerHTML = '';
    };
    const inputEl = lanRootEl.querySelector('#rename-input') as HTMLInputElement;
    lanRootEl.querySelector('#rename-close')?.addEventListener('click', closeRename);
    lanRootEl.querySelector('#rename-cancel')?.addEventListener('click', closeRename);
    lanRootEl.querySelector('#rename-backdrop')?.addEventListener('click', (ev) => {
      if (ev.target === ev.currentTarget) closeRename();
    });
    lanRootEl.querySelector('#rename-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const val = inputEl.value.trim();
      closeRename();
      void api
        .renameSession(sid, val === '' ? null : val)
        .then((next) => {
          applySnapshot(next);
          void refreshSessions();
          toast(val === '' ? 'Session name cleared.' : `Renamed to ${val}`);
        })
        .catch((err) => toast(err instanceof Error ? err.message : String(err)));
    });
    inputEl.focus();
    inputEl.select();
  };

  const closeMoreMenu = (): void => {
    if (!moreMenuOpen) return;
    moreMenuOpen = false;
    moreMenuRoot.innerHTML = '';
    moreBtn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onMoreOutside);
    document.removeEventListener('keydown', onMoreEscape);
  };

  const onMoreOutside = (ev: Event): void => {
    const target = ev.target as Node | null;
    if (target !== null && (moreMenuRoot.contains(target) || moreBtn.contains(target))) return;
    closeMoreMenu();
  };

  const onMoreEscape = (ev: KeyboardEvent): void => {
    if (!isImeComposingKey(ev) && ev.key === 'Escape') closeMoreMenu();
  };

  const openMoreMenu = (): void => {
    modelDropdown.close();
    moreMenuOpen = true;
    moreBtn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onMoreOutside);
    document.addEventListener('keydown', onMoreEscape);

    const hasSession = Boolean(snapshot.sessionId);
    const disableActions = !hasSession || snapshot.busy;
    moreMenuRoot.innerHTML = `
      <div class="dropdown-panel more-dropdown" role="menu" aria-label="Session &amp; appearance">
        <div class="dropdown-section-label">Current Session</div>
        <button type="button" class="dropdown-item" data-more-action="rename" ${disableActions ? 'disabled' : ''}>
          <span class="dropdown-item-col">
            <span class="dropdown-item-label">Rename session</span>
            <span class="dropdown-item-sub">Set a label for this conversation</span>
          </span>
        </button>
        <button type="button" class="dropdown-item" data-more-action="undo" ${disableActions ? 'disabled' : ''}>
          <span class="dropdown-item-col">
            <span class="dropdown-item-label">Undo last turn</span>
            <span class="dropdown-item-sub">Revert workspace edits &amp; messages of last turn</span>
          </span>
        </button>
        <button type="button" class="dropdown-item" data-more-action="fork" ${disableActions ? 'disabled' : ''}>
          <span class="dropdown-item-col">
            <span class="dropdown-item-label">Fork session</span>
            <span class="dropdown-item-sub">Branch history into a new session</span>
          </span>
        </button>
        <button type="button" class="dropdown-item" data-more-action="compact" ${disableActions ? 'disabled' : ''}>
          <span class="dropdown-item-col">
            <span class="dropdown-item-label">Compact context</span>
            <span class="dropdown-item-sub">Summarize earlier messages</span>
          </span>
        </button>
        <div class="dropdown-divider"></div>
        <div class="dropdown-section-label">Theme</div>
        <div class="theme-pills-row">
          ${THEMES.map((t) => `<button type="button" class="btn btn-sm${t.id === currentTheme ? ' btn-primary' : ''}" data-theme-id="${t.id}">${escapeHtml(t.label)}</button>`).join('')}
        </div>
      </div>
    `;

    for (const btn of moreMenuRoot.querySelectorAll<HTMLButtonElement>('[data-more-action]')) {
      btn.addEventListener('click', () => {
        const action = btn.dataset['moreAction'];
        closeMoreMenu();
        if (action === 'rename') {
          openRenameDialog();
        } else if (action === 'undo') {
          void api
            .undoSession('both')
            .then(() => {
              toast('Rewound last turn.');
              return api.state().then(applySnapshot);
            })
            .catch((err) => toast(err instanceof Error ? err.message : String(err)));
        } else if (action === 'fork') {
          void api
            .forkSession()
            .then((res) => {
              const forkedId = typeof res === 'object' && res !== null ? (res as Record<string, unknown>)['forkedSessionId'] : undefined;
              toast(typeof forkedId === 'string' ? `Forked into session ${forkedId.slice(0, 8)}` : 'Session forked.');
              return refreshSessions();
            })
            .catch((err) => toast(err instanceof Error ? err.message : String(err)));
        } else if (action === 'compact') {
          void api.compact().catch((err) => toast(err instanceof Error ? err.message : String(err)));
        }
      });
    }

    for (const btn of moreMenuRoot.querySelectorAll<HTMLButtonElement>('[data-theme-id]')) {
      btn.addEventListener('click', () => {
        currentTheme = btn.dataset['themeId'] as ThemeId;
        applyTheme(currentTheme);
        void api.slash(`/theme ${currentTheme}`).catch(() => undefined);
        toast(`Theme: ${currentTheme}`);
        openMoreMenu();
      });
    }
  };

  brandBtn.addEventListener('click', () => {
    switchPanel('chat');
  });
  modeCodeBtn.addEventListener('click', () => {
    if (activePanel === 'bots' || activePanel === 'factory') switchPanel('chat');
  });
  modeBotBtn.addEventListener('click', () => {
    if (activePanel !== 'bots') switchPanel('bots');
  });
  modeFactoryBtn.addEventListener('click', () => {
    if (activePanel !== 'factory') switchPanel('factory');
  });

  navEl.addEventListener('click', (ev) => {
    const toggleBtn = (ev.target as HTMLElement).closest<HTMLButtonElement>('#sidebar-tools-toggle');
    if (toggleBtn !== null) {
      toolsExpanded = !toolsExpanded;
      renderNav();
      return;
    }
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.nav-btn[data-panel]');
    if (btn === null) return;
    switchPanel(btn.dataset['panel'] as WebUiPanel);
  });

  agentsListEl.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.agent-row[data-agent-run-id]');
    if (btn === null) return;
    const runId = btn.dataset['agentRunId'] ?? '';
    void api
      .selectAgent(runId === '' ? null : runId)
      .then((next) => {
        applySnapshot(next);
        if (activePanel !== 'chat') switchPanel('chat');
        else closeSidebarMobile();
      })
      .catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });

  sessionsListEl.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.session-item');
    if (btn === null) return;
    const id = btn.dataset['sessionId'];
    if (id === undefined || id === snapshot.sessionId) {
      if (activePanel !== 'chat') switchPanel('chat');
      else closeSidebarMobile();
      return;
    }
    void api
      .resumeSession(id)
      .then((next) => {
        applySnapshot(next);
        switchPanel('chat');
      })
      .catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });

  sessionSearchEl.addEventListener('input', renderSessions);

  appEl.querySelector('#new-session-btn')?.addEventListener('click', () => {
    void api
      .newSession()
      .then((next) => {
        applySnapshot(next);
        void refreshSessions();
        switchPanel('chat');
      })
      .catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });

  modelPillBtn.addEventListener('click', () => {
    closeMoreMenu();
    modelDropdown.toggle();
  });
  effortSelect.addEventListener('change', () => {
    const val = effortSelect.value === '' ? null : effortSelect.value;
    void api.setEffort(val).then(applySnapshot).catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });
  modeSelect.addEventListener('change', () => {
    void api.setMode(modeSelect.value).then(applySnapshot).catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });
  appEl.querySelector('#lan-btn')?.addEventListener('click', () => {
    modelDropdown.close();
    closeMoreMenu();
    void openLanModal(lanRootEl, toast, updateLanIndicator).catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });
  moreBtn.addEventListener('click', () => {
    if (moreMenuOpen) closeMoreMenu();
    else openMoreMenu();
  });

  renderTopbarFromSnapshot();
  renderOverlayModal(overlayRootEl, snapshot.overlay, toast);
  switchPanel('chat');
  void refreshSessions();

  unsubscribeSse = subscribeEvents(
    (event: WebUiEvent) => {
      if (event.type === 'snapshot') applySnapshot(event.state);
      else if (event.type === 'toast') toast(event.text);
      else if (event.type === 'theme') {
        currentTheme = event.theme;
        applyTheme(currentTheme);
      } else if (event.type === 'clipboard') {
        void navigator.clipboard
          ?.writeText(event.text)
          .then(() => toast('Copied to clipboard.'))
          .catch(() => undefined);
      } else if (event.type === 'navigate') switchPanel(event.panel, event.tab);
      else if (event.type === 'terminal.frame') terminalCtrl?.update(event.terminal);
      else if (event.type === 'sessions.changed') void refreshSessions();
      else if (event.type === 'bot.status') {
        updateBotBadge(event);
        botsCtrl?.onBotStatus();
      } else if (event.type === 'factory.status') {
        updateFactoryBadge(event);
        factoryCtrl?.onFactoryStatus();
      }
    },
    (connected) => {
      connDot.classList.toggle('reconnecting', !connected);
      connDot.title = connected ? 'Connected' : 'Reconnecting...';
    },
  );

  window.addEventListener('beforeunload', () => {
    unsubscribeSse?.();
    chatCtrl?.destroy();
    botsCtrl?.destroy();
    factoryCtrl?.destroy();
  });
};

void bootstrap();
