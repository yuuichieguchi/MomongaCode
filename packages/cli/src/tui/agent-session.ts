import { agentChoicesOf, agentModeOf } from '@momonga/protocol';
import type { AgentChoice, AgentChoices, AgentCommand, AgentSessionView } from '@momonga/protocol';
import { contextPercentOf } from './screen/context-percent.ts';
import type { SlashCommand } from './slash.ts';

export type AgentKind = 'mode' | 'effort';

const CATEGORY = { mode: 'mode', effort: 'thought_level' } as const;

const PLURAL = { mode: 'modes', effort: 'thinking levels' } as const;

export const agentChoicesNotKnownText = (kind: AgentKind, display: string): string => `the ${PLURAL[kind]} of ${display} are not known yet, so none can be chosen; try again when the agent has reported them`;

export const unknownAgentChoiceText = (kind: AgentKind, word: string, display: string, available: readonly string[]): string => `unknown ${kind} ${word} for ${display}; available: ${available.join(', ')}`;

export const agentChoicesOfKind = (view: AgentSessionView | undefined, kind: AgentKind): AgentChoices | undefined => (view === undefined ? undefined : agentChoicesOf(view, CATEGORY[kind]));

export const agentCurrentOf = (view: AgentSessionView | undefined, kind: AgentKind): string | undefined => {
  if (view === undefined) return undefined;
  return kind === 'mode' ? agentModeOf(view) : agentChoicesOf(view, 'thought_level')?.current;
};

export const agentChoiceNamed = (choices: AgentChoices, word: string): AgentChoice | undefined => choices.options.find((choice) => choice.value === word || choice.name === word);

export const agentChoiceLabel = (choice: AgentChoice): string => (choice.description === undefined ? choice.name : `${choice.name}  ${choice.description}`);

export const nextAgentMode = (view: AgentSessionView | undefined): string | undefined => {
  const choices = agentChoicesOfKind(view, 'mode');
  if (choices === undefined) return undefined;
  const at = choices.options.findIndex((choice) => choice.value === agentCurrentOf(view, 'mode'));
  return (choices.options[(at + 1) % choices.options.length] as AgentChoice).value;
};

export const agentPillText = (view: AgentSessionView): string | undefined => {
  const current = agentCurrentOf(view, 'mode');
  if (current === undefined) return undefined;
  return agentChoicesOfKind(view, 'mode')?.options.find((choice) => choice.value === current)?.name ?? current;
};

export const agentContextPercent = (view: AgentSessionView | undefined): number | undefined => (view?.usage === undefined || view.usage.size === 0 ? undefined : contextPercentOf(view.usage.used, view.usage.size));

export const AGENT_COMMAND_CLASH_NOTE = 'commands of the agent shadowed by a command of MomongaCode and reachable only by typing them in a message to the agent:';

export type AgentCommands = { readonly commands: readonly SlashCommand[]; readonly shadowed: readonly string[] };

export const agentSlashCommands = (view: AgentSessionView | undefined, taken: ReadonlySet<string>): AgentCommands => {
  const commands: SlashCommand[] = [];
  const shadowed: string[] = [];
  for (const command of view?.commands ?? ([] as AgentCommand[])) {
    if (taken.has(command.name)) {
      if (command.name !== 'compact') shadowed.push(command.name);
      continue;
    }
    commands.push({
      name: command.name,
      ...(command.input === undefined ? {} : { usage: command.input.hint }),
      description: command.description,
      run: async (args, context) => {
        await context.startRun(args === '' ? `/${command.name}` : `/${command.name} ${args}`);
      },
    });
  }
  return { commands, shadowed };
};

export const agentAdaptedCommands = (commands: readonly SlashCommand[], view: AgentSessionView | undefined): readonly SlashCommand[] => {
  if (view === undefined) return commands;
  const modes = agentChoicesOfKind(view, 'mode');
  const efforts = agentChoicesOfKind(view, 'effort');
  return commands.map((command) => {
    if (command.name === 'mode') {
      return { ...command, subcommands: (modes?.options ?? []).map((option) => ({ name: option.value, description: option.description ?? option.name })) };
    }
    if (command.name === 'effort') {
      return {
        ...command,
        subcommands: [
          ...(efforts?.options ?? []).map((option) => ({ name: option.value, description: option.description ?? `set the reasoning effort to ${option.name}` })),
          { name: 'reset', description: 'remove the saved reasoning effort' },
        ],
      };
    }
    return command;
  });
};
