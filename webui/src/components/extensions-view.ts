import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';

export const renderExtensionsView = async (
  container: HTMLElement,
  onRunSkill: (skillName: string) => void,
  onToast: (text: string) => void,
): Promise<void> => {
  container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="card">Loading MCP, Skills, and Agents...</div></div></div>`;
  try {
    const data = await api.extensions();
    const mcp = (data['mcp'] ?? []) as Record<string, unknown>[];
    const skillsObj = (data['skills'] ?? {}) as Record<string, unknown>;
    const skills = (skillsObj['skills'] ?? []) as Record<string, unknown>[];
    const agentsObj = (data['agents'] ?? {}) as Record<string, unknown>;
    const agents = (agentsObj['agents'] ?? []) as Record<string, unknown>[];

    container.innerHTML = `
      <div class="panel-scroll">
        <div class="panel-container">
          <h2 style="margin:0;">MCP Servers, Skills &amp; Agents</h2>
          <div class="card">
            <h3>MCP Servers (${mcp.length})</h3>
            ${
              mcp.length === 0
                ? '<div style="color:var(--text-muted);">No MCP servers configured.</div>'
                : `<table class="data-table"><thead><tr><th>Name</th><th>Transport</th><th>Scope</th><th>Auth</th></tr></thead><tbody>${mcp
                    .map(
                      (s) =>
                        `<tr><td class="mono">${escapeHtml(String(s['name'] ?? ''))}</td><td>${escapeHtml(String(s['transport'] ?? ''))}</td><td>${escapeHtml(String(s['scope'] ?? ''))}</td><td>${escapeHtml(String(s['auth'] ?? ''))}</td></tr>`,
                    )
                    .join('')}</tbody></table>`
            }
          </div>
          <div class="card">
            <h3>Skills (${skills.length})</h3>
            ${
              skills.length === 0
                ? '<div style="color:var(--text-muted);">No skills loaded.</div>'
                : `<table class="data-table"><thead><tr><th>Name</th><th>Description</th><th>Action</th></tr></thead><tbody>${skills
                    .map(
                      (sk) =>
                        `<tr><td class="mono">/${escapeHtml(String(sk['name'] ?? ''))}</td><td>${escapeHtml(String(sk['description'] ?? ''))}</td><td><button type="button" class="btn btn-sm use-skill-btn" data-skill="${escapeHtml(String(sk['name'] ?? ''))}">Use</button></td></tr>`,
                    )
                    .join('')}</tbody></table>`
            }
          </div>
          <div class="card">
            <h3>Agents (${agents.length})</h3>
            ${
              agents.length === 0
                ? '<div style="color:var(--text-muted);">No subagents registered.</div>'
                : `<table class="data-table"><thead><tr><th>Name</th><th>Description</th></tr></thead><tbody>${agents
                    .map((a) => `<tr><td class="mono">${escapeHtml(String(a['name'] ?? ''))}</td><td>${escapeHtml(String(a['description'] ?? ''))}</td></tr>`)
                    .join('')}</tbody></table>`
            }
          </div>
        </div>
      </div>
    `;

    for (const btn of container.querySelectorAll<HTMLButtonElement>('.use-skill-btn')) {
      btn.addEventListener('click', () => {
        onRunSkill(btn.dataset['skill'] ?? '');
      });
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    onToast(msg);
    container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="entry-error" style="padding:14px;border-radius:10px;">${escapeHtml(msg)}</div></div></div>`;
  }
};
