import type { UndoScope } from '@momonga/protocol';
import { UNDO_SCOPES } from '@momonga/protocol';
import { describeFailure } from '../../failure.ts';
import { formatAdvisorResponse, formatForkResponse, formatUndoResponse, formatWorktreeResponse } from '../../commands/workflow.ts';
import { commandWords } from '../command-words.ts';
import { NEEDS_SESSION_NOTE } from '../slash.ts';
import type { SlashCommand, SlashContext } from '../slash.ts';
import { runShellCommand } from './shell-commands.ts';

export const UNDO_USAGE = 'usage: /undo [turns] [--scope both|files|messages] [--dry-run]';
export const FORK_USAGE = 'usage: /fork [tree | switch <session-id>] | [--from-run <run-id>] [--keep-turns <n>] [--restore-files] [--no-summary] [--name <label>] [--stay] [--dry-run]';
export const ADVISOR_USAGE = 'usage: /advisor [--from-stall] [--sovereign] [--dry-run] [--context <text>] [--file <path>] [question]';

export const undoCommand: SlashCommand = {
  name: 'undo',
  usage: '[turns] [--scope <both|files|messages>] [--dry-run]',
  description: 'rewind the most recent run turns in this session and selectively restore workspace edits while preserving the PoEM ledger',
  standalone: true,
  subcommands: [
    { name: 'files', description: 'revert workspace file mutations from the latest turn while keeping session messages' },
    { name: 'messages', description: 'rewind session messages into a continuation session without touching workspace files' },
  ],
  run: async (args, context) => {
    if (context.sessions.current() === undefined) {
      context.info(NEEDS_SESSION_NOTE);
      return;
    }
    if (context.refusedWhileRunning()) return;
    if (context.backend.undoSession === undefined) {
      await runShellCommand('undo', args, context);
      return;
    }
    const parsed = commandWords(args);
    if (parsed.kind === 'refused') {
      context.info(`/undo was not run: ${parsed.reason}`);
      return;
    }
    let turns: number | undefined;
    let scope: UndoScope | undefined;
    let dryRun = false;
    const words = parsed.words;
    for (let idx = 0; idx < words.length; idx += 1) {
      const word = words[idx]!;
      if (word === '--dry-run') {
        dryRun = true;
      } else if (word === '--scope') {
        const next = words[idx + 1];
        idx += 1;
        const matched = UNDO_SCOPES.find((candidate) => candidate === next);
        if (matched === undefined) {
          context.info(UNDO_USAGE);
          return;
        }
        scope = matched;
      } else if (word === 'files' || word === 'messages' || word === 'both') {
        scope = word;
      } else if (/^\d+$/.test(word) && turns === undefined) {
        const num = Number(word);
        if (num < 1 || num > 50) {
          context.info('turns must be an integer between 1 and 50');
          return;
        }
        turns = num;
      } else {
        context.info(UNDO_USAGE);
        return;
      }
    }

    try {
      const res = await context.wait('undoing session turns', (signal) =>
        context.backend.undoSession!(
          {
            ...(turns === undefined ? {} : { turns }),
            ...(scope === undefined ? {} : { scope }),
            dryRun,
          },
          signal,
        ),
      );
      context.info(formatUndoResponse(res));
      if (!dryRun && res.newSessionId !== null) {
        await context.sessions.resume(res.newSessionId);
      }
    } catch (error) {
      context.info(`/undo failed: ${describeFailure(error)}`);
    }
  },
};

export const REDO_USAGE = 'usage: /redo [--dry-run]';

export const redoCommand: SlashCommand = {
  name: 'redo',
  usage: '[--dry-run]',
  description: 'reapply the most recent undone turn and restore its workspace edits and session',
  standalone: true,
  run: async (args, context) => {
    if (context.sessions.current() === undefined) {
      context.info(NEEDS_SESSION_NOTE);
      return;
    }
    if (context.refusedWhileRunning()) return;
    if (context.backend.undoSession === undefined) {
      context.info('Redo is unavailable in this session.');
      return;
    }
    const parsed = commandWords(args);
    if (parsed.kind === 'refused') {
      context.info(`/redo was not run: ${parsed.reason}`);
      return;
    }
    let dryRun = false;
    for (const word of parsed.words) {
      if (word === '--dry-run') dryRun = true;
      else {
        context.info(REDO_USAGE);
        return;
      }
    }
    try {
      const res = await context.wait('redoing undone turn', (signal) =>
        context.backend.undoSession!({ redo: true, dryRun }, signal),
      );
      context.info(formatUndoResponse(res));
      if (!dryRun && res.newSessionId !== null) {
        await context.sessions.resume(res.newSessionId);
      }
    } catch (error) {
      context.info(`/redo failed: ${describeFailure(error)}`);
    }
  },
};

