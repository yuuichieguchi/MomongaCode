import { api, subscribeEvents, UnauthorizedError } from './api.ts';
import { renderAuthScreen } from './components/auth-screen.ts';
import { mountChatView } from './components/chat-view.ts';
import type { ChatController } from './components/chat-view.ts';
import { renderCodeGraphView } from './components/codegraph-view.ts';
import { renderExtensionsView } from './components/extensions-view.ts';
import { renderInspectView } from './components/inspect-view.ts';
import { openLanModal } from './components/lan-modal.ts';
import { renderMemoryRulesView } from './components/memory-rules-view.ts';
import { renderModelsView } from './components/models-view.ts';
import { renderOraclesView } from './components/oracles-view.ts';
import { renderOverlayModal } from './components/overlay-modal.ts';
import { renderSettingsView } from './components/settings-view.ts';
import { mountTerminalView } from './components/terminal-view.ts';
import type { TerminalController } from './components/terminal-view.ts';
import { escapeHtml } from './markdown.ts';
import type { SessionSummary, ThemeId, WebUiEvent, WebUiPanel, WebUiSnapshot } from './types.ts';

const THEMES: readonly ThemeId[] = ['dark', 'light', 'dark-colorblind', 'light-colorblind'];
const THEME_STORAGE_KEY = 'momonga.webui.theme';

const NAV_ITEMS: readonly { readonly id: WebUiPanel; readonly label: string }[] = [
  { id: 'chat', label: 'Chat' },
  { id: 'inspect', label: 'Inspect' },
  { id: 'codegraph', label: 'CodeGraph' },
  { id: 'oracles', label: 'Oracles' },
  { id: 'models', label: 'Models' },
  { id: 'settings', label: 'Settings' },
  { id: 'memory', label: 'Memory' },
  { id: 'extensions', label: 'MCP & Skills' },
  { id: 'terminal', label: 'Terminal' },
];

const readStoredTheme = (): ThemeId => {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved !== null && (THEMES as readonly string[]).includes(saved)) return saved as ThemeId;
  } catch {
    // ignore storage errors
  }
  return 'dark';
};

