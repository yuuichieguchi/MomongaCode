import { EventEmitter } from 'node:events';
import { Command, CommanderError } from 'commander';
import type { Option } from 'commander';

export type RootOptionShape = Option;

export type RootWord = { kind: 'option'; longs: readonly (string | undefined)[]; words: readonly string[] } | { kind: 'dashdash'; rest: readonly string[] } | { kind: 'other'; word: string };

export const DASH_DASH = '--';

type Walked = { kind: 'read'; taken: readonly { long: string | undefined; value: unknown }[]; operands: readonly string[]; unknown: readonly string[] } | { kind: 'refused' };

type Walker = { command: Command; taken: { long: string | undefined; value: unknown }[] };

const walkers = new WeakMap<readonly RootOptionShape[], Walker>();

const walkerOf = (options: readonly RootOptionShape[]): Walker => {
  const known = walkers.get(options);
  if (known !== undefined) return known;
  const walker: Walker = { command: new Command().exitOverride().configureOutput({ writeOut: () => undefined, writeErr: () => undefined }), taken: [] };
  const events: unknown = walker.command;
  if (!(events instanceof EventEmitter)) throw new Error('this version of commander has no event emitter under its Command');
  for (const option of options) {
    walker.command.addOption(option);
    events.removeAllListeners(`option:${option.name()}`);
    walker.command.on(`option:${option.name()}`, (value: unknown) => void walker.taken.push({ long: option.long, value }));
  }
  walkers.set(options, walker);
  return walker;
};

const walkOf = (options: readonly RootOptionShape[], words: readonly string[]): Walked => {
  const walker = walkerOf(options);
  walker.taken = [];
  try {
    const { operands, unknown } = walker.command.parseOptions([...words]);
    return { kind: 'read', taken: walker.taken, operands, unknown };
  } catch (error) {
    if (error instanceof CommanderError) return { kind: 'refused' };
    throw error;
  }
};

const allOptions = (walked: Walked): walked is Extract<Walked, { kind: 'read' }> => walked.kind === 'read' && walked.operands.length === 0 && walked.unknown.length === 0;

export const rootWordsOf = (argv: readonly string[], options: readonly RootOptionShape[]): RootWord[] => {
  const words: RootWord[] = [];
  let at = 0;
  while (at < argv.length) {
    if (argv[at] === DASH_DASH) {
      words.push({ kind: 'dashdash', rest: argv.slice(at + 1) });
      return words;
    }
    let end = at + 1;
    let walked = walkOf(options, argv.slice(at, end));
    while (!allOptions(walked) && walked.kind === 'refused' && end < argv.length) {
      end += 1;
      walked = walkOf(options, argv.slice(at, end));
    }
    if (!allOptions(walked)) {
      words.push({ kind: 'other', word: argv[at] as string });
      at += 1;
      continue;
    }
    for (;;) {
      if (end >= argv.length || argv[end] === DASH_DASH) break;
      const longer = walkOf(options, argv.slice(at, end + 1));
      if (!allOptions(longer) || longer.taken.length !== walked.taken.length) break;
      walked = longer;
      end += 1;
    }
    words.push({ kind: 'option', longs: walked.taken.map((each) => each.long), words: argv.slice(at, end) });
    at = end;
  }
  return words;
};

const dashDashWordTaken = (options: readonly RootOptionShape[], before: readonly string[]): boolean => {
  const without = walkOf(options, before);
  const withWord = walkOf(options, [...before, DASH_DASH]);
  return without.kind === 'refused' || (withWord.kind === 'read' && without.kind === 'read' && withWord.taken.length > without.taken.length);
};

export const splitAtRootDashDash = (argv: readonly string[], program: Pick<Command, 'options'>): { options: string[]; prompt: string | undefined } | undefined => {
  const at = argv.indexOf(DASH_DASH);
  if (at === -1) return undefined;
  const rest = argv.slice(at + 1);
  const walked = walkOf(program.options, argv);
  if (walked.kind !== 'read' || walked.unknown.length > 0 || (walked.taken.some((each) => each.value === DASH_DASH) && dashDashWordTaken(program.options, argv.slice(0, at)))) return undefined;
  if (walked.operands.length !== rest.length || walked.operands.some((word, index) => word !== rest[index])) return undefined;
  return { options: argv.slice(0, at), prompt: rest.length === 0 ? undefined : rest.join(' ') };
};
