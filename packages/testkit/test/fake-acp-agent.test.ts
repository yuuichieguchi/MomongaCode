import { RequestError, client, ndJsonStream } from '@agentclientprotocol/sdk';
import type { ClientContext } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import {
  AGY_SIGNED_OUT_ERROR,
  agyCancelTurn,
  agyCloseReaction,
  agyCommandsUpdate,
  agyConfigOptions,
  agyElicitationTurn,
  agyEndTurn,
  agyInitializeReaction,
  agyLoadReaction,
  agyNewSessionReaction,
  agyPermissionTurn,
  agySetConfigOptionReaction,
  agySetModeReaction,
  agySignedOutReaction,
  agySteerTurn,
  agyTextChunk,
  agyUsageUpdate,
  agyWriteFile,
  agyRunCommand,
  agyCommandCompleted,
  agyDenied,
  agyEditCompleted,
  agyWriteCompleted,
  agyAskQuestion,
  agyEditFile,
  sessionUpdate,
  startFakeAcpAgent,
} from '@momonga/testkit/fake-acp-agent';
import type { FakeAcpAgent, FakeAcpAgentScript, FakeAcpReaction } from '@momonga/testkit/fake-acp-agent';

const SID = 'agy-session-1';
const CWD = '/workspace/project';
const WAIT_BOUND_MS = 10_000;

const USAGE_A = { inputTokens: 10058, outputTokens: 347, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 212, totalTokens: 10405 };
const USAGE_B = { inputTokens: 4451, outputTokens: 102, cachedReadTokens: 18219, cachedWriteTokens: 0, thoughtTokens: 47, totalTokens: 22772 };

const AGY_COMMANDS = [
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

type Answers = Readonly<Record<string, (params: unknown, agent: ClientContext) => unknown>>;
type UpdateWatch = (params: unknown) => void;

const scriptOf = (reactions: Readonly<Record<string, readonly FakeAcpReaction[]>>): FakeAcpAgentScript => ({ requestIds: 'text-from-one', reactions });

const withClient = async <T>(fake: FakeAcpAgent, answers: Answers, op: (agent: ClientContext, watch: (watcher: UpdateWatch) => void) => Promise<T>): Promise<T> => {
  const watchers: UpdateWatch[] = [];
  const app = client()
    .onRequest('*', ({ method, params, agent }) => {
      const answer = answers[method];
      if (answer === undefined) throw RequestError.methodNotFound(method);
      return answer(params, agent);
    })
    .onNotification('*', ({ params }) => {
      for (const watcher of watchers) watcher(params);
    });
  return app.connectWith(ndJsonStream(fake.toAgent, fake.fromAgent), (agent) => op(agent, (watcher) => watchers.push(watcher)));
};

const sent = (fake: FakeAcpAgent): unknown[] => fake.wire.filter((entry) => entry.direction === 'sent').map(({ message }) => message);
const received = (fake: FakeAcpAgent): unknown[] => fake.wire.filter((entry) => entry.direction === 'received').map(({ message }) => message);
const sentSince = (fake: FakeAcpAgent, start: number): unknown[] => sent(fake).slice(start);

const update = (body: Record<string, unknown>): unknown => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: SID, update: body } });

const chunkText = (params: unknown, text: string): boolean => JSON.stringify(params).includes(JSON.stringify(text));

const initialized = async (agent: ClientContext): Promise<void> => {
  await agent.request('initialize', { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } }, clientInfo: { name: 'MomongaCode', version: 'test' } });
  await agent.request('session/new', { cwd: CWD, mcpServers: [] });
};

const opened = (more: Readonly<Record<string, readonly FakeAcpReaction[]>>): FakeAcpAgentScript =>
  scriptOf({ initialize: [agyInitializeReaction()], 'session/new': [agyNewSessionReaction(SID)], ...more });

const WRITE = agyWriteFile({ toolCallId: 'call_write', path: `${CWD}/out.txt`, content: 'hi', title: 'File ../../workspace/project/out.txt', pendingTitle: 'File out.txt', pendingPath: `/private${CWD}/out.txt` });
const RUN = agyRunCommand({ toolCallId: 'call_run', commandLine: 'echo capture-shell-ok', toolSummary: 'Echo capture-shell-ok' });

const WRITE_FIELDS = {
  toolCallId: 'call_write',
  name: 'write_file',
  args: { Content: 'hi', Overwrite: true, Path: `${CWD}/out.txt` },
  kind: 'edit',
  title: 'File ../../workspace/project/out.txt',
  locations: [{ path: `${CWD}/out.txt` }],
  rawInput: { Content: 'hi', Overwrite: true, Path: `${CWD}/out.txt` },
};

const WRITE_PENDING_FIELDS = { ...WRITE_FIELDS, title: 'File out.txt', locations: [{ path: `/private${CWD}/out.txt` }] };

