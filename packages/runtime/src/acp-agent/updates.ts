import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { isRecord } from '@momonga/foundation';
import { AGENT_TOOL_END_STATUSES, agentContentText, AGENT_TOOL_OPEN_STATUSES, CONTEXT_COMPACTED_TEXT, TOOL_KINDS, agentStateFactOf } from '@momonga/protocol';
import type { AgentCallStage, AgentStateFact, AgentToolEndStatus, AgentToolPayload, AgentToolShown, AgentToolStatus, RunEventPayload, SessionEventPayload, ToolKind } from '@momonga/protocol';

export type AgentUpdatePhase = 'live' | 'replay';

export type AgentTurnPosition = { readonly step: number; readonly attempt: number };

export type AgentUpdateContext = {
  readonly phase: AgentUpdatePhase;
  readonly position: AgentTurnPosition;
  stageOf(callId: string): AgentCallStage | undefined;
};

export type AgentRunPayload = Extract<RunEventPayload, { type: 'agent.message.delta' | 'agent.thought.delta' | 'plan.updated' | 'notice' }> | AgentToolPayload;

export type AgentUpdateEffect =
  | { readonly kind: 'run'; readonly payload: AgentRunPayload }
  | { readonly kind: 'session'; readonly payload: Extract<SessionEventPayload, { type: 'agent.state' }> }
  | { readonly kind: 'notice'; readonly message: string };

type Fields = Readonly<Record<string, unknown>>;

type Reading = readonly AgentUpdateEffect[] | 'malformed';

type UpdateKind = SessionUpdate['sessionUpdate'];

type UpdateCategory = 'state' | 'history';

const NOTHING: readonly AgentUpdateEffect[] = [];

const run = (payload: AgentRunPayload): AgentUpdateEffect => ({ kind: 'run', payload });

const oneOf = <T extends string>(allowed: readonly T[], value: unknown): T | undefined => allowed.find((candidate) => candidate === value);

const absent = (value: unknown): boolean => value === undefined || value === null;

const stateOf = (candidate: Fields): Reading => {
  const fact: AgentStateFact | undefined = agentStateFactOf(candidate);
  return fact === undefined ? 'malformed' : [{ kind: 'session', payload: { type: 'agent.state', ...fact } }];
};

const chunkOf = (type: 'agent.message.delta' | 'agent.thought.delta', kind: UpdateKind, update: Fields, { position }: AgentUpdateContext): Reading => {
  const { content, messageId } = update;
  if (!isRecord(content) || typeof content['type'] !== 'string' || (!absent(messageId) && typeof messageId !== 'string')) return 'malformed';
  if (content['type'] !== 'text') return NOTHING;
  if (typeof content['text'] !== 'string') return 'malformed';
  return [run({ type, step: position.step, attempt: position.attempt, itemId: typeof messageId === 'string' ? messageId : kind, text: content['text'] })];
};

const isLocation = (value: unknown): value is { path: string; line?: number } =>
  isRecord(value) && typeof value['path'] === 'string' && (absent(value['line']) || (typeof value['line'] === 'number' && Number.isInteger(value['line']) && value['line'] >= 0));

const shownOf = (update: Fields): AgentToolShown | undefined => {
  const { title, locations, content } = update;
  if (!absent(title) && typeof title !== 'string') return undefined;
  if (!absent(locations) && !(Array.isArray(locations) && locations.every(isLocation))) return undefined;
  if (!absent(content) && !Array.isArray(content)) return undefined;
  return {
    ...(typeof title === 'string' ? { title } : {}),
    ...(Array.isArray(locations) ? { locations: locations.map(({ path, line }: { path: string; line?: number | null }) => (typeof line === 'number' ? { path, line } : { path })) } : {}),
    ...(Array.isArray(content) ? { content } : {}),
  };
};

const STATUSES: readonly AgentToolStatus[] = [...AGENT_TOOL_OPEN_STATUSES, ...AGENT_TOOL_END_STATUSES];

const statusOf = (value: unknown): AgentToolStatus | undefined | 'malformed' => (absent(value) ? undefined : (oneOf(STATUSES, value) ?? 'malformed'));

const endOf = (callId: string, status: AgentToolEndStatus, shown: AgentToolShown): AgentUpdateEffect => run({ type: 'agent.tool.completed', callId, status, output: agentContentText(shown.content ?? []), ...shown });

const toolCallOf = (update: Fields, context: AgentUpdateContext): Reading => {
  const { toolCallId, title, kind, rawInput } = update;
  const status = statusOf(update['status']);
  const shown = shownOf(update);
  const toolKind: ToolKind | undefined = absent(kind) ? undefined : oneOf(TOOL_KINDS, kind);
  if (typeof toolCallId !== 'string' || typeof title !== 'string' || shown === undefined || status === 'malformed' || (!absent(kind) && toolKind === undefined)) return 'malformed';
  if (context.stageOf(toolCallId) !== undefined) return 'malformed';
  const call = run({ type: 'agent.tool.call', callId: toolCallId, ...shown, title, ...(toolKind === undefined ? {} : { kind: toolKind }), ...(status === undefined ? {} : { status }), ...(rawInput === undefined ? {} : { rawInput }) });
  if (status === 'in_progress') return [call, run({ type: 'agent.tool.started', callId: toolCallId })];
  const end = oneOf(AGENT_TOOL_END_STATUSES, status);
  return end === undefined ? [call] : [call, endOf(toolCallId, end, { ...(shown.content === undefined ? {} : { content: shown.content }) })];
};

