import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeEnv } from './harness.ts';
import { mcpTool } from './mcp-tool-fixtures.ts';
import { callsStep, textStep } from './scripts.ts';

describe('the worker records tool.unclassified right after the tool.call of a tool whose effect is unclassified', () => {
  it('appends it for the MCP tool only, not for a built-in or an unknown tool, and leaves tool.call without the field', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false };
    env.gateway.script.push(
      callsStep([
        { callId: 'call_m', name: 'mcp__srv__look', args: { query: 'q' } },
        { callId: 'call_w', name: 'Write', args: { file_path: path.join(env.project, 'out.txt'), content: 'x' } },
        { callId: 'call_u', name: 'NoSuchTool', args: {} },
      ]),
      textStep('Done.'),
    );
    const run = await env.enqueue('Do the three');

    await env.runOnce(env.worker('worker-1', { toolList: () => [...env.toolbox.tools(), mcpTool('srv', 'look', { kind: 'other', sideEffect: 'write', effectUnclassified: true })] }));

    const events = env.events(run.id) as unknown as { type: string; seq: number; callId?: string; name?: string }[];
    const callIdOf = (name: string): string | undefined => events.find((event) => event.type === 'tool.call' && event.name === name)?.callId;
    const look = callIdOf('mcp__srv__look');
    expect([look, callIdOf('Write'), callIdOf('NoSuchTool')].every((id) => typeof id === 'string')).toBe(true);
    const lookCall = events.findIndex((event) => event.type === 'tool.call' && event.callId === look);
    expect(events[lookCall + 1]).toMatchObject({ type: 'tool.unclassified', callId: look, seq: (events[lookCall]?.seq ?? 0) + 1 });
    expect(events.filter((event) => event.type === 'tool.unclassified').map((event) => event.callId)).toEqual([look]);
    expect(events.filter((event) => event.type === 'tool.call' && 'effectUnclassified' in event)).toEqual([]);
  });
});