const RUN_FIELDS = {
  toolCallId: 'call_run',
  name: 'run_command',
  args: { CommandLine: 'echo capture-shell-ok', WaitMsBeforeAsync: 5000, toolSummary: 'Echo capture-shell-ok' },
  kind: 'execute',
  title: 'echo capture-shell-ok',
  rawInput: { CommandLine: 'echo capture-shell-ok', WaitMsBeforeAsync: 5000, toolSummary: 'Echo capture-shell-ok' },
};

const PERMISSION_OPTIONS = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
];

const WRITE_DENIED = `permission check failed for write_file "${CWD}/out.txt": user denied permission for write_file(${CWD}/out.txt)\nDo not attempt to circumvent this denial by rephrasing the command, using alternative tools/scripts (e.g. python, sh, curl), or accessing the same target resource. Proceed without performing this action.`;
const RUN_DENIED = 'permission check failed for unsandboxed "echo capture-shell-ok": user denied permission to run command:\necho capture-shell-ok\nDo not attempt to circumvent this denial by rephrasing the command, using alternative tools/scripts (e.g. python, sh, curl), or accessing the same target resource. Proceed without performing this action.';
const RUN_OUTPUT = 'Created At: 2026-12-02T18:56:45+09:00\nCompleted At: 2026-12-02T18:56:46+09:00\nCommand exited with code 0.\n\nCommand output:\ncapture-shell-ok\r\n';

const textContent = (text: string) => [{ type: 'content', content: { type: 'text', text } }];

