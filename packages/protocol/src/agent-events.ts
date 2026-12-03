import type { AgentCallStage, AgentCommand, AgentStateFact, AgentToolOpenStatus, AgentToolShown, RunEvent, RunEventPayload, SessionEvent, SessionEventPayload, SideEffect, ToolKind } from './run-types.ts';
import type { ApprovalBasis } from './permission-denial.ts';
import type { ToolFile } from './working-facts.ts';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const isCommandInput = (value: unknown): boolean => value === undefined || value === null || (isRecord(value) && typeof value['hint'] === 'string');

const isAgentCommand = (value: unknown): value is Omit<AgentCommand, 'input'> & { input?: { hint: string } | null } =>
  isRecord(value) && typeof value['name'] === 'string' && typeof value['description'] === 'string' && isCommandInput(value['input']);

const commandOf = ({ name, description, input }: Omit<AgentCommand, 'input'> & { input?: { hint: string } | null }): AgentCommand => ({ name, description, ...(isRecord(input) ? { input: { hint: input.hint } } : {}) });

const isConfigOption = (value: unknown): value is Record<string, unknown> => isRecord(value) && typeof value['id'] === 'string' && typeof value['name'] === 'string';

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

export const AGENT_STATE_FACTS = ['commands', 'mode', 'configOptions', 'usage'] as const satisfies readonly AgentStateFact['fact'][];

const FACT_READERS: { [Fact in AgentStateFact['fact']]: (payload: Readonly<Record<string, unknown>>) => Extract<AgentStateFact, { fact: Fact }> | undefined } = {
  commands: ({ commands }) => (Array.isArray(commands) && commands.every(isAgentCommand) ? { fact: 'commands', commands: commands.map(commandOf) } : undefined),
  mode: ({ mode }) => (typeof mode === 'string' ? { fact: 'mode', mode } : undefined),
  configOptions: ({ configOptions }) => (Array.isArray(configOptions) && configOptions.every(isConfigOption) ? { fact: 'configOptions', configOptions } : undefined),
  usage: ({ used, size }) => (isCount(used) && isCount(size) ? { fact: 'usage', used, size } : undefined),
};

const isFact = (fact: unknown): fact is AgentStateFact['fact'] => typeof fact === 'string' && Object.hasOwn(FACT_READERS, fact);

export const agentStateFactOf = (payload: Readonly<Record<string, unknown>>): AgentStateFact | undefined => {
  const { fact } = payload;
  return isFact(fact) ? FACT_READERS[fact](payload) : undefined;
};

export type AgentStateView = { commands?: AgentCommand[]; mode?: string; configOptions?: Record<string, unknown>[]; usage?: { used: number; size: number } };

const withFact = (view: AgentStateView, fact: AgentStateFact): AgentStateView => {
  switch (fact.fact) {
    case 'commands':
      return { ...view, commands: fact.commands };
    case 'mode':
      return { ...view, mode: fact.mode };
    case 'configOptions':
      return { ...view, configOptions: fact.configOptions };
    case 'usage':
      return { ...view, usage: { used: fact.used, size: fact.size } };
  }
};

export const agentStateOf = (events: readonly (RunEvent | SessionEvent)[]): AgentStateView =>
  events.reduce<AgentStateView>((view, event) => (event.type === 'agent.state' ? withFact(view, event) : view), {});

export type AgentToolEventType = Extract<RunEventPayload['type'], `agent.tool.${string}`>;

export type AgentToolPayload = Extract<RunEventPayload, { type: AgentToolEventType }>;

export type OwnRunEventPayload = Exclude<RunEventPayload, AgentToolPayload>;

export type OwnRunEvent = Exclude<RunEvent, AgentToolPayload>;

const STAGE_AFTER: { [Type in AgentToolEventType]: AgentCallStage | undefined } = {
  'agent.tool.call': 'called',
  'agent.tool.started': 'started',
  'agent.tool.updated': undefined,
  'agent.tool.completed': 'ended',
};

const isAgentToolPayload = (payload: RunEventPayload | SessionEventPayload): payload is AgentToolPayload => Object.hasOwn(STAGE_AFTER, payload.type);

