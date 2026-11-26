import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.join(import.meta.dirname, '..');

const PACKAGES = path.join(ROOT, 'packages');

const GRAMMAR_START = 'packages/runtime/src/process/powershell-grammar-start.ts';

const sourceFilesUnder = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFilesUnder(full);
    return /\.(ts|tsx|mts|cts)$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : [];
  });

const sources = (): Map<string, string> =>
  new Map(
    fs
      .readdirSync(PACKAGES, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(PACKAGES, entry.name, 'src')))
      .flatMap((entry) => sourceFilesUnder(path.join(PACKAGES, entry.name, 'src')))
      .map((file) => [path.relative(ROOT, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8')] as const),
  );

const callersOf = (name: string): string[] =>
  [...sources()]
    .filter(([, text]) => new RegExp(`(?<![\\w.])${name}\\(`).test(text))
    .map(([file]) => file)
    .sort();

type Importer = { file: string; typeOnly: boolean };

const importersOf = (target: string): Importer[] => {
  const found: Importer[] = [];
  for (const [file, text] of sources()) {
    for (const match of text.matchAll(/import\s+(type\s+)?[^;]*?from\s+'([^']+)'|import\(\s*'([^']+)'\s*\)/g)) {
      const specifier = match[2] ?? match[3] ?? '';
      if (!specifier.startsWith('.')) continue;
      const resolved = path.relative(ROOT, path.resolve(ROOT, path.dirname(file), specifier)).split(path.sep).join('/');
      if (resolved === target) found.push({ file, typeOnly: match[1] !== undefined });
    }
  }
  return found.sort((a, b) => (a.file === b.file ? Number(a.typeOnly) - Number(b.typeOnly) : a.file < b.file ? -1 : 1));
};

const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');

describe('the PowerShell grammar is loaded and installed only by the runtime start (T7, W7)', () => {
  it('installPowerShellAnalysis( is called only in powershell-grammar-start.ts', () => {
    expect(callersOf('installPowerShellAnalysis')).toEqual([GRAMMAR_START]);
  });

  it('loadPowerShellGrammar( is called only in powershell-grammar-start.ts', () => {
    expect(callersOf('loadPowerShellGrammar')).toEqual([GRAMMAR_START]);
  });

  it('powershell-grammar-start.ts is loaded only by start-runtime-process.ts; entry.ts takes a type from it only', () => {
    expect(importersOf(GRAMMAR_START)).toEqual([
      { file: 'packages/runtime/src/process/entry.ts', typeOnly: true },
      { file: 'packages/runtime/src/process/start-runtime-process.ts', typeOnly: false },
      { file: 'packages/runtime/src/process/start-runtime-process.ts', typeOnly: true },
    ]);
  });

  for (const entry of ['packages/gateway/src/entry.ts', 'packages/runtime/src/process/rule-verifier-thread.ts']) {
    it(`${entry} imports neither the grammar start nor the grammar loading and installing`, () => {
      const text = read(entry);
      expect(text.includes('powershell-grammar-start')).toBe(false);
      expect(text.includes('installPowerShellAnalysis')).toBe(false);
      expect(text.includes('loadPowerShellGrammar')).toBe(false);
    });
  }

  it('the bundled rule-verifier thread code carries neither the grammar loading nor the installing', () => {
    const bundled = read('packages/runtime/src/process/rule-verifier-thread-code.generated.ts');
    expect(bundled.includes('installPowerShellAnalysis')).toBe(false);
    expect(bundled.includes('loadPowerShellGrammar')).toBe(false);
    expect(bundled.includes('web-tree-sitter')).toBe(false);
  });
});
