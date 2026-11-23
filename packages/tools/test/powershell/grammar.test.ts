import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '@momonga/foundation';
import { installedPowerShellGrammarBytes } from '@momonga/testkit';
import * as grammarModule from '../../src/powershell/grammar.ts';
import {
  POWERSHELL_GRAMMAR_MANIFEST_ASSET,
  POWERSHELL_GRAMMAR_WASM_ASSET,
  POWERSHELL_RUNTIME_WASM_ASSET,
  embeddedPowerShellGrammarBytes,
  loadPowerShellGrammar,
  parsePowerShellGrammarManifest,
} from '../../src/powershell/grammar.ts';
import type { PowerShellGrammar, PowerShellGrammarBytes } from '../../src/powershell/grammar.ts';
import { PIPELINE, commandNamesOf, nodesOf } from './plain-tree.ts';

const NODE_TYPES_FIXTURE = path.join(import.meta.dirname, 'node-types.json');
const HEAP_GROWTH_BOUND_BYTES = 16 * 1024 * 1024;
const REPEATED_PARSES = 2_000;
const WARM_UP_PARSES = 100;
const VITEST_DEFAULT_TEST_TIMEOUT_MS = 5_000;
const REPEATED_PARSES_TEST_TIMEOUT_MS = 12 * VITEST_DEFAULT_TEST_TIMEOUT_MS;

const externalBytes = (): number => {
  const usage = process.memoryUsage();
  return usage.arrayBuffers + usage.external;
};

