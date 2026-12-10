const FONT_SANS = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

const escapeXml = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const svg = (width: number, height: number, body: string): string =>
  `<figure class="diagram-frame" aria-hidden="true"><svg class="diagram" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" focusable="false">${body}</svg></figure>`;

const box = (x: number, y: number, w: number, h: number, stroke = 'var(--line-strong)', fill = 'var(--page-background)', accent?: string): string =>
  [
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="1"/>`,
    accent === undefined
      ? ''
      : `<circle cx="${x + 13}" cy="${y + 13}" r="5.5" fill="none" stroke="${accent}" stroke-opacity="0.28" stroke-width="1"/><circle cx="${x + 13}" cy="${y + 13}" r="2.75" fill="${accent}"/>`,
  ].join('');

const label = (x: number, y: number, text: string, options: { size?: number; weight?: number; fill?: string; mono?: boolean; anchor?: 'start' | 'middle' | 'end' } = {}): string => {
  const size = options.size ?? 13;
  const weight = options.weight ?? 600;
  const fill = options.fill ?? 'var(--page-text)';
  const font = options.mono === true ? FONT_MONO : FONT_SANS;
  const anchor = options.anchor ?? 'middle';
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" dominant-baseline="central" font-family="${escapeXml(font)}" font-size="${size}" font-weight="${weight}" fill="${escapeXml(fill)}">${escapeXml(text)}</text>`;
};

const arrowDefs = (prefix: string): string =>
  `<defs><marker id="${prefix}-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--notice)"/></marker><marker id="${prefix}-arr-accent" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--banner-membrane)"/></marker></defs>`;

const roundOrthogonalPath = (d: string, radius = 8): string => {
  const tokens = d.trim().split(/\s+/);
  if (tokens[0] !== 'M' || tokens.length < 9 || tokens.length % 3 !== 0) return d;
  const points: [number, number][] = [];
  for (let i = 0; i < tokens.length; i += 3) {
    const cmd = tokens[i];
    if ((i === 0 && cmd !== 'M') || (i > 0 && cmd !== 'L')) return d;
    const x = Number(tokens[i + 1]);
    const y = Number(tokens[i + 2]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return d;
    points.push([x, y]);
  }
  const first = points[0]!;
  const parts: string[] = [`M ${first[0]} ${first[1]}`];
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const next = points[i + 1]!;
    const dx1 = curr[0] - prev[0];
    const dy1 = curr[1] - prev[1];
    const len1 = Math.hypot(dx1, dy1);
    const dx2 = next[0] - curr[0];
    const dy2 = next[1] - curr[1];
    const len2 = Math.hypot(dx2, dy2);
    const r = Math.min(radius, len1 / 2, len2 / 2);
    if (r <= 0) {
      parts.push(`L ${curr[0]} ${curr[1]}`);
      continue;
    }
    const ax = Number((curr[0] - (dx1 / len1) * r).toFixed(2));
    const ay = Number((curr[1] - (dy1 / len1) * r).toFixed(2));
    const bx = Number((curr[0] + (dx2 / len2) * r).toFixed(2));
    const by = Number((curr[1] + (dy2 / len2) * r).toFixed(2));
    parts.push(`L ${ax} ${ay} Q ${curr[0]} ${curr[1]} ${bx} ${by}`);
  }
  const last = points[points.length - 1]!;
  parts.push(`L ${last[0]} ${last[1]}`);
  return parts.join(' ');
};