const toolCallUpdateOf = (update: Fields, context: AgentUpdateContext): Reading => {
  const { toolCallId } = update;
  const status = statusOf(update['status']);
  const shown = shownOf(update);
  if (typeof toolCallId !== 'string' || shown === undefined || status === 'malformed') return 'malformed';
  const stage = context.stageOf(toolCallId);
  if (stage === undefined || stage === 'ended') return 'malformed';
  const end = oneOf(AGENT_TOOL_END_STATUSES, status);
  if (end !== undefined) return [endOf(toolCallId, end, shown)];
  const open = oneOf(AGENT_TOOL_OPEN_STATUSES, status);
  if (open === 'in_progress' && stage === 'called') return [run({ type: 'agent.tool.started', callId: toolCallId, ...shown })];
  return [run({ type: 'agent.tool.updated', callId: toolCallId, ...(open === undefined ? {} : { status: open }), ...shown })];
};

const PLAN_PRIORITIES = ['high', 'medium', 'low'] as const;
const PLAN_STATUSES = ['pending', 'in_progress', 'completed'] as const;
const NOTICE_LEVELS = ['info', 'warning', 'error'] as const;

const planOf = ({ entries }: Fields): Reading => {
  if (!Array.isArray(entries)) return 'malformed';
  const read = entries.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry['content'] !== 'string') return undefined;
    const priority = oneOf(PLAN_PRIORITIES, entry['priority']);
    const status = oneOf(PLAN_STATUSES, entry['status']);
    return priority === undefined || status === undefined ? undefined : { content: entry['content'], priority, status };
  });
  const kept = read.flatMap((entry) => (entry === undefined ? [] : [entry]));
  return kept.length === read.length ? [run({ type: 'plan.updated', entries: kept })] : 'malformed';
};

const noticeOf = ({ severity, title, description }: Fields): Reading => {
  if (typeof severity !== 'string' || typeof title !== 'string' || (!absent(description) && typeof description !== 'string')) return 'malformed';
  const level = oneOf(NOTICE_LEVELS, severity);
  if (level === undefined) return NOTHING;
  return [run({ type: 'notice', level, message: typeof description === 'string' ? `${title}\n${description}` : title })];
};

const compactionOf = ({ compactionId, status, error }: Fields): Reading => {
  if (typeof compactionId !== 'string' || typeof status !== 'string' || (!absent(error) && typeof error !== 'string')) return 'malformed';
  if (status === 'completed') return [run({ type: 'notice', level: 'info', message: CONTEXT_COMPACTED_TEXT })];
  if (status === 'failed' && typeof error === 'string') return [run({ type: 'notice', level: 'warning', message: error })];
  return NOTHING;
};

const UPDATES: { readonly [Kind in UpdateKind]: { readonly category: UpdateCategory; read(update: Fields, context: AgentUpdateContext): Reading } } = {
  user_message_chunk: { category: 'history', read: () => NOTHING },
  agent_message_chunk: { category: 'history', read: (update, context) => chunkOf('agent.message.delta', 'agent_message_chunk', update, context) },
  agent_thought_chunk: { category: 'history', read: (update, context) => chunkOf('agent.thought.delta', 'agent_thought_chunk', update, context) },
  tool_call: { category: 'history', read: toolCallOf },
  tool_call_update: { category: 'history', read: toolCallUpdateOf },
  plan: { category: 'history', read: planOf },
  notice: { category: 'history', read: noticeOf },
  compaction_update: { category: 'history', read: compactionOf },
  compaction_summary_chunk: { category: 'history', read: () => NOTHING },
  session_info_update: { category: 'history', read: () => NOTHING },
  available_commands_update: { category: 'state', read: ({ availableCommands }) => stateOf({ fact: 'commands', commands: availableCommands }) },
  current_mode_update: { category: 'state', read: ({ currentModeId }) => stateOf({ fact: 'mode', mode: currentModeId }) },
  config_option_update: { category: 'state', read: ({ configOptions }) => stateOf({ fact: 'configOptions', configOptions }) },
  usage_update: { category: 'state', read: ({ used, size }) => stateOf({ fact: 'usage', used, size }) },
};

const isKnownKind = (kind: unknown): kind is UpdateKind => typeof kind === 'string' && Object.hasOwn(UPDATES, kind);

const dropped = (what: string): readonly AgentUpdateEffect[] => [{ kind: 'notice', message: `the agent sent an update that was dropped as malformed: ${what}` }];

export const mapAgentUpdate = (params: unknown, context: AgentUpdateContext): readonly AgentUpdateEffect[] => {
  const update = isRecord(params) ? params['update'] : undefined;
  if (!isRecord(update)) return dropped('no update');
  const kind = update['sessionUpdate'];
  if (!isKnownKind(kind)) return NOTHING;
  const entry = UPDATES[kind];
  if (context.phase === 'replay' && entry.category === 'history') return NOTHING;
  const reading = entry.read(update, context);
  return reading === 'malformed' ? dropped(kind) : reading;
};
