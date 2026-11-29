import { describe, expect, it } from 'vitest';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { toolSetWith } from './mcp-tool-fixtures.ts';
import type { Server } from './mcp-tool-fixtures.ts';
import { textStep } from './scripts.ts';

const digestOf = async (env: Env, servers: readonly Server[]): Promise<unknown> => {
  env.gateway.script.push(textStep('Done.'));
  const run = await env.enqueue('Use the tools', { history: 'fresh' });
  const echo = () => env.toolbox.tools().filter((tool) => tool.name === 'Echo');
  await env.runOnce(env.worker('main', { tools: { toolSet: toolSetWith(echo, servers) } }));
  expect(env.run(run.id).status).toBe('COMPLETED');
  return env.ofType(run.id, 'run.started')[0]?.pins['systemPromptDigest'];
};

describe('the pinned system prompt leaves the server instructions out (10.3)', () => {
  it('pins the same system prompt digest with and without server instructions', async () => {
    const env = await makeEnv();
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false };
    const without = await digestOf(env, [{ name: 'tools-a', instructions: undefined, tools: ['run'] }]);
    const withInstructions = await digestOf(env, [{ name: 'tools-a', instructions: 'Call run before list.', tools: ['run'] }]);

    expect(typeof without).toBe('string');
    expect(withInstructions).toBe(without);
  });
});
