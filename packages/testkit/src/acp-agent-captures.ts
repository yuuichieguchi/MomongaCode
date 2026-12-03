import type { FakeAcpAnswer, FakeAcpReaction, FakeAcpStep, JsonObject, JsonValue } from './fake-acp-agent-engine.ts';

export const AGY_INITIALIZE_RESULT: JsonObject = {
  protocolVersion: 1,
  agentCapabilities: {
    loadSession: true,
    load_session: true,
    promptCapabilities: { image: true, audio: false, embeddedContext: true },
    sessionCapabilities: { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {} },
    session_capabilities: { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {} },
    auth: { logout: {} },
    _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
  },
  agentInfo: { name: 'Antigravity ACP Server', version: '1.5.21' },
  authMethods: [
    { id: 'oauth-personal', name: 'Log in with Google', description: 'Log in with your Google account' },
    { id: 'oauth-business', name: 'Log in with Gemini Enterprise', description: 'Log in with your Gemini Enterprise account' },
    { id: 'gemini-api-key', name: 'Gemini API key', description: 'Use an API key with Gemini Developer API' },
    { id: 'agent-platform', name: 'Gemini Enterprise Agent Platform', description: 'Use Gemini Enterprise Agent Platform (formerly Vertex AI) with Application Default Credentials' },
  ],
};

