import { describe, expect, it } from 'vitest';
import { MAX_TOOL_PARAMETERS_BYTES } from '@momonga/protocol';
import type { FunctionTool } from '@momonga/protocol';
import type { AnyTool } from '@momonga/tools';
import { offerFor } from '../../src/worker/tool-offer.ts';
import { TOKEN_SETTINGS_OFF } from './fake-settings.ts';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { mcpTool } from './mcp-tool-fixtures.ts';
import { textStep } from './scripts.ts';

const LOADER = 'LoadTools';
const RUN_TOOL = 'mcp__tools-a__run';

const toolsOf = (body: unknown): FunctionTool[] => (body as { tools?: FunctionTool[] }).tools ?? [];
const namesOf = (body: unknown): string[] => toolsOf(body).map((tool) => tool.name);

const envWithDeferral = async (deferral: boolean): Promise<Env> => {
  const env = await makeEnv();
  env.settings.toolsValue = { ...env.settings.toolsValue, deferral, conciseDescriptions: false };
  env.settings.contextValue = { ...TOKEN_SETTINGS_OFF };
  return env;
};

const firstBodyOf = async (env: Env, tools: () => AnyTool[]) => {
  env.gateway.script.push(textStep('Done.'));
  const run = await env.enqueue('Use the tools', { history: 'fresh' });
  await env.runOnce(env.worker('main', { toolList: tools }));
  expect(env.run(run.id).status).toBe('COMPLETED');
  return { run, body: env.ofType(run.id, 'model.requested')[0]?.body };
};

const definitionOf = (name: string, description = `${name} first line.\n${name} second line.`): FunctionTool => ({
  type: 'function',
  name,
  description,
  parameters: { type: 'object', properties: { query: { type: 'string', description: 'The query sent to the server.' } }, required: ['query'] },
  strict: false,
});

const loaderDefinition: FunctionTool = { type: 'function', name: LOADER, description: 'loader', parameters: { type: 'object' }, strict: false };

describe('tools.deferral: false turns MCP deferral off (10.4)', () => {
  it('offers the MCP tool in full with no LoadTools and pins no deferred set', async () => {
    const env = await envWithDeferral(false);
    const { run, body } = await firstBodyOf(env, () => [...env.toolbox.tools().filter((tool) => tool.name === 'Echo'), mcpTool('tools-a', 'run')]);

    expect(namesOf(body)).toEqual(['Echo', RUN_TOOL]);
    expect(toolsOf(body).find((tool) => tool.name === RUN_TOOL)?.description).toBe('Runs run on tools-a.\nSecond line with the long detail of run.');
    expect(env.ofType(run.id, 'run.started')[0]?.pins['token']).not.toHaveProperty('deferred');
  });
});

describe('the token pin keeps what main pins (10.4)', () => {
  it('pins the usage-rule deferred set only, without the MCP tools, in a fresh window', async () => {
    const env = await envWithDeferral(true);
    const { run } = await firstBodyOf(env, () => [...env.toolbox.tools().filter((tool) => tool.name === 'Echo'), mcpTool('tools-a', 'run')]);

    expect(env.ofType(run.id, 'run.started')[0]?.pins['token']).toMatchObject({ deferred: [] });
  });
});

describe('non-MCP tools keep the usage rule (10.4)', () => {
  it('offers every non-MCP tool in full in a first run while the usage window is not full', async () => {
    const env = await envWithDeferral(true);
    const work = ['Echo', 'Counter', 'Write'];
    const { body } = await firstBodyOf(env, () => env.toolbox.tools().filter((tool) => work.includes(tool.name)));

    expect(namesOf(body).toSorted()).toEqual(work.toSorted());
  });
});

describe('the catalog keeps its own exclusions for MCP tools (10.4)', () => {
  const toolSetOf = (tiers: Record<string, 'essential'>, companions: ReadonlyMap<string, string> = new Map()) => ({
    get: (name: string) => (name in tiers ? ({ name, tier: tiers[name] } as unknown as AnyTool) : undefined),
    companions,
  });

  it('keeps an essential MCP tool out of the catalog and offers it in full', () => {
    const offer = offerFor({
      toolSet: toolSetOf({ 'mcp__tools-a__core': 'essential' }),
      visible: [loaderDefinition, definitionOf(RUN_TOOL), definitionOf('mcp__tools-a__core')],
      deferred: [RUN_TOOL, 'mcp__tools-a__core'],
      loaded: [],
      keepCompanionsWithoutHost: false,
      required: new Set(),
    });

    expect(offer.catalog).toEqual([RUN_TOOL]);
    expect(offer.tools.map((tool) => tool.name)).toEqual([LOADER, 'mcp__tools-a__core']);
  });

  it('keeps a required MCP tool out of the catalog and offers it in full', () => {
    const offer = offerFor({
      toolSet: toolSetOf({}),
      visible: [loaderDefinition, definitionOf(RUN_TOOL), definitionOf('mcp__tools-a__must')],
      deferred: [RUN_TOOL, 'mcp__tools-a__must'],
      loaded: [],
      keepCompanionsWithoutHost: false,
      required: new Set(['mcp__tools-a__must']),
    });

    expect(offer.catalog).toEqual([RUN_TOOL]);
    expect(offer.tools.map((tool) => tool.name)).toEqual([LOADER, 'mcp__tools-a__must']);
  });

  it('keeps a companion MCP tool out of the catalog, offered once its host is loaded', () => {
    const visible = [loaderDefinition, definitionOf(RUN_TOOL), definitionOf('mcp__tools-a__status')];
    const input = {
      toolSet: toolSetOf({}, new Map([['mcp__tools-a__status', RUN_TOOL]])),
      visible,
      deferred: [RUN_TOOL, 'mcp__tools-a__status'],
      keepCompanionsWithoutHost: false,
      required: new Set<string>(),
    };

    expect(offerFor({ ...input, loaded: [] })).toMatchObject({ catalog: [RUN_TOOL] });
    expect(offerFor({ ...input, loaded: [] }).tools.map((tool) => tool.name)).toEqual([LOADER]);
    expect(offerFor({ ...input, loaded: [RUN_TOOL] }).tools.map((tool) => tool.name)).toEqual([LOADER, RUN_TOOL, 'mcp__tools-a__status']);
  });

  it('still catalogs an alwaysLoad MCP tool whose parameters are too large', () => {
    const huge: FunctionTool = {
      ...definitionOf('mcp__tools-b__huge'),
      parameters: { type: 'object', properties: { query: { type: 'string', description: 'word '.repeat(MAX_TOOL_PARAMETERS_BYTES) } } },
    };
    const offer = offerFor({
      toolSet: toolSetOf({}),
      visible: [loaderDefinition, huge],
      deferred: [],
      loaded: [],
      keepCompanionsWithoutHost: false,
      required: new Set(),
    });

    expect(offer.catalog).toEqual(['mcp__tools-b__huge']);
  });
});
