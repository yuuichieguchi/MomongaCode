import { describe, expect, it } from 'vitest';
import { agentCallStagesAfter } from '@momonga/protocol';
import type { AgentCallStage } from '@momonga/protocol';
import {
  AGY_COMMANDS,
  AGY_CONTEXT_SIZE,
  agyCommandCompleted,
  agyConfigOptions,
  agyDenied,
  agyLoadReaction,
  agyPermissionTurn,
  agyRunCommand,
  agyTextChunk,
  agyWriteCompleted,
  agyWriteFile,
  sessionUpdate,
} from '@momonga/testkit/fake-acp-agent';
import type { FakeAcpReaction, FakeAcpStep } from '@momonga/testkit/fake-acp-agent';
import { mapAgentUpdate } from '../../src/acp-agent/updates.ts';
import type { AgentUpdateEffect, AgentUpdatePhase } from '../../src/acp-agent/updates.ts';

const SID = 'agy-session';
const POSITION = { step: 3, attempt: 1 };
const USAGE = { inputTokens: 10, outputTokens: 5, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 15 };

const notified = (steps: readonly FakeAcpStep[], branch: string): unknown[] =>
  steps.flatMap((step) => (step.kind === 'notify' ? [step.params] : step.kind === 'request' ? notified(step.then?.[branch] ?? [], branch) : []));

const mapAll = (params: readonly unknown[], phase: AgentUpdatePhase): AgentUpdateEffect[] => {
  let stages: Readonly<Record<string, AgentCallStage>> = {};
  return params.flatMap((param) => {
    const effects = mapAgentUpdate(param, { phase, position: POSITION, stageOf: (callId) => stages[callId] });
    for (const effect of effects) if (effect.kind === 'run') stages = agentCallStagesAfter(stages, effect.payload);
    return effects;
  });
};

const stepsOf = (reaction: FakeAcpReaction): readonly FakeAcpStep[] => reaction.steps ?? [];

const write = agyWriteFile({ toolCallId: 'call_write', path: '/w/a.txt', content: 'hi', title: 'Write a.txt', pendingTitle: 'Write a.txt?', pendingPath: '/w/a.txt' });
const command = agyRunCommand({ toolCallId: 'call_run', commandLine: 'echo ok', toolSummary: 'Echo ok' });

