import { api } from '../api.ts';
import { escapeHtml, renderDiffHtml, renderMarkdownSafe } from '../markdown.ts';
import type { PendingElicitation, SlashCommandInfo, TranscriptEntry, WebUiSnapshot } from '../types.ts';

type PendingImage = { readonly name: string; readonly mediaType: string; readonly data: string; readonly previewUrl: string };

const MOMONGA_ASCII = [
  '     ∩   ∩',
  '╭────(•ᴥ•)────╮',
  '╰╮░░░░░░░░░░░╭╯',
  ' ╰─╮░░░░░░░╭─╯',
  '   ╰─╮░░░╭─╯',
  '     ╰─┬─╯',
  '       ╰─╮',
].join('\n');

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
      return `<div class="entry entry-assistant md-body" data-entry-id="${id}">${renderMarkdownSafe(entry.text)}</div>`;
    case 'thought':
      return `
        <details class="entry entry-thought" data-entry-id="${id}" ${entry.expanded ? 'open' : ''}>
          <summary data-thought-id="${escapeHtml(entry.itemId)}">Reasoning${entry.endedAt === undefined ? ' (thinking...)' : ''}</summary>
          <pre>${escapeHtml(entry.text)}</pre>
        </details>
      `;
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
};

export const mountChatView = (
  container: HTMLElement,
  onToast: (text: string) => void,
  onNavigate: (panel: 'inspect' | 'codegraph' | 'models' | 'settings') => void,
): ChatController => {
  container.innerHTML = `
    <div class="chat-wrap">
      <div class="transcript-scroll" id="transcript-scroll">
        <div class="transcript-inner" id="transcript-inner"></div>
      </div>
      <div class="composer-area">
        <div class="composer-inner">
          <div class="autocomplete-popover hidden" id="autocomplete-popover"></div>
          <div class="status-strip" id="status-strip"></div>
          <div class="attachment-strip hidden" id="attachment-strip"></div>
          <div class="composer-box">
            <input type="file" id="image-file-input" accept="image/png,image/jpeg,image/webp,image/gif" multiple class="hidden" />
            <button type="button" class="btn btn-sm" id="attach-img-btn" title="Attach image">Img</button>
            <textarea id="composer-input" class="composer-input" rows="1" placeholder="Ask MomongaCode, /command, @file, or !shell..."></textarea>
            <button type="button" class="btn btn-danger btn-sm hidden" id="stop-run-btn">Stop</button>
            <button type="button" class="btn btn-primary btn-sm" id="send-btn">Send</button>
          </div>
        </div>
      </div>
    </div>
  `;

  const scrollEl = container.querySelector('#transcript-scroll') as HTMLElement;
  const innerEl = container.querySelector('#transcript-inner') as HTMLElement;
  const statusStrip = container.querySelector('#status-strip') as HTMLElement;
  const attachStrip = container.querySelector('#attachment-strip') as HTMLElement;
  const popoverEl = container.querySelector('#autocomplete-popover') as HTMLElement;
  const fileInput = container.querySelector('#image-file-input') as HTMLInputElement;
  const attachBtn = container.querySelector('#attach-img-btn') as HTMLButtonElement;
  const textarea = container.querySelector('#composer-input') as HTMLTextAreaElement;
  const stopBtn = container.querySelector('#stop-run-btn') as HTMLButtonElement;
  const sendBtn = container.querySelector('#send-btn') as HTMLButtonElement;

  let currentSnapshot: WebUiSnapshot | undefined;
  let pendingImages: PendingImage[] = [];
  let cachedFiles: string[] | undefined;
  let autocompleteItems: { label: string; detail: string; fill: string }[] = [];
  let autocompleteIdx = 0;
  const loadedToolOutputs = new Map<string, string>();
  const toolOffsets = new Map<string, number>();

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

  attachBtn.addEventListener('click', () => fileInput.click());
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
    if (val.startsWith('/') && !val.includes('\n') && !val.includes(' ')) {
      const q = val.slice(1).toLowerCase();
      const cmds: readonly SlashCommandInfo[] = currentSnapshot?.slashCommands ?? [];
      autocompleteItems = cmds
        .filter((cmd) => cmd.name.toLowerCase().startsWith(q))
        .slice(0, 10)
        .map((cmd) => ({
          label: `/${cmd.name}${cmd.usage ? ` ${cmd.usage}` : ''}`,
          detail: cmd.description,
          fill: `/${cmd.name} `,
        }));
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
    const raw = textarea.value;
    const trimmed = raw.trim();
    if (trimmed === '' && pendingImages.length === 0) return;
    autocompleteItems = [];
    renderPopover();
    const images = pendingImages.map(({ mediaType, data }) => ({ mediaType, data }));
    textarea.value = '';
    textarea.style.height = 'auto';
    pendingImages = [];
    renderAttachments();

    try {
      if (trimmed.startsWith('/')) {
        await api.slash(trimmed);
      } else if (trimmed.startsWith('!') && trimmed.length > 1) {
        await api.runShell(trimmed.slice(1).trim(), true);
      } else {
        await api.prompt(raw, images.length > 0 ? images : undefined);
      }
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error));
    }
  };

  sendBtn.addEventListener('click', () => void submit());
  stopBtn.addEventListener('click', () => {
    void api.cancel().catch((err) => onToast(err instanceof Error ? err.message : String(err)));
  });

  textarea.addEventListener('input', () => {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(180, textarea.scrollHeight)}px`;
    void updateAutocomplete();
  });

  textarea.addEventListener('keydown', (ev) => {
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
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      void submit();
    }
  });

  innerEl.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement;
    const copyBtn = target.closest<HTMLButtonElement>('.copy-code-btn');
    if (copyBtn !== null) {
      const code = copyBtn.closest('.code-block')?.querySelector('pre code')?.textContent ?? '';
      void navigator.clipboard?.writeText(code).then(() => {
        copyBtn.textContent = 'Copied';
        onToast('Code copied.');
      });
      return;
    }
    const chipBtn = target.closest<HTMLButtonElement>('[data-quick-action]');
    if (chipBtn !== null) {
      const action = chipBtn.dataset['quickAction'];
      if (action === 'inspect') onNavigate('inspect');
      else if (action === 'codegraph') onNavigate('codegraph');
      else if (action === 'models') onNavigate('models');
      else if (action === 'settings') onNavigate('settings');
      else if (action === 'help') void api.slash('/help');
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

    const pieces: string[] = [];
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
    }

    if (snapshot.entries.length === 0) {
      pieces.push(`
        <div class="hero-banner">
          <pre class="momonga-art">${escapeHtml(MOMONGA_ASCII)}</pre>
          <div class="hero-copy">
            <h2>MomongaCode Web UI</h2>
            <p>Local-first coding agent with tight 4K–16K context discipline, AST CodeGraph, and live token inspection.</p>
            <div class="quick-chips">
              <button type="button" class="chip" data-quick-action="models">Models &amp; Login</button>
              <button type="button" class="chip" data-quick-action="codegraph">CodeGraph</button>
              <button type="button" class="chip" data-quick-action="inspect">/inspect</button>
              <button type="button" class="chip" data-quick-action="settings">Settings</button>
              <button type="button" class="chip" data-quick-action="help">/help</button>
            </div>
          </div>
        </div>
      `);
    } else {
      for (const item of snapshot.entries) {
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
      pieces.push(renderElicitationCard(snapshot.elicitation));
    }

    if (snapshot.suggestion && !snapshot.busy) {
      pieces.push(
        `<div><button type="button" class="chip" data-suggestion="${escapeHtml(snapshot.suggestion)}">Suggested: ${escapeHtml(snapshot.suggestion)}</button></div>`,
      );
    }

    innerEl.innerHTML = pieces.join('');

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

    const phaseText = snapshot.phase ? `${snapshot.phase.text}` : snapshot.busy ? 'Working...' : 'Ready';
    const subagentText = snapshot.subagents.length > 0 ? ` · ${snapshot.subagents.length} subagent${snapshot.subagents.length === 1 ? '' : 's'}` : '';
    const tokensText = `Session ${snapshot.sessionTokens.toLocaleString()} tok · Context ${snapshot.contextTokens.toLocaleString()} tok`;
    statusStrip.innerHTML = `
      <span>${escapeHtml(phaseText + subagentText)}</span>
      <span class="mono">${escapeHtml(tokensText)}</span>
    `;

    stopBtn.classList.toggle('hidden', !snapshot.busy);
    if (wasAtBottom) scrollEl.scrollTop = scrollEl.scrollHeight;
  };

  return {
    update,
    setDraftText: (text: string) => {
      textarea.value = text;
      textarea.focus();
    },
  };
};
