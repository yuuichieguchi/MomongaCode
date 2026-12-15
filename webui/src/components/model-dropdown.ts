import { api } from '../api.ts';
import { isImeComposingKey } from '../format.ts';
import { escapeHtml } from '../markdown.ts';
import type { WebUiModelDropdown, WebUiSnapshot } from '../types.ts';

export const mountModelDropdown = (
  anchor: HTMLElement,
  root: HTMLElement,
  getSnapshot: () => WebUiSnapshot,
  onSwitched: (next: WebUiSnapshot) => void,
  onToast: (text: string) => void,
  onNavigateModels: () => void,
): { isOpen(): boolean; toggle(): void; close(): void } => {
  let open = false;
  let seq = 0;
  let data: WebUiModelDropdown | undefined;
  let activeProviderIdx = 0;
  let filterQuery = '';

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
    if (!isImeComposingKey(ev) && ev.key === 'Escape') close();
  };

  const renderModelsPane = (listEl: HTMLElement): void => {
    if (data === undefined) return;
    const provider = data.providers[activeProviderIdx] ?? data.providers[0];
    if (provider === undefined) {
      listEl.innerHTML = '<div class="dropdown-empty">No models available.</div>';
      return;
    }
    const q = filterQuery.trim().toLowerCase();
    const visibleItems = q === '' ? provider.models : provider.models.filter((item) => item.label.toLowerCase().includes(q));
    listEl.innerHTML =
      visibleItems.length === 0
        ? '<div class="dropdown-empty">No matching items.</div>'
        : visibleItems
            .map(
              (item) => `
                <button type="button" class="dropdown-item${item.active ? ' active' : ''}${item.disabled ? ' muted' : ''}" data-action-id="${escapeHtml(item.actionId ?? '')}" ${item.disabled || !item.actionId ? 'disabled' : ''}>
                  <span class="dropdown-item-main">
                    <span class="dropdown-check">${item.active ? '✓' : ''}</span>
                    <span class="dropdown-item-label">${escapeHtml(item.label)}</span>
                  </span>
                </button>
              `,
            )
            .join('');
  };

  const renderDropdown = (errorText?: string): void => {
    if (errorText !== undefined) {
      root.innerHTML = `
        <div class="dropdown-panel model-dropdown" role="menu" aria-label="Models">
          <div class="dropdown-empty">${escapeHtml(errorText)}</div>
          <div class="dropdown-divider"></div>
          <div class="model-dropdown-footer">
            <button type="button" class="btn btn-sm" id="model-dd-hub">Model settings…</button>
            <button type="button" class="btn btn-sm" id="model-dd-overview">Models view</button>
          </div>
        </div>
      `;
    } else if (data === undefined) {
      root.innerHTML = `<div class="dropdown-panel model-dropdown"><div class="dropdown-empty">Loading models &amp; providers…</div></div>`;
      return;
    } else {
      const providersHtml = data.providers
        .map(
          (provider, idx) => `
            <button type="button" class="provider-row${idx === activeProviderIdx ? ' selected' : ''}${provider.active ? ' active' : ''}" data-provider-idx="${idx}" ${provider.disabled ? 'disabled' : ''}>
              <span class="provider-row-label">${provider.mark ? `<span class="provider-mark">${escapeHtml(provider.mark)}</span>` : ''}${escapeHtml(provider.label)}</span>
              <span class="provider-arrow">›</span>
            </button>
          `,
        )
        .join('');

      root.innerHTML = `
        <div class="dropdown-panel model-dropdown" role="menu" aria-label="Models">
          <div class="dropdown-search-wrap">
            <input id="model-dropdown-filter" class="dropdown-search" type="search" value="${escapeHtml(filterQuery)}" placeholder="Filter models…" autocomplete="off" />
          </div>
          <div class="model-dropdown-panes">
            <div class="provider-pane" id="model-provider-pane">${providersHtml}</div>
            <div class="model-pane" id="model-items-pane"></div>
          </div>
          <div class="dropdown-divider"></div>
          <div class="model-dropdown-footer">
            <button type="button" class="btn btn-sm" id="model-dd-hub">Model settings &amp; servers…</button>
            <button type="button" class="btn btn-sm" id="model-dd-overview">All models</button>
          </div>
        </div>
      `;
    }

    const filterEl = root.querySelector('#model-dropdown-filter') as HTMLInputElement | null;
    const providerPane = root.querySelector('#model-provider-pane') as HTMLElement | null;
    const itemsPane = root.querySelector('#model-items-pane') as HTMLElement | null;

    if (itemsPane !== null) renderModelsPane(itemsPane);

    filterEl?.addEventListener('input', () => {
      filterQuery = filterEl.value;
      if (itemsPane !== null) renderModelsPane(itemsPane);
    });
    filterEl?.focus();

    const selectProvider = (idx: number): void => {
      if (data === undefined || idx === activeProviderIdx) return;
      if (data.providers[idx]?.disabled === true) return;
      activeProviderIdx = idx;
      if (providerPane !== null) {
        for (const btn of providerPane.querySelectorAll<HTMLButtonElement>('.provider-row')) {
          btn.classList.toggle('selected', Number(btn.dataset['providerIdx']) === activeProviderIdx);
        }
      }
      if (itemsPane !== null) renderModelsPane(itemsPane);
    };

    providerPane?.addEventListener('mouseover', (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.provider-row');
      if (btn === null || btn.disabled) return;
      selectProvider(Number(btn.dataset['providerIdx'] ?? '0'));
    });

    providerPane?.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.provider-row');
      if (btn === null || btn.disabled) return;
      selectProvider(Number(btn.dataset['providerIdx'] ?? '0'));
    });

    itemsPane?.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-action-id]');
      if (btn === null || btn.disabled) return;
      const actionId = btn.dataset['actionId'] ?? '';
      if (actionId === '') return;
      close();
      void api
        .runModelDropdownAction(actionId)
        .then((res) => {
          if (res.state !== undefined) {
            onSwitched(res.state);
          }
        })
        .catch((err) => onToast(err instanceof Error ? err.message : String(err)));
    });

    root.querySelector('#model-dd-hub')?.addEventListener('click', () => {
      close();
      void api.addModel('hub').catch((err) => onToast(err instanceof Error ? err.message : String(err)));
    });

    root.querySelector('#model-dd-overview')?.addEventListener('click', () => {
      close();
      onNavigateModels();
    });
  };

  const loadAndRender = async (mySeq: number): Promise<void> => {
    data = undefined;
    filterQuery = '';
    renderDropdown();
    try {
      const loaded = await api.modelDropdown();
      if (!open || mySeq !== seq) return;
      data = loaded;
      const fallbackIdx = Math.max(0, loaded.providers.findIndex((p) => p.active && !p.disabled));
      activeProviderIdx =
        loaded.initialProviderIndex >= 0 && loaded.initialProviderIndex < loaded.providers.length
          ? loaded.initialProviderIndex
          : fallbackIdx;
      renderDropdown();
    } catch (error) {
      if (!open || mySeq !== seq) return;
      renderDropdown(error instanceof Error ? error.message : String(error));
    }
  };

  const toggle = (): void => {
    void getSnapshot();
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
