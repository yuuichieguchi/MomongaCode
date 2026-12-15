import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';
import type { WebUiSnapshot } from '../types.ts';

type ModelRow = {
  readonly id: string;
  readonly label: string;
  readonly source: string;
  readonly contextText: string;
  readonly unavailable: boolean;
};

const formatContextWindow = (value: unknown): string => {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(n);
};

export const mountModelDropdown = (
  anchor: HTMLElement,
  root: HTMLElement,
  getSnapshot: () => WebUiSnapshot,
  onSwitched: (next: WebUiSnapshot) => void,
  onToast: (text: string) => void,
): { isOpen(): boolean; toggle(): void; close(): void } => {
  let open = false;
  let seq = 0;

  const close = (): void => {
    if (!open) return;
    open = false;
    seq += 1;
    root.innerHTML = '';
    anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutsidePointer);
    document.removeEventListener('keydown', onEscape);
  };

  const onOutsidePointer = (ev: Event): void => {
    const target = ev.target as Node | null;
    if (target !== null && (root.contains(target) || anchor.contains(target))) return;
    close();
  };

  const onEscape = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') close();
  };

  const renderContent = (rows: readonly ModelRow[], filterable: boolean, currentModel: string | undefined, errorText?: string): void => {
    const listHtml = errorText
      ? `<div class="dropdown-empty">${escapeHtml(errorText)}</div>`
      : rows.length === 0
        ? `<div class="dropdown-empty">No configured models yet. Add one below.</div>`
        : rows
            .map((row) => {
              const active = row.id === currentModel;
              return `
                <button type="button" class="dropdown-item${active ? ' active' : ''}${row.unavailable ? ' muted' : ''}" data-select-model="${escapeHtml(row.id)}">
                  <span class="dropdown-item-main">
                    <span class="dropdown-check">${active ? '✓' : ''}</span>
                    <span class="dropdown-item-label">${escapeHtml(row.label)}</span>
                  </span>
                  <span class="dropdown-item-meta">
                    ${row.unavailable ? '<span class="dropdown-badge">offline</span>' : ''}
                    ${row.contextText ? `<span class="mono">${escapeHtml(row.contextText)}</span>` : ''}
                    <span>${escapeHtml(row.source)}</span>
                  </span>
                </button>
              `;
            })
            .join('');

    root.innerHTML = `
      <div class="dropdown-panel model-dropdown" role="menu" aria-label="Models">
        ${filterable ? `<div class="dropdown-search-wrap"><input id="model-dropdown-filter" class="dropdown-search" type="search" placeholder="Filter models..." autocomplete="off" /></div>` : ''}
        <div class="dropdown-scroll" id="model-dropdown-list">${listHtml}</div>
        <div class="dropdown-divider"></div>
        <div class="dropdown-section-label">Add &amp; Manage</div>
        <button type="button" class="dropdown-item" data-add-kind="search"><span class="dropdown-item-label">+ Search local servers (Ollama / LM Studio)</span></button>
        <button type="button" class="dropdown-item" data-add-kind="address"><span class="dropdown-item-label">+ Add server URL</span></button>
        <button type="button" class="dropdown-item" data-add-kind="service"><span class="dropdown-item-label">+ Add API key service</span></button>
        <button type="button" class="dropdown-item" data-add-kind="sign-in"><span class="dropdown-item-label">+ Sign in to subscription</span></button>
        <button type="button" class="dropdown-item" data-add-kind="hub"><span class="dropdown-item-label">Model settings &amp; servers…</span></button>
      </div>
    `;

    const filterEl = root.querySelector('#model-dropdown-filter') as HTMLInputElement | null;
    const listEl = root.querySelector('#model-dropdown-list') as HTMLElement;
    filterEl?.addEventListener('input', () => {
      const q = filterEl.value.trim().toLowerCase();
      for (const btn of listEl.querySelectorAll<HTMLButtonElement>('[data-select-model]')) {
        const text = (btn.textContent ?? '').toLowerCase();
        btn.classList.toggle('hidden', q !== '' && !text.includes(q));
      }
    });
    filterEl?.focus();

    for (const btn of root.querySelectorAll<HTMLButtonElement>('[data-select-model]')) {
      btn.addEventListener('click', () => {
        const id = btn.dataset['selectModel'] ?? '';
        close();
        if (id === '' || id === getSnapshot().model) return;
        void api
          .setModel(id)
          .then(onSwitched)
          .catch((err) => onToast(err instanceof Error ? err.message : String(err)));
      });
    }

    for (const btn of root.querySelectorAll<HTMLButtonElement>('[data-add-kind]')) {
      btn.addEventListener('click', () => {
        const kind = btn.dataset['addKind'] as 'search' | 'address' | 'service' | 'sign-in' | 'hub';
        close();
        void api.addModel(kind).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
      });
    }
  };

  const loadAndRender = async (mySeq: number): Promise<void> => {
    root.innerHTML = `<div class="dropdown-panel model-dropdown"><div class="dropdown-empty">Loading models…</div></div>`;
    try {
      const data = await api.models();
      if (!open || mySeq !== seq) return;
      const entries = (data['models'] ?? []) as Record<string, unknown>[];
      const health = (data['health'] ?? {}) as Record<string, unknown>;
      const healthModels = (health['models'] ?? {}) as Record<string, Record<string, unknown>>;
      const rows: ModelRow[] = entries.map((m) => {
        const id = String(m['id'] ?? '');
        const label = String(m['displayName'] ?? m['label'] ?? id);
        const source = String(m['provider'] ?? m['kind'] ?? '');
        const caps = (m['capabilities'] ?? {}) as Record<string, unknown>;
        const ctx = formatContextWindow(m['contextWindow'] ?? caps['contextWindow']);
        const h = healthModels[id];
        const unavailable = h !== undefined && h['ok'] === false;
        return { id, label, source, contextText: ctx, unavailable };
      });
      renderContent(rows, rows.length >= 6, getSnapshot().model);
    } catch (error) {
      if (!open || mySeq !== seq) return;
      renderContent([], false, getSnapshot().model, error instanceof Error ? error.message : String(error));
    }
  };

  const toggle = (): void => {
    if (open) {
      close();
      return;
    }
    open = true;
    const mySeq = ++seq;
    anchor.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onOutsidePointer);
    document.addEventListener('keydown', onEscape);
    void loadAndRender(mySeq);
  };

  return {
    isOpen: () => open,
    toggle,
    close,
  };
};