describe('the fake ACP agent answers initialize and session/new as agy 1.5.21 did', () => {
  it('initialize answers the captured capabilities, auth methods and _meta, and the fake records what the client sent', async () => {
    const fake = startFakeAcpAgent(opened({}));
    const answer = await withClient(fake, {}, (agent) => agent.request('initialize', { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } }, clientInfo: { name: 'MomongaCode', version: 'test' } }));
    expect(sent(fake)[0]).toEqual({
      jsonrpc: '2.0',
      id: 0,
      result: {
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
      },
    });
    expect(answer.protocolVersion).toBe(1);
    expect(received(fake)).toEqual([
      { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } }, clientInfo: { name: 'MomongaCode', version: 'test' } } },
    ]);
  });

  it('session/new answers models, modes and the model, thought_level and mode config options with their captured categories, values and current values', async () => {
    const fake = startFakeAcpAgent(opened({}));
    await withClient(fake, {}, initialized);
    expect(sent(fake)[1]).toMatchObject({ id: 1, result: { sessionId: SID } });
    const result = (sent(fake)[1] as { result: Record<string, unknown> }).result;
    expect(result['configOptions']).toEqual([
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'gemini-4-neon',
        options: [
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
          { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
          { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
          { value: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
          { value: 'gemini-pro-orchestrator-argon', name: 'Orchestrator (Argon)' },
          { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
          { value: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
        ],
      },
      {
        id: 'thought_level',
        name: 'Thinking Level',
        category: 'thought_level',
        type: 'select',
        currentValue: 'high',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
          { value: 'xhigh', name: 'Extra' },
        ],
      },
      {
        id: 'mode',
        name: 'Mode',
        category: 'mode',
        type: 'select',
        currentValue: 'default',
        options: [
          { value: 'default', name: 'Default', description: 'Ask before edits and commands, per your permission settings.' },
          { value: 'accept-edits', name: 'Accept edits', description: 'Approve file edits in the workspace without asking.' },
          { value: 'auto', name: 'Auto', description: 'Approve edits and safe commands; ask before irreversible actions.' },
          { value: 'plan', name: 'Plan', description: 'Plan carefully before executing a task.' },
        ],
      },
    ]);
    expect(result['modes']).toEqual({
      currentModeId: 'default',
      availableModes: [
        { id: 'default', name: 'Default', description: 'Ask before edits and commands, per your permission settings.' },
        { id: 'accept-edits', name: 'Accept edits', description: 'Approve file edits in the workspace without asking.' },
        { id: 'auto', name: 'Auto', description: 'Approve edits and safe commands; ask before irreversible actions.' },
        { id: 'plan', name: 'Plan', description: 'Plan carefully before executing a task.' },
      ],
    });
    const models = result['models'] as { availableModels: unknown[]; currentModelId: string };
    expect(models.currentModelId).toBe('gemini-4-neon-high');
    expect(models.availableModels).toHaveLength(20);
    expect(models.availableModels[0]).toEqual({ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' });
    expect(models.availableModels.at(-1)).toEqual({ modelId: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' });
    expect(Object.keys((result['_meta'] as { antigravity: { tier: Record<string, unknown> } }).antigravity.tier).sort()).toEqual(['id', 'name', 'upgradeUri']);
  });
});

describe('the fake ACP agent sets config options and modes as agy did', () => {
  it('set_config_option thought_level answers the full configOptions with the new current value, and nothing else', async () => {
    const fake = startFakeAcpAgent(opened({ 'session/set_config_option': [agySetConfigOptionReaction({ thoughtLevel: 'low' })] }));
    await withClient(fake, {}, async (agent) => {
      await initialized(agent);
      await agent.request('session/set_config_option', { sessionId: SID, configId: 'thought_level', value: 'low' });
    });
    expect(sentSince(fake, 2)).toEqual([{ jsonrpc: '2.0', id: 2, result: { configOptions: agyConfigOptions({ thoughtLevel: 'low' }) } }]);
    expect(((sentSince(fake, 2)[0] as { result: { configOptions: Array<{ id: string; currentValue: string }> } }).result.configOptions).map(({ id, currentValue }) => [id, currentValue])).toEqual([
      ['model', 'gemini-4-neon'],
      ['thought_level', 'low'],
      ['mode', 'default'],
    ]);
  });

  it('set_config_option model sends current_mode_update and config_option_update before its answer, as capture 3 shows', async () => {
    const fake = startFakeAcpAgent(
      opened({
        'session/set_config_option': [
          agySetConfigOptionReaction({ model: 'gemini-4-carbon' }, [
            sessionUpdate(SID, { sessionUpdate: 'current_mode_update', currentModeId: 'default' }),
            sessionUpdate(SID, { sessionUpdate: 'config_option_update', configOptions: agyConfigOptions({}) }),
          ]),
        ],
      }),
    );
    await withClient(fake, {}, async (agent) => {
      await initialized(agent);
      await agent.request('session/set_config_option', { sessionId: SID, configId: 'model', value: 'gemini-4-carbon' });
    });
    const after = sentSince(fake, 2);
    expect(after).toHaveLength(3);
    expect(after[0]).toEqual(update({ sessionUpdate: 'current_mode_update', currentModeId: 'default' }));
    expect(after[1]).toMatchObject({ method: 'session/update', params: { update: { sessionUpdate: 'config_option_update' } } });
    expect(after[2]).toMatchObject({ id: 2, result: { configOptions: [{ id: 'model', currentValue: 'gemini-4-carbon' }, { id: 'thought_level' }, { id: 'mode' }] } });
  });

  it('set_mode answers {} and the next turn starts with current_mode_update and runs an edit with no permission request', async () => {
    const edit = agyEditFile({ toolCallId: 'call_edit', path: `${CWD}/out.txt`, target: 'hi', replacement: 'hi\nbye', title: 'File ../../workspace/project/out.txt', pendingTitle: 'File out.txt', pendingPath: `/private${CWD}/out.txt` });
    const fake = startFakeAcpAgent(
      opened({
        'session/set_mode': [agySetModeReaction()],
        'session/prompt': [
          {
            steps: [sessionUpdate(SID, { sessionUpdate: 'current_mode_update', currentModeId: 'accept-edits' }), edit.call(SID, 'in_progress'), edit.update(SID, 'pending'), edit.update(SID, 'in_progress'), edit.update(SID, 'completed', agyEditCompleted(`${CWD}/out.txt`, 'hi\nbye', 'hi'))],
            answer: agyEndTurn(USAGE_B),
          },
        ],
      }),
    );
    await withClient(fake, {}, async (agent) => {
      await initialized(agent);
      await agent.request('session/set_mode', { sessionId: SID, modeId: 'accept-edits' });
      await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'append bye' }] });
    });
    const after = sentSince(fake, 2);
    expect(after[0]).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
    expect(after[1]).toEqual(update({ sessionUpdate: 'current_mode_update', currentModeId: 'accept-edits' }));
    expect(after.some((message) => JSON.stringify(message).includes('session/request_permission'))).toBe(false);
    expect(after.slice(2, 6).map((message) => (message as { params: { update: { status: string; title: string } } }).params.update).map(({ status, title }) => [status, title])).toEqual([
      ['in_progress', 'File ../../workspace/project/out.txt'],
      ['pending', 'File out.txt'],
      ['in_progress', 'File ../../workspace/project/out.txt'],
      ['completed', 'File ../../workspace/project/out.txt'],
    ]);
    expect(after[5]).toMatchObject({ params: { update: { rawOutput: {}, content: [{ type: 'diff', path: `${CWD}/out.txt`, newText: 'hi\nbye', oldText: 'hi' }] } } });
    expect(after.at(-1)).toEqual({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn', usage: USAGE_B } });
  });
});

describe('the fake ACP agent asks permission as agy did, and the answer decides the tool', () => {
  const deniedOrAllowed = () =>
    opened({
      'session/prompt': [
        agyPermissionTurn({
          sessionId: SID,
          tool: WRITE,
          content: [{ type: 'diff', path: `${CWD}/out.txt`, newText: 'hi' }],
          allowed: { completed: agyWriteCompleted(`${CWD}/out.txt`, 'hi'), text: 'I created out.txt.' },
          denied: agyDenied(WRITE_DENIED),
          usage: USAGE_A,
        }),
      ],
    });

  it('a denied write: tool_call in_progress, pending, the request with agy id "1" and exactly Allow/Deny, then in_progress and failed with the denial as rawOutput, then end_turn with usage', async () => {
    const fake = startFakeAcpAgent(deniedOrAllowed());
    await withClient(fake, { 'session/request_permission': () => ({ outcome: { outcome: 'selected', optionId: 'deny' } }) }, async (agent) => {
      await initialized(agent);
      await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'write' }] });
    });
    expect(sentSince(fake, 2)).toEqual([
      update({ sessionUpdate: 'tool_call', ...WRITE_FIELDS, status: 'in_progress' }),
      update({ sessionUpdate: 'tool_call_update', ...WRITE_PENDING_FIELDS, status: 'pending' }),
      {
        jsonrpc: '2.0',
        id: '1',
        method: 'session/request_permission',
        params: { sessionId: SID, toolCall: { sessionUpdate: 'tool_call', ...WRITE_PENDING_FIELDS, status: 'pending', content: [{ type: 'diff', path: `${CWD}/out.txt`, newText: 'hi' }] }, options: PERMISSION_OPTIONS },
      },
      update({ sessionUpdate: 'tool_call_update', ...WRITE_FIELDS, status: 'in_progress' }),
      update({ sessionUpdate: 'tool_call_update', ...WRITE_FIELDS, status: 'failed', rawOutput: WRITE_DENIED, content: textContent(WRITE_DENIED) }),
      { jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn', usage: USAGE_A } },
    ]);
    expect(received(fake)).toContainEqual({ jsonrpc: '2.0', id: '1', result: { outcome: { outcome: 'selected', optionId: 'deny' } } });
  });

  it('the same turn allowed: the write completes with an empty rawOutput and the diff as content, and the answer text streams', async () => {
    const fake = startFakeAcpAgent(deniedOrAllowed());
    await withClient(fake, { 'session/request_permission': () => ({ outcome: { outcome: 'selected', optionId: 'allow' } }) }, async (agent) => {
      await initialized(agent);
      await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'write' }] });
    });
    expect(sentSince(fake, 5)).toEqual([
      update({ sessionUpdate: 'tool_call_update', ...WRITE_FIELDS, status: 'in_progress' }),
      update({ sessionUpdate: 'tool_call_update', ...WRITE_FIELDS, status: 'completed', rawOutput: {}, content: [{ type: 'diff', path: `${CWD}/out.txt`, newText: 'hi' }] }),
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'I created out.txt.' } }),
      { jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn', usage: USAGE_A } },
    ]);
  });

  it('a command: denied it fails with the unsandboxed denial; allowed it completes with {output, exit_code} as rawOutput and the same text as content', async () => {
    const script = () =>
      opened({
        'session/prompt': [agyPermissionTurn({ sessionId: SID, tool: RUN, allowed: { completed: agyCommandCompleted(RUN_OUTPUT, 0), text: 'The command outputted `capture-shell-ok`.' }, denied: agyDenied(RUN_DENIED), usage: USAGE_B })],
      });
    const denied = startFakeAcpAgent(script());
    await withClient(denied, { 'session/request_permission': () => ({ outcome: { outcome: 'selected', optionId: 'deny' } }) }, async (agent) => {
      await initialized(agent);
      await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'run' }] });
    });
    expect(sentSince(denied, 4)).toEqual([
      { jsonrpc: '2.0', id: '1', method: 'session/request_permission', params: { sessionId: SID, toolCall: { sessionUpdate: 'tool_call', ...RUN_FIELDS, status: 'pending' }, options: PERMISSION_OPTIONS } },
      update({ sessionUpdate: 'tool_call_update', ...RUN_FIELDS, status: 'in_progress' }),
      update({ sessionUpdate: 'tool_call_update', ...RUN_FIELDS, status: 'failed', rawOutput: RUN_DENIED, content: textContent(RUN_DENIED) }),
      { jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn', usage: USAGE_B } },
    ]);
    const allowed = startFakeAcpAgent(script());
    await withClient(allowed, { 'session/request_permission': () => ({ outcome: { outcome: 'selected', optionId: 'allow' } }) }, async (agent) => {
      await initialized(agent);
      await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'run' }] });
    });
    expect(sentSince(allowed, 6)).toEqual([
      update({ sessionUpdate: 'tool_call_update', ...RUN_FIELDS, status: 'completed', rawOutput: { output: RUN_OUTPUT, exit_code: 0 }, content: textContent(RUN_OUTPUT) }),
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'The command outputted `capture-shell-ok`.' } }),
      { jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn', usage: USAGE_B } },
    ]);
  });
});

