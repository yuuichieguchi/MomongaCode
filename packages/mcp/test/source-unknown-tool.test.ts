import { describe, expect, it } from 'vitest';
import type { CallToolResult, Tool } from '@modelcontextprotocol/client';
import { createMcpToolSource } from '@momonga/mcp';
import type { McpServerConnection, McpToolSource } from '@momonga/mcp';
import { ToolExecutionError, TransientToolError } from '@momonga/tools';
import type { AnyTool } from '@momonga/tools';

const SERVER = 'host';
const REMOTE_NAME = 'files.read now';
const MASKED_WORD = 'hiddenword';
const MASKED_REMOTE_NAME = `${MASKED_WORD}.read`;
const MASK = '[MASKED]';

type Recorded = { listed: number; called: number };

const fakeConnection = (tools: Tool[], redact: (text: string) => string = (text) => text): McpServerConnection & { recorded: Recorded } => {
  const recorded: Recorded = { listed: 0, called: 0 };
  return {
    recorded,
    name: SERVER,
    transportKind: 'stdio',
    protocolVersion: undefined,
    protocolEra: undefined,
    serverInfo: undefined,
    instructions: undefined,
    listTools: async () => {
      recorded.listed += 1;
      return tools;
    },
    callTool: async (): Promise<CallToolResult> => {
      recorded.called += 1;
      return { content: [{ type: 'text', text: 'called' }] };
    },
    releaseCheckpoint: async () => undefined,
    cancelOutcome: () => undefined,
    redact,
    diagnostics: () => ({ server: SERVER, state: 'connected', pgid: undefined, protocolVersion: undefined, lastError: null, stderrTail: '', exit: null }),
    close: async () => undefined,
  };
};

const toolNamed = (name: string): Tool => ({ name, inputSchema: { type: 'object', properties: {} } });

const listedOne = async (connection: McpServerConnection): Promise<{ source: McpToolSource; listed: AnyTool }> => {
  const source: McpToolSource = createMcpToolSource({ server: SERVER, connection });
  const [listed] = await source.list();
  if (listed === undefined) throw new Error('the fake server lists one tool');
  return { source, listed };
};

describe('McpToolSource.unknownTool gives the error main gives for a tool the server no longer lists', () => {
  it('names the server and the remote name of the listed tool, not the name the model sees', async () => {
    const { source, listed } = await listedOne(fakeConnection([toolNamed(REMOTE_NAME)]));
    expect(listed.name).not.toBe(`mcp__${SERVER}__${REMOTE_NAME}`);
    expect(source.unknownTool(listed).message).toBe('MCP server "host" failed: MCP server "host" does not list a tool named "files.read now"');
  });

  it('passes the message through the connection redaction', async () => {
    const redact = (text: string): string => text.split(MASKED_WORD).join(MASK);
    const { source, listed } = await listedOne(fakeConnection([toolNamed(MASKED_REMOTE_NAME)], redact));
    expect(source.unknownTool(listed).message).toBe('MCP server "host" failed: MCP server "host" does not list a tool named "[MASKED].read"');
  });

  it('is a ToolExecutionError and not a TransientToolError', async () => {
    const { source, listed } = await listedOne(fakeConnection([toolNamed(REMOTE_NAME)]));
    const error = source.unknownTool(listed);
    expect(error).toBeInstanceOf(ToolExecutionError);
    expect(error).not.toBeInstanceOf(TransientToolError);
  });

  it('sends no tools/call and no further tools/list to the server', async () => {
    const connection = fakeConnection([toolNamed(REMOTE_NAME)]);
    const { source, listed } = await listedOne(connection);
    expect(connection.recorded).toEqual({ listed: 1, called: 0 });
    source.unknownTool(listed);
    await Promise.resolve();
    expect(connection.recorded).toEqual({ listed: 1, called: 0 });
  });
});
