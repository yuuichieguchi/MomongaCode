import { Box, Text } from 'ink';
import { escapeTerminalLine, INSPECTOR_TABS } from '@momonga/protocol';
import type { InspectorDiagnostic, InspectorSnapshot, InspectorTab } from '@momonga/protocol';
import type { KeyTable } from '../keys/table.ts';
import { borderOf, styleOf } from '../screen/theme.ts';
import {
  INSPECTOR_TAB_TITLES,
  INSPECTOR_TOOL_COL_WIDTH,
  badgeForCondition,
  badgeForSeverity,
  badgeForToolStatus,
  formatCacheBoundaryLines,
  formatCacheDiffBadge,
  formatCacheDiffSummaryRow,
  formatDuration,
  formatPercent,
  formatTimestamp,
  formatTokens,
  formatUsd,
  renderProgressBar,
  renderSparkline,
  renderStackedBar,
  truncateText,
  visibleWindow,
  windowShareOf,
} from './format.ts';
import { filteredSortedContextItems, resolveSelectedIndex, tabHasSections } from './state.ts';
import type { InspectorUiState } from './state.ts';

export type InspectorViewProps = {
  readonly snapshot: InspectorSnapshot;
  readonly ui: InspectorUiState;
  readonly keys: KeyTable;
  readonly columns: number;
  readonly rows: number;
  readonly fullscreen: boolean;
};

const diagnosticStyle = (severity: InspectorDiagnostic['severity']) => {
  if (severity === 'critical' || severity === 'warning') return styleOf([severity === 'critical' ? 'error' : 'warning']);
  return styleOf(['notice']);
};

const hintSegment = (keys: KeyTable, action: Parameters<KeyTable['keyHint']>[0], fallbackLabel: string): string => {
  const hint = keys.keyHint(action);
  return hint === '' ? '' : `[${hint}] ${fallbackLabel}`;
};

const joinHints = (keys: KeyTable, actions: readonly Parameters<KeyTable['keyHint']>[0][]): string =>
  actions
    .map((action) => keys.keyHint(action))
    .filter((hint) => hint !== '')
    .join('/');

const hasDetailSupport = (ui: InspectorUiState): boolean =>
  (ui.tab === 'context' && (ui.contextSubView === 'explorer' || ui.contextSubView === 'compactions')) ||
  (ui.tab === 'memory' && (ui.memorySubView === 'active' || ui.memorySubView === 'all' || ui.memorySubView === 'trace')) ||
  (ui.tab === 'usage' && (ui.usageSubView === 'requests' || ui.usageSubView === 'cache')) ||
  (ui.tab === 'execution' && ui.executionSubView === 'tools');

export const inspectorFooterHints = (keys: KeyTable, ui: InspectorUiState): string => {
  if (ui.detail !== null) {
    return [hintSegment(keys, 'inspector.back', 'Back'), hintSegment(keys, 'inspector.close', 'Close')]
      .filter((part) => part !== '')
      .join('  ');
  }
  const lr = joinHints(keys, ['inspector.left', 'inspector.right']);
  const ud = joinHints(keys, ['inspector.up', 'inspector.down']);
  const parts: string[] = [];
  if (ui.focus === 'tabs') {
    if (lr !== '') parts.push(`[${lr}] Switch tab`);
    const downHint = keys.keyHint('inspector.down');
    if (downHint !== '' && tabHasSections(ui.tab)) parts.push(`[${downHint}] Sections`);
  } else if (ui.focus === 'section') {
    if (lr !== '') parts.push(`[${lr}] Switch section`);
    if (ud !== '') parts.push(`[${ud}] Tabs / List`);
  } else {
    if (ud !== '') parts.push(`[${ud}] Move`);
    if (ui.tab === 'context' && ui.contextSubView === 'breakdown') {
      parts.push(hintSegment(keys, 'inspector.openDetail', 'Explorer'));
    } else if (hasDetailSupport(ui)) {
      parts.push(hintSegment(keys, 'inspector.openDetail', 'Detail'));
    }
  }
  if (ui.tab === 'context') {
    parts.push(hintSegment(keys, 'inspector.sort', `Sort(${ui.contextSort})`));
    parts.push(hintSegment(keys, 'inspector.filter', `Filter(${ui.contextCategoryFilter})`));
    if (ui.focus === 'list' && ui.contextSubView === 'explorer') parts.push(hintSegment(keys, 'inspector.exclude', 'Toggle exclude'));
    parts.push(hintSegment(keys, 'inspector.compact', 'Compaction'));
  } else if (ui.tab === 'memory') {
    if (ui.focus === 'list' && ui.memorySubView !== 'lifecycle') {
      parts.push(hintSegment(keys, 'inspector.exclude', 'Exclude'));
      parts.push(hintSegment(keys, 'inspector.pin', 'Pin'));
      parts.push(hintSegment(keys, 'inspector.edit', 'Edit'));
      parts.push(hintSegment(keys, 'inspector.delete', 'Retire'));
    }
    parts.push(hintSegment(keys, 'inspector.search', 'Search'));
  } else if (ui.tab === 'execution' && ui.executionSubView === 'tools') {
    parts.push(hintSegment(keys, 'inspector.filter', `Filter(${ui.executionFilter})`));
  }
  parts.push(hintSegment(keys, 'inspector.refresh', 'Refresh'));
  parts.push(hintSegment(keys, 'inspector.close', 'Close'));
  return parts.filter((part) => part !== '').join('  ');
};

export const inspectorRowIdsFor = (snapshot: InspectorSnapshot, ui: InspectorUiState): string[] => {
  switch (ui.tab) {
    case 'overview':
      return [];
    case 'context':
      if (ui.contextSubView === 'compactions') return snapshot.context.compactions.map((c) => c.id);
      if (ui.contextSubView === 'breakdown') return snapshot.context.categories.filter((c) => c.tokens > 0).map((c) => c.key);
      return filteredSortedContextItems(snapshot, ui).map((item) => item.id);
    case 'memory':
      if (ui.memorySubView === 'active') return snapshot.memory.active.map((m) => m.id);
      if (ui.memorySubView === 'trace') return snapshot.memory.retrievalTrace?.candidates.map((c) => c.id) ?? [];
      if (ui.memorySubView === 'lifecycle') return [...snapshot.memory.lifecycle].reverse().map((e) => e.id);
      return filteredMemories(snapshot, ui).map((m) => m.id);
    case 'usage':
      if (ui.usageSubView === 'requests') return [...snapshot.usage.requests].reverse().map((r) => r.id);
      if (ui.usageSubView === 'cache') return [...(snapshot.usage.cache.diffs ?? [])].reverse().map((d) => d.requestId);
      if (ui.usageSubView === 'cost') return snapshot.usage.cost.byModel.map((m) => `${m.provider}:${m.model}`);
      return [];
    case 'execution':
      if (ui.executionSubView === 'verification') return snapshot.execution.completionConditions.map((c) => c.id);
      if (ui.executionSubView === 'plan') return snapshot.execution.plan.map((_, i) => `plan-${i}`);
      return filteredToolCalls(snapshot, ui).map((t) => t.callId);
  }
};