describe('the fake ACP agent asks a form question as agy did', () => {
  it('ask_question sends elicitation/create in form mode with the captured schema; a decline completes the tool and agy says it was skipped', async () => {
    const ask = agyAskQuestion({ toolCallId: 'call_ask', question: 'Which colour do you prefer?', options: ['Red', 'Blue', 'Green', 'Yellow'] });
    const fake = startFakeAcpAgent(
      opened({
        'session/prompt': [agyElicitationTurn({ sessionId: SID, tool: ask, then: { decline: [ask.update(SID, 'in_progress', {}), ask.update(SID, 'completed', {}), agyTextChunk(SID, 'agent_message_chunk', 'You skipped the question without selecting a preferred colour.')] }, usage: USAGE_B })],
      }),
    );
    await withClient(fake, { 'elicitation/create': () => ({ action: 'decline' }) }, async (agent) => {
      await initialized(agent);
      await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'ask me' }] });
    });
    const askFields = {
      toolCallId: 'call_ask',
      name: 'ask_question',
      args: { questions: [{ options: ['Red', 'Blue', 'Green', 'Yellow'], question: 'Which colour do you prefer?' }] },
      kind: 'other',
      title: 'Run ask_question',
      rawInput: { questions: [{ options: ['Red', 'Blue', 'Green', 'Yellow'], question: 'Which colour do you prefer?' }] },
    };
    expect(sentSince(fake, 2)).toEqual([
      update({ sessionUpdate: 'tool_call', ...askFields, status: 'in_progress' }),
      update({ sessionUpdate: 'tool_call_update', ...askFields, status: 'pending' }),
      {
        jsonrpc: '2.0',
        id: '1',
        method: 'elicitation/create',
        params: {
          sessionId: SID,
          toolCallId: 'call_ask',
          mode: 'form',
          message: 'The agent has a question.',
          requestedSchema: {
            type: 'object',
            properties: {
              q1: {
                type: 'string',
                title: 'Which colour do you prefer?',
                oneOf: [
                  { const: '1', title: 'Red' },
                  { const: '2', title: 'Blue' },
                  { const: '3', title: 'Green' },
                  { const: '4', title: 'Yellow' },
                ],
              },
              q1_other: { type: 'string', title: 'Other', description: 'Optional free-form answer to: Which colour do you prefer?' },
            },
          },
        },
      },
      update({ sessionUpdate: 'tool_call_update', ...askFields, status: 'in_progress' }),
      update({ sessionUpdate: 'tool_call_update', ...askFields, status: 'completed' }),
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'You skipped the question without selecting a preferred colour.' } }),
      { jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn', usage: USAGE_B } },
    ]);
    expect(received(fake)).toContainEqual({ jsonrpc: '2.0', id: '1', result: { action: 'decline' } });
  });
});

