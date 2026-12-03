import { describe, expect, it } from 'vitest';
import { ASK_USER_QUESTION_TOOL_NAME, USER_QUESTION_SERVER } from '@momonga/protocol';
import { createAgentsPort, createChildRuns } from '@momonga/runtime';
import { createNodeSkillFileSystem } from '@momonga/skills';
import { createBuiltinTools } from '@momonga/tools';
import { TEST_BUILTIN_TOOL_OFFER } from '@momonga/testkit';
import { DEADLINE_MS, makeEnv } from './harness.ts';
import { attachClient, startRun } from './client-hooks-fixtures.ts';
import { fakeViewsOf } from './fake-gateway.ts';
import { callsStep, textStep } from './scripts.ts';

const ARGS = {
  questions: [
    {
      header: 'Choice',
      question: 'Pick A or B?',
      options: [
        { label: 'A', description: 'First choice' },
        { label: 'B', description: 'Second choice' },
      ],
    },
  ],
};

const builtinTools = () => createBuiltinTools(TEST_BUILTIN_TOOL_OFFER);

describe('AskUserQuestion in worker', () => {
  it('pauses in WAITING_HUMAN with no short approval TTL even in bypassPermissions mode, and resumes cleanly', async () => {
    const env = await makeEnv();
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const session = env.store.createSession({
      cwd: env.project,
      env: { PATH: '/usr/bin:/bin', LANG: 'C' },
      permissionMode: 'bypassPermissions',
      model: env.session.model,
    });
    const client = attachClient(env, session.id, { kind: 'tui' });
    env.gateway.script.push(callsStep([{ callId: 'call_q', name: ASK_USER_QUESTION_TOOL_NAME, args: ARGS }]), textStep('Done with B.'));

    const run = await startRun(env, 'Ask me something', { sessionId: session.id, clientId: client.record.clientId, deadlineAt: DEADLINE_MS });
    const worker = env.worker('worker-1', { toolList: builtinTools });
    expect(await env.runOnce(worker)).toBe('yielded');

    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    const [asked] = env.ofType(run.id, 'tool.elicitation.requested');
    expect(asked).toMatchObject({ server: USER_QUESTION_SERVER });
    const pending = await env.store.pendingElicitationViews(run.id);
    expect(pending[0]?.expiresAt).toBe(DEADLINE_MS);

    const resolved = await env.store.resolveElicitation(asked!.inputId, {
      q0: { action: 'accept', content: { answer: 'B' } },
    });
    expect(resolved.kind).toBe('ok');
    expect(env.run(run.id).status).toBe('QUEUED');

    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(run.id).status).toBe('COMPLETED');
    const [completed] = env.ofType(run.id, 'tool.completed');
    expect(completed?.output).toContain('Choice: "Pick A or B?" -> B');
  });

  it('resumes cleanly when cancelled without failing the run', async () => {
    const env = await makeEnv();
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const client = attachClient(env, env.session.id, { kind: 'tui' });
    env.gateway.script.push(callsStep([{ callId: 'call_q', name: ASK_USER_QUESTION_TOOL_NAME, args: ARGS }]), textStep('Proceeding in text.'));

    const run = await startRun(env, 'Ask me', { clientId: client.record.clientId });
    const worker = env.worker('worker-1', { toolList: builtinTools });
    await env.runOnce(worker);
    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    const [asked] = env.ofType(run.id, 'tool.elicitation.requested');
    await env.store.resolveElicitation(asked!.inputId, { q0: { action: 'cancel' } });

    await env.runOnce(worker);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.ofType(run.id, 'tool.completed')[0]?.output).toContain('cancelled');
  });

  it('refuses immediately without waiting when started from a print (-p) client (and in child runs)', async () => {
    const env = await makeEnv();
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const client = attachClient(env, env.session.id, { kind: 'print' });
    env.gateway.script.push(callsStep([{ callId: 'call_q', name: ASK_USER_QUESTION_TOOL_NAME, args: ARGS }]), textStep('Stating question in text.'));

    const run = await startRun(env, 'Ask in headless', { clientId: client.record.clientId });
    const outcome = await env.runOnce(env.worker('worker-1', { toolList: builtinTools }));
    expect(outcome).toBe('yielded');
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.ofType(run.id, 'tool.elicitation.requested')).toEqual([]);
    expect(env.ofType(run.id, 'tool.completed')[0]).toMatchObject({
      status: 'failed',
    });
    expect(env.ofType(run.id, 'tool.completed')[0]?.output).toContain('non-interactive');

    // Child subagent spawned under a print-client parent run also sees interactive: false
    const agents = createAgentsPort({
      home: env.home,
      fileSystem: createNodeSkillFileSystem(),
      settings: { trusted: async () => env.settings.trustedValue, approvedProjectAgents: async () => ({ has: () => true }) },
      runs: createChildRuns({ store: env.store, listing: async () => ({ models: [], views: fakeViewsOf(['fm']) }) }),
    });
    const worker = env.worker('worker-1', { toolList: builtinTools, agents });
    env.gateway.script.push(
      callsStep([{ callId: 'call_ag', name: 'Agent', args: { description: 'ask', prompt: 'Ask the user', subagent_type: 'general-purpose' } }]),
      callsStep([{ callId: 'call_cq', name: ASK_USER_QUESTION_TOOL_NAME, args: ARGS }]),
      textStep('Child done.'),
      textStep('Parent done.'),
    );
    const parentRun = await startRun(env, 'Parent print run', { clientId: client.record.clientId });
    await env.runOnce(worker);
    const [childRun] = env.store.listChildRuns(parentRun.id);
    if (childRun === undefined) throw new Error('expected Agent to spawn a child run');
    await env.runOnce(worker);
    expect(env.run(childRun.id).status).toBe('COMPLETED');
    expect(env.ofType(childRun.id, 'tool.elicitation.requested')).toEqual([]);
    expect(env.ofType(childRun.id, 'tool.completed')[0]?.output).toContain('non-interactive');
    await env.runOnce(worker);
    expect(env.run(parentRun.id).status).toBe('COMPLETED');
  });
});
