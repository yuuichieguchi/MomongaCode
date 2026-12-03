import { canonicalJson, jsonValueOrText, parseBoundedJson, sha256Hex } from '@momonga/foundation';
import {
  LOOP_GROUPS_KEPT,
  STOP_HOOK_FEEDBACK_PREFIX,
  STOP_REASONS,
  completionMutates,
  emptyWorkingFacts,
  findDanglingOutput,
  heldEndOf,
  initialVerificationState,
  isLegacyPrecisionCost,
  nanoOfCost,
  recordedCostOf,
  reconciliationMutates,
  withCommand,
  withItemEvents,
  withMessage,
  withReplacedThrough,
  withTaskText,
  withVerificationCompleted,
  withVerificationStarted,
  withWritten,
  agentCallStagesAfter,
  agentRowLineOf,
  isOwnRunEvent,
  toolRowViewOf,
} from '@momonga/protocol';
import type { AgentToolPayload, HeldCall, OwnRunEvent, InputItem, ReconciledOutcome, RunEvent, RunEventPayload, RunState, StopReason, StoredModelCost, ToolFile, WorkingFacts } from '@momonga/protocol';
import { applyInheritance, applyReferenceInheritance, isReferenceInherited } from './inherit.ts';
import { itemsOfEvent } from './history-items.ts';
import type { ItemFacts, ProducedItem } from './history-items.ts';
import { isRecord } from './rows.ts';

type PendingCall = RunState['pendingCalls'][string];
type HistoryEntry = RunState['history'][number];

export const initialRunState = (ids: { runId: string; sessionId: string; fence: string }): RunState => ({
  runId: ids.runId,
  sessionId: ids.sessionId,
  fence: ids.fence,
  status: 'QUEUED',
  step: 0,
  attempt: 0,
  usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
  history: [],
  nextItemSeq: 1,
  workingFacts: emptyWorkingFacts(),
  evicted: [],
  agentCalls: {},
  agentRows: [],
  pendingCalls: {},
  notes: [],
  toolCallCounts: {},
  steps: {},
  loadedInstructions: [],
  hookCompletions: {},
  stopHookRanSinceResponse: false,
  stopHookContinuations: 0,
  compactions: 0,
  lastCompactionSeq: 0,
  callResults: {},
  unknownEffects: {},
  lastMutationSeq: 0,
  verification: initialVerificationState(),
  formsSinceCompaction: {},
  activatedSkills: [],
  loadedTools: [],
  loopGroups: [],
  taskSeq: 1,
  lastSeq: 0,
});

export const spendOf = (event: RunEventPayload): RunState['usage'] | undefined => {
  if (event.type === 'model.responded') {
    const { input_tokens, output_tokens, total_tokens } = event.response.usage;
    return { inputTokens: input_tokens, outputTokens: output_tokens, totalTokens: total_tokens, ...moneyOf(event.response.momonga) };
  }
  if (event.type === 'usage.charged') return { inputTokens: event.inputTokens, outputTokens: event.outputTokens, totalTokens: event.totalTokens, ...moneyOf(event) };
  return undefined;
};

const moneyOf = (billed: { cost?: StoredModelCost; unpriced?: unknown } | undefined): { costNano?: number; unpricedCalls?: number; legacyPrecisionCalls?: number } => {
  if (billed?.cost !== undefined) {
    const cost = recordedCostOf(billed.cost);
    return { costNano: nanoOfCost(cost), ...(isLegacyPrecisionCost(cost) ? { legacyPrecisionCalls: 1 } : {}) };
  }
  return billed?.unpriced === undefined ? {} : { unpricedCalls: 1 };
};

const sumOf = (left: number | undefined, right: number | undefined): number | undefined => (left === undefined && right === undefined ? undefined : (left ?? 0) + (right ?? 0));

const requiredSpend = (event: RunEventPayload): RunState['usage'] => {
  const spend = spendOf(event);
  if (spend === undefined) throw new Error(`event ${event.type} carries no token spend`);
  return spend;
};

export const addUsage = (total: RunState['usage'], spend: RunState['usage']): RunState['usage'] => ({
  inputTokens: total.inputTokens + spend.inputTokens,
  outputTokens: total.outputTokens + spend.outputTokens,
  totalTokens: total.totalTokens + spend.totalTokens,
  ...moneySum(total, spend),
});

const moneySum = (total: RunState['usage'], spend: RunState['usage']): { costNano?: number; unpricedCalls?: number; legacyPrecisionCalls?: number } => {
  const costNano = sumOf(total.costNano, spend.costNano);
  const unpricedCalls = sumOf(total.unpricedCalls, spend.unpricedCalls);
  const legacyPrecisionCalls = sumOf(total.legacyPrecisionCalls, spend.legacyPrecisionCalls);
  return {
    ...(costNano === undefined ? {} : { costNano }),
    ...(unpricedCalls === undefined ? {} : { unpricedCalls }),
    ...(legacyPrecisionCalls === undefined ? {} : { legacyPrecisionCalls }),
  };
};