export const forkCommand: SlashCommand = {
  name: 'fork',
  usage: '[tree | switch <session-id> | --from-run <run-id>] [--keep-turns <n>] [--no-summary] [--name <label>] [--stay] [--dry-run]',
  description: 'branch this session from an earlier turn, view the parent-child branch tree, or switch branches',
  subcommands: [
    { name: 'tree', description: 'show the parent-child session branch tree in this folder' },
    { name: 'switch', usage: '<session-id>', description: 'resume another session branch by id' },
  ],
  run: async (args, context) => {
    if (context.sessions.current() === undefined) {
      context.info(NEEDS_SESSION_NOTE);
      return;
    }
    const trimmedArgs = args.trim();
    if (trimmedArgs.startsWith('switch ')) {
      const targetId = trimmedArgs.slice('switch '.length).trim();
      if (targetId === '') {
        context.info('usage: /fork switch <session-id>');
        return;
      }
      await context.sessions.resume(targetId);
      context.info(`Switched to branch session ${targetId}.`);
      return;
    }
    if (trimmedArgs === 'tree') {
      const activeId = context.sessions.current();
      if (context.backend.workspaceChanges !== undefined) {
        const changes = await context.background('loading session branch tree', (signal) =>
          context.backend.workspaceChanges!(signal),
        );
        const tree = changes.branchTree ?? [];
        if (tree.length > 0) {
          const lines = [`Session branch tree (${tree.length}):`];
          for (const node of tree) {
            const indent = node.depth === 0 ? '' : `${'  '.repeat(node.depth - 1)}└─ `;
            const active = node.sessionId === activeId ? ' *' : '';
            const turnTag = node.forkedAtTurn === null ? '' : ` [turn ${node.forkedAtTurn}]`;
            lines.push(`${indent}${node.label}${turnTag} (${node.kind}, ${node.sessionId})${active}`);
          }
          context.info(lines.join('\n'));
          return;
        }
      }
      const all = await context.backend.sessions();
      if (all.length === 0) {
        context.info('No sessions recorded in this folder yet.');
        return;
      }
      const lines = [`Session branches (${all.length}):`];
      for (const s of all) {
        const marker = s.id === activeId ? '* ' : '  ';
        const label = s.firstPrompt.trim() !== '' ? s.firstPrompt.trim().slice(0, 60) : s.id;
        lines.push(`${marker}${label}  (${s.id}, ${s.runs} turn(s))`);
      }
      context.info(lines.join('\n'));
      return;
    }
    if (context.refusedWhileRunning()) return;
    if (context.backend.forkSession === undefined) {
      await runShellCommand('fork', args, context);
      return;
    }
    const parsed = commandWords(args);
    if (parsed.kind === 'refused') {
      context.info(`/fork was not run: ${parsed.reason}`);
      return;
    }
    let fromRunId: string | undefined;
    let keepTurns: number | undefined;
    let summarizeDropped = true;
    let restoreFiles = false;
    let name: string | undefined;
    let stay = false;
    let dryRun = false;

    const words = parsed.words;
    for (let idx = 0; idx < words.length; idx += 1) {
      const word = words[idx]!;
      if (word === '--dry-run') dryRun = true;
      else if (word === '--stay') stay = true;
      else if (word === '--restore-files') restoreFiles = true;
      else if (word === '--no-summary') summarizeDropped = false;
      else if (word === '--from-run') {
        fromRunId = words[idx + 1];
        idx += 1;
        if (fromRunId === undefined || fromRunId === '') {
          context.info(FORK_USAGE);
          return;
        }
      } else if (word === '--keep-turns') {
        const raw = words[idx + 1];
        idx += 1;
        const num = Number(raw);
        if (!Number.isInteger(num) || num < 0) {
          context.info(FORK_USAGE);
          return;
        }
        keepTurns = num;
      } else if (word === '--name') {
        name = words[idx + 1];
        idx += 1;
        if (name === undefined || name.trim() === '') {
          context.info(FORK_USAGE);
          return;
        }
      } else {
        context.info(FORK_USAGE);
        return;
      }
    }

    try {
      const res = await context.wait('branching session', (signal) =>
        context.backend.forkSession!(
          {
            ...(fromRunId === undefined ? {} : { fromRunId }),
            ...(keepTurns === undefined ? {} : { keepTurns }),
            summarizeDropped,
            ...(restoreFiles ? { restoreFiles: true } : {}),
            ...(name === undefined ? {} : { name }),
            dryRun,
          },
          signal,
        ),
      );
      context.info(formatForkResponse(res));
      if (!dryRun && !stay && res.forkedSessionId !== null) {
        await context.sessions.resume(res.forkedSessionId);
      }
    } catch (error) {
      context.info(`/fork failed: ${describeFailure(error)}`);
    }
  },
};

