export const mcpLoginCommand = (server: string): string => `momonga mcp login ${server}`;

export const mcpAuthorizationNotice = (server: string): string => `MCP server ${server} needs authorization; run: ${mcpLoginCommand(server)}`;

export const headersHelperLoginText = (server: string): string => `${server} authenticates with its headersHelper; there is nothing to sign in to.`;

export const readOnlyServerText = (server: string, file: string): string => `${server} comes from ${file}. To change or remove it, edit or delete that file.`;
