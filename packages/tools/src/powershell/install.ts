import { installPowerShellParser } from '@momonga/policy';
import type { CommandSyntax } from '@momonga/policy';
import { createPowerShellReader } from './analysis.ts';
import type { PowerShellEdition } from './edition.ts';
import type { PowerShellGrammar } from './grammar.ts';
import { commandNameOf, ruleNamesOf } from './names.ts';

const EDITION_OF: Readonly<Record<CommandSyntax, PowerShellEdition>> = { 'powershell-core': 'core', 'powershell-desktop': 'desktop' };

export const installPowerShellAnalysis = (grammar: PowerShellGrammar): void => {
  const readers = {
    core: createPowerShellReader({ grammar, commandName: commandNameOf('core'), edition: 'core' }),
    desktop: createPowerShellReader({ grammar, commandName: commandNameOf('desktop'), edition: 'desktop' }),
  } as const;
  installPowerShellParser({
    read: (command, syntax) => readers[EDITION_OF[syntax]](command),
    commandName: (text, syntax) => commandNameOf(EDITION_OF[syntax])(text),
    ruleNames: (word, syntax) => ruleNamesOf(EDITION_OF[syntax])(word),
  });
};
