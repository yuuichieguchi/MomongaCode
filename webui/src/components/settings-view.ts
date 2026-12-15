import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';
import type { ThemeId, WebUiSnapshot } from '../types.ts';

const THEMES: readonly ThemeId[] = ['dark', 'light', 'dark-colorblind', 'light-colorblind'];
const OUTPUT_STYLES = ['concise', 'explanatory', 'learning'] as const;

export const renderSettingsView = async (
  container: HTMLElement,
  snapshot: WebUiSnapshot,
  currentTheme: ThemeId,
  onSetTheme: (theme: ThemeId) => void,
  onToast: (text: string) => void,
  onOpenModels?: () => void,
): Promise<void> => {
  container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="card">Loading settings...</div></div></div>`;
  try {
    const data = await api.settings();
    const layers = data.layers;
    const snap = data.snapshot;
    const rawSettings = (snap['settings'] ?? snap['effective'] ?? snap) as Record<string, unknown>;
    let chosenLayer = layers[0] ?? 'user';

    const flatRows: { path: string; value: string }[] = [];
    const walk = (obj: unknown, prefix: string): void => {
      if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
        flatRows.push({ path: prefix, value: JSON.stringify(obj) });
        return;
      }
      for (const [k, v] of Object.entries(obj)) {
        const next = prefix === '' ? k : `${prefix}.${k}`;
        if (v !== null && typeof v === 'object' && !Array.isArray(v)) walk(v, next);
        else flatRows.push({ path: next, value: JSON.stringify(v) });
      }
    };
    walk(rawSettings, '');

    container.innerHTML = `
      <div class="panel-scroll">
        <div class="panel-container">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
            <h2 style="margin:0;">Settings &amp; Controls</h2>
            ${onOpenModels ? '<button type="button" class="btn btn-sm" id="settings-open-models-btn">Models &amp; Subscriptions</button>' : ''}
          </div>
          <div class="card">
            <h3>Quick Controls</h3>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;">
              <label style="display:flex;flex-direction:column;gap:4px;">
                <span>Web UI Theme</span>
                <select id="set-theme" class="select-field">
                  ${THEMES.map((t) => `<option value="${t}" ${t === currentTheme ? 'selected' : ''}>${t}</option>`).join('')}
                </select>
              </label>
              <label style="display:flex;flex-direction:column;gap:4px;">
                <span>Permission Mode</span>
                <select id="set-mode" class="select-field">
                  ${snapshot.availableModes.map((m) => `<option value="${escapeHtml(m)}" ${m === snapshot.mode ? 'selected' : ''}>${escapeHtml(m)}</option>`).join('')}
                </select>
              </label>
              <label style="display:flex;flex-direction:column;gap:4px;">
                <span>Output Style</span>
                <select id="set-style" class="select-field">
                  <option value="">default</option>
                  ${OUTPUT_STYLES.map((s) => `<option value="${s}" ${s === snapshot.outputStyle ? 'selected' : ''}>${s}</option>`).join('')}
                </select>
              </label>
            </div>
          </div>

          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:10px;">
              <h3 style="margin:0;">Edit Settings Layer</h3>
              <select id="settings-layer" class="pill-select">
                ${layers.map((l) => `<option value="${escapeHtml(l)}">${escapeHtml(l)}</option>`).join('')}
              </select>
            </div>
            <form id="settings-edit-form" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
              <input id="setting-path" class="input-field mono" style="flex:1;min-width:180px;" type="text" placeholder="key.path (e.g. context.autoCompact)" required />
              <input id="setting-val" class="input-field mono" style="flex:1;min-width:160px;" type="text" placeholder="JSON value (e.g. true, 123, &quot;str&quot;)" />
              <button type="submit" class="btn btn-primary">Set</button>
              <button type="button" class="btn" id="setting-unset-btn">Unset</button>
            </form>
            <input id="settings-filter" class="input-field" type="search" placeholder="Filter keys..." style="margin-bottom:10px;" />
            <table class="data-table" id="settings-table">
              <thead><tr><th>Key</th><th>Effective Value</th></tr></thead>
              <tbody>
                ${flatRows
                  .slice(0, 120)
                  .map(
                    (row) => `
                      <tr class="setting-row">
                        <td class="mono"><button type="button" class="btn btn-sm pick-key-btn" data-key="${escapeHtml(row.path)}" data-val="${escapeHtml(row.value)}">${escapeHtml(row.path)}</button></td>
                        <td class="mono" style="word-break:break-all;">${escapeHtml(row.value)}</td>
                      </tr>
                    `,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    container.querySelector('#settings-open-models-btn')?.addEventListener('click', () => onOpenModels?.());
    container.querySelector('#set-theme')?.addEventListener('change', (ev) => {
      onSetTheme((ev.target as HTMLSelectElement).value as ThemeId);
    });
    container.querySelector('#set-mode')?.addEventListener('change', (ev) => {
      void api.setMode((ev.target as HTMLSelectElement).value).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
    });
    container.querySelector('#set-style')?.addEventListener('change', (ev) => {
      const v = (ev.target as HTMLSelectElement).value;
      void api.setStyle(v === '' ? null : v).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
    });

    const layerSel = container.querySelector('#settings-layer') as HTMLSelectElement;
    const pathEl = container.querySelector('#setting-path') as HTMLInputElement;
    const valEl = container.querySelector('#setting-val') as HTMLInputElement;
    const filterEl = container.querySelector('#settings-filter') as HTMLInputElement;

    layerSel.addEventListener('change', () => {
      chosenLayer = layerSel.value;
    });
    filterEl.addEventListener('input', () => {
      const q = filterEl.value.trim().toLowerCase();
      for (const row of container.querySelectorAll<HTMLElement>('.setting-row')) {
        row.classList.toggle('hidden', q !== '' && !(row.textContent ?? '').toLowerCase().includes(q));
      }
    });
    for (const btn of container.querySelectorAll<HTMLButtonElement>('.pick-key-btn')) {
      btn.addEventListener('click', () => {
        pathEl.value = btn.dataset['key'] ?? '';
        valEl.value = btn.dataset['val'] ?? '';
      });
    }

    container.querySelector('#settings-edit-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        const parsed = JSON.parse(valEl.value || 'null') as unknown;
        await api.editSettings(chosenLayer, { kind: 'set', path: pathEl.value.trim().split('.'), value: parsed });
        onToast(`Saved ${pathEl.value.trim()} to ${chosenLayer}.`);
        await renderSettingsView(container, snapshot, currentTheme, onSetTheme, onToast);
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    });
    container.querySelector('#setting-unset-btn')?.addEventListener('click', async () => {
      if (pathEl.value.trim() === '') return;
      try {
        await api.editSettings(chosenLayer, { kind: 'unset', path: pathEl.value.trim().split('.') });
        onToast(`Unset ${pathEl.value.trim()} in ${chosenLayer}.`);
        await renderSettingsView(container, snapshot, currentTheme, onSetTheme, onToast);
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    });
  } catch (error) {
    container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="entry-error" style="padding:14px;border-radius:10px;">${escapeHtml(error instanceof Error ? error.message : String(error))}</div></div></div>`;
  }
};
