import { api } from '../api.ts';
import {
  TAIL_WAG_FRAMES,
  TAIL_WAG_INTERVAL_MS,
  computeSuggestionGhost,
  filterSlashCompletions,
  formatElapsedSeconds,
  formatStatusMetrics,
  formatThoughtHeader,
  formatTokensCompact,
  isImeComposingKey,
  renderMomongaFigureHtml,
  resolveWaitingIndicator,
  shouldToolStartExpanded,
} from '../format.ts';
import { escapeHtml, renderDiffHtml, renderMarkdownSafe } from '../markdown.ts';
import type { PendingElicitation, TranscriptEntry, WebUiSnapshot, WebUiUserQuestion } from '../types.ts';

type PendingImage = { readonly name: string; readonly mediaType: string; readonly data: string; readonly previewUrl: string };

const COPY_ICON_SVG = `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"/></svg>`;
const CHECK_ICON_SVG = `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5 6.5 11.5 12.5 4.5"/></svg>`;
const ARROW_DOWN_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3.5v9M4 9l4 4 4-4"/></svg>`;

const extractBlastRadiusBlock = (output: string | undefined): string => {
  if (output === undefined || output === '') return '';
  const blastIdx = output.indexOf('\n\nBlast radius (');
  const lspIdx = output.indexOf('\n\nLSP diagnostics');
  const hits = [blastIdx, lspIdx].filter((idx) => idx >= 0);
  if (hits.length === 0) return '';
  return output.slice(Math.min(...hits) + 2).trim();
};