const toStopReason = (reason: string, state: RunState): StopReason => {
  const match = STOP_REASONS.find((candidate) => candidate === reason);
  if (match === undefined) {
    throw new Error(`run ${state.runId}: run.status to STOPPED carries unknown stop reason "${reason}"`);
  }
  return match;
};

const heldByApproval = (state: RunState, approvalId: string): [string, HeldCall] | undefined =>
  Object.entries(state.heldCalls ?? {}).find(([, held]) => held.approvalId === approvalId);

const requireCall = (state: RunState, callId: string, eventType: string): PendingCall => {
  const call = state.pendingCalls[callId];
  if (call === undefined) throw new Error(`run ${state.runId}: ${eventType} refers to unknown tool call ${callId}`);
  return call;
};

const withCall = (state: RunState, callId: string, eventType: string, update: (call: PendingCall) => PendingCall): RunState => ({
  ...state,
  pendingCalls: { ...state.pendingCalls, [callId]: update(requireCall(state, callId, eventType)) },
});

const mutationFactsOf = (call: PendingCall) => ({
  ...(call.sideEffect === undefined ? {} : { sideEffect: call.sideEffect }),
  ...(call.basis === undefined ? {} : { basis: call.basis }),
  ...(call.effectUnclassified === true ? { effectUnclassified: true as const } : {}),
  rejected: call.resolution?.kind === 'reject_once' || call.resolution?.kind === 'reject_always',
});

const outputTextOf = (output: unknown): string => (typeof output === 'string' ? output : canonicalJson(output));

const digestOf = (value: unknown): string => sha256Hex(canonicalJson(value));

const closedGroup = (open: NonNullable<RunState['loopOpen']>): RunState['loopGroups'][number] => {
  const complete = Object.keys(open.outputs).length > 0 && open.callIds.every((callId) => open.outputs[callId] !== undefined);
  return {
    signature: digestOf(open.calls),
    ...(complete ? { outputSignature: digestOf(open.callIds.map((callId) => open.outputs[callId])) } : {}),
  };
};

const callInputOf = (state: RunState, event: Extract<RunEvent, { type: 'tool.call' }>): unknown => {
  if (event.rawInput !== undefined) return event.rawInput;
  const call = state.history.find((entry) => entry.item.type === 'function_call' && entry.item.call_id === event.callId)?.item;
  if (call?.type !== 'function_call') throw new Error(`run ${state.runId}: tool.call ${event.callId} has no function call in the history`);
  return jsonValueOrText(call.arguments);
};

const withLoopItem = (state: RunState, item: InputItem): RunState => {
  const open = state.loopOpen;
  if (item.type === 'function_call') {
    const parsed = parseBoundedJson(item.arguments), call: [string, unknown] = [item.name, parsed.kind === 'value' ? parsed.value : parsed.text];
    if (open !== undefined && Object.keys(open.outputs).length === 0) {
      return { ...state, loopOpen: { calls: [...open.calls, call], callIds: [...open.callIds, item.call_id], outputs: open.outputs } };
    }
    const loopGroups = open === undefined ? state.loopGroups : [...state.loopGroups, closedGroup(open)].slice(-LOOP_GROUPS_KEPT);
    return { ...state, loopGroups, loopOpen: { calls: [call], callIds: [item.call_id], outputs: {} } };
  }
  if (item.type === 'function_call_output' && open !== undefined) {
    return { ...state, loopOpen: { ...open, outputs: { ...open.outputs, [item.call_id]: digestOf(outputTextOf(item.output)) } } };
  }
  return state;
};

const itemFactsOf = (state: RunState, eventType: string): ItemFacts => ({
  fence: state.fence,
  agentRowsText: () => state.agentRows.join('\n'),
  providerCallIdOf: (callId) => requireCall(state, callId, eventType).providerCallId,
  heldToolNameOf: (callId) => {
    const held = state.heldCalls?.[callId];
    if (held === undefined) throw new Error(`run ${state.runId}: ${eventType} refers to a call that is not held (${callId})`);
    return held.name;
  },
});

const appendItems = (state: RunState, items: readonly ProducedItem[], eventSeq: number): RunState =>
  items.reduce<RunState>((folded, { item }) => withLoopItem(folded, item), {
    ...state,
    workingFacts: withItemEvents(
      state.workingFacts,
      items.map((_item, offset) => state.nextItemSeq + offset),
      eventSeq,
    ),
    history: [
      ...state.history,
      ...items.map(
        ({ item, callId, handle }, offset): HistoryEntry => ({
          seq: state.nextItemSeq + offset,
          item,
          ...(callId === undefined ? {} : { callId }),
          ...(handle === undefined ? {} : { handle }),
        }),
      ),
    ],
    nextItemSeq: state.nextItemSeq + items.length,
  });

