import type { SlashCommand, SlashSubcommand } from '../slash.ts';
import { noSubcommandRows } from './shell-commands.ts';

const TERMINAL_USAGE = '[close]';

const TERMINAL_SUBCOMMANDS: readonly SlashSubcommand[] = [{ name: 'close', description: "End this session's terminal" }];

export const terminalCommand: SlashCommand = {
  name: 'terminal',
  description: 'Open or focus the terminal pane',
  usage: TERMINAL_USAGE,
  standalone: true,
  subcommands: TERMINAL_SUBCOMMANDS,
  run: async (args, context) => {
    const [first] = args.split(/\s+/).filter((word) => word !== '');
    if (first === undefined) {
      context.pane.open();
      return;
    }
    if (first === 'close') {
      context.pane.close();
      return;
    }
    context.info(noSubcommandRows('terminal', TERMINAL_SUBCOMMANDS, TERMINAL_USAGE, first));
  },
};
