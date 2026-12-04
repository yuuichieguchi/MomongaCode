import { switchAgentMode } from '../slash.ts';
import type { SlashCommand } from '../slash.ts';

export const planCommand: SlashCommand = {
  name: 'plan',
  usage: '[request]',
  description: 'switch to plan mode, or send a request in plan mode',
  standalone: true,
  run: async (args, context) => {
    const request = args.trim();
    if (request !== '' && context.refusedWhileRunning()) return;
    if (context.agent !== undefined) {
      if (!(await switchAgentMode('plan', context.agent, context))) return;
    } else {
      await context.setMode('plan');
    }
    if (request !== '') await context.startRun(request);
  },
};