const withEventItems = (facts: RunState, event: OwnRunEvent, state: RunState = facts): RunState => appendItems(state, itemsOfEvent(event, itemFactsOf(facts, event.type)), event.seq);

const finishCall = (state: RunState, event: Extract<RunEvent, { type: 'tool.completed' | 'tool.reconciled' }>, status: PendingCall['status']): RunState => {
  const call = requireCall(state, event.callId, event.type);
  return withEventItems(state, event, { ...state, pendingCalls: { ...state.pendingCalls, [event.callId]: { ...call, status } } });
};

const wasNotRun = (call: PendingCall, event: Extract<RunEvent, { type: 'tool.completed' }>): boolean =>
  event.denial !== undefined || call.resolution?.kind === 'reject_once' || call.resolution?.kind === 'reject_always';

const withFileEffects = (facts: WorkingFacts, files: readonly ToolFile[], seq: number, reconciled?: ReconciledOutcome): WorkingFacts =>
  files.reduce((folded, file) => {
    if (file.access === 'read') return folded;
    if (file.access === 'remove') return withWritten(folded, { path: file.path, removed: true, seq });
    return withWritten(folded, { path: file.path, ...(file.sha256 === undefined ? {} : { sha256: file.sha256 }), ...(reconciled === undefined ? {} : { reconciled }), seq });
  }, facts);

const withToolFacts = (facts: WorkingFacts, call: PendingCall, event: Extract<RunEvent, { type: 'tool.completed' }>): WorkingFacts => {
  if (wasNotRun(call, event)) return facts;
  const { seq } = event;
  const written = withFileEffects(facts, event.files ?? [], seq);
  if (event.command === undefined) return written;
  return withCommand(written, {
    command: event.command,
    failed: event.status === 'failed',
    ...(event.exitCode === undefined ? {} : { exitCode: event.exitCode }),
    ...(event.files === undefined ? { unobserved: true as const } : {}),
    ...(event.windowShared === undefined ? {} : { windowShared: true as const }),
    seq,
  });
};

const withReconciledFacts = (facts: WorkingFacts, event: Extract<RunEvent, { type: 'tool.reconciled' }>): WorkingFacts => {
  if (event.outcome === 'not_applied') return facts;
  const reconciled = event.outcome;
  const { seq } = event;
  const written = withFileEffects(facts, event.files ?? [], seq, reconciled);
  return event.command === undefined ? written : withCommand(written, { command: event.command, failed: false, reconciled, seq });
};

const reconcileCall = (state: RunState, event: Extract<RunEvent, { type: 'tool.reconciled' }>): RunState => {
  const call = requireCall(state, event.callId, event.type);
  const finished = finishCall(state, event, 'reconciled');
  return {
    ...finished,
    workingFacts: withReconciledFacts(finished.workingFacts, event),
    lastMutationSeq: reconciliationMutates(mutationFactsOf(call), event.outcome) ? event.seq : finished.lastMutationSeq,
    ...(event.outcome === 'unknown' ? { unknownEffects: { ...finished.unknownEffects, [event.callId]: { acknowledged: false } } } : {}),
  };
};

type UnknownEffect = RunState['unknownEffects'][string];

const withUnknownAsk = (state: RunState, approvalId: string, change: (effect: UnknownEffect) => UnknownEffect): RunState => ({
  ...state,
  unknownEffects: Object.fromEntries(Object.entries(state.unknownEffects).map(([callId, effect]) => [callId, effect.approvalId === approvalId ? change(effect) : effect])),
});

const completeCall = (state: RunState, event: Extract<RunEvent, { type: 'tool.completed' }>): RunState => {
  const call = requireCall(state, event.callId, event.type);
  const finished = finishCall(state, event, 'completed');
  return {
    ...finished,
    workingFacts: withToolFacts(finished.workingFacts, call, event),
    lastMutationSeq: completionMutates(mutationFactsOf(call), event) ? event.seq : finished.lastMutationSeq,
  };
};

const withRejectedCall = (state: RunState, kind: string, subjectDigest: string): RunState => {
  if (kind !== 'reject_once' && kind !== 'reject_always') return state;
  const known = state.rejectedCalls ?? [];
  return known.includes(subjectDigest) ? state : { ...state, rejectedCalls: [...known, subjectDigest] };
};

