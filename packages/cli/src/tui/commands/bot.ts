import type { SlashCommand, SlashContext } from '../slash.ts';
import { runShellCommand } from './shell-commands.ts';

export const botCommand: SlashCommand = {
  name: 'bot',
  usage: '[list | create | remove | pause | resume | run | routine | inbox | approve | deny] ...',
  description: 'manage named bots, routines, inbox items, and approval cards',
  standalone: true,
  needsSession: false,
  subcommands: [
    { name: 'list', description: 'show bots, routines, and inbox counts' },
    { name: 'create', description: 'create a named bot' },
    { name: 'remove', description: 'remove a named bot and its routines' },
    { name: 'pause', description: 'pause a bot or --all bots' },
    { name: 'resume', description: 'resume a bot or --all bots' },
    { name: 'run', description: 'trigger a manual run on a bot' },
    { name: 'routine', description: 'add, list, pause, resume, or remove bot routines' },
    { name: 'inbox', description: 'list Bot inbox items and approval cards' },
    { name: 'approve', description: 'approve a pending Bot approval card' },
    { name: 'deny', description: 'deny a pending Bot approval card' },
  ],
  run: async (args, context: SlashContext) => {
    await runShellCommand('bot', args.trim() === '' ? 'list' : args, context);
  },
};
