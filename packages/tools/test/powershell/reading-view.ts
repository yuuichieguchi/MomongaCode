import { expect } from 'vitest';
import type { CommandReading, Segment } from '@momonga/policy';
import { installedPowerShellGrammarBytes } from '../../../../scripts/powershell-grammar-assets.ts';
import { loadPowerShellGrammar } from '../../src/powershell/grammar.ts';
import type { PowerShellGrammar } from '../../src/powershell/grammar.ts';
import { createPowerShellReader } from '../../src/powershell/analysis.ts';
import { commandNameOf } from '../../src/powershell/names.ts';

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
  return { grammar, read: createPowerShellReader({ grammar, commandName: commandNameOf('core') }) };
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