const withoutHold = (state: RunState, event: RunEvent): RunState => {
  const ended = heldEndOf(event);
  if (ended === undefined) return state;
  const { [ended.callId]: _settled, ...rest } = state.heldCalls ?? {};
  const { lastResponse: _answered, quiescent: _waiting, ...moving } = state;
  return { ...moving, heldCalls: rest };
};

const withoutInFlight = (state: RunState): RunState => {
  const { inFlightModelRequest: _removed, ...rest } = state;
  return rest;
};

const withoutStreaming = (state: RunState): RunState => {
  const { streaming: _removed, ...rest } = state;
  return rest;
};

const withDelta = (state: RunState, event: { step: number; attempt: number; itemId: string; text: string }, collectText: boolean): RunState => {
  const current = state.streaming;
  const record =
    current !== undefined && current.step === event.step && current.attempt === event.attempt
      ? current
      : { step: event.step, attempt: event.attempt, seen: false, items: [], thoughtIds: [] };
  const items = !collectText
    ? record.items
    : record.items.some((item) => item.itemId === event.itemId)
      ? record.items.map((item) => (item.itemId === event.itemId ? { itemId: item.itemId, text: item.text + event.text } : item))
      : [...record.items, { itemId: event.itemId, text: event.text }];
  const thoughtIds = collectText || record.thoughtIds.includes(event.itemId) ? record.thoughtIds : [...record.thoughtIds, event.itemId];
  return { ...state, streaming: { step: record.step, attempt: record.attempt, seen: true, items, thoughtIds } };
};

const withoutWithdrawn = (state: RunState, itemIds: readonly string[]): RunState => {
  const current = state.streaming;
  if (current === undefined) return state;
  const withdrawn = new Set(itemIds);
  const items = current.items.filter((item) => !withdrawn.has(item.itemId));
  const thoughtIds = current.thoughtIds.filter((itemId) => !withdrawn.has(itemId));
  return items.length === 0 && thoughtIds.length === 0 ? withoutStreaming(state) : { ...state, streaming: { ...current, items, thoughtIds } };
};

const rejectCompaction = (state: RunState, event: Extract<RunEvent, { type: 'context.compaction_rejected' }>): RunState => {
  const replaced = withRejectedSummary(state, event);
  if (event.attempt === undefined) return replaced;
  const inFlight = replaced.inFlightModelRequest;
  if (inFlight === undefined || inFlight.step !== event.step || inFlight.attempt !== event.attempt) return replaced;
  const { [event.step]: _abandoned, ...steps } = replaced.steps;
  return { ...withoutInFlight(replaced), steps };
};

const withRejectedSummary = (state: RunState, event: Extract<RunEvent, { type: 'context.compaction_rejected' }>): RunState => {
  if (state.summary === undefined) {
    if (state.inherited?.form !== 'reference') throw new Error(`run ${state.runId}: ${event.type} arrives without a summary`);
    return { ...state, inheritedSummaryItem: event.item };
  }
  if (state.summary.item.type !== 'compaction') throw new Error(`run ${state.runId}: ${event.type} arrives for a summary that is already a message`);
  return { ...state, summary: { ...state.summary, item: event.item } };
};

const compact = (state: RunState, event: Extract<RunEvent, { type: 'context.compacted' }>): RunState => {
  const history = state.history.filter((entry) => entry.seq > event.replacedThroughSeq);
  const dangling = findDanglingOutput(history);
  if (dangling !== undefined) {
    throw new RangeError(
      `run ${state.runId}: summary boundary splits call ${dangling.callId}: output at seq ${dangling.seq} has no retained function_call`,
    );
  }
  return {
    ...state,
    history,
    workingFacts: withReplacedThrough(state.workingFacts, event.replacedThroughSeq),
    summary: { item: event.item, summary: event.summary, replacedThroughSeq: event.replacedThroughSeq },
  };
};

const isInheritedOutput = (state: RunState, callId: string): boolean =>
  state.history.some((entry) => entry.callId === callId && entry.item.type === 'function_call_output' && entry.seq < state.taskSeq);

const truncateInherited = (state: RunState, event: Extract<RunEvent, { type: 'context.truncated' }>): RunState => ({
  ...state,
  evicted: event.kind === 'omitted' && !state.evicted.includes(event.callId) ? [...state.evicted, event.callId].sort() : state.evicted,
  inheritedTruncations: [...(state.inheritedTruncations ?? []), { callId: event.callId, handle: event.handle, kind: event.kind }],
});

