import type { CommandSpecs } from './command-specs.ts';
import { analyzeCommand, looseRedirectTargets, readPathsOfAnalysis, unanalysedPartOf, unanalysedSegmentOf } from './shell.ts';
import type { Analysis, CommandReading, Joint, Segment, Word } from './shell.ts';

export type { CommandReading, Joint, Word } from './shell.ts';

export type CommandSyntax = 'powershell';

export type CommandSource = { readonly command: string; readonly syntax?: CommandSyntax };

export type PowerShellParser = (command: string) => CommandReading;

let installedPowerShellParser: PowerShellParser | undefined;

export const installPowerShellParser = (parser: PowerShellParser): void => {
  installedPowerShellParser = parser;
};

const powerShellReading = (command: string): CommandReading =>
  installedPowerShellParser === undefined ? { unsupported: command.trim() } : installedPowerShellParser(command);

export const analyzeSource = (source: CommandSource, specs?: CommandSpecs): Analysis | null => {
  if (source.syntax === undefined) return analyzeCommand(source.command, specs);
  const reading = powerShellReading(source.command);
  return 'analysis' in reading ? reading.analysis : null;
};

export const unanalysedPartOfSource = (source: CommandSource, specs?: CommandSpecs): string | undefined => {
  if (source.syntax === undefined) return unanalysedPartOf(source.command, specs);
  const reading = powerShellReading(source.command);
  return 'analysis' in reading ? unanalysedSegmentOf(reading.analysis)?.text : reading.unsupported;
};

export const looseRedirectsOf = (source: CommandSource): { targets: string[]; writes: boolean; reads: boolean } => ({
  targets: looseRedirectTargets(source.command),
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

type SegmentParts = {
  readonly text: string;
  readonly words: readonly Word[];
  readonly joint: Joint;
  readonly unanalysable: boolean;
  readonly nameIsStatic: boolean;
};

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
    prefixEligible: parts.nameIsStatic && parts.words.length > 0,
    unanalyzable: parts.unanalysable,
    wrapperPayloads: [],
    wrappers: [],
    wrapperWrites: [],
    cwdEffect: 'none',
    cwdBefore: 'none',
    cwdTrail: [],
    effects: { writes: [], reads: [], opaque: false },
  };
};

export const makeAnalysis = (segments: readonly Segment[]): Analysis => ({
  segments: [...segments],
  redirects: [],
  redirectAt: [],
  reads: [],
  readAt: [],
  nested: [],
  at: 0,
  cwdAfter: 'none',
});