const renderEntry = (
  id: number,
  entry: TranscriptEntry,
  loadedToolOutputs: Map<string, string>,
  toolExpandedOverrides: Map<string, boolean>,
): string => {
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
          <div class="md-body">${renderMarkdownSafe(entry.text)}</div>
          ${
            !entry.open && entry.text.trim() !== ''
              ? `<div class="assistant-actions"><button type="button" class="action-icon-btn copy-answer-btn" data-copy-entry-id="${id}" title="Copy response" aria-label="Copy response">${COPY_ICON_SVG}<span>Copy</span></button></div>`
              : ''
          }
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
      const blastBlock = entry.diff ? extractBlastRadiusBlock(shownOutput) : '';
      const rawOutputToShow = entry.diff ? '' : (shownOutput ?? '');
      const hasMore = entry.stored !== undefined && ((entry.tail?.hidden ?? 0) > 0 || extraText !== undefined);
      const hasBody = Boolean(entry.denial || entry.diff || blastBlock !== '' || rawOutputToShow !== '' || (hasMore && entry.stored));
      const isOpen = hasBody && (toolExpandedOverrides.get(entry.callId) ?? shouldToolStartExpanded(entry));
      const statusIcon =
        entry.status === 'running'
          ? '<span class="tool-orb" aria-hidden="true"></span>'
          : entry.status === 'completed'
            ? '<span class="tool-status-icon completed" aria-hidden="true">✓</span>'
            : entry.status === 'failed'
              ? '<span class="tool-status-icon failed" aria-hidden="true">✕</span>'
              : entry.status === 'awaiting_approval'
                ? '<span class="tool-status-icon awaiting" aria-hidden="true">●</span>'
                : '<span class="tool-status-icon" aria-hidden="true">•</span>';
      return `
        <details class="entry entry-tool tool-status-${escapeHtml(entry.status)}" data-entry-id="${id}" data-tool-call-id="${escapeHtml(entry.callId)}" ${isOpen ? 'open' : ''}>
          <summary class="tool-summary${hasBody ? '' : ' no-body'}">
            ${statusIcon}
            <span class="tool-title mono${entry.status === 'running' ? ' tool-title-shimmer' : ''}">${escapeHtml(entry.title)}</span>
            ${hasBody ? '<span class="tool-chevron" aria-hidden="true">▸</span>' : ''}
          </summary>
          ${
            hasBody
              ? `<div class="tool-body">
                  ${entry.denial ? `<div style="color:var(--error);margin-top:4px;">Denied: ${escapeHtml(entry.denial.reason)}</div>` : ''}
                  ${entry.diff ? renderDiffHtml(entry.diff) : ''}
                  ${blastBlock !== '' ? `<pre class="blast-radius-callout mono">${escapeHtml(blastBlock)}</pre>` : ''}
                  ${rawOutputToShow !== '' ? `<pre class="tool-output">${escapeHtml(rawOutputToShow)}</pre>` : ''}
                  ${hasMore && entry.stored ? `<button type="button" class="btn btn-sm load-more-tool" style="margin-top:6px;" data-run-id="${escapeHtml(entry.stored.runId)}" data-call-id="${escapeHtml(entry.stored.callId)}">Load full output</button>` : ''}
                </div>`
              : ''
          }
        </details>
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
  focusIdx: number;
  submitting?: boolean;
  selected: Record<string, string[]>;
  otherChecked: Record<string, boolean>;
  otherText: Record<string, string>;
};

const questionHasAnswer = (qState: QuestionUiState, q: WebUiUserQuestion): boolean => {
  const chosen = qState.selected[q.key] ?? [];
  const otherOn = qState.otherChecked[q.key] === true;
  const custom = (qState.otherText[q.key] ?? '').trim();
  if (q.multiSelect) return chosen.length > 0 || (otherOn && custom !== '');
  return otherOn ? custom !== '' : chosen.length > 0;
};

const renderQuestionCard = (qState: QuestionUiState, questions: readonly WebUiUserQuestion[]): string => {
  const safeStep = Math.min(qState.step, questions.length - 1);
  const q = questions[safeStep];
  if (q === undefined) return '';
  const totalRows = q.options.length + 1;
  const safeFocus = Math.max(0, Math.min(totalRows - 1, qState.focusIdx));
  qState.focusIdx = safeFocus;
  const chosen = qState.selected[q.key] ?? [];
  const otherOn = qState.otherChecked[q.key] === true;
  const custom = qState.otherText[q.key] ?? '';
  const canAdvance = questionHasAnswer(qState, q);
  const showAdvanceBtn = q.multiSelect || otherOn || chosen.length > 0;
  const otherLabel = q.otherLabel ?? 'Other';

  const topBar =
    questions.length > 1
      ? `<div class="question-steps" role="tablist">${questions
          .map((item, idx) => {
            const answered = questionHasAnswer(qState, item);
            const active = idx === safeStep;
            const label = item.header || `Q${idx + 1}`;
            return `<button type="button" class="question-step-tab${active ? ' active' : ''}${answered ? ' answered' : ''}" data-uq-step="${idx}" role="tab" aria-selected="${active}"><span class="question-step-num">${answered && !active ? '✓' : idx + 1}</span><span>${escapeHtml(label)}</span></button>`;
          })
          .join('')}</div>`
      : q.header || q.multiSelect
        ? `<div class="question-meta-row">${q.header ? `<span class="question-header-pill">${escapeHtml(q.header)}</span>` : ''}${q.multiSelect ? '<span class="question-multi-hint">Select all that apply</span>' : ''}</div>`
        : '';

  const singleMultiHint = questions.length > 1 && q.multiSelect ? '<div class="question-multi-hint">Select all that apply</div>' : '';

  return `
    <div class="question-card" id="user-question-card" role="region" aria-label="${escapeHtml(q.header ?? 'Question')}">
      ${topBar}
      <div class="question-title">${escapeHtml(q.question)}</div>
      ${singleMultiHint}
      <div class="question-options" role="${q.multiSelect ? 'group' : 'radiogroup'}">
        ${q.options
          .map((opt, idx) => {
            const selected = (q.multiSelect || !otherOn) && chosen.includes(opt.label);
            const focused = idx === safeFocus;
            const badge = q.multiSelect && selected ? '✓' : String(idx + 1);
            const endHtml = selected
              ? `<span class="question-option-check" aria-hidden="true">${CHECK_ICON_SVG}</span>`
              : q.multiSelect
                ? ''
                : '<span class="question-option-arrow" aria-hidden="true">→</span>';
            return `
              <button type="button" class="question-option-row${selected ? ' selected' : ''}${focused ? ' focused' : ''}" data-uq-idx="${idx}" role="${q.multiSelect ? 'checkbox' : 'radio'}" aria-checked="${selected}">
                <span class="question-option-num" aria-hidden="true">${badge}</span>
                <span class="question-option-copy">
                  <span class="question-option-label">${escapeHtml(opt.label)}</span>
                  ${opt.description ? `<span class="question-option-desc">${escapeHtml(opt.description)}</span>` : ''}
                </span>
                ${endHtml}
              </button>
            `;
          })
          .join('')}
        <div class="question-other-wrap${otherOn ? ' selected' : ''}">
          <button type="button" class="question-option-row${otherOn ? ' selected' : ''}${q.options.length === safeFocus ? ' focused' : ''}" data-uq-idx="${q.options.length}" role="${q.multiSelect ? 'checkbox' : 'radio'}" aria-checked="${otherOn}">
            <span class="question-option-num" aria-hidden="true">${q.multiSelect && otherOn ? '✓' : String(totalRows)}</span>
            <span class="question-option-copy">
              <span class="question-option-label">${escapeHtml(otherLabel)}</span>
            </span>
            ${otherOn ? `<span class="question-option-check" aria-hidden="true">${CHECK_ICON_SVG}</span>` : ''}
          </button>
          ${
            otherOn
              ? `<input id="question-other-input" class="question-other-input" type="text" value="${escapeHtml(custom)}" placeholder="Type your answer…" autocomplete="off" />`
              : ''
          }
        </div>
      </div>
      <div class="question-footer">
        <div class="question-footer-left">
          ${safeStep > 0 ? '<button type="button" class="btn btn-sm" id="uq-back">Back</button>' : ''}
          <button type="button" class="btn btn-sm" id="uq-cancel">Cancel</button>
          <span class="question-key-hint">1–${totalRows} · ↑↓ · Esc</span>
        </div>
        ${
          showAdvanceBtn
            ? `<button type="button" class="btn btn-primary btn-sm" id="uq-next" ${canAdvance && !qState.submitting ? '' : 'disabled'}>${safeStep + 1 < questions.length ? 'Next →' : 'Submit'}</button>`
            : ''
        }
      </div>
    </div>
  `;
};

const renderElicitationCard = (elicitation: PendingElicitation): string => `
  <div class="question-card elicitation-card">
    <div class="question-title">${escapeHtml(elicitation.title)}</div>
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
const DEFAULT_PLACEHOLDER = 'Ask MomongaCode, /command, @file, or !shell...';
const browserNow = (): number => new Date().getTime();

export const mountChatView = (container: HTMLElement, onToast: (text: string) => void): ChatController => {
  container.innerHTML = `
    <div class="chat-wrap">
      <div class="transcript-scroll" id="transcript-scroll">
        <div class="transcript-inner">
          <div class="transcript-entries" id="transcript-inner"></div>
          <div class="waiting-indicator hidden" id="waiting-indicator" role="status" aria-live="polite">
            <span class="waiting-orb" aria-hidden="true"></span>
            <span class="waiting-text" id="waiting-text"></span>
            <span class="waiting-elapsed mono" id="waiting-elapsed"></span>
            <span class="waiting-cancel-hint">· Esc to cancel</span>
          </div>
        </div>
      </div>
      <div class="composer-area">
        <div class="composer-inner">
          <button type="button" class="scroll-bottom-btn hidden" id="scroll-bottom-btn" title="Scroll to bottom" aria-label="Scroll to bottom">${ARROW_DOWN_SVG}</button>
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
            <div class="composer-input-wrap">
              <div class="composer-ghost hidden" id="composer-ghost" aria-hidden="true"></div>
              <textarea id="composer-input" class="composer-input" rows="1" placeholder="${DEFAULT_PLACEHOLDER}"></textarea>
            </div>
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
  const scrollBottomBtn = container.querySelector('#scroll-bottom-btn') as HTMLButtonElement;
  const innerEl = container.querySelector('#transcript-inner') as HTMLElement;
  const waitingIndicatorEl = container.querySelector('#waiting-indicator') as HTMLElement;
  const waitingTextEl = container.querySelector('#waiting-text') as HTMLElement;
  const waitingElapsedEl = container.querySelector('#waiting-elapsed') as HTMLElement;
  const statusStrip = container.querySelector('#status-strip') as HTMLElement;
  const inboxStrip = container.querySelector('#inbox-strip') as HTMLElement;
  const attachStrip = container.querySelector('#attachment-strip') as HTMLElement;
  const popoverEl = container.querySelector('#autocomplete-popover') as HTMLElement;
  const fileInput = container.querySelector('#image-file-input') as HTMLInputElement;
  const plusBtn = container.querySelector('#composer-plus-btn') as HTMLButtonElement;
  const plusMenu = container.querySelector('#composer-plus-menu') as HTMLElement;
  const ghostEl = container.querySelector('#composer-ghost') as HTMLElement;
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
  let waitingTimer: number | undefined;
  let waitingStartedAt: number | undefined;
  let tailSwung = false;
  let initialWagStarted = false;
  let destroyed = false;
  let questionUi: QuestionUiState | undefined;
  let lastSuggestionText: string | null = null;
  let dismissedSuggestion: string | null = null;
  const assistantTexts = new Map<number, string>();
  const loadedToolOutputs = new Map<string, string>();
  const toolExpandedOverrides = new Map<string, boolean>();
  const toolOffsets = new Map<string, number>();
  const copyResetTimers = new Map<HTMLButtonElement, number>();
  let focusOtherOnRender = false;
  let otherImeComposing = false;
  let otherImeJustEnded = false;
  let otherImeJustEndedTimer: number | undefined;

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

  const syncScrollBottomBtn = (): void => {
    const dist = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
    if (dist > 120) scrollBottomBtn.classList.remove('hidden');
    else if (dist <= 80) scrollBottomBtn.classList.add('hidden');
  };

  scrollEl.addEventListener('scroll', syncScrollBottomBtn, { passive: true });
  scrollBottomBtn.addEventListener('click', () => {
    scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  });

  const flashCopied = (btn: HTMLButtonElement): void => {
    const prevTimer = copyResetTimers.get(btn);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
      copyResetTimers.delete(btn);
    }
    btn.classList.add('copied');
    btn.innerHTML = `${CHECK_ICON_SVG}<span>Copied</span>`;
    const timer = window.setTimeout(() => {
      copyResetTimers.delete(btn);
      if (destroyed || !btn.isConnected) return;
      btn.classList.remove('copied');
      btn.innerHTML = `${COPY_ICON_SVG}<span>Copy</span>`;
    }, 1800);
    copyResetTimers.set(btn, timer);
  };

  const getQuestionContext = ():
    | {
        elicit: PendingElicitation;
        questions: readonly WebUiUserQuestion[];
        ui: QuestionUiState;
        q: WebUiUserQuestion;
      }
    | undefined => {
    const elicit = currentSnapshot?.elicitation;
    const questions = elicit?.userQuestions;
    if (elicit === undefined || questions === undefined || questions.length === 0 || questionUi === undefined) {
      return undefined;
    }
    const q = questions[Math.min(questionUi.step, questions.length - 1)];
    if (q === undefined) return undefined;
    return { elicit, questions, ui: questionUi, q };
  };

  const submitAllQuestionAnswers = (): void => {
    const ctx = getQuestionContext();
    if (ctx === undefined || ctx.ui.submitting) return;
    ctx.ui.submitting = true;
    const finalResponses: Record<string, unknown> = {};
    for (const item of ctx.questions) {
      const itemChosen = ctx.ui.selected[item.key] ?? [];
      const itemCustom = (ctx.ui.otherText[item.key] ?? '').trim();
      const itemOther = ctx.ui.otherChecked[item.key] === true;
      const answerVal = item.multiSelect
        ? [...itemChosen, ...(itemOther && itemCustom !== '' ? [itemCustom] : [])]
        : itemOther
          ? itemCustom
          : (itemChosen[0] ?? '');
      finalResponses[item.key] = { action: 'accept', content: { answer: answerVal } };
    }
    if (currentSnapshot !== undefined) update(currentSnapshot);
    void api.resolveElicitation(ctx.elicit.inputId, finalResponses).catch((err) => {
      ctx.ui.submitting = false;
      onToast(err instanceof Error ? err.message : String(err));
      if (currentSnapshot !== undefined) update(currentSnapshot);
    });
  };

  const cancelQuestionFlow = (): void => {
    const ctx = getQuestionContext();
    if (ctx === undefined || ctx.ui.submitting) return;
    ctx.ui.submitting = true;
    const cancelResponses: Record<string, unknown> = {};
    for (const item of ctx.questions) cancelResponses[item.key] = { action: 'cancel' };
    void api.resolveElicitation(ctx.elicit.inputId, cancelResponses).catch((err) => {
      ctx.ui.submitting = false;
      onToast(err instanceof Error ? err.message : String(err));
    });
  };

  const advanceOrSubmitQuestion = (): void => {
    const ctx = getQuestionContext();
    if (ctx === undefined || !questionHasAnswer(ctx.ui, ctx.q)) return;
    if (ctx.ui.step + 1 < ctx.questions.length) {
      ctx.ui.step += 1;
      ctx.ui.focusIdx = 0;
      if (currentSnapshot !== undefined) update(currentSnapshot);
      return;
    }
    submitAllQuestionAnswers();
  };

  const triggerQuestionOption = (idx: number): void => {
    const ctx = getQuestionContext();
    if (ctx === undefined || ctx.ui.submitting) return;
    const { ui, q } = ctx;
    const otherIdx = q.options.length;
    if (idx < 0 || idx > otherIdx) return;
    ui.focusIdx = idx;

    if (!q.multiSelect) {
      if (idx === otherIdx) {
        ui.otherChecked[q.key] = true;
        ui.selected[q.key] = [];
        focusOtherOnRender = true;
        if (currentSnapshot !== undefined) update(currentSnapshot);
        return;
      }
      const opt = q.options[idx];
      if (opt === undefined) return;
      ui.selected[q.key] = [opt.label];
      ui.otherChecked[q.key] = false;
      advanceOrSubmitQuestion();
      return;
    }

    if (idx === otherIdx) {
      const next = !(ui.otherChecked[q.key] === true);
      ui.otherChecked[q.key] = next;
      focusOtherOnRender = next;
      if (currentSnapshot !== undefined) update(currentSnapshot);
      return;
    }

    const opt = q.options[idx];
    if (opt === undefined) return;
    const prev = ui.selected[q.key] ?? [];
    ui.selected[q.key] = prev.includes(opt.label) ? prev.filter((item) => item !== opt.label) : [...prev, opt.label];
    if (currentSnapshot !== undefined) update(currentSnapshot);
  };

  const handleQuestionKey = (ev: KeyboardEvent): boolean => {
    const ctx = getQuestionContext();
    if (ctx === undefined || innerEl.querySelector('#user-question-card') === null) return false;
    if (ev.ctrlKey || ev.altKey || ev.metaKey) return false;
    if (document.querySelector('.modal-card, .dropdown-panel:not(.hidden), #autocomplete-popover:not(.hidden), #composer-plus-menu:not(.hidden)') !== null) {
      return false;
    }
    const activeEl = document.activeElement;
    if (activeEl instanceof HTMLElement && activeEl.id === 'question-other-input') return false;
    if (activeEl === textarea && (textarea.value !== '' || pendingImages.length > 0)) return false;

    const totalRows = ctx.q.options.length + 1;
    if (/^[1-9]$/.test(ev.key) && !ev.shiftKey) {
      const idx = Number(ev.key) - 1;
      if (idx < totalRows) {
        ev.preventDefault();
        triggerQuestionOption(idx);
        return true;
      }
      return false;
    }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const delta = ev.key === 'ArrowDown' ? 1 : -1;
      ctx.ui.focusIdx = (ctx.ui.focusIdx + delta + totalRows) % totalRows;
      const rows = innerEl.querySelectorAll<HTMLButtonElement>('#user-question-card [data-uq-idx]');
      for (const row of rows) {
        const rowIdx = Number(row.dataset['uqIdx']);
        row.classList.toggle('focused', rowIdx === ctx.ui.focusIdx);
      }
      return true;
    }
    if (ev.key === ' ' && ctx.q.multiSelect) {
      ev.preventDefault();
      triggerQuestionOption(ctx.ui.focusIdx);
      return true;
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      if (!ctx.q.multiSelect) {
        triggerQuestionOption(ctx.ui.focusIdx);
      } else if (questionHasAnswer(ctx.ui, ctx.q)) {
        advanceOrSubmitQuestion();
      } else {
        triggerQuestionOption(ctx.ui.focusIdx);
      }
      return true;
    }
    if (ev.key === 'Escape') {
      ev.preventDefault();
      cancelQuestionFlow();
      return true;
    }
    return false;
  };

  let imeComposing = false;
  let imeJustEnded = false;
  let imeJustEndedTimer: number | undefined;

  const stopWaitingTicker = (): void => {
    if (waitingTimer !== undefined) {
      window.clearInterval(waitingTimer);
      waitingTimer = undefined;
    }
  };

  const activeGhostRemainder = (): string | undefined => {
    if (!currentSnapshot || currentSnapshot.busy || currentSnapshot.shellRunning) return undefined;
    if (currentSnapshot.mode === 'plan' || currentSnapshot.shownAgent !== undefined) return undefined;
    if (!currentSnapshot.suggestion || dismissedSuggestion === currentSnapshot.suggestion) return undefined;
    if (autocompleteItems.length > 0 || imeComposing) return undefined;
    const selStart = textarea.selectionStart ?? textarea.value.length;
    const selEnd = textarea.selectionEnd ?? textarea.value.length;
    if (selStart !== selEnd || textarea.value.includes('\n')) return undefined;
    return computeSuggestionGhost(currentSnapshot.suggestion, textarea.value, selStart);
  };

  const syncGhostAndStatus = (): void => {
    const remainder = activeGhostRemainder();
    if (remainder !== undefined) {
      ghostEl.innerHTML = `<span class="composer-ghost-typed">${escapeHtml(textarea.value)}</span><span class="composer-ghost-rest">${escapeHtml(remainder)}</span>`;
      ghostEl.classList.remove('hidden');
      textarea.placeholder = '';
      ghostEl.scrollTop = textarea.scrollTop;
    } else {
      ghostEl.classList.add('hidden');
      ghostEl.innerHTML = '';
      textarea.placeholder = DEFAULT_PLACEHOLDER;
    }

    if (currentSnapshot === undefined) {
      statusStrip.innerHTML = '';
      return;
    }
    const leftHtml =
      remainder !== undefined
        ? '<button type="button" class="status-hint-btn" id="accept-suggestion-btn"><span class="hint-desktop">Tab / → accept suggestion</span><span class="hint-mobile">Tap to accept suggestion</span></button>'
        : currentSnapshot.subagents.length > 0
          ? `<span>${escapeHtml(`${currentSnapshot.subagents.length} subagent${currentSnapshot.subagents.length === 1 ? '' : 's'}`)}</span>`
          : '<span></span>';
    const tokensText =
      currentSnapshot.agentContextPercent !== undefined
        ? `tokens: ${formatTokensCompact(currentSnapshot.sessionTokens)} · context: ${currentSnapshot.agentContextPercent}%`
        : formatStatusMetrics(currentSnapshot.sessionTokens, currentSnapshot.contextTokens, currentSnapshot.contextWindow);
    statusStrip.innerHTML = `
      ${leftHtml}
      <span class="mono">${escapeHtml(tokensText)}</span>
    `;
  };

  const acceptGhost = (): boolean => {
    if (activeGhostRemainder() === undefined || !currentSnapshot?.suggestion) return false;
    textarea.value = currentSnapshot.suggestion;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(180, textarea.scrollHeight)}px`;
    textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
    dismissedSuggestion = currentSnapshot.suggestion;
    textarea.focus();
    syncGhostAndStatus();
    return true;
  };

  const cancelActiveRun = (): void => {
    const stopPromise = currentSnapshot?.shellRunning ? api.stopShell() : api.cancel();
    void stopPromise.catch((err) => onToast(err instanceof Error ? err.message : String(err)));
  };

  const renderPopover = (): void => {
    if (autocompleteItems.length === 0) {
      popoverEl.classList.add('hidden');
      popoverEl.innerHTML = '';
      syncGhostAndStatus();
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
    syncGhostAndStatus();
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
    dismissedSuggestion = currentSnapshot?.suggestion ?? null;
    textarea.value = '';
    textarea.style.height = 'auto';
    pendingImages = [];
    renderAttachments();
    syncGhostAndStatus();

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
  stopBtn.addEventListener('click', () => cancelActiveRun());
  statusStrip.addEventListener('click', (ev) => {
    if ((ev.target as HTMLElement).closest('#accept-suggestion-btn') !== null) acceptGhost();
  });
  inboxStrip.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.inbox-withdraw-btn');
    if (btn === null) return;
    const id = btn.dataset['inboxId'] ?? '';
    if (id === '') return;
    void api.withdrawInbox(id).then(update).catch((err) => onToast(err instanceof Error ? err.message : String(err)));
  });

  textarea.addEventListener('compositionstart', () => {
    imeComposing = true;
    imeJustEnded = false;
    if (imeJustEndedTimer !== undefined) {
      window.clearTimeout(imeJustEndedTimer);
      imeJustEndedTimer = undefined;
    }
    syncGhostAndStatus();
  });

  textarea.addEventListener('compositionend', () => {
    imeComposing = false;
    imeJustEnded = true;
    if (imeJustEndedTimer !== undefined) window.clearTimeout(imeJustEndedTimer);
    imeJustEndedTimer = window.setTimeout(() => {
      imeJustEnded = false;
      imeJustEndedTimer = undefined;
    }, 0);
    syncGhostAndStatus();
  });

  textarea.addEventListener('input', () => {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(180, textarea.scrollHeight)}px`;
    syncGhostAndStatus();
    void updateAutocomplete();
  });
  textarea.addEventListener('keyup', () => syncGhostAndStatus());
  textarea.addEventListener('click', () => syncGhostAndStatus());
  textarea.addEventListener('select', () => syncGhostAndStatus());
  textarea.addEventListener('scroll', () => {
    ghostEl.scrollTop = textarea.scrollTop;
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
        ev.stopPropagation();
        autocompleteItems = [];
        renderPopover();
        return;
      }
    }
    if (handleQuestionKey(ev)) {
      ev.stopPropagation();
      return;
    }
    if (ev.key === 'Tab' && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
      if (acceptGhost()) {
        ev.preventDefault();
        return;
      }
    }
    if (ev.key === 'ArrowRight' && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
      if (acceptGhost()) {
        ev.preventDefault();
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
      syncGhostAndStatus();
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
      syncGhostAndStatus();
      return;
    }
    if (ev.key === 'Escape') {
      if (!plusMenu.classList.contains('hidden')) {
        ev.stopPropagation();
        closePlusMenu();
        return;
      }
      if (currentSnapshot?.busy || currentSnapshot?.shellRunning) {
        ev.preventDefault();
        ev.stopPropagation();
        cancelActiveRun();
        return;
      }
      if (activeGhostRemainder() !== undefined) {
        ev.preventDefault();
        ev.stopPropagation();
        dismissedSuggestion = currentSnapshot?.suggestion ?? null;
        syncGhostAndStatus();
      }
      return;
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      void submit();
    }
  });

  const onDocKeydown = (ev: KeyboardEvent): void => {
    if (destroyed || isImeComposingKey(ev, imeComposing, imeJustEnded)) return;
    if (handleQuestionKey(ev)) return;
    if (ev.key !== 'Escape') return;
    if (!currentSnapshot?.busy && !currentSnapshot?.shellRunning) return;
    if (document.querySelector('.modal-card, .dropdown-panel:not(.hidden), #autocomplete-popover:not(.hidden), #composer-plus-menu:not(.hidden)') !== null) {
      return;
    }
    ev.preventDefault();
    cancelActiveRun();
  };
  document.addEventListener('keydown', onDocKeydown);

  innerEl.addEventListener(
    'toggle',
    (ev) => {
      const target = ev.target;
      if (target instanceof HTMLDetailsElement && target.classList.contains('entry-tool')) {
        const callId = target.dataset['toolCallId'];
        if (callId) toolExpandedOverrides.set(callId, target.open);
      }
    },
    true,
  );

  innerEl.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement;
    const emptySummary = target.closest('.tool-summary.no-body');
    if (emptySummary !== null) {
      ev.preventDefault();
      return;
    }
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
          flashCopied(copyAnswerBtn);
        });
      }
      return;
    }
    const copyBtn = target.closest<HTMLButtonElement>('.copy-code-btn');
    if (copyBtn !== null) {
      const code = copyBtn.closest('.code-block')?.querySelector('pre code')?.textContent ?? '';
      void navigator.clipboard?.writeText(code).then(() => {
        flashCopied(copyBtn);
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
      if (callId !== '') toolExpandedOverrides.set(callId, true);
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
  });

  const update = (snapshot: WebUiSnapshot): void => {
    const wasAtBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 64;
    if (snapshot.suggestion !== lastSuggestionText) {
      lastSuggestionText = snapshot.suggestion;
      dismissedSuggestion = null;
    }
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
        const html = renderEntry(item.id, item.entry, loadedToolOutputs, toolExpandedOverrides);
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
          questionUi = { inputId: snapshot.elicitation.inputId, step: 0, focusIdx: 0, selected: {}, otherChecked: {}, otherText: {} };
        }
        pieces.push(renderQuestionCard(questionUi, snapshot.elicitation.userQuestions));
      } else {
        questionUi = undefined;
        pieces.push(renderElicitationCard(snapshot.elicitation));
      }
    } else {
      questionUi = undefined;
    }

    const activeBeforeRender = document.activeElement as HTMLElement | null;
    const preservedOtherCursor =
      activeBeforeRender?.id === 'question-other-input' && activeBeforeRender instanceof HTMLInputElement
        ? {
            start: activeBeforeRender.selectionStart ?? activeBeforeRender.value.length,
            end: activeBeforeRender.selectionEnd ?? activeBeforeRender.value.length,
          }
        : undefined;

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
      for (const row of uqCard.querySelectorAll<HTMLButtonElement>('[data-uq-idx]')) {
        row.addEventListener('click', () => triggerQuestionOption(Number(row.dataset['uqIdx'])));
      }
      for (const tab of uqCard.querySelectorAll<HTMLButtonElement>('[data-uq-step]')) {
        tab.addEventListener('click', () => {
          const stepIdx = Number(tab.dataset['uqStep']);
          if (Number.isFinite(stepIdx)) {
            ui.step = Math.max(0, Math.min(questions.length - 1, stepIdx));
            ui.focusIdx = 0;
            update(snapshot);
          }
        });
      }
      const otherInput = uqCard.querySelector('#question-other-input') as HTMLInputElement | null;
      if (otherInput !== null) {
        if (focusOtherOnRender) {
          focusOtherOnRender = false;
          otherInput.focus();
          otherInput.setSelectionRange(otherInput.value.length, otherInput.value.length);
        } else if (preservedOtherCursor !== undefined) {
          otherInput.focus();
          otherInput.setSelectionRange(preservedOtherCursor.start, preservedOtherCursor.end);
        }
        otherInput.addEventListener('compositionstart', () => {
          otherImeComposing = true;
          otherImeJustEnded = false;
          if (otherImeJustEndedTimer !== undefined) {
            window.clearTimeout(otherImeJustEndedTimer);
            otherImeJustEndedTimer = undefined;
          }
        });
        otherInput.addEventListener('compositionend', () => {
          otherImeComposing = false;
          otherImeJustEnded = true;
          if (otherImeJustEndedTimer !== undefined) window.clearTimeout(otherImeJustEndedTimer);
          otherImeJustEndedTimer = window.setTimeout(() => {
            otherImeJustEnded = false;
            otherImeJustEndedTimer = undefined;
          }, 0);
        });
        otherInput.addEventListener('input', () => {
          ui.otherText[q.key] = otherInput.value;
          const nextBtn = uqCard.querySelector('#uq-next') as HTMLButtonElement | null;
          if (nextBtn !== null) nextBtn.disabled = !questionHasAnswer(ui, q) || ui.submitting === true;
        });
        otherInput.addEventListener('keydown', (ev) => {
          if (isImeComposingKey(ev, otherImeComposing, otherImeJustEnded)) return;
          if (ev.key === 'Enter' && !ev.shiftKey) {
            ev.preventDefault();
            ev.stopPropagation();
            if (questionHasAnswer(ui, q)) advanceOrSubmitQuestion();
            return;
          }
          if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            ui.otherChecked[q.key] = false;
            update(snapshot);
          }
        });
      } else {
        focusOtherOnRender = false;
      }
      uqCard.querySelector('#uq-back')?.addEventListener('click', () => {
        ui.step = Math.max(0, ui.step - 1);
        ui.focusIdx = 0;
        update(snapshot);
      });
      uqCard.querySelector('#uq-cancel')?.addEventListener('click', () => cancelQuestionFlow());
      uqCard.querySelector('#uq-next')?.addEventListener('click', () => advanceOrSubmitQuestion());
    } else {
      focusOtherOnRender = false;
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

    const now = browserNow();
    const waiting = resolveWaitingIndicator({
      busy: snapshot.busy,
      shellRunning: snapshot.shellRunning,
      ...(snapshot.shellStartedAt === undefined ? {} : { shellStartedAt: snapshot.shellStartedAt }),
      ...(snapshot.phase === undefined ? {} : { phase: snapshot.phase }),
      approval: snapshot.approval,
      elicitation: snapshot.elicitation,
      entries: snapshot.entries,
      now,
    });
    if (waiting !== undefined) {
      waitingStartedAt = waiting.startedAt;
      if (waitingTextEl.textContent !== waiting.text) waitingTextEl.textContent = waiting.text;
      waitingElapsedEl.textContent = formatElapsedSeconds(waiting.startedAt, now);
      waitingIndicatorEl.classList.remove('hidden');
      if (waitingTimer === undefined) {
        waitingTimer = window.setInterval(() => {
          if (waitingStartedAt === undefined) return;
          waitingElapsedEl.textContent = formatElapsedSeconds(waitingStartedAt, browserNow());
        }, 1000);
      }
    } else {
      waitingStartedAt = undefined;
      waitingIndicatorEl.classList.add('hidden');
      stopWaitingTicker();
    }

    syncGhostAndStatus();

    deliverySelect.classList.toggle('hidden', !snapshot.busy || snapshot.shellRunning);
    stopBtn.classList.toggle('hidden', !snapshot.busy && !snapshot.shellRunning);
    sendBtn.classList.toggle('hidden', snapshot.busy || snapshot.shellRunning);
    if (wasAtBottom) scrollEl.scrollTop = scrollEl.scrollHeight;
    syncScrollBottomBtn();
  };

  return {
    update,
    setDraftText: (text: string) => {
      textarea.value = text;
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.min(180, textarea.scrollHeight)}px`;
      textarea.focus();
      syncGhostAndStatus();
    },
    destroy: () => {
      destroyed = true;
      stopWag();
      stopWaitingTicker();
      for (const timer of copyResetTimers.values()) window.clearTimeout(timer);
      copyResetTimers.clear();
      if (imeJustEndedTimer !== undefined) {
        window.clearTimeout(imeJustEndedTimer);
        imeJustEndedTimer = undefined;
      }
      if (otherImeJustEndedTimer !== undefined) {
        window.clearTimeout(otherImeJustEndedTimer);
        otherImeJustEndedTimer = undefined;
      }
      scrollEl.removeEventListener('scroll', syncScrollBottomBtn);
      document.removeEventListener('pointerdown', onDocPointerDown);
      document.removeEventListener('keydown', onDocKeydown);
    },
  };
};
