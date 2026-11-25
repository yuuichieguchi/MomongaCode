import { createRequire } from 'node:module';
import path from 'node:path';
import { POWERSHELL_GRAMMAR_WASM_ASSET, POWERSHELL_RUNTIME_WASM_ASSET } from './grammar.ts';

export const installedPowerShellGrammarFiles = (): { runtime: string; grammar: string } => {
  const require = createRequire(import.meta.url);
  return {
    runtime: require.resolve(`web-tree-sitter/${POWERSHELL_RUNTIME_WASM_ASSET}`),
    grammar: path.join(path.dirname(require.resolve('tree-sitter-powershell/package.json')), POWERSHELL_GRAMMAR_WASM_ASSET),
  };
};
