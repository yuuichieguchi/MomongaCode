import { expect } from 'vitest';
import type { CommandReading, Segment } from '@momonga/policy';
import { installedPowerShellGrammarBytes } from '../../../../scripts/powershell-grammar-assets.ts';
import { loadPowerShellGrammar } from '../../src/powershell/grammar.ts';
import type { PowerShellGrammar } from '../../src/powershell/grammar.ts';
import { createPowerShellReader } from '../../src/powershell/analysis.ts';
import { commandNameOf } from '../../src/powershell/names.ts';
import type { PowerShellEdition } from '../../src/powershell/edition.ts';

export type ExpectedWord = { readonly value: string; readonly literal: boolean };

export type ExpectedSegment = {
  readonly text: string;
  readonly words: readonly ExpectedWord[];
  readonly joint: Segment['joint'];
  readonly unanalyzable: boolean;
  readonly prefixEligible: boolean;
};

export const w = (value: string): ExpectedWord => ({ value, literal: true });

export const n = (value: string): ExpectedWord => ({ value, literal: false });

export const seg = (text: string, words: readonly ExpectedWord[], joint: Segment['joint'] = 'terminator'): ExpectedSegment => ({
  text,
  words,
  joint,
  unanalyzable: false,
  prefixEligible: true,
});

export const dynamic = (text: string, words: readonly ExpectedWord[], joint: Segment['joint'] = 'terminator'): ExpectedSegment => ({
  text,
  words,
  joint,
  unanalyzable: true,
  prefixEligible: false,
});

export const coreReaderOf = async (): Promise<{ grammar: PowerShellGrammar; read: (command: string) => CommandReading }> => {
  const grammar = await loadPowerShellGrammar(installedPowerShellGrammarBytes());
  return { grammar, read: createPowerShellReader({ grammar, commandName: commandNameOf('core'), edition: 'core' }) };
};

export const segmentsOf = (reading: CommandReading): Segment[] => {
  expect(reading).toHaveProperty('analysis');
  const { analysis } = reading as Extract<CommandReading, { analysis: unknown }>;
  expect(analysis.nested).toEqual([]);
  expect(analysis.redirects).toEqual([]);
  expect(analysis.redirectAt).toEqual([]);
  expect(analysis.reads).toEqual([]);
  expect(analysis.readAt).toEqual([]);
  expect(analysis.at).toBe(0);
  expect(analysis.cwdAfter).toBe('none');
  for (const segment of analysis.segments) {
    expect(segment.cwdEffect).toBe('none');
    expect(segment.cwdBefore).toBe('none');
    expect(segment.cwdTrail).toEqual([]);
    expect(segment.opaque).toBe(false);
    expect(segment.commandIndex).toBe(0);
    expect(segment.effectiveIndex).toBe(0);
    expect(segment.strictIndex).toBe(0);
    expect(segment.wrapperPayloads).toEqual([]);
    expect(segment.wrappers).toEqual([]);
    expect(segment.wrapperWrites).toEqual([]);
    expect(segment.effects).toStrictEqual({ writes: [], reads: [], opaque: false });
    for (const word of segment.words) {
      expect(word.glob).toBeNull();
      expect(word.staticValue).toBe(word.literal ? word.value : null);
    }
  }
  return analysis.segments;
};

export const viewOf = (reading: CommandReading): ExpectedSegment[] =>
  segmentsOf(reading).map((segment) => ({
    text: segment.text,
    words: segment.words.map((word) => ({ value: word.value, literal: word.literal })),
    joint: segment.joint,
    unanalyzable: segment.unanalyzable,
    prefixEligible: segment.prefixEligible,
  }));

export const expectReading = (reading: CommandReading, expected: readonly ExpectedSegment[]): void => {
  expect(viewOf(reading)).toEqual(expected);
};

export const expectUnsupported = (reading: CommandReading, part: string): void => {
  expect(reading).toEqual({ unsupported: part });
};

export type PathSegment = ExpectedSegment & { readonly reads?: readonly string[]; readonly writes?: readonly string[] };

export type PathView = {
  readonly segments: ReadonlyArray<ExpectedSegment & { readonly reads: readonly string[]; readonly writes: readonly string[] }>;
  readonly redirects: ReadonlyArray<readonly [target: string, at: number]>;
};

export const host = (text: string, words: readonly ExpectedWord[], joint: Segment['joint'] = 'terminator'): ExpectedSegment => ({
  text,
  words,
  joint,
  unanalyzable: false,
  prefixEligible: false,
});

export const wordless = (text: string, joint: Segment['joint'] = 'terminator'): ExpectedSegment => ({
  text,
  words: [],
  joint,
  unanalyzable: false,
  prefixEligible: false,
});

export const paths = (segment: ExpectedSegment, found: { reads?: readonly string[]; writes?: readonly string[] }): PathSegment => ({ ...segment, ...found });

export const readerOf = async (edition: PowerShellEdition): Promise<(command: string) => CommandReading> => {
  const grammar = await loadPowerShellGrammar(installedPowerShellGrammarBytes());
  return createPowerShellReader({ grammar, commandName: commandNameOf(edition), edition });
};

const literalOf = (target: unknown): string => {
  expect(Object.keys(target as object)).toEqual(['literal']);
  expect(typeof (target as { literal: unknown }).literal).toBe('string');
  return (target as { literal: string }).literal;
};

export const pathViewOf = (reading: CommandReading): PathView => {
  expect(reading).toHaveProperty('analysis');
  const { analysis } = reading as Extract<CommandReading, { analysis: unknown }>;
  expect(analysis.nested).toEqual([]);
  expect(analysis.reads).toEqual([]);
  expect(analysis.readAt).toEqual([]);
  expect(analysis.at).toBe(0);
  expect(analysis.cwdAfter).toBe('none');
  expect(analysis.redirectAt.length).toBe(analysis.redirects.length);
  for (const segment of analysis.segments) {
    expect(segment.cwdEffect).toBe('none');
    expect(segment.cwdBefore).toBe('none');
    expect(segment.cwdTrail).toEqual([]);
    expect(segment.opaque).toBe(false);
    expect(segment.wrapperPayloads).toEqual([]);
    expect(segment.wrappers).toEqual([]);
    expect(segment.wrapperWrites).toEqual([]);
    expect(Object.keys(segment.effects).sort()).toEqual(['opaque', 'reads', 'writes']);
    expect(segment.effects.opaque).toBe(false);
  }
  return {
    segments: analysis.segments.map((segment) => ({
      text: segment.text,
      words: segment.words.map((word) => ({ value: word.value, literal: word.literal })),
      joint: segment.joint,
      unanalyzable: segment.unanalyzable,
      prefixEligible: segment.prefixEligible,
      reads: segment.effects.reads.map(literalOf),
      writes: segment.effects.writes.map(literalOf),
    })),
    redirects: analysis.redirects.map((target, index) => [literalOf(target), analysis.redirectAt[index] as number] as const),
  };
};

export const expectPaths = (reading: CommandReading, segments: readonly PathSegment[], redirects: ReadonlyArray<readonly [string, number]> = []): void => {
  expect(pathViewOf(reading)).toEqual({ segments: segments.map((segment) => ({ reads: [], writes: [], ...segment })), redirects });
};
