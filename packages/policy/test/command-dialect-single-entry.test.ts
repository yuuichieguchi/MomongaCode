import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SOURCE_SCAN_TEST_TIMEOUT_MS } from '@momonga/testkit';

vi.setConfig({ testTimeout: SOURCE_SCAN_TEST_TIMEOUT_MS });

const PACKAGES_DIR = path.resolve(import.meta.dirname, '..', '..');

const BASH_READERS = ['analyzeCommand', 'unanalysedPartOf', 'looseRedirectTargets', 'readPathsOfCommand'] as const;

const ALLOWED: Readonly<Record<(typeof BASH_READERS)[number], readonly string[]>> = {
  analyzeCommand: ['policy/src/command-dialect.ts', 'policy/src/index.ts', 'policy/src/shell.ts'],
  unanalysedPartOf: ['policy/src/command-dialect.ts', 'policy/src/shell.ts'],
  looseRedirectTargets: ['policy/src/command-dialect.ts', 'policy/src/shell.ts'],
  readPathsOfCommand: [],
};

const filesUnder = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry): string[] => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return filesUnder(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.generated.ts') ? [full] : [];
  });

const sourceFiles = (): Array<{ file: string; text: string }> =>
  fs
    .readdirSync(PACKAGES_DIR)
    .map((name) => path.join(PACKAGES_DIR, name, 'src'))
    .filter((directory) => fs.existsSync(directory))
    .flatMap(filesUnder)
    .map((full) => ({ file: path.relative(PACKAGES_DIR, full).split(path.sep).join('/'), text: fs.readFileSync(full, 'utf8') }));

const mentions = (text: string, name: string): boolean => new RegExp(`\\b${name}\\b`).test(text);

const filesMentioning = (files: ReadonlyArray<{ file: string; text: string }>, name: string): string[] =>
  files
    .filter(({ text }) => mentions(text, name))
    .map(({ file }) => file)
    .sort();

describe('every analysis of a command text goes through the command dialect', () => {
  const files = sourceFiles();

  it('scans the sources of the policy and tools packages, so the scan is not vacuous', () => {
    const names = files.map(({ file }) => file);
    expect(names).toContain('policy/src/shell.ts');
    expect(names).toContain('tools/src/builtins/bash.ts');
    expect(names.some((file) => file.endsWith('.generated.ts'))).toBe(false);
  });

  it('finds a planted use and tells a longer name apart, so the scan can fail', () => {
    const planted = [
      { file: 'x/src/planted.ts', text: 'const a = analyzeCommand(command);' },
      { file: 'x/src/longer.ts', text: 'const b = unanalysedPartOfSource(source);' },
    ];
    expect(filesMentioning(planted, 'analyzeCommand')).toEqual(['x/src/planted.ts']);
    expect(filesMentioning(planted, 'unanalysedPartOf')).toEqual([]);
  });

  it('names readPathsOfCommand nowhere', () => {
    expect(filesMentioning(files, 'readPathsOfCommand')).toEqual([]);
  });

  it.each(BASH_READERS)('names %s only where the dialect allows it', (name) => {
    expect(filesMentioning(files, name).filter((file) => !ALLOWED[name].includes(file))).toEqual([]);
  });
});