describe('the fake ACP agent cancels and steers as agy did', () => {
  const CANCEL_USAGE = { inputTokens: 2373, outputTokens: 43, cachedReadTokens: 8738, cachedWriteTokens: 0, thoughtTokens: 41, totalTokens: 11154 };

  it('session/cancel during a turn: usage_update, then the prompt answers cancelled with usage', async () => {
    const fake = startFakeAcpAgent(opened({ 'session/prompt': [agyCancelTurn({ sessionId: SID, before: [agyTextChunk(SID, 'agent_message_chunk', '1\n')], used: 11154, usage: CANCEL_USAGE, boundMs: WAIT_BOUND_MS })] }));
    const answer = await withClient(fake, {}, async (agent, watch) => {
      await initialized(agent);
      watch((params) => {
        if (chunkText(params, '1\n')) void agent.notify('session/cancel', { sessionId: SID });
      });
      return agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'Count slowly from 1 to 200, one number per line.' }] });
    });
    expect(answer).toEqual({ stopReason: 'cancelled', usage: CANCEL_USAGE });
    expect(sentSince(fake, 2)).toEqual([
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '1\n' } }),
      update({ sessionUpdate: 'usage_update', used: 11154, size: 1048576 }),
      { jsonrpc: '2.0', id: 2, result: { stopReason: 'cancelled', usage: CANCEL_USAGE } },
    ]);
    expect(received(fake)).toContainEqual({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: SID } });
  });

  it('session/cancel while a permission request is open: the fake records the client answering that request cancelled, and the prompt answers cancelled', async () => {
    const turn = agyPermissionTurn({ sessionId: SID, tool: RUN, allowed: { completed: agyCommandCompleted(RUN_OUTPUT, 0), text: 'ran' }, denied: agyDenied(RUN_DENIED), usage: USAGE_B });
    const fake = startFakeAcpAgent(opened({ 'session/prompt': [{ ...turn, onCancel: { steps: [], answer: { result: { stopReason: 'cancelled' } } } }] }));
    const answer = await withClient(
      fake,
      {
        'session/request_permission': async (_params, agent) => {
          await agent.notify('session/cancel', { sessionId: SID });
          return { outcome: { outcome: 'cancelled' } };
        },
      },
      async (agent) => {
        await initialized(agent);
        return agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'run' }] });
      },
    );
    expect(answer).toEqual({ stopReason: 'cancelled' });
    expect(received(fake)).toContainEqual({ jsonrpc: '2.0', id: '1', result: { outcome: { outcome: 'cancelled' } } });
    expect(sent(fake).some((message) => JSON.stringify(message).includes('"status":"completed"'))).toBe(false);
  });

  it('a second prompt during a turn ends the first request at once with end_turn and no usage; the turn goes on and the second request answers with usage', async () => {
    const STEER_USAGE = { inputTokens: 4424, outputTokens: 135, cachedReadTokens: 18752, cachedWriteTokens: 0, thoughtTokens: 51, totalTokens: 23311 };
    const fake = startFakeAcpAgent(
      opened({
        'session/prompt': [
          agySteerTurn({
            sessionId: SID,
            before: [agyTextChunk(SID, 'agent_message_chunk', '1\n')],
            after: [agyTextChunk(SID, 'agent_message_chunk', '2\n'), agyUsageUpdate(SID, 11603), agyTextChunk(SID, 'agent_message_chunk', 'steered'), agyUsageUpdate(SID, 11708)],
            usage: STEER_USAGE,
            boundMs: WAIT_BOUND_MS,
          }),
        ],
      }),
    );
    const answers = await withClient(fake, {}, async (agent, watch) => {
      await initialized(agent);
      const second = Promise.withResolvers<unknown>();
      watch((params) => {
        if (chunkText(params, '1\n')) second.resolve(agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'Stop counting and instead reply with only the word steered.' }] }));
      });
      const first = await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'Count slowly from 1 to 30, one number per line, and do not use any tool.' }] });
      return { first, second: await second.promise };
    });
    expect(answers).toEqual({ first: { stopReason: 'end_turn' }, second: { stopReason: 'end_turn', usage: STEER_USAGE } });
    expect(sentSince(fake, 2)).toEqual([
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '1\n' } }),
      { jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } },
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '2\n' } }),
      update({ sessionUpdate: 'usage_update', used: 11603, size: 1048576 }),
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'steered' } }),
      update({ sessionUpdate: 'usage_update', used: 11708, size: 1048576 }),
      { jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn', usage: STEER_USAGE } },
    ]);
  });
});