const truncate = (state: RunState, event: Extract<RunEvent, { type: 'context.truncated' }>): RunState => {
  const call = state.pendingCalls[event.callId];
  if (call === undefined) {
    if (state.inherited?.form === 'reference') return truncateInherited(state, event);
    if (!isInheritedOutput(state, event.callId)) throw new Error(`run ${state.runId}: ${event.type} refers to unknown tool call ${event.callId}`);
  } else if (call.status !== 'completed' && call.status !== 'reconciled') {
    throw new Error(`run ${state.runId}: ${event.type} refers to tool call ${event.callId} that has not finished (${call.status})`);
  }
  const index = state.history.findIndex((entry) => entry.callId === event.callId && entry.item.type === 'function_call_output');
  if (index < 0) return state;
  const history = state.history.map((entry, position) => (position === index ? { ...entry, handle: event.kind === 'reference' ? (entry.handle ?? event.handle) : event.handle } : entry));
  const evicted = event.kind === 'omitted' && !state.evicted.includes(event.callId) ? [...state.evicted, event.callId].sort() : state.evicted;
  return { ...state, history, evicted };
};

const isRefusalMessage = (item: unknown): boolean =>
  isRecord(item) &&
  item['type'] === 'message' &&
  Array.isArray(item['content']) &&
  item['content'].some((part: unknown) => isRecord(part) && part['type'] === 'refusal');

const callIdOf = (item: unknown): string[] =>
  isRecord(item) && item['type'] === 'function_call' && typeof item['call_id'] === 'string' ? [item['call_id']] : [];

const withStep = (steps: RunState['steps'], step: number, body: unknown): RunState['steps'] => {
  const toolChoice = typeof body === 'object' && body !== null && 'tool_choice' in body ? body.tool_choice : undefined;
  return typeof toolChoice === 'string' ? { ...steps, [step]: { toolChoice, summary: toolChoice === 'none' } } : steps;
};

const withInstruction = (current: RunState['loadedInstructions'], path: string, content: string, seq: number): RunState['loadedInstructions'] => {
  const textSha256 = sha256Hex(content);
  return current.some((entry) => entry.path === path)
    ? current.map((entry) => (entry.path === path ? { path, textSha256, seq: entry.seq, content } : entry))
    : [...current, { path, textSha256, seq, content }];
};

const withCompactionRecorded = (state: RunState, event: { seq: number }, compacted: boolean): RunState => ({
  ...state,
  compactions: compacted ? state.compactions + 1 : state.compactions,
  lastCompactionSeq: event.seq,
  formsSinceCompaction: {},
});

const withForm = (state: RunState, event: Extract<RunEvent, { type: 'context.truncated' }>): RunState => {
  if (event.kind === 'truncated' && event.keptChars !== undefined) return { ...state, formsSinceCompaction: { ...state.formsSinceCompaction, [event.callId]: event.keptChars } };
  if (event.kind === 'omitted') {
    const { [event.callId]: _omitted, ...rest } = state.formsSinceCompaction;
    return { ...state, formsSinceCompaction: rest };
  }
  return state;
};

const withReference = (state: RunState, event: Extract<RunEvent, { type: 'context.truncated' }>): RunState =>
  event.kind !== 'reference' || state.referencedOutputs?.includes(event.callId) === true
    ? state
    : { ...state, referencedOutputs: [...(state.referencedOutputs ?? []), event.callId].sort() };

const withHookCompleted = (state: RunState, event: Extract<RunEvent, { type: 'hook.completed' }>): RunState =>
  event.mode !== undefined && event.mode !== 'awaited' ? state : {
  ...state,
  hookCompletions: { ...state.hookCompletions, [event.hookEvent]: (state.hookCompletions[event.hookEvent] ?? 0) + 1 },
  stopHookRanSinceResponse: event.hookEvent === 'Stop' ? true : state.stopHookRanSinceResponse,
};

const withLoadedTools = (current: readonly string[], names: readonly string[]): string[] => [
  ...current,
  ...names.filter((name, index) => !current.includes(name) && names.indexOf(name) === index),
];

const withSkill = (current: RunState['activatedSkills'], skill: RunState['activatedSkills'][number]): RunState['activatedSkills'] =>
  current.some((entry) => entry.name === skill.name) ? current : [...current, skill];

