import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';
import type { BotInboxItem, BotRecord, BotRoutineRecord, BotStatusSnapshot } from '../types.ts';

type BotTab = 'inbox' | 'bots' | 'routines';

const formatTrigger = (routine: BotRoutineRecord): string => {
  const t = routine.trigger;
  if (t.kind === 'schedule') {
    if (t.schedule.mode === 'cron') return `cron: ${t.schedule.expression} (${t.missedPolicy})`;
    if (t.schedule.mode === 'every') return `every ${t.schedule.intervalSeconds}s (${t.missedPolicy})`;
    return `at ${t.schedule.isoTime} (${t.missedPolicy})`;
  }
  if (t.kind === 'file_watch') return `file watch: ${t.paths.join(', ')}`;
  if (t.kind === 'git_watch') return `git watch: ${(t.refs ?? ['HEAD']).join(', ')}`;
  if (t.kind === 'webhook') return `webhook: /api/bots/webhook/${t.pathSlug} (${t.tokenHint ?? 'token'})`;
  return t.kind;
};

const renderInboxCard = (item: BotInboxItem): string => {
  const isPendingApproval = item.kind === 'approval' && item.resolution === undefined;
  const kindClass = `bot-kind-${item.kind}`;
  const actions = isPendingApproval
    ? `
      <div class="action-row bot-approval-actions">
        <button type="button" class="btn btn-primary btn-sm" data-resolve-id="${escapeHtml(item.id)}" data-decision="allow_once">Allow once</button>
        <button type="button" class="btn btn-sm" data-resolve-id="${escapeHtml(item.id)}" data-decision="always_allow">Always allow</button>
        <button type="button" class="btn btn-danger btn-sm" data-resolve-id="${escapeHtml(item.id)}" data-decision="deny">Deny</button>
      </div>
    `
    : '';
  const expiry = isPendingApproval && item.expiresAt ? `<span class="bot-meta-pill">Expires: ${escapeHtml(item.expiresAt)}</span>` : '';
  const resolution = item.resolution ? `<span class="bot-meta-pill bot-resolution">${escapeHtml(item.resolution)}</span>` : '';
  const worktree = item.worktreePath
    ? `<button type="button" class="btn btn-sm" data-open-proof="${escapeHtml(item.worktreePath)}">Open Changes &amp; Proof</button>`
    : '';
  const markRead = !item.read && !isPendingApproval
    ? `<button type="button" class="btn btn-sm" data-read-id="${escapeHtml(item.id)}">Mark read</button>`
    : '';

  return `
    <article class="bot-card ${kindClass}${item.read ? ' is-read' : ''}">
      <div class="bot-card-header">
        <div>
          <span class="bot-badge">${escapeHtml(item.kind)}</span>
          <strong>${escapeHtml(item.title)}</strong>
        </div>
        <span class="bot-card-meta">${escapeHtml(item.botName)} · ${escapeHtml(item.createdAt.slice(0, 19).replace('T', ' '))}</span>
      </div>
      <p class="bot-card-detail">${escapeHtml(item.detail)}</p>
      <div class="bot-card-footer">
        <div class="bot-meta-row">${expiry}${resolution}</div>
        <div class="action-row">${actions}${worktree}${markRead}</div>
      </div>
    </article>
  `;
};

