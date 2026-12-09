import { describeFailure } from '../../failure.ts';
import {
  formatOracleCheckResponse,
  formatOracleEvolveResponse,
  formatOracleListResponse,
  formatOracleMutateResponse,
} from '../../commands/oracle.ts';
import { commandWords } from '../command-words.ts';
import type { SlashCommand, SlashContext } from '../slash.ts';
import { runShellCommand } from './shell-commands.ts';

export const ORACLE_USAGE =
  'usage: /oracle [evolve [--commits <n>] [--dry-run] [--json] | check [--since-head] [--include-inactive] [--json] | override <rule-id> | restore <rule-id>]';

const parsePositiveCommits = (raw: string | undefined): number | undefined => {
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 2 && parsed <= 100 ? parsed : undefined;
};

export const oracleCommand: SlashCommand = {
  name: 'oracle',
  usage: '[evolve|check|override|restore] ...',
  description: 'inspect, evolve, check, override, or restore CodeGraph structural oracles for this folder',
  standalone: true,
  subcommands: [
    { name: 'evolve', description: 'mine and git-backtest CodeGraph oracles for this folder' },
    { name: 'check', description: 'evaluate stored CodeGraph oracles against current workspace changes' },
    { name: 'override', description: 'demote an active oracle rule after an intentional architectural change' },
    { name: 'restore', description: 'reactivate a demoted oracle rule' },
  ],
  run: async (args, context: SlashContext) => {
    if (context.backend.listOracles === undefined) {
      await runShellCommand('oracle', args, context);
      return;
    }
    const parsed = commandWords(args);
    if (parsed.kind === 'refused') {
      context.info(`/oracle was not run: ${parsed.reason}`);
      return;
    }
    const words = parsed.words;
    const sub = words[0];

    try {
      if (sub === undefined || sub === '--json' || sub === 'list') {
        const wantJson = sub === '--json' || words.includes('--json');
        const res = await context.wait('listing CodeGraph oracles', (signal) => context.backend.listOracles!(signal));
        context.info(wantJson ? JSON.stringify(res, null, 2) : formatOracleListResponse(res));
        return;
      }

      if (sub === 'evolve') {
        let maxCommits: number | undefined;
        let dryRun = false;
        let wantJson = false;
        for (let idx = 1; idx < words.length; idx += 1) {
          const word = words[idx]!;
          if (word === '--dry-run') dryRun = true;
          else if (word === '--json') wantJson = true;
          else if (word === '--commits' || word.startsWith('--commits=')) {
            const raw = word === '--commits' ? words[++idx] : word.slice('--commits='.length);
            const num = parsePositiveCommits(raw);
            if (num === undefined) {
              context.info('--commits must be an integer between 2 and 100');
              return;
            }
            maxCommits = num;
          } else {
            context.info(ORACLE_USAGE);
            return;
          }
        }
        const res = await context.wait('mining and backtesting CodeGraph oracles', (signal) =>
          context.backend.evolveOracles!(
            {
              ...(maxCommits === undefined ? {} : { maxCommits }),
              ...(dryRun ? { dryRun: true } : {}),
            },
            signal,
          ),
        );
        context.info(wantJson ? JSON.stringify(res, null, 2) : formatOracleEvolveResponse(res));
        return;
      }

      if (sub === 'check') {
        let sinceHead = true;
        let includeInactive = false;
        let wantJson = false;
        for (let idx = 1; idx < words.length; idx += 1) {
          const word = words[idx]!;
          if (word === '--since-head') sinceHead = true;
          else if (word === '--include-inactive') includeInactive = true;
          else if (word === '--json') wantJson = true;
          else {
            context.info(ORACLE_USAGE);
            return;
          }
        }
        const res = await context.wait('evaluating CodeGraph oracles', (signal) =>
          context.backend.checkOracles!(
            {
              sinceHead,
              ...(includeInactive ? { includeInactive: true } : {}),
            },
            signal,
          ),
        );
        context.info(wantJson ? JSON.stringify(res, null, 2) : formatOracleCheckResponse(res));
        return;
      }

      if (sub === 'override' || sub === 'restore') {
        const rest = words.slice(1).filter((w) => w !== '--json');
        const wantJson = words.includes('--json');
        const ruleId = rest[0];
        if (ruleId === undefined || rest.length !== 1) {
          context.info(ORACLE_USAGE);
          return;
        }
        const res = await context.wait(`${sub === 'override' ? 'overriding' : 'restoring'} oracle rule`, (signal) =>
          context.backend.mutateOracle!({ ruleId, action: sub }, signal),
        );
        context.info(wantJson ? JSON.stringify(res, null, 2) : formatOracleMutateResponse(res));
        return;
      }

      context.info(ORACLE_USAGE);
    } catch (error) {
      context.info(`/oracle failed: ${describeFailure(error)}`);
    }
  },
};
