export type McpServerInstructions = { name: string; instructions: string | undefined };

export const MCP_INSTRUCTIONS_MAX_CODE_POINTS = 4096;

const HEADING = '# MCP Server Instructions\n\nThe following MCP servers have provided instructions for how to use their tools and resources:';
const CUT_MARKER = `(instructions cut at ${MCP_INSTRUCTIONS_MAX_CODE_POINTS} characters)`;

const cutInstructions = (text: string): string => {
  const codePoints = Array.from(text);
  if (codePoints.length <= MCP_INSTRUCTIONS_MAX_CODE_POINTS) return text;
  return `${codePoints.slice(0, MCP_INSTRUCTIONS_MAX_CODE_POINTS).join('')}\n${CUT_MARKER}`;
};

export const mcpInstructionsBlock = (servers: readonly McpServerInstructions[]): string | undefined => {
  const sections = servers.flatMap(({ name, instructions }) => (instructions === undefined || instructions === '' ? [] : [`## ${name}\n${cutInstructions(instructions)}`]));
  return sections.length === 0 ? undefined : [HEADING, ...sections].join('\n\n');
};
