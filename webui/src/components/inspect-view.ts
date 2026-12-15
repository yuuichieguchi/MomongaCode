import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';

const CATEGORY_COLORS = [
  '#7fb2c9',
  '#a0b3f3',
  '#7ec97e',
  '#e0af68',
  '#d2a8ff',
  '#56b6c2',
  '#b9855f',
  '#f47067',
];

export const renderInspectView = async (
  container: HTMLElement,
  onToast: (text: string) => void,
  activeTab = 'overview',
): Promise<void> => {
  container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="card">Loading /inspect snapshot...</div></div></div>`;
  try {
    const snap = await api.inspect();
    const context = (snap['context'] ?? {}) as Record<string, unknown>;
    const usage = (snap['usage'] ?? {}) as Record<string, unknown>;
    const memory = (snap['memory'] ?? {}) as Record<string, unknown>;
    const execution = (snap['execution'] ?? {}) as Record<string, unknown>;
    const diagnostics = (snap['diagnostics'] ?? []) as Record<string, unknown>[];

    const categories = ((context['categories'] ?? []) as Record<string, unknown>[]).filter((c) => Number(c['tokens'] ?? 0) > 0);
    const items = (context['items'] ?? []) as Record<string, unknown>[];
    const cache = (usage['cache'] ?? {}) as Record<string, unknown>;
    const cost = (usage['cost'] ?? {}) as Record<string, unknown>;
    const totals = (usage['totals'] ?? {}) as Record<string, unknown>;
    const requests = (usage['requests'] ?? []) as Record<string, unknown>[];
    const activeMemories = (memory['active'] ?? []) as Record<string, unknown>[];
    const toolCalls = (execution['toolCalls'] ?? []) as Record<string, unknown>[];

    const utilizationPct = context['utilization'] === null || context['utilization'] === undefined ? '—' : `${Math.round(Number(context['utilization']) * 100)}%`;
    const hitPct = cache['hitRatio'] === null || cache['hitRatio'] === undefined ? '—' : `${Math.round(Number(cache['hitRatio']) * 100)}%`;
    const costText = cost['totalUsd'] === null || cost['totalUsd'] === undefined ? '—' : `$${Number(cost['totalUsd']).toFixed(4)}`;

    const segs = categories
      .map((cat, idx) => {
        const share = Math.max(0, Number(cat['share'] ?? 0) * 100);
        const color = CATEGORY_COLORS[idx % CATEGORY_COLORS.length]!;
        return `<div class="meter-seg" style="width:${share.toFixed(2)}%;background:${color};" title="${escapeHtml(String(cat['label'] ?? cat['key']))}: ${Number(cat['tokens'] ?? 0)} tok"></div>`;
      })
      .join('');

    container.innerHTML = `
      <div class="panel-scroll">
        <div class="panel-container">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
            <h2 style="margin:0;">/inspect — Live Context &amp; Cache Inspector</h2>
            <button type="button" class="btn btn-sm" id="inspect-refresh">Refresh</button>
          </div>
          <div class="grid-cards">
            <div class="card"><div class="stat-label">Context Utilization</div><div class="stat-value">${escapeHtml(utilizationPct)}</div></div>
            <div class="card"><div class="stat-label">Prompt Cache Hit Rate</div><div class="stat-value">${escapeHtml(hitPct)}</div></div>
            <div class="card"><div class="stat-label">Input / Output Tokens</div><div class="stat-value">${Number(totals['inputTokens'] ?? 0).toLocaleString()} / ${Number(totals['outputTokens'] ?? 0).toLocaleString()}</div></div>
            <div class="card"><div class="stat-label">Estimated Cost</div><div class="stat-value">${escapeHtml(costText)}</div></div>
          </div>

          <div class="card">
            <h3>Prompt Token Breakdown</h3>
            <div class="meter-track">${segs}</div>
            <table class="data-table">
              <thead><tr><th>Category</th><th>Tokens</th><th>Share</th></tr></thead>
              <tbody>
                ${categories
                  .map(
                    (cat, idx) => `
                      <tr>
                        <td><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${CATEGORY_COLORS[idx % CATEGORY_COLORS.length]};margin-right:6px;"></span>${escapeHtml(String(cat['label'] ?? cat['key']))}</td>
                        <td class="mono">${Number(cat['tokens'] ?? 0).toLocaleString()}</td>
                        <td class="mono">${(Number(cat['share'] ?? 0) * 100).toFixed(1)}%</td>
                      </tr>
                    `,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>

          ${
            diagnostics.length > 0
              ? `
                <div class="card">
                  <h3>Diagnostics</h3>
                  ${diagnostics
                    .map(
                      (d) => `<div style="margin-bottom:8px;"><strong>[${escapeHtml(String(d['severity'] ?? 'info'))}]</strong> ${escapeHtml(String(d['message'] ?? ''))}<div style="font-size:12px;color:var(--text-muted);">${escapeHtml(String(d['suggestedAction'] ?? ''))}</div></div>`,
                    )
                    .join('')}
                </div>
              `
              : ''
          }

          <div class="card" id="inspect-context-items">
            <h3>Context Items (${items.length})</h3>
            <table class="data-table">
              <thead><tr><th>Label</th><th>Tokens</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                ${items
                  .slice(0, 40)
                  .map((item) => {
                    const callId = typeof item['callId'] === 'string' ? item['callId'] : undefined;
                    const excluded = item['excluded'] === true;
                    return `
                      <tr>
                        <td class="mono">${escapeHtml(String(item['label'] ?? item['title'] ?? item['kind'] ?? 'item'))}</td>
                        <td class="mono">${Number(item['tokens'] ?? 0).toLocaleString()}</td>
                        <td>${excluded ? 'excluded' : 'included'}</td>
                        <td>${callId ? `<button type="button" class="btn btn-sm toggle-ctx-btn" data-call-id="${escapeHtml(callId)}" data-excluded="${excluded ? 'false' : 'true'}">${excluded ? 'Include' : 'Exclude'}</button>` : '—'}</td>
                      </tr>
                    `;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>

          <div class="card">
            <h3>Active Memories (${activeMemories.length}) &amp; Retrieval Trace</h3>
            <form id="inspect-mem-search" style="display:flex;gap:8px;margin-bottom:10px;">
              <input id="inspect-mem-q" class="input-field" type="text" placeholder="Dry-run memory retrieval query..." />
              <button type="submit" class="btn btn-sm">Search</button>
            </form>
            <div id="inspect-mem-trace"></div>
            <table class="data-table">
              <thead><tr><th>ID</th><th>Summary</th><th>Tokens</th><th>Controls</th></tr></thead>
              <tbody>
                ${activeMemories
                  .map(
                    (m) => `
                      <tr>
                        <td class="mono">${escapeHtml(String(m['id'] ?? ''))}</td>
                        <td>${escapeHtml(String(m['summary'] ?? m['text'] ?? ''))}</td>
                        <td class="mono">${Number(m['tokens'] ?? 0)}</td>
                        <td class="action-row">
                          <button type="button" class="btn btn-sm mem-ctrl-btn" data-id="${escapeHtml(String(m['id'] ?? ''))}" data-action="${m['pinned'] ? 'unpin' : 'pin'}">${m['pinned'] ? 'Unpin' : 'Pin'}</button>
                          <button type="button" class="btn btn-sm mem-ctrl-btn" data-id="${escapeHtml(String(m['id'] ?? ''))}" data-action="${m['excluded'] ? 'include' : 'exclude'}">${m['excluded'] ? 'Include' : 'Exclude'}</button>
                        </td>
                      </tr>
                    `,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>

          <div class="card">
            <h3>Model Requests (${requests.length}) &amp; Tools (${toolCalls.length})</h3>
            <table class="data-table">
              <thead><tr><th>Step</th><th>Model</th><th>Status</th><th>In / Cached / Out</th><th>Cache Diff</th></tr></thead>
              <tbody>
                ${requests
                  .slice(-20)
                  .map((r) => {
                    const diff = (r['cacheDiff'] ?? {}) as Record<string, unknown>;
                    return `
                      <tr>
                        <td class="mono">${escapeHtml(String(r['step'] ?? ''))}</td>
                        <td class="mono">${escapeHtml(String(r['model'] ?? ''))}</td>
                        <td>${escapeHtml(String(r['status'] ?? ''))}</td>
                        <td class="mono">${Number(r['inputTokens'] ?? 0)} / ${Number(r['cachedInputTokens'] ?? 0)} / ${Number(r['outputTokens'] ?? 0)}</td>
                        <td>${escapeHtml(String(diff['kind'] ?? '—'))}</td>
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

    container.querySelector('#inspect-refresh')?.addEventListener('click', () => void renderInspectView(container, onToast, activeTab));

    for (const btn of container.querySelectorAll<HTMLButtonElement>('.toggle-ctx-btn')) {
      btn.addEventListener('click', async () => {
        try {
          await api.inspectExclude(btn.dataset['callId'] ?? '', btn.dataset['excluded'] === 'true');
          await renderInspectView(container, onToast, activeTab);
        } catch (err) {
          onToast(err instanceof Error ? err.message : String(err));
        }
      });
    }

    for (const btn of container.querySelectorAll<HTMLButtonElement>('.mem-ctrl-btn')) {
      btn.addEventListener('click', async () => {
        try {
          await api.inspectMemoryControl(btn.dataset['id'] ?? '', btn.dataset['action'] ?? 'pin');
          await renderInspectView(container, onToast, activeTab);
        } catch (err) {
          onToast(err instanceof Error ? err.message : String(err));
        }
      });
    }

    const searchForm = container.querySelector('#inspect-mem-search') as HTMLFormElement | null;
    const searchInput = container.querySelector('#inspect-mem-q') as HTMLInputElement | null;
    const traceBox = container.querySelector('#inspect-mem-trace') as HTMLElement | null;
    searchForm?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (!searchInput || !traceBox) return;
      try {
        const res = await api.inspectMemorySearch(searchInput.value);
        const candidates = (res['candidates'] ?? []) as Record<string, unknown>[];
        traceBox.innerHTML = `<div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">Found ${candidates.length} candidates (${Number(res['selectedCount'] ?? 0)} selected)</div>`;
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    });
  } catch (error) {
    container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="entry-error" style="padding:14px;border-radius:10px;">${escapeHtml(error instanceof Error ? error.message : String(error))}</div></div></div>`;
  }
};