export const worktreeSlashCommand: SlashCommand = {
  name: 'worktree',
  needsSession: false,
  usage: '[list [--no-pr] [--json] | compare | create <name> [--base <ref>] | run <name> <prompt> | apply <path-or-branch> [--dry-run] | remove <path> [--force] | prune]',
  description: 'list, compare (diff, blast radius, AppProof), create, run parallel lane, apply, remove or prune git worktrees',
  standalone: true,
  subcommands: [
    { name: 'list', usage: '[--no-pr] [--json]', description: 'list git worktrees with dirty state, active sessions and open pull requests' },
    { name: 'compare', description: 'compare parallel worktree lanes by diff stats, Blast radius callers, and AppProof status' },
    { name: 'create', usage: '<name> [--base <ref>] [--json]', description: 'create a managed git worktree under .momonga/worktrees' },
    { name: 'run', usage: '<name> <prompt>', description: 'create or reuse an isolated worktree lane and dispatch a background agent run' },
    { name: 'apply', usage: '<path-or-branch> [--dry-run]', description: 'conflict-check and merge a lane branch into the primary worktree' },
    { name: 'remove', usage: '<path> [--force] [--json]', description: 'remove a git worktree by path, slug or branch' },
    { name: 'prune', usage: '[--json]', description: 'prune stale git worktree metadata' },
  ],
  run: async (args, context) => {
    const trimmed = args.trim();
    if (trimmed.startsWith('run ') && context.backend.manageWorktree !== undefined) {
      const rest = trimmed.slice('run '.length).trim();
      const firstSpace = rest.indexOf(' ');
      if (firstSpace <= 0) {
        context.info('usage: /worktree run <name> <prompt>');
        return;
      }
      const laneName = rest.slice(0, firstSpace).trim();
      const prompt = rest.slice(firstSpace + 1).trim();
      if (laneName === '' || prompt === '') {
        context.info('usage: /worktree run <name> <prompt>');
        return;
      }
      try {
        const res = await context.wait('dispatching parallel lane run', (signal) =>
          context.backend.manageWorktree!({ action: 'run', name: laneName, prompt, includePullRequests: false }, signal),
        );
        context.info(formatWorktreeResponse(res));
        return;
      } catch (error) {
        context.info(`/worktree run failed: ${describeFailure(error)}`);
        return;
      }
    }
    if (trimmed === '' && context.backend.manageWorktree !== undefined) {
      try {
        const res = await context.wait('inspecting git worktrees', (signal) =>
          context.backend.manageWorktree!({ action: 'list', includePullRequests: true }, signal),
        );
        context.info(formatWorktreeResponse(res));
        return;
      } catch (error) {
        context.info(`/worktree failed: ${describeFailure(error)}`);
        return;
      }
    }
    if (trimmed === 'compare' && context.backend.manageWorktree !== undefined) {
      try {
        const res = await context.wait('comparing worktree lanes', (signal) =>
          context.backend.manageWorktree!({ action: 'compare', includePullRequests: true }, signal),
        );
        context.info(formatWorktreeResponse(res));
        return;
      } catch (error) {
        context.info(`/worktree compare failed: ${describeFailure(error)}`);
        return;
      }
    }
    if (trimmed.startsWith('apply ') && context.backend.manageWorktree !== undefined) {
      const parsed = commandWords(trimmed.slice('apply '.length));
      if (parsed.kind === 'refused') {
        context.info(`/worktree apply was not run: ${parsed.reason}`);
        return;
      }
      const dryRun = parsed.words.includes('--dry-run');
      const target = parsed.words.find((w) => w !== '--dry-run');
      if (target === undefined || target === '') {
        context.info('usage: /worktree apply <path-or-branch> [--dry-run]');
        return;
      }
      try {
        const res = await context.wait(dryRun ? 'checking lane merge conflicts' : 'applying lane branch', (signal) =>
          context.backend.manageWorktree!({ action: 'apply', path: target, dryRun, includePullRequests: false }, signal),
        );
        context.info(formatWorktreeResponse(res));
        return;
      } catch (error) {
        context.info(`/worktree apply failed: ${describeFailure(error)}`);
        return;
      }
    }
    await runShellCommand('worktree', args, context);
  },
};

