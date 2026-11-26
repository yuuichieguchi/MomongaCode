import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SOURCE_SCAN_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { ROOT, relativeOf } from './support/source-scan.ts';

vi.setConfig({ testTimeout: SOURCE_SCAN_TEST_TIMEOUT_MS });

const filesBelow = (directory: string): string[] =>
  fs.existsSync(directory)
    ? fs
        .readdirSync(directory, { recursive: true, encoding: 'utf8' })
        .filter((entry) => !entry.split(path.sep).includes('node_modules'))
        .map((entry) => path.join(directory, entry))
        .filter((file) => fs.statSync(file).isFile())
    : [];

const packageSourceDirectories = (): string[] =>
  fs
    .readdirSync(path.join(ROOT, 'packages'))
    .map((name) => path.join(ROOT, 'packages', name, 'src'))
    .filter((directory) => fs.existsSync(directory));

const scannedFiles = (): string[] => [
  ...packageSourceDirectories().flatMap(filesBelow),
  ...filesBelow(path.join(ROOT, 'scripts')).filter((file) => !file.endsWith('.test.ts')),
  ...filesBelow(path.join(ROOT, 'native')),
  ...filesBelow(path.join(ROOT, 'site', 'docs')),
  ...['THIRD-PARTY-NOTICES.md', 'README.md', 'SECURITY.md'].map((name) => path.join(ROOT, name)).filter((file) => fs.existsSync(file)),
];

const COMMAND_POLICY_FILES: ReadonlySet<string> = new Set(['packages/policy/src/command-specs.ts', 'packages/runtime/src/process/rule-verifier-thread-code.generated.ts']);

const COMMAND_POLICY_RULE = /define\(\{ names: \[\\?"?'?busybox\\?"?'?\], neverPrefix: true, wrapper: WRAPPED\(\)/gi;

describe('BusyBox is not part of the product', () => {
  it('scans the product sources, the build scripts, the native sources, the notices, the README and the docs', () => {
    const scanned = scannedFiles().map(relativeOf);
    expect(scanned).toContain('packages/cli/src/sandbox-executables/host.ts');
    expect(scanned).toContain('scripts/sea.ts');
    expect(scanned).toContain('THIRD-PARTY-NOTICES.md');
    expect(scanned).toContain('README.md');
    expect(scanned).toContain('SECURITY.md');
    expect(scanned).toContain('site/docs/guide.md');
  });

  it('names BusyBox in no file of the product, in any letter case', () => {
    const naming = scannedFiles()
      .map((file) => ({ file: relativeOf(file), text: fs.readFileSync(file).toString('latin1') }))
      .map(({ file, text }) => ({ file, text: COMMAND_POLICY_FILES.has(file) ? text.replace(COMMAND_POLICY_RULE, '') : text }))
      .filter(({ text }) => /busybox/i.test(text))
      .map(({ file }) => file);
    expect(naming).toEqual([]);
  });

  it('keeps the command policy that treats a busybox command line as a wrapper, the one mention that is not the bundled program', () => {
    for (const file of COMMAND_POLICY_FILES) expect(fs.readFileSync(path.join(ROOT, file), 'latin1').match(COMMAND_POLICY_RULE)).toHaveLength(1);
  });
});