describe('agy updates of a live turn map onto run events', () => {
  it('an allowed write: the call, its start, every later update with what agy sent, its end, then the answer', () => {
    const turn = agyPermissionTurn({ sessionId: SID, tool: write, allowed: { completed: agyWriteCompleted('/w/a.txt', 'hi'), text: 'done' }, denied: agyDenied('denied'), usage: USAGE });
    expect(mapAll(notified(stepsOf(turn), 'allow'), 'live')).toEqual([
      { kind: 'run', payload: { type: 'agent.tool.call', callId: 'call_write', kind: 'edit', title: 'Write a.txt', status: 'in_progress', rawInput: { Content: 'hi', Overwrite: true, Path: '/w/a.txt' }, locations: [{ path: '/w/a.txt' }] } },
      { kind: 'run', payload: { type: 'agent.tool.started', callId: 'call_write' } },
      { kind: 'run', payload: { type: 'agent.tool.updated', callId: 'call_write', status: 'pending', title: 'Write a.txt?', locations: [{ path: '/w/a.txt' }] } },
      { kind: 'run', payload: { type: 'agent.tool.updated', callId: 'call_write', status: 'in_progress', title: 'Write a.txt', locations: [{ path: '/w/a.txt' }] } },
      { kind: 'run', payload: { type: 'agent.tool.completed', callId: 'call_write', status: 'completed', output: '', title: 'Write a.txt', locations: [{ path: '/w/a.txt' }], content: [{ type: 'diff', path: '/w/a.txt', newText: 'hi' }] } },
      { kind: 'run', payload: { type: 'agent.message.delta', ...POSITION, itemId: 'agent_message_chunk', text: 'done' } },
    ]);
  });

  it("a command's output is the text of its content; a denied call ends failed with agy's text", () => {
    const allowed = agyPermissionTurn({ sessionId: SID, tool: command, allowed: { completed: agyCommandCompleted('ok\n', 0), text: 'ran' }, denied: agyDenied('user denied permission'), usage: USAGE });
    const ends = (branch: string) => mapAll(notified(stepsOf(allowed), branch), 'live').flatMap((effect) => (effect.kind === 'run' && effect.payload.type === 'agent.tool.completed' ? [effect.payload] : []));
    expect(ends('allow')).toEqual([{ type: 'agent.tool.completed', callId: 'call_run', status: 'completed', output: 'ok\n', title: 'echo ok', content: [{ type: 'content', content: { type: 'text', text: 'ok\n' } }] }]);
    expect(ends('deny')).toEqual([{ type: 'agent.tool.completed', callId: 'call_run', status: 'failed', output: 'user denied permission', title: 'echo ok', content: [{ type: 'content', content: { type: 'text', text: 'user denied permission' } }] }]);
  });

  it('thinking, the plan and a notice map onto their existing events', () => {
    const params = notified(
      [
        agyTextChunk(SID, 'agent_thought_chunk', 'hmm'),
        sessionUpdate(SID, { sessionUpdate: 'plan', entries: [{ content: 'read', priority: 'high', status: 'in_progress' }] }),
        sessionUpdate(SID, { sessionUpdate: 'notice', severity: 'warning', title: 'Quota low', description: 'Half of the quota is used.' }),
        agyTextChunk(SID, 'agent_message_chunk', 'a'),
      ],
      '',
    );
    expect(mapAll(params, 'live')).toEqual([
      { kind: 'run', payload: { type: 'agent.thought.delta', ...POSITION, itemId: 'agent_thought_chunk', text: 'hmm' } },
      { kind: 'run', payload: { type: 'plan.updated', entries: [{ content: 'read', priority: 'high', status: 'in_progress' }] } },
      { kind: 'run', payload: { type: 'notice', level: 'warning', message: 'Quota low\nHalf of the quota is used.' } },
      { kind: 'run', payload: { type: 'agent.message.delta', ...POSITION, itemId: 'agent_message_chunk', text: 'a' } },
    ]);
  });

  it('a chunk that names its message keeps that name as its item', () => {
    expect(mapAll([{ sessionId: SID, update: { sessionUpdate: 'agent_message_chunk', messageId: 'm-7', content: { type: 'text', text: 'x' } } }], 'live')).toEqual([
      { kind: 'run', payload: { type: 'agent.message.delta', ...POSITION, itemId: 'm-7', text: 'x' } },
    ]);
  });

  it('state facts map onto one agent.state event each, as agy reports them', () => {
    const params = notified(
      [
        sessionUpdate(SID, { sessionUpdate: 'available_commands_update', availableCommands: AGY_COMMANDS }),
        sessionUpdate(SID, { sessionUpdate: 'current_mode_update', currentModeId: 'accept-edits' }),
        sessionUpdate(SID, { sessionUpdate: 'config_option_update', configOptions: agyConfigOptions({ model: 'gemini-4-carbon' }) }),
        sessionUpdate(SID, { sessionUpdate: 'usage_update', used: 2048, size: AGY_CONTEXT_SIZE }),
      ],
      '',
    );
    expect(mapAll(params, 'live')).toEqual([
      { kind: 'session', payload: { type: 'agent.state', fact: 'commands', commands: AGY_COMMANDS } },
      { kind: 'session', payload: { type: 'agent.state', fact: 'mode', mode: 'accept-edits' } },
      { kind: 'session', payload: { type: 'agent.state', fact: 'configOptions', configOptions: agyConfigOptions({ model: 'gemini-4-carbon' }) } },
      { kind: 'session', payload: { type: 'agent.state', fact: 'usage', used: 2048, size: AGY_CONTEXT_SIZE } },
    ]);
  });

  it("agy's compaction: completed is the existing notice text, failed is agy's error as a warning, anything else is nothing", () => {
    const compaction = (fields: Record<string, string>) => notified([sessionUpdate(SID, { sessionUpdate: 'compaction_update', compactionId: 'k1', ...fields })], '');
    expect(mapAll(compaction({ status: 'completed' }), 'live')).toEqual([{ kind: 'run', payload: { type: 'notice', level: 'info', message: 'context compacted' } }]);
    expect(mapAll(compaction({ status: 'failed', error: 'the window is full' }), 'live')).toEqual([{ kind: 'run', payload: { type: 'notice', level: 'warning', message: 'the window is full' } }]);
    expect(mapAll(compaction({ status: 'failed' }), 'live')).toEqual([]);
    expect(mapAll(compaction({ status: 'in_progress' }), 'live')).toEqual([]);
    expect(mapAll(compaction({ status: 'cancelled' }), 'live')).toEqual([]);
    expect(mapAll(notified([sessionUpdate(SID, { sessionUpdate: 'compaction_summary_chunk', compactionId: 'k1', content: { type: 'text', text: 's' } })], ''), 'live')).toEqual([]);
  });

  it("a user message chunk and agy's title make nothing", () => {
    expect(mapAll(notified([agyTextChunk(SID, 'user_message_chunk', 'hello'), sessionUpdate(SID, { sessionUpdate: 'session_info_update', title: 'A title' })], ''), 'live')).toEqual([]);
  });
});

