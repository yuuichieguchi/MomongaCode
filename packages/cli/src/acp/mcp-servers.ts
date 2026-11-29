import { RequestError } from '@agentclientprotocol/sdk';
import type { McpServer } from '@agentclientprotocol/sdk';
import { USER_LAYER_SERVER_KEYS, assertSessionMcpServers, serverKeyOfLabel } from '@momonga/config';
import type { McpServerConfig } from '@momonga/config';

const INVALID_PARAMS = -32602;

const recordOf = (entries: readonly { readonly name: string; readonly value: string }[]): Record<string, string> =>
  Object.fromEntries(entries.map((entry) => [entry.name, entry.value]));

const userLayerKeysOf = (server: McpServer): Record<string, unknown> => {
  const given: Readonly<Record<string, unknown>> = server;
  return Object.fromEntries(USER_LAYER_SERVER_KEYS.filter((key) => given[key] !== undefined).map((key) => [key, given[key]]));
};

const configOf = (server: McpServer): Record<string, unknown> => {
  if ('command' in server) return { type: 'stdio', command: server.command, args: [...server.args], env: recordOf(server.env), ...userLayerKeysOf(server) };
  if (server.type === 'sse') {
    throw RequestError.invalidParams({ name: server.name }, `the MCP server ${server.name} uses the sse transport, which this agent does not support`);
  }
  return { type: 'http', url: server.url, headers: recordOf(server.headers), ...userLayerKeysOf(server) };
};

export const mcpServersOf = (servers: readonly McpServer[]): Record<string, McpServerConfig> => {
  const configs = new Map<string, Record<string, unknown>>();
  for (const server of servers) {
    const derived = serverKeyOfLabel(server.name, new Set(configs.keys()));
    if (derived.kind === 'refused') throw RequestError.invalidParams({ name: server.name }, derived.reason);
    configs.set(derived.key, configOf(server));
  }
  try {
    return assertSessionMcpServers(Object.fromEntries(configs));
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new RequestError(INVALID_PARAMS, error.message);
  }
};
