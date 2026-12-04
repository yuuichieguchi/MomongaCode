import type { InspectorContextCategory, InspectorDiagnosticSeverity, InspectorRequestCacheDiff, InspectorTab } from '@momonga/protocol';

export const INSPECTOR_TAB_TITLES: Readonly<Record<InspectorTab, string>> = {
  overview: 'Overview',
  context: 'Context',
  memory: 'Memory',
  usage: 'Usage',
  execution: 'Execution',
};

const STACK_GLYPHS = ['█', '▓', '▒', '▪', '·'] as const;
const SPARK_GLYPHS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const;
export const INSPECTOR_TOOL_COL_WIDTH = 14;

export const truncateText = (text: string, maxWidth: number): string => {
  if (maxWidth <= 0) return '';
  const clean = text.replace(/[\r\n]+/g, ' ');
  if (clean.length <= maxWidth) return clean;
  if (maxWidth === 1) return '…';
  return `${clean.slice(0, maxWidth - 1)}…`;
};

export const formatTokens = (value: number | null | undefined): string =>
  value === null || value === undefined ? 'N/A' : value.toLocaleString('en-US');

export const formatPercent = (ratio: number | null | undefined): string =>
  ratio === null || ratio === undefined || !Number.isFinite(ratio) ? 'N/A' : `${(ratio * 100).toFixed(1)}%`;

export const windowShareOf = (tokens: number, contextWindow: number | null | undefined): number | null =>
  contextWindow !== null && contextWindow !== undefined && contextWindow > 0 ? tokens / contextWindow : null;

export const formatUsd = (amount: number | null | undefined, estimated = false): string => {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return 'N/A';
  const digits = amount > 0 && amount < 0.01 ? 4 : 3;
  return `$${amount.toFixed(digits)}${estimated ? ' (est)' : ''}`;
};

export const formatDuration = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return 'N/A';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
};

export const formatTimestamp = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return 'N/A';
  const date = new Date(ms);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
};

export const renderProgressBar = (ratio: number | null | undefined, width: number): string => {
  const inner = Math.max(8, Math.min(40, width));
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) {
    return `[${'░'.repeat(inner)}] N/A`;
  }
  const clamped = Math.max(0, Math.min(1, ratio));
  const filled = Math.round(clamped * inner);
  return `[${'█'.repeat(filled)}${'░'.repeat(inner - filled)}] ${(clamped * 100).toFixed(1)}%`;
};

export const renderStackedBar = (categories: readonly InspectorContextCategory[], width: number, contextWindow?: number | null): string => {
  const inner = Math.max(10, Math.min(48, width));
  if (contextWindow === null || contextWindow === undefined || contextWindow <= 0) {
    return `[${'░'.repeat(inner)}] N/A`;
  }
  const positive = categories.filter((c) => c.tokens > 0);
  if (positive.length === 0) return `[${'░'.repeat(inner)}]`;

  const rawSpans = positive.map((cat) => Math.round((cat.tokens / contextWindow) * inner));
  const sumSpans = rawSpans.reduce((acc, n) => acc + n, 0);
  if (sumSpans === 0) {
    let maxIdx = 0;
    for (let i = 1; i < positive.length; i += 1) {
      if (positive[i]!.tokens > positive[maxIdx]!.tokens) maxIdx = i;
    }
    rawSpans[maxIdx] = 1;
  }

  const chars: string[] = [];
  for (let i = 0; i < positive.length && chars.length < inner; i += 1) {
    const glyph = STACK_GLYPHS[i % STACK_GLYPHS.length]!;
    const span = Math.min(inner - chars.length, Math.max(0, rawSpans[i]!));
    for (let j = 0; j < span; j += 1) chars.push(glyph);
  }
  while (chars.length < inner) chars.push('░');
  return `[${chars.join('')}]`;
};

export const renderSparkline = (values: readonly (number | null)[], width: number): string => {
  const slice = values.slice(-Math.max(4, width));
  const numeric = slice.filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0);
  if (numeric.length === 0) return 'N/A';
  const max = Math.max(...numeric, 1);
  return slice
    .map((value) => {
      if (value === null || !Number.isFinite(value) || value < 0) return '·';
      const idx = Math.min(SPARK_GLYPHS.length - 1, Math.floor((value / max) * (SPARK_GLYPHS.length - 1)));
      return SPARK_GLYPHS[idx]!;
    })
    .join('');
};