describe('the PowerShell grammar parsed with the real web-tree-sitter', () => {
  let bytes: PowerShellGrammarBytes;
  let grammar: PowerShellGrammar;

  beforeAll(async () => {
    bytes = installedPowerShellGrammarBytes(import.meta.url);
    grammar = await loadPowerShellGrammar(bytes);
  });

  it('(⑦) parses a pipeline without an error', () => {
    const tree = grammar.parse(PIPELINE);
    expect(tree.hasError).toBe(false);
    expect(tree.root.type).toBe('program');
    expect(nodesOf(tree.root).filter((node) => node.type === 'command')).toHaveLength(2);
    expect(commandNamesOf(PIPELINE, tree.root)).toEqual(['Get-ChildItem', 'Select-Object']);
  });

  it.each(['Get-ChildItem | ', 'if ('])('(⑦) reports a syntax error in %j', (text) => {
    expect(grammar.parse(text).hasError).toBe(true);
  });

  it('(⑦) every node says whether it is named', () => {
    const tree = grammar.parse(PIPELINE);
    const nodes = nodesOf(tree.root);
    const commands = nodes.filter((node) => node.type === 'command');
    expect(commands).toHaveLength(2);
    expect([tree.root, ...commands].map((node) => node.named)).toEqual([true, true, true]);
    const bars = nodes.filter((node) => PIPELINE.slice(node.start, node.end) === '|' && node.children.length === 0);
    expect(bars).toHaveLength(1);
    expect(bars[0]?.named).toBe(false);
  });

  it('(⑦) a child knows the field it fills in its parent', () => {
    const tree = grammar.parse(PIPELINE);
    const nodes = nodesOf(tree.root);
    expect(tree.root.field).toBeNull();
    const commands = nodes.filter((node) => node.type === 'command');
    expect(commands).toHaveLength(2);
    for (const command of commands) {
      expect(command.children.filter((child) => child.field === 'command_name').map((child) => child.type)).toEqual(['command_name']);
    }
    const bar = nodes.find((node) => PIPELINE.slice(node.start, node.end) === '|' && node.children.length === 0);
    expect(bar?.field).toBeNull();
    const filled = nodes.flatMap((parent) => parent.children.filter((child) => child.field !== null).map((child) => `${parent.type} ${String(child.field)} ${child.type}`));
    expect(filled.sort()).toEqual([
      'command command_elements command_elements',
      'command command_elements command_elements',
      'command command_name command_name',
      'command command_name command_name',
    ]);
    const unfilled = nodes.filter((node) => node.field === null);
    expect(unfilled).toHaveLength(nodes.length - 4);
  });

  it('(⑦) every node carries named, missing and field with their JavaScript types', () => {
    const nodes = nodesOf(grammar.parse(PIPELINE).root);
    expect(nodes.length).toBeGreaterThan(2);
    const offenders = nodes.filter((node) => typeof node.named !== 'boolean' || typeof node.missing !== 'boolean' || !(node.field === null || typeof node.field === 'string'));
    expect(offenders.map((node) => node.type)).toEqual([]);
  });

  it('(⑦) reports a missing node as an error even where the tree holds no ERROR node', () => {
    const tree = grammar.parse('if ($a) { ');
    const nodes = nodesOf(tree.root);
    expect(tree.hasError).toBe(true);
    expect(nodes.filter((node) => node.type === 'ERROR')).toEqual([]);
    expect(nodes.filter((node) => node.missing === true).length).toBeGreaterThanOrEqual(1);
  });

  it('(⑦) parse is synchronous', () => {
    const result: unknown = grammar.parse(PIPELINE);
    expect(result).not.toBeInstanceOf(Promise);
    expect(typeof (result as { then?: unknown }).then).toBe('undefined');
  });

  it('(⑦) offsets are UTF-16 positions', () => {
    const text = "Write-Output 'あ𝒳'; git status";
    const tree = grammar.parse(text);
    expect(tree.hasError).toBe(false);
    expect(commandNamesOf(text, tree.root)).toEqual(['Write-Output', 'git']);
    expect(tree.root.start).toBe(0);
    expect(tree.root.end).toBe(text.length);
  });

  it('(⑦) the node types of the grammar are pinned', () => {
    const pinned = JSON.parse(fs.readFileSync(NODE_TYPES_FIXTURE, 'utf8')) as string[];
    expect(pinned, 'the pinned node types must be regenerated from tree-sitter-powershell 0.26.6').not.toEqual([]);
    const types = grammar.nodeTypes();
    expect(types).toEqual(pinned);
    expect(types).toEqual([...types].sort());
    expect(types).toEqual(expect.arrayContaining(['command', 'command_name', 'pipeline', 'program']));
  });

  it('(⑦) many parses do not grow the wasm heap without bound', () => {
    const line = 'Get-ChildItem -Path C:\\a | Where-Object { $_.Length -gt 10 } | Select-Object Name\n';
    const script = line.repeat(Math.ceil(2048 / line.length));
    expect(script.length).toBeGreaterThanOrEqual(2048);
    for (let index = 0; index < WARM_UP_PARSES; index += 1) expect(grammar.parse(script).hasError).toBe(false);
    const before = externalBytes();
    for (let index = WARM_UP_PARSES; index < REPEATED_PARSES; index += 1) grammar.parse(script);
    const growth = externalBytes() - before;
    expect(growth).toBeLessThan(HEAP_GROWTH_BOUND_BYTES);
    expect(commandNamesOf(PIPELINE, grammar.parse(PIPELINE).root)).toEqual(['Get-ChildItem', 'Select-Object']);
  }, REPEATED_PARSES_TEST_TIMEOUT_MS);

  it('(⑦) the product module reads no installed package: it exports no reader of the installed wasm files', () => {
    expect(Object.keys(grammarModule).filter((name) => /^installed/i.test(name))).toEqual([]);
  });

  it('(⑦) a wrong runtime or grammar is refused', async () => {
    await expect(loadPowerShellGrammar({ runtime: new Uint8Array([0, 1, 2]), grammar: bytes.grammar })).rejects.toThrow();
    await expect(loadPowerShellGrammar({ runtime: bytes.runtime, grammar: new Uint8Array([0, 1, 2]) })).rejects.toThrow();
  });
});

