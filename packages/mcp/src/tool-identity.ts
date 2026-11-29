import { parseOutsideJson } from '@momonga/foundation';

export const mcpToolIdentity = (server: string, remoteToolName: string): string => JSON.stringify(['mcp', server, remoteToolName]);

export const remoteToolNameOf = (server: string, identity: string | undefined): string | undefined => {
  if (identity === undefined) return undefined;
  const parsed: unknown = parseOutsideJson(identity);
  return Array.isArray(parsed) && parsed.length === 3 && parsed[0] === 'mcp' && parsed[1] === server && typeof parsed[2] === 'string' ? parsed[2] : undefined;
};
