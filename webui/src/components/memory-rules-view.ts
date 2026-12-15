import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';

export const renderMemoryRulesView = async (container: HTMLElement, onToast: (text: string) => void): Promise<void> => {
  container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="card">Loading memories &amp; rules...</div></div></div>`;
  try {
    const data = await api.memories();
    const memories = data.memories;
    const rules = data.rules;
    container.innerHTML = `
      <div class="panel-scroll">
        <div class="panel-container">
          <h2 style="margin:0;">/memory &amp; /rule — Repository Memory &amp; Governance</h2>
          <div class="card">
            <h3>Governing Rules (${rules.length})</h3>
            <form id="rule-add-form" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
              <select id="rule-kind" class="pill-select">
                <option value="constraint">constraint</option>
                <option value="preference">preference</option>
                <option value="commitment">commitment</option>
                <option value="role">role</option>
              </select>
              <input id="rule-text" class="input-field" style="flex:1;min-width:220px;" type="text" placeholder="Add a governing rule..." required />
              <button type="submit" class="btn btn-primary">Add Rule</button>
            </form>
            <table class="data-table">
              <thead><tr><th>Kind</th><th>Rule</th><th>Action</th></tr></thead>
              <tbody>
                ${
                  rules.length === 0
                    ? '<tr><td colspan="3" style="color:var(--text-muted);">No governing rules active.</td></tr>'
                    : rules
                        .map(
                          (r) => `
                            <tr>
                              <td class="mono">${escapeHtml(String(r['kind'] ?? ''))}</td>
                              <td>${escapeHtml(String(r['text'] ?? ''))}</td>
                              <td><button type="button" class="btn btn-sm btn-danger retire-rule-btn" data-id="${escapeHtml(String(r['id'] ?? ''))}">Retire</button></td>
                            </tr>
                          `,
                        )
                        .join('')
                }
              </tbody>
            </table>
          </div>

          <div class="card">
            <h3>Memories (${memories.length})</h3>
            <table class="data-table">
              <thead><tr><th>ID / Kind</th><th>Content</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                ${
                  memories.length === 0
                    ? '<tr><td colspan="4" style="color:var(--text-muted);">No memories stored.</td></tr>'
                    : memories
                        .map((m) => {
                          const id = String(m['id'] ?? '');
                          const state = String(m['state'] ?? m['status'] ?? '');
                          return `
                            <tr>
                              <td class="mono">${escapeHtml(id)}<div style="font-size:11px;color:var(--text-muted);">${escapeHtml(String(m['kind'] ?? ''))}</div></td>
                              <td>${escapeHtml(String(m['text'] ?? ''))}</td>
                              <td>${escapeHtml(state)}</td>
                              <td class="action-row">
                                <button type="button" class="btn btn-sm mem-act-btn" data-id="${escapeHtml(id)}" data-action="accept">Accept</button>
                                <button type="button" class="btn btn-sm mem-act-btn" data-id="${escapeHtml(id)}" data-action="reject">Reject</button>
                                <button type="button" class="btn btn-sm mem-act-btn" data-id="${escapeHtml(id)}" data-action="restore">Restore</button>
                                <button type="button" class="btn btn-sm btn-danger mem-act-btn" data-id="${escapeHtml(id)}" data-action="delete">Delete</button>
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

    container.querySelector('#rule-add-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const kind = (container.querySelector('#rule-kind') as HTMLSelectElement).value;
      const text = (container.querySelector('#rule-text') as HTMLInputElement).value.trim();
      if (text === '') return;
      try {
        await api.addRule({ kind, target: 'all', text, scope: { level: 'user' } });
        onToast('Rule added.');
        await renderMemoryRulesView(container, onToast);
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    });

    for (const btn of container.querySelectorAll<HTMLButtonElement>('.retire-rule-btn')) {
      btn.addEventListener('click', async () => {
        try {
          await api.retireRule(btn.dataset['id'] ?? '');
          onToast('Rule retired.');
          await renderMemoryRulesView(container, onToast);
        } catch (err) {
          onToast(err instanceof Error ? err.message : String(err));
        }
      });
    }

    for (const btn of container.querySelectorAll<HTMLButtonElement>('.mem-act-btn')) {
      btn.addEventListener('click', async () => {
        try {
          await api.mutateMemory(btn.dataset['id'] ?? '', btn.dataset['action'] ?? 'accept');
          await renderMemoryRulesView(container, onToast);
        } catch (err) {
          onToast(err instanceof Error ? err.message : String(err));
        }
      });
    }
  } catch (error) {
    container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="entry-error" style="padding:14px;border-radius:10px;">${escapeHtml(error instanceof Error ? error.message : String(error))}</div></div></div>`;
  }
};