describe('the PowerShell grammar embedded in the single executable', () => {
  const RUNTIME = new TextEncoder().encode('runtime-wasm-bytes');
  const GRAMMAR = new TextEncoder().encode('grammar-wasm-bytes');

  const manifestText = (runtime: Uint8Array = RUNTIME, grammar: Uint8Array = GRAMMAR): string =>
    JSON.stringify({
      runtime: { asset: POWERSHELL_RUNTIME_WASM_ASSET, sha256: sha256Hex(runtime) },
      grammar: { asset: POWERSHELL_GRAMMAR_WASM_ASSET, sha256: sha256Hex(grammar) },
    });

  const assetsOf = (served: Record<string, Uint8Array>) => (name: string): Uint8Array => {
    const found = served[name];
    if (found === undefined) throw new Error(`no asset ${name}`);
    return found;
  };

  const changed = (bytes: Uint8Array): Uint8Array => {
    const copy = new Uint8Array(bytes);
    copy[0] = (copy[0] as number) ^ 1;
    return copy;
  };

  it('names the three assets', () => {
    expect([POWERSHELL_GRAMMAR_MANIFEST_ASSET, POWERSHELL_RUNTIME_WASM_ASSET, POWERSHELL_GRAMMAR_WASM_ASSET]).toEqual([
      'powershell-grammar-manifest.json',
      'web-tree-sitter.wasm',
      'tree-sitter-powershell.wasm',
    ]);
  });

  it('returns the bytes of both assets when their checksums match the manifest', () => {
    const asset = assetsOf({
      [POWERSHELL_GRAMMAR_MANIFEST_ASSET]: new TextEncoder().encode(manifestText()),
      [POWERSHELL_RUNTIME_WASM_ASSET]: RUNTIME,
      [POWERSHELL_GRAMMAR_WASM_ASSET]: GRAMMAR,
    });
    const bytes = embeddedPowerShellGrammarBytes(asset);
    expect(Buffer.from(bytes.runtime).toString()).toBe('runtime-wasm-bytes');
    expect(Buffer.from(bytes.grammar).toString()).toBe('grammar-wasm-bytes');
  });

  it.each([
    [POWERSHELL_RUNTIME_WASM_ASSET, changed(RUNTIME), GRAMMAR],
    [POWERSHELL_GRAMMAR_WASM_ASSET, RUNTIME, changed(GRAMMAR)],
  ])('throws naming %s when one of its bytes differs from the manifest', (name, runtime, grammar) => {
    const asset = assetsOf({
      [POWERSHELL_GRAMMAR_MANIFEST_ASSET]: new TextEncoder().encode(manifestText()),
      [POWERSHELL_RUNTIME_WASM_ASSET]: runtime,
      [POWERSHELL_GRAMMAR_WASM_ASSET]: grammar,
    });
    expect(() => embeddedPowerShellGrammarBytes(asset)).toThrow(name);
  });

  it('parses a well-formed manifest', () => {
    expect(parsePowerShellGrammarManifest(manifestText())).toEqual({
      runtime: { asset: POWERSHELL_RUNTIME_WASM_ASSET, sha256: sha256Hex(RUNTIME) },
      grammar: { asset: POWERSHELL_GRAMMAR_WASM_ASSET, sha256: sha256Hex(GRAMMAR) },
    });
  });

  it.each([
    ['malformed JSON', '{"runtime":'],
    ['a missing grammar', JSON.stringify({ runtime: { asset: POWERSHELL_RUNTIME_WASM_ASSET, sha256: 'a'.repeat(64) } })],
    ['a missing asset name', JSON.stringify({ runtime: { sha256: 'a'.repeat(64) }, grammar: { asset: POWERSHELL_GRAMMAR_WASM_ASSET, sha256: 'a'.repeat(64) } })],
    ['a sha256 of 63 hex characters', JSON.stringify({ runtime: { asset: POWERSHELL_RUNTIME_WASM_ASSET, sha256: 'a'.repeat(63) }, grammar: { asset: POWERSHELL_GRAMMAR_WASM_ASSET, sha256: 'a'.repeat(64) } })],
    ['a sha256 that is not hex', JSON.stringify({ runtime: { asset: POWERSHELL_RUNTIME_WASM_ASSET, sha256: 'a'.repeat(64) }, grammar: { asset: POWERSHELL_GRAMMAR_WASM_ASSET, sha256: 'g'.repeat(64) } })],
  ])('refuses a manifest with %s', (_case, text) => {
    expect(() => parsePowerShellGrammarManifest(text)).toThrow();
  });
});