export const advisorSlashCommand: SlashCommand = {
  name: 'advisor',
  usage: '[--from-stall] [--sovereign] [--dry-run] [--context <text>] [--file <path>] [question]',
  description: 'consult the configured analysis advisor model, with optional stall escalation and Sovereign Split-Execution',
  run: async (args, context) => {
    if (context.sessions.current() === undefined) {
      context.info(NEEDS_SESSION_NOTE);
      return;
    }
    if (context.backend.consultAdvisor === undefined) {
      await runShellCommand('advisor', args, context);
      return;
    }
    const parsed = commandWords(args);
    if (parsed.kind === 'refused') {
      context.info(`/advisor was not run: ${parsed.reason}`);
      return;
    }
    const focusFiles: string[] = [];
    const questionWords: string[] = [];
    let extraContext: string | undefined;
    let fromStall = false;
    let sovereign = false;
    let dryRun = false;
    let literalAfterDoubleDash = false;
    const words = parsed.words;
    for (let idx = 0; idx < words.length; idx += 1) {
      const word = words[idx]!;
      if (literalAfterDoubleDash) {
        questionWords.push(word);
        continue;
      }
      if (word === '--') {
        literalAfterDoubleDash = true;
        continue;
      }
      if (word === '--from-stall') {
        fromStall = true;
      } else if (word === '--sovereign') {
        sovereign = true;
      } else if (word === '--dry-run') {
        dryRun = true;
      } else if (word === '--file' || word.startsWith('--file=')) {
        const rawPath = word === '--file' ? words[++idx] : word.slice('--file='.length);
        if (rawPath === undefined || rawPath.trim() === '') {
          context.info(ADVISOR_USAGE);
          return;
        }
        focusFiles.push(rawPath.trim());
      } else if (word === '--context' || word.startsWith('--context=')) {
        const rawCtx = word === '--context' ? words[++idx] : word.slice('--context='.length);
        if (rawCtx === undefined || rawCtx.trim() === '') {
          context.info(ADVISOR_USAGE);
          return;
        }
        extraContext = rawCtx.trim();
      } else if (word.startsWith('--') || (questionWords.length === 0 && word.startsWith('-'))) {
        context.info(`/advisor: unknown option "${word}"\n${ADVISOR_USAGE}`);
        return;
      } else {
        questionWords.push(word);
      }
    }
    if (focusFiles.length > 5) {
      context.info(`/advisor: at most 5 --file arguments may be attached\n${ADVISOR_USAGE}`);
      return;
    }
    const question = questionWords.join(' ').trim();
    if (!fromStall && question === '') {
      context.info(ADVISOR_USAGE);
      return;
    }
    try {
      const waitLabel = dryRun
        ? 'proving Z3 non-interference offline (dry-run)'
        : sovereign
          ? 'proving Z3 non-interference and consulting advisor model'
          : fromStall
            ? 'escalating stall context to advisor model'
            : 'consulting advisor model';
      const res = await context.wait(waitLabel, (signal) =>
        context.backend.consultAdvisor!(
          {
            ...(question === '' ? {} : { question }),
            ...(extraContext === undefined ? {} : { context: extraContext }),
            ...(focusFiles.length === 0 ? {} : { focusFiles }),
            ...(fromStall ? { fromStall: true } : {}),
            ...(sovereign ? { sovereign: true } : {}),
            ...(dryRun ? { dryRun: true } : {}),
          },
          signal,
        ),
      );
      context.info(formatAdvisorResponse(res));
    } catch (error) {
      context.info(`/advisor failed: ${describeFailure(error)}`);
    }
  },
};