const applyTheme = (theme: ThemeId): void => {
  document.documentElement.dataset['theme'] = theme;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // ignore storage errors
  }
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
  let sessions: SessionSummary[] = [];
  let activePanel: WebUiPanel = 'chat';
  let chatCtrl: ChatController | undefined;
  let terminalCtrl: TerminalController | undefined;
  let unsubscribeSse: (() => void) | undefined;

  appEl.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="topbar-left">
          <button type="button" class="btn btn-sm menu-btn" id="menu-toggle-btn" aria-label="Menu">☰</button>
          <div class="brand">
            <img class="brand-mark" src="/favicon.svg" alt="" />
            <span>MomongaCode</span>
          </div>
          <span class="cwd-pill mono" id="cwd-pill"></span>
        </div>
        <div class="topbar-right">
          <span class="status-dot" id="conn-dot" title="Connected"></span>
          <button type="button" class="btn btn-sm" id="model-pill-btn"></button>
          <select class="pill-select" id="effort-select" title="Reasoning effort"></select>
          <select class="pill-select" id="mode-select" title="Permission mode"></select>
          <button type="button" class="btn btn-sm" id="lan-btn">LAN / QR</button>
          <button type="button" class="btn btn-sm" id="theme-btn">Theme</button>
        </div>
      </header>
      <div class="sidebar-backdrop" id="sidebar-backdrop"></div>
      <aside class="sidebar" id="sidebar">
        <nav class="sidebar-nav" id="sidebar-nav"></nav>
        <div class="sidebar-sessions-header">
          <span>Sessions</span>
          <div style="display:flex;gap:4px;">
            <button type="button" class="btn btn-sm" id="session-undo-btn" title="Undo last run">Undo</button>
            <button type="button" class="btn btn-sm" id="session-fork-btn" title="Fork session">Fork</button>
            <button type="button" class="btn btn-sm btn-primary" id="new-session-btn">+ New</button>
          </div>
        </div>
        <input id="session-search" class="session-search" type="search" placeholder="Search sessions..." />
        <div class="sessions-list" id="sessions-list"></div>
      </aside>
      <main class="main-area" id="main-area"></main>
    </div>
    <div id="overlay-root"></div>
    <div id="lan-modal-root"></div>
    <div class="toast-container" id="toast-root"></div>
  `;

  const cwdPill = appEl.querySelector('#cwd-pill') as HTMLElement;
  const connDot = appEl.querySelector('#conn-dot') as HTMLElement;
  const modelPillBtn = appEl.querySelector('#model-pill-btn') as HTMLButtonElement;
  const effortSelect = appEl.querySelector('#effort-select') as HTMLSelectElement;
  const modeSelect = appEl.querySelector('#mode-select') as HTMLSelectElement;
  const sidebarEl = appEl.querySelector('#sidebar') as HTMLElement;
  const backdropEl = appEl.querySelector('#sidebar-backdrop') as HTMLElement;
  const navEl = appEl.querySelector('#sidebar-nav') as HTMLElement;
  const sessionSearchEl = appEl.querySelector('#session-search') as HTMLInputElement;
  const sessionsListEl = appEl.querySelector('#sessions-list') as HTMLElement;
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
  backdropEl.addEventListener('click', closeSidebarMobile);

  const renderNav = (): void => {
    navEl.innerHTML = NAV_ITEMS.map(
      (item) => `<button type="button" class="nav-btn${item.id === activePanel ? ' active' : ''}" data-panel="${item.id}">${escapeHtml(item.label)}</button>`,
    ).join('');
  };

  const renderSessions = (): void => {
    const q = sessionSearchEl.value.trim().toLowerCase();
    const filtered = q === '' ? sessions : sessions.filter((s) => (s.name ?? s.firstPrompt ?? s.id).toLowerCase().includes(q));
    sessionsListEl.innerHTML =
      filtered.length === 0
        ? '<div style="padding:10px;color:var(--text-muted);font-size:12px;">No sessions yet.</div>'
        : filtered
            .map((s) => {
              const title = s.name || s.firstPrompt || s.id.slice(0, 8);
              const active = s.id === snapshot.sessionId;
              return `
                <button type="button" class="session-item${active ? ' active' : ''}" data-session-id="${escapeHtml(s.id)}">
                  <span class="session-title">${escapeHtml(title)}</span>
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

  const switchPanel = (panel: WebUiPanel, tab?: string): void => {
    activePanel = panel;
    closeSidebarMobile();
    renderNav();
    chatCtrl = undefined;
    terminalCtrl = undefined;
    if (panel === 'chat') {
      chatCtrl = mountChatView(mainAreaEl, toast, (next) => switchPanel(next));
      chatCtrl.update(snapshot);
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
          toast(`Theme: ${next}`);
        },
        toast,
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

  const renderTopbarFromSnapshot = (): void => {
    cwdPill.textContent = snapshot.cwd;
    cwdPill.title = snapshot.cwd;
    connDot.classList.toggle('busy', snapshot.busy);
    modelPillBtn.textContent = snapshot.shownModel ?? snapshot.model ?? 'Connect model';

    if (snapshot.availableEfforts.length === 0) {
      effortSelect.classList.add('hidden');
    } else {
      effortSelect.classList.remove('hidden');
      effortSelect.innerHTML = [
        '<option value="">effort: default</option>',
        ...snapshot.availableEfforts.map((eff) => `<option value="${escapeHtml(eff)}" ${eff === snapshot.effort ? 'selected' : ''}>effort: ${escapeHtml(eff)}</option>`),
      ].join('');
    }

    modeSelect.innerHTML = snapshot.availableModes
      .map((m) => `<option value="${escapeHtml(m)}" ${m === snapshot.mode ? 'selected' : ''}>${escapeHtml(m)}</option>`)
      .join('');
  };

  const applySnapshot = (next: WebUiSnapshot): void => {
    const prevOverlayJson = JSON.stringify(snapshot.overlay);
    const nextOverlayJson = JSON.stringify(next.overlay);
    const prevSessionId = snapshot.sessionId;
    snapshot = next;
    renderTopbarFromSnapshot();
    if (prevSessionId !== next.sessionId) renderSessions();
    if (prevOverlayJson !== nextOverlayJson) renderOverlayModal(overlayRootEl, next.overlay, toast);
    chatCtrl?.update(next);
    terminalCtrl?.update(next.terminal);
  };

  navEl.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.nav-btn');
    if (btn === null) return;
    switchPanel(btn.dataset['panel'] as WebUiPanel);
  });

  sessionsListEl.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.session-item');
    if (btn === null) return;
    const id = btn.dataset['sessionId'];
    if (id === undefined || id === snapshot.sessionId) {
      closeSidebarMobile();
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
  appEl.querySelector('#session-undo-btn')?.addEventListener('click', () => {
    void api
      .undoSession('last')
      .then(() => {
        toast('Undid last run.');
        return api.state().then(applySnapshot);
      })
      .catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });
  appEl.querySelector('#session-fork-btn')?.addEventListener('click', () => {
    void api
      .forkSession()
      .then(() => {
        toast('Session forked.');
        return refreshSessions();
      })
      .catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });

  modelPillBtn.addEventListener('click', () => {
    void api.slash('/model').catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });
  effortSelect.addEventListener('change', () => {
    const val = effortSelect.value === '' ? null : effortSelect.value;
    void api.setEffort(val).then(applySnapshot).catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });
  modeSelect.addEventListener('change', () => {
    void api.setMode(modeSelect.value).then(applySnapshot).catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });
  appEl.querySelector('#lan-btn')?.addEventListener('click', () => {
    void openLanModal(lanRootEl, toast).catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });
  appEl.querySelector('#theme-btn')?.addEventListener('click', () => {
    const nextIdx = (THEMES.indexOf(currentTheme) + 1) % THEMES.length;
    currentTheme = THEMES[nextIdx]!;
    applyTheme(currentTheme);
    toast(`Theme: ${currentTheme}`);
  });

  renderTopbarFromSnapshot();
  renderOverlayModal(overlayRootEl, snapshot.overlay, toast);
  switchPanel('chat');
  void refreshSessions();

  unsubscribeSse = subscribeEvents(
    (event: WebUiEvent) => {
      if (event.type === 'snapshot') applySnapshot(event.state);
      else if (event.type === 'toast') toast(event.text);
      else if (event.type === 'navigate') switchPanel(event.panel, event.tab);
      else if (event.type === 'terminal.frame') terminalCtrl?.update(event.terminal);
      else if (event.type === 'sessions.changed') void refreshSessions();
    },
    (connected) => {
      connDot.classList.toggle('reconnecting', !connected);
      connDot.title = connected ? 'Connected' : 'Reconnecting...';
    },
  );

  window.addEventListener('beforeunload', () => {
    unsubscribeSse?.();
  });
};

void bootstrap();
