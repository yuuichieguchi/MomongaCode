import { api } from '../api.ts';
import {
  TAIL_WAG_FRAMES,
  TAIL_WAG_INTERVAL_MS,
  filterSlashCompletions,
  formatStatusMetrics,
  formatThoughtHeader,
  formatTokensCompact,
  isImeComposingKey,
  renderMomongaFigureHtml,
} from '../format.ts';
import { escapeHtml, renderDiffHtml, renderMarkdownSafe } from '../markdown.ts';
import type { PendingElicitation, TranscriptEntry, WebUiSnapshot, WebUiUserQuestion } from '../types.ts';

type PendingImage = { readonly name: string; readonly mediaType: string; readonly data: string; readonly previewUrl: string };

const statusBadge = (status: string): string => {
  if (status === 'completed') return '<span class="badge badge-completed">completed</span>';
  if (status === 'failed') return '<span class="badge badge-failed">failed</span>';
  if (status === 'awaiting_approval') return '<span class="badge badge-awaiting">awaiting approval</span>';
  return `<span class="badge badge-running">${escapeHtml(status)}</span>`;
};

const renderEntry = (id: number, entry: TranscriptEntry, loadedToolOutputs: Map<string, string>): string => {
  switch (entry.kind) {
    case 'user':
      return `
        <div class="entry entry-user" data-entry-id="${id}">
          <div class="entry-user-text">${escapeHtml(entry.text)}</div>
          ${entry.attachments && entry.attachments.length > 0 ? `<div style="margin-top:6px;font-size:11.5px;color:var(--text-muted);">${entry.attachments.map(escapeHtml).join(' · ')}</div>` : ''}
        </div>
      `;
    case 'assistant':
      return `
        <div class="entry entry-assistant" data-entry-id="${id}">
          <div class="assistant-entry-head">
            <button type="button" class="btn btn-sm copy-answer-btn" data-copy-entry-id="${id}" title="Copy response">Copy</button>
          </div>
          <div class="md-body">${renderMarkdownSafe(entry.text)}</div>
        </div>
      `;
    case 'thought': {
      const header = formatThoughtHeader(entry.startedAt, entry.endedAt);
      const isThinking = entry.endedAt === undefined;
      const openAttr = isThinking || entry.expanded ? 'open' : '';
      return `
        <details class="entry entry-thought${isThinking ? ' thinking' : ''}" data-entry-id="${id}" ${openAttr}>
          <summary data-thought-id="${escapeHtml(entry.itemId)}">
            <span class="thought-chevron">▸</span>
            <span class="thought-label">${escapeHtml(header)}</span>
          </summary>
          <pre>${escapeHtml(entry.text)}</pre>
        </details>
      `;
    }
    case 'tool': {
      const extraText = entry.stored ? loadedToolOutputs.get(`${entry.stored.runId}:${entry.stored.callId}`) : undefined;
      const shownOutput = extraText ?? entry.output;
      const hasMore = entry.stored !== undefined && ((entry.tail?.hidden ?? 0) > 0 || extraText !== undefined);
      return `
        <div class="entry entry-tool" data-entry-id="${id}">
          <div class="tool-header">
            <span class="tool-title mono">${escapeHtml(entry.title)}</span>
            ${statusBadge(entry.status)}
          </div>
          <div class="tool-body">
            ${entry.denial ? `<div style="color:var(--error);margin-top:4px;">Denied: ${escapeHtml(entry.denial.reason)}</div>` : ''}
            ${entry.diff ? renderDiffHtml(entry.diff) : ''}
            ${shownOutput !== undefined && shownOutput !== '' ? `<pre class="tool-output">${escapeHtml(shownOutput)}</pre>` : ''}
            ${hasMore && entry.stored ? `<button type="button" class="btn btn-sm load-more-tool" style="margin-top:6px;" data-run-id="${escapeHtml(entry.stored.runId)}" data-call-id="${escapeHtml(entry.stored.callId)}">Load full output</button>` : ''}
          </div>
        </div>
      `;
    }
    case 'plan':
      return `
        <div class="entry entry-plan" data-entry-id="${id}">
          <div style="font-weight:600;margin-bottom:6px;">Plan</div>
          ${entry.entries
            .map(
              (item) =>
                `<div class="plan-item"><span>${item.status === 'completed' ? '✓' : item.status === 'in_progress' ? '▶' : '○'}</span><span>${escapeHtml(item.content)}</span></div>`,
            )
            .join('')}
        </div>
      `;
    case 'notice':
      return `<div class="entry entry-notice ${escapeHtml(entry.level)}" data-entry-id="${id}">${escapeHtml(entry.text)}</div>`;
    case 'error':
      return `<div class="entry entry-error" data-entry-id="${id}">${escapeHtml(entry.text)}</div>`;
    case 'info':
      return `<div class="entry entry-info mono" data-entry-id="${id}">${escapeHtml(entry.text)}</div>`;
    case 'wait':
      return entry.retired ? '' : `<div class="entry entry-notice" data-entry-id="${id}">${escapeHtml(entry.text)}</div>`;
  }
};

