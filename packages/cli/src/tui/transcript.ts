import { CONTEXT_COMPACTED_TEXT, UNKNOWN_EFFECT_REASON, escapeTerminalLine, fallbackNoticeTextOn, isToolRowEvent, shortCommitSha, toolRowViewOf } from '@momonga/protocol';
import type { ApprovalShown, LoadedMemory, PermissionDenial, PermissionMode, PermissionOption, PublicRunEvent, RunEvent, SessionEventPayload, ToolKind, ToolRowView, UserShellRecord } from '@momonga/protocol';
import { attachedRow } from './attach.ts';
import { startFlow } from '../elicit/flow.ts';
import { mcpAuthorizationNotice } from '../mcp/messages.ts';
import { selectableModes } from '../modes.ts';
import type { ModeAvailability } from '../modes.ts';
import { classificationLevel, describeClassification, describeHook, describeVerification, hookLevel, verificationLevel } from '../policy-messages.ts';
import type { ElicitationFlow } from '../elicit/flow.ts';
import { describeRetryWait } from '../retry-wait.ts';
import { asChildEvent } from '../run/child-events.ts';
import { isTerminalStatus } from '../run/follow.ts';
import { isRecord } from '@momonga/foundation';
import { appliedDiffOf, DIFF_PREVIEW_ROWS, diffRowCount } from './screen/diff.ts';
import type { AppliedDiff, DiffFields } from './screen/diff.ts';
import { EMPTY_USAGE } from './screen/store.ts';
import { formatTokens } from '../format-tokens.ts';
import { OUTPUT_TAIL_MAX_BYTES, startWithinBytes, tailOf } from './screen/output-tail.ts';
import type { OutputTail } from './screen/output-tail.ts';
import type { FileLinks } from './screen/file-links.ts';
import { isPrompt } from '../run/prompt-event.ts';
import type { PromptEvent } from '../run/prompt-event.ts';
import type { TranscriptState, TranscriptStore } from './screen/store.ts';
import type { StartupBanner } from './startup.tsx';

export type ToolStatus = 'requested' | 'awaiting_approval' | 'running' | 'completed' | 'failed' | 'unknown';

export type PlanEntry = { content: string; priority: 'high' | 'medium' | 'low'; status: 'pending' | 'in_progress' | 'completed' };

export type Entry =
  | { kind: 'banner'; banner: StartupBanner }
  | { kind: 'user'; text: string; peer?: true; attachments?: readonly string[] }
  | { kind: 'assistant'; itemId: string; text: string; open: boolean; fileLinks?: FileLinks }
  | { kind: 'thought'; itemId: string; text: string; startedAt: number; endedAt?: number; expanded: boolean; window: number }
  | {
      kind: 'tool';
      callId: string;
      name?: string;
      title: string;
      toolKind?: ToolKind;
      rawInput: unknown;
      status: ToolStatus;
      calledAt: number;
      startedAt?: number;
      shownAt: number;
      output?: string;
      stored?: StoredResult;
      tail?: OutputTail;
      diff?: AppliedDiff;
      denial?: PermissionDenial;
      fileLinks?: FileLinks;
    }
  | { kind: 'plan'; entries: readonly PlanEntry[] }
  | { kind: 'notice'; level: 'info' | 'warning' | 'error'; text: string }
  | { kind: 'error'; text: string }
  | { kind: 'info'; text: string; tone?: 'dim' | 'output' }
  | { kind: 'wait'; text: string; retired?: true }
  | { kind: 'retired' };

export type ToolEntry = Extract<Entry, { kind: 'tool' }>;

export type StoredResult = { runId: string; callId: string };

export type PendingApproval = { approvalId: string; callId: string; options: readonly PermissionOption[]; reason: string; suggestedRule?: string; held?: true; unknownCallIds?: readonly string[]; shown?: ApprovalShown };

export type PendingElicitation = { inputId: string; callId: string; server: string; flow: ElicitationFlow; submitted: boolean };

export type Usage = { inputTokens: number; outputTokens: number; totalTokens: number };

export const compactedText = (tokensBefore: number, tokensAfter: number): string => `Compacted: ${formatTokens(tokensBefore)} -> ${formatTokens(tokensAfter)} tokens`;

const MAX_RECALLED_FILES_SHOWN = 2;
const MAX_RECALLED_MEMORIES_SHOWN = 3;

const formatRecalledFiles = (files: readonly string[]): string => {
  const shown = files.slice(0, MAX_RECALLED_FILES_SHOWN).map(escapeTerminalLine);
  const extra = files.length - shown.length;
  return extra > 0 ? `${shown.join(', ')} +${extra} more` : shown.join(', ');
};

const formatRecalledEvidence = (memory: LoadedMemory): string | undefined => {
  const files = memory.files ?? [];
  const commit = memory.commit === undefined || memory.commit === '' ? undefined : `@ ${escapeTerminalLine(shortCommitSha(memory.commit))}`;
  if (files.length > 0 && commit !== undefined) return `${formatRecalledFiles(files)} ${commit}`;
  if (files.length > 0) return formatRecalledFiles(files);
  if (commit !== undefined) return commit;
  return memory.status === 'unbound' ? 'no file/commit' : undefined;
};

