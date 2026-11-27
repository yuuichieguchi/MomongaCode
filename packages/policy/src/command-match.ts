import path from 'node:path';
import { COMMAND_PREFIX_SUFFIX } from '@momonga/config';
import type { PermissionRule } from '@momonga/config';
import { ASSIGNMENT } from './shell-lexemes.ts';
import { isOptionWord, parseOptionAt } from './argv.ts';
import { inertPrinterSet } from './command-specs.ts';
import type { CommandSpec } from './command-specs.ts';
import { gitSubcommandSpec } from './git-subcommands.ts';
import { analyzeSource, powerShellDialect, withCommandReadingCache } from './command-dialect.ts';
import type { CommandSource } from './command-dialect.ts';
import { STRUCTURAL_SPECS } from './shell.ts';
import { wildcardMatches } from './wildcard.ts';
import type { Analysis, Segment, Word } from './shell.ts';

const INERT_PRINTERS = inertPrinterSet(STRUCTURAL_SPECS);
const WORD_PIECE_SEPARATOR = /[=!]/;

export type MatchStrength = 'position' | 'unanalysable' | 'incidental';

export type CommandPattern = { kind: 'exact'; text: string } | { kind: 'glob'; text: string } | { kind: 'prefix'; words: string[] };

const COMMAND_GLOB = '*';

export const commandPatternOf = (rule: PermissionRule): CommandPattern => {
  const specifier = rule.specifier as string;
  if (specifier.endsWith(COMMAND_PREFIX_SUFFIX)) {
    return { kind: 'prefix', words: specifier.slice(0, -COMMAND_PREFIX_SUFFIX.length).trim().split(/\s+/) };
  }
  return { kind: specifier.includes(COMMAND_GLOB) ? 'glob' : 'exact', text: specifier.trim() };
};

const patternWords = (pattern: CommandPattern): string[] => (pattern.kind === 'prefix' ? pattern.words : pattern.text.split(/\s+/));

const wordMatches = (word: Word | undefined, expected: string, allowBasename: boolean): boolean => {
  if (word === undefined || !word.literal) return false;
  if (word.value === expected) return true;
  return allowBasename && !expected.includes('/') && !ASSIGNMENT.test(expected) && path.basename(word.value) === expected;
};

const prefixMatchesAt = (words: Word[], expected: string[], offset: number, lenientFirstWord: boolean): boolean =>
  expected.every((expectedWord, index) => wordMatches(words[offset + index], expectedWord, lenientFirstWord && index === 0));

const optionTableOf = (program: string): CommandSpec | undefined => STRUCTURAL_SPECS.specOf(path.basename(program));

const optionTableAfter = (table: CommandSpec, word: Word): CommandSpec => (table.extractor === 'git' && table.names.includes('git') ? gitSubcommandSpec(word.value) : table);

const LONGEST_SKIPPED_OPTION = 2;

const matchSkippingOptions = (words: Word[], expected: string[], offset: number): number | null => {
  let cursor = offset;
  let table: CommandSpec | undefined;
  for (const [index, expectedWord] of expected.entries()) {
    while (!wordMatches(words[cursor], expectedWord, index === 0)) {
      const word = words[cursor];
      if (table === undefined || word === undefined || !isOptionWord(word)) return null;
      const step = parseOptionAt(words, cursor, table);
      const taken = step.undeclared === undefined ? step.next - cursor : 1;
      if (taken > LONGEST_SKIPPED_OPTION) return null;
      cursor += taken;
    }
    const matched = words[cursor] as Word;
    table = index === 0 ? optionTableOf(matched.value) : table === undefined || isOptionWord(matched) ? table : optionTableAfter(table, matched);
    cursor += 1;
  }
  return cursor;
};

export const comparesByAdjacency = (rule: PermissionRule): boolean => {
  if (rule.specifier === undefined || rule.effect === 'allow') return false;
  const pattern = commandPatternOf(rule);
  if (pattern.kind === 'glob') return false;
  const words = patternWords(pattern);
  return words.length > 1 && optionTableOf(words[0] as string) === undefined;
};

declare const nameFormBrand: unique symbol;
declare const writtenPatternBrand: unique symbol;
declare const comparableTextBrand: unique symbol;

type ComparedWith = 'canonical' | 'every';

type NameForm = { readonly [nameFormBrand]: true; readonly pattern: CommandPattern; readonly comparedWith: ComparedWith };

type WrittenPattern = { readonly [writtenPatternBrand]: true; readonly pattern: CommandPattern };

type ComparableText = { readonly [comparableTextBrand]: true; readonly canonical: string; readonly every: readonly string[] };

type RuleForms = { readonly names: readonly NameForm[]; readonly written: WrittenPattern };

type ComparableOf = (rawText: string) => ComparableText;

const FIRST_TOKEN = /^\S+/;

const withFirstToken = (text: string, replace: (token: string) => string): string => text.replace(FIRST_TOKEN, replace);

