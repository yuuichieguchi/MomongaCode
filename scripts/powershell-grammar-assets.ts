import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { sha256Hex } from '@momonga/foundation';
import type { ReleaseTargetName } from '@momonga/foundation';
import {
  POWERSHELL_GRAMMAR_MANIFEST_ASSET,
  POWERSHELL_GRAMMAR_WASM_ASSET,
  POWERSHELL_RUNTIME_WASM_ASSET,
} from '../packages/tools/src/powershell/grammar.ts';
import type { PowerShellGrammarBytes, PowerShellGrammarManifest } from '../packages/tools/src/powershell/grammar.ts';

export const installedPowerShellGrammarBytes = (): PowerShellGrammarBytes => {
  const require = createRequire(import.meta.url);
  return {
    runtime: fs.readFileSync(require.resolve(`web-tree-sitter/${POWERSHELL_RUNTIME_WASM_ASSET}`)),
    grammar: fs.readFileSync(path.join(path.dirname(require.resolve('tree-sitter-powershell/package.json')), POWERSHELL_GRAMMAR_WASM_ASSET)),
  };
};

const WINDOWS_TARGETS: readonly ReleaseTargetName[] = ['win-x64'];

export const buildPowerShellGrammarAssets = async (workDir: string, target: ReleaseTargetName): Promise<Record<string, string>> => {
  if (!WINDOWS_TARGETS.includes(target)) return {};
  const bytes = installedPowerShellGrammarBytes();
  const directory = path.join(workDir, 'powershell-grammar');
  fs.mkdirSync(directory, { recursive: true });
  const runtimeFile = path.join(directory, POWERSHELL_RUNTIME_WASM_ASSET);
  const grammarFile = path.join(directory, POWERSHELL_GRAMMAR_WASM_ASSET);
  fs.writeFileSync(runtimeFile, bytes.runtime);
  fs.writeFileSync(grammarFile, bytes.grammar);
  const manifest: PowerShellGrammarManifest = {
    runtime: { asset: POWERSHELL_RUNTIME_WASM_ASSET, sha256: sha256Hex(bytes.runtime) },
    grammar: { asset: POWERSHELL_GRAMMAR_WASM_ASSET, sha256: sha256Hex(bytes.grammar) },
  };
  const manifestFile = path.join(directory, POWERSHELL_GRAMMAR_MANIFEST_ASSET);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  return { [POWERSHELL_GRAMMAR_MANIFEST_ASSET]: manifestFile, [POWERSHELL_RUNTIME_WASM_ASSET]: runtimeFile, [POWERSHELL_GRAMMAR_WASM_ASSET]: grammarFile };
};
