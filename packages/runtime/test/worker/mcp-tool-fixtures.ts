import { createToolRegistry, defineTool } from '@momonga/tools';
import type { AnyTool, ToolSourceListing } from '@momonga/tools';

export const mcpTool = (server: string, toolPart: string, extra: Record<string, unknown> = {}): AnyTool =>
  defineTool<Record<string, unknown>>({
    name: `mcp__${server}__${toolPart}`,
    description: `Runs ${toolPart} on ${server}.\nSecond line with the long detail of ${toolPart}.`,
    kind: 'read',
    sideEffect: 'read_only',
    server,
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'The query sent to the server.' } },
      required: ['query'],
      additionalProperties: false,
    },
    timeoutMs: 1_000,
    title: () => toolPart,
    subject: () => ({ kind: 'none', tool: `mcp__${server}__${toolPart}` }),
    execute: async () => ({ status: 'completed', output: toolPart }),
    ...extra,
  });

export type Server = { name: string; instructions: string | undefined; tools: readonly string[] };

const sourceOf = (server: Server) => {
  const listing = (): ToolSourceListing & { serverInstructions: { name: string; instructions: string | undefined } } => ({
    tools: server.tools.map((tool) => mcpTool(server.name, tool)),
    notices: [],
    serverInstructions: { name: server.name, instructions: server.instructions },
  });
  return { id: `mcp__${server.name}`, list: async () => listing().tools, listWithNotices: async () => listing() };
};

export const toolSetWith = (base: () => AnyTool[], servers: readonly Server[]) => async (_runId: string, options: { additionalTools?: readonly AnyTool[]; only?: readonly string[] }) => {
  const registry = createToolRegistry();
  for (const tool of [...base(), ...(options.additionalTools ?? [])]) registry.register(tool);
  for (const server of servers) registry.addSource(sourceOf(server));
  return registry.snapshot(options.only === undefined ? {} : { only: options.only });
};