const lowerFirstToken = (text: string): string => withFirstToken(text, (token) => token.toLowerCase());

const ruleFormsOf = (rule: PermissionRule, source: CommandSource): RuleForms => {
  const pattern = commandPatternOf(rule);
  const written = { pattern } as WrittenPattern;
  const nameForm = (named: CommandPattern, comparedWith: ComparedWith): NameForm => ({ pattern: named, comparedWith }) as NameForm;
  const syntax = source.syntax;
  if (syntax === undefined) return { names: [nameForm(pattern, 'canonical')], written };
  const dialect = powerShellDialect();
  if (pattern.kind === 'prefix') {
    const [first, ...rest] = pattern.words;
    return { names: dialect.ruleNames(first as string, syntax).map((name) => nameForm({ kind: 'prefix', words: [name, ...rest] }, 'canonical')), written };
  }
  const first = FIRST_TOKEN.exec(pattern.text)?.[0];
  if (first === undefined) return { names: [nameForm(pattern, 'canonical')], written };
  if (pattern.kind === 'glob' && first.includes(COMMAND_GLOB)) return { names: [nameForm({ kind: 'glob', text: lowerFirstToken(pattern.text) }, 'every')], written };
  return { names: dialect.ruleNames(first, syntax).map((name) => nameForm({ kind: pattern.kind, text: withFirstToken(pattern.text, () => name) }, 'canonical')), written };
};

const comparableTextOf = (source: CommandSource, rawText: string): ComparableText => {
  const comparable = (canonical: string, every: readonly string[]): ComparableText => ({ canonical, every }) as ComparableText;
  const syntax = source.syntax;
  if (syntax === undefined) return comparable(rawText, [rawText]);
  const dialect = powerShellDialect();
  const canonical = withFirstToken(rawText, (token) => dialect.commandName(token, syntax));
  return comparable(canonical, [canonical, lowerFirstToken(rawText)]);
};

const candidatesMatch = (pattern: CommandPattern, candidates: readonly string[]): boolean => {
  if (pattern.kind === 'exact') return candidates.includes(pattern.text);
  if (pattern.kind === 'glob') return candidates.some((candidate) => wildcardMatches(pattern.text, candidate));
  return false;
};

const textMatches = (form: NameForm, text: ComparableText): boolean => candidatesMatch(form.pattern, form.comparedWith === 'every' ? text.every : [text.canonical]);

const builtCandidatesMatch = (form: NameForm, built: readonly string[]): boolean => candidatesMatch(form.pattern, built);

const strictSegmentMatches = (form: NameForm, segment: Segment, text: ComparableText): boolean => {
  const { pattern } = form;
  if (pattern.kind === 'exact') return textMatches(form, text);
  if (pattern.kind === 'glob') return segment.prefixEligible && textMatches(form, text);
  return segment.prefixEligible && prefixMatchesAt(segment.words, pattern.words, segment.commandIndex > 0 ? 0 : segment.strictIndex, false);
};

const expandWordPieces = (words: Word[]): Word[] =>
  words.flatMap((word) => {
    if (!word.literal || !WORD_PIECE_SEPARATOR.test(word.value)) return [word];
    const pieces = word.value
      .split(WORD_PIECE_SEPARATOR)
      .filter((piece) => piece !== '')
      .map((piece): Word => ({ value: piece, literal: true, plain: false, glob: null, staticValue: piece }));
    return [word, ...pieces];
  });

const commandTextsFrom = (segment: Segment, offset: number): string[] => {
  const words = segment.words.slice(offset).map((word) => word.value);
  const program = words[0];
  if (program === undefined) return [];
  return [words.join(' '), [path.basename(program), ...words.slice(1)].join(' ')];
};

const globSegmentStrength = (form: NameForm, segment: Segment, text: ComparableText): MatchStrength | null => {
  const offsets = [0, segment.commandIndex, segment.effectiveIndex].filter((offset) => offset >= 0);
  const built = offsets.flatMap((offset) => commandTextsFrom(segment, offset));
  if (textMatches(form, text) || builtCandidatesMatch(form, built)) return 'position';
  return segment.unanalyzable ? 'unanalysable' : null;
};

const namedSegmentStrength = (form: NameForm, segment: Segment, text: ComparableText): MatchStrength | null => {
  const { pattern } = form;
  if (pattern.kind === 'glob') return globSegmentStrength(form, segment, text);
  if (pattern.kind === 'exact' && textMatches(form, text)) return 'position';
  const expected = patternWords(pattern);
  const positionOffsets = [0, segment.commandIndex, segment.effectiveIndex].filter((offset) => offset >= 0);
  const inPosition = (offset: number): boolean => {
    const end = matchSkippingOptions(segment.words, expected, offset);
    return end !== null && (pattern.kind === 'prefix' || end === segment.words.length);
  };
  if (positionOffsets.some(inPosition)) return 'position';
  return segment.unanalyzable ? 'unanalysable' : null;
};

