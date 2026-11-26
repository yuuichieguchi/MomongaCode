import { Language, Parser } from 'web-tree-sitter';
import type { TreeCursor } from 'web-tree-sitter';
import { isRecord, parseShippedManifest, sha256Hex } from '@momonga/foundation';

export const POWERSHELL_GRAMMAR_MANIFEST_ASSET = 'powershell-grammar-manifest.json';
export const POWERSHELL_RUNTIME_WASM_ASSET = 'web-tree-sitter.wasm';
export const POWERSHELL_GRAMMAR_WASM_ASSET = 'tree-sitter-powershell.wasm';

export type PowerShellGrammarBytes = { readonly runtime: Uint8Array; readonly grammar: Uint8Array };

export type PowerShellNode = {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly named: boolean;
  readonly missing: boolean;
  readonly field: string | null;
  readonly children: readonly PowerShellNode[];
};

export type PowerShellTree = { readonly root: PowerShellNode; readonly hasError: boolean };

export type PowerShellGrammar = {
  parse(text: string): PowerShellTree;
  nodeTypes(): string[];
};

export type PowerShellGrammarManifestEntry = { readonly asset: string; readonly sha256: string };

export type PowerShellGrammarManifest = {
  readonly runtime: PowerShellGrammarManifestEntry;
  readonly grammar: PowerShellGrammarManifestEntry;
};

export type PowerShellGrammarErrorReason = 'nesting-too-deep';

export class PowerShellGrammarError extends Error {
  readonly reason: PowerShellGrammarErrorReason | undefined;

  constructor(message: string, reason?: PowerShellGrammarErrorReason) {
    super(message);
    this.name = 'PowerShellGrammarError';
    this.reason = reason;
  }
}

export const POWERSHELL_TREE_DEPTH_LIMIT = 1000;

type RuntimeInitialisation = { readonly sha256: string; readonly done: Promise<void> };

let runtimeInitialisation: RuntimeInitialisation | undefined;

const initialiseRuntime = (runtime: Uint8Array): Promise<void> => {
  const sha256 = sha256Hex(runtime);
  if (runtimeInitialisation !== undefined) {
    if (runtimeInitialisation.sha256 !== sha256) return Promise.reject(new PowerShellGrammarError('the PowerShell parser runtime is already initialised from different bytes'));
    return runtimeInitialisation.done;
  }
  const initialisation: RuntimeInitialisation = {
    sha256,
    done: Parser.init({ wasmBinary: runtime }).catch((error: unknown) => {
      if (runtimeInitialisation === initialisation) runtimeInitialisation = undefined;
      throw error;
    }),
  };
  runtimeInitialisation = initialisation;
  return initialisation.done;
};

type PlainNode = { type: string; start: number; end: number; named: boolean; missing: boolean; field: string | null; children: PlainNode[] };

const plainTreeOf = (cursor: TreeCursor, hasError: boolean): PowerShellNode => {
  const plainAtCursor = (): PlainNode => ({
    type: cursor.nodeType,
    start: cursor.startIndex,
    end: cursor.endIndex,
    named: cursor.nodeIsNamed,
    missing: hasError && cursor.nodeIsMissing,
    field: cursor.currentFieldName,
    children: [],
  });
  const root: PlainNode = { ...plainAtCursor(), field: null };
  const ancestors: PlainNode[] = [root];
  const enter = (): void => {
    if (ancestors.length + 1 > POWERSHELL_TREE_DEPTH_LIMIT) throw new PowerShellGrammarError('nesting too deep', 'nesting-too-deep');
    const plain = plainAtCursor();
    (ancestors[ancestors.length - 1] as PlainNode).children.push(plain);
    ancestors.push(plain);
  };
  for (;;) {
    if (cursor.gotoFirstChild()) {
      enter();
      continue;
    }
    for (;;) {
      ancestors.pop();
      if (ancestors.length === 0) return root;
      if (cursor.gotoNextSibling()) {
        enter();
        break;
      }
      cursor.gotoParent();
    }
  }
};

const namedNodeTypesOf = (language: Language): string[] => {
  const types = new Set<string>();
  for (let id = 0; id < language.nodeTypeCount; id += 1) {
    const type = language.nodeTypeForId(id);
    if (type !== null && language.nodeTypeIsNamed(id) && language.nodeTypeIsVisible(id)) types.add(type);
  }
  return [...types].sort();
};

export const loadPowerShellGrammar = async (bytes: PowerShellGrammarBytes): Promise<PowerShellGrammar> => {
  await initialiseRuntime(bytes.runtime);
  const language = await Language.load(bytes.grammar);
  const parser = new Parser();
  parser.setLanguage(language);
  return {
    parse: (text) => {
      const tree = parser.parse(text);
      if (tree === null) throw new PowerShellGrammarError('the PowerShell parser returned no tree');
      try {
        const hasError = tree.rootNode.hasError;
        const cursor = tree.walk();
        try {
          return { root: plainTreeOf(cursor, hasError), hasError };
        } finally {
          cursor.delete();
        }
      } finally {
        tree.delete();
      }
    },
    nodeTypes: () => namedNodeTypesOf(language),
  };
};

const manifestEntryOf = (value: unknown, what: string): PowerShellGrammarManifestEntry => {
  if (!isRecord(value)) throw new PowerShellGrammarError(`the manifest ${POWERSHELL_GRAMMAR_MANIFEST_ASSET} has no ${what}`);
  const asset = value['asset'];
  const sha256 = value['sha256'];
  if (typeof asset !== 'string') throw new PowerShellGrammarError(`the manifest ${POWERSHELL_GRAMMAR_MANIFEST_ASSET} names no asset for the ${what}`);
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) throw new PowerShellGrammarError(`the manifest ${POWERSHELL_GRAMMAR_MANIFEST_ASSET} has no valid sha256 for the ${what}`);
  return { asset, sha256 };
};

export const parsePowerShellGrammarManifest = (text: string): PowerShellGrammarManifest => {
  const parsed = parseShippedManifest(text, POWERSHELL_GRAMMAR_MANIFEST_ASSET, (message) => new PowerShellGrammarError(message));
  if (!isRecord(parsed)) throw new PowerShellGrammarError(`the manifest ${POWERSHELL_GRAMMAR_MANIFEST_ASSET} is not a JSON object`);
  return { runtime: manifestEntryOf(parsed['runtime'], 'parser runtime'), grammar: manifestEntryOf(parsed['grammar'], 'grammar') };
};

const verifiedAsset = (asset: (name: string) => Uint8Array, entry: PowerShellGrammarManifestEntry): Uint8Array => {
  const bytes = asset(entry.asset);
  if (sha256Hex(bytes) !== entry.sha256) throw new PowerShellGrammarError(`the embedded asset ${entry.asset} does not match the checksum in ${POWERSHELL_GRAMMAR_MANIFEST_ASSET}: reinstall momonga`);
  return bytes;
};

export const embeddedPowerShellGrammarBytes = (asset: (name: string) => Uint8Array): PowerShellGrammarBytes => {
  const manifest = parsePowerShellGrammarManifest(new TextDecoder().decode(asset(POWERSHELL_GRAMMAR_MANIFEST_ASSET)));
  return { runtime: verifiedAsset(asset, manifest.runtime), grammar: verifiedAsset(asset, manifest.grammar) };
};