export const isOwnRunEvent = <Event extends RunEventPayload | SessionEventPayload>(event: Event): event is Exclude<Event, AgentToolPayload> => !isAgentToolPayload(event);

export const agentCallStagesAfter = (stages: Readonly<Record<string, AgentCallStage>>, payload: RunEventPayload): Readonly<Record<string, AgentCallStage>> => {
  if (!isAgentToolPayload(payload)) return stages;
  const stage = STAGE_AFTER[payload.type];
  return stage === undefined ? stages : { ...stages, [payload.callId]: stage };
};

export const agentContentText = (content: readonly unknown[]): string =>
  content.flatMap((entry) => (isRecord(entry) && entry['type'] === 'content' && isRecord(entry['content']) && entry['content']['type'] === 'text' && typeof entry['content']['text'] === 'string' ? [entry['content']['text']] : [])).join('\n');

const ownContentText = (content: readonly unknown[]): string =>
  content.flatMap((entry) => (isRecord(entry) && typeof entry['text'] === 'string' ? [entry['text']] : [])).join('\n');

type OwnCompleted = Extract<RunEventPayload, { type: 'tool.completed' }>;

export type ToolCompletionFacts = Omit<OwnCompleted, 'type' | 'callId' | 'status' | 'output'>;

export type ToolRowLocation = { readonly path: string; readonly line?: number };

type ToolRowShown = { readonly locations?: readonly ToolRowLocation[]; readonly paths: readonly string[] };

type ToolRowProgress = ToolRowShown & { readonly title?: string; readonly content?: readonly unknown[]; readonly text: string };

export type ToolRowView =
  | ({ readonly stage: 'call'; readonly callId: string; readonly name?: string; readonly kind?: ToolKind; readonly sideEffect?: SideEffect; readonly title: string; readonly input: unknown } & ToolRowProgress)
  | ({ readonly stage: 'started'; readonly callId: string; readonly basis?: ApprovalBasis } & ToolRowProgress)
  | ({ readonly stage: 'updated'; readonly callId: string; readonly status?: AgentToolOpenStatus } & ToolRowProgress)
  | ({ readonly stage: 'completed'; readonly callId: string; readonly status: 'completed' | 'failed'; readonly output: string; readonly facts: ToolCompletionFacts } & Omit<ToolRowProgress, 'content' | 'text'>);

type ToolRowType = 'tool.call' | 'tool.started' | 'tool.updated' | 'tool.completed' | AgentToolEventType;

const shownOf = (locations: readonly ToolRowLocation[] | undefined): ToolRowShown =>
  locations === undefined ? { paths: [] } : { locations, paths: locations.map(({ path }) => path) };

type ShownFields = { [Field in keyof AgentToolShown]?: AgentToolShown[Field] | undefined };

const progressOf = (contentText: (content: readonly unknown[]) => string, { title, locations, content }: ShownFields): ToolRowProgress => ({
  ...shownOf(locations),
  ...(title === undefined ? {} : { title }),
  ...(content === undefined ? { text: '' } : { content, text: contentText(content) }),
});

const SIDE_EFFECT_OF_KIND: { readonly [Kind in ToolKind]: SideEffect | undefined } = {
  read: 'read_only',
  search: 'read_only',
  think: 'read_only',
  edit: 'write',
  delete: 'write',
  move: 'write',
  execute: 'exec',
  fetch: undefined,
  switch_mode: undefined,
  other: undefined,
};

const agentCallFactsOf = (kind: ToolKind | undefined): { name?: string; kind?: ToolKind; sideEffect?: SideEffect } => {
  if (kind === undefined) return {};
  const sideEffect = SIDE_EFFECT_OF_KIND[kind];
  return { name: kind, kind, ...(sideEffect === undefined ? {} : { sideEffect }) };
};

type OwnShapedContent = { type: 'content'; content: { type: 'text'; text: string } } | { type: 'diff'; path: string; oldText: string | null; newText: string };

