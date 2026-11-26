import { describe, expect, it } from 'vitest';
import { installedPowerShellGrammarBytes } from '../../../../scripts/powershell-grammar-assets.ts';
import { PowerShellGrammarError, loadPowerShellGrammar } from '../../src/powershell/grammar.ts';
import { PIPELINE, commandNamesOf, withRuntimeCustomSection } from './plain-tree.ts';

describe('two first loads of the PowerShell grammar started together with different runtime bytes, in a process that has loaded none before', () => {
  it('(⑦) the first resolves and parses, the second is refused with a PowerShellGrammarError', async () => {
    const bytes = installedPowerShellGrammarBytes();
    const [first, second] = await Promise.allSettled([loadPowerShellGrammar(bytes), loadPowerShellGrammar({ runtime: withRuntimeCustomSection(bytes.runtime), grammar: bytes.grammar })]);
    expect(second.status).toBe('rejected');
    expect(second.status === 'rejected' ? second.reason : undefined).toBeInstanceOf(PowerShellGrammarError);
    expect(first.status).toBe('fulfilled');
    if (first.status !== 'fulfilled') return;
    const tree = first.value.parse(PIPELINE);
    expect(tree.hasError).toBe(false);
    expect(commandNamesOf(PIPELINE, tree.root)).toEqual(['Get-ChildItem', 'Select-Object']);
  });
});
