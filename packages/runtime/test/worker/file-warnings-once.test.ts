import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createNodeSkillFileSystem } from '@momonga/skills';
import { FILE_WARNING_CODE, MODEL_REASONING_UNDECLARED_CODE } from '@momonga/protocol';
import { createAgentsPort, createChildRuns } from '@momonga/runtime';
import type { AgentsPort, SkillsPort } from '@momonga/runtime';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { fakeViewsOf } from './fake-gateway.ts';
import { diskSkillsPort, makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const SETTINGS_WARNING = '/home/u/.momonga/settings.json: additionalDirectories entry "/missing" does not exist; skipped';
const MCP_FILE_WARNING = '/work/p/.mcp.json: mcpServers.bad: command is empty; skipped';
const PENDING_SERVER = 'MCP server waiting needs approval before it can run';
const SKILL_WARNING = '/work/p/.momonga/skills/bad/SKILL.md was skipped: the frontmatter is not valid YAML';
const AGENT_WARNING = '/work/p/.momonga/agents/bad.md was skipped: the frontmatter is not valid YAML';
const FAILED_SERVER = 'MCP server broken was skipped: spawn x ENOENT';
const LISTING_FAILURE = 'Tool source "mcp__flaky" failed to list tools: connection refused';
const AUTH_SERVER = 'remote';
const REASONING_NOTICE = 'models.connections[0].models[0]: capabilities.reasoning is not declared';
const AUTH_NOTICE = `MCP server "${AUTH_SERVER}" requires authorization before its tools can be listed`;

type Facts = { file: string[]; skills: string[]; agents: string[]; run: string[]; authorization: string[] };

const allFileFacts = (): Facts => ({
  file: [SETTINGS_WARNING, MCP_FILE_WARNING, PENDING_SERVER],
  skills: [SKILL_WARNING],
  agents: [AGENT_WARNING, SETTINGS_WARNING],
  run: [],
  authorization: [],
});

const skillsWith = (env: Env, facts: Facts): SkillsPort => {
  const disk = diskSkillsPort(env.home);
  return { load: async (session, signal) => ({ ...(await disk.load(session, signal)), warnings: [...facts.skills] }) };
};

const agentsWith = (env: Env, facts: Facts): AgentsPort => {
  const port = createAgentsPort({
    home: env.home,
    fileSystem: createNodeSkillFileSystem(),
    settings: { trusted: async () => env.settings.trustedValue, approvedProjectAgents: async () => ({ has: () => true }) },
    runs: createChildRuns({ store: env.store, listing: async () => ({ models: [], views: fakeViewsOf(['fm']) }) }),
  });
  return { ...port, load: async (session, signal) => ({ ...(await port.load(session, signal)), warnings: [...facts.agents] }) };
};

const workerWith = (env: Env, facts: Facts, workerId = 'worker-1') =>
  env.worker(workerId, {
    skills: skillsWith(env, facts),
    agents: agentsWith(env, facts),
    tools: {
      toolSet: async (_runId, options) => {
        const snapshot = await env.snapshotTools([...env.toolbox.tools(), ...(options.additionalTools ?? [])]);
        return { ...snapshot, fileWarnings: [...facts.file], notices: [...facts.run], authorizationRequired: [...facts.authorization] };
      },
    },
  });

const noticesOf = (env: Env, runId: string) => env.ofType(runId, 'notice').map((notice) => ({ code: notice.code, message: notice.message }));

const fileWarningsOf = (env: Env, runId: string) => noticesOf(env, runId).filter((notice) => notice.code === FILE_WARNING_CODE).map((notice) => notice.message);

const completedRun = async (env: Env, facts: Facts, input: string) => {
  env.gateway.script.push(textStep('Done.'));
  const run = await env.enqueue(input);
  await env.runOnce(workerWith(env, facts));
  expect(env.run(run.id).status).toBe('COMPLETED');
  return run;
};

describe('file facts at the start of a root run (design 3.1, 3.6)', () => {
  it('shows each file fact once in the first root run, as a file_warning notice in the order settings, MCP files, pending servers, skills, agents', async () => {
    const env = await makeEnv();
    const run = await completedRun(env, allFileFacts(), 'First');

    expect(noticesOf(env, run.id)).toEqual(
      [SETTINGS_WARNING, MCP_FILE_WARNING, PENDING_SERVER, SKILL_WARNING, AGENT_WARNING].map((message) => ({ code: FILE_WARNING_CODE, message })),
    );
    expect(env.store.warnings.stateOf(env.session.id)).toEqual([SETTINGS_WARNING, MCP_FILE_WARNING, PENDING_SERVER, SKILL_WARNING, AGENT_WARNING]);
  });

  it('shows none of them in the second root run of the same session', async () => {
    const env = await makeEnv();
    const facts = allFileFacts();
    const first = await completedRun(env, facts, 'First');
    const second = await completedRun(env, facts, 'Second');

    expect(fileWarningsOf(env, first.id)).toHaveLength(5);
    expect(noticesOf(env, second.id)).toEqual([]);
  });

  it('shows a file fact that appeared before the third run once, in the third run', async () => {
    const env = await makeEnv();
    const facts = allFileFacts();
    await completedRun(env, facts, 'First');
    const second = await completedRun(env, facts, 'Second');
    const appeared = '/work/p/.momonga/settings.local.json: permissions.allow rule "Bash(rm:*)" is only honored in user settings; discarded';
    facts.file = [SETTINGS_WARNING, appeared, MCP_FILE_WARNING, PENDING_SERVER];
    const third = await completedRun(env, facts, 'Third');
    const fourth = await completedRun(env, facts, 'Fourth');

    expect(noticesOf(env, second.id)).toEqual([]);
    expect(noticesOf(env, third.id)).toEqual([{ code: FILE_WARNING_CODE, message: appeared }]);
    expect(noticesOf(env, fourth.id)).toEqual([]);
  });

  it('shows a file fact again in a later run after it was fixed and then broken again, and drops it from the state while fixed', async () => {
    const env = await makeEnv();
    const facts = allFileFacts();
    await completedRun(env, facts, 'First');
    facts.skills = [];
    const fixed = await completedRun(env, facts, 'Fixed');
    const stateWhileFixed = env.store.warnings.stateOf(env.session.id);
    facts.skills = [SKILL_WARNING];
    const broken = await completedRun(env, facts, 'Broken again');

    expect(noticesOf(env, fixed.id)).toEqual([]);
    expect(stateWhileFixed).toEqual([SETTINGS_WARNING, MCP_FILE_WARNING, PENDING_SERVER, AGENT_WARNING]);
    expect(noticesOf(env, broken.id)).toEqual([{ code: FILE_WARNING_CODE, message: SKILL_WARNING }]);
  });

  it('shows run facts in every run, with no code, while file facts are shown once', async () => {
    const env = await makeEnv();
    const facts = { ...allFileFacts(), run: [FAILED_SERVER, LISTING_FAILURE], authorization: [AUTH_SERVER] };
    const first = await completedRun(env, facts, 'First');
    const second = await completedRun(env, facts, 'Second');

    const runFacts = [
      { code: undefined, message: FAILED_SERVER },
      { code: undefined, message: LISTING_FAILURE },
      { code: 'mcp_authorization_required', message: AUTH_NOTICE },
    ];
    expect(fileWarningsOf(env, first.id)).toEqual([SETTINGS_WARNING, MCP_FILE_WARNING, PENDING_SERVER, SKILL_WARNING, AGENT_WARNING]);
    expect(noticesOf(env, first.id).filter((notice) => notice.code !== FILE_WARNING_CODE)).toEqual(runFacts);
    expect(noticesOf(env, second.id)).toEqual(runFacts);
  });

  it('adds no second copy when the same run is claimed again', async () => {
    const env = await makeEnv();
    const facts = allFileFacts();
    env.gateway.script.push(callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: path.join(env.project, 'out.txt'), content: 'one' } }]));
    const run = await env.enqueue('Write a file');
    await env.runOnce(workerWith(env, facts, 'worker-1'));
    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    await env.resolveApproval(run.id, 'allow_once');
    env.gateway.script.push(textStep('Written.'));
    await env.runOnce(workerWith(env, facts, 'worker-2'));

    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(fileWarningsOf(env, run.id)).toEqual([SETTINGS_WARNING, MCP_FILE_WARNING, PENDING_SERVER, SKILL_WARNING, AGENT_WARNING]);
    expect(noticesOf(env, run.id).filter((notice) => notice.code === undefined)).toEqual([]);
  });
});

