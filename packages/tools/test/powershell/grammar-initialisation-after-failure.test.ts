import { describe, expect, it } from 'vitest';
import { installedPowerShellGrammarBytes } from '../../../../scripts/powershell-grammar-assets.ts';
import { loadPowerShellGrammar } from '../../src/powershell/grammar.ts';
import { PIPELINE, commandNamesOf } from './plain-tree.ts';

describe('a first load of the PowerShell grammar from an invalid runtime, in a process that has loaded none before', () => {
  it('(⑦) is refused, and a later load from valid bytes succeeds and parses', async () => {
    const bytes = installedPowerShellGrammarBytes();
    await expect(loadPowerShellGrammar({ runtime: new Uint8Array([0, 1, 2]), grammar: bytes.grammar })).rejects.toThrow();
    const grammar = await loadPowerShellGrammar(bytes);
    const tree = grammar.parse(PIPELINE);
    expect(tree.hasError).toBe(false);
    expect(commandNamesOf(PIPELINE, tree.root)).toEqual(['Get-ChildItem', 'Select-Object']);
  });
});
