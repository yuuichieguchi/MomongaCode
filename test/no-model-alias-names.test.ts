import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SOURCE_SCAN_TEST_TIMEOUT_MS } from '@momonga/testkit';

vi.setConfig({ testTimeout: SOURCE_SCAN_TEST_TIMEOUT_MS });

const root = path.resolve(import.meta.dirname, '..');
const packagesDir = path.join(root, 'packages');

const TOKENS = [
  'modelAlias',
  'model_alias',
  'previousModelAlias',
  'AliasCapabilities',
  'AliasRoomFacts',
  'ModelAlias',
  'aliasRoomVerdict',
  'agentAlias',
  'models.aliases',
  'models.targets',
  "'aliases'",
  'model alias',
  '--alias',
  'alias ${',
  'the alias',
  'an alias',
  'no alias',
  'default alias',
  'aliases',
] as const;

type Token = (typeof TOKENS)[number];
type Increment = 'N1' | 'N2' | 'N3a' | 'N3b' | 'N4';
type Listed = { file: string; tokens: readonly Token[]; removedBy: Increment };

const LEGACY_KEY_TOKENS: readonly Token[] = ['modelAlias', 'previousModelAlias', 'model_alias'];

const LEGACY_KEY_FILES = ['packages/protocol/src/model-ref.ts', 'packages/store/src/schema.ts', 'packages/config/src/settings.ts'] as const;

const PERMANENT_FILES: readonly string[] = LEGACY_KEY_FILES;

const PERMANENT_FOR_COMMAND_AND_PATH_ALIASES: readonly string[] = [
  'packages/verify/src/path-model.ts',
  'packages/cli/src/tui/slash.ts',
  'packages/tools/src/powershell/names.ts',
  'packages/tools/src/powershell/parameters.ts',
  'scripts/windows-powershell-host.test.ts',
];

const PERMANENT_FOR_HIGHLIGHT_LANGUAGE_ALIASES: readonly string[] = ['packages/cli/src/tui/screen/highlight-core.d.ts', 'packages/cli/src/tui/screen/highlight.ts'];

const ALLOWED_UNTIL: readonly Listed[] = [];

const filesUnder = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesUnder(full);
    return entry.isFile() ? [full] : [];
  });

const GENERATED_BUNDLE_SUFFIX = '.generated.ts';

const scannedFiles = (): string[] =>
  [
    ...fs
      .readdirSync(packagesDir)
      .filter((name) => fs.existsSync(path.join(packagesDir, name, 'src')))
      .flatMap((name) => filesUnder(path.join(packagesDir, name, 'src'))),
    ...filesUnder(path.join(root, 'scripts')),
    ...filesUnder(path.join(root, 'site', 'docs')),
    path.join(root, 'README.md'),
  ].filter((file) => !file.endsWith(GENERATED_BUNDLE_SUFFIX));

const relative = (file: string): string => path.relative(root, file).split(path.sep).join('/');

const PERMANENT_FOR_RETIRED_FORMAT_REASONS: readonly string[] = ['packages/protocol/src/reliability.ts', 'packages/eval/src/transcript.ts'];

const isPermanent = (file: string, token: Token): boolean =>
  PERMANENT_FILES.includes(file) ||
  (token === 'aliases' && PERMANENT_FOR_COMMAND_AND_PATH_ALIASES.includes(file)) ||
  (token === 'aliases' && PERMANENT_FOR_HIGHLIGHT_LANGUAGE_ALIASES.includes(file)) ||
  (token === 'an alias' && PERMANENT_FOR_RETIRED_FORMAT_REASONS.includes(file));

const pairOf = (file: string, token: Token): string => `${file}: ${token}`;

const presentPairs = (): string[] =>
  scannedFiles()
    .flatMap((full) => {
      const text = fs.readFileSync(full, 'utf8');
      const file = relative(full);
      return TOKENS.filter((token) => text.includes(token) && !isPermanent(file, token)).map((token) => pairOf(file, token));
    })
    .sort();

const listedPairs = (): string[] => ALLOWED_UNTIL.flatMap((entry) => entry.tokens.map((token) => pairOf(entry.file, token))).sort();

const sourceOf = (file: string): string => {
  const full = path.join(root, file);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
};

describe('no model is called by an alias name any more (I-N9)', () => {
  it('a token of the list appears only in a permanently allowed file or in a file listed for a later increment', () => {
    const listed = new Set(listedPairs());
    expect(presentPairs().filter((pair) => !listed.has(pair))).toEqual([]);
  });

  it('the list holds only files that still contain their token, so it shrinks to empty', () => {
    const present = new Set(presentPairs());
    expect(listedPairs().filter((pair) => !present.has(pair))).toEqual([]);
    expect(listedPairs().length).toBe(new Set(listedPairs()).size);
  });

  it('the keys of an earlier build are named in three files: the decoder, the migration and the old-key sentences (I-N17)', () => {
    expect(['modelAlias', 'previousModelAlias'].filter((key) => !sourceOf('packages/protocol/src/model-ref.ts').includes(key))).toEqual([]);
    expect(sourceOf('packages/config/src/settings.ts')).toMatch(/path: \['models', 'targets'\], sentence: 'is not a setting any more/);
    const holders = scannedFiles()
      .filter((full) => LEGACY_KEY_TOKENS.some((token) => fs.readFileSync(full, 'utf8').includes(token)))
      .map(relative)
      .filter((file) => !(LEGACY_KEY_FILES as readonly string[]).includes(file))
      .sort();
    const listed = ALLOWED_UNTIL.filter((entry) => entry.tokens.some((token) => LEGACY_KEY_TOKENS.includes(token))).map((entry) => entry.file).sort();
    expect(holders).toEqual(listed);
  });
});
