import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';

export const openLanModal = async (container: HTMLElement, onToast: (text: string) => void): Promise<void> => {
  const info = await api.serverInfo();
  const lanSection = info.lan
    ? info.tokenizedLanUrls.length > 0
      ? `
        ${info.primaryQrSvg ? `<div class="qr-box">${info.primaryQrSvg}</div>` : ''}
        <div style="font-size:12.5px;color:var(--text-muted);text-align:center;">Scan with iPhone / iPad camera to open this session on your LAN.</div>
        ${info.tokenizedLanUrls
          .map(
            (url) => `
              <div style="display:flex;gap:8px;align-items:center;">
                <input class="input-field mono" type="text" readonly value="${escapeHtml(url)}" />
                <button type="button" class="btn btn-sm copy-url-btn" data-url="${escapeHtml(url)}">Copy</button>
              </div>
            `,
          )
          .join('')}
      `
      : `<div class="entry-notice" style="padding:10px;border-radius:8px;">LAN mode is enabled, but no non-loopback IPv4 interface was detected.</div>`
    : `<div class="entry-notice" style="padding:10px;border-radius:8px;">Loopback only (<code>127.0.0.1</code>). Start with <code>momonga --webui --lan</code> or run <code>/webui --lan</code> to connect from iPad or mobile.</div>`;

  container.innerHTML = `
    <div class="modal-backdrop" id="lan-modal-backdrop">
      <div class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-header">
          <h3>Connect &amp; LAN Access</h3>
          <button type="button" class="btn btn-sm" id="lan-modal-close">Close</button>
        </div>
        <div class="modal-body">
          <div>
            <div style="font-size:12px;color:var(--text-muted);margin-bottom:4px;">Local URL (${info.clients} client${info.clients === 1 ? '' : 's'} connected)</div>
            <div style="display:flex;gap:8px;align-items:center;">
              <input class="input-field mono" type="text" readonly value="${escapeHtml(info.tokenizedUrl)}" />
              <button type="button" class="btn btn-sm copy-url-btn" data-url="${escapeHtml(info.tokenizedUrl)}">Copy</button>
            </div>
          </div>
          ${lanSection}
        </div>
      </div>
    </div>
  `;

  const close = (): void => {
    container.innerHTML = '';
  };
  container.querySelector('#lan-modal-close')?.addEventListener('click', close);
  container.querySelector('#lan-modal-backdrop')?.addEventListener('click', (ev) => {
    if (ev.target === ev.currentTarget) close();
  });
  for (const btn of container.querySelectorAll<HTMLButtonElement>('.copy-url-btn')) {
    btn.addEventListener('click', async () => {
      const url = btn.dataset['url'] ?? '';
      await navigator.clipboard?.writeText(url).catch(() => undefined);
      onToast('URL copied to clipboard.');
    });
  }
};
