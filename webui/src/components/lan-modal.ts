import { api } from '../api.ts';
import { isImeComposingKey } from '../format.ts';
import { escapeHtml } from '../markdown.ts';
import type { ServerInfo } from '../types.ts';

export const openLanModal = async (
  container: HTMLElement,
  onToast: (text: string) => void,
  onInfoChanged?: (info: ServerInfo) => void,
): Promise<void> => {
  let info = await api.serverInfo();
  onInfoChanged?.(info);
  let selectedIdx = 0;

  const close = (): void => {
    document.removeEventListener('keydown', onEscape);
    container.innerHTML = '';
  };

  const onEscape = (ev: KeyboardEvent): void => {
    if (!isImeComposingKey(ev) && ev.key === 'Escape') close();
  };
  document.addEventListener('keydown', onEscape);

  const render = (): void => {
    const qrs = info.lanQrSvgs.length > 0
      ? info.lanQrSvgs
      : info.primaryQrSvg && info.tokenizedLanUrls[0]
        ? [{ url: info.tokenizedLanUrls[0], qrSvg: info.primaryQrSvg }]
        : [];
    const safeIdx = Math.min(selectedIdx, Math.max(0, qrs.length - 1));
    const activeQr = qrs[safeIdx];

    const lanSection = info.lan
      ? activeQr !== undefined
        ? `
          ${
            qrs.length > 1
              ? `<div class="qr-switcher">${qrs
                  .map((item, idx) => {
                    const host = (() => {
                      try {
                        return new URL(item.url).hostname;
                      } catch {
                        return item.url;
                      }
                    })();
                    return `<button type="button" class="btn btn-sm${idx === safeIdx ? ' btn-primary' : ''} qr-select-btn" data-qr-idx="${idx}">${escapeHtml(host)}</button>`;
                  })
                  .join('')}</div>`
              : ''
          }
          <div class="qr-box">${activeQr.qrSvg}</div>
          <div style="font-size:12.5px;color:var(--text-muted);text-align:center;">Scan with iPhone / iPad camera to open this session over LAN.</div>
          <div style="display:flex;gap:8px;align-items:center;">
            <input class="input-field mono" type="text" readonly value="${escapeHtml(activeQr.url)}" />
            <button type="button" class="btn btn-sm copy-url-btn" data-url="${escapeHtml(activeQr.url)}">Copy</button>
          </div>
          ${
            info.lanToggleable
              ? `<div style="display:flex;justify-content:flex-end;"><button type="button" class="btn btn-sm" id="lan-disable-btn">Disable LAN access</button></div>`
              : ''
          }
        `
        : `<div class="entry-notice" style="padding:10px;border-radius:8px;">LAN mode is enabled, but no non-loopback IPv4 interface was detected.</div>`
      : `
        <div class="lan-off-box">
          <div style="font-size:13px;">Currently bound to loopback (<code>127.0.0.1</code>) only. Enable LAN access to generate a QR code for phones and iPads on your Wi‑Fi.</div>
          <div>
            <button type="button" class="btn btn-primary" id="lan-enable-btn">Enable LAN &amp; Show QR</button>
          </div>
        </div>
      `;

    container.innerHTML = `
      <div class="modal-backdrop" id="lan-modal-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" aria-label="Connect & LAN QR">
          <div class="modal-header">
            <h3>Connect &amp; QR Access</h3>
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
    for (const btn of container.querySelectorAll<HTMLButtonElement>('.qr-select-btn')) {
      btn.addEventListener('click', () => {
        selectedIdx = Number(btn.dataset['qrIdx'] ?? '0');
        render();
      });
    }
    container.querySelector('#lan-enable-btn')?.addEventListener('click', () => {
      const btn = container.querySelector('#lan-enable-btn') as HTMLButtonElement | null;
      if (btn !== null) btn.disabled = true;
      void api
        .setLan(true)
        .then((next) => {
          info = next;
          selectedIdx = 0;
          onInfoChanged?.(next);
          render();
          onToast('LAN access enabled.');
        })
        .catch((err) => {
          if (btn !== null) btn.disabled = false;
          onToast(err instanceof Error ? err.message : String(err));
        });
    });
    container.querySelector('#lan-disable-btn')?.addEventListener('click', () => {
      void api
        .setLan(false)
        .then((next) => {
          info = next;
          onInfoChanged?.(next);
          render();
          onToast('LAN access disabled.');
        })
        .catch((err) => onToast(err instanceof Error ? err.message : String(err)));
    });
  };

  render();
};
