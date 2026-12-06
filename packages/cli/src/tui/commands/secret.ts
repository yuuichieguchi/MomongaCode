import { secretNameProblem } from '../../commands/secret.ts';
import { commandWords } from '../command-words.ts';
import type { SlashCommand, SlashSubcommand } from '../slash.ts';
import { noSubcommandRows } from './shell-commands.ts';

const SECRET_USAGE = 'set <name>';

const SECRET_SUBCOMMANDS: readonly SlashSubcommand[] = [
  { name: 'set', usage: '<name>', description: 'store a secret in the platform secret store' },
];

const EMPTY_SECRET_PROBLEM = 'a secret value must not be empty';

export const secretCommand: SlashCommand = {
  name: 'secret',
  usage: SECRET_USAGE,
  description: 'store a secret in the platform secret store',
  needsSession: false,
  subcommands: SECRET_SUBCOMMANDS,
  run: async (args, context) => {
    const parsed = commandWords(args);
    if (parsed.kind === 'refused') {
      context.info(`/secret was not run: ${parsed.reason}`);
      return;
    }
    const [subcommand, ...rest] = parsed.words;
    if (subcommand === undefined) {
      context.info(['/secret has these subcommands:', '  /secret set  store a secret in the platform secret store', `usage: /secret ${SECRET_USAGE}`].join('\n'));
      return;
    }
    if (subcommand !== 'set') {
      context.info(noSubcommandRows('secret', SECRET_SUBCOMMANDS, SECRET_USAGE, subcommand));
      return;
    }
    const [name, extra] = rest;
    if (name === undefined || extra !== undefined || name.startsWith('-')) {
      context.info(`usage: /secret ${SECRET_USAGE}`);
      return;
    }
    const nameProblem = secretNameProblem(name);
    if (nameProblem !== undefined) {
      context.info(nameProblem);
      return;
    }
    const value = await context.overlays.promptText({
      title: `Value for secret ${name}`,
      hidden: true,
      validate: (text) => (text === '' ? EMPTY_SECRET_PROBLEM : undefined),
    });
    if (value === undefined) return;
    const confirmed = await context.overlays.promptText({
      title: 'Enter it again to confirm',
      hidden: true,
      validate: (text) => (text === '' ? EMPTY_SECRET_PROBLEM : undefined),
    });
    if (confirmed === undefined) return;
    if (confirmed !== value) {
      context.info('the two entries differ; nothing was stored');
      return;
    }
    await context.wait('saving the secret', (signal) => context.backend.storeSecret(name, value, signal));
    context.info(`stored secret ${name}`);
  },
};