const formatRecalledItem = (memory: LoadedMemory): string => {
  const evidence = formatRecalledEvidence(memory);
  const details = evidence === undefined ? memory.status : `${memory.status}, ${evidence}`;
  return `${escapeTerminalLine(memory.id)} (${details})`;
};

export const formatRecalledMemories = (memories: readonly LoadedMemory[]): string | undefined => {
  if (memories.length === 0) return undefined;
  const first = memories[0];
  if (memories.length === 1 && first !== undefined) return `memory recalled: ${formatRecalledItem(first)}`;
  const shown = memories.slice(0, MAX_RECALLED_MEMORIES_SHOWN).map((memory) => `  ${formatRecalledItem(memory)}`);
  const extra = memories.length - shown.length;
  return [
    `memories recalled (${memories.length}):`,
    ...shown,
    ...(extra > 0 ? [`  +${extra} more; /memory list`] : []),
  ].join('\n');
};

export type PhaseKind = 'queued' | 'model' | 'thinking' | 'responding' | 'tool' | 'classifying' | 'hook' | 'verifying' | 'compacting' | 'retry' | 'awaited';

export type RunPhase = { kind: PhaseKind; text: string; startedAt: number };

export type RunningTool = { callId: string; title: string; startedAt: number };

export type Subagent = { runId: string; agent: string; title: string | undefined; startedAt: number; awaitingApproval: boolean };

export const BANNER_KEY = 'banner';
const PLAN_KEY = 'plan';
const itemKey = (itemId: string): string => `item:${itemId}`;
const thoughtKey = (itemId: string): string => `thought:${itemId}`;
const callKey = (callId: string): string => `call:${callId}`;
const approvalKey = (approvalId: string): string => `approval:${approvalId}`;
const inputKey = (inputId: string): string => `input:${inputId}`;

export const sessionTokens = (state: Pick<TranscriptState, 'endedRunsTokens' | 'usage'>): number => state.endedRunsTokens + state.usage.totalTokens;

export const toolOf = (store: TranscriptStore, callId: string): ToolEntry | undefined => {
  const found = store.byKey(callKey(callId))?.entry;
  return found?.kind === 'tool' ? found : undefined;
};

export const closeAssistant = (store: TranscriptStore): void => {
  const open = store.open();
  if (open === undefined) return;
  store.change(open, (entry) => (entry.kind === 'assistant' && entry.open ? { ...entry, open: false } : entry));
  store.setOpen(undefined);
};

const closeThought = (store: TranscriptStore, endedAt: number): void => {
  const open = store.state().openThought;
  if (open === undefined) return;
  store.change(open, (entry) => (entry.kind === 'thought' ? { ...entry, endedAt } : entry));
  store.update({ openThought: undefined });
};

export const toggleThought = (store: TranscriptStore, itemId: string): void => {
  store.change(thoughtKey(itemId), (entry) => (entry.kind === 'thought' ? { ...entry, expanded: !entry.expanded } : entry));
};

export const toggleNewestThought = (store: TranscriptStore): void => {
  const newest = store.state().newestThought;
  if (newest !== undefined) store.change(newest, (entry) => (entry.kind === 'thought' ? { ...entry, expanded: !entry.expanded } : entry));
};

export const thoughtWindowOf = (viewportRows: number): number => Math.ceil(viewportRows / 3);

export const setThoughtWindow = (store: TranscriptStore, window: number): void => {
  const state = store.state();
  if (state.thoughtWindow === window) return;
  store.update({ thoughtWindow: window });
  if (state.openThought !== undefined) store.change(state.openThought, (entry) => (entry.kind === 'thought' ? { ...entry, window } : entry));
};

export const hasHiddenLines = (entry: ToolEntry): boolean => {
  if (entry.denial !== undefined) return false;
  if (entry.diff !== undefined) {
    if (entry.diff.hunks !== undefined && diffRowCount(entry.diff.hunks) > DIFF_PREVIEW_ROWS) return true;
    const blastIdx = entry.output?.indexOf('\n\nBlast radius (') ?? -1;
    const lspIdx = entry.output?.indexOf('\n\nLSP diagnostics') ?? -1;
    const start = [blastIdx, lspIdx].filter((idx) => idx >= 0);
    if (start.length > 0 && entry.output !== undefined) {
      const lines = entry.output.slice(Math.min(...start) + 2).split('\n').filter((line) => line.trim() !== '');
      return lines.length > 4;
    }
    return false;
  }
  return entry.tail !== undefined && entry.tail.hidden > 0;
};

const updateTool = (store: TranscriptStore, callId: string, change: (tool: ToolEntry) => ToolEntry): void => {
  const key = callKey(callId);
  store.change(key, (entry) => (entry.kind === 'tool' ? change(entry) : entry));
  const changed = store.byKey(key);
  if (changed === undefined || changed.entry.kind !== 'tool' || !hasHiddenLines(changed.entry)) return;
  const newest = store.state().newestExpandableTool;
  const held = newest === undefined ? undefined : store.byKey(newest);
  if (held === undefined || held.id < changed.id) store.update({ newestExpandableTool: key });
};

