import { describe, expect, it } from 'vitest';
import type { Tool } from '@modelcontextprotocol/client';
import { TEST_BUILTIN_TOOL_OFFER } from '@momonga/testkit';
import { createBuiltinTools } from '@momonga/tools';
import { createMcpToolSource } from '@momonga/mcp';
import type { McpServerConnection } from '@momonga/mcp';

const tools: Tool[] = [
  { name: 'look', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
  { name: 'erase', inputSchema: { type: 'object' }, annotations: { destructiveHint: true } },
  { name: 'change', inputSchema: { type: 'object' } },
];

const connection = {
  name: 'srv',
  protocolVersion: undefined,
  protocolEra: undefined,
  serverInfo: undefined,
  instructions: undefined,
  listTools: async () => tools,
  callTool: async () => ({ content: [{ type: 'text', text: 'done' }] }),
  releaseCheckpoint: async () => undefined,
  redact: (text: string) => text,
  diagnostics: () => ({}),
  close: async () => undefined,
} as unknown as McpServerConnection;

describe('an MCP tool has an effect on the workspace the product cannot classify', () => {
  it('is unclassified and stays a write with a readOnlyHint, with a destructiveHint and with no annotations', async () => {
    const listed = await createMcpToolSource({ server: 'srv', connection }).list();
    expect(listed.map((tool) => [tool.name, tool.sideEffect, (tool as { effectUnclassified?: unknown }).effectUnclassified])).toEqual([
      ['mcp__srv__look', 'write', true],
      ['mcp__srv__erase', 'write', true],
      ['mcp__srv__change', 'write', true],
    ]);
  });

  it('no built-in tool is unclassified', () => {
    const builtins = createBuiltinTools(TEST_BUILTIN_TOOL_OFFER);
    expect(builtins.length).toBeGreaterThan(0);
    expect(builtins.filter((tool) => 'effectUnclassified' in tool).map((tool) => tool.name)).toEqual([]);
  });
});