describe('the fake ACP agent loads, closes, streams the other updates, is signed out, and exits as a script says', () => {
  it('session/load replays the conversation, answers the session/new shape, then sends commands, usage and title; session/close answers {}', async () => {
    const replay = [
      agyTextChunk(SID, 'user_message_chunk', 'Run the shell command "echo capture-shell-ok".'),
      agyTextChunk(SID, 'agent_thought_chunk', 'Running it.'),
      RUN.call(SID, 'failed', { rawOutput: RUN_DENIED, content: textContent(RUN_DENIED) }),
      agyTextChunk(SID, 'agent_message_chunk', 'I could not run it.'),
    ];
    const fake = startFakeAcpAgent(
      scriptOf({
        initialize: [agyInitializeReaction()],
        'session/load': [agyLoadReaction({ sessionId: SID, replay, used: 11154, title: 'Run A Command' })],
        'session/close': [agyCloseReaction()],
      }),
    );
    await withClient(fake, {}, async (agent, watch) => {
      const titled = Promise.withResolvers<void>();
      watch((params) => {
        if (JSON.stringify(params).includes('session_info_update')) titled.resolve();
      });
      await agent.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
      await agent.request('session/load', { sessionId: SID, cwd: CWD, mcpServers: [] });
      await titled.promise;
      await agent.request('session/close', { sessionId: SID });
    });
    const after = sentSince(fake, 1);
    expect(after.slice(0, 4)).toEqual([
      update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Run the shell command "echo capture-shell-ok".' } }),
      update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Running it.' } }),
      update({ sessionUpdate: 'tool_call', ...RUN_FIELDS, status: 'failed', rawOutput: RUN_DENIED, content: textContent(RUN_DENIED) }),
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'I could not run it.' } }),
    ]);
    expect(after[4]).toMatchObject({ id: 1, result: { sessionId: SID, configOptions: agyConfigOptions({}), modes: { currentModeId: 'default' }, models: { currentModelId: 'gemini-4-neon-high' } } });
    expect(after.slice(5)).toEqual([
      update({ sessionUpdate: 'available_commands_update', availableCommands: AGY_COMMANDS }),
      update({ sessionUpdate: 'usage_update', used: 11154, size: 1048576 }),
      update({ sessionUpdate: 'session_info_update', title: 'Run A Command' }),
      { jsonrpc: '2.0', id: 2, result: {} },
    ]);
  });

  it('available_commands_update carries the nine commands agy reports itself, compact among them', () => {
    expect(agyCommandsUpdate(SID)).toEqual({ kind: 'notify', method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'available_commands_update', availableCommands: AGY_COMMANDS } } });
  });

  it('plan, session_info_update and usage_update are sent as the script gives them', async () => {
    const entries = [{ content: 'Read the file', priority: 'medium', status: 'completed' }, { content: 'Write the file', priority: 'high', status: 'in_progress' }];
    const fake = startFakeAcpAgent(
      opened({ 'session/prompt': [{ steps: [sessionUpdate(SID, { sessionUpdate: 'plan', entries }), sessionUpdate(SID, { sessionUpdate: 'session_info_update', title: 'Read Notes' }), agyUsageUpdate(SID, 10405)], answer: agyEndTurn(USAGE_A) }] }),
    );
    await withClient(fake, {}, async (agent) => {
      await initialized(agent);
      await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'plan' }] });
    });
    expect(sentSince(fake, 2)).toEqual([
      update({ sessionUpdate: 'plan', entries }),
      update({ sessionUpdate: 'session_info_update', title: 'Read Notes' }),
      update({ sessionUpdate: 'usage_update', used: 10405, size: 1048576 }),
      { jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn', usage: USAGE_A } },
    ]);
  });

  it('signed out: initialize answers as usual, session/new fails with -32000 Authentication required, and the client never had to send authenticate', async () => {
    const fake = startFakeAcpAgent(scriptOf({ initialize: [agyInitializeReaction()], 'session/new': [agySignedOutReaction()] }));
    const failure = await withClient(fake, {}, async (agent) => {
      await agent.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
      return agent.request('session/new', { cwd: CWD, mcpServers: [] }).then(
        () => undefined,
        (error: unknown) => error,
      );
    });
    expect(AGY_SIGNED_OUT_ERROR).toEqual({ code: -32000, message: 'Authentication required' });
    expect(failure).toBeInstanceOf(RequestError);
    expect(failure).toMatchObject({ code: -32000, message: 'Authentication required' });
    expect(sentSince(fake, 1)).toEqual([{ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'Authentication required' } }]);
    expect(received(fake).map((message) => (message as { method?: string }).method)).toEqual(['initialize', 'session/new']);
  });

  it('an exit step ends the agent at that point with the chosen code; the open prompt is never answered and the client sees the connection close', async () => {
    const fake = startFakeAcpAgent(opened({ 'session/prompt': [{ steps: [agyTextChunk(SID, 'agent_message_chunk', 'partial'), { kind: 'exit', code: 3 }], answer: agyEndTurn(USAGE_A) }] }));
    let answered = false;
    await expect(
      withClient(fake, {}, async (agent) => {
        await initialized(agent);
        await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'go' }] });
        answered = true;
      }),
    ).rejects.toThrow('ACP connection closed');
    expect(answered).toBe(false);
    expect(await fake.exited).toBe(3);
    expect(sentSince(fake, 2)).toEqual([update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial' } })]);
  });
});