type QuestionUiState = {
  readonly inputId: string;
  step: number;
  selected: Record<string, string[]>;
  otherChecked: Record<string, boolean>;
  otherText: Record<string, string>;
};

const renderQuestionCard = (qState: QuestionUiState, questions: readonly WebUiUserQuestion[]): string => {
  const safeStep = Math.min(qState.step, questions.length - 1);
  const q = questions[safeStep];
  if (q === undefined) return '';
  const chosen = qState.selected[q.key] ?? [];
  const otherOn = qState.otherChecked[q.key] === true;
  const custom = qState.otherText[q.key] ?? '';
  const inputType = q.multiSelect ? 'checkbox' : 'radio';
  return `
    <div class="action-card question-card" id="user-question-card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <strong>${escapeHtml(q.question)}</strong>
        ${questions.length > 1 ? `<span class="badge">${safeStep + 1} / ${questions.length}</span>` : ''}
      </div>
      <div class="question-options">
        ${q.options
          .map((opt) => {
            const checked = !otherOn || q.multiSelect ? chosen.includes(opt.label) : false;
            return `
              <label class="question-option">
                <input type="${inputType}" name="uq-choice" value="${escapeHtml(opt.label)}" ${checked ? 'checked' : ''} />
                <span>
                  <span style="font-weight:500;">${escapeHtml(opt.label)}</span>
                  ${opt.description ? `<span style="display:block;font-size:12px;color:var(--text-muted);">${escapeHtml(opt.description)}</span>` : ''}
                </span>
              </label>
            `;
          })
          .join('')}
        <label class="question-option">
          <input type="${inputType}" name="uq-choice" value="__OTHER__" ${otherOn ? 'checked' : ''} />
          <span style="font-weight:500;">Other</span>
        </label>
        ${
          otherOn
            ? `<input id="question-other-input" class="input-field" type="text" value="${escapeHtml(custom)}" placeholder="Type your answer..." autocomplete="off" />`
            : ''
        }
      </div>
      <div class="action-row" style="justify-content:space-between;">
        <div>
          ${safeStep > 0 ? '<button type="button" class="btn btn-sm" id="uq-back">Back</button>' : ''}
          <button type="button" class="btn btn-sm" id="uq-cancel">Cancel</button>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="uq-next">${safeStep + 1 < questions.length ? 'Next →' : 'Submit'}</button>
      </div>
    </div>
  `;
};

const renderElicitationCard = (elicitation: PendingElicitation): string => `
  <div class="action-card">
    <div style="font-weight:600;">${escapeHtml(elicitation.title)}</div>
    <form id="elicitation-form" style="display:flex;flex-direction:column;gap:8px;">
      ${elicitation.requests
        .map((field) => {
          if (field.url !== undefined) {
            return `<div><a href="${escapeHtml(field.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(field.url)}</a></div>`;
          }
          if (field.options && field.options.length > 0) {
            return `
              <label style="display:flex;flex-direction:column;gap:4px;">
                <span>${escapeHtml(field.label)}${field.required ? ' *' : ''}</span>
                <select class="select-field" name="${escapeHtml(field.key)}">
                  ${field.options.map((opt) => `<option value="${escapeHtml(opt.value)}">${escapeHtml(opt.label)}</option>`).join('')}
                </select>
              </label>
            `;
          }
          return `
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>${escapeHtml(field.label)}${field.required ? ' *' : ''}</span>
              <input class="input-field" name="${escapeHtml(field.key)}" type="text" ${field.required ? 'required' : ''} />
            </label>
          `;
        })
        .join('')}
      <div class="action-row">
        <button type="submit" class="btn btn-primary" data-action="accept">Accept</button>
        <button type="button" class="btn" id="elicit-decline">Decline</button>
        <button type="button" class="btn" id="elicit-cancel">Cancel</button>
      </div>
    </form>
  </div>