const argumentScanStrength = (written: WrittenPattern, segment: Segment): MatchStrength | null => {
  const { pattern } = written;
  if (pattern.kind === 'glob' || segment.unanalyzable) return null;
  const first = segment.words[0];
  const startsWithPrinter = first !== undefined && first.literal && INERT_PRINTERS.has(path.basename(first.value));
  if (startsWithPrinter) return null;
  const expected = patternWords(pattern);
  const coversWholeCommand = (offset: number, length: number): boolean => pattern.kind === 'prefix' || offset + expected.length === length;
  const words = expandWordPieces(segment.words);
  const incidental = words.some((_word, offset) => prefixMatchesAt(words, expected, offset, true) && coversWholeCommand(offset, words.length));
  return incidental ? 'incidental' : null;
};

const strongest = (strengths: Array<MatchStrength | null>): MatchStrength | null =>
  strengths.includes('position') ? 'position' : strengths.includes('unanalysable') ? 'unanalysable' : strengths.includes('incidental') ? 'incidental' : null;

const NAME_SPACE = /\s+/;

const decodedSegmentOf = (segment: Segment, decodedText: string): Segment => {
  const [name, ...rest] = segment.words;
  const nameWords = name === undefined ? [] : name.value.split(NAME_SPACE).filter((piece) => piece !== '').map((piece): Word => ({ value: piece, literal: true, plain: true, glob: null, staticValue: piece }));
  return { ...segment, text: decodedText, words: [...nameWords, ...rest] };
};

const writtenSegmentStrength = (forms: RuleForms, segment: Segment, comparableOf: ComparableOf): MatchStrength | null => {
  const text = comparableOf(segment.text);
  return strongest([...forms.names.map((form) => namedSegmentStrength(form, segment, text)), argumentScanStrength(forms.written, segment)]);
};

const conservativeSegmentStrength = (forms: RuleForms, segment: Segment, comparableOf: ComparableOf): MatchStrength | null =>
  strongest([
    writtenSegmentStrength(forms, segment, comparableOf),
    segment.decodedText === undefined ? null : writtenSegmentStrength(forms, decodedSegmentOf(segment, segment.decodedText), comparableOf),
  ]);

const conservativeAnalysisStrength = (forms: RuleForms, analysis: Analysis, comparableOf: ComparableOf): MatchStrength | null =>
  strongest([
    ...analysis.segments.map((segment) => conservativeSegmentStrength(forms, segment, comparableOf)),
    ...analysis.nested.map((inner) => conservativeAnalysisStrength(forms, inner, comparableOf)),
  ]);

const segmentCovered = (names: readonly NameForm[], segment: Segment, comparableOf: ComparableOf): boolean => {
  const text = comparableOf(segment.text);
  return names.some((form) => strictSegmentMatches(form, segment, text));
};

export const commandMatchStrength = (rule: PermissionRule, source: CommandSource): MatchStrength | null => {
  if (rule.specifier === undefined) return 'position';
  const forms = ruleFormsOf(rule, source);
  const comparableOf: ComparableOf = (rawText) => comparableTextOf(source, rawText);
  const kind = forms.written.pattern.kind;
  const wholeMatches = (): boolean => {
    const whole = comparableOf(source.command.trim());
    return forms.names.some((form) => textMatches(form, whole));
  };
  if (kind === 'exact' && wholeMatches()) return 'position';
  const analysis = analyzeSource(source);
  if (kind === 'glob' && rule.effect !== 'allow' && wholeMatches()) return 'position';
  if (rule.effect === 'allow') {
    const covered = analysis !== null && analysis.segments.length > 0 && analysis.segments.every((segment) => segmentCovered(forms.names, segment, comparableOf));
    return covered ? 'position' : null;
  }
  if (analysis === null) return 'unanalysable';
  return conservativeAnalysisStrength(forms, analysis, comparableOf);
};

export const matchesCommand = (rule: PermissionRule, source: CommandSource): boolean => {
  const strength = commandMatchStrength(rule, source);
  return strength === 'position' || strength === 'incidental';
};

export const commandCoveredByAllowRules = (rules: PermissionRule[], rawSource: CommandSource): PermissionRule | undefined => {
  const source = withCommandReadingCache(rawSource);
  const whole = rules.find((rule) => matchesCommand(rule, source));
  if (whole !== undefined) return whole;
  const analysis = analyzeSource(source);
  if (analysis === null || analysis.segments.length === 0) return undefined;
  const comparableOf: ComparableOf = (rawText) => comparableTextOf(source, rawText);
  const covering: PermissionRule[] = [];
  for (const segment of analysis.segments) {
    const rule = rules.find((candidate) => candidate.specifier === undefined || segmentCovered(ruleFormsOf(candidate, source).names, segment, comparableOf));
    if (rule === undefined) return undefined;
    covering.push(rule);
  }
  return covering[0];
};
