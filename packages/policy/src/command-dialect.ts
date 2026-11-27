import type { CommandSyntax } from '@momonga/foundation';
import type { CommandSpecs } from './command-specs.ts';
import { analyzeCommand, looseRedirectTargets, readCommand, readPathsOfAnalysis, STRUCTURAL_SPECS, unanalysedSegmentOf } from './shell.ts';
import type { Analysis, CommandReading, Joint, Segment, Word } from './shell.ts';
import { barewordOf, continuesAfterLeadingQuote, leadingQuotedPartOf, powerShellQuoteOf } from './powershell-words.ts';
import type { PowerShellQuote } from './powershell-words.ts';
import type { Target } from './targets.ts';

export type { CommandReading, Joint, Word } from './shell.ts';

export type { CommandSyntax } from '@momonga/foundation';

export type CommandSource = { readonly command: string; readonly syntax?: CommandSyntax };

export const commandSyntaxPartOf = (shell: { readonly syntax?: CommandSyntax } | undefined): { syntax: CommandSyntax } | undefined =>
  shell?.syntax === undefined ? undefined : { syntax: shell.syntax };

export type PowerShellDialect = {
  readonly read: (command: string, syntax: CommandSyntax) => CommandReading;
  readonly commandName: (text: string, syntax: CommandSyntax) => string;
  readonly ruleNames: (word: string, syntax: CommandSyntax) => readonly string[];
};

const UNINSTALLED_DIALECT: PowerShellDialect = {
  read: (command) => ({ unsupported: command.trim() }),
  commandName: (text) => text,
  ruleNames: (word) => [word],
};

let installedDialect: PowerShellDialect = UNINSTALLED_DIALECT;

export const installPowerShellParser = (dialect: PowerShellDialect): void => {
  installedDialect = dialect;
};

export const powerShellDialect = (): PowerShellDialect => installedDialect;

export type CommandPolicy = {
  readonly unruledDefault: 'approval-table' | 'sandboxed';
  readonly pathOutcomes: 'every' | 'rules-and-guards';
  readonly combine: 'today' | 'strictest';
};

const SHELL_POLICY: CommandPolicy = { unruledDefault: 'approval-table', pathOutcomes: 'every', combine: 'today' };

const POWERSHELL_POLICY: CommandPolicy = { unruledDefault: 'sandboxed', pathOutcomes: 'rules-and-guards', combine: 'strictest' };

export const commandPolicyOf = (source: CommandSource): CommandPolicy => (source.syntax === undefined ? SHELL_POLICY : POWERSHELL_POLICY);

const readingCache = new WeakMap<CommandSource, Map<CommandSpecs, CommandReading>>();

export const withCommandReadingCache = <T extends CommandSource>(source: T): T => {
  if (readingCache.has(source)) return source;
  const copy = { ...source };
  readingCache.set(copy, new Map());
  return copy;
};

const readSource = (source: CommandSource, specs?: CommandSpecs): CommandReading => {
  const effectiveSpecs = specs ?? STRUCTURAL_SPECS;
  const cache = readingCache.get(source);
  const existing = cache?.get(effectiveSpecs);
  if (existing !== undefined) return existing;
  const reading = source.syntax === undefined ? readCommand(source.command, effectiveSpecs) : installedDialect.read(source.command, source.syntax);
  cache?.set(effectiveSpecs, reading);
  return reading;
};

export const analyzeSource = (source: CommandSource, specs?: CommandSpecs): Analysis | null => {
  if (source.syntax === undefined && !readingCache.has(source)) return analyzeCommand(source.command, specs);
  const reading = readSource(source, specs);
  return 'analysis' in reading ? reading.analysis : null;
};

export const unanalysedPartOfSource = (source: CommandSource, specs?: CommandSpecs): string | undefined => {
  const reading = readSource(source, specs);
  return 'analysis' in reading ? unanalysedSegmentOf(reading.analysis)?.text : reading.unsupported;
};

const POWERSHELL_REDIRECT_OPERATOR = />>?\s*/g;
const WORD_END = /[\s;&|<>(){}]/;
const SINGLE_QUOTE = "'";
const BACKTICK = '`';
const ARRAY_SEPARATOR = ',';

