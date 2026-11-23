import { describe, expect, it } from 'vitest';
import { commandSpecsFor } from '@momonga/policy';
import type { CommandSpecs } from '@momonga/policy';
import { analyzeSource, looseRedirectsOf, readPathsOfSource, unanalysedPartOfSource } from '../src/command-dialect.ts';
import { globDirectory } from '../src/path-effects.ts';
import { STRUCTURAL_SPECS, allReadTargets, analyzeCommand, looseRedirectTargets, unanalysedPartOf } from '../src/shell.ts';
import { ALL_ROWS } from './decision-rows.ts';

const ROW_COMMANDS = [...new Set(ALL_ROWS.flatMap((row) => (row.command === undefined ? [] : [row.command])))];

const EXTRA_COMMANDS = [
  'echo "unterminated',
  'cat <<EOF\nx\nEOF',
  'echo a > out.txt',
  'cat < in.txt',
  'ls *.ts',
  'ls | grep x | wc -l',
  'cd x && rm y',
  'echo $(whoami)',
  '',
  '   \t ',
  'cat a a',
  'cat src/*.ts README.md',
  'sed -i s/a/b/ f',
  "python3 -c 'x'",
  'echo x >> log 2>&1 < in',
];

const COMMANDS = [...ROW_COMMANDS, ...EXTRA_COMMANDS];

const SPEC_TABLES: ReadonlyArray<readonly [string, CommandSpecs]> = [
  ['the default', STRUCTURAL_SPECS],
  ['darwin', commandSpecsFor('darwin')],
  ['linux', commandSpecsFor('linux')],
];

const readPathsToday = (command: string, specs: CommandSpecs): string[] => {
  const analysis = analyzeCommand(command, specs);
  if (analysis === null) return [];
  const paths = allReadTargets(analysis).flatMap((target): string[] => {
    if ('literal' in target) return [target.literal];
    if ('candidate' in target) return [target.candidate];
    if ('glob' in target) return [globDirectory(target.glob)];
    return [];
  });
  return [...new Set(paths)];
};

describe('a bash source is read exactly as the bash analyser reads its text', () => {
  it('covers every command text of the decision rows', () => {
    expect(ROW_COMMANDS.length).toBeGreaterThan(100);
    expect(ROW_COMMANDS).toContain('mkdir out');
    expect(ROW_COMMANDS).toContain('sed -n 1p f');
  });

  it('is given spec tables that read at least one command differently, so ignored specs would show', () => {
    expect(analyzeCommand('sed -i s/a/b/ f', commandSpecsFor('darwin'))).not.toEqual(analyzeCommand('sed -i s/a/b/ f', commandSpecsFor('linux')));
  });

  describe.each(SPEC_TABLES)('with the spec table %s', (_name, specs) => {
    it.each(COMMANDS)('analyzeSource equals analyzeCommand for %j', (command) => {
      expect(analyzeSource({ command }, specs)).toEqual(analyzeCommand(command, specs));
    });

    it.each(COMMANDS)('unanalysedPartOfSource equals unanalysedPartOf for %j', (command) => {
      expect(unanalysedPartOfSource({ command }, specs)).toBe(unanalysedPartOf(command, specs));
    });

    it.each(COMMANDS)('readPathsOfSource equals the read paths of the analysis for %j', (command) => {
      expect(readPathsOfSource({ command }, specs)).toEqual(readPathsToday(command, specs));
    });
  });

  it('distinguishes the darwin and linux spec tables through the source functions', () => {
    expect(analyzeSource({ command: 'sed -i s/a/b/ f' }, commandSpecsFor('darwin'))).not.toEqual(analyzeSource({ command: 'sed -i s/a/b/ f' }, commandSpecsFor('linux')));
  });

  it('reads a duplicated operand once and a glob as its directory', () => {
    expect(readPathsOfSource({ command: 'cat a a' }, commandSpecsFor('darwin'))).toEqual(['a']);
    expect(readPathsOfSource({ command: 'cat src/*.ts' }, commandSpecsFor('darwin'))).toEqual(['src']);
  });

  it.each(COMMANDS)('looseRedirectsOf is the raw-text fallback for %j', (command) => {
    expect(looseRedirectsOf({ command })).toEqual({ targets: looseRedirectTargets(command), writes: command.includes('>'), reads: command.includes('<') });
  });

  it('pins the raw-text fallback for one command', () => {
    expect(looseRedirectsOf({ command: 'echo x >> log 2>&1 < in' })).toEqual({ targets: ['log'], writes: true, reads: true });
    expect(looseRedirectsOf({ command: 'ls' })).toEqual({ targets: [], writes: false, reads: false });
  });

  it.each(COMMANDS)('without specs equals the structural specs for %j', (command) => {
    expect(analyzeSource({ command })).toEqual(analyzeSource({ command }, STRUCTURAL_SPECS));
    expect(unanalysedPartOfSource({ command })).toBe(unanalysedPartOfSource({ command }, STRUCTURAL_SPECS));
    expect(analyzeSource({ command })).toEqual(analyzeCommand(command));
    expect(unanalysedPartOfSource({ command })).toBe(unanalysedPartOf(command));
  });
});