const filteredMemories = (snapshot: InspectorSnapshot, ui: Pick<InspectorUiState, 'memoryFilter'>) => {
  const excludedSet = new Set(snapshot.memory.sessionControls.excludedIds);
  const pinnedSet = new Set(snapshot.memory.sessionControls.pinnedIds);
  return snapshot.memory.allMemories.filter((m) => {
    if (ui.memoryFilter === 'all') return true;
    if (ui.memoryFilter === 'pinned') return pinnedSet.has(m.id);
    if (ui.memoryFilter === 'excluded') return excludedSet.has(m.id);
    return String(m.state) === ui.memoryFilter;
  });
};

const filteredToolCalls = (snapshot: InspectorSnapshot, ui: Pick<InspectorUiState, 'executionFilter'>) =>
  snapshot.execution.toolCalls.filter((call) => {
    if (ui.executionFilter === 'all') return true;
    if (ui.executionFilter === 'failed') return call.status === 'failed' || call.status === 'denied';
    if (ui.executionFilter === 'running') return call.status === 'running' || call.status === 'requested';
    return call.status === 'awaiting_approval' || call.status === 'awaiting_input';
  });

const safe = (text: string, width: number): string => truncateText(escapeTerminalLine(text), width);

const visibleHeaderSlice = (
  labels: readonly string[],
  activeIndex: number,
  maxWidth: number,
  gap: number,
): { start: number; end: number } => {
  if (labels.length === 0) return { start: 0, end: 0 };
  const clamped = Math.max(0, Math.min(activeIndex, labels.length - 1));
  let start = clamped;
  let end = clamped + 1;
  let used = labels[clamped]!.length;
  while (start > 0 || end < labels.length) {
    let grew = false;
    if (start > 0) {
      const add = labels[start - 1]!.length + gap;
      if (used + add <= maxWidth) {
        start -= 1;
        used += add;
        grew = true;
      }
    }
    if (end < labels.length) {
      const add = labels[end]!.length + gap;
      if (used + add <= maxWidth) {
        end += 1;
        used += add;
        grew = true;
      }
    }
    if (!grew) break;
  }
  return { start, end };
};

