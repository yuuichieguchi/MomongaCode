import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SOURCE_SCAN_TEST_TIMEOUT_MS } from '@momonga/testkit';

vi.setConfig({ testTimeout: SOURCE_SCAN_TEST_TIMEOUT_MS });

const PACKAGES_DIR = path.resolve(import.meta.dirname, '..', '..');

const ALLOWED = ['policy/src/command-dialect.ts', 'policy/src/command-match.ts'];

const filesUnder = (directory: string): string[] =>
  fs
    .readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.generated.ts'))
    .map((name) => path.join(directory, name));

const sourceFiles = (): Array<{ file: string; text: string }> =>
  fs
    .readdirSync(PACKAGES_DIR)
    .map((name) => path.join(PACKAGES_DIR, name, 'src'))
    .filter((directory) => fs.existsSync(directory))
    .flatMap(filesUnder)
    .map((full) => ({ file: path.relative(PACKAGES_DIR, full).split(path.sep).join('/'), text: fs.readFileSync(full, 'utf8') }));

const readsSyntax = (text: string): boolean => /\.syntax\b/.test(text);

const filesReadingSyntax = (files: ReadonlyArray<{ file: string; text: string }>): string[] =>
  files
    .filter(({ text }) => readsSyntax(text))
    .map(({ file }) => file)
    .sort();

describe('J1: the syntax of a command is read only by the command dialect and the command matcher', () => {
  const files = sourceFiles();

  it('scans the sources of every package, decide.ts among them, so the scan is not vacuous', () => {
    const names = files.map(({ file }) => file);
    expect(names).toContain('policy/src/decide.ts');
    expect(names).toContain('policy/src/command-dialect.ts');
    expect(names.some((file) => file.endsWith('.generated.ts'))).toBe(false);
  });

  it('finds a planted read of .syntax and ignores a longer name, so the scan can fail', () => {
    const planted = [
      { file: 'x/src/planted.ts', text: "if (subject.syntax === 'powershell-core') return;" },
      { file: 'x/src/longer.ts', text: 'const a = subject.syntaxTree;' },
    ];
    expect(filesReadingSyntax(planted)).toEqual(['x/src/planted.ts']);
  });

  it('(⑥) reads .syntax only in command-dialect.ts and command-match.ts', () => {
    expect(filesReadingSyntax(files).filter((file) => !ALLOWED.includes(file))).toEqual([]);
  });

  it('(⑥) decide.ts names no PowerShell other than the approved reason', () => {
    const decide = files.find(({ file }) => file === 'policy/src/decide.ts');
    if (decide === undefined) throw new Error('policy/src/decide.ts is not among the scanned sources');
    const mentions = decide.text.match(/powershell/gi) ?? [];
    expect(mentions).toEqual(['PowerShell']);
    expect(decide.text).toContain("'PowerShell commands that no rule matches run inside the sandbox'");
  });
});
