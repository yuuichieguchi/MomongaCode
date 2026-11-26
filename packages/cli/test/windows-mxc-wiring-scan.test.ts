import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as tools from '@momonga/tools';

const ROOT = path.join(import.meta.dirname, '..', '..', '..');

const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');

const spanOf = (text: string, from: string, to: string): string => {
  const begin = text.indexOf(from);
  if (begin === -1) return `missing ${from}`;
  const end = text.indexOf(to, begin + from.length);
  if (end === -1) return `unterminated ${from}`;
  return text.slice(begin, end + to.length).replace(/\s+/g, ' ');
};

const sourceFilesUnder = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFilesUnder(full);
    return /\.(ts|mts|cts)$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : [];
  });

const productSources = (): Array<[string, string]> => {
  const packages = path.join(ROOT, 'packages');
  const roots = [
    ...fs
      .readdirSync(packages, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(packages, entry.name, 'src')))
      .map((entry) => path.join(packages, entry.name, 'src')),
    path.join(ROOT, 'scripts'),
  ];
  return roots.flatMap(sourceFilesUnder).map((file) => [path.relative(ROOT, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8')]);
};

describe('daemonEntries hands the runtime entry the MXC executable source and the grammar source (W3, W7)', () => {
  const entries = read('packages/cli/src/daemon/entries.ts');
  const handed = spanOf(entries, 'return runRuntimeEntry(io, {', '});');

  it('the MXC executable source is built from the embedded assets', () => {
    expect(entries.includes('const mxcExecutor = embeddedMxcExecutorSource();')).toBe(true);
  });

  it('mxcExecutor is passed when present', () => {
    expect(handed.includes(' ...(mxcExecutor === undefined ? {} : { mxcExecutor }), ')).toBe(true);
  });

  it('powerShellGrammar is the grammar source over the runtime entry and the file system', () => {
    expect(handed.includes(' powerShellGrammar: powerShellGrammarSource(entry, fileSystem), ')).toBe(true);
  });
});

describe('the oracle input of momonga evaluate carries the embedded MXC executable source (W9, S3)', () => {
  const ports = read('packages/cli/src/node-ports.ts');
  const input = spanOf(ports, 'const settingsWorkspaceSandbox = ', '\n};');

  it('node-ports.ts imports embeddedMxcExecutorSource statically', () => {
    expect(ports.includes("import { embeddedMxcExecutorSource } from './sandbox-executables/host.ts';")).toBe(true);
  });

  it('node-ports.ts has no dynamic import of the sandbox executables host', () => {
    expect(ports.includes("import('./sandbox-executables/host.ts')")).toBe(false);
  });

  it('settingsWorkspaceSandbox builds embeddedMxcExecutorSource()', () => {
    expect(input.includes(' const mxcExecutor = embeddedMxcExecutorSource(); ')).toBe(true);
  });

  it('settingsWorkspaceSandbox passes it into the oracle input when present', () => {
    expect(input.includes(' ...(mxcExecutor === undefined ? {} : { mxcExecutor }), ')).toBe(true);
  });
});

describe('the SEA asset reader is its own module (S3)', () => {
  it('sea-assets.ts exports seaAssets, which reads no asset outside a single executable', async () => {
    const module = (await import('../src/sea-assets.ts').catch(() => ({}))) as { seaAssets?: () => unknown };
    expect(typeof module.seaAssets).toBe('function');
    expect(module.seaAssets?.()).toBe(undefined);
  });

  it('sea-assets.ts declares the SeaAssets type', () => {
    const file = path.join(ROOT, 'packages/cli/src/sea-assets.ts');
    expect(fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('export type SeaAssets = ')).toBe(true);
  });

  it('no product source names seaKeeperAssets or EmbeddedKeeperAssets', () => {
    expect(productSources().filter(([, text]) => /\b(seaKeeperAssets|EmbeddedKeeperAssets)\b/.test(text)).map(([file]) => file)).toEqual([]);
  });
});

describe('one definition of where the installed grammar wasm files are (S4)', () => {
  const toolsRequire = createRequire(path.join(ROOT, 'packages/tools/package.json'));

  it('@momonga/tools exports installedPowerShellGrammarFiles, resolving both files from the tools package', () => {
    const files = (tools as Record<string, unknown>)['installedPowerShellGrammarFiles'] as (() => { runtime: string; grammar: string }) | undefined;
    expect(typeof files).toBe('function');
    expect(files?.()).toEqual({
      runtime: toolsRequire.resolve(`web-tree-sitter/${tools.POWERSHELL_RUNTIME_WASM_ASSET}`),
      grammar: path.join(path.dirname(toolsRequire.resolve('tree-sitter-powershell/package.json')), tools.POWERSHELL_GRAMMAR_WASM_ASSET),
    });
  });

  it('the tools package declares web-tree-sitter and tree-sitter-powershell', () => {
    const declared = (JSON.parse(read('packages/tools/package.json')) as { dependencies?: Record<string, string> }).dependencies ?? {};
    expect(['web-tree-sitter', 'tree-sitter-powershell'].every((name) => name in declared)).toBe(true);
  });

  for (const file of ['scripts/powershell-grammar-assets.ts', 'packages/cli/src/powershell-grammar/host.ts']) {
    it(`${file} uses installedPowerShellGrammarFiles()`, () => {
      expect(read(file).includes('installedPowerShellGrammarFiles()')).toBe(true);
    });
  }

  it('no product source outside the tools package resolves the installed grammar wasm paths', () => {
    const resolving = productSources()
      .filter(([file]) => !file.startsWith('packages/tools/src/'))
      .filter(([, text]) => /\bweb-tree-sitter\/|tree-sitter-powershell\/package\.json/.test(text))
      .map(([file]) => file);
    expect(resolving).toEqual([]);
  });
});

describe('one MxcExecutorSource type, declared in the runtime start and derived by the CLI from the entry (S5)', () => {
  const host = read('packages/cli/src/sandbox-executables/host.ts');
  const ports = read('packages/cli/src/node-ports.ts');

  it('MxcExecutorSource is declared once, in start-runtime-process.ts, and anywhere else only derived from the entry', () => {
    const declaring = productSources()
      .filter(([, text]) => /\btype MxcExecutorSource = (?!NonNullable<Parameters<RuntimeEntry\['runRuntimeEntry'\]>\[1\]\['mxcExecutor'\]>;)/.test(text))
      .map(([file]) => file);
    expect(declaring).toEqual(['packages/runtime/src/process/start-runtime-process.ts']);
  });

  it('the runtime index does not export MxcExecutorSource', () => {
    expect(/\bMxcExecutorSource\b/.test(read('packages/runtime/src/index.ts'))).toBe(false);
  });

  it('sandbox-executables/host.ts names the runtime entry through typeof import', () => {
    expect(host.includes("type RuntimeEntry = typeof import('@momonga/runtime/entry');")).toBe(true);
  });

  it('sandbox-executables/host.ts derives MxcExecutorSource from the mxcExecutor of runRuntimeEntry', () => {
    expect(/\btype MxcExecutorSource = NonNullable<Parameters<RuntimeEntry\['runRuntimeEntry'\]>\[1\]\['mxcExecutor'\]>;/.test(host)).toBe(true);
  });

  it('node-ports.ts takes MxcExecutorSource from ./sandbox-executables/host.ts', () => {
    expect(/import type \{[^}]*\bMxcExecutorSource\b[^}]*\} from '\.\/sandbox-executables\/host\.ts';/.test(ports)).toBe(true);
  });

  for (const [file, text] of [
    ['packages/cli/src/sandbox-executables/host.ts', host],
    ['packages/cli/src/node-ports.ts', ports],
  ] as const) {
    it(`${file} has no static import from @momonga/runtime`, () => {
      expect(/import\s+(type\s+)?[^;]*?from\s+'@momonga\/runtime(\/[^']*)?'/.test(text)).toBe(false);
    });

    it(`${file} writes out no second body of the type`, () => {
      expect(/\(\s*paths\s*:[^)]*,\s*locks\s*:[^)]*\)\s*=>\s*Promise<\(\)\s*=>\s*string>/.test(text)).toBe(false);
    });
  }
});
