import { describe, expect, it, vi } from 'vitest';
import { createNodeSkillFileSystem } from '@momonga/skills';
import { createAgentsPort, createChildRuns } from '@momonga/runtime';
import type { AgentsPort } from '@momonga/runtime';
import { GENERAL_PURPOSE_AGENT } from '@momonga/agents';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { fakeViewsOf } from './fake-gateway.ts';
import { makeEnv, textOf } from './harness.ts';
import type { Env } from './harness.ts';
import { toolSetWith } from './mcp-tool-fixtures.ts';
import type { Server } from './mcp-tool-fixtures.ts';
import { callsStep, textStep } from './scripts.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const HEADER = '# MCP Server Instructions';
const BLOCK_A = [
  HEADER,
  '',
  'The following MCP servers have provided instructions for how to use their tools and resources:',
  '',
  '## tools-a',
  'Call run before list.',
].join('\n');

const systemContextOf = (env: Env, index: number): string => {
  const body = env.gateway.streams[index]?.body;
  const input = body?.input;
  const messages = (Array.isArray(input) ? input : []).filter((item) => item.type === 'message' && (item.role === 'developer' || item.role === 'system')).map(textOf);
  return [body?.instructions ?? '', ...messages].join('\n');
};

const systemPromptOf = (env: Env, index: number): string => {
  const input = env.gateway.streams[index]?.body.input;
  const messages = (Array.isArray(input) ? input : []).filter((item) => item.type === 'message' && (item.role === 'developer' || item.role === 'system')).map(textOf);
  const prompt = messages.find((text) => text.includes('You are the MomongaCode test agent'));
  if (prompt === undefined) throw new Error(`request ${index} carries no system prompt message`);
  return prompt;
};

const deferralOff = async (): Promise<Env> => {
  const env = await makeEnv();
  env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false };
  return env;
};

const rootRunOf = async (env: Env, servers: readonly Server[]) => {
  env.gateway.script.push(textStep('Done.'));
  const run = await env.enqueue('Use the tools', { history: 'fresh' });
  const echo = () => env.toolbox.tools().filter((tool) => tool.name === 'Echo');
  await env.runOnce(env.worker('main', { tools: { toolSet: toolSetWith(echo, servers) } }));
  expect(env.run(run.id).status).toBe('COMPLETED');
  return { run, context: systemContextOf(env, 0) };
};

const rootRun = async (env: Env, servers: readonly Server[]) => (await rootRunOf(env, servers)).context;

const agentsPortOf = (env: Env): AgentsPort =>
  createAgentsPort({
    home: env.home,
    fileSystem: createNodeSkillFileSystem(),
    settings: { trusted: async () => env.settings.trustedValue, approvedProjectAgents: async () => ({ has: () => true }) },
    runs: createChildRuns({ store: env.store, listing: async () => ({ models: [], views: fakeViewsOf(['fm']) }) }),
  });

describe('the instructions of the listed servers reach the system context of a root run (10.3)', () => {
  it('adds the instructions block of a server whose tools were listed', async () => {
    const env = await deferralOff();
    const context = await rootRun(env, [{ name: 'tools-a', instructions: 'Call run before list.', tools: ['run', 'list'] }]);

    expect(context).toContain(BLOCK_A);
  });

  it('adds one section per server with instructions and none for a server without', async () => {
    const env = await deferralOff();
    const context = await rootRun(env, [
      { name: 'tools-a', instructions: 'Call run before list.', tools: ['run'] },
      { name: 'tools-b', instructions: undefined, tools: ['fetch'] },
      { name: 'tools-c', instructions: 'Prefer search.', tools: ['search'] },
    ]);

    expect(context).toContain(`${BLOCK_A}\n\n## tools-c\nPrefer search.`);
    expect(context).not.toContain('## tools-b');
  });

  it('adds nothing when no listed server has instructions', async () => {
    const env = await deferralOff();
    const context = await rootRun(env, [{ name: 'tools-b', instructions: undefined, tools: ['fetch'] }]);

    expect(context).not.toContain(HEADER);
  });

  it('adds nothing when no server is listed', async () => {
    const env = await deferralOff();
    const context = await rootRun(env, []);

    expect(context).not.toContain(HEADER);
  });
});

