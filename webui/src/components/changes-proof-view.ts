import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';

type ProofFrame = {
  index: number;
  label: string;
  imageDataUrl: string;
  title: string;
  url: string;
  width: number;
  height: number;
};

type ProofAssertion = {
  text: string;
  selector?: string;
  passed: boolean;
  actualSample?: string;
};

type ProofRecord = {
  id: string;
  createdAt: string;
  label: string;
  subjectUrl: string;
  passed: boolean;
  durationMs: number;
  summary: string;
  consoleErrors: string[];
  pageErrors: string[];
  networkFailures: string[];
  assertions: ProofAssertion[];
  frames: ProofFrame[];
  markdownSummary: string;
  autoSkillName?: string;
  autoSkillPath?: string;
};

type AutoSkillEntry = {
  name: string;
  description: string;
  path: string;
  triggerSummary: string;
};

type WorktreeLaneEntry = {
  path: string;
  branch: string | null;
  head: string;
  dirty: boolean;
  managed: boolean;
  changedFilesCount?: number;
  addedLines?: number;
  removedLines?: number;
  referencingCallersCount?: number;
  proofPassed?: boolean | null;
  proofSummary?: string | null;
  diffPreview?: string;
  activeRunStatus?: string | null;
};

type BranchTreeNode = {
  sessionId: string;
  parentSessionId: string | null;
  forkedAtTurn: number | null;
  kind: 'root' | 'fork' | 'undo';
  label: string;
  createdAt: string;
  depth: number;
};

type ChangedFile = {
  path: string;
  status: string;
  addedLines: number;
  removedLines: number;
  diffText: string;
  blastRadius?: {
    mutatedSymbols: string[];
    referencingCallers: string[];
    coChangeTargets: string[];
    violations: string[];
  };
};

const renderUnifiedDiffLines = (diffText: string): string => {
  if (diffText.trim() === '') return '<div class="proof-empty">No textual diff available.</div>';
  const rows = diffText.split('\n').map((line) => {
    let cls = 'proof-diff-line';
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) cls += ' meta';
    else if (line.startsWith('+')) cls += ' add';
    else if (line.startsWith('-')) cls += ' del';
    return `<div class="${cls}">${escapeHtml(line)}</div>`;
  });
  return `<div class="proof-diff-box mono">${rows.join('')}</div>`;
};