const renderDetailPanel = (snapshot: InspectorSnapshot, ui: InspectorUiState, innerWidth: number, bodyBudget: number) => {
  const detail = ui.detail;
  if (detail === null) return null;
  const lines: string[] = [];
  if (detail.kind === 'context_item') {
    const item = snapshot.context.items.find((entry) => entry.id === detail.id);
    if (item === undefined) {
      lines.push('Context item is no longer present.');
    } else {
      lines.push(`Category : ${item.category}`);
      if (item.toolName !== undefined) lines.push(`Tool     : ${item.toolName}`);
      lines.push(`Label    : ${item.label}`);
      lines.push(`Source   : ${item.source}`);
      lines.push(`Tokens   : ${formatTokens(item.tokens)} (${formatPercent(windowShareOf(item.tokens, snapshot.context.contextWindow))})`);
      lines.push(`Cached   : ${item.cached}`);
      if (item.seq !== undefined) lines.push(`Seq      : ${item.seq}`);
      if (item.callId !== undefined) lines.push(`Call ID  : ${item.callId}`);
      if (item.handle !== undefined) lines.push(`Handle   : ${item.handle}`);
      if (item.sizeBytes !== undefined) lines.push(`Bytes    : ${item.sizeBytes}`);
      lines.push(`Status   : ${item.evicted ? 'Excluded / Evicted' : 'Active in context'}`);
      lines.push('');
      lines.push(`Preview  : ${item.preview}`);
    }
  } else if (detail.kind === 'compaction') {
    const entry = snapshot.context.compactions.find((c) => c.id === detail.id);
    if (entry === undefined) {
      lines.push('Compaction entry not found.');
    } else {
      lines.push(`Reason   : ${entry.reason} (source: ${entry.source})`);
      lines.push(`Seq      : ${entry.seq} (replaced through #${entry.replacedThroughSeq})`);
      lines.push(`Tokens   : ${formatTokens(entry.tokensBefore)} -> ${formatTokens(entry.tokensAfter)}${entry.tokensAfterEstimated ? ' (est)' : ''}`);
      lines.push(`Saved    : ${formatTokens(entry.savedTokens)} (${formatPercent(entry.ratio)})`);
      lines.push(`Duration : ${formatDuration(entry.durationMs)}`);
      lines.push(`Cost     : ${formatUsd(entry.costUsd)}`);
      if (entry.rejected) lines.push(`Error    : ${entry.error ?? 'Compaction rejected'}`);
      if (entry.preservedInfo.length > 0) lines.push(`Preserved: ${entry.preservedInfo.join(', ')}`);
      lines.push('');
      lines.push(`Summary  : ${entry.summaryPreview || '(none recorded)'}`);
    }
  } else if (detail.kind === 'memory') {
    const active = snapshot.memory.active.find((m) => m.id === detail.id);
    const full = snapshot.memory.allMemories.find((m) => m.id === detail.id);
    const excluded = snapshot.memory.sessionControls.excludedIds.includes(detail.id);
    const pinned = snapshot.memory.sessionControls.pinnedIds.includes(detail.id);
    if (active === undefined && full === undefined) {
      lines.push('Memory entry not found.');
    } else {
      const kind = active?.kind ?? String(full?.kind ?? '');
      const scope = active?.scope ?? String(full?.scope ?? '');
      const state = active?.state ?? String(full?.state ?? '');
      const status = active?.status ?? full?.status ?? 'unverifiable';
      const createdAt = active?.createdAt ?? full?.createdAt ?? null;
      const keptAt = active?.keptAt ?? full?.keptAt ?? null;
      const contributedAt = active?.contributedAt ?? full?.contributedAt ?? null;
      const text = active?.text ?? full?.text ?? '';
      lines.push(`ID       : ${detail.id}`);
      lines.push(`Kind/Scp : ${kind} / ${scope} (state: ${state}, status: ${status})`);
      lines.push(`Controls : ${pinned ? '[PINNED]' : 'not pinned'}, ${excluded ? '[SESSION EXCLUDED]' : 'included'}`);
      lines.push(`Created  : ${formatTimestamp(createdAt)}  Kept: ${formatTimestamp(keptAt)}  Used: ${formatTimestamp(contributedAt)}`);
      if (active !== undefined) {
        lines.push(`Adoption : ${active.adoptionReason}`);
        if (active.evidence.files.length > 0) lines.push(`Files    : ${active.evidence.files.join(', ')}`);
        if (active.evidence.commit !== undefined) lines.push(`Commit   : ${active.evidence.commit}`);
      }
      lines.push('');
      lines.push(`Content  : ${text}`);
    }
  } else if (detail.kind === 'request') {
    const req = snapshot.usage.requests.find((r) => r.id === detail.id);
    if (req === undefined) {
      lines.push('Request record not found.');
    } else {
      lines.push(`ID       : ${req.id} (step ${req.step}, attempt ${req.attempt})`);
      lines.push(`Model    : ${req.model} (${req.provider}) [${req.purpose}]`);
      lines.push(`Status   : ${req.status}`);
      lines.push(`Timing   : latency ${formatDuration(req.latencyMs)}, TTFT ${formatDuration(req.firstEventMs)}`);
      lines.push(`Tokens   : in ${formatTokens(req.inputTokens)}, out ${formatTokens(req.outputTokens)}, cached ${formatTokens(req.cachedInputTokens)}, reasoning ${formatTokens(req.reasoningTokens)}`);
      lines.push(`Cost     : ${formatUsd(req.costUsd, req.costEstimated)}`);
      if (req.unpricedReason !== undefined) lines.push(`Unpriced : ${req.unpricedReason}`);
      if (req.error !== undefined) lines.push(`Error    : ${req.error}`);
      if (req.cacheDiff !== undefined) {
        lines.push('');
        lines.push(...formatCacheBoundaryLines(req.cacheDiff));
      }
    }
  } else if (detail.kind === 'cache_diff') {
    const req = snapshot.usage.requests.find((r) => r.id === detail.id);
    const diff = (snapshot.usage.cache.diffs ?? []).find((d) => d.requestId === detail.id) ?? req?.cacheDiff;
    if (diff === undefined) {
      lines.push('Cache diff record not found.');
    } else {
      lines.push(`Request  : ${diff.requestId} (s${diff.step}.${diff.attempt})`);
      if (diff.previousRequestId !== null) lines.push(`Previous : ${diff.previousRequestId}`);
      if (req !== undefined) {
        lines.push(`Model    : ${req.model} (${req.provider}) [${req.status}]`);
        lines.push(`Tokens   : in ${formatTokens(req.inputTokens)}, out ${formatTokens(req.outputTokens)}`);
      }
      lines.push('');
      lines.push(...formatCacheBoundaryLines(diff));
    }
  } else if (detail.kind === 'tool') {
    const call = snapshot.execution.toolCalls.find((c) => c.callId === detail.id);
    if (call === undefined) {
      lines.push('Tool execution not found.');
    } else {
      lines.push(`Call     : ${call.name} (${call.callId}, step ${call.step})`);
      lines.push(`Status   : ${call.status} (kind: ${call.kind}${call.sideEffect ? `, ${call.sideEffect}` : ''})`);
      lines.push(`Duration : ${formatDuration(call.durationMs)}  Sandbox: ${call.sandbox ?? 'N/A'}`);
      lines.push(`Perm     : basis=${call.permission.basis ?? 'N/A'}, decision=${call.permission.decision ?? 'N/A'}${call.permission.classifierVerdict ? `, classifier=${call.permission.classifierVerdict}` : ''}`);
      if (call.permission.denialReason !== undefined) lines.push(`Denial   : ${call.permission.denialReason}`);
      if (call.handle !== undefined) lines.push(`Handle   : ${call.handle} (bytes: ${call.outputBytes ?? 'N/A'}, truncated: ${String(call.truncated)})`);
      lines.push(`Args     : ${call.argsSummary}`);
      if (call.outputSummary !== '') lines.push(`Output   : ${call.outputSummary}`);
      if (call.error !== undefined) lines.push(`Error    : ${call.error}`);
    }
  }

  return (
    <Box flexDirection="column" flexShrink={0}>
      <Text {...styleOf(['accent', 'bold'])} wrap="truncate">DETAIL VIEW</Text>
      {lines.slice(0, Math.max(0, bodyBudget - 1)).map((line, idx) => (
        <Text key={idx} wrap="truncate">
          {safe(line, innerWidth)}
        </Text>
      ))}
    </Box>
  );
};