describe('where the instructions go and what counts as listed (10.3)', () => {
  it('appends the block after a blank line to the system prompt of the claim', async () => {
    const env = await deferralOff();
    await rootRun(env, [{ name: 'tools-a', instructions: 'Call run before list.', tools: ['run'] }]);
    const context = systemPromptOf(env, 0);

    expect(context).toContain(`\n\n${BLOCK_A}`);

    expect(context.indexOf('You are the MomongaCode test agent')).toBeGreaterThanOrEqual(0);
    expect(context.indexOf(BLOCK_A)).toBeGreaterThan(context.indexOf('You are the MomongaCode test agent'));
  });

  it('adds the block of a server whose every tool is deferred', async () => {
    const env = await makeEnv();
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: true };
    const context = await rootRun(env, [{ name: 'tools-a', instructions: 'Call run before list.', tools: ['run'] }]);

    expect(context).toContain(BLOCK_A);
  });

  it('adds nothing for a server that listed no tool', async () => {
    const env = await deferralOff();
    const context = await rootRun(env, [
      { name: 'tools-a', instructions: 'Call run before list.', tools: ['run'] },
      { name: 'tools-d', instructions: 'Never shown.', tools: [] },
    ]);

    expect(context).toContain(BLOCK_A);
    expect(context).not.toContain('## tools-d');
  });
});

describe('the instructions of the listed servers reach the system context of a child run (10.3)', () => {
  it('adds the instructions block to the first request of the child', async () => {
    const env = await deferralOff();
    const servers: Server[] = [{ name: 'tools-a', instructions: 'Call run before list.', tools: ['run'] }];
    const worker = env.worker('w1', { agents: agentsPortOf(env), tools: { toolSet: toolSetWith(() => env.toolbox.tools(), servers) } });
    const parent = await env.enqueue('Find where the parser lives');
    env.gateway.script.push(
      callsStep([{ callId: 'call-gp', name: 'Agent', args: { description: 'find the parser', prompt: 'Find the parser', subagent_type: 'general-purpose' } }]),
      textStep('the parser is in src/parse.ts'),
      textStep('done'),
    );

    await env.runOnce(worker);
    const [child] = env.store.listChildRuns(parent.id);
    if (child === undefined) throw new Error('the parent did not create a child run');
    await env.runOnce(worker);
    expect(env.run(child.id).status).toBe('COMPLETED');

    expect(systemContextOf(env, 1)).toContain(BLOCK_A);
  });

  it('appends the block after a blank line to the system prompt of the claim, after the agent prompt', async () => {
    const env = await deferralOff();
    const servers: Server[] = [{ name: 'tools-a', instructions: 'Call run before list.', tools: ['run'] }];
    const worker = env.worker('w1', { agents: agentsPortOf(env), tools: { toolSet: toolSetWith(() => env.toolbox.tools(), servers) } });
    const parent = await env.enqueue('Find where the parser lives');
    env.gateway.script.push(
      callsStep([{ callId: 'call-gp', name: 'Agent', args: { description: 'find the parser', prompt: 'Find the parser', subagent_type: 'general-purpose' } }]),
      textStep('the parser is in src/parse.ts'),
      textStep('done'),
    );

    await env.runOnce(worker);
    await env.runOnce(worker);
    const systemPrompt = systemPromptOf(env, 1);

    expect(systemPrompt).toContain(GENERAL_PURPOSE_AGENT.prompt);
    expect(systemPrompt).toContain(`\n\n${BLOCK_A}`);
    expect(systemPrompt.indexOf(`\n\n${BLOCK_A}`)).toBeGreaterThan(systemPrompt.indexOf(GENERAL_PURPOSE_AGENT.prompt));
  });
});
