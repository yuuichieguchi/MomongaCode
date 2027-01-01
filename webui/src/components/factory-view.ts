import { api } from '../api.ts';
import {
  filterFactoryItems,
  isEligibleForBatchApprove,
  renderFactoryConsoleHtml,
  renderFactoryDrawerHtml,
  renderFactoryHoverCardHtml,
} from '../factory-board.ts';
import type { FactoryLaneFilter } from '../factory-board.ts';
import { createFactoryFloorRenderer } from '../factory-isometric.ts';
import type { CrateOverlayAnchor, FactoryFloorRenderer, FloorLayoutFrame } from '../factory-isometric.ts';
import { escapeHtml } from '../markdown.ts';
import type { FactoryCategory, FactoryLane, FactoryStatusSnapshot } from '../types.ts';

export type FactoryBadgeState = {
  readonly pausedEffective: boolean;
  readonly toApproveCount: number;
  readonly eligibleBatchApproveCount: number;
  readonly workingCount: number;
  readonly rulesLiveToday: number;
  readonly shippedToday: number;
  readonly repeatsPerHour: number;
};

export type FactoryController = {
  onFactoryStatus(): void;
  destroy(): void;
};

export type MountFactoryOptions = {
  readonly defaultCwd: string;
  readonly toast: (text: string) => void;
  readonly onOpenProof: (worktreePath?: string) => void;
  readonly onStatusUpdated?: (badge: FactoryBadgeState) => void;
};

const CATEGORIES: readonly FactoryCategory[] = [
  'tests',
  'oracles',
  'format',
  'dates',
  'sources',
  'math',
  'tone',
  'memory',
  'files',
  'security',
  'other',
];

