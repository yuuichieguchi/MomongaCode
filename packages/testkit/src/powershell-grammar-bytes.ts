import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export type InstalledPowerShellGrammarBytes = { runtime: Uint8Array; grammar: Uint8Array };

export const installedPowerShellGrammarBytes = (from: string | URL): InstalledPowerShellGrammarBytes => {
  const require = createRequire(from);
  return {
    runtime: fs.readFileSync(require.resolve('web-tree-sitter/web-tree-sitter.wasm')),
    grammar: fs.readFileSync(path.join(path.dirname(require.resolve('tree-sitter-powershell/package.json')), 'tree-sitter-powershell.wasm')),
  };
};
