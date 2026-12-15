import { api } from '../api.ts';
import { isImeComposingKey } from '../format.ts';
import { escapeHtml } from '../markdown.ts';
import type { WebUiTerminalState } from '../types.ts';

export type TerminalController = {
  update(terminal: WebUiTerminalState): void;
};

const SPECIAL_KEYS: readonly { readonly label: string; readonly seq: string }[] = [
  { label: 'Ctrl+C', seq: '\u0003' },
  { label: 'Ctrl+D', seq: '\u0004' },
  { label: 'Esc', seq: '\u001b' },
  { label: 'Tab', seq: '\t' },
  { label: '↑', seq: '\u001b[A' },
  { label: '↓', seq: '\u001b[B' },
  { label: '←', seq: '\u001b[D' },
  { label: '→', seq: '\u001b[C' },
  { label: 'Enter', seq: '\r' },
];

export const mountTerminalView = (
  container: HTMLElement,
  initial: WebUiTerminalState,
  onToast: (text: string) => void,
): TerminalController => {
  container.innerHTML = `
    <div class="panel-scroll">
      <div class="panel-container">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
          <h2 style="margin:0;">/terminal — Integrated Shell</h2>
          <div class="action-row">
            <button type="button" class="btn btn-primary" id="term-open-btn">Open Terminal</button>
            <button type="button" class="btn btn-danger" id="term-close-btn">Close Terminal</button>
          </div>
        </div>
        <div id="term-notice"></div>
        <pre id="term-screen" class="terminal-screen mono" tabindex="0"></pre>
        <div class="terminal-keys-bar">
          ${SPECIAL_KEYS.map((k, idx) => `<button type="button" class="btn btn-sm term-seq-btn" data-seq-idx="${idx}">${escapeHtml(k.label)}</button>`).join('')}
        </div>
        <form id="term-line-form" style="display:flex;gap:8px;">
          <input id="term-line-input" class="input-field mono" type="text" placeholder="Type command / line for mobile keyboards and press Send..." autocomplete="off" />
          <button type="submit" class="btn btn-primary">Send</button>
        </form>
      </div>
    </div>
  `;

  const screenEl = container.querySelector('#term-screen') as HTMLElement;
  const noticeEl = container.querySelector('#term-notice') as HTMLElement;
  const openBtn = container.querySelector('#term-open-btn') as HTMLButtonElement;
  const closeBtn = container.querySelector('#term-close-btn') as HTMLButtonElement;
  const lineForm = container.querySelector('#term-line-form') as HTMLFormElement;
  const lineInput = container.querySelector('#term-line-input') as HTMLInputElement;

  const sendData = (data: string): void => {
    void api.terminalInput(data).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
  };

  openBtn.addEventListener('click', () => {
    void api.openTerminal().then(update).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
  });
  closeBtn.addEventListener('click', () => {
    void api.closeTerminal().then(update).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
  });

  for (const btn of container.querySelectorAll<HTMLButtonElement>('.term-seq-btn')) {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset['seqIdx']);
      const spec = SPECIAL_KEYS[idx];
      if (spec !== undefined) sendData(spec.seq);
    });
  }

  lineForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    sendData(`${lineInput.value}\r`);
    lineInput.value = '';
  });

  screenEl.addEventListener('keydown', (ev) => {
    if (ev.metaKey || isImeComposingKey(ev)) return;
    ev.preventDefault();
    if (ev.ctrlKey && ev.key.length === 1) {
      const code = ev.key.toUpperCase().charCodeAt(0) - 64;
      if (code >= 1 && code <= 26) sendData(String.fromCharCode(code));
      return;
    }
    if (ev.key === 'Enter') sendData('\r');
    else if (ev.key === 'Backspace') sendData('\u007f');
    else if (ev.key === 'Tab') sendData('\t');
    else if (ev.key === 'Escape') sendData('\u001b');
    else if (ev.key === 'ArrowUp') sendData('\u001b[A');
    else if (ev.key === 'ArrowDown') sendData('\u001b[B');
    else if (ev.key === 'ArrowRight') sendData('\u001b[C');
    else if (ev.key === 'ArrowLeft') sendData('\u001b[D');
    else if (ev.key.length === 1) sendData(ev.key);
  });

  const update = (terminal: WebUiTerminalState): void => {
    openBtn.classList.toggle('hidden', terminal.open);
    closeBtn.classList.toggle('hidden', !terminal.open);
    noticeEl.innerHTML = terminal.notices ? `<div class="entry-notice warning" style="padding:8px 12px;border-radius:8px;">${escapeHtml(terminal.notices)}</div>` : '';
    screenEl.textContent = terminal.open ? terminal.lines.join('\n') : '(Terminal is closed. Click "Open Terminal" to start an interactive shell.)';
  };

  update(initial);
  return { update };
};