const redirectWordAt = (command: string, start: number): { word: string; array: boolean } => {
  let array = false;
  let quote: PowerShellQuote | null = null;
  let index = start;
  while (index < command.length) {
    const character = command.charAt(index);
    const quoteHere = powerShellQuoteOf(character);
    if (character === BACKTICK && quote !== SINGLE_QUOTE) index += 2;
    else if (quote === null && WORD_END.test(character)) break;
    else if (quote === null && character === ARRAY_SEPARATOR) {
      array = true;
      index += 1;
    }
    else if (quote === null && quoteHere !== null) {
      quote = quoteHere;
      index += 1;
    } else if (quote !== null && quoteHere === quote && powerShellQuoteOf(command.charAt(index + 1)) === quote) index += 2;
    else {
      if (quoteHere === quote) quote = null;
      index += 1;
    }
  }
  return { word: command.slice(start, Math.min(index, command.length)), array };
};

const powerShellLooseRedirectTargets = (command: string, syntax: CommandSyntax): string[] =>
  Array.from(command.matchAll(POWERSHELL_REDIRECT_OPERATOR)).flatMap((match) => {
    const { word, array } = redirectWordAt(command, match.index + match[0].length);
    if (word === '' || array) return [];
    const edition = syntax === 'powershell-core' ? 'core' : 'desktop';
    const forms = continuesAfterLeadingQuote(word) ? [leadingQuotedPartOf(word), word] : [word];
    const decoded = forms.map((form) => barewordOf(form, edition));
    return decoded.every((each) => each.literal) ? decoded.map((each) => each.value) : [];
  });

export const looseRedirectsOf = (source: CommandSource): { targets: string[]; writes: boolean; reads: boolean } => ({
  targets: source.syntax === undefined ? looseRedirectTargets(source.command) : powerShellLooseRedirectTargets(source.command, source.syntax),
  writes: source.command.includes('>'),
  reads: source.command.includes('<'),
});

export const readPathsOfSource = (source: CommandSource, specs: CommandSpecs): string[] => {
  const analysis = analyzeSource(source, specs);
  if (analysis === null) return [];
  return readPathsOfAnalysis(analysis);
};

export type WordParts = { readonly value: string; readonly literal: boolean; readonly plain: boolean };

export const makeWord = (parts: WordParts): Word => ({
  value: parts.value,
  literal: parts.literal,
  plain: parts.plain,
  glob: null,
  staticValue: parts.literal ? parts.value : null,
});

declare const READER_PATH: unique symbol;

export type ReaderPath = { readonly literal: string; readonly [READER_PATH]: true };

type SegmentParts = {
  readonly text: string;
  readonly decodedText?: string | null;
  readonly words: readonly Word[];
  readonly joint: Joint;
  readonly unanalysable: boolean;
  readonly nameIsStatic: boolean;
  readonly neverPrefix?: boolean;
  readonly reads?: readonly ReaderPath[];
  readonly writes?: readonly ReaderPath[];
};

export type ReaderRedirect = { readonly target: ReaderPath; readonly at: number };

const targetOfPath = (path: ReaderPath): Target => ({ literal: path.literal });

export const makeSegment = (parts: SegmentParts): Segment => {
  const firstWordIndex = parts.words.length === 0 ? -1 : 0;
  return {
    text: parts.text,
    words: [...parts.words],
    joint: parts.joint,
    opaque: false,
    commandIndex: 0,
    effectiveIndex: firstWordIndex,
    strictIndex: firstWordIndex,
    prefixEligible: parts.nameIsStatic && parts.words.length > 0 && parts.neverPrefix !== true,
    unanalyzable: parts.unanalysable,
    wrapperPayloads: [],
    wrappers: [],
    wrapperWrites: [],
    cwdEffect: 'none',
    cwdBefore: 'none',
    cwdTrail: [],
    effects: { writes: (parts.writes ?? []).map(targetOfPath), reads: (parts.reads ?? []).map(targetOfPath), opaque: false },
    ...(parts.decodedText === undefined || parts.decodedText === null ? {} : { decodedText: parts.decodedText }),
  };
};

export const makeAnalysis = (segments: readonly Segment[], redirects: readonly ReaderRedirect[] = []): Analysis => ({
  segments: [...segments],
  redirects: redirects.map((redirect) => targetOfPath(redirect.target)),
  redirectAt: redirects.map((redirect) => redirect.at),
  reads: [],
  readAt: [],
  nested: [],
  at: 0,
  cwdAfter: 'none',
});