export const badgeForSeverity = (severity: InspectorDiagnosticSeverity): string => {
  if (severity === 'critical') return '[CRIT]';
  if (severity === 'warning') return '[WARN]';
  return '[INFO]';
};

export const badgeForCondition = (state: string): string => {
  if (state === 'passed') return '[PASS]';
  if (state === 'failed' || state === 'timed_out' || state === 'spawn_error' || state === 'cancelled') return '[FAIL]';
  if (state === 'running') return '[RUN ]';
  if (state === 'stale') return '[STAL]';
  return '[SKIP]';
};

export const badgeForToolStatus = (status: string): string => {
  if (status === 'completed') return '[OK  ]';
  if (status === 'failed') return '[FAIL]';
  if (status === 'denied') return '[DENY]';
  if (status === 'awaiting_approval') return '[HOLD]';
  if (status === 'awaiting_input') return '[WAIT]';
  if (status === 'running' || status === 'requested') return '[RUN ]';
  return '[RECN]';
};

export const visibleWindow = <T>(items: readonly T[], selected: number, maxRows: number): { start: number; rows: readonly T[] } => {
  if (maxRows <= 0 || items.length === 0) return { start: 0, rows: [] };
  const height = maxRows;
  if (items.length <= height) return { start: 0, rows: items };
  const clamped = Math.max(0, Math.min(selected, items.length - 1));
  const start = Math.max(0, Math.min(items.length - height, clamped - Math.floor(height / 2)));
  return { start, rows: items.slice(start, start + height) };
};

const cacheStatsText = (diff: InspectorRequestCacheDiff): string => {
  if (diff.cachedInputTokens === null) return 'read=not reported';
  const parts = [`read=${formatTokens(diff.cachedInputTokens)}`];
  if (diff.cacheWriteInputTokens !== null) parts.push(`write=${formatTokens(diff.cacheWriteInputTokens)}`);
  if (diff.uncachedInputTokens !== null) parts.push(`uncached=${formatTokens(diff.uncachedInputTokens)}`);
  return parts.join(', ');
};

export const formatCacheDiffBadge = (diff: InspectorRequestCacheDiff | undefined): string => {
  if (diff === undefined) return '';
  switch (diff.kind) {
    case 'warmup':
      return '[WARM]';
    case 'preserved':
      return '[HIT]';
    case 'tools_changed':
      return '[BREAK:tools]';
    case 'item_changed':
      return `[BREAK:#${diff.itemDiff?.index ?? diff.preservedItems}]`;
    case 'unavailable':
      return '[N/A]';
  }
};

export const formatCacheDiffSummaryRow = (diff: InspectorRequestCacheDiff): string => {
  const cached = cacheStatsText(diff);
  switch (diff.kind) {
    case 'warmup':
      return `[WARM ] items=${diff.currentTotalItems}, tools=${diff.currentToolCount}  (${cached})`;
    case 'preserved':
      return `[HIT  ] kept=${diff.preservedItems}/${diff.previousTotalItems} (~${formatTokens(diff.preservedEstimatedTokens)} tok)  (${cached})`;
    case 'tools_changed': {
      const td = diff.toolDiff;
      const changed = [
        ...(td?.added ?? []).map((n) => `+${n}`),
        ...(td?.removed ?? []).map((n) => `-${n}`),
        ...(td?.modified ?? []).map((n) => `~${n}`),
      ];
      const summary = changed.length === 0 ? 'tools changed' : changed.join(', ');
      return `[BREAK] tools (${summary})  lost=~${formatTokens(diff.invalidatedEstimatedTokens)}t  (${diff.causes.join(',')})`;
    }
    case 'item_changed': {
      const idx = diff.itemDiff?.index ?? diff.preservedItems;
      const where = diff.itemDiff?.previousLabel ?? diff.itemDiff?.currentLabel ?? `item #${idx}`;
      const toolTag = cacheDiffToolSummaryTag(diff.itemDiff);
      return `[BREAK] item #${idx} (${where}${toolTag})  kept=${diff.preservedItems}/${diff.previousTotalItems} lost=~${formatTokens(diff.invalidatedEstimatedTokens)}t  (${diff.causes.join(',')})`;
    }
    case 'unavailable':
      return `[N/A  ] body not recorded${diff.causes.length > 0 ? ` (${diff.causes.join(',')})` : ''}`;
  }
};

