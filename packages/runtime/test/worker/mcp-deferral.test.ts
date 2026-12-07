import { describe, expect, it, vi } from 'vitest';
import { createNodeSkillFileSystem } from '@momonga/skills';
import { createAgentsPort, createChildRuns } from '@momonga/runtime';
import type { AgentsPort } from '@momonga/runtime';
import type { FunctionTool } from '@momonga/protocol';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { TOOL_USAGE_WINDOW_RUNS } from '@momonga/memory';
import type { AnyTool } from '@momonga/tools';
import { TOKEN_SETTINGS_OFF } from './fake-settings.ts';
import { fakeViewsOf } from './fake-gateway.ts';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { mcpTool } from './mcp-tool-fixtures.ts';
import { callsStep, textStep } from './scripts.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const LOADER = 'LoadTools';
const RUN_TOOL = 'mcp__tools-a__run';
const LIST_TOOL = 'mcp__tools-a__list';
const PINNED_TOOL = 'mcp__tools-b__fetch';

const toolsOf = (body: unknown): FunctionTool[] => (body as { tools?: FunctionTool[] }).tools ?? [];
const namesOf = (body: unknown): string[] => toolsOf(body).map((tool) => tool.name);
const loaderOf = (body: unknown): FunctionTool | undefined => toolsOf(body).find((tool) => tool.name === LOADER);
const enumOf = (body: unknown): unknown =>
  (loaderOf(body)?.parameters as { properties?: { names?: { items?: { enum?: unknown } } } } | undefined)?.properties?.names?.items?.enum;

const deferralOnEnv = async (): Promise<Env> => {
  const env = await makeEnv();
  env.settings.toolsValue = { ...env.settings.toolsValue, deferral: true, conciseDescriptions: false };
  env.settings.contextValue = { ...TOKEN_SETTINGS_OFF };
  return env;
};

const withEcho = (env: Env, extra: readonly AnyTool[]) => (): AnyTool[] => [...env.toolbox.tools().filter((tool) => tool.name === 'Echo'), ...extra];

const firstRequestOf = async (env: Env, extra: readonly AnyTool[]) => {
  env.gateway.script.push(textStep('Done.'));
  const run = await env.enqueue('Use the tools', { history: 'fresh' });
  await env.runOnce(env.worker('main', { toolList: withEcho(env, extra) }));
  expect(env.run(run.id).status).toBe('COMPLETED');
  return { run, body: env.ofType(run.id, 'model.requested')[0]?.body };
};

const agentsPortOf = (env: Env): AgentsPort =>
  createAgentsPort({
    home: env.home,
    fileSystem: createNodeSkillFileSystem(),
    settings: { trusted: async () => env.settings.trustedValue, approvedProjectAgents: async () => ({ has: () => true }) },
    runs: createChildRuns({ store: env.store, listing: async () => ({ models: [], views: fakeViewsOf(['fm']) }) }),
  });

describe('MCP tools are deferred from the first run of a root run (10.4)', () => {
  it('withholds every MCP tool and lists it in the LoadTools catalog with its name and first description line', async () => {
    const env = await deferralOnEnv();
    const { body } = await firstRequestOf(env, [mcpTool('tools-a', 'run'), mcpTool('tools-a', 'list')]);

    expect(namesOf(body)).toEqual(['Echo', LOADER]);
    expect(enumOf(body)).toEqual([LIST_TOOL, RUN_TOOL]);
    const lines = (loaderOf(body)?.description ?? '').split('\n');
    expect(lines).toContain(`${RUN_TOOL}: Runs run on tools-a.`);
    expect(lines).toContain(`${LIST_TOOL}: Runs list on tools-a.`);
    expect(lines.some((line) => line.includes('Second line'))).toBe(false);
  });

  it('offers in full the tools of a server marked alwaysLoad, and defers the others', async () => {
    const env = await deferralOnEnv();
    const { body } = await firstRequestOf(env, [mcpTool('tools-a', 'run'), mcpTool('tools-b', 'fetch', { alwaysLoad: true })]);

    expect(namesOf(body)).toEqual(['Echo', LOADER, PINNED_TOOL]);
    expect(enumOf(body)).toEqual([RUN_TOOL]);
    expect(toolsOf(body).find((tool) => tool.name === PINNED_TOOL)?.description).toBe('Runs fetch on tools-b.\nSecond line with the long detail of fetch.');
  });

  it('offers every MCP tool in full when every server is marked alwaysLoad', async () => {
    const env = await deferralOnEnv();
    const { body } = await firstRequestOf(env, [mcpTool('tools-b', 'fetch', { alwaysLoad: true })]);

    expect(namesOf(body)).toEqual(['Echo', PINNED_TOOL]);
  });
});

describe('alwaysLoad exempts a server from the usage rule (10.4)', () => {
  it('keeps offering in full an alwaysLoad tool that no run of a full usage window called', async () => {
    const env = await deferralOnEnv();
    const pinned = mcpTool('tools-b', 'fetch', { alwaysLoad: true });
    const worker = env.worker('warm', { toolList: withEcho(env, [pinned]) });
    for (let index = 0; index < TOOL_USAGE_WINDOW_RUNS; index += 1) {
      env.gateway.script.push(callsStep([{ callId: `warm-${index}`, name: 'Echo', args: { value: 'x' } }]), textStep('Done.'));
      const warm = await env.enqueue(`warm ${index}`, { history: 'fresh' });
      await env.runOnce(worker);
      expect(env.run(warm.id).status).toBe('COMPLETED');
    }
    const { body } = await firstRequestOf(env, [pinned]);

    expect(namesOf(body)).toContain(PINNED_TOOL);
    expect(enumOf(body) ?? []).not.toContain(PINNED_TOOL);
  });
});

describe('MCP tools are deferred from the first run of a child run (10.4)', () => {
  it('withholds the MCP tool from the first request of the child and lists it in the catalog', async () => {
    const env = await deferralOnEnv();
    const worker = env.worker('w1', { agents: agentsPortOf(env), toolList: () => [...env.toolbox.tools(), mcpTool('tools-a', 'run')] });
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

    const childBody = env.ofType(child.id, 'model.requested')[0]?.body;
    expect(namesOf(childBody)).not.toContain(RUN_TOOL);
    expect(enumOf(childBody)).toEqual([RUN_TOOL]);
    expect((loaderOf(childBody)?.description ?? '').split('\n')).toContain(`${RUN_TOOL}: Runs run on tools-a.`);
  });
});
