import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { nodeFileSystem, sha256Hex } from '@momonga/foundation';
import type { FileSystem } from '@momonga/foundation';
import { POWERSHELL_GRAMMAR_WASM_ASSET, POWERSHELL_RUNTIME_WASM_ASSET, embeddedPowerShellGrammarBytes } from '../../runtime/src/process/entry.ts';
import { POWERSHELL_GRAMMAR_MANIFEST_ASSET, loadPowerShellGrammar } from '../../tools/src/powershell/grammar.ts';
import type { SeaAssets } from '../src/sea-assets.ts';
import { powerShellGrammarSource } from '../src/powershell-grammar/host.ts';

const parts = { embeddedPowerShellGrammarBytes, POWERSHELL_RUNTIME_WASM_ASSET, POWERSHELL_GRAMMAR_WASM_ASSET };

const installedRuntimePath = (): string => createRequire(import.meta.url).resolve(`web-tree-sitter/${POWERSHELL_RUNTIME_WASM_ASSET}`);

const installedGrammarPath = (): string => path.join(path.dirname(createRequire(import.meta.url).resolve('tree-sitter-powershell/package.json')), POWERSHELL_GRAMMAR_WASM_ASSET);

const recordingFiles = (): { files: Pick<FileSystem, 'readFile'>; read: string[] } => {
  const read: string[] = [];
  const files = {
    readFile: ((file: string, ...rest: unknown[]) => {
      read.push(file);
      return (nodeFileSystem.readFile as (...args: unknown[]) => unknown)(file, ...rest);
    }) as FileSystem['readFile'],
  };
  return { files, read };
};

const failureOf = async (run: () => unknown): Promise<unknown> => {
  try {
    await run();
    return undefined;
  } catch (error) {
    return error;
  }
};

const RUNTIME = new TextEncoder().encode('runtime-wasm-bytes');
const GRAMMAR = new TextEncoder().encode('grammar-wasm-bytes');

const manifestBytes = (): Uint8Array =>
  new TextEncoder().encode(
    JSON.stringify({
      runtime: { asset: POWERSHELL_RUNTIME_WASM_ASSET, sha256: sha256Hex(RUNTIME) },
      grammar: { asset: POWERSHELL_GRAMMAR_WASM_ASSET, sha256: sha256Hex(GRAMMAR) },
    }),
  );

const fakeAssets = (served: Record<string, Uint8Array>): SeaAssets => ({
  present: (name) => served[name] !== undefined,
  raw: (name) => {
    const found = served[name];
    if (found === undefined) throw new Error(`no asset ${name}`);
    return found;
  },
});

const untouchableFiles = (): { files: Pick<FileSystem, 'readFile'>; read: string[] } => {
  const read: string[] = [];
  return { read, files: { readFile: (async (file: string) => (read.push(file), new Uint8Array())) as unknown as FileSystem['readFile'] } };
};

describe('the PowerShell grammar source of a source checkout (W7)', () => {
  it('returns bytes the grammar loader accepts, which parse Get-ChildItem without an error node', async () => {
    const bytes = await powerShellGrammarSource(parts, nodeFileSystem, undefined)();
    const grammar = await loadPowerShellGrammar(bytes);
    expect(grammar.parse('Get-ChildItem').hasError).toBe(false);
  });

  it('reads the installed web-tree-sitter runtime wasm and the tree-sitter-powershell grammar wasm', async () => {
    const { files, read } = recordingFiles();
    await powerShellGrammarSource(parts, files, undefined)();
    expect([...read].sort()).toEqual([installedRuntimePath(), installedGrammarPath()].sort());
  });

  it('rejects with the read error when a read fails', async () => {
    const readError = new Error('ENOENT: no such file');
    const files = { readFile: (async () => Promise.reject(readError)) as unknown as FileSystem['readFile'] };
    const error = await failureOf(() => powerShellGrammarSource(parts, files, undefined)());
    expect(error).toBe(readError);
  });
});

describe('the PowerShell grammar source of the single executable (W7)', () => {
  it('returns embeddedPowerShellGrammarBytes of the assets, the same bytes, and reads no file', async () => {
    const served = { [POWERSHELL_GRAMMAR_MANIFEST_ASSET]: manifestBytes(), [POWERSHELL_RUNTIME_WASM_ASSET]: RUNTIME, [POWERSHELL_GRAMMAR_WASM_ASSET]: GRAMMAR };
    const assets = fakeAssets(served);
    const { files, read } = untouchableFiles();
    const bytes = await powerShellGrammarSource(parts, files, assets)();
    expect(bytes).toEqual(embeddedPowerShellGrammarBytes(assets.raw));
    expect(Buffer.from(bytes.runtime).toString()).toBe('runtime-wasm-bytes');
    expect(Buffer.from(bytes.grammar).toString()).toBe('grammar-wasm-bytes');
    expect(read).toEqual([]);
  });

  const servedAssets = (): Record<string, Uint8Array> => ({ [POWERSHELL_GRAMMAR_MANIFEST_ASSET]: manifestBytes(), [POWERSHELL_RUNTIME_WASM_ASSET]: RUNTIME, [POWERSHELL_GRAMMAR_WASM_ASSET]: GRAMMAR });

  for (const name of [POWERSHELL_RUNTIME_WASM_ASSET, POWERSHELL_GRAMMAR_WASM_ASSET]) {
    it(`fails with the error of the asset reader when ${name} is missing from the single executable`, async () => {
      const served = servedAssets();
      const missingError = new Error(`no asset ${name}`);
      const assets: SeaAssets = {
        present: (asked) => asked !== name,
        raw: (asked) => {
          if (asked === name) throw missingError;
          return served[asked] ?? new Uint8Array();
        },
      };
      const { files, read } = untouchableFiles();
      const error = await failureOf(() => powerShellGrammarSource(parts, files, assets)());
      expect(error).toBe(missingError);
      expect(read).toEqual([]);
    });

    it(`fails with the committed checksum message when ${name} does not match the manifest`, async () => {
      const served = servedAssets();
      served[name] = new TextEncoder().encode('changed-wasm-bytes');
      const { files, read } = untouchableFiles();
      const error = await failureOf(() => powerShellGrammarSource(parts, files, fakeAssets(served))());
      expect((error as Error | undefined)?.message).toBe(`the embedded asset ${name} does not match the checksum in ${POWERSHELL_GRAMMAR_MANIFEST_ASSET}: reinstall momonga`);
      expect(read).toEqual([]);
    });
  }
});