const cacheDiffToolSummaryTag = (itemDiff: InspectorRequestCacheDiff['itemDiff']): string => {
  const prev = itemDiff?.previousToolName;
  const curr = itemDiff?.currentToolName;
  if (prev === undefined && curr === undefined) return '';
  if (prev !== undefined && curr !== undefined && prev !== curr) return `, tool=${prev}->${curr}`;
  return `, tool=${prev ?? curr}`;
};

const cacheDiffToolDetailText = (itemDiff: InspectorRequestCacheDiff['itemDiff']): string | undefined => {
  const prev = itemDiff?.previousToolName;
  const curr = itemDiff?.currentToolName;
  if (prev === undefined && curr === undefined) return undefined;
  return prev === curr ? prev : `${prev ?? '(none)'} -> ${curr ?? '(none)'}`;
};

export const formatCacheBoundaryLines = (diff: InspectorRequestCacheDiff): string[] => {
  const lines: string[] = [];
  switch (diff.kind) {
    case 'warmup':
      lines.push(`--- warmup request (no previous request; ${diff.currentTotalItems} items, ${diff.currentToolCount} tools) ---`);
      lines.push(`Cache    : ${cacheStatsText(diff)}`);
      break;
    case 'preserved':
      lines.push(`--- cached prefix: preserved ${diff.preservedItems}/${diff.previousTotalItems} items (~${formatTokens(diff.preservedEstimatedTokens)} tok) ---`);
      lines.push(`Appended : +${Math.max(0, diff.currentTotalItems - diff.preservedItems)} new item(s)`);
      lines.push(`Cache    : ${cacheStatsText(diff)}`);
      break;
    case 'tools_changed': {
      const td = diff.toolDiff;
      lines.push(`--- DIVERGED AT TOOLS (before item #0) ---`);
      lines.push(`Causes   : ${diff.causes.join(', ')}`);
      if (td !== undefined) {
        if (td.added.length > 0) lines.push(`Added    : ${td.added.join(', ')}`);
        if (td.removed.length > 0) lines.push(`Removed  : ${td.removed.join(', ')}`);
        if (td.modified.length > 0) lines.push(`Modified : ${td.modified.join(', ')}`);
      }
      lines.push(`Impact   : invalidated ~${formatTokens(diff.invalidatedEstimatedTokens)} est. tokens (${diff.previousTotalItems} items + tools)`);
      lines.push(`Cache    : ${cacheStatsText(diff)}`);
      break;
    }
    case 'item_changed': {
      const idx = diff.itemDiff?.index ?? diff.preservedItems;
      const prevLabel = diff.itemDiff?.previousLabel ?? '(missing)';
      const currLabel = diff.itemDiff?.currentLabel ?? '(removed)';
      lines.push(`--- cached prefix: preserved ${diff.preservedItems} item(s) 0..${Math.max(0, diff.preservedItems - 1)} (~${formatTokens(diff.preservedEstimatedTokens)} tok) ---`);
      lines.push(`--- DIVERGED AT item #${idx} (${prevLabel} -> ${currLabel}) ---`);
      const toolDetail = cacheDiffToolDetailText(diff.itemDiff);
      if (toolDetail !== undefined) lines.push(`Tool     : ${toolDetail}`);
      lines.push(`Causes   : ${diff.causes.join(', ')}`);
      lines.push(`Prev     : ${diff.itemDiff?.previousPreview ?? '(none)'}`);
      lines.push(`Curr     : ${diff.itemDiff?.currentPreview ?? '(removed)'}`);
      lines.push(`Impact   : kept ${diff.preservedItems}/${diff.previousTotalItems} items; invalidated ~${formatTokens(diff.invalidatedEstimatedTokens)} est. tokens`);
      lines.push(`Cache    : ${cacheStatsText(diff)}`);
      break;
    }
    case 'unavailable':
      lines.push(`Wire boundary unavailable (request body not recorded)`);
      if (diff.causes.length > 0) lines.push(`Causes   : ${diff.causes.join(', ')}`);
      lines.push(`Cache    : ${cacheStatsText(diff)}`);
      break;
  }
  return lines;
};