const line = (prefix: string, x1: number, y1: number, x2: number, y2: number, accent = false): string =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${accent ? 'var(--banner-membrane)' : 'var(--notice)'}" stroke-width="1.35" stroke-linecap="round" marker-end="url(#${prefix}-${accent ? 'arr-accent' : 'arr'})"/>`;

const pathArrow = (prefix: string, d: string, stroke = 'var(--notice)', dashed = false, accent = false): string =>
  `<path d="${roundOrthogonalPath(d)}" fill="none" stroke="${stroke}" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"${dashed ? ' stroke-dasharray="4 4"' : ''} marker-end="url(#${prefix}-${accent ? 'arr-accent' : 'arr'})"/>`;

export const architectureDiagram = (): string => {
  const p = 'arch';
  return svg(
    860,
    370,
    [
      arrowDefs(p),
      box(250, 16, 360, 56, 'var(--banner-membrane)', 'var(--page-background)', 'var(--banner-membrane)'),
      label(430, 36, 'CLI  ·  Terminal UI  ·  ACP Server', { size: 14, weight: 700 }),
      label(430, 55, 'packages/cli', { size: 11.5, weight: 500, fill: 'var(--code)', mono: true }),

      line(p, 430, 72, 430, 104, true),

      box(250, 108, 360, 56, 'var(--banner-fur)', 'var(--page-background)', 'var(--banner-fur)'),
      label(430, 128, 'Daemon Supervisor', { size: 14, weight: 700 }),
      label(430, 147, 'packages/supervisor  ·  versioned generations', { size: 11.5, weight: 500, fill: 'var(--notice)', mono: true }),

      pathArrow(p, 'M 350 164 L 350 184 L 220 184 L 220 202', 'var(--banner-membrane)', false, true),
      pathArrow(p, 'M 510 164 L 510 184 L 640 184 L 640 202', 'var(--banner-membrane)', false, true),

      box(32, 206, 376, 72, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-membrane)'),
      label(220, 227, 'Runtime  (sessions & tool loop)', { size: 13.5, weight: 700 }),
      label(220, 246, 'packages/runtime', { size: 11.5, weight: 500, fill: 'var(--code)', mono: true }),
      label(220, 264, 'context · memory · policy · sandbox · tools · mcp', { size: 11, weight: 500, fill: 'var(--notice)', mono: true }),

      box(452, 206, 376, 72, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-fur)'),
      label(640, 227, 'Gateway  (routing, retries, probing)', { size: 13.5, weight: 700 }),
      label(640, 246, 'packages/gateway', { size: 11.5, weight: 500, fill: 'var(--code)', mono: true }),
      label(640, 264, 'Ollama · Anthropic · OpenAI · Responses · fm', { size: 11, weight: 500, fill: 'var(--notice)', mono: true }),

      line(p, 408, 242, 448, 242, true),

      line(p, 150, 278, 150, 304, false),
      line(p, 430, 278, 430, 304, false),
      line(p, 710, 278, 710, 304, false),

      box(32, 308, 248, 48, 'var(--line-subtle)', 'var(--page-background)'),
      label(156, 325, 'State Store', { size: 12.5, weight: 700 }),
      label(156, 343, 'packages/store  ·  ~/.momonga/state', { size: 10.5, weight: 500, fill: 'var(--notice)', mono: true }),

      box(306, 308, 248, 48, 'var(--line-subtle)', 'var(--page-background)'),
      label(430, 325, 'Verify & Eval', { size: 12.5, weight: 700 }),
      label(430, 343, 'Z3 policy · eval bench · TLA+ specs', { size: 10.5, weight: 500, fill: 'var(--notice)', mono: true }),

      box(580, 308, 248, 48, 'var(--line-subtle)', 'var(--page-background)'),
      label(704, 325, 'Observability & Config', { size: 12.5, weight: 700 }),
      label(704, 343, 'traces · cost · OTLP · layered config', { size: 10.5, weight: 500, fill: 'var(--notice)', mono: true }),
    ].join(''),
  );
};

export const memoryLoopDiagram = (): string => {
  const p = 'mem';
  return svg(
    860,
    180,
    [
      arrowDefs(p),
      box(20, 34, 178, 86, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-membrane)'),
      label(109, 60, '1. Recorded Events', { size: 12.5, weight: 700 }),
      label(109, 82, 'Verified runs propose', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(109, 98, 'facts & procedures', { size: 11, weight: 400, fill: 'var(--text-body)' }),

      line(p, 198, 77, 228, 77, true),

      box(232, 34, 184, 86, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-fur)'),
      label(324, 60, '2. Review & Evidence', { size: 12.5, weight: 700 }),
      label(324, 82, 'Accept / reject queue', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(324, 98, 'SHA-256 stale check', { size: 11, weight: 500, fill: 'var(--code)', mono: true }),

      line(p, 416, 77, 446, 77, true),

      box(450, 34, 184, 86, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-membrane)'),
      label(542, 60, '3. Adaptive Budget', { size: 12.5, weight: 700 }),
      label(542, 82, 'Every 20 runs: 1/16–1/2', { size: 11, weight: 500, fill: 'var(--code)', mono: true }),
      label(542, 98, '<25% halve · >75% double', { size: 11, weight: 400, fill: 'var(--text-body)' }),

      line(p, 634, 77, 664, 77, true),

      box(668, 34, 172, 86, 'var(--line-strong)', 'var(--page-background)', 'var(--success)'),
      label(754, 60, '4. Prompt Context', { size: 12.5, weight: 700 }),
      label(754, 82, 'Rules + memory +', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(754, 98, 'searchable history', { size: 11, weight: 400, fill: 'var(--text-body)' }),

      pathArrow(p, 'M 754 120 L 754 156 L 542 156 L 542 124', 'var(--notice)', true, false),
      label(648, 146, 'usage feedback', { size: 11, weight: 500, fill: 'var(--notice)', mono: true }),
    ].join(''),
  );
};

export const daemonHandoverDiagram = (): string => {
  const p = 'upd';
  return svg(
    860,
    182,
    [
      arrowDefs(p),
      box(20, 56, 200, 70, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-membrane)'),
      label(120, 82, 'momonga update', { size: 13, weight: 700, mono: true }),
      label(120, 104, 'Verify sig + SHA-256', { size: 11, weight: 400, fill: 'var(--text-body)' }),

      pathArrow(p, 'M 220 76 L 266 76 L 266 48 L 296 48', 'var(--banner-membrane)', false, true),
      pathArrow(p, 'M 220 106 L 266 106 L 266 134 L 296 134', 'var(--notice)', false, false),

      box(300, 16, 268, 64, 'var(--success)', 'var(--page-background)', 'var(--success)'),
      label(434, 39, 'New-version daemon starts', { size: 13, weight: 700 }),
      label(434, 59, 'Serves all new requests immediately', { size: 11, weight: 400, fill: 'var(--text-body)' }),

      line(p, 568, 48, 608, 48, true),

      box(612, 16, 228, 64, 'var(--line-subtle)', 'var(--page-background)'),
      label(726, 39, 'Active generation', { size: 12.5, weight: 700, fill: 'var(--success)' }),
      label(726, 59, 'Zero downtime', { size: 11, weight: 500, fill: 'var(--notice)', mono: true }),

      box(300, 102, 268, 64, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-fur)'),
      label(434, 125, 'Previous daemon (retiring)', { size: 13, weight: 700 }),
      label(434, 145, 'Finishes in-flight steps & jobs', { size: 11, weight: 400, fill: 'var(--text-body)' }),

      line(p, 568, 134, 608, 134, false),

      box(612, 102, 228, 64, 'var(--line-subtle)', 'var(--page-background)'),
      label(726, 125, 'Exits cleanly on its own', { size: 12.5, weight: 700 }),
      label(726, 145, 'Old sessions prompt reopen', { size: 11, weight: 400, fill: 'var(--notice)' }),
    ].join(''),
  );
};

export const verificationLoopDiagram = (): string => {
  const p = 'ver';
  return svg(
    860,
    196,
    [
      arrowDefs(p),
      box(20, 32, 168, 68, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-membrane)'),
      label(104, 56, 'Model stops', { size: 13, weight: 700 }),
      label(104, 77, 'Claims task done', { size: 11, weight: 400, fill: 'var(--text-body)' }),

      line(p, 188, 66, 224, 66, true),

      box(228, 32, 232, 68, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-fur)'),
      label(344, 56, 'Runtime runs checks', { size: 13, weight: 700 }),
      label(344, 77, 'In sandbox (not model evidence)', { size: 11, weight: 400, fill: 'var(--text-body)' }),

      pathArrow(p, 'M 460 52 L 548 52', 'var(--success)', false, false),
      label(504, 38, 'all pass', { size: 11, weight: 600, fill: 'var(--success)', mono: true }),

      box(552, 22, 288, 60, 'var(--success)', 'var(--page-background)', 'var(--success)'),
      label(696, 44, 'COMPLETED', { size: 13, weight: 700, fill: 'var(--success)', mono: true }),
      label(696, 63, 'Verified · eligible to propose memories', { size: 11, weight: 400, fill: 'var(--text-body)' }),

      pathArrow(p, 'M 460 80 L 502 80 L 502 146 L 548 146', 'var(--error)', false, false),
      label(504, 164, 'no change', { size: 10.5, weight: 600, fill: 'var(--error)', mono: true }),

      box(552, 114, 288, 62, 'var(--line-strong)', 'var(--page-background)', 'var(--error)'),
      label(696, 137, 'STOPPED (conditions_unmet)', { size: 12.5, weight: 700, fill: 'var(--error)', mono: true }),
      label(696, 157, 'Names unmet checks · exits non-zero', { size: 11, weight: 400, fill: 'var(--text-body)' }),

      pathArrow(p, 'M 344 100 L 344 156 L 104 156 L 104 104', 'var(--banner-membrane)', true, true),
      label(224, 144, 'failed & workspace changed → retry', { size: 11, weight: 500, fill: 'var(--banner-membrane)', mono: true }),
    ].join(''),
  );
};

export const memoryProvenanceDiagram = (): string => {
  const p = 'prov';
  return svg(
    860,
    206,
    [
      arrowDefs(p),
      // Trusted path (top)
      box(20, 20, 204, 68, 'var(--success)', 'var(--page-background)', 'var(--success)'),
      label(122, 44, 'Clean untainted run', { size: 13, weight: 700, fill: 'var(--success)' }),
      label(122, 66, 'Workspace files + verified checks', { size: 11, weight: 400, fill: 'var(--text-body)' }),

      line(p, 224, 54, 286, 54, true),

      box(290, 20, 232, 68, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-membrane)'),
      label(406, 44, 'authority: trusted_run', { size: 12.5, weight: 700, mono: true }),
      label(406, 66, 'Eligible for review & auto review', { size: 11, weight: 400, fill: 'var(--text-body)' }),

      // Tainted path (bottom)
      box(20, 114, 204, 72, 'var(--warning)', 'var(--page-background)', 'var(--warning)'),
      label(122, 138, 'Untrusted input ingested', { size: 13, weight: 700, fill: 'var(--warning)' }),
      label(122, 158, 'MCP · network · outside read', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(122, 174, 'or previously tainted note', { size: 11, weight: 400, fill: 'var(--notice)' }),

      line(p, 224, 150, 286, 150, false),

      box(290, 114, 232, 72, 'var(--warning)', 'var(--page-background)', 'var(--warning)'),
      label(406, 138, 'authority: tainted', { size: 12.5, weight: 700, fill: 'var(--warning)', mono: true }),
      label(406, 158, 'Excluded from auto review', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(406, 174, 'Needs /memory review or clean match', { size: 10.5, weight: 500, fill: 'var(--code)', mono: true }),

      // Convergence into HMAC seal
      pathArrow(p, 'M 522 54 L 560 54 L 560 88 L 592 88', 'var(--banner-membrane)', false, true),
      pathArrow(p, 'M 522 150 L 560 150 L 560 118 L 592 118', 'var(--notice)', false, false),

      box(596, 36, 244, 132, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-fur)'),
      label(718, 64, 'HMAC-SHA256 Chain', { size: 13.5, weight: 700 }),
      label(718, 86, 'OS credential store subkey', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(718, 108, 'PoEM ledger + file SHA-256', { size: 11, weight: 500, fill: 'var(--code)', mono: true }),
      label(718, 134, 'Tampered → fail closed', { size: 11.5, weight: 700, fill: 'var(--error)' }),
      label(718, 153, '/memory verify · MemoryVerify', { size: 10.5, weight: 500, fill: 'var(--notice)', mono: true }),
    ].join(''),
  );
};

export const memoryAutoReviewDiagram = (): string => {
  const p = 'arev';
  return svg(
    860,
    218,
    [
      arrowDefs(p),
      // Queue
      box(20, 62, 184, 86, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-membrane)'),
      label(112, 86, 'Waiting Candidate', { size: 13, weight: 700 }),
      label(112, 108, 'Trusted folder · idle', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(112, 127, 'Untainted notes only', { size: 10.5, weight: 500, fill: 'var(--code)', mono: true }),

      line(p, 204, 105, 248, 105, true),

      // Judge
      box(252, 54, 224, 102, 'var(--banner-fur)', 'var(--page-background)', 'var(--banner-fur)'),
      label(364, 79, 'Judging Model', { size: 13.5, weight: 700 }),
      label(364, 101, 'Session model, choice-only,', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(364, 118, 'or offline CPU guard', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(364, 139, 'Judged once · run budget', { size: 10.5, weight: 500, fill: 'var(--notice)', mono: true }),

      // Branch 1: Kept
      pathArrow(p, 'M 476 80 L 516 80 L 516 44 L 552 44', 'var(--success)', false, false),
      box(556, 14, 284, 58, 'var(--success)', 'var(--page-background)', 'var(--success)'),
      label(698, 35, 'Safe + high confidence → Kept', { size: 12.5, weight: 700, fill: 'var(--success)' }),
      label(698, 55, 'Active memory · one-line notice', { size: 11, weight: 400, fill: 'var(--text-body)' }),

      // Branch 2: Waiting
      pathArrow(p, 'M 476 105 L 552 105', 'var(--warning)', false, false),
      box(556, 80, 284, 58, 'var(--warning)', 'var(--page-background)', 'var(--warning)'),
      label(698, 101, 'Any other verdict → Waiting', { size: 12.5, weight: 700, fill: 'var(--warning)' }),
      label(698, 121, 'Low confidence / unsafe / error · never rejects', { size: 10.5, weight: 400, fill: 'var(--text-body)' }),

      // Branch 3: Human override
      pathArrow(p, 'M 476 132 L 516 132 L 516 174 L 552 174', 'var(--banner-membrane)', true, true),
      box(556, 146, 284, 58, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-membrane)'),
      label(698, 167, 'Your decision always wins', { size: 12.5, weight: 700 }),
      label(698, 187, 'Accept, reject, delete, or /memory promote', { size: 10.5, weight: 500, fill: 'var(--code)', mono: true }),
    ].join(''),
  );
};

export const evolvingOraclesDiagram = (): string => {
  const p = 'eo';
  return svg(
    860,
    190,
    [
      arrowDefs(p),
      // Step 1: git history
      box(20, 30, 180, 90, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-fur)'),
      label(110, 56, 'Git history', { size: 13, weight: 700 }),
      label(110, 77, 'Up to 30 recent commits', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(110, 97, 'Non-blocking warm-up', { size: 10.5, weight: 500, fill: 'var(--notice)' }),

      // Step 2: mine and backtest
      box(236, 30, 214, 90, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-membrane)'),
      label(343, 56, 'Mine & backtest', { size: 13, weight: 700 }),
      label(343, 77, '3 deterministic predicates', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(343, 97, 'Promote only zero false positives', { size: 10.5, weight: 500, fill: 'var(--notice)' }),

      // Step 3: stage 1 gate
      box(486, 30, 170, 90, 'var(--success)', 'var(--page-background)', 'var(--success)'),
      label(571, 56, 'Stage 1 gate', { size: 13, weight: 700, fill: 'var(--success)' }),
      label(571, 77, 'Every run that edits files', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(571, 97, '.momonga/oracles.json', { size: 10.5, weight: 500, fill: 'var(--code)', mono: true }),

      line(p, 200, 75, 232, 75),
      line(p, 450, 75, 482, 75, true),

      // Branches
      pathArrow(p, 'M 656 60 L 676 60 L 676 44 L 700 44', 'var(--success)', false, false),
      box(704, 18, 136, 52, 'var(--success)', 'var(--page-background)', 'var(--success)'),
      label(772, 38, 'All rules pass', { size: 12, weight: 700, fill: 'var(--success)' }),
      label(772, 56, 'Silent · checks continue', { size: 10, weight: 400, fill: 'var(--text-body)' }),

      pathArrow(p, 'M 656 90 L 676 90 L 676 124 L 700 124', 'var(--warning)', false, false),
      box(704, 88, 136, 76, 'var(--warning)', 'var(--page-background)', 'var(--warning)'),
      label(772, 108, 'Rule violated', { size: 12, weight: 700, fill: 'var(--warning)' }),
      label(772, 127, 'Roll back this attempt', { size: 10, weight: 400, fill: 'var(--text-body)' }),
      label(772, 143, 'Retry up to 2 times', { size: 10, weight: 400, fill: 'var(--text-body)' }),

      // Human override
      pathArrow(p, 'M 704 152 L 571 152 L 571 124', 'var(--banner-membrane)', true, true),
      label(640, 172, '/oracle override <rule-id>', { size: 10.5, weight: 500, fill: 'var(--code)', mono: true }),
    ].join(''),
  );
};

export const formalVerificationDiagram = (): string => {
  const p = 'fv';
  return svg(
    860,
    212,
    [
      arrowDefs(p),
      // Top-left: Z3 & TLA+
      box(20, 18, 250, 78, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-membrane)'),
      label(145, 42, 'Z3 SMT & 44 TLA+ Specs', { size: 13, weight: 700 }),
      label(145, 63, 'Policy rules · VIGIL · SkillGuard', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(145, 81, 'Deny precedence & secret reachability', { size: 10.5, weight: 500, fill: 'var(--notice)' }),

      // Bottom-left: Crypto & Attestations
      box(20, 116, 250, 78, 'var(--line-strong)', 'var(--page-background)', 'var(--banner-fur)'),
      label(145, 140, 'Cryptographic Ledgers', { size: 13, weight: 700 }),
      label(145, 161, 'HMAC-chained PoEM & memory seals', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(145, 179, 'Ed25519 Proof-Carrying PRs', { size: 10.5, weight: 500, fill: 'var(--code)', mono: true }),

      // Middle-top: Skill evolution
      box(306, 18, 236, 78, 'var(--line-strong)', 'var(--page-background)', 'var(--success)'),
      label(424, 42, 'Least-Privilege Skills', { size: 13, weight: 700 }),
      label(424, 63, 'Clean runs → Z3-verified SKILL.md', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(424, 81, '/skills evolve · SkillEvolve', { size: 10.5, weight: 500, fill: 'var(--code)', mono: true }),

      // Middle-bottom: Live OS Sandbox
      box(306, 116, 236, 78, 'var(--line-strong)', 'var(--page-background)', 'var(--warning)'),
      label(424, 140, 'Live OS Isolation Checks', { size: 13, weight: 700 }),
      label(424, 161, 'Seatbelt · bubblewrap · Win MXC', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(424, 179, '/sandbox check · SandboxCheck', { size: 10.5, weight: 500, fill: 'var(--code)', mono: true }),

      // Arrows into right column
      pathArrow(p, 'M 270 57 L 302 57', 'var(--banner-membrane)', false, true),
      pathArrow(p, 'M 270 155 L 302 155', 'var(--notice)', false, false),
      pathArrow(p, 'M 542 57 L 572 57 L 572 90 L 598 90', 'var(--banner-membrane)', false, true),
      pathArrow(p, 'M 542 155 L 572 155 L 572 122 L 598 122', 'var(--notice)', false, false),

      // Right: Invocation surface
      box(602, 34, 238, 144, 'var(--success)', 'var(--page-background)', 'var(--success)'),
      label(721, 64, 'Ask in Plain Language', { size: 13.5, weight: 700, fill: 'var(--success)' }),
      label(721, 88, '9 built-in AI verification tools', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(721, 110, 'Same runtime safety boundaries', { size: 11, weight: 400, fill: 'var(--text-body)' }),
      label(721, 136, 'or /policy · /sandbox · /trace', { size: 10.5, weight: 500, fill: 'var(--code)', mono: true }),
      label(721, 156, '/memory verify · /skills evolve', { size: 10.5, weight: 500, fill: 'var(--notice)', mono: true }),
    ].join(''),
  );
};