describe('a load replay keeps only the state facts', () => {
  it('drops every history update and keeps every state fact agy reports', () => {
    const replay = [agyTextChunk(SID, 'user_message_chunk', 'hi'), agyTextChunk(SID, 'agent_thought_chunk', 't'), command.call(SID, 'in_progress'), command.update(SID, 'completed', agyCommandCompleted('ok', 0)), agyTextChunk(SID, 'agent_message_chunk', 'a')];
    const load = agyLoadReaction({ sessionId: SID, replay, used: 4096, title: 'T' });
    const params = notified([...stepsOf(load), ...(load.afterAnswer ?? []), sessionUpdate(SID, { sessionUpdate: 'current_mode_update', currentModeId: 'plan' }), sessionUpdate(SID, { sessionUpdate: 'config_option_update', configOptions: agyConfigOptions({}) }), sessionUpdate(SID, { sessionUpdate: 'compaction_update', compactionId: 'k', status: 'completed' })], '');
    expect(mapAll(params, 'replay')).toEqual([
      { kind: 'session', payload: { type: 'agent.state', fact: 'commands', commands: AGY_COMMANDS } },
      { kind: 'session', payload: { type: 'agent.state', fact: 'usage', used: 4096, size: AGY_CONTEXT_SIZE } },
      { kind: 'session', payload: { type: 'agent.state', fact: 'mode', mode: 'plan' } },
      { kind: 'session', payload: { type: 'agent.state', fact: 'configOptions', configOptions: agyConfigOptions({}) } },
    ]);
  });
});

describe('updates MomongaCode cannot use', () => {
  it('an update of a kind MomongaCode does not know is ignored', () => {
    expect(mapAll([{ sessionId: SID, update: { sessionUpdate: 'a_kind_of_a_later_agent', detail: 1 } }], 'live')).toEqual([]);
  });

  it.each([
    { sessionUpdate: 'usage_update', used: 'many', size: 1 },
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text' } },
    { sessionUpdate: 'agent_message_chunk', content: 'text' },
    { sessionUpdate: 'tool_call', toolCallId: 'c', status: 'in_progress' },
    { sessionUpdate: 'tool_call_update', toolCallId: 'never-announced', status: 'completed' },
    { sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'exploded' },
    { sessionUpdate: 'plan', entries: [{ content: 'x', priority: 'urgent', status: 'pending' }] },
    { sessionUpdate: 'notice', severity: 'warning' },
    { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'goal', description: 'g', input: { hint: 3 } }] },
    { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact' }] },
    { sessionUpdate: 'current_mode_update' },
  ])('a malformed update of a known kind is dropped with a connection notice: %j', (update) => {
    expect(mapAll([{ sessionId: SID, update }], 'live')).toEqual([{ kind: 'notice', message: `the agent sent an update that was dropped as malformed: ${update.sessionUpdate}` }]);
  });

  it('a valid content block other than text, and a valid notice severity outside info, warning and error, are ignored', () => {
    expect(mapAll([{ sessionId: SID, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'AA==', mimeType: 'image/png' } } }], 'live')).toEqual([]);
    expect(mapAll([{ sessionId: SID, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'resource_link', uri: 'file:///w/a', name: 'a' } } }], 'live')).toEqual([]);
    expect(mapAll([{ sessionId: SID, update: { sessionUpdate: 'notice', severity: 'critical', title: 'x' } }], 'live')).toEqual([]);
  });

  it('a command keeps its input hint', () => {
    const commands = [{ name: 'goal', description: 'Run until the goal is met.', input: { hint: 'the goal' } }, { name: 'compact', description: 'Compact.', input: null }];
    expect(mapAll([{ sessionId: SID, update: { sessionUpdate: 'available_commands_update', availableCommands: commands } }], 'live')).toEqual([
      { kind: 'session', payload: { type: 'agent.state', fact: 'commands', commands: [{ name: 'goal', description: 'Run until the goal is met.', input: { hint: 'the goal' } }, { name: 'compact', description: 'Compact.' }] } },
    ]);
  });

  it('an update with no update object is dropped with a connection notice', () => {
    expect(mapAll([{ sessionId: SID }], 'live')).toEqual([{ kind: 'notice', message: 'the agent sent an update that was dropped as malformed: no update' }]);
  });

  it('a tool call announced twice, or updated after its end, is dropped with a connection notice', () => {
    const twice = notified([command.call(SID, 'pending'), command.call(SID, 'pending')], '');
    expect(mapAll(twice, 'live').at(-1)).toEqual({ kind: 'notice', message: 'the agent sent an update that was dropped as malformed: tool_call' });
    const late = notified([command.call(SID, 'pending'), command.update(SID, 'completed', agyCommandCompleted('ok', 0)), command.update(SID, 'in_progress')], '');
    expect(mapAll(late, 'live').at(-1)).toEqual({ kind: 'notice', message: 'the agent sent an update that was dropped as malformed: tool_call_update' });
  });
});
