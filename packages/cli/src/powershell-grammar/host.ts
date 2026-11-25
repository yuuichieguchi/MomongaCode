import type { FileSystem } from '@momonga/foundation';
import { seaAssets } from '../sea-assets.ts';
import type { SeaAssets } from '../sea-assets.ts';

type RuntimeEntry = typeof import('@momonga/runtime/entry');

type PowerShellGrammarSource = NonNullable<Parameters<RuntimeEntry['runRuntimeEntry']>[1]['powerShellGrammar']>;

type GrammarParts = Pick<RuntimeEntry, 'embeddedPowerShellGrammarBytes'>;

export const powerShellGrammarSource = (
  { embeddedPowerShellGrammarBytes }: GrammarParts,
  files: Pick<FileSystem, 'readFile'>,
  assets: SeaAssets | undefined = seaAssets(),
): PowerShellGrammarSource => {
  if (assets !== undefined) return () => embeddedPowerShellGrammarBytes(assets.raw);
  return async () => {
    const { installedPowerShellGrammarFiles } = await import('@momonga/tools');
    const installed = installedPowerShellGrammarFiles();
    const [runtime, grammar] = await Promise.all([files.readFile(installed.runtime), files.readFile(installed.grammar)]);
    return { runtime, grammar };
  };
};