export const mountFactoryView = (container: HTMLElement, options: MountFactoryOptions): FactoryController => {
  let destroyed = false;
  let snapshot: FactoryStatusSnapshot | undefined;
  let laneFilter: FactoryLaneFilter = 'all';
  let botFilterId: string | undefined;
  let selectedItemId: string | undefined;
  let hoveredItemId: string | undefined;
  let searchQuery = '';
  let refreshTimer: number | undefined;

  container.innerHTML = `<div class="mf-root"><div class="mf-loading mono">Booting MomongaFactory floor…</div></div>`;
  const rootEl = container.querySelector('.mf-root') as HTMLElement;
  const modalLayer = document.createElement('div');
  modalLayer.className = 'mf-modal-layer';
  container.appendChild(modalLayer);

  let shellEl: HTMLElement | undefined;
  let consoleSlot: HTMLElement | undefined;
  let floorPanelEl: HTMLElement | undefined;
  let floorCanvasEl: HTMLCanvasElement | undefined;
  let overlayEl: HTMLElement | undefined;
  let gateReleaseBtn: HTMLButtonElement | undefined;
  let hoverCardEl: HTMLElement | undefined;
  let camPctEl: HTMLElement | undefined;
  let drawerSlot: HTMLElement | undefined;
  let floorRenderer: FactoryFloorRenderer | undefined;
  const crateButtons = new Map<string, HTMLButtonElement>();
  let lastAnchors = new Map<string, CrateOverlayAnchor>();
  let lastHoverCardId: string | undefined;
  let lastHoverLeft = NaN;
  let lastHoverTop = NaN;
  let lastHoverHeight = 140;
  let lastGateLeft = NaN;
  let lastGateTop = NaN;
  let lastCamPct = '';

  const emitBadge = (snap: FactoryStatusSnapshot): void => {
    options.onStatusUpdated?.({
      pausedEffective: snap.pausedEffective,
      toApproveCount: snap.kpis.toApproveCount,
      eligibleBatchApproveCount: snap.kpis.eligibleBatchApproveCount,
      workingCount: snap.kpis.workingCount,
      rulesLiveToday: snap.kpis.rulesLiveToday,
      shippedToday: snap.kpis.shippedToday,
      repeatsPerHour: snap.kpis.repeatsPerHour,
    });
  };

  const closeModal = (): void => {
    modalLayer.innerHTML = '';
  };

  const hideHoverCard = (): void => {
    hoverCardEl?.remove();
    hoverCardEl = undefined;
    lastHoverCardId = undefined;
    lastHoverLeft = NaN;
    lastHoverTop = NaN;
    lastHoverHeight = 140;
  };

  const positionHoverCard = (anchor: CrateOverlayAnchor | undefined, panelW: number, panelH: number): void => {
    if (!floorPanelEl || !anchor || selectedItemId !== undefined) {
      hideHoverCard();
      return;
    }
    if (!hoverCardEl || lastHoverCardId !== anchor.itemId) {
      hoverCardEl?.remove();
      const card = document.createElement('div');
      card.className = 'mf-hover-card';
      card.setAttribute('role', 'tooltip');
      card.innerHTML = renderFactoryHoverCardHtml(anchor.item);
      floorPanelEl.appendChild(card);
      hoverCardEl = card;
      lastHoverCardId = anchor.itemId;
      lastHoverLeft = NaN;
      lastHoverTop = NaN;
      lastHoverHeight = Math.min(220, card.offsetHeight || 140);
    }
    const cardW = 256;
    const cardH = lastHoverHeight;
    let left = anchor.x + anchor.w + 10;
    if (left + cardW > panelW - 12) left = anchor.x - cardW - 10;
    left = Math.round(Math.max(10, Math.min(panelW - cardW - 10, left)));
    let top = anchor.y - 6;
    if (top + cardH > panelH - 36) top = panelH - cardH - 36;
    top = Math.round(Math.max(10, top));
    if (Number.isNaN(lastHoverLeft) || Math.abs(left - lastHoverLeft) >= 1) {
      lastHoverLeft = left;
      hoverCardEl.style.left = `${left}px`;
    }
    if (Number.isNaN(lastHoverTop) || Math.abs(top - lastHoverTop) >= 1) {
      lastHoverTop = top;
      hoverCardEl.style.top = `${top}px`;
    }
  };

  const syncWorldOverlay = (frame: FloorLayoutFrame): void => {
    if (!overlayEl || !gateReleaseBtn) return;
    const nextCamPct = `${Math.round(frame.camera.zoom * 100)}%`;
    if (camPctEl && lastCamPct !== nextCamPct) {
      lastCamPct = nextCamPct;
      camPctEl.textContent = nextCamPct;
    }

    // Position the physical QA Gate `Release N` switch directly atop the 3D QA archway
    const gx = Math.round(Math.max(54, Math.min(frame.width - 54, frame.gateAnchor.x)));
    const gy = Math.round(Math.max(22, Math.min(frame.height - 46, frame.gateAnchor.y)));
    if (Number.isNaN(lastGateLeft) || gx !== lastGateLeft) {
      lastGateLeft = gx;
      gateReleaseBtn.style.left = `${gx}px`;
    }
    if (Number.isNaN(lastGateTop) || gy !== lastGateTop) {
      lastGateTop = gy;
      gateReleaseBtn.style.top = `${gy}px`;
    }

    // Zero-churn pooled accessible crate buttons tracking every visible 3D crate
    const seen = new Set<string>();
    const nextAnchors = new Map<string, CrateOverlayAnchor>();
    for (const c of frame.crates) {
      seen.add(c.itemId);
      nextAnchors.set(c.itemId, c);
      let btn = crateButtons.get(c.itemId);
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset['factoryItemId'] = c.itemId;
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          selectedItemId = c.itemId;
          hoveredItemId = undefined;
          floorRenderer?.setHoveredItemId(undefined);
          hideHoverCard();
          render();
        });
        btn.addEventListener('pointerenter', () => {
          hoveredItemId = c.itemId;
          floorRenderer?.setHoveredItemId(c.itemId);
          const a = lastAnchors.get(c.itemId);
          if (a && floorPanelEl) positionHoverCard(a, floorPanelEl.clientWidth, floorPanelEl.clientHeight);
        });
        btn.addEventListener('mouseenter', () => {
          hoveredItemId = c.itemId;
          floorRenderer?.setHoveredItemId(c.itemId);
          const a = lastAnchors.get(c.itemId);
          if (a && floorPanelEl) positionHoverCard(a, floorPanelEl.clientWidth, floorPanelEl.clientHeight);
        });
        btn.addEventListener('pointerleave', () => {
          if (hoveredItemId === c.itemId) {
            hoveredItemId = undefined;
            floorRenderer?.setHoveredItemId(undefined);
            hideHoverCard();
          }
        });
        btn.addEventListener('mouseleave', () => {
          if (hoveredItemId === c.itemId) {
            hoveredItemId = undefined;
            floorRenderer?.setHoveredItemId(undefined);
            hideHoverCard();
          }
        });
        btn.addEventListener('focus', () => {
          hoveredItemId = c.itemId;
          floorRenderer?.setHoveredItemId(c.itemId);
          const a = lastAnchors.get(c.itemId);
          if (a && floorPanelEl) positionHoverCard(a, floorPanelEl.clientWidth, floorPanelEl.clientHeight);
        });
        btn.addEventListener('blur', () => {
          if (hoveredItemId === c.itemId) {
            hoveredItemId = undefined;
            floorRenderer?.setHoveredItemId(undefined);
            hideHoverCard();
          }
        });
        crateButtons.set(c.itemId, btn);
        overlayEl.appendChild(btn);
      }
      const nextCls = `mf-crate-hit mf-crate-stage-${c.stage}${c.selected ? ' selected' : ''}${c.matched ? '' : ' dimmed'}`;
      if (btn.className !== nextCls) btn.className = nextCls;
      const nextAria = `#${c.item.number} (${c.item.lane}): ${c.item.title}`;
      if (btn.getAttribute('aria-label') !== nextAria) btn.setAttribute('aria-label', nextAria);
      const nextLeft = `${Math.round(c.x)}px`;
      const nextTop = `${Math.round(c.y)}px`;
      const nextW = `${Math.round(Math.max(20, c.w))}px`;
      const nextH = `${Math.round(Math.max(20, c.h))}px`;
      if (btn.style.left !== nextLeft) btn.style.left = nextLeft;
      if (btn.style.top !== nextTop) btn.style.top = nextTop;
      if (btn.style.width !== nextW) btn.style.width = nextW;
      if (btn.style.height !== nextH) btn.style.height = nextH;
    }
    for (const [id, btn] of crateButtons) {
      if (!seen.has(id)) {
        btn.remove();
        crateButtons.delete(id);
      }
    }
    lastAnchors = nextAnchors;

    if (frame.dragging || selectedItemId !== undefined) {
      hideHoverCard();
    } else if (hoveredItemId) {
      positionHoverCard(nextAnchors.get(hoveredItemId), frame.width, frame.height);
    }
  };

  const openReasonModal = (cfg: {
    title: string;
    label: string;
    placeholder: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: (reason: string) => void;
  }): void => {
    modalLayer.innerHTML = `
      <div class="modal-backdrop" id="mf-reason-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" style="max-width:440px;">
          <div class="modal-header">
            <h3>${escapeHtml(cfg.title)}</h3>
            <button type="button" class="btn btn-sm" id="mf-reason-close">Close</button>
          </div>
          <form id="mf-reason-form" class="modal-body mf-form">
            <label class="mf-field">
              <span>${escapeHtml(cfg.label)}</span>
              <textarea id="mf-reason-input" class="input-field mf-textarea" rows="3" placeholder="${escapeHtml(cfg.placeholder)}"></textarea>
            </label>
            <div class="action-row" style="justify-content:flex-end;">
              <button type="button" class="btn" id="mf-reason-cancel">Cancel</button>
              <button type="submit" class="btn ${cfg.danger ? 'mf-btn-danger' : 'btn-primary'}">${escapeHtml(cfg.confirmLabel)}</button>
            </div>
          </form>
        </div>
      </div>
    `;
    modalLayer.querySelector('#mf-reason-close')?.addEventListener('click', closeModal);
    modalLayer.querySelector('#mf-reason-cancel')?.addEventListener('click', closeModal);
    modalLayer.querySelector('#mf-reason-backdrop')?.addEventListener('click', (ev) => {
      if (ev.target === ev.currentTarget) closeModal();
    });
    modalLayer.querySelector('#mf-reason-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const val = (modalLayer.querySelector('#mf-reason-input') as HTMLTextAreaElement).value.trim();
      closeModal();
      cfg.onConfirm(val);
    });
    (modalLayer.querySelector('#mf-reason-input') as HTMLTextAreaElement | null)?.focus();
  };

  const openConfirmModal = (cfg: {
    title: string;
    message: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => void;
  }): void => {
    modalLayer.innerHTML = `
      <div class="modal-backdrop" id="mf-confirm-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" style="max-width:420px;">
          <div class="modal-header">
            <h3>${escapeHtml(cfg.title)}</h3>
            <button type="button" class="btn btn-sm" id="mf-confirm-close">Close</button>
          </div>
          <div class="modal-body mf-form">
            <p class="mf-detail-text">${escapeHtml(cfg.message)}</p>
            <div class="action-row" style="justify-content:flex-end;">
              <button type="button" class="btn" id="mf-confirm-cancel">Cancel</button>
              <button type="button" class="btn ${cfg.danger ? 'mf-btn-danger' : 'btn-primary'}" id="mf-confirm-ok">${escapeHtml(cfg.confirmLabel)}</button>
            </div>
          </div>
        </div>
      </div>
    `;
    modalLayer.querySelector('#mf-confirm-close')?.addEventListener('click', closeModal);
    modalLayer.querySelector('#mf-confirm-cancel')?.addEventListener('click', closeModal);
    modalLayer.querySelector('#mf-confirm-backdrop')?.addEventListener('click', (ev) => {
      if (ev.target === ev.currentTarget) closeModal();
    });
    modalLayer.querySelector('#mf-confirm-ok')?.addEventListener('click', () => {
      closeModal();
      cfg.onConfirm();
    });
  };

  const openCreateModal = (initialLane: FactoryLane): void => {
    const team = snapshot?.team ?? [];
    const botOptions = [
      '<option value="">Auto-assign bay</option>',
      ...team.map((s) => `<option value="${escapeHtml(s.botId)}">${escapeHtml(s.botName)}</option>`),
    ].join('');
    const catOptions = CATEGORIES.map((c) => `<option value="${c}">${c}</option>`).join('');
    const isBuild = initialLane === 'build';
    modalLayer.innerHTML = `
      <div class="modal-backdrop" id="mf-create-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" style="max-width:500px;">
          <div class="modal-header">
            <h3>${isBuild ? 'Add Work Order (Build Lane)' : 'Log Defect (Improve Lane)'}</h3>
            <button type="button" class="btn btn-sm" id="mf-create-close">Close</button>
          </div>
          <form id="mf-create-form" class="modal-body mf-form">
            <label class="mf-field">
              <span>Production Lane</span>
              <select id="mf-f-lane" class="input-field">
                <option value="improve"${!isBuild ? ' selected' : ''}>Improve (Rule Forge standing rule)</option>
                <option value="build"${isBuild ? ' selected' : ''}>Build (isolated worktree change)</option>
              </select>
            </label>
            <label class="mf-field">
              <span>Title</span>
              <input id="mf-f-title" class="input-field" type="text" required placeholder="${isBuild ? 'e.g. Split oversized PR diff helper' : 'e.g. Wrong time zone in weekly digest'}" autocomplete="off" />
            </label>
            <label class="mf-field">
              <span>Specification / Evidence</span>
              <textarea id="mf-f-desc" class="input-field mf-textarea" rows="3" placeholder="What happened or what should be fabricated…"></textarea>
            </label>
            <div class="mf-form-row">
              <label class="mf-field">
                <span>Category</span>
                <select id="mf-f-cat" class="input-field">${catOptions}</select>
              </label>
              <label class="mf-field">
                <span>Operator Bay</span>
                <select id="mf-f-bot" class="input-field">${botOptions}</select>
              </label>
            </div>
            <label class="mf-field">
              <span>Folder</span>
              <input id="mf-f-cwd" class="input-field mono" type="text" value="${escapeHtml(options.defaultCwd)}" />
            </label>
            <div class="action-row" style="justify-content:flex-end;">
              <button type="button" class="btn" id="mf-create-cancel">Cancel</button>
              <button type="submit" class="btn btn-primary">${isBuild ? 'Queue Work Order' : 'Log Defect'}</button>
            </div>
          </form>
        </div>
      </div>
    `;
    modalLayer.querySelector('#mf-create-close')?.addEventListener('click', closeModal);
    modalLayer.querySelector('#mf-create-cancel')?.addEventListener('click', closeModal);
    modalLayer.querySelector('#mf-create-backdrop')?.addEventListener('click', (ev) => {
      if (ev.target === ev.currentTarget) closeModal();
    });
    modalLayer.querySelector('#mf-create-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const lane = (modalLayer.querySelector('#mf-f-lane') as HTMLSelectElement).value as FactoryLane;
      const title = (modalLayer.querySelector('#mf-f-title') as HTMLInputElement).value.trim();
      const description = (modalLayer.querySelector('#mf-f-desc') as HTMLTextAreaElement).value.trim();
      const category = (modalLayer.querySelector('#mf-f-cat') as HTMLSelectElement).value as FactoryCategory;
      const assignedBotId = (modalLayer.querySelector('#mf-f-bot') as HTMLSelectElement).value || undefined;
      const cwd = (modalLayer.querySelector('#mf-f-cwd') as HTMLInputElement).value.trim() || options.defaultCwd;
      if (!title) return;
      closeModal();
      void api
        .createFactoryItem({
          lane,
          title,
          ...(description ? { description } : {}),
          category,
          cwd,
          ...(lane === 'build' ? { worktreeMode: 'isolated' } : {}),
          ...(assignedBotId ? { assignedBotId } : {}),
        })
        .then((res) => {
          options.toast(res.message);
          return load();
        })
        .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
    });
    (modalLayer.querySelector('#mf-f-title') as HTMLInputElement | null)?.focus();
  };

  const openApproveAllModal = (): void => {
    if (!snapshot) return;
    const filtered = filterFactoryItems(snapshot.items, laneFilter, botFilterId);
    const reviewItems = filtered.filter((i) => i.stage === 'review');
    const eligible = reviewItems.filter(isEligibleForBatchApprove);
    const skipped = reviewItems.filter((i) => !isEligibleForBatchApprove(i));
    if (eligible.length === 0) return;

    modalLayer.innerHTML = `
      <div class="modal-backdrop" id="mf-batch-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" style="max-width:520px;">
          <div class="modal-header">
            <h3>Release ${eligible.length} verified ticket${eligible.length === 1 ? '' : 's'}</h3>
            <button type="button" class="btn btn-sm" id="mf-batch-close">Close</button>
          </div>
          <div class="modal-body mf-form">
            <div class="mf-batch-group">
              <div class="mf-batch-label">Will deploy / merge (${eligible.length}):</div>
              <ul class="mf-batch-list">
                ${eligible.map((it) => `<li><span class="mono">#${it.number}</span> <strong>${escapeHtml(it.title)}</strong> <span class="mf-lane-tag mf-lane-${it.lane}">${it.lane === 'improve' ? 'RULE' : 'MERGE'}</span></li>`).join('')}
              </ul>
            </div>
            ${
              skipped.length > 0
                ? `
              <div class="mf-batch-group mf-batch-skipped">
                <div class="mf-batch-label">Held at QA Gate (${skipped.length}):</div>
                <ul class="mf-batch-list">
                  ${skipped.map((it) => `<li><span class="mono">#${it.number}</span> ${escapeHtml(it.title)} — <span class="error-text">${escapeHtml(it.hasConflict ? (it.conflictReason ?? 'Conflict') : 'QC failed')}</span></li>`).join('')}
                </ul>
              </div>
            `
                : ''
            }
            <div class="action-row" style="justify-content:flex-end;">
              <button type="button" class="btn" id="mf-batch-cancel">Cancel</button>
              <button type="button" class="btn btn-primary" id="mf-batch-confirm">Release ${eligible.length}</button>
            </div>
          </div>
        </div>
      </div>
    `;
    modalLayer.querySelector('#mf-batch-close')?.addEventListener('click', closeModal);
    modalLayer.querySelector('#mf-batch-cancel')?.addEventListener('click', closeModal);
    modalLayer.querySelector('#mf-batch-backdrop')?.addEventListener('click', (ev) => {
      if (ev.target === ev.currentTarget) closeModal();
    });
    modalLayer.querySelector('#mf-batch-confirm')?.addEventListener('click', () => {
      closeModal();
      void api
        .approveAllFactoryItems(laneFilter === 'all' ? undefined : laneFilter)
        .then((res) => {
          const skipMsg = res.skipped.length > 0 ? ` (${res.skipped.length} held)` : '';
          options.toast(`Released ${res.approved.length} ticket(s)${skipMsg}.`);
          return load();
        })
        .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
    });
  };

  const ensureShell = (): void => {
    if (shellEl) return;
    rootEl.innerHTML = `
      <div class="mf-shell">
        <div class="mf-console-slot"></div>
        <section class="mf-floor-panel" aria-label="Full-screen 2.5D isometric software factory">
          <canvas class="mf-floor-canvas" role="img" aria-label="MomongaFactory live 2.5D isometric production floor"></canvas>
          <div class="mf-world-overlay">
            <button type="button" class="mf-gate-release-btn mono" id="mf-approve-all-btn" disabled>Release 0</button>
          </div>
          <div class="mf-cam-controls" role="group" aria-label="Camera zoom controls">
            <button type="button" class="mf-cam-btn mono" id="mf-cam-out" title="Zoom out">−</button>
            <span class="mf-cam-pct mono" id="mf-cam-pct">100%</span>
            <button type="button" class="mf-cam-btn mono" id="mf-cam-in" title="Zoom in">+</button>
            <button type="button" class="mf-cam-btn mono" id="mf-cam-fit" title="Reset view">Fit</button>
          </div>
        </section>
        <div class="mf-drawer-slot"></div>
      </div>
    `;
    shellEl = rootEl.querySelector('.mf-shell') as HTMLElement;
    consoleSlot = rootEl.querySelector('.mf-console-slot') as HTMLElement;
    floorPanelEl = rootEl.querySelector('.mf-floor-panel') as HTMLElement;
    floorCanvasEl = rootEl.querySelector('.mf-floor-canvas') as HTMLCanvasElement;
    overlayEl = rootEl.querySelector('.mf-world-overlay') as HTMLElement;
    gateReleaseBtn = rootEl.querySelector('#mf-approve-all-btn') as HTMLButtonElement;
    camPctEl = rootEl.querySelector('#mf-cam-pct') as HTMLElement;
    drawerSlot = rootEl.querySelector('.mf-drawer-slot') as HTMLElement;

    gateReleaseBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openApproveAllModal();
    });
    floorPanelEl.querySelector('#mf-cam-in')?.addEventListener('click', () => floorRenderer?.zoomIn());
    floorPanelEl.querySelector('#mf-cam-out')?.addEventListener('click', () => floorRenderer?.zoomOut());
    floorPanelEl.querySelector('#mf-cam-fit')?.addEventListener('click', () => floorRenderer?.resetCamera());

    floorRenderer = createFactoryFloorRenderer(floorCanvasEl, {
      onSelectItem: (itemId) => {
        selectedItemId = itemId;
        hoveredItemId = undefined;
        hideHoverCard();
        render();
      },
      onToggleBotFilter: (botId) => {
        botFilterId = botFilterId === botId ? undefined : botId;
        render();
      },
      onLayoutFrame: syncWorldOverlay,
    });
  };

  const render = (preserveSearchFocus = false): void => {
    if (destroyed || !snapshot) return;
    ensureShell();
    const selectedItem = selectedItemId ? snapshot.items.find((i) => i.id === selectedItemId) : undefined;
    if (selectedItemId && !selectedItem) selectedItemId = undefined;

    const boardState = { laneFilter, botFilterId, selectedItemId, searchQuery };
    shellEl!.classList.toggle('mf-halted', snapshot.pausedEffective);

    // Update search focus safely when user is actively typing
    const activeSearch = document.activeElement?.id === 'mf-search-input';
    const selStart = activeSearch ? (document.activeElement as HTMLInputElement).selectionStart : null;
    if (!preserveSearchFocus || !activeSearch) {
      consoleSlot!.innerHTML = renderFactoryConsoleHtml(snapshot, boardState);
      if (activeSearch && selStart !== null) {
        const nextInput = consoleSlot!.querySelector('#mf-search-input') as HTMLInputElement | null;
        nextInput?.focus();
        nextInput?.setSelectionRange(selStart, selStart);
      }

      for (const btn of consoleSlot!.querySelectorAll<HTMLButtonElement>('[data-factory-lane]')) {
        btn.addEventListener('click', () => {
          laneFilter = (btn.dataset['factoryLane'] as FactoryLaneFilter) ?? 'all';
          render();
        });
      }
      consoleSlot!.querySelector('#mf-clear-bot-filter')?.addEventListener('click', () => {
        botFilterId = undefined;
        render();
      });
      consoleSlot!.querySelector('#mf-search-input')?.addEventListener('input', (ev) => {
        searchQuery = (ev.currentTarget as HTMLInputElement).value;
        render(true);
      });
      consoleSlot!.querySelector('#mf-add-task-btn')?.addEventListener('click', () => openCreateModal('build'));
      consoleSlot!.querySelector('#mf-add-mistake-btn')?.addEventListener('click', () => openCreateModal('improve'));
      consoleSlot!.querySelector('#mf-toggle-auto-btn')?.addEventListener('click', () => {
        if (!snapshot) return;
        const nextAuto = !snapshot.config.autoDispatch;
        void api
          .updateFactoryConfig({ autoDispatch: nextAuto })
          .then(() => {
            options.toast(`Auto-feed ${nextAuto ? 'enabled' : 'disabled'}.`);
            return load();
          })
          .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
      });
      consoleSlot!.querySelector('#mf-max-concurrent-select')?.addEventListener('change', (ev) => {
        const value = Number((ev.currentTarget as HTMLSelectElement).value);
        void api
          .updateFactoryConfig({ maxConcurrent: value })
          .then(() => {
            options.toast(`Line capacity set to ${value}.`);
            return load();
          })
          .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
      });
      consoleSlot!.querySelector('#mf-pause-btn')?.addEventListener('click', () => {
        if (!snapshot) return;
        const call = snapshot.pausedEffective ? api.resumeFactory() : api.pauseFactory('Halted from control console');
        void call
          .then((next) => {
            snapshot = next;
            emitBadge(next);
            render();
            options.toast(next.pausedEffective ? 'Production line halted.' : 'Production line resumed.');
          })
          .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
      });
    }

    // Update physical QA Gate `Release N` switch state
    const filtered = filterFactoryItems(snapshot.items, laneFilter, botFilterId);
    const halted = snapshot.pausedEffective;
    const reviewItems = filtered.filter((i) => i.stage === 'review');
    const eligibleCount = reviewItems.filter(isEligibleForBatchApprove).length;
    const gateOpen = reviewItems.length === 0 && !halted;
    const activeBelt = !halted && filtered.some((i) => i.stage === 'intake' || i.stage === 'working' || i.stage === 'live');

    gateReleaseBtn!.textContent = `Release ${eligibleCount}`;
    gateReleaseBtn!.disabled = eligibleCount === 0;
    gateReleaseBtn!.classList.toggle('ready', eligibleCount > 0 && !halted);

    floorPanelEl!.dataset['floorHalted'] = halted ? 'true' : 'false';
    floorPanelEl!.dataset['gateState'] = gateOpen ? 'open' : 'closed';
    floorPanelEl!.dataset['activeBelt'] = activeBelt ? 'true' : 'false';
    floorPanelEl!.dataset['intakeCount'] = String(filtered.filter((i) => i.stage === 'intake').length);
    floorPanelEl!.dataset['workingCount'] = String(filtered.filter((i) => i.stage === 'working').length);
    floorPanelEl!.dataset['reviewCount'] = String(reviewItems.length);
    floorPanelEl!.dataset['liveCount'] = String(filtered.filter((i) => i.stage === 'live').length);

    floorRenderer?.update(snapshot, boardState);

    if (!preserveSearchFocus) {
      drawerSlot!.innerHTML = selectedItem ? renderFactoryDrawerHtml(selectedItem, snapshot.team) : '';
      if (selectedItem) {
        const closeDrawer = (): void => {
          selectedItemId = undefined;
          render();
        };
        drawerSlot!.querySelector('#mf-drawer-close')?.addEventListener('click', closeDrawer);
        drawerSlot!.querySelector('#mf-drawer-backdrop')?.addEventListener('click', closeDrawer);
        drawerSlot!.querySelector('#mf-open-proof-btn')?.addEventListener('click', () => {
          if (selectedItem.worktreePath) options.onOpenProof(selectedItem.worktreePath);
        });
        drawerSlot!.querySelector('#mf-dispatch-btn')?.addEventListener('click', () => {
          const botId = (drawerSlot!.querySelector('#mf-dispatch-bot-select') as HTMLSelectElement | null)?.value || undefined;
          void api
            .dispatchFactoryItem(selectedItem.id, botId ? { botId } : {})
            .then((res) => {
              options.toast(res.message);
              return load();
            })
            .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
        });
        drawerSlot!.querySelector('#mf-approve-btn')?.addEventListener('click', () => {
          void api
            .approveFactoryItem(selectedItem.id)
            .then((res) => {
              options.toast(res.message);
              return load();
            })
            .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
        });
        drawerSlot!.querySelector('#mf-requeue-btn')?.addEventListener('click', () => {
          openReasonModal({
            title: `Rework #${selectedItem.number}`,
            label: 'Rework instructions (optional)',
            placeholder: 'Describe what should be corrected before QA release…',
            confirmLabel: 'Send to Rework',
            onConfirm: (reason) => {
              void api
                .rejectFactoryItem(selectedItem.id, { requeue: true, ...(reason ? { reason } : {}) })
                .then((res) => {
                  options.toast(res.message);
                  return load();
                })
                .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
            },
          });
        });
        drawerSlot!.querySelector('#mf-reject-btn')?.addEventListener('click', () => {
          openReasonModal({
            title: `Scrap #${selectedItem.number}`,
            label: 'Reason for scrapping (optional)',
            placeholder: 'Why should this ticket not be released?',
            confirmLabel: 'Scrap',
            danger: true,
            onConfirm: (reason) => {
              void api
                .rejectFactoryItem(selectedItem.id, { requeue: false, ...(reason ? { reason } : {}) })
                .then((res) => {
                  options.toast(res.message);
                  return load();
                })
                .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
            },
          });
        });
        drawerSlot!.querySelector('#mf-delete-btn')?.addEventListener('click', () => {
          openConfirmModal({
            title: `Delete #${selectedItem.number}`,
            message: `Remove "${selectedItem.title}" from MomongaFactory? This cannot be undone.`,
            confirmLabel: 'Delete',
            danger: true,
            onConfirm: () => {
              void api
                .deleteFactoryItem(selectedItem.id)
                .then(() => {
                  selectedItemId = undefined;
                  options.toast(`Deleted #${selectedItem.number}.`);
                  return load();
                })
                .catch((err) => options.toast(err instanceof Error ? err.message : String(err)));
            },
          });
        });
      }
    }
  };

  const load = async (): Promise<void> => {
    try {
      const next = await api.factoryStatus();
      if (destroyed) return;
      snapshot = next;
      emitBadge(next);
      render();
    } catch (err) {
      if (destroyed) return;
      if (!snapshot) {
        rootEl.innerHTML = `<div class="mf-loading error-text">Failed to load MomongaFactory: ${escapeHtml(err instanceof Error ? err.message : String(err))}</div>`;
      }
    }
  };

  const scheduleRefresh = (): void => {
    if (destroyed || refreshTimer !== undefined) return;
    refreshTimer = window.setTimeout(() => {
      refreshTimer = undefined;
      void load();
    }, 150);
  };

  void load();

  return {
    onFactoryStatus: () => scheduleRefresh(),
    destroy: () => {
      destroyed = true;
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
      hideHoverCard();
      floorRenderer?.destroy();
      closeModal();
    },
  };
};
