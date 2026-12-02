export type FileFact = { message: string; asked: boolean };

export type FileFactParts = {
  settings: readonly string[];
  mcp: readonly string[];
  pendingServers: readonly { name: string }[];
  skills: readonly string[];
  agents: readonly string[];
};

export const pendingApprovalLine = (name: string): string => `MCP server ${name} needs approval before it can run`;

export const fileFactsOf = ({ settings, mcp, pendingServers, skills, agents }: FileFactParts): FileFact[] => {
  const facts = [
    ...[...settings, ...mcp].map((message) => ({ message, asked: false })),
    ...pendingServers.map(({ name }) => ({ message: pendingApprovalLine(name), asked: true })),
    ...[...skills, ...agents].map((message) => ({ message, asked: false })),
  ];
  const seen = new Set<string>();
  return facts.filter(({ message }) => {
    if (seen.has(message)) return false;
    seen.add(message);
    return true;
  });
};