describe('the fake ACP agent fails loudly where the script gives no answer, and every wait has a bound', () => {
  it('a request the script has no reaction left for is answered -32603 naming the method and the call', async () => {
    const fake = startFakeAcpAgent(opened({}));
    const failure = await withClient(fake, {}, async (agent) => {
      await initialized(agent);
      return agent.request('session/set_mode', { sessionId: SID, modeId: 'plan' }).then(
        () => undefined,
        (error: unknown) => error,
      );
    });
    expect(failure).toMatchObject({ code: -32603, message: 'the fake agent script has no answer for call 1 of session/set_mode' });
  });

  it('a wait that its bound ends answers the request -32603 naming what it waited for', async () => {
    const fake = startFakeAcpAgent(opened({ 'session/prompt': [{ steps: [{ kind: 'wait', for: 'cancel', boundMs: 20 }], answer: agyEndTurn(USAGE_A) }] }));
    const failure = await withClient(fake, {}, async (agent) => {
      await initialized(agent);
      return agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'go' }] }).then(
        () => undefined,
        (error: unknown) => error,
      );
    });
    expect(failure).toMatchObject({ code: -32603, message: 'the fake agent waited 20 ms for a cancel that did not come' });
  });

  it('a permission answer the script has no branch for is answered -32603 naming the choice', async () => {
    const fake = startFakeAcpAgent(opened({ 'session/prompt': [agyPermissionTurn({ sessionId: SID, tool: RUN, allowed: { completed: agyCommandCompleted('x', 0), text: 'y' }, denied: agyDenied(RUN_DENIED), usage: USAGE_B })] }));
    const failure = await withClient(fake, { 'session/request_permission': () => ({ outcome: { outcome: 'selected', optionId: 'always' } }) }, async (agent) => {
      await initialized(agent);
      return agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'run' }] }).then(
        () => undefined,
        (error: unknown) => error,
      );
    });
    expect(failure).toMatchObject({ code: -32603, message: 'the fake agent script has no branch for the answer always to session/request_permission' });
  });
});