const renderBotRow = (bot: BotRecord, pausedAll: boolean): string => {
  const state = pausedAll ? 'paused-all' : bot.paused ? 'paused' : bot.activeRunId ? 'running' : 'idle';
  return `
    <article class="bot-card">
      <div class="bot-card-header">
        <div>
          <span class="bot-badge">${escapeHtml(bot.role)}</span>
          <strong>${escapeHtml(bot.name)}</strong>
          <span class="bot-meta-pill">${escapeHtml(state)}</span>
        </div>
        <div class="action-row">
          <button type="button" class="btn btn-sm" data-run-bot="${escapeHtml(bot.id)}" data-bot-name="${escapeHtml(bot.name)}">Run now</button>
          <button type="button" class="btn btn-sm" data-toggle-bot="${escapeHtml(bot.id)}" data-paused="${bot.paused ? '1' : '0'}">${bot.paused ? 'Resume' : 'Pause'}</button>
          <button type="button" class="btn btn-danger btn-sm" data-delete-bot="${escapeHtml(bot.id)}">Delete</button>
        </div>
      </div>
      <p class="bot-card-detail">${escapeHtml(bot.description || bot.instructions || 'No instructions yet.')}</p>
      <div class="bot-meta-row mono">
        <span class="bot-meta-pill">mode: ${escapeHtml(bot.permissionMode)}</span>
        <span class="bot-meta-pill">worktree: ${escapeHtml(bot.worktreeMode)}</span>
        <span class="bot-meta-pill">overlap: ${escapeHtml(bot.overlapPolicy)}</span>
        <span class="bot-meta-pill">cwd: ${escapeHtml(bot.cwd)}</span>
        ${bot.maxCostPerDayUsd === undefined ? '' : `<span class="bot-meta-pill">budget: $${bot.dailySpendUsd.toFixed(4)}/$${bot.maxCostPerDayUsd.toFixed(2)}</span>`}
      </div>
    </article>
  `;
};

