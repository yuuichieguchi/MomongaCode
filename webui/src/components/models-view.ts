import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';
import type { WebUiSnapshot } from '../types.ts';

export const renderModelsView = async (
  container: HTMLElement,
  snapshot: WebUiSnapshot,
  onToast: (text: string) => void,
): Promise<void> => {
  container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="card">Loading models &amp; servers...</div></div></div>`;
  try {
    const data = await api.models();
    const models = (data['models'] ?? []) as Record<string, unknown>[];
    const catalog = (data['catalog'] ?? {}) as Record<string, unknown>;
    const localServers = (catalog['localServers'] ?? []) as Record<string, unknown>[];
    container.innerHTML = `
      <div class="panel-scroll">
        <div class="panel-container">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
            <h2 style="margin:0;">Models &amp; Subscriptions</h2>
            <div class="action-row">
              <button type="button" class="btn btn-primary" id="models-search-btn">+ Search local servers</button>
              <button type="button" class="btn" id="models-address-btn">+ Add URL</button>
              <button type="button" class="btn" id="models-service-btn">+ API key service</button>
              <button type="button" class="btn" id="models-login-btn">Sign in</button>
              <button type="button" class="btn" id="models-hub-btn">Model settings…</button>
              <button type="button" class="btn" id="models-logout-btn">Sign out</button>
            </div>
          </div>
          <div class="card">
            <h3>Detected Local Servers (${localServers.length})</h3>
            ${
              localServers.length === 0
                ? '<div style="color:var(--text-muted);">No local Ollama / LM Studio / managed server detected right now.</div>'
                : localServers
                    .map(
                      (srv) =>
                        `<div style="padding:6px 0;border-bottom:1px solid var(--border);"><strong class="mono">${escapeHtml(String(srv['id'] ?? srv['kind'] ?? 'server'))}</strong> — ${escapeHtml(String(srv['baseUrl'] ?? srv['status'] ?? ''))}</div>`,
                    )
                    .join('')
            }
          </div>
          <div class="card">
            <h3>Available Models (${models.length})</h3>
            <table class="data-table">
              <thead><tr><th>Model</th><th>Provider / Source</th><th>Context</th><th>Action</th></tr></thead>
              <tbody>
                ${models
                  .map((m) => {
                    const id = String(m['id'] ?? '');
                    const label = String(m['displayName'] ?? m['label'] ?? id);
                    const active = id === snapshot.model;
                    return `
                      <tr>
                        <td class="mono">${escapeHtml(label)}</td>
                        <td>${escapeHtml(String(m['provider'] ?? m['kind'] ?? ''))}</td>
                        <td class="mono">${m['contextWindow'] ? Number(m['contextWindow']).toLocaleString() : '—'}</td>
                        <td><button type="button" class="btn btn-sm ${active ? 'btn-primary' : ''} select-model-btn" data-model="${escapeHtml(id)}">${active ? 'Active' : 'Use'}</button></td>
                      </tr>
                    `;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    container.querySelector('#models-search-btn')?.addEventListener('click', () => void api.addModel('search'));
    container.querySelector('#models-address-btn')?.addEventListener('click', () => void api.addModel('address'));
    container.querySelector('#models-service-btn')?.addEventListener('click', () => void api.addModel('service'));
    container.querySelector('#models-login-btn')?.addEventListener('click', () => void api.addModel('sign-in'));
    container.querySelector('#models-hub-btn')?.addEventListener('click', () => void api.addModel('hub'));
    container.querySelector('#models-logout-btn')?.addEventListener('click', () => void api.logoutModel());
    for (const btn of container.querySelectorAll<HTMLButtonElement>('.select-model-btn')) {
      btn.addEventListener('click', async () => {
        try {
          await api.setModel(btn.dataset['model'] ?? '');
          onToast('Model switched.');
        } catch (err) {
          onToast(err instanceof Error ? err.message : String(err));
        }
      });
    }
  } catch (error) {
    container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="entry-error" style="padding:14px;border-radius:10px;">${escapeHtml(error instanceof Error ? error.message : String(error))}</div></div></div>`;
  }
};
