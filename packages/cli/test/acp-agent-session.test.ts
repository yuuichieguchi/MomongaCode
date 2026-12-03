import { describe, expect, it } from 'vitest';
import type { AgentSessionView, ModelViews } from '@momonga/protocol';
import { SESSION } from './fake-backend.ts';
import { INITIALIZE, MODEL_VIEWS, OTHER_MODEL, errorOf, frameOf, resultOf, startAgent, updatesOf } from './acp-harness.ts';
import type { Harness } from './acp-harness.ts';

const AGENT: AgentSessionView = {
  mode: 'default',
  commands: [{ name: 'review', description: 'review the changes', input: { hint: 'path' } }],
  configOptions: [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan', description: 'plans only' }] }],
};

const MODE_OPTION = (current: string) => ({ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: current, options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan', description: 'plans only' }] });

const openAgent = async (harness: Harness): Promise<string> => {
  harness.runtime.session = { ...harness.runtime.session, agent: AGENT };
  await harness.peer.request('initialize', INITIALIZE);
  return (resultOf(await harness.peer.request('session/new', { cwd: SESSION.cwd, mcpServers: [] })) as { sessionId: string }).sessionId;
};

describe('momonga acp on a session whose model is run by an agent program', () => {
  it('offers the modes the agent reported as a mode select option next to the model option, and keeps the permission modes as the modes of the session', async () => {
    const harness = startAgent();
    harness.runtime.session = { ...harness.runtime.session, agent: AGENT };
    await harness.peer.request('initialize', INITIALIZE);
    const created = resultOf(await harness.peer.request('session/new', { cwd: SESSION.cwd, mcpServers: [] })) as { modes: { currentModeId: string }; configOptions: { id: string }[] };
    expect(created.configOptions.map((option) => option.id)).toEqual(['model', 'classifier', 'mode']);
    expect(created.configOptions.at(-1)).toEqual(MODE_OPTION('default'));
    expect(created.modes.currentModeId).toBe(SESSION.permissionMode);
    await harness.peer.close();
  });

  it('announces the commands of the agent with their hints beside the skills', async () => {
    const harness = startAgent();
    await openAgent(harness);
    await harness.peer.untilReceived((message) => updatesOf([message])[0]?.sessionUpdate === 'available_commands_update');
    const announced = updatesOf(harness.peer.received).find((update) => update.sessionUpdate === 'available_commands_update');
    expect(announced?.['availableCommands']).toEqual([{ name: 'review', description: 'review the changes', input: { hint: 'path' } }]);
    await harness.peer.close();
  });

  it('sets the mode with session/set_config_option and the configId mode, and refuses a mode the agent did not report', async () => {
    const harness = startAgent();
    const sessionId = await openAgent(harness);
    const answered = resultOf(await harness.peer.request('session/set_config_option', { sessionId, configId: 'mode', value: 'plan' })) as { configOptions: unknown[] };
    expect(harness.runtime.calls).toContain(`setAgentMode ${sessionId} plan`);
    expect(answered.configOptions.map((option: unknown) => (option as { id?: unknown }).id)).toEqual(['model', 'classifier', 'mode']);
    const refused = errorOf(await harness.peer.request('session/set_config_option', { sessionId, configId: 'mode', value: 'yolo' }));
    expect(refused.message).toBe('Invalid params: the mode yolo is not one of the modes of the agent: default, plan');
    await harness.peer.close();
  });

  it('follows the mode and the commands the agent reports later', async () => {
    const harness = startAgent();
    await openAgent(harness);
    harness.emitSessionEvent({ id: 9, event: 'agent.state', data: { id: 9, sessionId: SESSION.id, createdAt: 1, type: 'agent.state', fact: 'mode', mode: 'plan' } });
    await harness.peer.untilReceived((message) => updatesOf([message])[0]?.sessionUpdate === 'config_option_update');
    const options = updatesOf(harness.peer.received).filter((update) => update.sessionUpdate === 'config_option_update').at(-1)?.['configOptions'] as { id: string; currentValue: string }[];
    expect(options.find((option) => option.id === 'mode')?.currentValue).toBe('plan');
    harness.emitSessionEvent({ id: 10, event: 'agent.state', data: { id: 10, sessionId: SESSION.id, createdAt: 1, type: 'agent.state', fact: 'commands', commands: [{ name: 'fix', description: 'fix it' }] } });
    await harness.peer.untilReceived((message) => JSON.stringify(message).includes('"fix"'));
    await harness.peer.close();
  });

  it('shows nothing of an agent in the session of an own model', async () => {
    const harness = startAgent();
    await harness.peer.request('initialize', INITIALIZE);
    const created = resultOf(await harness.peer.request('session/new', { cwd: SESSION.cwd, mcpServers: [] })) as { configOptions: { id: string }[] };
    expect(created.configOptions.map((option) => option.id)).toEqual(['model', 'classifier']);
    await harness.peer.close();
  });

  it('updates session.agent on session/set_config_option for model, and clears commands when model.changed switches back to an own model (C2, C3)', async () => {
    const views: ModelViews = [MODEL_VIEWS[0]!, { ...MODEL_VIEWS[1]!, outputKind: 'conversation' }];
    const harness = startAgent({ models: async () => views });
    const baseSetModel = harness.runtime.setModel;
    harness.runtime.setModel = async (id, model) => {
      const { agent: _dropped, ...rest } = harness.runtime.session;
      harness.runtime.session = model === OTHER_MODEL ? { ...rest, agent: AGENT } : rest;
      return baseSetModel(id, model);
    };
    await harness.peer.request('initialize', INITIALIZE);
    const sessionId = (resultOf(await harness.peer.request('session/new', { cwd: SESSION.cwd, mcpServers: [] })) as { sessionId: string }).sessionId;
    await harness.peer.untilReceived((message) => {
      const update = updatesOf([message])[0];
      return update?.sessionUpdate === 'available_commands_update' && Array.isArray(update['availableCommands']) && update['availableCommands'].length === 0;
    });
    const toAgent = resultOf(await harness.peer.request('session/set_config_option', { sessionId, configId: 'model', value: OTHER_MODEL })) as { configOptions: { id: string }[] };
    expect(toAgent.configOptions.map((option) => option.id)).toEqual(['model', 'classifier', 'mode']);
    await harness.peer.untilReceived((message) => {
      const update = updatesOf([message])[0];
      return update?.sessionUpdate === 'available_commands_update' && Array.isArray(update['availableCommands']) && update['availableCommands'].length === 1;
    });

    const { agent: _cleared, ...withoutAgent } = harness.runtime.session;
    harness.runtime.session = { ...withoutAgent, model: SESSION.model };
    const beforeUpdates = harness.peer.received.length;
    harness.emitSessionEvent(frameOf('run-1', 11, { type: 'model.changed', model: SESSION.model, previousModel: OTHER_MODEL }));
    await harness.peer.untilReceived((message) => {
      const idx = harness.peer.received.indexOf(message);
      const update = updatesOf([message])[0];
      return idx >= beforeUpdates && update?.sessionUpdate === 'available_commands_update' && Array.isArray(update['availableCommands']) && update['availableCommands'].length === 0;
    });
    const recent = updatesOf(harness.peer.received.slice(beforeUpdates));
    expect(recent.filter((update) => update.sessionUpdate === 'available_commands_update').at(-1)?.['availableCommands']).toEqual([]);
    await harness.peer.close();
  });

  it('skips contextWindow lookup on usage.updated for conversation models and forwards agent usage facts instead (C4)', async () => {
    let contextCalls = 0;
    const harness = startAgent({
      contextWindowOf: async () => {
        contextCalls += 1;
        throw new Error('should not inspect own contextWindow for agent session');
      },
    });
    const sessionId = await openAgent(harness);
    harness.runtime.runs = [];
    harness.runtime.createRunResult = async () => ({ id: 'run-u', sessionId, ordinal: 1, status: 'RUNNING', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, step: 1, limits: {}, createdAt: 1, deadlineAt: 1000, cancelRequested: false, lastSeq: 0, previousRunId: null, parentRunId: null, parentCallId: null, origin: 'trusted', history: 'inherit' });
    harness.scripts.set('run-u', async (request) => {
      request.onEvent(frameOf('run-u', 1, { type: 'model.responded', step: 1, attempt: 1, response: { status: 'completed', output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }));
      request.onEvent(frameOf('run-u', 2, { type: 'usage.updated', inputTokens: 1, outputTokens: 1, totalTokens: 2 }));
      request.onEvent(frameOf('run-u', 3, { type: 'agent.state', fact: 'usage', used: 300, size: 1000 }));
      return { id: 'run-u', sessionId, ordinal: 1, status: 'COMPLETED', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, step: 1, limits: {}, createdAt: 1, deadlineAt: 1000, cancelRequested: false, lastSeq: 3, previousRunId: null, parentRunId: null, parentCallId: null, origin: 'trusted', history: 'inherit' };
    });
    await harness.peer.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] });
    expect(contextCalls).toBe(0);
    expect(updatesOf(harness.peer.received)).toContainEqual({ sessionUpdate: 'usage_update', used: 300, size: 1000 });
    await harness.peer.close();
  });

  it('clears agent commands when switching back to an own model via session/set_config_option, and loads agent commands when model.changed switches to an agent model even when models() rejects', async () => {
    const views: ModelViews = [MODEL_VIEWS[0]!, { ...MODEL_VIEWS[1]!, outputKind: 'conversation' }];
    let rejectModels = false;
    const harness = startAgent({
      models: async () => {
        if (rejectModels) throw new Error('gateway down');
        return views;
      },
    });
    harness.runtime.setModel = async (id, model) => {
      const { agent: _dropped, ...rest } = harness.runtime.session;
      harness.runtime.session = model === OTHER_MODEL ? { ...rest, model, agent: AGENT } : { ...rest, model };
      harness.runtime.calls.push(`setModel ${id} ${model}`);
      return harness.runtime.session;
    };
    const sessionId = await openAgent(harness);
    await harness.peer.untilReceived((message) => updatesOf([message])[0]?.sessionUpdate === 'available_commands_update');

    const beforeSwitch = harness.peer.received.length;
    const toOwn = resultOf(await harness.peer.request('session/set_config_option', { sessionId, configId: 'model', value: SESSION.model })) as { configOptions: { id: string }[] };
    expect(toOwn.configOptions.map((option) => option.id)).toEqual(['model', 'classifier']);
    harness.emitSessionEvent(frameOf('run-1', 11, { type: 'model.changed', model: SESSION.model, previousModel: OTHER_MODEL }));
    await harness.peer.untilReceived((message) => {
      const idx = harness.peer.received.indexOf(message);
      const update = updatesOf([message])[0];
      return idx >= beforeSwitch && update?.sessionUpdate === 'available_commands_update' && Array.isArray(update['availableCommands']) && update['availableCommands'].length === 0;
    });

    rejectModels = true;
    const beforeToAgent = harness.peer.received.length;
    harness.runtime.session = { ...harness.runtime.session, model: OTHER_MODEL, agent: AGENT };
    harness.emitSessionEvent(frameOf('run-2', 12, { type: 'model.changed', model: OTHER_MODEL, previousModel: SESSION.model }));
    await harness.peer.untilReceived((message) => {
      const idx = harness.peer.received.indexOf(message);
      const update = updatesOf([message])[0];
      return idx >= beforeToAgent && update?.sessionUpdate === 'available_commands_update' && Array.isArray(update['availableCommands']) && update['availableCommands'].length === 1;
    });
    await harness.peer.close();
  });

  it('forwards configOptions agent updates, ignores usage updates with size 0, and returns mode on session/load', async () => {
    const harness = startAgent();
    const sessionId = await openAgent(harness);
    const updatedOptions = [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'plan', options: [{ value: 'plan', name: 'Plan' }] }];
    harness.emitSessionEvent({ id: 9, event: 'agent.state', data: { id: 9, sessionId, createdAt: 1, type: 'agent.state', fact: 'configOptions', configOptions: updatedOptions } });
    await harness.peer.untilReceived((message) => updatesOf([message])[0]?.sessionUpdate === 'config_option_update');
    const optionsUpdate = updatesOf(harness.peer.received).filter((update) => update.sessionUpdate === 'config_option_update').at(-1);
    expect(optionsUpdate?.['configOptions']).toContainEqual(expect.objectContaining({ id: 'mode', options: [{ value: 'plan', name: 'Plan' }] }));
    const beforeZero = updatesOf(harness.peer.received).filter((u) => u.sessionUpdate === 'usage_update').length;
    harness.emitSessionEvent({ id: 10, event: 'agent.state', data: { id: 10, sessionId, createdAt: 1, type: 'agent.state', fact: 'usage', used: 50, size: 0 } });
    await harness.peer.request('session/set_mode', { sessionId, modeId: 'manual' });
    expect(updatesOf(harness.peer.received).filter((u) => u.sessionUpdate === 'usage_update').length).toBe(beforeZero);
    await harness.peer.close();

    const harnessLoad = startAgent();
    harnessLoad.runtime.session = { ...harnessLoad.runtime.session, agent: AGENT };
    await harnessLoad.peer.request('initialize', INITIALIZE);
    const loaded = resultOf(await harnessLoad.peer.request('session/load', { sessionId: SESSION.id, cwd: SESSION.cwd, mcpServers: [] })) as { configOptions: { id: string }[] };
    expect(loaded.configOptions.map((option) => option.id)).toEqual(['model', 'classifier', 'mode']);
    await harnessLoad.peer.close();
  });
});
