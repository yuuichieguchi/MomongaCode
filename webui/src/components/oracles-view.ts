import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';

export const renderOraclesView = async (container: HTMLElement, onToast: (text: string) => void): Promise<void> => {
  container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="card">Loading oracles...</div></div></div>`;
  try {
    const data = await api.oracles();
    const rules = (data['rules'] ?? []) as Record<string, unknown>[];
    container.innerHTML = `
      <div class="panel-scroll">
        <div class="panel-container">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
            <h2 style="margin:0;">/oracle — CodeGraph Oracles</h2>
            <div class="action-row">
              <button type="button" class="btn btn-primary" id="oracle-check-btn">Run Check</button>
              <button type="button" class="btn" id="oracle-evolve-btn">Evolve from Git</button>
            </div>
          </div>
          <div class="grid-cards">
            <div class="card"><div class="stat-label">Active Rules</div><div class="stat-value">${Number(data['activeCount'] ?? 0)}</div></div>
            <div class="card"><div class="stat-label">Candidates</div><div class="stat-value">${Number(data['candidateCount'] ?? 0)}</div></div>
            <div class="card"><div class="stat-label">Demoted</div><div class="stat-value">${Number(data['demotedCount'] ?? 0)}</div></div>
          </div>
          <div id="oracle-feedback"></div>
          <div class="card">
            <h3>Rules (${rules.length})</h3>
            <table class="data-table">
              <thead><tr><th>ID / Kind</th><th>Description</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                ${
                  rules.length === 0
                    ? '<tr><td colspan="4" style="color:var(--text-muted);">No oracle rules stored yet. Click "Evolve from Git" to mine rules.</td></tr>'
                    : rules
                        .map((r) => {
                          const id = String(r['id'] ?? '');
                          const status = String(r['status'] ?? '');
                          return `
                            <tr>
                              <td class="mono">${escapeHtml(id)}<div style="font-size:11px;color:var(--text-muted);">${escapeHtml(String(r['kind'] ?? ''))}</div></td>
                              <td>${escapeHtml(String(r['description'] ?? r['summary'] ?? ''))}</td>
                              <td>${escapeHtml(status)}</td>
                              <td class="action-row">
                                <button type="button" class="btn btn-sm oracle-act" data-id="${escapeHtml(id)}" data-action="${status === 'active' ? 'disable' : 'enable'}">${status === 'active' ? 'Disable' : 'Enable'}</button>
                                <button type="button" class="btn btn-sm btn-danger oracle-act" data-id="${escapeHtml(id)}" data-action="delete">Delete</button>
                              </td>
                            </tr>
                          `;
                        })
                        .join('')
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    const feedback = container.querySelector('#oracle-feedback') as HTMLElement;
    container.querySelector('#oracle-check-btn')?.addEventListener('click', async () => {
      try {
        const res = await api.checkOracles({});
        feedback.innerHTML = `<div class="card">${escapeHtml(String(res['summary'] ?? ''))}</div>`;
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    });
    container.querySelector('#oracle-evolve-btn')?.addEventListener('click', async () => {
      try {
        const res = await api.evolveOracles({});
        onToast(String(res['summary'] ?? 'Oracles evolved.'));
        await renderOraclesView(container, onToast);
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    });
    for (const btn of container.querySelectorAll<HTMLButtonElement>('.oracle-act')) {
      btn.addEventListener('click', async () => {
        try {
          await api.mutateOracle(btn.dataset['id'] ?? '', btn.dataset['action'] ?? 'disable');
          await renderOraclesView(container, onToast);
        } catch (err) {
          onToast(err instanceof Error ? err.message : String(err));
        }
      });
    }
  } catch (error) {
    container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="entry-error" style="padding:14px;border-radius:10px;">${escapeHtml(error instanceof Error ? error.message : String(error))}</div></div></div>`;
  }
};
