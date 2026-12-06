import { describeFailure } from '../../failure.ts';
import type { SlashCommand } from '../slash.ts';

export const DELEGATE_USAGE = 'usage: /delegate [--worktree[=<name>]] <mandate name> <prompt>   (mandates are declared in /config, under Budget and delegation)';

export const delegateCommand: SlashCommand = {
  name: 'delegate',
  usage: '[--worktree[=<name>]] <mandate> <prompt>',
  description: 'hand work over under a mandate of your settings, optionally creating an isolated git worktree first: only what it allows runs, what it asks for is held for your approval while other work goes on, and its budget bounds the run',
  run: async (args, context) => {
    if (context.refusedWithoutOwnModel?.() === true) return;
    if (context.refusedWhileRunning()) return;
    const rawWords = args.trim().split(/\s+/).filter((word) => word !== '');
    let useWorktree = false;
    let worktreeSlug: string | undefined;
    const rest: string[] = [];
    for (const word of rawWords) {
      if (word === '--worktree') {
        useWorktree = true;
      } else if (word.startsWith('--worktree=')) {
        useWorktree = true;
        worktreeSlug = word.slice('--worktree='.length).trim();
      } else {
        rest.push(word);
      }
    }
    const [name = '', ...promptWords] = rest;
    const promptText = promptWords.join(' ');
    if (name === '' || promptText === '') {
      context.info(DELEGATE_USAGE);
      return;
    }
    let finalPrompt = promptText;
    if (useWorktree) {
      if (context.backend.manageWorktree === undefined) {
        context.info('git worktree delegation is not available in this session');
        return;
      }
      const slug = worktreeSlug && worktreeSlug !== '' ? worktreeSlug : `${name}-${context.sessions.now().toString(36).slice(-5)}`;
      try {
        const created = await context.wait('creating isolated git worktree', (signal) =>
          context.backend.manageWorktree!({ action: 'create', name: slug, includePullRequests: false }, signal),
        );
        const wtPath = created.createdPath ?? slug;
        context.info(created.summary);
        finalPrompt = `[Isolated git worktree ready at ${wtPath} — execute work inside ${wtPath} or spawn Agent subagents with isolation: "worktree"]\n\n${promptText}`;
      } catch (error) {
        context.info(`/delegate --worktree failed: ${describeFailure(error)}`);
        return;
      }
    }
    await context.startRun(finalPrompt, { mandate: { profile: name } });
  },
};
