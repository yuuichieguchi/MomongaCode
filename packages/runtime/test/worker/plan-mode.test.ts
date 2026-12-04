import { describe, expect, it } from 'vitest';
import { ENTER_PLAN_MODE_TOOL_NAME, EXIT_PLAN_MODE_TOOL_NAME, USER_QUESTION_SERVER } from '@momonga/protocol';
import type { FunctionTool } from '@momonga/protocol';
import { createAgentsPort, createChildRuns } from '@momonga/runtime';
import { createNodeSkillFileSystem } from '@momonga/skills';
import { TEST_BUILTIN_TOOL_OFFER } from '@momonga/testkit';
import { createBuiltinTools } from '@momonga/tools';
import { attachClient, startRun } from './client-hooks-fixtures.ts';
import { fakeViewsOf } from './fake-gateway.ts';
import { DEADLINE_MS, createdRun, makeEnv } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';

const builtinTools = () => createBuiltinTools(TEST_BUILTIN_TOOL_OFFER);
const namesOf = (body: unknown): string[] => ((body as { tools?: FunctionTool[] }).tools ?? []).map((tool) => tool.name);

describe('EnterPlanMode and ExitPlanMode in worker', () => {
  it('transitions manual -> plan -> acceptEdits on approval, updating offered tools across re-claims and keeping plan mode on Request changes', async () => {
    const env = await makeEnv();
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const client = attachClient(env, env.session.id, { kind: 'tui' });

    env.gateway.script.push(
      callsStep([{ callId: 'call_enter', name: ENTER_PLAN_MODE_TOOL_NAME, args: { reason: 'Design first' } }]),
      callsStep([{ callId: 'call_exit_1', name: EXIT_PLAN_MODE_TOOL_NAME, args: { plan: '1. Edit index.ts' } }]),
      callsStep([{ callId: 'call_exit_2', name: EXIT_PLAN_MODE_TOOL_NAME, args: { plan: '1. Edit index.ts\n2. Add test' } }]),
      textStep('Implementation ready.'),
    );

    const run = await startRun(env, 'Refactor safely', { clientId: client.record.clientId, deadlineAt: DEADLINE_MS });
    const worker = env.worker('worker-1', { toolList: builtinTools });

    // Step 1: manual -> EnterPlanMode triggers mode.changed -> yields to QUEUED for re-claim
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.store.getSession(env.session.id)?.permissionMode).toBe('plan');
    expect(env.run(run.id).status).toBe('QUEUED');

    // Step 2: Re-claimed in plan mode: Edit/Write are hidden from model.requested, ExitPlanMode yields WAITING_HUMAN
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    const reqsAfterEnter = env.ofType(run.id, 'model.requested');
    expect(namesOf(reqsAfterEnter[0]?.body)).toContain('Edit');
    expect(namesOf(reqsAfterEnter[1]?.body)).not.toContain('Edit');
    expect(namesOf(reqsAfterEnter[1]?.body)).not.toContain('Write');
    expect(namesOf(reqsAfterEnter[1]?.body)).toContain(EXIT_PLAN_MODE_TOOL_NAME);

    // User requests changes -> stays in plan mode -> next model step still in plan mode
    const [asked1] = env.ofType(run.id, 'tool.elicitation.requested');
    expect(asked1).toMatchObject({ server: USER_QUESTION_SERVER });
    await env.store.resolveElicitation(asked1!.inputId, { plan: { action: 'accept', content: { answer: 'Add test coverage step' } } });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.store.getSession(env.session.id)?.permissionMode).toBe('plan');
    expect(env.run(run.id).status).toBe('WAITING_HUMAN');

    // User approves and switches to acceptEdits -> yields to QUEUED via modeWatch
    const elicitations = env.ofType(run.id, 'tool.elicitation.requested');
    const asked2 = elicitations[1]!;
    await env.store.resolveElicitation(asked2.inputId, { plan: { action: 'accept', content: { answer: 'Approve and auto-accept edits' } } });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.store.getSession(env.session.id)?.permissionMode).toBe('acceptEdits');
    expect(env.run(run.id).status).toBe('QUEUED');

    // Re-claimed in acceptEdits: Edit/Write are restored and run completes
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(run.id).status).toBe('COMPLETED');
    const reqsFinal = env.ofType(run.id, 'model.requested');
    expect(namesOf(reqsFinal.at(-1)?.body)).toContain('Edit');
    expect(namesOf(reqsFinal.at(-1)?.body)).toContain('Write');
  });

  it('refuses EnterPlanMode in print (-p), delegated (mandate), and subagent runs', async () => {
    // 1. Print client (-p)
    const printEnv = await makeEnv();
    printEnv.settings.toolsValue = { ...printEnv.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const printClient = attachClient(printEnv, printEnv.session.id, { kind: 'print' });
    printEnv.gateway.script.push(callsStep([{ callId: 'call_p', name: ENTER_PLAN_MODE_TOOL_NAME, args: {} }]), textStep('Done.'));
    const printRun = await startRun(printEnv, 'Headless ask', { clientId: printClient.record.clientId });
    expect(await printEnv.runOnce(printEnv.worker('worker-1', { toolList: builtinTools }))).toBe('yielded');
    expect(printEnv.run(printRun.id).status).toBe('COMPLETED');
    expect(printEnv.store.getSession(printEnv.session.id)?.permissionMode).toBe('manual');
    expect(printEnv.ofType(printRun.id, 'tool.completed')[0]).toMatchObject({ status: 'failed' });
    expect(printEnv.ofType(printRun.id, 'tool.completed')[0]?.output).toContain('interactive root sessions');

    // 2. Delegated (mandate)
    const delEnv = await makeEnv();
    delEnv.settings.toolsValue = { ...delEnv.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const delClient = attachClient(delEnv, delEnv.session.id, { kind: 'tui' });
    delEnv.gateway.script.push(callsStep([{ callId: 'call_d', name: ENTER_PLAN_MODE_TOOL_NAME, args: {} }]), textStep('Done.'));
    const delRun = createdRun(
      await delEnv.store.createRunAndEnqueue(delEnv.session.id, {
        input: 'Delegated ask',
        timeoutMs: DEADLINE_MS - delEnv.clock.now(),
        limits: {},
        pins: {},
        clientId: delClient.record.clientId,
        mandate: { scope: { allow: [ENTER_PLAN_MODE_TOOL_NAME], ask: [], deny: [] } },
      }),
    );
    expect(await delEnv.runOnce(delEnv.worker('worker-1', { toolList: builtinTools }))).toBe('yielded');
    expect(delEnv.run(delRun.id).status).toBe('COMPLETED');
    expect(delEnv.store.getSession(delEnv.session.id)?.permissionMode).toBe('manual');
    expect(delEnv.ofType(delRun.id, 'tool.completed')[0]).toMatchObject({ status: 'failed' });
    expect(delEnv.ofType(delRun.id, 'tool.completed')[0]?.output).toContain('interactive root sessions');

    // 3. Subagent run spawned via Agent
    const subEnv = await makeEnv();
    subEnv.settings.toolsValue = { ...subEnv.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const subClient = attachClient(subEnv, subEnv.session.id, { kind: 'tui' });
    const agents = createAgentsPort({
      home: subEnv.home,
      fileSystem: createNodeSkillFileSystem(),
      settings: { trusted: async () => subEnv.settings.trustedValue, approvedProjectAgents: async () => ({ has: () => true }) },
      runs: createChildRuns({ store: subEnv.store, listing: async () => ({ models: [], views: fakeViewsOf(['fm']) }) }),
    });
    const subWorker = subEnv.worker('worker-1', { toolList: builtinTools, agents });
    subEnv.gateway.script.push(
      callsStep([{ callId: 'call_ag', name: 'Agent', args: { description: 'explore', prompt: 'Try EnterPlanMode', subagent_type: 'general-purpose' } }]),
      callsStep([{ callId: 'call_sub', name: ENTER_PLAN_MODE_TOOL_NAME, args: {} }]),
      textStep('Subdone.'),
      textStep('Parent done.'),
    );
    const parentRun = await startRun(subEnv, 'Parent', { clientId: subClient.record.clientId });
    await subEnv.runOnce(subWorker);
    const [childRun] = subEnv.store.listChildRuns(parentRun.id);
    if (childRun === undefined) throw new Error('expected Agent to spawn child run');
    await subEnv.runOnce(subWorker);
    expect(subEnv.run(childRun.id).status).toBe('COMPLETED');
    expect(subEnv.store.getSession(subEnv.session.id)?.permissionMode).toBe('manual');
    expect(subEnv.ofType(childRun.id, 'tool.completed')[0]).toMatchObject({ status: 'failed' });
    expect(subEnv.ofType(childRun.id, 'tool.completed')[0]?.output).toContain('interactive root sessions');
    await subEnv.runOnce(subWorker);
    expect(subEnv.run(parentRun.id).status).toBe('COMPLETED');
  });
});
