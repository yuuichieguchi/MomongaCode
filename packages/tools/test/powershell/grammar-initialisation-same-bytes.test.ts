import { describe, expect, it } from 'vitest';
import { installedPowerShellGrammarBytes } from '../../../../scripts/powershell-grammar-assets.ts';
import { loadPowerShellGrammar } from '../../src/powershell/grammar.ts';
import { PIPELINE, commandNamesOf } from './plain-tree.ts';

describe('two first loads of the PowerShell grammar started together, in a process that has loaded none before', () => {
  it('(⑦) both resolve with the same runtime bytes and both returned grammars parse', async () => {
    const bytes = installedPowerShellGrammarBytes();
    const [first, second] = await Promise.all([loadPowerShellGrammar(bytes), loadPowerShellGrammar({ runtime: new Uint8Array(bytes.runtime), grammar: bytes.grammar })]);
    for (const grammar of [first, second, first]) {
      const tree = grammar.parse(PIPELINE);
      expect(tree.hasError).toBe(false);
      expect(commandNamesOf(PIPELINE, tree.root)).toEqual(['Get-ChildItem', 'Select-Object']);
    }
  });
});
