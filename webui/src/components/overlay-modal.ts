import { api } from '../api.ts';
import { browserKeyToSpec, isImeComposingKey } from '../format.ts';
import { escapeHtml } from '../markdown.ts';
import type { WebUiOverlayState } from '../types.ts';

let activeCaptureCleanup: (() => void) | undefined;

export const renderOverlayModal = (
  container: HTMLElement,
  overlay: WebUiOverlayState | undefined,
  onToast: (text: string) => void,
): void => {
  activeCaptureCleanup?.();
  activeCaptureCleanup = undefined;
  if (overlay === undefined) {
    container.innerHTML = '';
    return;
  }

  let bodyHtml = '';
  let footerHtml = '';

  if (overlay.kind === 'choose') {
    const linesHtml = overlay.lines.map((line) => `<div style="font-size:13px;color:var(--text-muted);">${escapeHtml(line)}</div>`).join('');
    const filterHtml = overlay.filter
      ? `<input id="overlay-filter" class="input-field" type="search" placeholder="Filter options..." autocomplete="off" />`
      : '';
    const rowsHtml = overlay.rows
      .map((row) =>
        row.separator === true
          ? `<div class="overlay-heading">${escapeHtml(row.label)}</div>`
          : `
            <button type="button" class="overlay-row${row.index === overlay.highlight ? ' highlighted' : ''}" data-index="${row.index}" ${row.disabled ? 'disabled' : ''}>
              <span style="font-weight:500;">${escapeHtml(row.label)}</span>
              ${row.detail ? `<span style="font-size:12px;color:var(--text-muted);">${escapeHtml(row.detail)}</span>` : ''}
            </button>
          `,
      )
      .join('');
    bodyHtml = `${linesHtml}${filterHtml}<div id="overlay-rows" style="display:flex;flex-direction:column;gap:6px;">${rowsHtml}</div>`;
    footerHtml = `
      <div>
        ${overlay.altLabel ? `<label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;"><input id="overlay-alt" type="checkbox" /> ${escapeHtml(overlay.altLabel)}</label>` : ''}
      </div>
      <div class="action-row">
        <button type="button" class="btn" id="overlay-cancel">Cancel</button>
      </div>
    `;
  } else if (overlay.kind === 'text') {
    const linesHtml = overlay.lines.map((line) => `<div style="font-size:13px;color:var(--text-muted);">${escapeHtml(line)}</div>`).join('');
    const inputEl = overlay.structured
      ? `<textarea id="overlay-text" class="input-field mono" rows="6">${escapeHtml(overlay.initial)}</textarea>`
      : `<input id="overlay-text" class="input-field" type="${overlay.hidden ? 'password' : 'text'}" value="${escapeHtml(overlay.initial)}" autocomplete="off" />`;
    bodyHtml = `
      ${linesHtml}
      <form id="overlay-text-form" style="display:flex;flex-direction:column;gap:8px;">
        ${inputEl}
        ${overlay.error ? `<div class="entry-error" style="padding:8px 10px;border-radius:8px;">${escapeHtml(overlay.error)}</div>` : ''}
      </form>
    `;
    footerHtml = `
      <div></div>
      <div class="action-row">
        <button type="button" class="btn" id="overlay-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="overlay-submit">Confirm</button>
      </div>
    `;
  } else if (overlay.kind === 'waiting') {
    const linesHtml = overlay.lines.map((line) => `<div style="font-size:13px;color:var(--text-muted);">${escapeHtml(line)}</div>`).join('');
    bodyHtml = `
      ${linesHtml}
      <div style="display:flex;gap:8px;align-items:center;">
        <input class="input-field mono" type="text" readonly value="${escapeHtml(overlay.url)}" />
        <button type="button" class="btn" id="waiting-copy">Copy</button>
        <a class="btn btn-primary" href="${escapeHtml(overlay.url)}" target="_blank" rel="noopener noreferrer">Open</a>
      </div>
      <div style="font-size:12.5px;color:var(--text-muted);">
        ${overlay.delivered ? 'Authorization received — completing sign-in...' : 'If your browser redirects to a localhost URL on another device, paste the full redirect URL below:'}
      </div>
      <form id="waiting-form" style="display:flex;gap:8px;">
        <input id="waiting-redirect" class="input-field mono" type="text" placeholder="http://127.0.0.1:.../callback?code=..." />
        <button type="submit" class="btn btn-primary">Submit URL</button>
      </form>
    `;
    footerHtml = `
      <div style="font-size:12px;color:var(--text-muted);">State: ${escapeHtml(overlay.state)}</div>
      <button type="button" class="btn" id="overlay-cancel">Cancel</button>
    `;
  } else if (overlay.kind === 'capture') {
    bodyHtml = `
      <div class="capture-box" id="overlay-capture-box" tabindex="0">Press the desired key combination now…</div>
      ${overlay.problem ? `<div style="color:var(--error);font-size:12.5px;">${escapeHtml(overlay.problem)}</div>` : ''}
      <div style="font-size:12px;color:var(--text-muted);">Esc: cancel · Backspace: remove binding</div>
    `;
    footerHtml = `
      <button type="button" class="btn" id="overlay-capture-remove">Remove key</button>
      <button type="button" class="btn" id="overlay-cancel">Cancel</button>
    `;
  } else {
    bodyHtml = `<div style="font-size:13.5px;">${escapeHtml(overlay.line ?? 'Working...')}</div>`;
    footerHtml = overlay.cancellable
      ? `<div></div><button type="button" class="btn" id="overlay-cancel">Cancel</button>`
      : '';
  }

  container.innerHTML = `
    <div class="modal-backdrop" id="overlay-backdrop">
      <div class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-header">
          <h3>${escapeHtml(overlay.title)}</h3>
          ${overlay.kind === 'loading' && !overlay.cancellable ? '' : '<button type="button" class="btn btn-sm" id="overlay-close-x">Close</button>'}
        </div>
        <div class="modal-body">${bodyHtml}</div>
        ${footerHtml ? `<div class="modal-footer">${footerHtml}</div>` : ''}
      </div>
    </div>
  `;

  const cancel = async (): Promise<void> => {
    try {
      await api.resolveOverlay(overlay.id, { cancel: true });
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  };

  container.querySelector('#overlay-cancel')?.addEventListener('click', () => void cancel());
  container.querySelector('#overlay-close-x')?.addEventListener('click', () => void cancel());
  container.querySelector('#overlay-backdrop')?.addEventListener('keydown', (ev) => {
    const kev = ev as KeyboardEvent;
    if (isImeComposingKey(kev)) return;
    if (kev.key === 'Escape') void cancel();
  });

  if (overlay.kind === 'choose') {
    const filterInput = container.querySelector('#overlay-filter') as HTMLInputElement | null;
    const rowsWrap = container.querySelector('#overlay-rows') as HTMLElement;
    const altCheckbox = container.querySelector('#overlay-alt') as HTMLInputElement | null;
    filterInput?.addEventListener('input', () => {
      const q = filterInput.value.trim().toLowerCase();
      for (const el of rowsWrap.querySelectorAll<HTMLButtonElement>('.overlay-row')) {
        const match = q === '' || (el.textContent ?? '').toLowerCase().includes(q);
        el.classList.toggle('hidden', !match);
      }
    });
    rowsWrap.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.overlay-row');
      if (btn === null || btn.disabled) return;
      const idx = Number(btn.dataset['index']);
      void api.resolveOverlay(overlay.id, { index: idx, alt: altCheckbox?.checked === true }).catch((err) => {
        onToast(err instanceof Error ? err.message : String(err));
      });
    });
    filterInput?.focus();
  } else if (overlay.kind === 'text') {
    const form = container.querySelector('#overlay-text-form') as HTMLFormElement;
    const input = container.querySelector('#overlay-text') as HTMLInputElement | HTMLTextAreaElement;
    const submit = async (): Promise<void> => {
      try {
        await api.resolveOverlay(overlay.id, { text: input.value });
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    };
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void submit();
    });
    container.querySelector('#overlay-submit')?.addEventListener('click', () => void submit());
    input.focus();
  } else if (overlay.kind === 'waiting') {
    container.querySelector('#waiting-copy')?.addEventListener('click', async () => {
      await navigator.clipboard?.writeText(overlay.url).catch(() => undefined);
      onToast('Sign-in URL copied.');
    });
    const form = container.querySelector('#waiting-form') as HTMLFormElement;
    const redirectInput = container.querySelector('#waiting-redirect') as HTMLInputElement;
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void api.resolveOverlay(overlay.id, { text: redirectInput.value.trim() }).catch((err) => {
        onToast(err instanceof Error ? err.message : String(err));
      });
    });
  } else if (overlay.kind === 'capture') {
    const captureBox = container.querySelector('#overlay-capture-box') as HTMLElement | null;
    container.querySelector('#overlay-capture-remove')?.addEventListener('click', () => {
      void api.resolveOverlay(overlay.id, { remove: true }).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
    });
    const onCaptureKeyDown = (ev: KeyboardEvent): void => {
      if (isImeComposingKey(ev)) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.key === 'Escape') {
        void cancel();
        return;
      }
      if (ev.key === 'Backspace' && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey) {
        void api.resolveOverlay(overlay.id, { remove: true }).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
        return;
      }
      const spec = browserKeyToSpec(ev);
      if (spec === undefined) return;
      void api.resolveOverlay(overlay.id, { keySpec: spec }).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
    };
    window.addEventListener('keydown', onCaptureKeyDown, true);
    activeCaptureCleanup = () => window.removeEventListener('keydown', onCaptureKeyDown, true);
    captureBox?.focus();
  }
};