export const renderChangesProofView = async (
  container: HTMLElement,
  onToast: (text: string) => void,
  targetCwd?: string,
  onBackToBots?: () => void,
): Promise<void> => {
  container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="card">Loading Changes &amp; Visual Proof...</div></div></div>`;

  let selectedProofIdx = 0;
  let selectedFrameIdx = 0;
  let playTimer: number | undefined;

  const stopPlay = (): void => {
    if (playTimer !== undefined) {
      window.clearInterval(playTimer);
      playTimer = undefined;
    }
  };

  const draw = async (): Promise<void> => {
    stopPlay();
    let data: Record<string, unknown>;
    let lanesData: Record<string, unknown> = { worktrees: [] };
    try {
      const [changesRes, wtRes] = await Promise.all([
        api.workspaceChanges(targetCwd),
        api.worktrees().catch(() => ({ worktrees: [] })),
      ]);
      data = changesRes;
      lanesData = wtRes;
    } catch (err) {
      container.innerHTML = `<div class="panel-scroll"><div class="panel-container"><div class="card">Could not load Changes &amp; Proof: ${escapeHtml(err instanceof Error ? err.message : String(err))}</div></div></div>`;
      return;
    }

    const proofs = ((data['proofs'] as ProofRecord[] | undefined) ?? []);
    const files = ((data['files'] as ChangedFile[] | undefined) ?? []);
    const autoSkills = ((data['autoSkills'] as AutoSkillEntry[] | undefined) ?? []);
    const branchTree = ((data['branchTree'] as BranchTreeNode[] | undefined) ?? []);
    const lanes = ((lanesData['worktrees'] as WorktreeLaneEntry[] | undefined) ?? []);
    if (selectedProofIdx >= proofs.length) selectedProofIdx = 0;
    const activeProof = proofs[selectedProofIdx];
    const frames = activeProof?.frames ?? [];
    if (selectedFrameIdx >= frames.length) selectedFrameIdx = frames.length > 0 ? frames.length - 1 : 0;
    const activeFrame = frames[selectedFrameIdx];

    const totalAdded = files.reduce((acc, f) => acc + f.addedLines, 0);
    const totalRemoved = files.reduce((acc, f) => acc + f.removedLines, 0);
    const totalCallers = files.reduce((acc, f) => acc + (f.blastRadius?.referencingCallers.length ?? 0), 0);

    const proofSectionHtml =
      activeProof === undefined
        ? `<div class="card proof-empty-card">
             <div style="font-weight:600;margin-bottom:4px;">No visual proof captured yet</div>
             <div style="color:var(--text-muted);font-size:13px;">Enter a workspace HTML file or localhost URL above and click <strong>Run Visual Proof</strong>, or ask the agent to verify with <code>AppProof</code> (or run <code>/proof capture</code> in the terminal UI).</div>
           </div>`
        : `<div class="card proof-card">
             <div class="proof-card-header">
               <div class="proof-card-title-group">
                 <span class="proof-verdict-pill ${activeProof.passed ? 'passed' : 'failed'}">${
                   activeProof.passed
                     ? `Verified in Headless Chrome · ${activeProof.consoleErrors.length + activeProof.pageErrors.length} errors`
                     : `Runtime Error Caught · ${activeProof.pageErrors.length + activeProof.consoleErrors.length} error(s)`
                 }</span>
                 <span class="proof-subject mono">${escapeHtml(activeProof.label)}</span>
               </div>
               <div class="action-row">
                 ${frames.length > 1 ? '<button type="button" class="btn btn-sm" id="proof-play-btn">Play Steps</button>' : ''}
                 <button type="button" class="btn btn-sm" id="proof-export-html-btn">Export HTML Proof</button>
                 <button type="button" class="btn btn-sm" id="proof-copy-md-btn">Copy PR Markdown</button>
               </div>
             </div>
             ${
               proofs.length > 1
                 ? `<div class="proof-history-tabs">${proofs
                     .slice(0, 6)
                     .map(
                       (p, idx) =>
                         `<button type="button" class="btn btn-sm proof-select-btn${idx === selectedProofIdx ? ' btn-primary' : ''}" data-proof-idx="${idx}">${p.passed ? 'PASS' : 'FAIL'} · ${escapeHtml(p.label.slice(0, 28))}</button>`,
                     )
                     .join('')}</div>`
                 : ''
             }
             ${
               activeFrame === undefined
                 ? '<div class="proof-empty">No screenshot frames recorded.</div>'
                 : `<div class="proof-viewer">
                      <div class="proof-frame-shell">
                        <img class="proof-frame-img" id="proof-frame-img" src="${escapeHtml(activeFrame.imageDataUrl)}" alt="${escapeHtml(activeFrame.label)}" />
                      </div>
                      <div class="proof-frame-meta">
                        <span class="proof-frame-label" id="proof-frame-label">Step ${activeFrame.index + 1}/${frames.length}: ${escapeHtml(activeFrame.label)}</span>
                        <span class="mono" style="font-size:12px;color:var(--text-muted);">${activeFrame.width}x${activeFrame.height} · ${activeProof.durationMs}ms</span>
                      </div>
                      <div class="proof-step-strip" id="proof-step-strip">
                        ${frames
                          .map(
                            (f, idx) =>
                              `<button type="button" class="proof-step-btn${idx === selectedFrameIdx ? ' active' : ''}" data-frame-idx="${idx}">
                                 <span class="proof-step-num">${idx + 1}</span>
                                 <span>${escapeHtml(f.label)}</span>
                               </button>`,
                          )
                          .join('')}
                      </div>
                    </div>`
             }
             <div class="proof-checks-grid">
               <div class="proof-subbox">
                 <div class="proof-subbox-title">Runtime Errors (${activeProof.pageErrors.length + activeProof.consoleErrors.length + activeProof.networkFailures.length})</div>
                 ${
                   activeProof.pageErrors.length === 0 && activeProof.consoleErrors.length === 0 && activeProof.networkFailures.length === 0
                     ? '<div class="proof-check-ok">0 page exceptions, 0 console errors, 0 failed HTTP requests</div>'
                     : [
                         ...activeProof.pageErrors.map((e) => `<div class="proof-check-err mono">[page] ${escapeHtml(e)}</div>`),
                         ...activeProof.consoleErrors.map((e) => `<div class="proof-check-err mono">[console] ${escapeHtml(e)}</div>`),
                         ...activeProof.networkFailures.map((e) => `<div class="proof-check-err mono">[network] ${escapeHtml(e)}</div>`),
                       ].join('')
                 }
               </div>
               <div class="proof-subbox">
                 <div class="proof-subbox-title">Assertions (${activeProof.assertions.length})</div>
                 ${
                   activeProof.assertions.length === 0
                     ? '<div class="proof-empty">No explicit text assertions.</div>'
                     : activeProof.assertions
                         .map(
                           (a) =>
                             `<div class="${a.passed ? 'proof-check-ok' : 'proof-check-err'}">${a.passed ? '✓' : '✕'} ${escapeHtml(a.text)}${
                               a.passed || !a.actualSample ? '' : ` <span class="mono">(got: ${escapeHtml(a.actualSample.slice(0, 80))})</span>`
                             }</div>`,
                         )
                         .join('')
                 }
               </div>
             </div>
           </div>`;

    const filesSectionHtml =
      files.length === 0
        ? '<div class="card proof-empty">No uncommitted file changes against git HEAD.</div>'
        : files
            .map((file) => {
              const br = file.blastRadius;
              const hasBlast =
                br !== undefined &&
                (br.mutatedSymbols.length > 0 || br.referencingCallers.length > 0 || br.violations.length > 0);
              return `
                <div class="card proof-file-card">
                  <div class="proof-file-header">
                    <div class="proof-file-left">
                      <span class="proof-status-tag ${escapeHtml(file.status)}">${escapeHtml(file.status)}</span>
                      <span class="mono proof-file-path">${escapeHtml(file.path)}</span>
                    </div>
                    <div class="proof-file-stats mono">
                      <span class="proof-stat-add">+${file.addedLines}</span>
                      <span class="proof-stat-del">-${file.removedLines}</span>
                    </div>
                  </div>
                  ${
                    hasBlast && br !== undefined
                      ? `<div class="proof-blast-bar">
                           ${br.mutatedSymbols.length > 0 ? `<span class="proof-chip">Exports: ${escapeHtml(br.mutatedSymbols.join(', '))}</span>` : ''}
                           ${br.referencingCallers.length > 0 ? `<span class="proof-chip warn">Callers: ${escapeHtml(br.referencingCallers.join(', '))}</span>` : ''}
                           ${br.violations.map((v) => `<div class="proof-check-err mono">${escapeHtml(v)}</div>`).join('')}
                         </div>`
                      : ''
                  }
                  ${renderUnifiedDiffLines(file.diffText)}
                </div>`;
            })
            .join('');

    const autoSkillsHtml =
      autoSkills.length === 0
        ? ''
        : `<div class="card proof-skills-card">
             <div class="proof-subbox-title">Auto-Crystallized Skills (${autoSkills.length})</div>
             ${autoSkills
               .map(
                 (s) =>
                   `<div class="proof-skill-row">
                      <span class="proof-chip">${escapeHtml(s.name)}</span>
                      <span class="mono" style="font-size:12px;color:var(--text-muted);">${escapeHtml(s.path)}</span>
                      <div style="font-size:12px;margin-top:3px;">${escapeHtml(s.triggerSummary)}</div>
                    </div>`,
               )
               .join('')}
           </div>`;

    const lanesHtml = `<div class="card proof-lanes-card">
             <div class="proof-card-header">
               <div class="proof-subbox-title" style="margin:0;">Parallel Worktree Lanes (${lanes.length})</div>
               <form id="lane-create-form" class="action-row" style="gap:6px;flex-wrap:wrap;">
                 <input class="proof-input mono" id="lane-name-input" type="text" placeholder="lane-name" style="width:120px;padding:4px 8px;font-size:12px;" />
                 <input class="proof-input" id="lane-prompt-input" type="text" placeholder="Optional task prompt to run" style="width:200px;padding:4px 8px;font-size:12px;" />
                 <button type="submit" class="btn btn-sm">+ Create / Run Lane</button>
               </form>
             </div>
             <div class="proof-lanes-grid">
               ${lanes
                 .map((lane) => {
                   const branch = lane.branch ?? '(detached)';
                   const proofBadge =
                     lane.proofPassed === true
                       ? '<span class="proof-chip ok">AppProof PASS</span>'
                       : lane.proofPassed === false
                         ? '<span class="proof-chip err">AppProof FAIL</span>'
                         : '<span class="proof-chip">No proof</span>';
                   const runBadge = lane.activeRunStatus
                     ? ` <span class="proof-chip">${escapeHtml(lane.activeRunStatus)}</span>`
                     : '';
                   const actions = lane.managed && lane.branch !== null
                     ? `<div class="action-row" style="margin-top:8px;flex-wrap:wrap;">
                          <button type="button" class="btn btn-sm lane-proof-btn" data-lane="${escapeHtml(lane.branch.replace(/^momonga\//, ''))}">Verify in Chrome</button>
                          <button type="button" class="btn btn-sm lane-check-btn" data-branch="${escapeHtml(lane.branch)}">Check Conflict</button>
                          <button type="button" class="btn btn-sm btn-primary lane-apply-btn" data-branch="${escapeHtml(lane.branch)}">Apply Lane</button>
                        </div>`
                     : '';
                   const diffDrawer =
                     lane.diffPreview && lane.diffPreview.trim() !== ''
                       ? `<details style="margin-top:8px;">
                            <summary style="cursor:pointer;font-size:12px;color:var(--text-muted);">View Lane Diff</summary>
                            ${renderUnifiedDiffLines(lane.diffPreview)}
                          </details>`
                       : '';
                   return `<div class="proof-lane-item">
                     <div class="proof-lane-head">
                       <strong class="mono">${escapeHtml(branch)}</strong>
                       <span class="mono" style="font-size:11px;color:var(--text-muted);">${lane.dirty ? 'dirty' : 'clean'}</span>
                     </div>
                     <div class="proof-lane-stats mono">+${lane.addedLines ?? 0} -${lane.removedLines ?? 0} · ${lane.changedFilesCount ?? 0} file(s) · ${lane.referencingCallersCount ?? 0} caller(s)</div>
                     <div style="margin-top:6px;">${proofBadge}${runBadge}</div>
                     ${actions}
                     ${diffDrawer}
                   </div>`;
                 })
                 .join('')}
             </div>
           </div>`;

    const branchTreeHtml =
      branchTree.length === 0
        ? ''
        : `<div class="card proof-lanes-card">
             <div class="proof-subbox-title" style="margin:0;">Session Branch Tree (${branchTree.length})</div>
             <div class="proof-tree-list">
               ${branchTree
                 .map((node) => {
                   const pad = node.depth * 18;
                   const prefix = node.depth === 0 ? '' : '└─ ';
                   const turnTag = node.forkedAtTurn === null ? '' : ` [turn ${node.forkedAtTurn}]`;
                   return `<div class="proof-skill-row" style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding-left:${10 + pad}px;">
                     <span class="mono" style="font-size:12px;">${prefix}${escapeHtml(node.label)}${turnTag} <span style="color:var(--text-muted);">(${escapeHtml(node.kind)})</span></span>
                     <button type="button" class="btn btn-sm branch-switch-btn" data-session-id="${escapeHtml(node.sessionId)}">Switch</button>
                   </div>`;
                 })
                 .join('')}
             </div>
           </div>`;

    const worktreeBanner = targetCwd
      ? `<div class="card" style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 14px;border-color:var(--accent);">
           <span class="mono" style="font-size:12px;color:var(--text-muted);">Viewing Bot worktree: <strong style="color:var(--text);">${escapeHtml(targetCwd)}</strong></span>
           ${onBackToBots ? '<button type="button" class="btn btn-sm" id="proof-back-bots-btn">Back to MomongaBot</button>' : ''}
         </div>`
      : '';

    container.innerHTML = `
      <div class="panel-scroll">
        <div class="panel-container proof-container">
          ${worktreeBanner}
          <div class="proof-header-row">
            <div>
              <h2 style="margin:0;">Changes &amp; Visual Proof</h2>
              <div style="font-size:13px;color:var(--text-muted);margin-top:2px;">Live headless Chrome screenshots, Blast Radius diffs, parallel Worktree lanes, Undo/Fork, and Auto-Skills</div>
            </div>
            <div class="action-row">
              <button type="button" class="btn btn-sm" id="proof-undo-btn">Undo Last Turn</button>
              <button type="button" class="btn btn-sm" id="proof-redo-btn">Redo</button>
              <button type="button" class="btn btn-sm" id="proof-fork-btn">Fork Branch</button>
              <button type="button" class="btn" id="proof-refresh-btn">Refresh</button>
            </div>
          </div>

          <div class="grid-cards">
            <div class="card"><div class="stat-label">Captured Proofs</div><div class="stat-value">${proofs.length}</div></div>
            <div class="card"><div class="stat-label">Changed Files</div><div class="stat-value">${files.length} <span style="font-size:13px;color:var(--text-muted);">+${totalAdded} -${totalRemoved}</span></div></div>
            <div class="card"><div class="stat-label">Impacted Callers</div><div class="stat-value">${totalCallers}</div></div>
            <div class="card"><div class="stat-label">Auto-Skills</div><div class="stat-value">${autoSkills.length}</div></div>
          </div>

          <form class="card proof-runner-form" id="proof-runner-form">
            <input class="proof-input mono" id="proof-subject-input" type="text" placeholder="packages/web/checkout.html or http://127.0.0.1:3000" />
            <input class="proof-input" id="proof-click-input" type="text" placeholder="Click text/selector (optional)" />
            <input class="proof-input" id="proof-assert-input" type="text" placeholder="Assert text (optional)" />
            <button type="submit" class="btn btn-primary" id="proof-run-btn">Run Visual Proof</button>
          </form>

          <div id="proof-gallery-section">${proofSectionHtml}</div>
          ${autoSkillsHtml}
          ${lanesHtml}
          ${branchTreeHtml}

          <div class="proof-section-title">Workspace Changes &amp; Blast Radius (${files.length})</div>
          <div class="proof-files-list">${filesSectionHtml}</div>
        </div>
      </div>
    `;

    container.querySelector('#proof-back-bots-btn')?.addEventListener('click', () => {
      stopPlay();
      onBackToBots?.();
    });
    container.querySelector('#proof-refresh-btn')?.addEventListener('click', () => {
      void draw();
    });

    container.querySelector('#proof-runner-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const subject = (container.querySelector('#proof-subject-input') as HTMLInputElement).value.trim();
      const clickVal = (container.querySelector('#proof-click-input') as HTMLInputElement).value.trim();
      const assertVal = (container.querySelector('#proof-assert-input') as HTMLInputElement).value.trim();
      if (subject === '') {
        onToast('Enter a workspace HTML file path or localhost URL.');
        return;
      }
      const steps: Record<string, unknown>[] = [];
      if (clickVal !== '') {
        const isSelector = clickVal.startsWith('#') || clickVal.startsWith('.') || clickVal.startsWith('[');
        steps.push(isSelector ? { action: 'click', selector: clickVal } : { action: 'click', text: clickVal });
      }
      if (assertVal !== '') steps.push({ action: 'assertText', text: assertVal });
      const runBtn = container.querySelector('#proof-run-btn') as HTMLButtonElement;
      runBtn.disabled = true;
      runBtn.textContent = 'Running...';
      try {
        const isUrl = /^(https?:|file:)/i.test(subject);
        const res = await api.runAppProof({
          action: 'capture',
          ...(isUrl ? { url: subject } : { htmlFile: subject }),
          steps,
        });
        selectedProofIdx = 0;
        selectedFrameIdx = Math.max(0, (((res['proof'] as ProofRecord | undefined)?.frames.length ?? 1) - 1));
        onToast(String(res['summary'] ?? 'Proof captured.'));
        await draw();
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
        runBtn.disabled = false;
        runBtn.textContent = 'Run Visual Proof';
      }
    });

    for (const btn of container.querySelectorAll<HTMLButtonElement>('.proof-select-btn')) {
      btn.addEventListener('click', () => {
        selectedProofIdx = Number(btn.dataset['proofIdx'] ?? 0);
        selectedFrameIdx = 0;
        void draw();
      });
    }

    const updateFrameDom = (idx: number): void => {
      if (activeProof === undefined || frames[idx] === undefined) return;
      selectedFrameIdx = idx;
      const frame = frames[idx]!;
      const img = container.querySelector('#proof-frame-img') as HTMLImageElement | null;
      const label = container.querySelector('#proof-frame-label') as HTMLElement | null;
      if (img !== null) {
        img.src = frame.imageDataUrl;
        img.alt = frame.label;
      }
      if (label !== null) {
        label.textContent = `Step ${frame.index + 1}/${frames.length}: ${frame.label}`;
      }
      for (const b of container.querySelectorAll<HTMLButtonElement>('.proof-step-btn')) {
        b.classList.toggle('active', Number(b.dataset['frameIdx'] ?? -1) === idx);
      }
    };

    for (const btn of container.querySelectorAll<HTMLButtonElement>('.proof-step-btn')) {
      btn.addEventListener('click', () => {
        stopPlay();
        updateFrameDom(Number(btn.dataset['frameIdx'] ?? 0));
      });
    }

    const playBtn = container.querySelector('#proof-play-btn') as HTMLButtonElement | null;
    playBtn?.addEventListener('click', () => {
      if (playTimer !== undefined) {
        stopPlay();
        playBtn.textContent = 'Play Steps';
        return;
      }
      playBtn.textContent = 'Stop';
      let cursor = (selectedFrameIdx + 1) % frames.length;
      updateFrameDom(cursor);
      playTimer = window.setInterval(() => {
        if (!document.body.contains(container)) {
          stopPlay();
          return;
        }
        cursor = (cursor + 1) % frames.length;
        updateFrameDom(cursor);
      }, 1200);
    });

    container.querySelector('#proof-copy-md-btn')?.addEventListener('click', async () => {
      if (activeProof === undefined) return;
      try {
        await navigator.clipboard.writeText(activeProof.markdownSummary);
        onToast('Copied PR markdown summary.');
      } catch {
        onToast('Could not copy to clipboard.');
      }
    });

    container.querySelector('#proof-export-html-btn')?.addEventListener('click', async () => {
      if (activeProof === undefined) return;
      try {
        const res = await api.runAppProof({ action: 'export', proofId: activeProof.id });
        onToast(String(res['summary'] ?? 'Exported standalone HTML proof.'));
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    });

    container.querySelector('#proof-undo-btn')?.addEventListener('click', async () => {
      try {
        const res = (await api.undoSession('both', false)) as { summary?: string };
        onToast(res.summary ?? 'Rewound last turn.');
        await draw();
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    });

    container.querySelector('#proof-redo-btn')?.addEventListener('click', async () => {
      try {
        const res = (await api.undoSession('both', true)) as { summary?: string };
        onToast(res.summary ?? 'Redid undone turn.');
        await draw();
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    });

    container.querySelector('#lane-create-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const name = (container.querySelector('#lane-name-input') as HTMLInputElement).value.trim();
      const prompt = (container.querySelector('#lane-prompt-input') as HTMLInputElement).value.trim();
      if (name === '') {
        onToast('Enter a lane name.');
        return;
      }
      try {
        const res = await api.mutateWorktree(
          prompt !== ''
            ? { action: 'run', name, prompt, includePullRequests: false }
            : { action: 'create', name, includePullRequests: false },
        );
        onToast(String(res['summary'] ?? `Created lane ${name}.`));
        await draw();
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    });

    for (const btn of container.querySelectorAll<HTMLButtonElement>('.branch-switch-btn')) {
      btn.addEventListener('click', async () => {
        const sessionId = btn.dataset['sessionId'];
        if (!sessionId) return;
        try {
          await api.resumeSession(sessionId);
          onToast(`Switched to branch session ${sessionId}.`);
          await draw();
        } catch (err) {
          onToast(err instanceof Error ? err.message : String(err));
        }
      });
    }

    container.querySelector('#proof-fork-btn')?.addEventListener('click', async () => {
      try {
        const res = (await api.forkSession()) as { summary?: string };
        onToast(res.summary ?? 'Created forked session branch.');
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err));
      }
    });

    for (const btn of container.querySelectorAll<HTMLButtonElement>('.lane-proof-btn')) {
      btn.addEventListener('click', async () => {
        const lane = btn.dataset['lane'];
        if (!lane) return;
        const subjectInput = (container.querySelector('#proof-subject-input') as HTMLInputElement | null)?.value.trim() ?? '';
        const subject = subjectInput || activeProof?.label || '';
        if (subject === '') {
          onToast('Enter an HTML file or localhost URL in the proof bar first.');
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Checking...';
        try {
          const isUrl = /^(https?:|file:)/i.test(subject);
          const res = await api.runAppProof({
            action: 'capture',
            lane,
            ...(isUrl ? { url: subject } : { htmlFile: subject }),
          });
          onToast(String(res['summary'] ?? `Verified lane ${lane}.`));
          await draw();
        } catch (err) {
          onToast(err instanceof Error ? err.message : String(err));
          btn.disabled = false;
          btn.textContent = 'Verify in Chrome';
        }
      });
    }

    for (const btn of container.querySelectorAll<HTMLButtonElement>('.lane-check-btn')) {
      btn.addEventListener('click', async () => {
        const branch = btn.dataset['branch'];
        if (!branch) return;
        try {
          const res = await api.mutateWorktree({ action: 'apply', path: branch, dryRun: true });
          onToast(String(res['summary'] ?? 'Checked merge status.'));
        } catch (err) {
          onToast(err instanceof Error ? err.message : String(err));
        }
      });
    }

    for (const btn of container.querySelectorAll<HTMLButtonElement>('.lane-apply-btn')) {
      btn.addEventListener('click', async () => {
        const branch = btn.dataset['branch'];
        if (!branch) return;
        try {
          const res = await api.mutateWorktree({ action: 'apply', path: branch, dryRun: false });
          onToast(String(res['summary'] ?? 'Applied lane branch.'));
          await draw();
        } catch (err) {
          onToast(err instanceof Error ? err.message : String(err));
        }
      });
    }
  };

  await draw();
};
