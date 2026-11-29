import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeEnv } from './harness.ts';
import { toolSetWith } from './mcp-tool-fixtures.ts';
import type { Server } from './mcp-tool-fixtures.ts';
import { callsStep, textStep } from './scripts.ts';

describe('a server gone at a later claim does not fail the run (10.3)', () => {
  it('gives the tools_changed notice once and completes the run', async () => {
    const env = await makeEnv();
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false };
    let servers: readonly Server[] = [{ name: 'tools-a', instructions: 'Call run before list.', tools: ['run'] }];
    const current = async (runId: string, options: { only?: readonly string[] }) => toolSetWith(() => env.toolbox.tools(), servers)(runId, options);
    env.gateway.script.push(callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: path.join(env.project, 'out.txt'), content: 'one' } }]));
    const run = await env.enqueue('Write a file');
    await env.runOnce(env.worker('worker-1', { tools: { toolSet: current } }));
    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    servers = [];
    await env.resolveApproval(run.id, 'allow_once');
    env.gateway.script.push(textStep('Written.'));
    await env.runOnce(env.worker('worker-2', { tools: { toolSet: current } }));

    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.ofType(run.id, 'notice').filter((notice) => notice.code === 'tools_changed')).toHaveLength(1);
  });
});