export const renderBotsView = async (
  container: HTMLElement,
  defaultCwd: string,
  toast: (text: string) => void,
  onOpenProof: () => void,
  onStatusUpdated: (snap: BotStatusSnapshot) => void,
  initialTab?: string,
): Promise<void> => {
  let activeTab: BotTab = initialTab === 'bots' || initialTab === 'routines' ? initialTab : 'inbox';
  let revealedWebhookToken: string | undefined;

  const loadAndRender = async (): Promise<void> => {
    container.innerHTML = `<div class="panel-page"><p class="muted">Loading bots…</p></div>`;
    let snap: BotStatusSnapshot;
    try {
      snap = await api.botStatus();
      onStatusUpdated(snap);
    } catch (err) {
      container.innerHTML = `<div class="panel-page"><h2>Bots</h2><p class="error-text">${escapeHtml(err instanceof Error ? err.message : String(err))}</p></div>`;
      return;
    }

    const tokenBanner = revealedWebhookToken
      ? `
        <div class="bot-token-banner">
          <div>
            <strong>Webhook Bearer token (shown once):</strong>
            <code class="mono">${escapeHtml(revealedWebhookToken)}</code>
          </div>
          <div class="action-row">
            <button type="button" class="btn btn-sm" id="copy-webhook-token">Copy</button>
            <button type="button" class="btn btn-sm" id="dismiss-webhook-token">Dismiss</button>
          </div>
        </div>
      `
      : '';

    let bodyHtml = '';
    if (activeTab === 'inbox') {
      bodyHtml =
        snap.inbox.length === 0
          ? `<div class="empty-state">No Bot inbox items yet. Create a bot and run a routine to see summaries and approval cards here.</div>`
          : `<div class="bot-list">${snap.inbox.map(renderInboxCard).join('')}</div>`;
    } else if (activeTab === 'bots') {
      bodyHtml = `
        <form id="bot-create-form" class="bot-form-card">
          <h3>Create Bot</h3>
          <div class="bot-form-grid">
            <label>Name <input name="name" class="input-field" required placeholder="reviewer" /></label>
            <label>Role
              <select name="role" class="input-field">
                <option value="specialist">specialist</option>
                <option value="primary">primary</option>
              </select>
            </label>
            <label>Permission mode
              <select name="permissionMode" class="input-field">
                <option value="auto" selected>auto (Auto-Review)</option>
                <option value="manual">manual</option>
                <option value="acceptEdits">acceptEdits</option>
                <option value="plan">plan</option>
              </select>
            </label>
            <label>Worktree mode
              <select name="worktreeMode" class="input-field">
                <option value="isolated" selected>isolated (safe git worktree)</option>
                <option value="shared">shared</option>
              </select>
            </label>
            <label>Folder (cwd)
              <div class="bot-cwd-row">
                <input name="cwd" class="input-field mono" required value="${escapeHtml(defaultCwd)}" />
                ${window.momongaDesktop?.isDesktop ? `<button type="button" class="btn btn-sm" id="bot-pick-folder">Browse…</button>` : ''}
              </div>
            </label>
            <label>Daily budget (USD) <input name="maxCostPerDayUsd" class="input-field" type="number" step="0.01" min="0" placeholder="optional" /></label>
          </div>
          <label>Instructions <textarea name="instructions" class="input-field" rows="2" placeholder="Watch tests and open fixes in an isolated worktree."></textarea></label>
          <div class="action-row" style="justify-content:flex-end;">
            <button type="submit" class="btn btn-primary">Create Bot</button>
          </div>
        </form>
        <div class="bot-list">
          ${snap.bots.length === 0 ? `<div class="empty-state">No bots created yet.</div>` : snap.bots.map((b) => renderBotRow(b, snap.pausedAll)).join('')}
        </div>
      `;
    } else {
      const botOptions = snap.bots.map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`).join('');
      bodyHtml = `
        <form id="routine-create-form" class="bot-form-card">
          <h3>Create Routine</h3>
          ${snap.bots.length === 0 ? '<p class="muted">Create a bot first before adding a routine.</p>' : `
          <div class="bot-form-grid">
            <label>Bot <select name="botId" class="input-field" required>${botOptions}</select></label>
            <label>Name <input name="name" class="input-field" required placeholder="nightly-check" /></label>
            <label>Trigger
              <select name="triggerKind" id="routine-trigger-kind" class="input-field">
                <option value="cron">schedule (cron)</option>
                <option value="every">schedule (every N seconds)</option>
                <option value="at">schedule (at ISO time)</option>
                <option value="file_watch">file watch</option>
                <option value="git_watch">git watch (HEAD)</option>
                <option value="webhook">loopback webhook</option>
                <option value="manual">manual</option>
              </select>
            </label>
            <label>Trigger value <input name="triggerValue" class="input-field mono" placeholder="0 9 * * *  (or 300, src, my-hook)" /></label>
            <label>Missed schedule
              <select name="missedPolicy" class="input-field">
                <option value="skip" selected>skip (advance to next slot)</option>
                <option value="coalesce">coalesce (run latest once)</option>
              </select>
            </label>
          </div>
          <label>Prompt <textarea name="prompt" class="input-field" required rows="2" placeholder="Check failing tests and summarize regressions."></textarea></label>
          <div class="action-row" style="justify-content:flex-end;">
            <button type="submit" class="btn btn-primary">Add Routine</button>
          </div>
          `}
        </form>
        <div class="bot-list">
          ${snap.routines.length === 0 ? `<div class="empty-state">No routines configured yet.</div>` : snap.routines.map((r) => {
            const botName = snap.bots.find((b) => b.id === r.botId)?.name ?? r.botId;
            return `
              <article class="bot-card">
                <div class="bot-card-header">
                  <div>
                    <span class="bot-badge">${escapeHtml(r.trigger.kind)}</span>
                    <strong>${escapeHtml(r.name)}</strong>
                    <span class="bot-meta-pill">${escapeHtml(botName)}</span>
                    ${r.paused ? `<span class="bot-meta-pill bot-resolution">paused</span>` : ''}
                  </div>
                  <div class="action-row">
                    <button type="button" class="btn btn-sm" data-toggle-routine="${escapeHtml(r.id)}" data-paused="${r.paused ? '1' : '0'}">${r.paused ? 'Resume' : 'Pause'}</button>
                    <button type="button" class="btn btn-danger btn-sm" data-delete-routine="${escapeHtml(r.id)}">Delete</button>
                  </div>
                </div>
                <p class="bot-card-detail">${escapeHtml(r.prompt)}</p>
                <div class="bot-meta-row mono">
                  <span class="bot-meta-pill">${escapeHtml(formatTrigger(r))}</span>
                  ${r.nextFireAt ? `<span class="bot-meta-pill">next: ${escapeHtml(r.nextFireAt)}</span>` : ''}
                  ${r.consecutiveFailures > 0 ? `<span class="bot-meta-pill">failures: ${r.consecutiveFailures}</span>` : ''}
                </div>
              </article>
            `;
          }).join('')}
        </div>
      `;
    }

    container.innerHTML = `
      <div class="panel-page bots-page">
        <div class="panel-header">
          <div>
            <h2>Bots &amp; Routines</h2>
            <p class="muted">${snap.bots.length} bots · ${snap.runningBotRuns} running · ${snap.pendingApprovals} pending approvals · ${snap.unreadInbox} unread</p>
          </div>
          <div class="action-row">
            <button type="button" class="btn ${snap.pausedAll ? 'btn-primary' : 'btn-danger'}" id="bots-pause-all-btn">
              ${snap.pausedAll ? 'Resume All Bots' : 'Pause All Bots'}
            </button>
            <button type="button" class="btn" id="bots-refresh-btn">Refresh</button>
          </div>
        </div>
        ${tokenBanner}
        <div class="tab-bar">
          <button type="button" class="tab-btn${activeTab === 'inbox' ? ' active' : ''}" data-bot-tab="inbox">Inbox &amp; Approvals (${snap.pendingApprovals})</button>
          <button type="button" class="tab-btn${activeTab === 'bots' ? ' active' : ''}" data-bot-tab="bots">Bots (${snap.bots.length})</button>
          <button type="button" class="tab-btn${activeTab === 'routines' ? ' active' : ''}" data-bot-tab="routines">Routines (${snap.routines.length})</button>
        </div>
        ${bodyHtml}
      </div>
    `;

    container.querySelector('#bots-refresh-btn')?.addEventListener('click', () => void loadAndRender());
    container.querySelector('#bots-pause-all-btn')?.addEventListener('click', () => {
      const action = snap.pausedAll ? api.resumeAllBots() : api.pauseAllBots('Paused from Bots view');
      void action
        .then((next) => {
          onStatusUpdated(next);
          toast(next.pausedAll ? 'All bots paused.' : 'Bots resumed.');
          return loadAndRender();
        })
        .catch((err) => toast(err instanceof Error ? err.message : String(err)));
    });
    container.querySelector('#copy-webhook-token')?.addEventListener('click', () => {
      if (!revealedWebhookToken) return;
      if (window.momongaDesktop?.copyText(revealedWebhookToken)) toast('Copied webhook token.');
      else void navigator.clipboard?.writeText(revealedWebhookToken).then(() => toast('Copied webhook token.'));
    });
    container.querySelector('#dismiss-webhook-token')?.addEventListener('click', () => {
      revealedWebhookToken = undefined;
      void loadAndRender();
    });
    for (const btn of container.querySelectorAll<HTMLButtonElement>('[data-bot-tab]')) {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset['botTab'] as BotTab;
        void loadAndRender();
      });
    }
    for (const btn of container.querySelectorAll<HTMLButtonElement>('[data-resolve-id]')) {
      btn.addEventListener('click', () => {
        const id = btn.dataset['resolveId']!;
        const decision = btn.dataset['decision'] as 'allow_once' | 'always_allow' | 'deny';
        void api
          .resolveBotInbox(id, decision)
          .then(() => {
            toast(`Resolved as ${decision}.`);
            return loadAndRender();
          })
          .catch((err) => toast(err instanceof Error ? err.message : String(err)));
      });
    }
    for (const btn of container.querySelectorAll<HTMLButtonElement>('[data-read-id]')) {
      btn.addEventListener('click', () => {
        void api.markBotInboxRead(btn.dataset['readId']!).then(() => loadAndRender()).catch((err) => toast(err instanceof Error ? err.message : String(err)));
      });
    }
    for (const btn of container.querySelectorAll<HTMLButtonElement>('[data-open-proof]')) {
      btn.addEventListener('click', () => onOpenProof());
    }
    for (const btn of container.querySelectorAll<HTMLButtonElement>('[data-run-bot]')) {
      btn.addEventListener('click', () => {
        const botId = btn.dataset['runBot']!;
        const name = btn.dataset['botName'] ?? botId;
        const prompt = window.prompt(`Run prompt for bot "${name}":`);
        if (!prompt || prompt.trim() === '') return;
        void api
          .triggerBot(botId, { prompt: prompt.trim() })
          .then((res) => {
            toast(res.message);
            return loadAndRender();
          })
          .catch((err) => toast(err instanceof Error ? err.message : String(err)));
      });
    }
    for (const btn of container.querySelectorAll<HTMLButtonElement>('[data-toggle-bot]')) {
      btn.addEventListener('click', () => {
        const paused = btn.dataset['paused'] === '1';
        void api
          .updateBot(btn.dataset['toggleBot']!, { paused: !paused })
          .then(() => loadAndRender())
          .catch((err) => toast(err instanceof Error ? err.message : String(err)));
      });
    }
    for (const btn of container.querySelectorAll<HTMLButtonElement>('[data-delete-bot]')) {
      btn.addEventListener('click', () => {
        void api
          .deleteBot(btn.dataset['deleteBot']!)
          .then(() => loadAndRender())
          .catch((err) => toast(err instanceof Error ? err.message : String(err)));
      });
    }
    for (const btn of container.querySelectorAll<HTMLButtonElement>('[data-toggle-routine]')) {
      btn.addEventListener('click', () => {
        const paused = btn.dataset['paused'] === '1';
        void api
          .updateBotRoutine(btn.dataset['toggleRoutine']!, { paused: !paused })
          .then(() => loadAndRender())
          .catch((err) => toast(err instanceof Error ? err.message : String(err)));
      });
    }
    for (const btn of container.querySelectorAll<HTMLButtonElement>('[data-delete-routine]')) {
      btn.addEventListener('click', () => {
        void api
          .deleteBotRoutine(btn.dataset['deleteRoutine']!)
          .then(() => loadAndRender())
          .catch((err) => toast(err instanceof Error ? err.message : String(err)));
      });
    }

    container.querySelector('#bot-pick-folder')?.addEventListener('click', () => {
      const input = container.querySelector<HTMLInputElement>('#bot-create-form input[name="cwd"]');
      void window.momongaDesktop?.pickFolder(input?.value || defaultCwd).then((picked) => {
        if (picked && input) input.value = picked;
      });
    });

    container.querySelector<HTMLFormElement>('#bot-create-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.currentTarget as HTMLFormElement);
      const dayBudgetRaw = String(fd.get('maxCostPerDayUsd') ?? '').trim();
      const payload: Record<string, unknown> = {
        name: String(fd.get('name') ?? '').trim(),
        role: String(fd.get('role') ?? 'specialist'),
        permissionMode: String(fd.get('permissionMode') ?? 'auto'),
        worktreeMode: String(fd.get('worktreeMode') ?? 'isolated'),
        cwd: String(fd.get('cwd') ?? defaultCwd).trim(),
        instructions: String(fd.get('instructions') ?? '').trim(),
      };
      if (dayBudgetRaw !== '') payload['maxCostPerDayUsd'] = Number(dayBudgetRaw);
      void api
        .createBot(payload)
        .then(() => {
          toast('Bot created.');
          return loadAndRender();
        })
        .catch((err) => toast(err instanceof Error ? err.message : String(err)));
    });

    container.querySelector<HTMLFormElement>('#routine-create-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.currentTarget as HTMLFormElement);
      const kind = String(fd.get('triggerKind') ?? 'manual');
      const val = String(fd.get('triggerValue') ?? '').trim();
      const missedPolicy = String(fd.get('missedPolicy') ?? 'skip');
      let trigger: Record<string, unknown> = { kind: 'manual' };
      if (kind === 'cron') trigger = { kind: 'schedule', schedule: { mode: 'cron', expression: val || '0 9 * * *' }, missedPolicy };
      else if (kind === 'every') trigger = { kind: 'schedule', schedule: { mode: 'every', intervalSeconds: Number(val || '300') }, missedPolicy };
      else if (kind === 'at') trigger = { kind: 'schedule', schedule: { mode: 'at', isoTime: val }, missedPolicy };
      else if (kind === 'file_watch') trigger = { kind: 'file_watch', paths: val ? val.split(',').map((s) => s.trim()).filter(Boolean) : ['.'] };
      else if (kind === 'git_watch') trigger = { kind: 'git_watch', ...(val ? { refs: [val] } : {}) };
      else if (kind === 'webhook') trigger = { kind: 'webhook', pathSlug: val || 'hook', enabled: true };
      void api
        .createBotRoutine({
          botId: String(fd.get('botId') ?? ''),
          name: String(fd.get('name') ?? '').trim(),
          prompt: String(fd.get('prompt') ?? '').trim(),
          trigger,
        })
        .then((res) => {
          if (res.webhookToken) revealedWebhookToken = res.webhookToken;
          toast('Routine created.');
          return loadAndRender();
        })
        .catch((err) => toast(err instanceof Error ? err.message : String(err)));
    });
  };

  await loadAndRender();
};