const keptOf = (output: string): string => output.slice(startWithinBytes(output, output.length, OUTPUT_TAIL_MAX_BYTES));

const withOutput = (tool: ToolEntry, output: string, shownAt: number, stored?: StoredResult): ToolEntry => {
  const { tail: _tail, diff: _diff, stored: _stored, ...rest } = tool;
  const tail = tailOf(output);
  return { ...rest, output: keptOf(output), shownAt, ...(tail === undefined ? {} : { tail }), ...(stored === undefined ? {} : { stored }) };
};

const storedOf = (event: { runId: string; callId: string }): StoredResult => {
  const qualified = `${event.runId}/`;
  return { runId: event.runId, callId: event.callId.startsWith(qualified) ? event.callId.slice(qualified.length) : event.callId };
};

const shownPathOf = ({ title, name }: ToolEntry): string => (name === undefined ? title : title.slice(title.indexOf(`${name} `) + name.length + 1));

const withDiff = (tool: ToolEntry, fields: DiffFields): ToolEntry => {
  const diff = appliedDiffOf(shownPathOf(tool), fields);
  return diff === undefined ? tool : { ...tool, diff };
};

const reportedText = (content: readonly unknown[]): string =>
  content
    .map((item) => {
      const inner = isRecord(item) && item['type'] === 'content' ? item['content'] : undefined;
      const text = isRecord(inner) && inner['type'] === 'text' ? inner['text'] : undefined;
      return typeof text === 'string' ? text : '';
    })
    .join('');

export type UserToolStart = { id: string; name: string; title: string; startedAt: number };

export const userToolStarted = (store: TranscriptStore, { id, name, title, startedAt }: UserToolStart): void => {
  appendEntry(store, { kind: 'tool', callId: id, name, title, toolKind: 'execute', rawInput: undefined, status: 'running', calledAt: startedAt, shownAt: startedAt }, callKey(id));
  store.update({ runningTools: [...store.state().runningTools, { callId: id, title, startedAt }] });
};

export const userToolOutput = (store: TranscriptStore, id: string, text: string): void => {
  updateTool(store, id, (tool) => withOutput(tool, `${tool.output ?? ''}${text}`, tool.shownAt));
};

export type UserToolEnd = { status: Extract<ToolStatus, 'completed' | 'failed' | 'unknown'>; title: string; output: string | undefined; endedAt: number };

export const userToolEnded = (store: TranscriptStore, id: string, { status, title, output, endedAt }: UserToolEnd): void => {
  updateTool(store, id, (tool) => ({ ...(output === undefined ? { ...tool, shownAt: endedAt } : withOutput(tool, output, endedAt)), status, title }));
  store.update({ runningTools: store.state().runningTools.filter((tool) => tool.callId !== id) });
};

export const tickRunningTools = (store: TranscriptStore, now: number): void => {
  for (const { callId } of store.state().runningTools) {
    updateTool(store, callId, (tool) => {
      const origin = tool.startedAt ?? tool.calledAt;
      return tool.status !== 'running' || Math.floor((now - origin) / 1000) === Math.floor((tool.shownAt - origin) / 1000) ? tool : { ...tool, shownAt: now };
    });
  }
};

export const withElicitationFlow = (store: TranscriptStore, flow: ElicitationFlow, submitted = false): void => {
  const { elicitation } = store.state();
  if (elicitation !== undefined) store.update({ elicitation: { ...elicitation, flow, submitted } });
};

export const appendEntry = (store: TranscriptStore, entry: Entry, key?: string): void => {
  store.append(entry, key);
};

export const retireWaits = (store: TranscriptStore): void => {
  for (let index = 0; index < store.count(); index += 1) {
    const stored = store.at(index);
    if (stored.entry.kind === 'wait' && stored.entry.retired !== true) {
      store.changeId(stored.id, (entry) => (entry.kind === 'wait' ? { ...entry, retired: true } : entry));
    }
  }
};

type Pending = { readonly callId: string };

type Prompts<T extends Pending> = { head: T | undefined; queued: readonly T[] };

const enqueue = <T extends Pending>(prompts: Prompts<T>, item: T, same: (other: T) => boolean): Prompts<T> => {
  if (prompts.head !== undefined && same(prompts.head)) return prompts;
  if (prompts.queued.some(same)) return prompts;
  return prompts.head === undefined ? { head: item, queued: prompts.queued } : { head: prompts.head, queued: [...prompts.queued, item] };
};

const dequeue = <T extends Pending>(prompts: Prompts<T>, same: (other: T) => boolean): { prompts: Prompts<T>; removed: T } | undefined => {
  if (prompts.head !== undefined && same(prompts.head)) return { prompts: { head: prompts.queued[0], queued: prompts.queued.slice(1) }, removed: prompts.head };
  const removed = prompts.queued.find(same);
  if (removed === undefined) return undefined;
  return { prompts: { head: prompts.head, queued: prompts.queued.filter((other) => !same(other)) }, removed };
};

const releaseTool = (store: TranscriptStore, callId: string): void => {
  updateTool(store, callId, (tool) => (tool.status === 'awaiting_approval' ? { ...tool, status: 'requested' } : tool));
};