describe('the fake ACP agent takes its pacing and its request ids from the script, and reports a broken turn', () => {
  it('a delay step holds the turn for its time before the next step', async () => {
    const fake = startFakeAcpAgent(opened({ 'session/prompt': [{ steps: [agyTextChunk(SID, 'agent_message_chunk', 'a'), { kind: 'delay', ms: 40 }, agyTextChunk(SID, 'agent_message_chunk', 'b')], answer: agyEndTurn(USAGE_A) }] }));
    const seen: number[] = [];
    await withClient(fake, {}, async (agent, watch) => {
      watch(() => seen.push(performance.now()));
      await initialized(agent);
      await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'go' }] });
    });
    expect(seen).toHaveLength(2);
    expect((seen[1] as number) - (seen[0] as number)).toBeGreaterThanOrEqual(35);
  });

  it('numbers-from-zero sends the requests to the client with the SDK ids instead of agy text ids', async () => {
    const turn = agyPermissionTurn({ sessionId: SID, tool: RUN, allowed: { completed: agyCommandCompleted(RUN_OUTPUT, 0), text: 'ran' }, denied: agyDenied(RUN_DENIED), usage: USAGE_B });
    const fake = startFakeAcpAgent({ ...opened({ 'session/prompt': [turn] }), requestIds: 'numbers-from-zero' });
    await withClient(fake, { 'session/request_permission': () => ({ outcome: { outcome: 'selected', optionId: 'allow' } }) }, async (agent) => {
      await initialized(agent);
      await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'run' }] });
    });
    expect(sent(fake)).toContainEqual(expect.objectContaining({ id: 0, method: 'session/request_permission' }));
    expect(received(fake)).toContainEqual({ jsonrpc: '2.0', id: 0, result: { outcome: { outcome: 'selected', optionId: 'allow' } } });
  });

  it('closing the connection while a permission request is open ends the turn quietly: no answer and no failure', async () => {
    const turn = agyPermissionTurn({ sessionId: SID, tool: RUN, allowed: { completed: agyCommandCompleted(RUN_OUTPUT, 0), text: 'ran' }, denied: agyDenied(RUN_DENIED), usage: USAGE_B });
    const fake = startFakeAcpAgent(opened({ 'session/prompt': [turn] }));
    await expect(
      withClient(
        fake,
        {
          'session/request_permission': () => {
            fake.close();
            return { outcome: { outcome: 'selected', optionId: 'allow' } };
          },
        },
        async (agent) => {
          await initialized(agent);
          await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'run' }] });
        },
      ),
    ).rejects.toThrow('ACP connection closed');
    await fake.turnsSettled();
    expect(fake.failures).toEqual([]);
  });
});

describe('closing the connection ends every wait of a running turn', () => {
  const closedDuring = async (reaction: FakeAcpReaction): Promise<FakeAcpAgent> => {
    const fake = startFakeAcpAgent(opened({ 'session/prompt': [reaction] }));
    await expect(
      withClient(fake, {}, async (agent, watch) => {
        watch((params) => {
          if (chunkText(params, '1\n')) fake.close();
        });
        await initialized(agent);
        await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'go' }] });
      }),
    ).rejects.toThrow('ACP connection closed');
    return fake;
  };

  it('a close during the cancel wait of a turn lets the turn settle with no failure', { timeout: 5_000 }, async () => {
    const fake = await closedDuring(agyCancelTurn({ sessionId: SID, before: [agyTextChunk(SID, 'agent_message_chunk', '1\n')], used: 1, usage: USAGE_A, boundMs: 600_000 }));
    await fake.turnsSettled();
    expect(fake.failures).toEqual([]);
  });

  it('a close during a delay lets the turn settle with no failure and sends nothing after it', { timeout: 5_000 }, async () => {
    const fake = await closedDuring({ steps: [agyTextChunk(SID, 'agent_message_chunk', '1\n'), { kind: 'delay', ms: 600_000 }, agyTextChunk(SID, 'agent_message_chunk', 'late')], answer: agyEndTurn(USAGE_A) });
    await fake.turnsSettled();
    expect(fake.failures).toEqual([]);
    expect(JSON.stringify(sent(fake))).not.toContain('late');
  });

  it('a close after the last step, before the answer is written, lets the turn settle with no failure', { timeout: 5_000 }, async () => {
    const fake = await closedDuring({ steps: [agyTextChunk(SID, 'agent_message_chunk', '1\n')], answer: agyEndTurn(USAGE_A), afterAnswer: [agyUsageUpdate(SID, 2)] });
    await fake.turnsSettled();
    expect(fake.failures).toEqual([]);
    expect(JSON.stringify(sent(fake))).not.toContain('usage_update');
  });
});