`;

export type ChatController = {
  update(snapshot: WebUiSnapshot): void;
  setDraftText(text: string): void;
  destroy(): void;
};

const PLUS_ICON_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M8 3.5v9M3.5 8h9"/></svg>`;
const SEND_ICON_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M8 12.5V3.5M4 7l4-4 4 4"/></svg>`;
const STOP_ICON_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><rect x="3.5" y="3.5" width="9" height="9" rx="1.8"/></svg>`;

export const mountChatView = (container: HTMLElement, onToast: (text: string) => void): ChatController => {
  container.innerHTML = `
    <div class="chat-wrap">
      <div class="transcript-scroll" id="transcript-scroll">
        <div class="transcript-inner" id="transcript-inner"></div>
      </div>
      <div class="composer-area">
        <div class="composer-inner">
          <div class="autocomplete-popover hidden" id="autocomplete-popover"></div>
          <div class="composer-plus-menu hidden" id="composer-plus-menu" role="menu">
            <button type="button" class="dropdown-item" data-plus-action="image">Attach image…</button>
            <button type="button" class="dropdown-item" data-plus-action="mention">Reference file (@)</button>
            <button type="button" class="dropdown-item" data-plus-action="slash">Slash command (/)</button>
          </div>
          <div class="inbox-strip hidden" id="inbox-strip"></div>
          <div class="attachment-strip hidden" id="attachment-strip"></div>
          <div class="composer-box">
            <input type="file" id="image-file-input" accept="image/png,image/jpeg,image/webp,image/gif" multiple class="hidden" />
            <button type="button" class="icon-btn composer-plus-btn" id="composer-plus-btn" title="Attach or insert" aria-label="Attach or insert" aria-haspopup="menu" aria-expanded="false">${PLUS_ICON_SVG}</button>
            <textarea id="composer-input" class="composer-input" rows="1" placeholder="Ask MomongaCode, /command, @file, or !shell..."></textarea>
            <select class="pill-select composer-delivery-select hidden" id="delivery-select" title="Message delivery while busy">
              <option value="steer">Steer</option>
              <option value="queue">Queue</option>
            </select>
            <button type="button" class="icon-btn stop-run-btn hidden" id="stop-run-btn" title="Stop run" aria-label="Stop run">${STOP_ICON_SVG}</button>
            <button type="button" class="icon-btn send-btn" id="send-btn" title="Send message" aria-label="Send message">${SEND_ICON_SVG}</button>
          </div>
          <div class="status-strip" id="status-strip"></div>
        </div>
      </div>
    </div>
  `;

  const scrollEl = container.querySelector('#transcript-scroll') as HTMLElement;
  const innerEl = container.querySelector('#transcript-inner') as HTMLElement;
  const statusStrip = container.querySelector('#status-strip') as HTMLElement;
  const inboxStrip = container.querySelector('#inbox-strip') as HTMLElement;
  const attachStrip = container.querySelector('#attachment-strip') as HTMLElement;
  const popoverEl = container.querySelector('#autocomplete-popover') as HTMLElement;
  const fileInput = container.querySelector('#image-file-input') as HTMLInputElement;
  const plusBtn = container.querySelector('#composer-plus-btn') as HTMLButtonElement;
  const plusMenu = container.querySelector('#composer-plus-menu') as HTMLElement;
  const textarea = container.querySelector('#composer-input') as HTMLTextAreaElement;
  const deliverySelect = container.querySelector('#delivery-select') as HTMLSelectElement;
  const stopBtn = container.querySelector('#stop-run-btn') as HTMLButtonElement;
  const sendBtn = container.querySelector('#send-btn') as HTMLButtonElement;

  let currentSnapshot: WebUiSnapshot | undefined;
  let pendingImages: PendingImage[] = [];
  let cachedFiles: string[] | undefined;
  let autocompleteItems: { label: string; detail: string; fill: string }[] = [];
  let autocompleteIdx = 0;
  let promptHistory: string[] = [];
  let historyCursor = -1;
  let savedDraft = '';
  let wagTimer: number | undefined;
  let tailSwung = false;
  let initialWagStarted = false;
  let destroyed = false;
  let questionUi: QuestionUiState | undefined;
  const assistantTexts = new Map<number, string>();
  const loadedToolOutputs = new Map<string, string>();
  const toolOffsets = new Map<string, number>();

  void api
    .history()
    .then((res) => {
      promptHistory = res.history;
    })
    .catch(() => undefined);

  const prefersReducedMotion = (): boolean =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const stopWag = (): void => {
    if (wagTimer !== undefined) {
      window.clearTimeout(wagTimer);
      wagTimer = undefined;
    }
    tailSwung = false;
  };

  const applyTailToDom = (): void => {
    const artEl = innerEl.querySelector('#hero-momonga-art');
    if (artEl !== null) artEl.innerHTML = renderMomongaFigureHtml(tailSwung);
  };

  const startWag = (): void => {
    if (destroyed || prefersReducedMotion()) return;
    stopWag();
    let frame = 1;
    const step = (): void => {
      if (destroyed) return;
      wagTimer = window.setTimeout(() => {
        if (destroyed) return;
        tailSwung = frame % 2 === 1;
        applyTailToDom();
        if (frame < TAIL_WAG_FRAMES) {
          frame += 1;
          step();
        } else {
          wagTimer = undefined;
          tailSwung = false;
          applyTailToDom();
        }
      }, TAIL_WAG_INTERVAL_MS);
    };
    step();
  };

  const closePlusMenu = (): void => {
    plusMenu.classList.add('hidden');
    plusBtn.setAttribute('aria-expanded', 'false');
  };

  const onDocPointerDown = (ev: Event): void => {
    const target = ev.target as Node | null;
    if (target !== null && (plusMenu.contains(target) || plusBtn.contains(target))) return;
    closePlusMenu();
  };
  document.addEventListener('pointerdown', onDocPointerDown);

  plusBtn.addEventListener('click', () => {
    const opening = plusMenu.classList.contains('hidden');
    plusMenu.classList.toggle('hidden', !opening);
    plusBtn.setAttribute('aria-expanded', String(opening));
  });

  plusMenu.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-plus-action]');
    if (btn === null) return;
    const action = btn.dataset['plusAction'];
    closePlusMenu();
    if (action === 'image') {
      fileInput.click();
    } else if (action === 'mention') {
      const prefix = textarea.value === '' || /\s$/.test(textarea.value) ? '' : ' ';
      textarea.value = `${textarea.value}${prefix}@`;
      textarea.focus();
      void updateAutocomplete();
    } else if (action === 'slash') {
      textarea.value = '/';
      textarea.focus();
      void updateAutocomplete();
    }
  });

  const renderAttachments = (): void => {
    if (pendingImages.length === 0) {
      attachStrip.classList.add('hidden');
      attachStrip.innerHTML = '';
      return;
    }
    attachStrip.classList.remove('hidden');
    attachStrip.innerHTML = pendingImages
      .map(
        (img, index) => `
          <div class="attachment-chip">
            <img class="attachment-thumb" src="${img.previewUrl}" alt="" />
            <span>${escapeHtml(img.name)}</span>
            <button type="button" class="btn btn-sm remove-img-btn" data-idx="${index}">x</button>
          </div>
        `,
      )
      .join('');
  };

  attachStrip.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.remove-img-btn');
    if (btn === null) return;
    const idx = Number(btn.dataset['idx']);
    pendingImages = pendingImages.filter((_, i) => i !== idx);
    renderAttachments();
  });

  const addImageFiles = async (files: FileList | File[]): Promise<void> => {
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const comma = dataUrl.indexOf(',');
      if (comma < 0) continue;
      pendingImages.push({
        name: file.name || 'image.png',
        mediaType: file.type,
        data: dataUrl.slice(comma + 1),
        previewUrl: dataUrl,
      });
    }
    renderAttachments();
  };

  fileInput.addEventListener('change', () => {
    if (fileInput.files) void addImageFiles(fileInput.files);
    fileInput.value = '';
  });
  textarea.addEventListener('paste', (ev) => {
    const files = ev.clipboardData?.files;
    if (files && files.length > 0) void addImageFiles(files);
  });

  const renderPopover = (): void => {
    if (autocompleteItems.length === 0) {
      popoverEl.classList.add('hidden');
      popoverEl.innerHTML = '';
      return;
    }
    popoverEl.classList.remove('hidden');
    popoverEl.innerHTML = autocompleteItems
      .map(
        (item, idx) => `
          <button type="button" class="autocomplete-item${idx === autocompleteIdx ? ' active' : ''}" data-fill="${escapeHtml(item.fill)}">
            <span class="mono">${escapeHtml(item.label)}</span>
            <span style="color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(item.detail)}</span>
          </button>
        `,
      )
      .join('');
  };

  popoverEl.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.autocomplete-item');
    if (btn === null) return;
    textarea.value = btn.dataset['fill'] ?? '';
    autocompleteItems = [];
    renderPopover();
    textarea.focus();
  });

  const updateAutocomplete = async (): Promise<void> => {
    const val = textarea.value;
    if (val.startsWith('/') && !val.includes('\n')) {
      autocompleteItems = filterSlashCompletions(currentSnapshot?.slashCommands ?? [], val);
      autocompleteIdx = 0;
      renderPopover();
      return;
    }
    const mention = /(?:^|\s)@([^\s@]*)$/.exec(val.slice(0, textarea.selectionStart ?? val.length));
    if (mention !== null) {
      if (cachedFiles === undefined) {
        cachedFiles = await api.files().then((r) => r.files).catch(() => []);
      }
      const query = (mention[1] ?? '').toLowerCase();
      const prefixEnd = (textarea.selectionStart ?? val.length) - (mention[1]?.length ?? 0);
      autocompleteItems = cachedFiles
        .filter((file) => file.toLowerCase().includes(query))
        .slice(0, 10)
        .map((file) => ({
          label: `@${file}`,
          detail: 'file',
          fill: `${val.slice(0, prefixEnd)}${file} `,
        }));
      autocompleteIdx = 0;
      renderPopover();
      return;
    }
    autocompleteItems = [];
    renderPopover();
  };

  const submit = async (): Promise<void> => {
    closePlusMenu();
    const raw = textarea.value;
    const trimmed = raw.trim();
    if (trimmed === '' && pendingImages.length === 0) return;
    autocompleteItems = [];
    renderPopover();
    if (trimmed !== '' && promptHistory[promptHistory.length - 1] !== trimmed) {
      promptHistory.push(trimmed);
    }
    historyCursor = -1;
    savedDraft = '';
    const images = pendingImages.map(({ mediaType, data }) => ({ mediaType, data }));
    textarea.value = '';
    textarea.style.height = 'auto';
    pendingImages = [];
    renderAttachments();

    try {
      if (trimmed.startsWith('/')) {
        await api.slash(trimmed);
      } else if (trimmed.startsWith('!!') && trimmed.length > 2) {
        await api.runShell(trimmed.slice(2).trim(), false);
      } else if (trimmed.startsWith('!') && trimmed.length > 1) {
        await api.runShell(trimmed.slice(1).trim(), true);
      } else {
        const delivery = currentSnapshot?.busy === true ? (deliverySelect.value === 'queue' ? 'queue' : 'steer') : undefined;
        await api.prompt(raw, images.length > 0 ? images : undefined, delivery);
      }
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error));
    }
  };

  sendBtn.addEventListener('click', () => void submit());
  stopBtn.addEventListener('click', () => {
    const stopPromise = currentSnapshot?.shellRunning ? api.stopShell() : api.cancel();
    void stopPromise.catch((err) => onToast(err instanceof Error ? err.message : String(err)));
  });
  inboxStrip.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.inbox-withdraw-btn');
    if (btn === null) return;
    const id = btn.dataset['inboxId'] ?? '';
    if (id === '') return;
    void api.withdrawInbox(id).then(update).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
  });

  let imeComposing = false;
  let imeJustEnded = false;
  let imeJustEndedTimer: number | undefined;

  textarea.addEventListener('compositionstart', () => {
    imeComposing = true;
    imeJustEnded = false;
    if (imeJustEndedTimer !== undefined) {
      window.clearTimeout(imeJustEndedTimer);
      imeJustEndedTimer = undefined;
    }
  });

  textarea.addEventListener('compositionend', () => {
    imeComposing = false;
    imeJustEnded = true;
    if (imeJustEndedTimer !== undefined) window.clearTimeout(imeJustEndedTimer);
    imeJustEndedTimer = window.setTimeout(() => {
      imeJustEnded = false;
      imeJustEndedTimer = undefined;
    }, 0);
  });

  textarea.addEventListener('input', () => {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(180, textarea.scrollHeight)}px`;
    void updateAutocomplete();
  });

  textarea.addEventListener('keydown', (ev) => {
    if (isImeComposingKey(ev, imeComposing, imeJustEnded)) return;
    if (autocompleteItems.length > 0) {
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        autocompleteIdx = (autocompleteIdx + 1) % autocompleteItems.length;
        renderPopover();
        return;
      }
      if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        autocompleteIdx = (autocompleteIdx - 1 + autocompleteItems.length) % autocompleteItems.length;
        renderPopover();
        return;
      }
      if (ev.key === 'Tab' || (ev.key === 'Enter' && !ev.shiftKey)) {
        ev.preventDefault();
        textarea.value = autocompleteItems[autocompleteIdx]?.fill ?? textarea.value;
        autocompleteItems = [];
        renderPopover();
        return;
      }
      if (ev.key === 'Escape') {
        autocompleteItems = [];
        renderPopover();
        return;
      }
    }
    if (ev.key === 'ArrowUp' && promptHistory.length > 0 && !textarea.value.slice(0, textarea.selectionStart ?? 0).includes('\n')) {
      ev.preventDefault();
      if (historyCursor === -1) {
        savedDraft = textarea.value;
        historyCursor = promptHistory.length - 1;
      } else if (historyCursor > 0) {
        historyCursor -= 1;
      }
      textarea.value = promptHistory[historyCursor] ?? '';
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.min(180, textarea.scrollHeight)}px`;
      textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
      return;
    }
    if (ev.key === 'ArrowDown' && historyCursor !== -1 && !textarea.value.slice(textarea.selectionEnd ?? textarea.value.length).includes('\n')) {
      ev.preventDefault();
      if (historyCursor < promptHistory.length - 1) {
        historyCursor += 1;
        textarea.value = promptHistory[historyCursor] ?? '';
      } else {
        historyCursor = -1;
        textarea.value = savedDraft;
      }
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.min(180, textarea.scrollHeight)}px`;
      textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
      return;
    }
    if (ev.key === 'Escape') {
      closePlusMenu();
      return;
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      void submit();
    }
  });

  innerEl.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement;
    if (target.closest('#hero-momonga-art') !== null) {
      startWag();
      return;
    }
    if (target.closest('#back-to-main-btn') !== null) {
      void api.selectAgent(null).then(update).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
      return;
    }
    if (target.closest('[data-review-trust]') !== null) {
      void api.reviewTrustItems().catch((err) => onToast(err instanceof Error ? err.message : String(err)));
      return;
    }
    const peerBtn = target.closest<HTMLButtonElement>('[data-peer-decision]');
    if (peerBtn !== null) {
      const id = peerBtn.dataset['peerId'] ?? '';
      const decision = peerBtn.dataset['peerDecision'] as 'allow' | 'deny';
      if (id) void api.resolvePeerMessage(id, decision).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
      return;
    }
    const copyAnswerBtn = target.closest<HTMLButtonElement>('.copy-answer-btn');
    if (copyAnswerBtn !== null) {
      const entryId = Number(copyAnswerBtn.dataset['copyEntryId']);
      const raw = assistantTexts.get(entryId) ?? '';
      if (raw !== '') {
        void navigator.clipboard?.writeText(raw).then(() => {
          copyAnswerBtn.textContent = 'Copied';
          onToast('Answer copied.');
        });
      }
      return;
    }
    const copyBtn = target.closest<HTMLButtonElement>('.copy-code-btn');
    if (copyBtn !== null) {
      const code = copyBtn.closest('.code-block')?.querySelector('pre code')?.textContent ?? '';
      void navigator.clipboard?.writeText(code).then(() => {
        copyBtn.textContent = 'Copied';
        onToast('Code copied.');
      });
      return;
    }
    const trustBtn = target.closest<HTMLButtonElement>('[data-trust-decision]');
    if (trustBtn !== null) {
      const decision = trustBtn.dataset['trustDecision'] as 'trusted' | 'untrusted';
      void api.decideTrust(decision).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
      return;
    }
    const approveBtn = target.closest<HTMLButtonElement>('[data-approval-option]');
    if (approveBtn !== null) {
      const approvalId = approveBtn.dataset['approvalId'] ?? '';
      const optionId = approveBtn.dataset['approvalOption'] ?? '';
      void api.resolveApproval(approvalId, optionId).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
      return;
    }
    const thoughtSummary = target.closest<HTMLElement>('[data-thought-id]');
    if (thoughtSummary !== null) {
      ev.preventDefault();
      const itemId = thoughtSummary.dataset['thoughtId'] ?? '';
      void api.toggleThought(itemId);
      return;
    }
    const loadMoreBtn = target.closest<HTMLButtonElement>('.load-more-tool');
    if (loadMoreBtn !== null) {
      const runId = loadMoreBtn.dataset['runId'] ?? '';
      const callId = loadMoreBtn.dataset['callId'] ?? '';
      const key = `${runId}:${callId}`;
      const offset = toolOffsets.get(key) ?? 0;
      void api
        .toolResult(runId, callId, offset)
        .then((page) => {
          const prev = loadedToolOutputs.get(key) ?? '';
          loadedToolOutputs.set(key, prev + page.text);
          if (page.nextOffset !== null) toolOffsets.set(key, page.nextOffset);
          if (currentSnapshot !== undefined) update(currentSnapshot);
        })
        .catch((err) => onToast(err instanceof Error ? err.message : String(err)));
      return;
    }
    const suggestionBtn = target.closest<HTMLButtonElement>('[data-suggestion]');
    if (suggestionBtn !== null) {
      textarea.value = suggestionBtn.dataset['suggestion'] ?? '';
      textarea.focus();
    }
  });

  const update = (snapshot: WebUiSnapshot): void => {
    const wasAtBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 64;
    currentSnapshot = snapshot;
    assistantTexts.clear();

    const pieces: string[] = [];
    if (snapshot.shownAgent !== undefined) {
      pieces.push(`
        <div class="subagent-banner">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>Subagent ${escapeHtml(snapshot.shownAgent.agent)}</strong>
            <span class="badge">${escapeHtml(snapshot.shownAgent.state)}</span>
            <span class="mono" style="font-size:12px;color:var(--text-muted);">${escapeHtml(snapshot.shownAgent.model)}</span>
          </div>
          <button type="button" class="btn btn-sm" id="back-to-main-btn">← Back to main</button>
        </div>
      `);
    }

    if (snapshot.trust.decision !== 'trusted') {
      pieces.push(`
        <div class="action-card trust-card">
          <div style="font-weight:600;">Trust this folder?</div>
          <div class="mono" style="font-size:12.5px;color:var(--text-muted);">${escapeHtml(snapshot.trust.folder)}</div>
          <div style="font-size:13px;">MomongaCode runs commands and loads project config inside trusted folders.</div>
          <div class="action-row">
            <button type="button" class="btn btn-primary" data-trust-decision="trusted">Trust folder</button>
            <button type="button" class="btn" data-trust-decision="untrusted">Keep untrusted</button>
          </div>
        </div>
      `);
    } else if (snapshot.trust.pendingItems > 0) {
      pieces.push(`
        <div class="action-card trust-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div>
              <strong>${snapshot.trust.pendingItems} pending folder item${snapshot.trust.pendingItems === 1 ? '' : 's'}</strong>
              <div style="font-size:12.5px;color:var(--text-muted);">Folder hooks, MCP servers, agents, or mandate awaiting approval.</div>
            </div>
            <button type="button" class="btn btn-primary btn-sm" data-review-trust="1">Review &amp; Approve</button>
          </div>
        </div>
      `);
    }

    if (snapshot.heldPeerMessages.length > 0) {
      for (const msg of snapshot.heldPeerMessages) {
        pieces.push(`
          <div class="action-card peer-msg-card">
            <div style="font-weight:600;">Peer message from ${escapeHtml(msg.fromSessionName || msg.fromSessionId.slice(0, 8))}</div>
            <div style="font-size:13px;white-space:pre-wrap;">${escapeHtml(msg.text)}</div>
            <div class="action-row">
              <button type="button" class="btn btn-primary btn-sm" data-peer-id="${escapeHtml(msg.id)}" data-peer-decision="allow">Allow</button>
              <button type="button" class="btn btn-sm" data-peer-id="${escapeHtml(msg.id)}" data-peer-decision="deny">Deny</button>
            </div>
          </div>
        `);
      }
    }

    if (snapshot.entries.length === 0) {
      pieces.push(`
        <div class="hero-banner">
          <pre class="momonga-art" id="hero-momonga-art" title="MomongaCode">${renderMomongaFigureHtml(tailSwung)}</pre>
          <div class="hero-copy">
            <h2>MomongaCode <span class="hero-version mono">v${escapeHtml(snapshot.version)}</span></h2>
            <p class="hero-cwd mono">${escapeHtml(snapshot.cwd)}</p>
          </div>
        </div>
      `);
    } else {
      stopWag();
      for (const item of snapshot.entries) {
        if (item.entry.kind === 'assistant') assistantTexts.set(item.id, item.entry.text);
        const html = renderEntry(item.id, item.entry, loadedToolOutputs);
        if (html !== '') pieces.push(html);
      }
    }

    if (snapshot.approval !== undefined) {
      const a = snapshot.approval;
      pieces.push(`
        <div class="action-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <strong>Approval Required</strong>
            ${snapshot.queuedApprovalsCount > 0 ? `<span class="badge">+${snapshot.queuedApprovalsCount} queued</span>` : ''}
          </div>
          <div style="font-size:13px;">${escapeHtml(a.reason)}</div>
          ${a.suggestedRule ? `<div class="mono" style="font-size:12px;color:var(--text-muted);">Rule: ${escapeHtml(a.suggestedRule)}</div>` : ''}
          <div class="action-row">
            ${a.options
              .map(
                (opt) =>
                  `<button type="button" class="btn ${opt.kind?.startsWith('allow') ? 'btn-primary' : ''}" data-approval-id="${escapeHtml(a.approvalId)}" data-approval-option="${escapeHtml(opt.optionId)}">${escapeHtml(opt.name)}</button>`,
              )
              .join('')}
          </div>
        </div>
      `);
    }

    if (snapshot.elicitation !== undefined) {
      if (snapshot.elicitation.userQuestions !== undefined && snapshot.elicitation.userQuestions.length > 0) {
        if (questionUi === undefined || questionUi.inputId !== snapshot.elicitation.inputId) {
          questionUi = { inputId: snapshot.elicitation.inputId, step: 0, selected: {}, otherChecked: {}, otherText: {} };
        }
        pieces.push(renderQuestionCard(questionUi, snapshot.elicitation.userQuestions));
      } else {
        questionUi = undefined;
        pieces.push(renderElicitationCard(snapshot.elicitation));
      }
    } else {
      questionUi = undefined;
    }

    if (snapshot.suggestion && !snapshot.busy) {
      pieces.push(
        `<div><button type="button" class="chip" data-suggestion="${escapeHtml(snapshot.suggestion)}">Suggested: ${escapeHtml(snapshot.suggestion)}</button></div>`,
      );
    }

    innerEl.innerHTML = pieces.join('');
    if (snapshot.entries.length === 0) {
      const art = innerEl.querySelector('#hero-momonga-art');
      art?.addEventListener('mouseenter', () => startWag());
      if (!initialWagStarted) {
        initialWagStarted = true;
        startWag();
      }
    }

    const uqCard = innerEl.querySelector('#user-question-card');
    const elicit = snapshot.elicitation;
    const questions = elicit?.userQuestions;
    if (uqCard !== null && questionUi !== undefined && elicit !== undefined && questions !== undefined && questions.length > 0) {
      const ui = questionUi;
      const q = questions[Math.min(ui.step, questions.length - 1)]!;
      const captureCurrentInputs = (): void => {
        const inputs = [...uqCard.querySelectorAll<HTMLInputElement>('input[name="uq-choice"]')];
        const picked: string[] = [];
        let otherIsChecked = false;
        for (const inp of inputs) {
          if (!inp.checked) continue;
          if (inp.value === '__OTHER__') otherIsChecked = true;
          else picked.push(inp.value);
        }
        ui.selected[q.key] = picked;
        ui.otherChecked[q.key] = otherIsChecked;
        const otherInput = uqCard.querySelector('#question-other-input') as HTMLInputElement | null;
        if (otherInput !== null) ui.otherText[q.key] = otherInput.value;
      };
      for (const inp of uqCard.querySelectorAll<HTMLInputElement>('input[name="uq-choice"]')) {
        inp.addEventListener('change', () => {
          captureCurrentInputs();
          update(snapshot);
        });
      }
      uqCard.querySelector('#uq-back')?.addEventListener('click', () => {
        captureCurrentInputs();
        ui.step = Math.max(0, ui.step - 1);
        update(snapshot);
      });
      uqCard.querySelector('#uq-cancel')?.addEventListener('click', () => {
        const cancelResponses: Record<string, unknown> = {};
        for (const item of questions) cancelResponses[item.key] = { action: 'cancel' };
        void api.resolveElicitation(elicit.inputId, cancelResponses);
      });
      uqCard.querySelector('#uq-next')?.addEventListener('click', () => {
        captureCurrentInputs();
        const chosen = ui.selected[q.key] ?? [];
        const custom = (ui.otherText[q.key] ?? '').trim();
        const otherOn = ui.otherChecked[q.key] === true;
        if (q.multiSelect) {
          const all = [...chosen, ...(otherOn && custom !== '' ? [custom] : [])];
          if (all.length === 0) {
            onToast('Select at least one option.');
            return;
          }
        } else if (!otherOn && chosen.length === 0) {
          onToast('Select an option first.');
          return;
        } else if (otherOn && custom === '') {
          onToast('Enter your custom answer.');
          return;
        }
        if (ui.step + 1 < questions.length) {
          ui.step += 1;
          update(snapshot);
          return;
        }
        const finalResponses: Record<string, unknown> = {};
        for (const item of questions) {
          const itemChosen = ui.selected[item.key] ?? [];
          const itemCustom = (ui.otherText[item.key] ?? '').trim();
          const itemOther = ui.otherChecked[item.key] === true;
          const answerVal = item.multiSelect
            ? [...itemChosen, ...(itemOther && itemCustom !== '' ? [itemCustom] : [])]
            : itemOther
              ? itemCustom
              : (itemChosen[0] ?? '');
          finalResponses[item.key] = { action: 'accept', content: { answer: answerVal } };
        }
        void api.resolveElicitation(elicit.inputId, finalResponses);
      });
    }

    const elicitForm = innerEl.querySelector('#elicitation-form') as HTMLFormElement | null;
    if (elicitForm !== null && snapshot.elicitation !== undefined) {
      const elicitation = snapshot.elicitation;
      elicitForm.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const formData = new FormData(elicitForm);
        const content: Record<string, string> = {};
        for (const [k, v] of formData.entries()) content[k] = String(v);
        const key = elicitation.requests[0]?.key ?? 'default';
        void api.resolveElicitation(elicitation.inputId, { [key]: { action: 'accept', content } });
      });
      innerEl.querySelector('#elicit-decline')?.addEventListener('click', () => {
        const key = elicitation.requests[0]?.key ?? 'default';
        void api.resolveElicitation(elicitation.inputId, { [key]: { action: 'decline' } });
      });
      innerEl.querySelector('#elicit-cancel')?.addEventListener('click', () => {
        const key = elicitation.requests[0]?.key ?? 'default';
        void api.resolveElicitation(elicitation.inputId, { [key]: { action: 'cancel' } });
      });
    }

    if (snapshot.inbox.length === 0) {
      inboxStrip.classList.add('hidden');
      inboxStrip.innerHTML = '';
    } else {
      inboxStrip.classList.remove('hidden');
      inboxStrip.innerHTML = snapshot.inbox
        .map(
          (row) => `
            <div class="inbox-chip">
              <span class="badge">${escapeHtml(row.delivery)}</span>
              <span class="inbox-chip-text">${escapeHtml(row.text)}</span>
              <button type="button" class="btn btn-sm inbox-withdraw-btn" data-inbox-id="${escapeHtml(row.id)}" title="Withdraw">×</button>
            </div>
          `,
        )
        .join('');
    }

    const phaseText = snapshot.shellRunning ? 'Shell running…' : snapshot.phase ? `${snapshot.phase.text}` : snapshot.busy ? 'Working…' : 'Ready';
    const subagentText = snapshot.subagents.length > 0 ? ` · ${snapshot.subagents.length} subagent${snapshot.subagents.length === 1 ? '' : 's'}` : '';
    const tokensText =
      snapshot.agentContextPercent !== undefined
        ? `tokens: ${formatTokensCompact(snapshot.sessionTokens)} · context: ${snapshot.agentContextPercent}%`
        : formatStatusMetrics(snapshot.sessionTokens, snapshot.contextTokens, snapshot.contextWindow);
    statusStrip.innerHTML = `
      <span>${escapeHtml(phaseText + subagentText)}</span>
      <span class="mono">${escapeHtml(tokensText)}</span>
    `;

    deliverySelect.classList.toggle('hidden', !snapshot.busy || snapshot.shellRunning);
    stopBtn.classList.toggle('hidden', !snapshot.busy && !snapshot.shellRunning);
    sendBtn.classList.toggle('hidden', snapshot.busy || snapshot.shellRunning);
    if (wasAtBottom) scrollEl.scrollTop = scrollEl.scrollHeight;
  };

  return {
    update,
    setDraftText: (text: string) => {
      textarea.value = text;
      textarea.focus();
    },
    destroy: () => {
      destroyed = true;
      stopWag();
      if (imeJustEndedTimer !== undefined) {
        window.clearTimeout(imeJustEndedTimer);
        imeJustEndedTimer = undefined;
      }
      document.removeEventListener('pointerdown', onDocPointerDown);
    },
  };
};
