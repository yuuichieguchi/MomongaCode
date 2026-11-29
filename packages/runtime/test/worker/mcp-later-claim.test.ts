import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FunctionTool } from '@momonga/protocol';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { toolSetWith } from './mcp-tool-fixtures.ts';
import type { Server } from './mcp-tool-fixtures.ts';
import { callsStep, textStep } from './scripts.ts';

const RUN_TOOL = 'mcp__tools-a__run';

const toolsOf = (body: unknown): FunctionTool[] => (body as { tools?: FunctionTool[] }).tools ?? [];
const enumOf = (body: unknown): unknown =>
  (toolsOf(body).find((tool) => tool.name === 'LoadTools')?.parameters as { properties?: { names?: { items?: { enum?: unknown } } } } | undefined)?.properties?.names?.items?.enum;

const twoClaims = async (env: Env, first: readonly Server[], second: readonly Server[]) => {
  let servers = first;
  const current = async (runId: string, options: { only?: readonly string[] }) => toolSetWith(() => env.toolbox.tools(), servers)(runId, options);
  env.gateway.script.push(callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: path.join(env.project, 'out.txt'), content: 'one' } }]));
  const run = await env.enqueue('Write a file');
  await env.runOnce(env.worker('worker-1', { tools: { toolSet: current } }));
  expect(env.run(run.id).status).toBe('WAITING_HUMAN');
  servers = second;
  await env.resolveApproval(run.id, 'allow_once');
  env.gateway.script.push(textStep('Written.'));
  await env.runOnce(env.worker('worker-2', { tools: { toolSet: current } }));
  return run;
};

describe('the server instructions are part of the tool set digest (10.3)', () => {
  it('gives the tools_changed notice and completes the run when only a server instructions changed between two claims', async () => {
    const env = await makeEnv();
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false };
    const run = await twoClaims(
      env,
      [{ name: 'tools-a', instructions: 'Call run before list.', tools: ['run'] }],
      [{ name: 'tools-a', instructions: 'Call list before run.', tools: ['run'] }],
    );

    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.ofType(run.id, 'notice').filter((notice) => notice.code === 'tools_changed')).toHaveLength(1);
  });
});

describe('a later claim of a run decides deferral from its own tools (10.4)', () => {
  it('defers the tools of a server first reached at the later claim', async () => {
    const env = await makeEnv();
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: true };
    await twoClaims(env, [], [{ name: 'tools-a', instructions: undefined, tools: ['run'] }]);

    const later = env.gateway.streams.at(-1)?.body;
    expect(toolsOf(later).map((tool) => tool.name)).not.toContain(RUN_TOOL);
    expect(enumOf(later)).toEqual([RUN_TOOL]);
  });
});
