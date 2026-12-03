import { NO_REASONING_IS_OWN, plainHistoryOf, transcriptOf } from '@momonga/context/plain-history';
import { assistantTextOf, compactionSummaryMessage, tokensForText } from '@momonga/protocol';
import type { InputItem, RunState } from '@momonga/protocol';
import { itemCountOf } from '@momonga/store';
import type { RuntimeStore } from '@momonga/store';

export const handOverTooLargeText = (display: string, estimate: number, window: number): string =>
  `The session is too large to hand over to ${display} (${estimate} of ${window} tokens) and no model can summarise it; set models.roles.compaction to a model that can, or start a new session with /clear.`;

export type HandOverFit = { readonly kind: 'fits' } | { readonly kind: 'unreported' } | { readonly kind: 'over'; readonly estimate: number; readonly window: number };

export const handOverFitOf = (estimate: number, window: number | undefined): HandOverFit => {
  if (window === undefined) return { kind: 'unreported' };
  return estimate > window ? { kind: 'over', estimate, window } : { kind: 'fits' };
};

const OMITTED_NOTE = (tokens: number, handle: string): string => `[tool output omitted: ${tokens} tokens; stored as ${handle}]`;

export const handOverItemsOf = (state: Pick<RunState, 'history' | 'summary' | 'taskSeq'>, cut: number, fence: string): InputItem[] => {
  const entries = state.history
    .filter((entry) => entry.seq < state.taskSeq && entry.seq >= cut)
    .map((entry): InputItem => (entry.omittedTokens !== undefined && entry.handle !== undefined && entry.item.type === 'function_call_output' ? { ...entry.item, output: OMITTED_NOTE(entry.omittedTokens, entry.handle) } : entry.item));
  const summary = cut === 0 && state.summary !== undefined ? [compactionSummaryMessage(state.summary.summary, 'model', fence)] : [];
  return [...summary, ...entries];
};

export const handOverTextOf = (items: readonly InputItem[], fence: string): string =>
  transcriptOf(plainHistoryOf(items as Parameters<typeof plainHistoryOf>[0], { envelopeReplies: false, origin: NO_REASONING_IS_OWN, boundary: fence }));

export const summaryHandOverTextOf = (summary: string, fence: string): string => handOverTextOf([compactionSummaryMessage(summary, 'model', fence)], fence);

export const handOverEstimateOf = (store: Pick<RuntimeStore, 'listRuns' | 'readRunEventsOfTypes'>, sessionId: string): number => {
  let summaryTokens = 0;
  let entries: Array<{ readonly itemSeq: number; readonly tokens: number }> = [];
  let nextItemSeq = 1;
  for (const run of store.listRuns(sessionId)) {
    if (run.history === 'fresh') {
      summaryTokens = 0;
      entries = [];
      nextItemSeq = 1;
    }
    const events = store.readRunEventsOfTypes(run.id, ['user.message', 'model.responded', 'agent.message.delta', 'tool.call', 'tool.completed', 'agent.tool.completed', 'context.compacted']);
    const hasModelResponse = events.some((event) => event.type === 'model.responded');
    const hasWork =
      hasModelResponse
      || events.some((event) => event.type === 'agent.message.delta' || event.type === 'tool.call' || event.type === 'tool.completed' || event.type === 'agent.tool.completed' || event.type === 'context.compacted');
    if (run.status === 'CANCELLED' && !hasWork) continue;
    for (const event of events) {
      if (event.type === 'context.compacted') {
        summaryTokens = tokensForText(event.summary);
        entries = entries.filter((entry) => entry.itemSeq > event.replacedThroughSeq);
      } else if (event.type === 'user.message') {
        const count = Math.max(1, itemCountOf(event));
        entries.push({ itemSeq: nextItemSeq, tokens: tokensForText(event.text) });
        nextItemSeq += count;
      } else if (event.type === 'model.responded') {
        const count = Math.max(1, itemCountOf(event));
        entries.push({ itemSeq: nextItemSeq, tokens: tokensForText(assistantTextOf(event.response.output)) });
        nextItemSeq += count;
      } else if (event.type === 'tool.call') {
        nextItemSeq += itemCountOf(event);
      } else if (event.type === 'tool.completed') {
        const count = Math.max(1, itemCountOf(event));
        entries.push({ itemSeq: nextItemSeq, tokens: tokensForText(event.output) });
        nextItemSeq += count;
      } else if (event.type === 'agent.tool.completed') {
        entries.push({ itemSeq: Math.max(1, nextItemSeq - 1), tokens: tokensForText(event.output) });
      } else if (event.type === 'agent.message.delta') {
        if (!hasModelResponse) entries.push({ itemSeq: Math.max(1, nextItemSeq - 1), tokens: tokensForText(event.text) });
      }
    }
  }
  return summaryTokens + entries.reduce((sum, entry) => sum + entry.tokens, 0);
};
