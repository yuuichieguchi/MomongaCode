import type { AvailableCommand } from '@agentclientprotocol/sdk';
import type { AgentCommand, SkillView } from '@momonga/protocol';

export const availableCommandsOf = (skills: readonly SkillView[], agentCommands: readonly AgentCommand[] = []): AvailableCommand[] => {
  const own = skills.map((skill): AvailableCommand => ({ name: skill.name, description: skill.description }));
  const taken = new Set(own.map((command) => command.name));
  const agent = agentCommands.filter((command) => !taken.has(command.name)).map((command): AvailableCommand => ({ name: command.name, description: command.description, ...(command.input === undefined ? {} : { input: { hint: command.input.hint } }) }));
  return [...own, ...agent];
};
