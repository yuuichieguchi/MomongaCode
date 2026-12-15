import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';

export const renderCodeGraphView = async (container: HTMLElement, onToast: (text: string) => void): Promise<void> => {
  container.innerHTML = `
    <div class="panel-scroll">
      <div class="panel-container">
        <div class="card">
          <h3>CodeGraph — AST Symbol &amp; Import Skeleton</h3>
          <form id="cg-form" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
            <input id="cg-focus" class="input-field" style="flex:1;min-width:200px;" type="text" placeholder="Focus paths (comma-separated, optional)" />
            <label style="display:inline-flex;align-items:center;gap:5px;"><input type="checkbox" id="cg-since-head" /> --since-head</label>
            <label style="display:inline-flex;align-items:center;gap:5px;"><input type="checkbox" id="cg-skeleton" checked /> --skeleton</label>
            <label style="display:inline-flex;align-items:center;gap:5px;"><input type="checkbox" id="cg-lsp" /> --lsp</label>
            <button type="submit" class="btn btn-primary">Build Graph</button>
          </form>
        </div>
        <div id="cg-results"></div>
      </div>
    </div>
  `;

  const form = container.querySelector('#cg-form') as HTMLFormElement;
  const focusInput = container.querySelector('#cg-focus') as HTMLInputElement;
  const sinceHeadEl = container.querySelector('#cg-since-head') as HTMLInputElement;
  const skeletonEl = container.querySelector('#cg-skeleton') as HTMLInputElement;
  const lspEl = container.querySelector('#cg-lsp') as HTMLInputElement;
  const resultsEl = container.querySelector('#cg-results') as HTMLElement;

  const run = async (): Promise<void> => {
    resultsEl.innerHTML = '<div class="card">Building CodeGraph...</div>';
    try {
      const focusPaths = focusInput.value
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '');
      const res = await api.codeGraph({
        ...(focusPaths.length > 0 ? { focusPaths } : {}),
        sinceHead: sinceHeadEl.checked,
        includeSkeleton: skeletonEl.checked,
        useLsp: lspEl.checked,
      });
      const modules = (res['modules'] ?? []) as Record<string, unknown>[];
      const delta = res['delta'] as Record<string, unknown> | null;
      const reductionPct = Math.round(Number(res['tokenReductionRatio'] ?? 0) * 100);
      resultsEl.innerHTML = `
        <div class="grid-cards" style="margin-bottom:14px;">
          <div class="card"><div class="stat-label">Scanned Files</div><div class="stat-value">${Number(res['scannedFilesCount'] ?? 0)}</div></div>
          <div class="card"><div class="stat-label">Symbols / Edges</div><div class="stat-value">${Number(res['totalSymbolsCount'] ?? 0)} / ${Number(res['edgesCount'] ?? 0)}</div></div>
          <div class="card"><div class="stat-label">L0 Skeleton Reduction</div><div class="stat-value">${reductionPct}%</div></div>
          <div class="card"><div class="stat-label">Est. Skeleton Tokens</div><div class="stat-value">${Number(res['estimatedSkeletonTokens'] ?? 0).toLocaleString()}</div></div>
        </div>
        ${
          delta
            ? `
              <div class="card" style="margin-bottom:14px;">
                <h3>Delta Since ${escapeHtml(String(delta['baselineLabel'] ?? 'HEAD'))}</h3>
                <div class="mono" style="font-size:12.5px;">
                  Modified: ${((delta['modifiedModules'] ?? []) as string[]).map(escapeHtml).join(', ') || 'none'}<br/>
                  Impacted: ${((delta['impactedModules'] ?? []) as string[]).map(escapeHtml).join(', ') || 'none'}
                </div>
              </div>
            `
            : ''
        }
        <div class="card">
          <h3>Modules (${modules.length})</h3>
          ${modules
            .slice(0, 100)
            .map((mod) => {
              const syms = (mod['symbols'] ?? []) as Record<string, unknown>[];
              const importers = (mod['importers'] ?? []) as string[];
              return `
                <details style="border-bottom:1px solid var(--border);padding:8px 0;">
                  <summary class="mono" style="cursor:pointer;">${escapeHtml(String(mod['path'] ?? ''))} <span style="color:var(--text-muted);">(${syms.length} symbols · ${importers.length} importers)</span></summary>
                  <div style="padding:6px 0 0 14px;font-size:12px;">
                    ${syms.map((s) => `<div class="mono">${escapeHtml(String(s['signature'] ?? s['name'] ?? ''))}</div>`).join('')}
                  </div>
                </details>
              `;
            })
            .join('')}
        </div>
      `;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      onToast(msg);
      resultsEl.innerHTML = `<div class="entry-error" style="padding:12px;border-radius:10px;">${escapeHtml(msg)}</div>`;
    }
  };

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    void run();
  });
  await run();
};