const retirePlan = (store: TranscriptStore, replacement: Entry): void => {
  store.change(PLAN_KEY, () => replacement);
  store.forget(PLAN_KEY);
};

const planText = (entries: readonly PlanEntry[]): string => entries.map((item) => `${item.status === 'completed' ? '[x]' : '[ ]'} ${item.content}`).join('\n');

const withdraw = (store: TranscriptStore, key: string): void => {
  if (store.byKey(key) === undefined) return;
  store.change(key, () => ({ kind: 'retired' }));
  store.forget(key);
  if (store.open() === key) store.setOpen(undefined);
  const { openThought, newestThought } = store.state();
  if (openThought === key || newestThought === key) store.update({ ...(openThought === key ? { openThought: undefined } : {}), ...(newestThought === key ? { newestThought: undefined } : {}) });
};

export type SessionRecordEvent = Extract<SessionEventPayload, { type: 'hook.completed' | 'notice' }>;

export const foldSessionRecord = (store: TranscriptStore, event: SessionRecordEvent): void => {
  if (event.type === 'notice') {
    appendEntry(store, { kind: 'notice', level: event.level, text: event.fallback === undefined ? event.message : fallbackNoticeTextOn(event.fallback, 'tui') });
    return;
  }
  const lines = describeHook(event);
  if (lines.length > 0) appendEntry(store, { kind: 'notice', level: hookLevel(event), text: lines.map(escapeTerminalLine).join('\n') });
};

const appendCall = (store: TranscriptStore, row: Extract<ToolRowView, { stage: 'call' }>, createdAt: number): void => {
  appendEntry(
    store,
    {
      kind: 'tool',
      callId: row.callId,
      ...(row.name === undefined ? {} : { name: row.name }),
      title: row.title,
      ...(row.kind === undefined ? {} : { toolKind: row.kind }),
      rawInput: store.state().callInputs.inputOf({ callId: row.callId, rawInput: row.input }),
      status: 'requested',
      calledAt: createdAt,
      shownAt: createdAt,
    },
    callKey(row.callId),
  );
};

const withProgress = (tool: ToolEntry, row: Extract<ToolRowView, { stage: 'started' | 'updated' }>): ToolEntry => {
  const titled = row.title === undefined ? tool : { ...tool, title: row.title };
  return row.content === undefined ? titled : withOutput(titled, reportedText(row.content), titled.shownAt);
};

const foldToolRow = (store: TranscriptStore, event: { runId: string; createdAt: number }, row: ToolRowView): void => {
  switch (row.stage) {
    case 'call':
      closeThought(store, event.createdAt);
      closeAssistant(store);
      appendCall(store, row, event.createdAt);
      return;
    case 'started':
      updateTool(store, row.callId, (tool) => withProgress({ ...tool, status: 'running', startedAt: event.createdAt, shownAt: event.createdAt }, row));
      return;
    case 'updated':
      updateTool(store, row.callId, (tool) => withProgress(tool, row));
      return;
    case 'completed': {
      const { denial } = row.facts;
      if (denial?.source === 'held' && heldApprovalsOf(store.state()).some((approval) => approval.callId === row.callId)) return;
      updateTool(store, row.callId, (tool) => {
        const titled = row.title === undefined ? tool : { ...tool, title: row.title };
        const ended: ToolEntry = { ...withOutput(titled, row.output, event.createdAt, storedOf({ runId: event.runId, callId: row.callId })), status: row.status, ...(denial === undefined ? {} : { denial }) };
        return row.status === 'completed' ? withDiff(ended, row.facts) : ended;
      });
      return;
    }
  }
};

