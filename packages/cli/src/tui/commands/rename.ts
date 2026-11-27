import { parseSessionNameInput } from '../../commands/sessions.ts';
import type { SlashCommand } from '../slash.ts';

export const renameCommand: SlashCommand = {
  name: 'rename',
  usage: '[name|--clear]',
  description: 'name this session, or clear its name with --clear',
  standalone: true,
  run: async (args, context) => {
    const { backend } = context;
    if (backend.renameSession === undefined) {
      context.info('session renaming is not available in this interface');
      return;
    }
    const trimmed = args.trim();
    if (trimmed === '') {
      const current = await backend.session();
      context.info(`session name: ${current.name ?? '(unnamed)'}`);
      return;
    }
    const clear = trimmed === '--clear';
    const next = parseSessionNameInput(clear ? '' : trimmed, clear);
    const updated = await backend.renameSession(next);
    context.info(updated.name === undefined || updated.name === null ? 'cleared session name' : `session named ${updated.name}`);
  },
};