describe('file facts in a subagent run (design 3.7, last paragraph)', () => {
  it('shows no file fact in a child run, even one its root never showed', async () => {
    const env = await makeEnv();
    const facts: Facts = { file: [], skills: [], agents: [], run: [], authorization: [] };
    const worker = workerWith(env, facts);
    env.gateway.script.push(
      callsStep([{ callId: 'call-gp', name: 'Agent', args: { description: 'look', prompt: 'Look around', subagent_type: 'general-purpose' } }]),
      textStep('looked'),
      textStep('done'),
    );
    const parent = await env.enqueue('Delegate');
    await env.runOnce(worker);
    const [child] = env.store.listChildRuns(parent.id);
    if (child === undefined) throw new Error('the parent did not create a child run');
    facts.file = [SETTINGS_WARNING, PENDING_SERVER];
    facts.skills = [SKILL_WARNING];

    await env.runOnce(worker);

    expect(env.run(child.id).status).toBe('COMPLETED');
    const childMessages = noticesOf(env, child.id).map((notice) => notice.message);
    expect(childMessages.filter((message) => [SETTINGS_WARNING, PENDING_SERVER, SKILL_WARNING].includes(message))).toEqual([]);
    expect(env.store.warnings.stateOf(env.session.id)).toEqual([]);
    expect(env.store.warnings.stateOf(child.sessionId)).toEqual([]);
  });
});

describe('a model reasoning text in the root state at the start of a root run', () => {
  const seedReasoning = (env: Env): void => {
    env.store.warnings.show({ stateSession: env.session.id, target: { kind: 'session', sessionId: env.session.id }, code: MODEL_REASONING_UNDECLARED_CODE, candidates: [REASONING_NOTICE] });
  };
  const noFacts = (): Facts => ({ file: [], skills: [], agents: [], run: [], authorization: [] });

  it('stays in the state while the settings still report it', async () => {
    const env = await makeEnv();
    seedReasoning(env);
    env.settings.reasoningNoticesValue = new Map([['fm', REASONING_NOTICE]]);

    await completedRun(env, noFacts(), 'First');

    expect(env.store.warnings.stateOf(env.session.id)).toEqual([REASONING_NOTICE]);
  });

  it('is dropped from the state once the settings no longer report it', async () => {
    const env = await makeEnv();
    seedReasoning(env);
    env.settings.reasoningNoticesValue = new Map();

    await completedRun(env, noFacts(), 'First');

    expect(env.store.warnings.stateOf(env.session.id)).toEqual([]);
  });
});