const foldEntries = (store: TranscriptStore, event: PublicRunEvent): void => {
  const state = store.state();
  if (isToolRowEvent(event)) {
    foldToolRow(store, event, toolRowViewOf(event));
    return;
  }
  switch (event.type) {
    case 'user.message':
      if (event.source !== undefined) appendEntry(store, userEntryOf(event));
      appendAttachmentNotes(store, event);
      return;
    case 'agent.thought.delta': {
      const key = thoughtKey(event.itemId);
      if (store.byKey(key) !== undefined) {
        store.change(key, (entry) => (entry.kind === 'thought' ? { ...entry, text: entry.text + event.text } : entry));
        return;
      }
      closeAssistant(store);
      appendEntry(store, { kind: 'thought', itemId: event.itemId, text: event.text, startedAt: event.createdAt, expanded: false, window: state.thoughtWindow }, key);
      store.update({ openThought: key, newestThought: key });
      return;
    }
    case 'agent.message.delta': {
      closeThought(store, event.createdAt);
      const key = itemKey(event.itemId);
      if (store.byKey(key) !== undefined) {
        store.change(key, (entry) => (entry.kind === 'assistant' ? { ...entry, text: entry.text + event.text } : entry));
        return;
      }
      closeAssistant(store);
      appendEntry(store, { kind: 'assistant', itemId: event.itemId, text: event.text, open: true }, key);
      store.setOpen(key);
      return;
    }
    case 'model.stream.restarted':
      for (const itemId of event.itemIds) for (const key of [itemKey(itemId), thoughtKey(itemId)]) withdraw(store, key);
      return;
    case 'tool.permission.requested': {
      const pending: PendingApproval = {
        approvalId: event.approvalId,
        callId: event.callId,
        options: event.options,
        reason: event.reason,
        ...(event.suggestedRule === undefined ? {} : { suggestedRule: event.suggestedRule }),
        shown: event.shown,
      };
      const prompts = enqueue({ head: state.approval, queued: state.queuedApprovals }, pending, (other) => other.approvalId === event.approvalId);
      store.name(approvalKey(event.approvalId), callKey(event.callId));
      updateTool(store, event.callId, (tool) => ({ ...tool, status: 'awaiting_approval' }));
      store.update({ approval: prompts.head, queuedApprovals: prompts.queued });
      return;
    }
    case 'tool.unknown.requested': {
      const [callId] = event.callIds;
      if (callId === undefined) throw new Error(`approval ${event.approvalId} asks about no call`);
      const pending: PendingApproval = { approvalId: event.approvalId, callId, options: event.options, reason: UNKNOWN_EFFECT_REASON, unknownCallIds: event.callIds };
      const prompts = enqueue({ head: state.approval, queued: state.queuedApprovals }, pending, (other) => other.approvalId === event.approvalId);
      store.name(approvalKey(event.approvalId), callKey(callId));
      store.update({ approval: prompts.head, queuedApprovals: prompts.queued });
      return;
    }
    case 'tool.unknown.resolved':
    case 'tool.unknown.cancelled':
    case 'tool.permission.resolved':
    case 'tool.permission.cancelled': {
      const settled = dequeue({ head: state.approval, queued: state.queuedApprovals }, (other) => other.approvalId === event.approvalId);
      if (settled === undefined) return;
      store.forget(approvalKey(event.approvalId));
      releaseTool(store, settled.removed.callId);
      store.update({ approval: settled.prompts.head, queuedApprovals: settled.prompts.queued });
      return;
    }
    case 'tool.elicitation.requested': {
      const pending: PendingElicitation = { inputId: event.inputId, callId: event.callId, server: event.server, flow: startFlow(event.requests, event.server), submitted: false };
      const prompts = enqueue({ head: state.elicitation, queued: state.queuedElicitations }, pending, (other) => other.inputId === event.inputId);
      store.name(inputKey(event.inputId), callKey(event.callId));
      updateTool(store, event.callId, (tool) => ({ ...tool, status: 'awaiting_approval' }));
      store.update({ elicitation: prompts.head, queuedElicitations: prompts.queued });
      return;
    }
    case 'tool.elicitation.resolved':
    case 'tool.elicitation.cancelled': {
      const settled = dequeue({ head: state.elicitation, queued: state.queuedElicitations }, (other) => other.inputId === event.inputId);
      if (settled === undefined) return;
      store.forget(inputKey(event.inputId));
      releaseTool(store, settled.removed.callId);
      store.update({ elicitation: settled.prompts.head, queuedElicitations: settled.prompts.queued });
      return;
    }
    case 'mcp.authorization.required':
      appendEntry(store, { kind: 'notice', level: 'warning', text: escapeTerminalLine(mcpAuthorizationNotice(event.server)) });
      return;
    case 'tool.held': {
      const hold = (approval: PendingApproval): PendingApproval => (approval.approvalId === event.approvalId ? { ...approval, held: true } : approval);
      store.update({ approval: state.approval === undefined ? undefined : hold(state.approval), queuedApprovals: state.queuedApprovals.map(hold) });
      return;
    }
    case 'tool.held.resolved':
      updateTool(store, event.callId, (tool) => ({ ...withOutput(tool, event.output, event.createdAt, storedOf(event)), status: event.status }));
      return;
    case 'hook.completed':
      foldSessionRecord(store, event);
      return;
    case 'verification.completed':
      appendEntry(store, { kind: 'notice', level: verificationLevel(event), text: escapeTerminalLine(describeVerification(event)) });
      return;
    case 'tool.permission.classified':
      appendEntry(store, { kind: 'notice', level: classificationLevel(event), text: escapeTerminalLine(describeClassification(event, toolOf(store, event.callId)?.title ?? event.callId)) });
      return;
    case 'tool.reconciled':
      updateTool(store, event.callId, (tool) => {
        const settled: ToolEntry = {
          ...withOutput(tool, event.output, event.createdAt, storedOf(event)),
          status: event.outcome === 'unknown' ? 'unknown' : event.outcome === 'already_applied' ? 'completed' : 'failed',
        };
        return event.outcome === 'already_applied' ? withDiff(settled, event) : settled;
      });
      return;
    case 'plan.updated':
      retirePlan(store, { kind: 'retired' });
      appendEntry(store, { kind: 'plan', entries: event.entries }, PLAN_KEY);
      return;
    case 'usage.updated':
      store.update({ usage: { inputTokens: event.inputTokens, outputTokens: event.outputTokens, totalTokens: event.totalTokens } });
      return;
    case 'model.responded':
      state.callInputs.observe(event as RunEvent);
      store.update({ contextTokens: event.response.usage.total_tokens, ...(event.target === undefined ? {} : { answeringTarget: event.target }) });
      if (event.target !== undefined && state.answeringTarget !== undefined && state.answeringTarget !== event.target)
        appendEntry(store, { kind: 'info', text: `model changed: ${state.shownModels.get(state.answeringTarget) ?? state.answeringTarget} -> ${state.shownModels.get(event.target) ?? event.target}` });
      return;
    case 'context.compacted':
      appendEntry(store, {
        kind: 'notice',
        level: 'info',
        text: event.tokensBefore === undefined || event.tokensAfter === undefined ? CONTEXT_COMPACTED_TEXT : compactedText(event.tokensBefore, event.tokensAfter),
      });
      return;
    case 'notice':
      foldSessionRecord(store, event);
      return;
    case 'tool.loaded':
      appendEntry(store, { kind: 'info', text: `tools loaded: ${event.names.join(', ')}` });
      return;
    case 'context.memories_loaded': {
      const prior = state.recalledMemoriesRunId === event.runId ? state.shownRecalledMemories : new Set<string>();
      const added = event.memories.filter((memory) => !prior.has(memory.id));
      const text = formatRecalledMemories(added);
      if (text !== undefined) appendEntry(store, { kind: 'info', text });
      if (added.length > 0 || state.recalledMemoriesRunId !== event.runId) {
        const next = new Set(prior);
        for (const memory of added) next.add(memory.id);
        store.update({ recalledMemoriesRunId: event.runId, shownRecalledMemories: next });
      }
      return;
    }
    case 'attempt.failed':
      store.update({ lastFailure: event });
      return;
    case 'run.status': {
      if (!isTerminalStatus(event.to)) {
        store.update({ runStatus: event.to });
        return;
      }
      closeThought(store, event.createdAt);
      closeAssistant(store);
      const plan = store.byKey(PLAN_KEY)?.entry;
      if (plan?.kind === 'plan') retirePlan(store, { kind: 'info', text: planText(plan.entries) });
      store.update({
        runStatus: event.to,
        approval: undefined,
        queuedApprovals: [],
        elicitation: undefined,
        queuedElicitations: [],
        usage: EMPTY_USAGE,
        endedRunsTokens: sessionTokens(state),
        recalledMemoriesRunId: undefined,
        shownRecalledMemories: new Set(),
      });
      return;
    }
    default:
      return;
  }
};

