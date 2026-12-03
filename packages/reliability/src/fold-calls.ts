import { isToolRowEvent, toolRowViewOf } from '@momonga/protocol';
import type { RunCallView, RunEvent, RunFactsRecord, ToolRowView } from '@momonga/protocol';
import { foldFacts } from './fold-facts.ts';
import type { RunInfo } from './types.ts';

export type CallsFold = { add(event: RunEvent): void; finish(): RunCallView[] };

export const createCallsFold = (runId: string): CallsFold => {
  const calls = new Map<string, RunCallView>();
  const callOf = (callId: string): RunCallView => {
    const known = calls.get(callId);
    if (known !== undefined) return known;
    const created: RunCallView = { runId, callId, basis: null, sideEffect: null, asked: false };
    calls.set(callId, created);
    return created;
  };
  const addRow = (row: ToolRowView): void => {
    switch (row.stage) {
      case 'call':
        callOf(row.callId).sideEffect = row.sideEffect ?? null;
        break;
      case 'started':
        callOf(row.callId).basis = row.basis ?? null;
        break;
      default:
        break;
    }
  };
  const add = (event: RunEvent): void => {
    if (isToolRowEvent(event)) {
      addRow(toolRowViewOf(event));
      return;
    }
    if (event.type === 'tool.permission.requested') callOf(event.callId).asked = true;
  };
  return { add, finish: () => [...calls.values()] };
};

export const foldCalls = (events: readonly RunEvent[], runId: string): RunCallView[] => {
  const fold = createCallsFold(runId);
  for (const event of events) fold.add(event);
  return fold.finish();
};

export const foldRunRecord = (events: readonly RunEvent[], info: RunInfo): RunFactsRecord => ({
  facts: foldFacts(events, info),
  calls: foldCalls(events, info.runId),
});