const applyEvent = (state: RunState, event: OwnRunEvent): RunState => {
  switch (event.type) {
    case 'user.message': {
      const { lastResponse: _answered, ...rest } = state;
      const appended = withEventItems(rest, event);
      return {
        ...appended,
        stopHookContinuations: event.text.startsWith(STOP_HOOK_FEEDBACK_PREFIX) ? state.stopHookContinuations + 1 : state.stopHookContinuations,
        workingFacts:
          state.lastSeq === 0
            ? withTaskText(appended.workingFacts, event.text)
            : withMessage(appended.workingFacts, { text: event.text, seq: event.seq }),
      };
    }
    case 'run.started':
      return {
        ...state,
        attempt: event.attempt,
        pins: state.pins ?? event.pins,
        ...(event.mode === undefined ? {} : { mode: event.mode }),
      };
    case 'run.status': {
      const next = { ...state, status: event.to };
      if (event.to === 'STOPPED' && event.reason !== undefined) return { ...next, stopReason: toStopReason(event.reason, state) };
      return next;
    }
    case 'model.requested':
      return {
        ...withoutStreaming(state),
        inFlightModelRequest: { step: event.step, attempt: event.attempt, digest: event.digest, body: event.body, requestedSeq: event.seq },
        steps: withStep(state.steps, event.step, event.body),
      };
    case 'model.responded': {
      const inFlight = state.inFlightModelRequest;
      const settled = inFlight !== undefined && inFlight.step === event.step && inFlight.attempt === event.attempt;
      const base = withoutStreaming(settled ? withoutInFlight(state) : state);
      return {
        ...withEventItems(base, event),
        lastResponse: {
          step: event.step,
          incomplete: event.response.status === 'incomplete',
          refusal: event.response.output.some(isRefusalMessage),
          callIds: event.response.output.flatMap(callIdOf),
          ...(event.response.incompleteReason === undefined ? {} : { incompleteReason: event.response.incompleteReason }),
        },
        usage: addUsage(state.usage, requiredSpend(event)),
        stopHookRanSinceResponse: false,
        agentRows: [],
      };
    }
    case 'model.rejected': {
      const inFlight = state.inFlightModelRequest;
      if (inFlight === undefined || inFlight.step !== event.step || inFlight.attempt !== event.attempt) return state;
      return { ...state, inFlightModelRequest: { ...inFlight, attempt: event.attempt + 1 } };
    }
    case 'usage.charged':
      return { ...state, usage: addUsage(state.usage, requiredSpend(event)) };
    case 'tool.call': {
      if (state.pendingCalls[event.callId] !== undefined) {
        throw new Error(`run ${state.runId}: duplicate tool.call for call ${event.callId}`);
      }
      const input = callInputOf(state, event);
      const key = sha256Hex(`${event.name}\n${canonicalJson(input)}`);
      return {
        ...state,
        pendingCalls: {
          ...state.pendingCalls,
          [event.callId]: {
            name: event.name,
            providerCallId: event.providerCallId,
            arguments: input,
            status: 'requested',
            ...(event.sideEffect === undefined ? {} : { sideEffect: event.sideEffect }),
          },
        },
        toolCallCounts: { ...state.toolCallCounts, [key]: (state.toolCallCounts[key] ?? 0) + 1 },
      };
    }
    case 'tool.unclassified':
      return withCall(state, event.callId, event.type, (call) => ({ ...call, effectUnclassified: true }));
    case 'tool.permission.classified': {
      const { subjectDigest } = event;
      if (typeof subjectDigest !== 'string') return state;
      return withCall(state, event.callId, event.type, (call) => ({ ...call, classification: { subjectDigest, outcome: event.outcome } }));
    }
    case 'tool.permission.requested':
      return withCall(state, event.callId, event.type, ({ resolution: _stale, ...call }) => ({ ...call, status: 'awaiting_approval', approvalId: event.approvalId, options: event.options, subjectDigest: event.subjectDigest, ...(event.suggestedRule === undefined ? {} : { suggestedRule: event.suggestedRule }) }));
    case 'tool.permission.resolved': {
      const heldEntry = heldByApproval(state, event.approvalId);
      if (heldEntry !== undefined) {
        const [callId, held] = heldEntry;
        const option = held.options?.find((candidate) => candidate.optionId === event.optionId);
        if (option === undefined || held.subjectDigest === undefined) {
          throw new Error(`run ${state.runId}: ${event.type} for the held approval ${event.approvalId} names unknown option ${event.optionId}`);
        }
        return withRejectedCall({ ...state, heldCalls: { ...state.heldCalls, [callId]: { ...held, resolution: { optionId: option.optionId, kind: option.kind, subjectDigest: held.subjectDigest } } } }, option.kind, held.subjectDigest);
      }
      const entry = Object.entries(state.pendingCalls).find(([, call]) => call.approvalId === event.approvalId);
      if (entry === undefined) throw new Error(`run ${state.runId}: ${event.type} refers to unknown approval ${event.approvalId}`);
      const [, asked] = entry;
      const chosen = asked.options?.find((candidate) => candidate.optionId === event.optionId);
      const resolved = withCall(state, entry[0], event.type, (call) => {
        const option = call.options?.find((candidate) => candidate.optionId === event.optionId);
        if (option === undefined || call.subjectDigest === undefined) {
          throw new Error(`run ${state.runId}: ${event.type} for approval ${event.approvalId} names unknown option ${event.optionId}`);
        }
        const { options: _removed, suggestedRule, ...rest } = call;
        return {
          ...rest,
          status: 'requested',
          resolution: {
            optionId: option.optionId,
            kind: option.kind,
            subjectDigest: call.subjectDigest,
            ...(suggestedRule === undefined ? {} : { suggestedRule }),
          },
        };
      });
      return chosen === undefined || asked.subjectDigest === undefined ? resolved : withRejectedCall(resolved, chosen.kind, asked.subjectDigest);
    }
    case 'tool.permission.cancelled': {
      const heldEntry = heldByApproval(state, event.approvalId);
      if (heldEntry !== undefined) return { ...state, heldCalls: { ...state.heldCalls, [heldEntry[0]]: { ...heldEntry[1], cancelled: event.reason } } };
      const entry = Object.entries(state.pendingCalls).find(([, call]) => call.approvalId === event.approvalId);
      if (entry === undefined) throw new Error(`run ${state.runId}: ${event.type} refers to unknown approval ${event.approvalId}`);
      return withCall(state, entry[0], event.type, (call) => {
        const { approvalId: _approval, options: _options, subjectDigest: _digest, suggestedRule: _rule, ...rest } = call;
        return { ...rest, status: 'requested' };
      });
    }
    case 'tool.unknown.requested': {
      const missing = event.callIds.find((callId) => state.unknownEffects[callId] === undefined);
      if (missing !== undefined) throw new Error(`run ${state.runId}: ${event.type} names call ${missing}, whose effect is not unknown`);
      return {
        ...state,
        unknownEffects: { ...state.unknownEffects, ...Object.fromEntries(event.callIds.map((callId) => [callId, { approvalId: event.approvalId, acknowledged: false }])) },
      };
    }
    case 'tool.unknown.resolved':
      return withUnknownAsk(state, event.approvalId, (effect) => ({ ...effect, acknowledged: true }));
    case 'tool.unknown.cancelled':
      return withUnknownAsk(state, event.approvalId, (effect) => (effect.acknowledged ? effect : { acknowledged: false }));
    case 'tool.elicitation.requested':
      return withCall(state, event.callId, event.type, ({ inputResolution: _stale, ...call }) => ({
        ...call,
        status: 'awaiting_input',
        input: { inputId: event.inputId, server: event.server, requests: event.requests },
      }));
    case 'tool.elicitation.resolved': {
      const entry = Object.entries(state.pendingCalls).find(([, call]) => call.input?.inputId === event.inputId);
      if (entry === undefined) throw new Error(`run ${state.runId}: ${event.type} refers to unknown elicitation ${event.inputId}`);
      return withCall(state, entry[0], event.type, ({ input: _answered, ...call }) => ({
        ...call,
        status: 'started',
        inputResolution: { inputId: event.inputId, responses: event.responses },
      }));
    }
    case 'tool.elicitation.cancelled': {
      const entry = Object.entries(state.pendingCalls).find(([, call]) => call.input?.inputId === event.inputId);
      if (entry === undefined) throw new Error(`run ${state.runId}: ${event.type} refers to unknown elicitation ${event.inputId}`);
      return withCall(state, entry[0], event.type, ({ input: _withdrawn, ...call }) => ({ ...call, status: 'started' }));
    }
    case 'mcp.authorization.required':
      return state;
    case 'tool.started':
      return withCall(state, event.callId, event.type, (call) => ({ ...call, status: 'started', idemKey: event.idemKey, ...(event.basis === undefined ? {} : { basis: event.basis }) }));
    case 'verification.started':
      return { ...state, verification: withVerificationStarted(state.verification, event) };
    case 'verification.completed':
      return { ...state, verification: withVerificationCompleted(state.verification, event) };
    case 'tool.completed': {
      const completed = completeCall(state, event);
      return withoutHold({ ...completed, callResults: { ...completed.callResults, [event.callId]: event.status } }, event);
    }
    case 'tool.reconciled':
      return withoutHold(reconcileCall(state, event), event);
    case 'context.compacted':
      return { ...withCompactionRecorded(compact(state, event), event, true), ownCompactionEventSeq: event.seq };
    case 'context.inherited_compacted':
      return { ...state, inheritedCompactionRecorded: true };
    case 'context.compaction_rejected':
      return withCompactionRecorded(rejectCompaction(state, event), event, false);
    case 'context.inherited':
      return isReferenceInherited(event) ? applyReferenceInheritance(state, event) : applyInheritance(state, event);
    case 'context.truncated':
      return withReference(withForm(truncate(state, event), event), event);
    case 'user.compact':
      return state;
    case 'notice':
      return { ...state, notes: [...state.notes, { level: event.level, message: event.message, ...(event.code === undefined ? {} : { code: event.code }), ...(event.toolKey === undefined ? {} : { toolKey: event.toolKey }), ...(event.reduction === undefined ? {} : { reduction: event.reduction }) }] };
    case 'agent.message.delta':
      return withDelta(state, event, true);
    case 'agent.thought.delta':
      return withDelta(state, event, false);
    case 'model.stream.restarted':
      return withoutWithdrawn(state, event.itemIds);
    case 'tool.waiting':
      return withCall(state, event.callId, event.type, (call) => ({ ...call, awaiting: event.awaits }));
    case 'plan.updated':
      return { ...state, workingFacts: { ...state.workingFacts, plan: { seq: event.seq, entries: event.entries } } };
    case 'hook.completed':
      return withHookCompleted(state, event);
    case 'job.finished':
    case 'context.compacting':
    case 'tool.permission.classifying':
    case 'tool.permission.hooks_ended':
    case 'hook.started':
    case 'attempt.failed':
    case 'attempt.lost':
    case 'tool.updated':
    case 'usage.updated':
    case 'meter.observed':
    case 'context.contribution':
      return state;
    case 'context.governing_loaded':
      return { ...state, governingLoaded: { active: event.active, conflicts: event.conflicts } };
    case 'context.memories_loaded':
      return { ...state, memoriesLoaded: event.memories };
    case 'instructions.loaded':
      return { ...state, loadedInstructions: withInstruction(state.loadedInstructions, event.path, event.content, event.seq) };
    case 'skill.activated':
      return { ...state, activatedSkills: withSkill(state.activatedSkills, { name: event.name, content: event.content, seq: event.seq }) };
    case 'tool.loaded':
      return { ...state, loadedTools: withLoadedTools(state.loadedTools, event.names) };
    case 'tool.offered':
      return { ...state, offeredTools: [...event.names] };
    case 'loop.warned':
      return { ...state, loopWarned: { signature: event.signature } };
    case 'budget.exhausted':
      return state;
    case 'run.quiescent':
      return { ...state, quiescent: true };
    case 'tool.held': {
      const call = requireCall(state, event.callId, event.type);
      const held: HeldCall = {
        name: call.name,
        providerCallId: call.providerCallId,
        arguments: call.arguments,
        step: state.step,
        approvalId: event.approvalId,
        reason: event.reason,
        sinceSeq: event.seq,
        footprint: event.footprint,
        ...(call.subjectDigest === undefined ? {} : { subjectDigest: call.subjectDigest }),
        ...(call.options === undefined ? {} : { options: call.options }),
      };
      const { approvalId: _approval, options: _options, subjectDigest: _digest, suggestedRule: _rule, ...settled } = call;
      const again = state.heldCalls?.[event.callId] !== undefined;
      return { ...state, pendingCalls: { ...state.pendingCalls, [event.callId]: again ? { ...settled, status: 'completed' } : settled }, heldCalls: { ...state.heldCalls, [event.callId]: held } };
    }
    case 'tool.held.resolved':
      return withoutHold(withEventItems(state, event), event);
    case 'approval.rule.persisted': {
      const entry = Object.entries(state.pendingCalls).find(([, call]) => call.approvalId === event.approvalId);
      if (entry === undefined) throw new Error(`run ${state.runId}: ${event.type} refers to unknown approval ${event.approvalId}`);
      return withCall(state, entry[0], event.type, (call) => {
        if (call.resolution === undefined) throw new Error(`run ${state.runId}: ${event.type} for approval ${event.approvalId} precedes its resolution`);
        return { ...call, resolution: { ...call.resolution, rulePersisted: true } };
      });
    }
    default: {
      const unhandled: never = event;
      throw new Error(`run ${state.runId}: unhandled event ${JSON.stringify(unhandled)}`);
    }
  }
};

const CONVERSATION_WAIT_EVENTS: ReadonlySet<string> = new Set([
  'tool.permission.requested',
  'tool.permission.resolved',
  'tool.permission.cancelled',
  'tool.elicitation.requested',
  'tool.elicitation.resolved',
  'tool.elicitation.cancelled',
]);

const withAgentRow = (rows: readonly string[], event: AgentToolPayload): string[] => {
  const line = agentRowLineOf(toolRowViewOf(event));
  return line === undefined ? [...rows] : [...rows, line];
};

const waitsOfAgent = (state: RunState, event: RunEvent): boolean => state.pins?.['outputKind'] === 'conversation' && CONVERSATION_WAIT_EVENTS.has(event.type);

export const foldRunState = (state: RunState, event: RunEvent): RunState => {
  const next = !isOwnRunEvent(event) ? { ...state, agentCalls: agentCallStagesAfter(state.agentCalls, event), agentRows: withAgentRow(state.agentRows, event) } : waitsOfAgent(state, event) ? state : applyEvent(state, event);
  return { ...next, step: Math.max(next.step, event.step), lastSeq: event.seq };
};