export const WAITING_FOR_MODEL = 'waiting for the model';

const toolsPhase = (tools: readonly RunningTool[]): RunPhase | undefined => {
  const newest = tools.at(-1);
  if (newest === undefined) return undefined;
  return { kind: 'tool', text: `running ${newest.title}${tools.length > 1 ? ` +${tools.length - 1}` : ''}`, startedAt: newest.startedAt };
};

const awaitedText = (awaits: Extract<PublicRunEvent, { type: 'tool.waiting' }>['awaits']): string => (awaits.kind === 'run' ? `waiting for subagent ${awaits.agent}` : `waiting for job ${awaits.jobId}`);

const foldPhase = (store: TranscriptStore, event: PublicRunEvent): void => {
  const state = store.state();
  if (state.awaitingPrompt && (event.type !== 'run.status' || isTerminalStatus(event.to))) store.update({ awaitingPrompt: false });
  const startedAt = event.createdAt;
  const begin = (kind: PhaseKind, text: string): void => store.update({ phase: { kind, text, startedAt } });
  const withTools = (runningTools: readonly RunningTool[]): void => store.update({ runningTools, phase: toolsPhase(runningTools) });
  if (isToolRowEvent(event)) {
    const row = toolRowViewOf(event);
    switch (row.stage) {
      case 'call':
        withTools([...state.runningTools, { callId: row.callId, title: row.title, startedAt }]);
        return;
      case 'started': {
        const existing = state.runningTools.find((tool) => tool.callId === row.callId);
        if (state.phase?.kind === 'tool' && existing?.startedAt === startedAt) return;
        const running = existing === undefined
          ? [...state.runningTools, { callId: row.callId, title: toolOf(store, row.callId)?.title ?? row.callId, startedAt }]
          : state.runningTools.map((tool) => (tool.callId === row.callId ? { ...tool, startedAt } : tool));
        withTools(running);
        return;
      }
      case 'updated':
        return;
      case 'completed':
        withTools(state.runningTools.filter((tool) => tool.callId !== row.callId));
        return;
    }
  }
  switch (event.type) {
    case 'model.requested':
      store.update({ phase: { kind: 'model', text: WAITING_FOR_MODEL, startedAt: state.phase?.kind === 'queued' ? state.phase.startedAt : startedAt } });
      return;
    case 'model.stream.restarted':
      begin('model', WAITING_FOR_MODEL);
      return;
    case 'agent.thought.delta':
      if (state.phase?.kind !== 'thinking') begin('thinking', 'thinking');
      return;
    case 'agent.message.delta':
      if (state.phase?.kind !== 'responding') begin('responding', 'responding');
      return;
    case 'tool.reconciled':
      withTools(state.runningTools.filter((tool) => tool.callId !== event.callId));
      return;
    case 'tool.permission.classifying':
      begin('classifying', 'checking this call');
      return;
    case 'hook.started':
      begin('hook', `running hook ${event.event}`);
      return;
    case 'verification.started':
      begin('verifying', `checking the completion condition ${escapeTerminalLine(event.command)}`);
      return;
    case 'context.compacting':
      begin('compacting', 'compacting the conversation');
      return;
    case 'tool.waiting':
      begin('awaited', awaitedText(event.awaits));
      return;
    case 'run.quiescent':
      begin('awaited', QUIESCENT_PHASE_TEXT);
      return;
    case 'tool.permission.classified':
      if (state.phase?.kind === 'classifying') withTools(state.runningTools);
      return;
    case 'hook.completed':
      if (event.mode !== 'async' && event.mode !== 'rewake' && state.phase?.kind === 'hook') withTools(state.runningTools);
      return;
    case 'verification.completed':
      if (state.phase?.kind === 'verifying') withTools(state.runningTools);
      return;
    case 'context.compacted':
    case 'context.compaction_rejected':
      if (state.phase?.kind === 'compacting') withTools(state.runningTools);
      return;
    case 'model.responded':
    case 'model.rejected':
      if (state.phase?.kind === 'model' || state.phase?.kind === 'thinking' || state.phase?.kind === 'responding') withTools(state.runningTools);
      return;
    case 'attempt.failed':
    case 'attempt.lost':
      withTools([]);
      return;
    case 'run.status':
      if (isTerminalStatus(event.to)) withTools([]);
      else if (event.to === 'RUNNING') {
        if (state.runningTools.length > 0) withTools(state.runningTools);
        else if (event.from === 'QUEUED') {
          if (state.phase?.kind !== 'queued') begin('queued', WAITING_FOR_MODEL);
        } else if (state.phase?.kind !== 'queued') withTools([]);
      } else if (event.to === 'QUEUED' && state.lastFailure !== undefined) store.update({ lastFailure: undefined, phase: { kind: 'retry', text: describeRetryWait(state.lastFailure), startedAt } });
      else if (event.to === 'QUEUED' && state.runningTools.length === 0) {
        if (state.phase?.kind !== 'queued') begin('queued', WAITING_FOR_MODEL);
      }
      return;
    default:
      return;
  }
};