const ownShapedEntryOf = (entry: unknown): OwnShapedContent[] => {
  if (!isRecord(entry)) return [];
  const inner = entry['content'];
  if (entry['type'] === 'content' && isRecord(inner) && inner['type'] === 'text' && typeof inner['text'] === 'string') return [{ type: 'content', content: { type: 'text', text: inner['text'] } }];
  const { path, newText } = entry;
  const oldText = Object.hasOwn(entry, 'oldText') ? entry['oldText'] : null;
  if (entry['type'] === 'diff' && typeof path === 'string' && typeof newText === 'string' && (oldText === null || typeof oldText === 'string')) return [{ type: 'diff', path, oldText, newText }];
  return [];
};

const ownShapedContentOf = (content: readonly unknown[]): OwnShapedContent[] => content.flatMap(ownShapedEntryOf);

const agentProgressOf = ({ content, ...fields }: ShownFields): ToolRowProgress => progressOf(agentContentText, { ...fields, content: content === undefined ? undefined : ownShapedContentOf(content) });

const writtenFilesOf = (content: readonly OwnShapedContent[]): ToolFile[] => content.flatMap((entry) => (entry.type === 'diff' ? [{ path: entry.path, access: 'write' as const }] : []));

const agentCompletionFactsOf = (content: readonly unknown[] | undefined): ToolCompletionFacts => {
  if (content === undefined) return {};
  const shaped = ownShapedContentOf(content);
  const files = writtenFilesOf(shaped);
  return { content: shaped, ...(files.length === 0 ? {} : { files }) };
};

const TOOL_ROW_VIEWS: { readonly [Type in ToolRowType]: (row: Extract<RunEventPayload, { type: Type }>) => ToolRowView } = {
  'tool.call': ({ callId, name, kind, sideEffect, title, rawInput, locations }) => ({ stage: 'call', callId, name, kind, ...(sideEffect === undefined ? {} : { sideEffect }), input: rawInput, ...progressOf(ownContentText, { locations }), title }),
  'tool.started': ({ callId, basis }) => ({ stage: 'started', callId, ...(basis === undefined ? {} : { basis }), ...progressOf(ownContentText, {}) }),
  'tool.updated': ({ callId, content }) => ({ stage: 'updated', callId, ...progressOf(ownContentText, { content }) }),
  'tool.completed': ({ type: _type, callId, status, output, ...facts }) => ({ stage: 'completed', callId, status, output, ...shownOf(undefined), facts }),
  'agent.tool.call': ({ callId, kind, title, rawInput, locations, content }) => ({ stage: 'call', callId, ...agentCallFactsOf(kind), input: rawInput, ...agentProgressOf({ locations, content }), title }),
  'agent.tool.started': ({ callId, title, locations, content }) => ({ stage: 'started', callId, ...agentProgressOf({ title, locations, content }) }),
  'agent.tool.updated': ({ callId, status, title, locations, content }) => ({ stage: 'updated', callId, ...(status === undefined ? {} : { status }), ...agentProgressOf({ title, locations, content }) }),
  'agent.tool.completed': ({ callId, status, output, title, locations, content }) => ({ stage: 'completed', callId, status, output, ...shownOf(locations), ...(title === undefined ? {} : { title }), facts: agentCompletionFactsOf(content) }),
};

export const TOOL_ROW_TYPES = Object.keys(TOOL_ROW_VIEWS) as readonly ToolRowType[];

export type ToolRowPayload = Extract<RunEventPayload, { type: ToolRowType }>;

export const isToolRowEvent = <Event extends { readonly type: string }>(event: Event): event is Extract<Event, ToolRowPayload> => Object.hasOwn(TOOL_ROW_VIEWS, event.type);

const viewOf = <Type extends ToolRowType>(row: Extract<RunEventPayload, { type: Type }>, type: Type): ToolRowView => TOOL_ROW_VIEWS[type](row);

export const toolRowViewOf = (row: ToolRowPayload): ToolRowView => viewOf(row, row.type);

export const toolRowOf = (payload: RunEventPayload | SessionEventPayload): ToolRowView | undefined => (isToolRowEvent(payload) ? toolRowViewOf(payload) : undefined);