export const AGY_AVAILABLE_MODELS: readonly JsonObject[] = [
  { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
  { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
  { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
  { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
  { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
  { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
  { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
  { modelId: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
  { modelId: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' },
  { modelId: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)' },
  { modelId: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
  { modelId: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
  { modelId: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  { modelId: 'gemini-pro-orchestrator-argon', name: 'Orchestrator (Argon)' },
  { modelId: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
  { modelId: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
  { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
  { modelId: 'claude-sonnet-5-5-low', name: 'Claude Sonnet 5.5 (Low)' },
  { modelId: 'claude-sonnet-5-5-medium', name: 'Claude Sonnet 5.5 (Medium)' },
  { modelId: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' },
];

const AGY_MODEL_OPTIONS: readonly JsonObject[] = [
  { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
  { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
  { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
  { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
  { value: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  { value: 'gemini-pro-orchestrator-argon', name: 'Orchestrator (Argon)' },
  { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
  { value: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
];

const AGY_THOUGHT_LEVEL_OPTIONS: readonly JsonObject[] = [
  { value: 'low', name: 'Low' },
  { value: 'medium', name: 'Medium' },
  { value: 'high', name: 'High' },
  { value: 'xhigh', name: 'Extra' },
];

const AGY_MODES: ReadonlyArray<{ readonly id: string; readonly name: string; readonly description: string }> = [
  { id: 'default', name: 'Default', description: 'Ask before edits and commands, per your permission settings.' },
  { id: 'accept-edits', name: 'Accept edits', description: 'Approve file edits in the workspace without asking.' },
  { id: 'auto', name: 'Auto', description: 'Approve edits and safe commands; ask before irreversible actions.' },
  { id: 'plan', name: 'Plan', description: 'Plan carefully before executing a task.' },
];

export const AGY_COMMANDS: readonly JsonObject[] = [
  { name: 'goal', description: 'Run until the specified goal is completely finished.' },
  { name: 'compact', description: 'Compact the conversation now (summarize history to free up the context window).' },
  { name: 'schedule', description: 'Run an instruction on a recurring schedule or as a one-time timer.' },
  { name: 'browser', description: 'Invoke a browser agent for web tasks.' },
  { name: 'plan', description: 'Plan carefully before executing a task.' },
  { name: 'grill-me', description: 'Interview me to align on a plan.' },
  { name: 'teamwork', description: 'Invoke a team of agents to autonomously tackle large projects.' },
  { name: 'learn', description: 'Reflect on recent successes or corrections to capture reusable skills or rules.' },
  { name: 'boost', description: 'Invoke the Boost multi-agent orchestrator for complex tasks.' },
];

export const AGY_CONTEXT_SIZE = 1_048_576;

export const AGY_PERMISSION_OPTIONS: readonly JsonObject[] = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
];

export const AGY_SIGNED_OUT_ERROR = { code: -32_000, message: 'Authentication required' } as const;

export const AGY_SESSION_NOT_FOUND_CODE = -32_002;

export const agyLoadUnknownReaction = (sessionId: string): FakeAcpReaction => ({ answer: { error: { code: AGY_SESSION_NOT_FOUND_CODE, message: `Session not found: ${sessionId}` } } });

export const AGY_TEST_TIER: JsonObject = { name: 'Test Tier', id: 'test-tier', upgradeUri: 'https://example.test/upgrade' };

export type AgyCurrent = { readonly model?: string; readonly thoughtLevel?: string; readonly mode?: string; readonly modelId?: string };

const CAPTURED_CURRENT = { model: 'gemini-4-neon', thoughtLevel: 'high', mode: 'default', modelId: 'gemini-4-neon-high' } as const;

export const agyConfigOptions = (current: AgyCurrent): JsonObject[] => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: current.model ?? CAPTURED_CURRENT.model, options: AGY_MODEL_OPTIONS },
  { id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: current.thoughtLevel ?? CAPTURED_CURRENT.thoughtLevel, options: AGY_THOUGHT_LEVEL_OPTIONS },
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: current.mode ?? CAPTURED_CURRENT.mode, options: AGY_MODES.map(({ id, name, description }) => ({ value: id, name, description })) },
];

export const agyNewSessionResult = (sessionId: string, current: AgyCurrent = {}): JsonObject => ({
  sessionId,
  models: { availableModels: AGY_AVAILABLE_MODELS, currentModelId: current.modelId ?? CAPTURED_CURRENT.modelId },
  modes: { currentModeId: current.mode ?? CAPTURED_CURRENT.mode, availableModes: AGY_MODES },
  configOptions: agyConfigOptions(current),
  _meta: { antigravity: { tier: AGY_TEST_TIER } },
});

export const sessionUpdate = (sessionId: string, update: JsonObject): FakeAcpStep => ({ kind: 'notify', method: 'session/update', params: { sessionId, update } });

export const agyTextChunk = (sessionId: string, kind: 'agent_message_chunk' | 'agent_thought_chunk' | 'user_message_chunk', text: string): FakeAcpStep =>
  sessionUpdate(sessionId, { sessionUpdate: kind, content: { type: 'text', text } });

export const agyUsageUpdate = (sessionId: string, used: number): FakeAcpStep => sessionUpdate(sessionId, { sessionUpdate: 'usage_update', used, size: AGY_CONTEXT_SIZE });

export const agyCommandsUpdate = (sessionId: string): FakeAcpStep => sessionUpdate(sessionId, { sessionUpdate: 'available_commands_update', availableCommands: AGY_COMMANDS });

export type AgyUsage = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedReadTokens: number;
  readonly cachedWriteTokens: number;
  readonly thoughtTokens: number;
  readonly totalTokens: number;
};

export const agyEndTurn = (usage: AgyUsage): FakeAcpAnswer => ({ result: { stopReason: 'end_turn', usage } });

export type AgyTool = {
  readonly fields: JsonObject;
  readonly pendingFields: JsonObject;
  readonly call: (sessionId: string, status: string, extra?: JsonObject) => FakeAcpStep;
  readonly update: (sessionId: string, status: string, extra?: JsonObject) => FakeAcpStep;
};

const fieldsAt = (tool: Pick<AgyTool, 'fields' | 'pendingFields'>, status: string): JsonObject => (status === 'pending' ? { ...tool.fields, ...tool.pendingFields } : tool.fields);

const toolOf = (fields: JsonObject, pendingFields: JsonObject = {}): AgyTool => {
  const shape = { fields, pendingFields };
  return {
    ...shape,
    call: (sessionId, status, extra = {}) => sessionUpdate(sessionId, { sessionUpdate: 'tool_call', ...fieldsAt(shape, status), status, ...extra }),
    update: (sessionId, status, extra = {}) => sessionUpdate(sessionId, { sessionUpdate: 'tool_call_update', ...fieldsAt(shape, status), status, ...extra }),
  };
};

export const agyTextContent = (text: string): JsonValue[] => [{ type: 'content', content: { type: 'text', text } }];

export type AgyFileTool = { readonly toolCallId: string; readonly path: string; readonly title: string; readonly pendingTitle: string; readonly pendingPath: string };

export const agyWriteFile = ({ toolCallId, path: file, content, title, pendingTitle, pendingPath }: AgyFileTool & { readonly content: string }): AgyTool => {
  const args = { Content: content, Overwrite: true, Path: file };
  return toolOf({ toolCallId, name: 'write_file', args, kind: 'edit', title, locations: [{ path: file }], rawInput: args }, { title: pendingTitle, locations: [{ path: pendingPath }] });
};

export const agyEditFile = ({ toolCallId, path: file, target, replacement, title, pendingTitle, pendingPath }: AgyFileTool & { readonly target: string; readonly replacement: string }): AgyTool => {
  const args = { Path: file, Replacement: replacement, Target: target };
  return toolOf({ toolCallId, name: 'edit_file', args, kind: 'edit', title, locations: [{ path: file }], rawInput: args }, { title: pendingTitle, locations: [{ path: pendingPath }] });
};

export const agyRunCommand = ({ toolCallId, commandLine, toolSummary }: { readonly toolCallId: string; readonly commandLine: string; readonly toolSummary: string }): AgyTool => {
  const args = { CommandLine: commandLine, WaitMsBeforeAsync: 5000, toolSummary };
  return toolOf({ toolCallId, name: 'run_command', args, kind: 'execute', title: commandLine, rawInput: args });
};

export const agyWriteCompleted = (file: string, newText: string): JsonObject => ({ rawOutput: {}, content: [{ type: 'diff', path: file, newText }] });

export const agyEditCompleted = (file: string, newText: string, oldText: string): JsonObject => ({ rawOutput: {}, content: [{ type: 'diff', path: file, newText, oldText }] });

export const agyCommandCompleted = (output: string, exitCode: number): JsonObject => ({ rawOutput: { output, exit_code: exitCode }, content: agyTextContent(output) });

export const agyDenied = (rawOutput: string): JsonObject => ({ rawOutput, content: agyTextContent(rawOutput) });

export type AgyQuestion = AgyTool & { readonly toolCallId: string; readonly requestedSchema: JsonObject };

export const agyAskQuestion = ({ toolCallId, question, options }: { readonly toolCallId: string; readonly question: string; readonly options: readonly string[] }): AgyQuestion => {
  const args = { questions: [{ options, question }] };
  return {
    ...toolOf({ toolCallId, name: 'ask_question', args, kind: 'other', title: 'Run ask_question', rawInput: args }),
    toolCallId,
    requestedSchema: {
      type: 'object',
      properties: {
        q1: { type: 'string', title: question, oneOf: options.map((title, index) => ({ const: String(index + 1), title })) },
        q1_other: { type: 'string', title: 'Other', description: `Optional free-form answer to: ${question}` },
      },
    },
  };
};

export type AgyPermissionTurn = {
  readonly sessionId: string;
  readonly tool: AgyTool;
  readonly content?: readonly JsonValue[];
  readonly allowed: { readonly completed: JsonObject; readonly text: string };
  readonly denied: JsonObject;
  readonly usage: AgyUsage;
};

export const agyPermissionTurn = ({ sessionId, tool, content, allowed, denied, usage }: AgyPermissionTurn): FakeAcpReaction => ({
  steps: [
    tool.call(sessionId, 'in_progress'),
    tool.update(sessionId, 'pending'),
    {
      kind: 'request',
      method: 'session/request_permission',
      params: { sessionId, toolCall: { sessionUpdate: 'tool_call', ...fieldsAt(tool, 'pending'), status: 'pending', ...(content === undefined ? {} : { content }) }, options: AGY_PERMISSION_OPTIONS },
      then: {
        allow: [
          tool.update(sessionId, 'in_progress'),
          tool.update(sessionId, 'completed', allowed.completed),
          agyTextChunk(sessionId, 'agent_message_chunk', allowed.text),
        ],
        deny: [tool.update(sessionId, 'in_progress'), tool.update(sessionId, 'failed', denied)],
      },
    },
  ],
  answer: agyEndTurn(usage),
});

export const agyElicitationTurn = ({ sessionId, tool, then, usage }: { readonly sessionId: string; readonly tool: AgyQuestion; readonly then: Readonly<Record<string, readonly FakeAcpStep[]>>; readonly usage: AgyUsage }): FakeAcpReaction => ({
  steps: [
    tool.call(sessionId, 'in_progress'),
    tool.update(sessionId, 'pending'),
    { kind: 'request', method: 'elicitation/create', params: { sessionId, toolCallId: tool.toolCallId, mode: 'form', message: 'The agent has a question.', requestedSchema: tool.requestedSchema }, then },
  ],
  answer: agyEndTurn(usage),
});

export const agyCancelTurn = ({ sessionId, before, used, usage, boundMs }: { readonly sessionId: string; readonly before: readonly FakeAcpStep[]; readonly used: number; readonly usage: AgyUsage; readonly boundMs: number }): FakeAcpReaction => ({
  steps: [...before, { kind: 'wait', for: 'cancel', boundMs }],
  answer: agyEndTurn(usage),
  onCancel: { steps: [agyUsageUpdate(sessionId, used)], answer: { result: { stopReason: 'cancelled', usage } } },
});

export const agySteerTurn = ({ before, after, usage, boundMs }: { readonly sessionId: string; readonly before: readonly FakeAcpStep[]; readonly after: readonly FakeAcpStep[]; readonly usage: AgyUsage; readonly boundMs: number }): FakeAcpReaction => ({
  steps: [...before, { kind: 'wait', for: 'steer', boundMs }, ...after],
  answer: agyEndTurn(usage),
  onSteer: { result: { stopReason: 'end_turn' } },
});

export const agyInitializeReaction = (): FakeAcpReaction => ({ answer: { result: AGY_INITIALIZE_RESULT } });

export const agyNewSessionReaction = (sessionId: string, current: AgyCurrent = {}): FakeAcpReaction => ({ answer: { result: agyNewSessionResult(sessionId, current) } });

export const agySignedOutReaction = (): FakeAcpReaction => ({ answer: { error: AGY_SIGNED_OUT_ERROR } });

export const agySetConfigOptionReaction = (current: AgyCurrent, before: readonly FakeAcpStep[] = []): FakeAcpReaction => ({ steps: before, answer: { result: { configOptions: agyConfigOptions(current) } } });

export const agySetModeReaction = (): FakeAcpReaction => ({ answer: { result: {} } });

export const agyCloseReaction = (): FakeAcpReaction => ({ answer: { result: {} } });

export const agyLoadReaction = ({ sessionId, replay, used, title, current = {} }: { readonly sessionId: string; readonly replay: readonly FakeAcpStep[]; readonly used: number; readonly title: string; readonly current?: AgyCurrent }): FakeAcpReaction => ({
  steps: replay,
  answer: { result: agyNewSessionResult(sessionId, current) },
  afterAnswer: [agyCommandsUpdate(sessionId), agyUsageUpdate(sessionId, used), sessionUpdate(sessionId, { sessionUpdate: 'session_info_update', title })],
});