export type FoldStep = (step: () => void) => void;

export type Folding = { phase: FoldStep; entries: FoldStep };

const inPlace: FoldStep = (step) => step();

const IN_PLACE: Folding = { phase: inPlace, entries: inPlace };

export const foldEvent = (store: TranscriptStore, event: PublicRunEvent, folding: Folding = IN_PLACE): void => {
  folding.phase(() => foldPhase(store, event));
  folding.entries(() => foldEntries(store, event));
};

export { isPrompt };
export type { PromptEvent };

const attachmentRowsOf = (event: Pick<PromptEvent, 'attachments'>): string[] =>
  (event.attachments ?? []).flatMap((part) => (part.type === 'attached_file' ? [attachedRow(part)] : part.type === 'forge_issue' ? [`issue ${part.issue}`] : []));

const appendAttachmentNotes = (store: TranscriptStore, event: PromptEvent): void => {
  for (const part of event.attachments ?? []) if (part.type === 'attachment_note') appendEntry(store, { kind: 'notice', level: 'warning', text: part.shown });
};

export const promptDisplayText = (event: Pick<PromptEvent, 'text' | 'peerSender'>): string => {
  if (event.peerSender === undefined) return event.text;
  const sender = escapeTerminalLine(event.peerSender.name ?? event.peerSender.sessionId.slice(0, 8));
  return `[from ${sender} · ${escapeTerminalLine(event.peerSender.cwd)}] ${event.text}`;
};

const userEntryOf = (event: Pick<PromptEvent, 'text' | 'peerSender' | 'attachments'>): Extract<Entry, { kind: 'user' }> => {
  const attachments = attachmentRowsOf(event);
  return {
    kind: 'user',
    text: promptDisplayText(event),
    ...(event.peerSender === undefined ? {} : { peer: true as const }),
    ...(attachments.length === 0 ? {} : { attachments }),
  };
};

const foldPrompt = (store: TranscriptStore, event: PromptEvent): void => {
  appendEntry(store, userEntryOf(event));
  appendAttachmentNotes(store, event);
  if (store.state().awaitingPrompt) store.update({ awaitingPrompt: false });
};

export const foldLiveEvent = (store: TranscriptStore, event: PublicRunEvent, firstSeq: number | undefined, folding: Folding = IN_PLACE): void => {
  if (isPrompt(event, firstSeq)) folding.entries(() => foldPrompt(store, event));
  else foldEvent(store, event, folding);
};

export const foldReplayedEvent = (store: TranscriptStore, event: PublicRunEvent, firstSeq: number | undefined, showShell: (record: UserShellRecord) => void, folding: Folding = IN_PLACE): void => {
  if (!isPrompt(event, firstSeq)) {
    foldEvent(store, event, folding);
    return;
  }
  folding.entries(() => {
    for (const record of event.shell ?? []) showShell(record);
    foldPrompt(store, event);
  });
};

