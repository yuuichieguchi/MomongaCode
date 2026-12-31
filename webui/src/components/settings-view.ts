import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';
import type { ThemeId, WebUiSnapshot } from '../types.ts';

const THEMES: readonly ThemeId[] = ['auto', 'dark', 'light', 'dark-colorblind', 'light-colorblind'];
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
    let chosenSection = 'All';

    const valueMap = new Map<string, unknown>();
    const flatRows: { path: string; value: string }[] = [];
    const walk = (obj: unknown, prefix: string): void => {
      if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
        valueMap.set(prefix, obj);
        flatRows.push({ path: prefix, value: JSON.stringify(obj) });
        return;
      }
      for (const [k, v] of Object.entries(obj)) {
        const next = prefix === '' ? k : `${prefix}.${k}`;
        if (v !== null && typeof v === 'object' && !Array.isArray(v)) walk(v, next);
        else {
          valueMap.set(next, v);
          flatRows.push({ path: next, value: JSON.stringify(v) });
        }
      }
    };
    walk(rawSettings, '');

    const metaRows = data.rows;
    const sections = data.sections ?? [];
    const mandate = data.mandate;

    const rowsBodyHtml =
      metaRows !== undefined && metaRows.length > 0
        ? metaRows
            .map((meta) => {
              const effVal = 'value' in meta && meta.value !== undefined ? meta.value : valueMap.get(meta.key);
              const valJson = effVal === undefined ? '' : JSON.stringify(effVal);
              const sourceNote = meta.source ? ` · ${escapeHtml(meta.source)}` : '';
              const rpNote =
                meta.readPoint === 'start'
                  ? ' <span class="badge">next session</span>'
                  : meta.readPoint === 'daemon-start'
                    ? ' <span class="badge">next daemon</span>'
                    : '';
              const inlineCtrl =
                meta.kind === 'toggle'
                  ? `<label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" class="inline-toggle" data-key="${escapeHtml(meta.key)}" ${effVal === true ? 'checked' : ''} /><span>${effVal === true ? 'on' : 'off'}</span></label>`
                  : meta.kind === 'choice' && meta.enumValues !== undefined && meta.enumValues.length > 0
                    ? `<select class="select-field inline-choice" data-key="${escapeHtml(meta.key)}"><option value="">(default)</option>${meta.enumValues
                        .map((ev) => `<option value="${escapeHtml(ev)}" ${String(effVal) === ev ? 'selected' : ''}>${escapeHtml(ev)}</option>`)
                        .join('')}</select>`
                    : `<span class="mono" style="word-break:break-all;font-size:12px;">${escapeHtml(valJson || 'not set')}</span>`;
              return `
                <tr class="setting-row" data-section="${escapeHtml(meta.section)}">
                  <td>
                    <div style="font-weight:500;">${escapeHtml(meta.label)}${rpNote}</div>
                    <div class="mono" style="font-size:11px;color:var(--text-muted);">${escapeHtml(meta.section)} · ${escapeHtml(meta.key)}${sourceNote}</div>
                  </td>
                  <td>
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                      ${inlineCtrl}
                      <button type="button" class="btn btn-sm pick-key-btn" data-key="${escapeHtml(meta.key)}" data-val="${escapeHtml(valJson)}">Edit</button>
                    </div>
                  </td>
                </tr>
              `;
            })
            .join('')
        : flatRows
            .slice(0, 120)
            .map(
              (row) => `
                <tr class="setting-row" data-section="All">
                  <td class="mono"><button type="button" class="btn btn-sm pick-key-btn" data-key="${escapeHtml(row.path)}" data-val="${escapeHtml(row.value)}">${escapeHtml(row.path)}</button></td>
                  <td class="mono" style="word-break:break-all;">${escapeHtml(row.value)}</td>
                </tr>
              `,
            )
            .join('');

    container.innerHTML = `
      <div class="panel-scroll">
        <div class="panel-container">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
            <h2 style="margin:0;">Settings &amp; Controls</h2>
            <div class="action-row">
              <button type="button" class="btn btn-sm" id="settings-keybindings-btn">Key bindings…</button>
              ${onOpenModels ? '<button type="button" class="btn btn-sm" id="settings-open-models-btn">Models &amp; Subscriptions</button>' : ''}
            </div>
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

          ${
            window.momongaDesktop?.isDesktop
              ? `
                <div class="card">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                    <h3 style="margin:0;">Desktop App</h3>
                    <span class="badge">${escapeHtml(window.momongaDesktop.platform)}</span>
                  </div>
                  <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                    <input type="checkbox" id="desktop-launch-at-login" />
                    <span>Launch at login (starts minimized to tray when bots are configured)</span>
                  </label>
                </div>
              `
              : ''
          }

          ${
            mandate !== undefined
              ? `
                <div class="card">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                    <h3 style="margin:0;">Folder Mandate</h3>
                    <span class="badge">${escapeHtml(mandate.approval)}</span>
                  </div>
                  <div class="mono" style="font-size:11.5px;color:var(--text-muted);margin-bottom:8px;">${escapeHtml(mandate.file)}</div>
                  <textarea id="mandate-json" class="input-field mono" rows="4">${escapeHtml(JSON.stringify(mandate.document ?? {}, null, 2))}</textarea>
                  <div class="action-row" style="justify-content:flex-end;margin-top:8px;">
                    <button type="button" class="btn btn-primary btn-sm" id="mandate-save-btn">Save Mandate</button>
                  </div>
                </div>
              `
              : ''
          }

          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:10px;">
              <h3 style="margin:0;">Edit Settings Layer</h3>
              <select id="settings-layer" class="pill-select">
                ${layers.map((l) => `<option value="${escapeHtml(l)}">${escapeHtml(l)}</option>`).join('')}
              </select>
            </div>
            ${
              sections.length > 0
                ? `<div class="settings-sections" id="settings-sections">${['All', ...sections]
                    .map((sec) => `<button type="button" class="btn btn-sm${sec === 'All' ? ' btn-primary' : ''}" data-section="${escapeHtml(sec)}">${escapeHtml(sec)}</button>`)
                    .join('')}</div>`
                : ''
            }
            <form id="settings-edit-form" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
              <input id="setting-path" class="input-field mono" style="flex:1;min-width:180px;" type="text" placeholder="key.path (e.g. context.autoCompact)" required />
              <input id="setting-val" class="input-field mono" style="flex:1;min-width:160px;" type="text" placeholder="JSON value (e.g. true, 123, &quot;str&quot;)" />
              <button type="submit" class="btn btn-primary">Set</button>
              <button type="button" class="btn" id="setting-unset-btn">Unset</button>
            </form>
            <input id="settings-filter" class="input-field" type="search" placeholder="Filter settings..." style="margin-bottom:10px;" />
            <table class="data-table" id="settings-table">
              <thead><tr><th>Setting</th><th>Effective Value</th></tr></thead>
              <tbody>
                ${rowsBodyHtml}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    container.querySelector('#settings-open-models-btn')?.addEventListener('click', () => onOpenModels?.());
    container.querySelector('#settings-keybindings-btn')?.addEventListener('click', () => {
      void api.slash('/keybindings').catch((err) => onToast(err instanceof Error ? err.message : String(err)));
    });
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

    container.querySelector('#mandate-save-btn')?.addEventListener('click', async () => {
      const text = (container.querySelector('#mandate-json') as HTMLTextAreaElement | null)?.value ?? '{}';
      try {
        const parsed = JSON.parse(text) as unknown;
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Mandate must be a JSON object.');
        }
        await api.saveMandate(parsed as Record<string, unknown>);
        onToast('Saved folder mandate.');
        await renderSettingsView(container, snapshot, currentTheme, onSetTheme, onToast, onOpenModels);
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    });

    const layerSel = container.querySelector('#settings-layer') as HTMLSelectElement;
    const pathEl = container.querySelector('#setting-path') as HTMLInputElement;
    const valEl = container.querySelector('#setting-val') as HTMLInputElement;
    const filterEl = container.querySelector('#settings-filter') as HTMLInputElement;

    const applyFilters = (): void => {
      const q = filterEl.value.trim().toLowerCase();
      for (const row of container.querySelectorAll<HTMLElement>('.setting-row')) {
        const sec = row.dataset['section'] ?? '';
        const secOk = chosenSection === 'All' || sec === chosenSection;
        const textOk = q === '' || (row.textContent ?? '').toLowerCase().includes(q);
        row.classList.toggle('hidden', !(secOk && textOk));
      }
    };

    layerSel.addEventListener('change', () => {
      chosenLayer = layerSel.value;
    });
    filterEl.addEventListener('input', applyFilters);

    container.querySelector('#settings-sections')?.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-section]');
      if (btn === null) return;
      chosenSection = btn.dataset['section'] ?? 'All';
      for (const item of container.querySelectorAll<HTMLButtonElement>('#settings-sections [data-section]')) {
        item.classList.toggle('btn-primary', item === btn);
      }
      applyFilters();
    });

    for (const toggle of container.querySelectorAll<HTMLInputElement>('.inline-toggle')) {
      toggle.addEventListener('change', async () => {
        const key = toggle.dataset['key'] ?? '';
        if (!key) return;
        try {
          await api.editSettings(chosenLayer, { kind: 'set', path: key.split('.'), value: toggle.checked });
          onToast(`Saved ${key} to ${chosenLayer}.`);
          await renderSettingsView(container, snapshot, currentTheme, onSetTheme, onToast, onOpenModels);
        } catch (err) {
          onToast(err instanceof Error ? err.message : String(err));
        }
      });
    }

    for (const sel of container.querySelectorAll<HTMLSelectElement>('.inline-choice')) {
      sel.addEventListener('change', async () => {
        const key = sel.dataset['key'] ?? '';
        if (!key) return;
        try {
          if (sel.value === '') {
            await api.editSettings(chosenLayer, { kind: 'unset', path: key.split('.') });
          } else {
            await api.editSettings(chosenLayer, { kind: 'set', path: key.split('.'), value: sel.value });
          }
          onToast(`Saved ${key} in ${chosenLayer}.`);
          await renderSettingsView(container, snapshot, currentTheme, onSetTheme, onToast, onOpenModels);
        } catch (err) {
          onToast(err instanceof Error ? err.message : String(err));
        }
      });
    }

    for (const btn of container.querySelectorAll<HTMLButtonElement>('.pick-key-btn')) {
      btn.addEventListener('click', () => {
        pathEl.value = btn.dataset['key'] ?? '';
        valEl.value = btn.dataset['val'] ?? '';
      });
    }

    const loginToggle = container.querySelector<HTMLInputElement>('#desktop-launch-at-login');
    if (loginToggle && window.momongaDesktop?.isDesktop) {
      void window.momongaDesktop.getLaunchAtLogin().then((enabled) => {
        loginToggle.checked = enabled;
      }).catch(() => undefined);
      loginToggle.addEventListener('change', () => {
        void window.momongaDesktop?.setLaunchAtLogin(loginToggle.checked).then((saved) => {
          loginToggle.checked = saved;
          onToast(saved ? 'Launch at login enabled.' : 'Launch at login disabled.');
        }).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
      });
    }

    container.querySelector('#settings-edit-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        const parsed = JSON.parse(valEl.value || 'null') as unknown;
        await api.editSettings(chosenLayer, { kind: 'set', path: pathEl.value.trim().split('.'), value: parsed });
        onToast(`Saved ${pathEl.value.trim()} to ${chosenLayer}.`);
        await renderSettingsView(container, snapshot, currentTheme, onSetTheme, onToast, onOpenModels);
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    });
    container.querySelector('#setting-unset-btn')?.addEventListener('click', async () => {
      if (pathEl.value.trim() === '') return;
      try {
        await api.editSettings(chosenLayer, { kind: 'unset', path: pathEl.value.trim().split('.') });
        onToast(`Unset ${pathEl.value.trim()} in ${chosenLayer}.`);
        await renderSettingsView(container, snapshot, currentTheme, onSetTheme, onToast, onOpenModels);
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    });
  } catch (error) {
    container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="entry-error" style="padding:14px;border-radius:10px;">${escapeHtml(error instanceof Error ? error.message : String(error))}</div></div></div>`;
  }
};