export function InspectorView({ snapshot, ui, keys, columns, rows, fullscreen }: InspectorViewProps) {
  const innerWidth = Math.max(1, columns - 4);
  const wide = columns >= 96;
  const compact = columns < 60;
  const chromeRows = 6 + (ui.error !== null ? 1 : 0) + (ui.statusMessage !== null ? 1 : 0);
  const bodyBudget = Math.max(0, rows - chromeRows);
  const listBudgetFor = (fixedBodyRows: number): number => Math.max(0, bodyBudget - fixedBodyRows);
  const rowIds = inspectorRowIdsFor(snapshot, ui);
  const selected = resolveSelectedIndex(ui, rowIds);

  const renderOverview = () => {
    const barWidth = Math.max(10, Math.min(34, innerWidth - 18));
    const ctxBar = renderProgressBar(snapshot.context.utilization, barWidth);
    const activeMemCount = snapshot.memory.active.filter((m) => !m.excluded).length;
    const { toolSummary } = snapshot.execution;
    const leftLines = [
      `Model       : ${snapshot.session.model || 'N/A'} (${snapshot.session.provider})`,
      `Status      : ${snapshot.agent.status} (${snapshot.agent.phase}${snapshot.agent.phase.includes('step') ? '' : `, step ${snapshot.agent.step}`})`,
      `Context     : ${formatTokens(snapshot.context.currentTokens)} / ${formatTokens(snapshot.context.contextWindow)} tokens`,
      ctxBar,
      `Session cost: ${formatUsd(snapshot.usage.cost.totalUsd, snapshot.usage.cost.isEstimated)}`,
      `Cache hit   : ${formatPercent(snapshot.usage.cache.hitRatio)}`,
      `Compactions : ${snapshot.context.compactions.filter((c) => !c.rejected).length}`,
      `Active mem  : ${activeMemCount}`,
      `Tool calls  : ${toolSummary.total} (${toolSummary.succeeded} ok, ${toolSummary.failed} fail, ${toolSummary.running} running)`,
    ];

    const conditions = snapshot.execution.completionConditions;
    const warnings = snapshot.diagnostics;

    return (
      <Box flexDirection="column" flexShrink={0}>
        {wide ? (
          <Box flexDirection="row" flexShrink={0}>
            <Box flexDirection="column" width={Math.floor(innerWidth / 2)} flexShrink={0}>
              {leftLines.map((line, i) => (
                <Text key={i} wrap="truncate">
                  {safe(line, Math.floor(innerWidth / 2) - 1)}
                </Text>
              ))}
            </Box>
            <Box flexDirection="column" width={innerWidth - Math.floor(innerWidth / 2)} flexShrink={0}>
              <Text {...styleOf(['bold'])} wrap="truncate">Completion conditions</Text>
              {conditions.length === 0 ? (
                <Text {...styleOf(['dim'])} wrap="truncate">  None declared</Text>
              ) : (
                conditions.slice(0, 4).map((c) => (
                  <Text key={c.id} wrap="truncate">
                    {safe(`  ${badgeForCondition(c.state)} ${c.command} (${formatDuration(c.durationMs)})`, innerWidth - Math.floor(innerWidth / 2) - 1)}
                  </Text>
                ))
              )}
              <Text wrap="truncate"> </Text>
              <Text {...styleOf(['bold'])} wrap="truncate">Warnings ({warnings.length})</Text>
              {warnings.length === 0 ? (
                <Text {...styleOf(['dim'])} wrap="truncate">  No inefficiencies detected</Text>
              ) : (
                warnings.slice(0, 4).map((w) => (
                  <Text key={w.id} {...diagnosticStyle(w.severity)} wrap="truncate">
                    {safe(`  ${badgeForSeverity(w.severity)} ${w.message}`, innerWidth - Math.floor(innerWidth / 2) - 1)}
                  </Text>
                ))
              )}
            </Box>
          </Box>
        ) : (
          <Box flexDirection="column" flexShrink={0}>
            {leftLines.map((line, i) => (
              <Text key={i} wrap="truncate">
                {safe(line, innerWidth)}
              </Text>
            ))}
            <Text {...styleOf(['bold'])} wrap="truncate">Completion conditions ({conditions.length})</Text>
            {conditions.length === 0 ? (
              <Text {...styleOf(['dim'])} wrap="truncate">  None declared</Text>
            ) : (
              conditions.slice(0, 3).map((c) => (
                <Text key={c.id} wrap="truncate">
                  {safe(`  ${badgeForCondition(c.state)} ${c.command}`, innerWidth)}
                </Text>
              ))
            )}
            <Text {...styleOf(['bold'])} wrap="truncate">Warnings ({warnings.length})</Text>
            {warnings.slice(0, 3).map((w) => (
              <Text key={w.id} {...diagnosticStyle(w.severity)} wrap="truncate">
                {safe(`  ${badgeForSeverity(w.severity)} ${w.message}`, innerWidth)}
              </Text>
            ))}
          </Box>
        )}
      </Box>
    );
  };

  const renderSectionHeader = <T extends string>(subs: readonly T[], active: T, extra = '') => {
    const sectionFocused = ui.focus === 'section' && ui.detail === null;
    const prefix = sectionFocused ? '> Section: ' : '  Section: ';
    const labels = subs.map((sub) => (sub === active ? `[${sub}]` : sub));
    const wideSubsWidth = labels.reduce((sum, label) => sum + label.length + 2, 0);
    const fitsWide = prefix.length + wideSubsWidth <= innerWidth;
    if (fitsWide) {
      const extraBudget = innerWidth - prefix.length - wideSubsWidth;
      return (
        <Text wrap="truncate">
          <Text {...(sectionFocused ? styleOf(['accent', 'bold']) : styleOf(['bold']))}>
            {prefix}
          </Text>
          {subs.map((sub, index) => {
            const isCurrent = sub === active;
            const style = isCurrent
              ? styleOf([sectionFocused ? 'choice.selected' : 'bold'])
              : styleOf(['dim']);
            return (
              <Text key={sub} {...style}>
                {labels[index]}{'  '}
              </Text>
            );
          })}
          {extra === '' || extraBudget < 4 ? null : (
            <Text {...styleOf(['dim'])}>
              {safe(extra, extraBudget)}
            </Text>
          )}
        </Text>
      );
    }
    const activeIdx = Math.max(0, subs.indexOf(active));
    const slice = visibleHeaderSlice(labels, activeIdx, Math.max(1, innerWidth - prefix.length), 1);
    return (
      <Text wrap="truncate">
        <Text {...(sectionFocused ? styleOf(['accent', 'bold']) : styleOf(['bold']))}>
          {prefix}
        </Text>
        {subs.slice(slice.start, slice.end).map((sub, offset) => {
          const index = slice.start + offset;
          const isCurrent = sub === active;
          const style = isCurrent
            ? styleOf([sectionFocused ? 'choice.selected' : 'bold'])
            : styleOf(['dim']);
          return (
            <Text key={sub} {...style}>
              {offset > 0 ? ' ' : ''}{labels[index]}
            </Text>
          );
        })}
      </Text>
    );
  };

  const renderContext = () => {
    const currentExtra = `Current: ${formatTokens(snapshot.context.currentTokens)} / ${formatTokens(snapshot.context.contextWindow)} (${formatPercent(snapshot.context.utilization)})`;

    if (ui.contextSubView === 'breakdown') {
      const bar = renderStackedBar(snapshot.context.categories, compact ? 18 : 36, snapshot.context.contextWindow);
      const cats = snapshot.context.categories.filter((c) => c.tokens > 0);
      const freeTokens =
        snapshot.context.contextWindow !== null && snapshot.context.currentTokens !== null
          ? Math.max(0, snapshot.context.contextWindow - snapshot.context.currentTokens)
          : null;
      const fixedRows = 2 + (freeTokens !== null ? 1 : 0) + (snapshot.context.suggestions.length > 0 ? 1 : 0);
      const win = visibleWindow(cats, selected, listBudgetFor(fixedRows));
      return (
        <Box flexDirection="column" flexShrink={0}>
          {renderSectionHeader(['breakdown', 'explorer', 'compactions'] as const, ui.contextSubView, currentExtra)}
          <Text wrap="truncate">{safe(`  Composition: ${bar}`, innerWidth)}</Text>
          {cats.length === 0 ? (
            <Text {...styleOf(['dim'])} wrap="truncate">  No context token breakdown recorded yet.</Text>
          ) : (
            win.rows.map((cat, idx) => {
              const absIdx = win.start + idx;
              const isRowSelected = ui.focus === 'list' && absIdx === selected;
              const prefix = isRowSelected ? '>' : ' ';
              const pct = formatPercent(windowShareOf(cat.tokens, snapshot.context.contextWindow));
              const line = `${prefix} ${cat.label.padEnd(20)} ${formatTokens(cat.tokens).padStart(8)}  ${pct.padStart(6)}`;
              return (
                <Text key={cat.key} {...(isRowSelected ? styleOf(['choice.selected']) : {})} wrap="truncate">
                  {safe(line, innerWidth)}
                </Text>
              );
            })
          )}
          {freeTokens !== null && (
            <Text {...styleOf(['dim'])} wrap="truncate">
              {safe(
                `  ${'Free space'.padEnd(20)} ${formatTokens(freeTokens).padStart(8)}  ${formatPercent(windowShareOf(freeTokens, snapshot.context.contextWindow)).padStart(6)}`,
                innerWidth,
              )}
            </Text>
          )}
          {snapshot.context.suggestions.length > 0 && (
            <Text {...styleOf(['warning'])} wrap="truncate">
              {safe(`Hint: ${snapshot.context.suggestions[0]!.message}`, innerWidth)}
            </Text>
          )}
        </Box>
      );
    }

    if (ui.contextSubView === 'explorer') {
      const items = filteredSortedContextItems(snapshot, ui);
      const win = visibleWindow(items, selected, listBudgetFor(2));
      return (
        <Box flexDirection="column" flexShrink={0}>
          {renderSectionHeader(['breakdown', 'explorer', 'compactions'] as const, ui.contextSubView, currentExtra)}
          <Text {...styleOf(['dim'])} wrap="truncate">
            {safe(`  Explorer (${items.length} items, sort=${ui.contextSort}, filter=${ui.contextCategoryFilter})`, innerWidth)}
          </Text>
          {items.length === 0 ? (
            <Text {...styleOf(['dim'])} wrap="truncate">  No context items match the current filter.</Text>
          ) : (
            win.rows.map((item, idx) => {
              const absIdx = win.start + idx;
              const isRowSelected = ui.focus === 'list' && absIdx === selected;
              const prefix = isRowSelected ? '>' : ' ';
              const excludedTag = item.evicted ? ' [EXCL]' : '';
              const pct = formatPercent(windowShareOf(item.tokens, snapshot.context.contextWindow));
              const toolCol = truncateText(item.toolName ?? '', INSPECTOR_TOOL_COL_WIDTH).padEnd(INSPECTOR_TOOL_COL_WIDTH);
              const line = `${prefix} ${item.category.padEnd(18)} ${formatTokens(item.tokens).padStart(6)} ${pct.padStart(6)} ${toolCol} ${item.label}${excludedTag}`;
              return (
                <Text key={item.id} {...(isRowSelected ? styleOf(['choice.selected']) : {})} wrap="truncate">
                  {safe(line, innerWidth)}
                </Text>
              );
            })
          )}
        </Box>
      );
    }

    const compactions = snapshot.context.compactions;
    const win = visibleWindow(compactions, selected, listBudgetFor(1));
    return (
      <Box flexDirection="column" flexShrink={0}>
        {renderSectionHeader(['breakdown', 'explorer', 'compactions'] as const, ui.contextSubView, currentExtra)}
        {compactions.length === 0 ? (
          <Text {...styleOf(['dim'])} wrap="truncate">  No compaction events recorded in this session.</Text>
        ) : (
          win.rows.map((comp, idx) => {
            const absIdx = win.start + idx;
            const isRowSelected = ui.focus === 'list' && absIdx === selected;
            const prefix = isRowSelected ? '>' : ' ';
            const status = comp.rejected ? `[REJECTED]` : `${formatTokens(comp.tokensBefore)} -> ${formatTokens(comp.tokensAfter)}`;
            const line = `${prefix} #${comp.seq} ${comp.reason}  ${status}  saved=${formatTokens(comp.savedTokens)}  ${formatDuration(comp.durationMs)}`;
            return (
              <Text key={comp.id} {...(isRowSelected ? styleOf(['choice.selected']) : {})} wrap="truncate">
                {safe(line, innerWidth)}
              </Text>
            );
          })
        )}
      </Box>
    );
  };

  const renderMemory = () => {
    const memoryExtra = `Active: ${snapshot.memory.active.length}  All: ${snapshot.memory.allMemories.length}`;

    if (ui.memorySubView === 'active') {
      const items = snapshot.memory.active;
      const win = visibleWindow(items, selected, listBudgetFor(1));
      return (
        <Box flexDirection="column" flexShrink={0}>
          {renderSectionHeader(['active', 'trace', 'lifecycle', 'all'] as const, ui.memorySubView, memoryExtra)}
          {items.length === 0 ? (
            <Text {...styleOf(['dim'])} wrap="truncate">  No memories loaded into active context.</Text>
          ) : (
            win.rows.map((mem, idx) => {
              const absIdx = win.start + idx;
              const isRowSelected = ui.focus === 'list' && absIdx === selected;
              const prefix = isRowSelected ? '>' : ' ';
              const tags = `${mem.pinned ? '[PIN]' : ''}${mem.excluded ? '[EXCL]' : ''}`;
              const line = `${prefix} ${mem.status.padEnd(10)} ${formatTokens(mem.tokens).padStart(5)}t ${tags} ${mem.summary}`;
              return (
                <Text key={mem.id} {...(isRowSelected ? styleOf(['choice.selected']) : {})} wrap="truncate">
                  {safe(line, innerWidth)}
                </Text>
              );
            })
          )}
        </Box>
      );
    }

    if (ui.memorySubView === 'trace') {
      const trace = snapshot.memory.retrievalTrace;
      if (trace === null) {
        return (
          <Box flexDirection="column" flexShrink={0}>
            {renderSectionHeader(['active', 'trace', 'lifecycle', 'all'] as const, ui.memorySubView, memoryExtra)}
            <Text {...styleOf(['dim'])} wrap="truncate">  No memory retrieval trace recorded yet. Use search to query memories.</Text>
          </Box>
        );
      }
      const win = visibleWindow(trace.candidates, selected, listBudgetFor(2));
      return (
        <Box flexDirection="column" flexShrink={0}>
          {renderSectionHeader(['active', 'trace', 'lifecycle', 'all'] as const, ui.memorySubView, memoryExtra)}
          <Text wrap="truncate">
            {safe(`  Query: "${trace.query}" | Candidates: ${trace.candidateCount} | Selected: ${trace.selectedCount} | Latency: ${formatDuration(trace.latencyMs)}`, innerWidth)}
          </Text>
          {win.rows.map((cand, idx) => {
            const absIdx = win.start + idx;
            const isRowSelected = ui.focus === 'list' && absIdx === selected;
            const prefix = isRowSelected ? '>' : ' ';
            const line = `${prefix} #${cand.rank} T${cand.tier} ${cand.decision.toUpperCase().padEnd(8)} ${cand.reason.padEnd(16)} ${cand.summary}`;
            return (
              <Text key={cand.id} {...(isRowSelected ? styleOf(['choice.selected']) : {})} wrap="truncate">
                {safe(line, innerWidth)}
              </Text>
            );
          })}
        </Box>
      );
    }

    if (ui.memorySubView === 'lifecycle') {
      const items = [...snapshot.memory.lifecycle].reverse();
      const win = visibleWindow(items, selected, listBudgetFor(1));
      return (
        <Box flexDirection="column" flexShrink={0}>
          {renderSectionHeader(['active', 'trace', 'lifecycle', 'all'] as const, ui.memorySubView, memoryExtra)}
          {items.length === 0 ? (
            <Text {...styleOf(['dim'])} wrap="truncate">  No memory lifecycle events in this session.</Text>
          ) : (
            win.rows.map((ev, idx) => {
              const absIdx = win.start + idx;
              const isRowSelected = ui.focus === 'list' && absIdx === selected;
              const prefix = isRowSelected ? '>' : ' ';
              const line = `${prefix} ${formatTimestamp(ev.at)} ${ev.kind.padEnd(16)} ${ev.summary}`;
              return (
                <Text key={ev.id} {...(isRowSelected ? styleOf(['choice.selected']) : {})} wrap="truncate">
                  {safe(line, innerWidth)}
                </Text>
              );
            })
          )}
        </Box>
      );
    }

    const all = filteredMemories(snapshot, ui);
    const win = visibleWindow(all, selected, listBudgetFor(1));
    const excludedSet = new Set(snapshot.memory.sessionControls.excludedIds);
    const pinnedSet = new Set(snapshot.memory.sessionControls.pinnedIds);
    return (
      <Box flexDirection="column" flexShrink={0}>
        {renderSectionHeader(['active', 'trace', 'lifecycle', 'all'] as const, ui.memorySubView, `${memoryExtra}  filter=${ui.memoryFilter}`)}
        {all.length === 0 ? (
          <Text {...styleOf(['dim'])} wrap="truncate">  No stored memories match the filter.</Text>
        ) : (
          win.rows.map((mem, idx) => {
            const absIdx = win.start + idx;
            const isRowSelected = ui.focus === 'list' && absIdx === selected;
            const prefix = isRowSelected ? '>' : ' ';
            const tags = `${pinnedSet.has(mem.id) ? '[PIN]' : ''}${excludedSet.has(mem.id) ? '[EXCL]' : ''}`;
            const line = `${prefix} ${String(mem.state).padEnd(9)} ${mem.status.padEnd(10)} ${tags} ${mem.text}`;
            return (
              <Text key={mem.id} {...(isRowSelected ? styleOf(['choice.selected']) : {})} wrap="truncate">
                {safe(line, innerWidth)}
              </Text>
            );
          })
        )}
      </Box>
    );
  };

  const renderUsage = () => {
    const usageExtra = `Total: ${formatTokens(snapshot.usage.totals.totalTokens)}  Cost: ${formatUsd(snapshot.usage.cost.totalUsd, snapshot.usage.cost.isEstimated)}`;
    const { totals, cache, cost, requests } = snapshot.usage;

    if (ui.usageSubView === 'tokens') {
      const spark = renderSparkline(requests.map((r) => r.inputTokens), compact ? 12 : 24);
      const lines = [
        `Input tokens      : ${formatTokens(totals.inputTokens)}`,
        `Output tokens     : ${formatTokens(totals.outputTokens)}`,
        `Total tokens      : ${formatTokens(totals.totalTokens)}`,
        `Cached input      : ${formatTokens(totals.cachedInputTokens)}`,
        `Cache read        : ${formatTokens(totals.cacheReadTokens)}`,
        `Cache write       : ${formatTokens(totals.cacheWriteTokens)}`,
        `Uncached input    : ${formatTokens(totals.uncachedInputTokens)}`,
        `Reasoning tokens  : ${formatTokens(totals.reasoningTokens)}`,
        `Input trend       : ${spark} (${requests.length} requests)`,
      ];
      return (
        <Box flexDirection="column" flexShrink={0}>
          {renderSectionHeader(['tokens', 'cache', 'cost', 'requests'] as const, ui.usageSubView, usageExtra)}
          {lines.map((line, i) => (
            <Text key={i} wrap="truncate">
              {safe(line, innerWidth)}
            </Text>
          ))}
        </Box>
      );
    }

    if (ui.usageSubView === 'cache') {
      const breaks = Object.entries(cache.cacheBreaks).map(([k, v]) => `${k}:${v}`).join(', ') || 'none';
      const misses = Object.entries(cache.cacheMissCauses).map(([k, v]) => `${k}:${v}`).join(', ') || 'none';
      const lines = [
        `Cache hit ratio   : ${formatPercent(cache.hitRatio)}`,
        `Cache read tokens : ${formatTokens(totals.cacheReadTokens)}`,
        `Cache write tokens: ${formatTokens(totals.cacheWriteTokens)}`,
        `Estimated savings : ${formatUsd(cache.estimatedSavingsUsd)} (${cache.savingsBasis})`,
        `Not reported calls: ${cache.cacheReadNotReportedCalls}`,
        `Inconsistent calls: ${cache.inconsistentUsageCalls}`,
        `Cache breaks      : ${breaks}`,
        `Miss causes       : ${misses}`,
      ];
      const diffsReversed = [...(cache.diffs ?? [])].reverse();
      const win = visibleWindow(diffsReversed, selected, listBudgetFor(lines.length + 2));
      return (
        <Box flexDirection="column" flexShrink={0}>
          {renderSectionHeader(['tokens', 'cache', 'cost', 'requests'] as const, ui.usageSubView, usageExtra)}
          {lines.map((line, i) => (
            <Text key={i} wrap="truncate">
              {safe(line, innerWidth)}
            </Text>
          ))}
          <Text {...styleOf(['bold'])} wrap="truncate">Prompt-cache prefix diffs</Text>
          {diffsReversed.length === 0 ? (
            <Text {...styleOf(['dim'])} wrap="truncate">  {requests.length === 0 ? 'No cache breaks recorded (0 requests)' : 'No cache diffs recorded yet.'}</Text>
          ) : (
            win.rows.map((diff, idx) => {
              const absIdx = win.start + idx;
              const isRowSelected = ui.focus === 'list' && absIdx === selected;
              const prefix = isRowSelected ? '>' : ' ';
              const line = `${prefix} s${diff.step}.${diff.attempt} ${formatCacheDiffSummaryRow(diff)}`;
              return (
                <Text key={diff.requestId} {...(isRowSelected ? styleOf(['choice.selected']) : {})} wrap="truncate">
                  {safe(line, innerWidth)}
                </Text>
              );
            })
          )}
        </Box>
      );
    }

    if (ui.usageSubView === 'cost') {
      const rowsList = cost.byModel;
      const fixedRows = 3 + (cost.unpricedReasons.length > 0 ? 1 : 0);
      const win = visibleWindow(rowsList, selected, listBudgetFor(fixedRows));
      return (
        <Box flexDirection="column" flexShrink={0}>
          {renderSectionHeader(['tokens', 'cache', 'cost', 'requests'] as const, ui.usageSubView, usageExtra)}
          <Text wrap="truncate">
            {safe(`  Session: ${formatUsd(cost.totalUsd, cost.isEstimated)}  Compaction: ${formatUsd(cost.compactionCostUsd)}  Unpriced: ${cost.unpricedCalls}`, innerWidth)}
          </Text>
          {cost.unpricedReasons.length > 0 && (
            <Text {...styleOf(['dim'])} wrap="truncate">
              {safe(`  Unpriced reasons: ${cost.unpricedReasons.join('; ')}`, innerWidth)}
            </Text>
          )}
          <Text {...styleOf(['bold'])} wrap="truncate">  By model</Text>
          {rowsList.length === 0 ? (
            <Text {...styleOf(['dim'])} wrap="truncate">  No billed calls recorded yet.</Text>
          ) : (
            win.rows.map((m, idx) => {
              const absIdx = win.start + idx;
              const isRowSelected = ui.focus === 'list' && absIdx === selected;
              const prefix = isRowSelected ? '>' : ' ';
              const line = `${prefix} ${m.model} (${m.provider}) calls=${m.calls} in=${formatTokens(m.inputTokens)} out=${formatTokens(m.outputTokens)} ${formatUsd(m.costUsd, m.costEstimated)}`;
              return (
                <Text key={`${m.provider}:${m.model}`} {...(isRowSelected ? styleOf(['choice.selected']) : {})} wrap="truncate">
                  {safe(line, innerWidth)}
                </Text>
              );
            })
          )}
        </Box>
      );
    }

    const reversed = [...requests].reverse();
    const win = visibleWindow(reversed, selected, listBudgetFor(1));
    return (
      <Box flexDirection="column" flexShrink={0}>
        {renderSectionHeader(['tokens', 'cache', 'cost', 'requests'] as const, ui.usageSubView, usageExtra)}
        {reversed.length === 0 ? (
          <Text {...styleOf(['dim'])} wrap="truncate">  No model requests recorded yet.</Text>
        ) : (
          win.rows.map((req, idx) => {
            const absIdx = win.start + idx;
            const isRowSelected = ui.focus === 'list' && absIdx === selected;
            const prefix = isRowSelected ? '>' : ' ';
            const badge = formatCacheDiffBadge(req.cacheDiff);
            const line = `${prefix} s${req.step}.${req.attempt} ${req.status.padEnd(10)} ${req.model} in=${formatTokens(req.inputTokens)} out=${formatTokens(req.outputTokens)} ${formatDuration(req.latencyMs)} ${formatUsd(req.costUsd, req.costEstimated)}${badge === '' ? '' : ` ${badge}`}`;
            return (
              <Text key={req.id} {...(isRowSelected ? styleOf(['choice.selected']) : {})} wrap="truncate">
                {safe(line, innerWidth)}
              </Text>
            );
          })
        )}
      </Box>
    );
  };

  const renderExecution = () => {
    const { toolSummary } = snapshot.execution;
    const execExtra = `Tools: ${toolSummary.total} ok=${toolSummary.succeeded} fail=${toolSummary.failed} run=${toolSummary.running}`;

    if (ui.executionSubView === 'tools') {
      const calls = filteredToolCalls(snapshot, ui);
      const win = visibleWindow(calls, selected, listBudgetFor(1));
      return (
        <Box flexDirection="column" flexShrink={0}>
          {renderSectionHeader(['tools', 'verification', 'plan'] as const, ui.executionSubView, `${execExtra}  filter=${ui.executionFilter}`)}
          {calls.length === 0 ? (
            <Text {...styleOf(['dim'])} wrap="truncate">  No tool executions match the filter.</Text>
          ) : (
            win.rows.map((call, idx) => {
              const absIdx = win.start + idx;
              const isRowSelected = ui.focus === 'list' && absIdx === selected;
              const prefix = isRowSelected ? '>' : ' ';
              const line = `${prefix} ${badgeForToolStatus(call.status)} ${(call.name ?? '').padEnd(14)} ${formatDuration(call.durationMs).padStart(7)} ${call.argsSummary}`;
              return (
                <Text key={call.callId} {...(isRowSelected ? styleOf(['choice.selected']) : {})} wrap="truncate">
                  {safe(line, innerWidth)}
                </Text>
              );
            })
          )}
        </Box>
      );
    }

    if (ui.executionSubView === 'verification') {
      const conds = snapshot.execution.completionConditions;
      const win = visibleWindow(conds, selected, listBudgetFor(2));
      return (
        <Box flexDirection="column" flexShrink={0}>
          {renderSectionHeader(['tools', 'verification', 'plan'] as const, ui.executionSubView, execExtra)}
          <Text {...styleOf(['dim'])} wrap="truncate">
            {safe(`  Requirements: ${snapshot.execution.requirements.length === 0 ? 'none' : snapshot.execution.requirements.join('; ')}`, innerWidth)}
          </Text>
          {conds.length === 0 ? (
            <Text {...styleOf(['dim'])} wrap="truncate">  No completion conditions declared.</Text>
          ) : (
            win.rows.map((cond, idx) => {
              const absIdx = win.start + idx;
              const isRowSelected = ui.focus === 'list' && absIdx === selected;
              const prefix = isRowSelected ? '>' : ' ';
              const line = `${prefix} ${badgeForCondition(cond.state)} r${cond.rounds} ${formatDuration(cond.durationMs).padStart(7)} ${cond.command}`;
              return (
                <Text key={cond.id} {...(isRowSelected ? styleOf(['choice.selected']) : {})} wrap="truncate">
                  {safe(line, innerWidth)}
                </Text>
              );
            })
          )}
        </Box>
      );
    }

    const plan = snapshot.execution.plan;
    const win = visibleWindow(plan, selected, listBudgetFor(1));
    return (
      <Box flexDirection="column" flexShrink={0}>
        {renderSectionHeader(['tools', 'verification', 'plan'] as const, ui.executionSubView, execExtra)}
        {plan.length === 0 ? (
          <Text {...styleOf(['dim'])} wrap="truncate">  No active plan recorded.</Text>
        ) : (
          win.rows.map((entry, idx) => {
            const absIdx = win.start + idx;
            const isRowSelected = ui.focus === 'list' && absIdx === selected;
            const prefix = isRowSelected ? '>' : ' ';
            const badge = entry.status === 'completed' ? '[DONE]' : entry.status === 'in_progress' ? '[WIP ]' : '[TODO]';
            const line = `${prefix} ${badge} (${entry.priority}) ${entry.content}`;
            return (
              <Text key={absIdx} {...(isRowSelected ? styleOf(['choice.selected']) : {})} wrap="truncate">
                {safe(line, innerWidth)}
              </Text>
            );
          })
        )}
      </Box>
    );
  };

  const tabsFocused = ui.focus === 'tabs' && ui.detail === null;
  const tabsPrefix = tabsFocused ? '> ' : '  ';
  const wideTabLabels = INSPECTOR_TABS.map((tab: InspectorTab, index: number) =>
    tab === ui.tab ? `[${index + 1}:${INSPECTOR_TAB_TITLES[tab]}]` : ` ${index + 1}:${INSPECTOR_TAB_TITLES[tab]} `,
  );
  const wideTabsWidth = tabsPrefix.length + wideTabLabels.reduce((sum, label) => sum + label.length + 1, 0);
  const tabBar = (() => {
    if (wideTabsWidth <= innerWidth) {
      return (
        <Text wrap="truncate">
          <Text {...(tabsFocused ? styleOf(['accent', 'bold']) : styleOf(['dim']))}>
            {tabsPrefix}
          </Text>
          {INSPECTOR_TABS.map((tab: InspectorTab, index: number) => {
            const active = tab === ui.tab;
            const style = active
              ? styleOf([tabsFocused ? 'choice.selected' : 'bold'])
              : styleOf(['dim']);
            return (
              <Text key={tab} {...style}>
                {wideTabLabels[index]}{' '}
              </Text>
            );
          })}
        </Text>
      );
    }
    const compactTabLabels = INSPECTOR_TABS.map((tab: InspectorTab, index: number) =>
      tab === ui.tab ? `[${index + 1}:${INSPECTOR_TAB_TITLES[tab]}]` : `${index + 1}:${INSPECTOR_TAB_TITLES[tab]}`,
    );
    const activeTabIdx = Math.max(0, INSPECTOR_TABS.indexOf(ui.tab));
    const slice = visibleHeaderSlice(compactTabLabels, activeTabIdx, Math.max(1, innerWidth - tabsPrefix.length), 1);
    return (
      <Text wrap="truncate">
        <Text {...(tabsFocused ? styleOf(['accent', 'bold']) : styleOf(['dim']))}>
          {tabsPrefix}
        </Text>
        {INSPECTOR_TABS.slice(slice.start, slice.end).map((tab: InspectorTab, offset: number) => {
          const index = slice.start + offset;
          const active = tab === ui.tab;
          const style = active
            ? styleOf([tabsFocused ? 'choice.selected' : 'bold'])
            : styleOf(['dim']);
          return (
            <Text key={tab} {...style}>
              {offset > 0 ? ' ' : ''}{compactTabLabels[index]}
            </Text>
          );
        })}
      </Text>
    );
  })();

  const liveBadge = ui.loading ? 'REFRESHING' : snapshot.meta.liveConnected ? 'LIVE' : 'OFFLINE';
  const body = ui.detail !== null ? (
    renderDetailPanel(snapshot, ui, innerWidth, bodyBudget)
  ) : ui.tab === 'overview' ? (
    renderOverview()
  ) : ui.tab === 'context' ? (
    renderContext()
  ) : ui.tab === 'memory' ? (
    renderMemory()
  ) : ui.tab === 'usage' ? (
    renderUsage()
  ) : (
    renderExecution()
  );

  return (
    <Box flexDirection="column" borderStyle="round" {...borderOf('border')} paddingX={1} width={columns} flexShrink={0}>
      <Text {...styleOf(['accent', 'bold'])} wrap="truncate">
        {safe(`MOMONGACODE / AGENT INSPECTOR   [${liveBadge}]${snapshot.meta.droppedEvents > 0 ? `   dropped=${snapshot.meta.droppedEvents}` : ''}`, innerWidth)}
      </Text>
      {tabBar}
      <Text {...styleOf(['dim'])} wrap="truncate">
        {'─'.repeat(Math.max(1, innerWidth))}
      </Text>

      {ui.error !== null && (
        <Text {...styleOf(['error'])} wrap="truncate">
          {safe(`Error: ${ui.error}`, innerWidth)}
        </Text>
      )}

      {fullscreen ? (
        bodyBudget > 0 ? (
          <Box maxHeight={bodyBudget} flexShrink={0} flexDirection="column" overflow="hidden">
            <Box flexDirection="column" flexShrink={0}>
              {body}
            </Box>
          </Box>
        ) : null
      ) : (
        body
      )}

      {ui.statusMessage !== null && (
        <Text {...styleOf(['notice'])} wrap="truncate">
          {safe(ui.statusMessage, innerWidth)}
        </Text>
      )}
      <Text {...styleOf(['dim'])} wrap="truncate">
        {safe(inspectorFooterHints(keys, ui), innerWidth)}
      </Text>
    </Box>
  );
}