export const runStarting = (store: TranscriptStore, startedAt: number): void => {
  store.update({ runStatus: 'QUEUED', phase: { kind: 'queued', text: WAITING_FOR_MODEL, startedAt }, awaitingPrompt: true });
};

export const runCreated = (store: TranscriptStore, runId: string, startedAt: number): void => {
  const state = store.state();
  const phase = state.phase?.kind === 'queued' && state.awaitingPrompt ? state.phase : { kind: 'queued' as const, text: WAITING_FOR_MODEL, startedAt };
  store.update({ runId, runStatus: 'QUEUED', phase, awaitingPrompt: true });
};

export const handOverLineOf = (from: string, to: string): string => `── conversation handed over: ${from} → ${to} ──`;

export const modelChosen = (store: TranscriptStore): void => {
  store.update({ answeringTarget: undefined });
};

export const runLeft = (store: TranscriptStore): void => {
  closeAssistant(store);
  store.update({ phase: undefined, runningTools: [], awaitingPrompt: false });
};

export const HELD_PANEL_LINE = 'Held: the run goes on with other work while this call waits for you.';

export const QUIESCENT_PHASE_TEXT = 'waiting for your approval, nothing else can proceed';

type OpenPrompts = Pick<TranscriptState, 'approval' | 'queuedApprovals' | 'elicitation'>;

const heldApprovalsOf = (state: Pick<TranscriptState, 'approval' | 'queuedApprovals'>): PendingApproval[] =>
  [...(state.approval === undefined ? [] : [state.approval]), ...state.queuedApprovals].filter((approval) => approval.held === true);

export const promptTakesFocus = (state: OpenPrompts & Pick<TranscriptState, 'phase' | 'runStatus'>): boolean =>
  state.elicitation !== undefined || (state.approval !== undefined && (state.approval.held !== true || state.runStatus === 'WAITING_HUMAN' || state.phase?.kind === 'awaited'));

export const blockingPrompt = (state: OpenPrompts): boolean => state.elicitation !== undefined || (state.approval !== undefined && state.approval.held !== true);

export const heldPhaseText = (count: number): string => `${count} call${count === 1 ? '' : 's'} held for your approval`;

export const shownRunPhase = (state: OpenPrompts & Pick<TranscriptState, 'phase'>): RunPhase | undefined => {
  if (blockingPrompt(state) || state.phase === undefined) return undefined;
  const held = heldApprovalsOf(state).length;
  return held === 0 ? state.phase : { ...state.phase, text: `${state.phase.text} · ${heldPhaseText(held)}` };
};

const withSubagent = (store: TranscriptStore, runId: string, change: (subagent: Subagent) => Subagent): void => {
  const { subagents } = store.state();
  if (subagents.some((subagent) => subagent.runId === runId)) store.update({ subagents: subagents.map((subagent) => (subagent.runId === runId ? change(subagent) : subagent)) });
};

export const subagentStarted = (store: TranscriptStore, agent: string, runId: string, startedAt: number): void => {
  store.update({ subagents: [...store.state().subagents.filter((subagent) => subagent.runId !== runId), { runId, agent, title: undefined, startedAt, awaitingApproval: false }] });
};

export const subagentEnded = (store: TranscriptStore, runId: string): void => {
  store.update({ subagents: store.state().subagents.filter((subagent) => subagent.runId !== runId) });
};

const foldSubagent = (store: TranscriptStore, event: PublicRunEvent): void => {
  if (isToolRowEvent(event)) {
    if (toolRowViewOf(event).stage !== 'started') return;
    const title = toolOf(store, `${event.runId}/${event.callId}`)?.title;
    withSubagent(store, event.runId, (subagent) => ({ ...subagent, title: title === undefined ? subagent.title : title.slice(title.indexOf(': ') + 2) }));
    return;
  }
  switch (event.type) {
    case 'tool.permission.requested':
    case 'tool.unknown.requested':
      withSubagent(store, event.runId, (subagent) => ({ ...subagent, awaitingApproval: true }));
      return;
    case 'tool.unknown.resolved':
    case 'tool.unknown.cancelled':
    case 'tool.permission.resolved':
    case 'tool.permission.cancelled':
      withSubagent(store, event.runId, (subagent) => ({ ...subagent, awaitingApproval: false }));
      return;
    default:
      return;
  }
};

export const foldChildEvent = (store: TranscriptStore, event: PublicRunEvent, agent: string, around: FoldStep = inPlace): void => {
  const child = asChildEvent(event, agent);
  around(() => {
    if (child === undefined) return;
    const row = isToolRowEvent(child) ? toolRowViewOf(child) : undefined;
    if (row?.stage === 'call') appendCall(store, row, child.createdAt);
    else foldEntries(store, child);
    foldSubagent(store, event);
  });
};

export type ModeCycleInput = ModeAvailability & { current: PermissionMode };

export const nextMode = ({ current, ...availability }: ModeCycleInput): PermissionMode => {
  const available = selectableModes(availability);
  const index = available.indexOf(current);
  const next = available[(index + 1) % available.length];
  if (next === undefined) throw new Error('no permission mode is available to cycle to');
  return next;
};
