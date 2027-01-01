import type { SlashCommand, SlashContext } from '../slash.ts';
import { runShellCommand } from './shell-commands.ts';

export const factoryCommand: SlashCommand = {
  name: 'factory',
  usage: '[status | list | add | mistake | dispatch | approve | reject | pause | resume | config] ...',
  description: 'operate MomongaFactory (Build + Improve dual-lane software factory)',
  standalone: true,
  needsSession: false,
  subcommands: [
    { name: 'status', description: 'show Factory KPIs, team grid, and queue' },
    { name: 'list', description: 'list Factory items filtered by lane, stage, or bot' },
    { name: 'add', description: 'add a Build code item' },
    { name: 'mistake', description: 'record an Improve mistake item' },
    { name: 'dispatch', description: 'dispatch a queued item to a bot' },
    { name: 'approve', description: 'approve an item or --all verified items' },
    { name: 'reject', description: 'reject an item (or --requeue)' },
    { name: 'pause', description: 'pause Factory auto-dispatch' },
    { name: 'resume', description: 'resume Factory auto-dispatch' },
    { name: 'config', description: 'update Factory auto-dispatch or concurrency' },
  ],
  run: async (args, context: SlashContext) => {
    await runShellCommand('factory', args.trim() === '' ? 'status' : args, context);
  },
};
