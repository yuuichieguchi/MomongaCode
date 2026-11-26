import { spawnSync } from '@momonga/testkit/child-process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { productTestEnv, REAL_PROCESS_WAIT_MS } from '@momonga/testkit';
import { repoRoot } from './bundle.ts';
import { buildPowerShellGrammarAssets } from './powershell-grammar-assets.ts';
import { buildSea, hostSeaTarget } from './sea.ts';
import { UNBOUNDED_BUILD_WAIT_MS } from './support/build-wait.ts';
import { RUNS_MACOS_ARM64_ARTIFACTS } from './support/host.ts';
import { createTempRoot, removeTempRoot } from './support/temp.ts';

const ENTRY = `${repoRoot}scripts/support/powershell-grammar-sea-entry.ts`;
const PINNED_NODE_TYPES = `${repoRoot}packages/tools/test/powershell/node-types.json`;

const reachableNodeModules = (start: string): string[] => {
  const found: string[] = [];
  let directory = start;
  for (;;) {
    const candidate = path.join(directory, 'node_modules');
    if (fs.existsSync(candidate)) found.push(candidate);
    const parent = path.dirname(directory);
    if (parent === directory) return found;
    directory = parent;
  }
};

describe.skipIf(!RUNS_MACOS_ARM64_ARTIFACTS)('the PowerShell grammar inside a single executable', () => {
  let root = '';
  let binary = '';
  let workingDirectory = '';

  beforeAll(async () => {
    root = createTempRoot();
    const built = path.join(root, 'build', 'powershell-grammar-sea');
    const extraAssets = await buildPowerShellGrammarAssets(path.join(root, 'grammar-assets'), 'win-x64');
    await buildSea({ entry: ENTRY, output: built, workDir: path.join(root, 'work'), target: hostSeaTarget(), extraAssets });
    const isolated = path.join(root, 'isolated');
    fs.mkdirSync(isolated);
    binary = path.join(isolated, 'powershell-grammar-sea');
    fs.copyFileSync(built, binary);
    fs.chmodSync(binary, 0o755);
    workingDirectory = path.join(root, 'empty');
    fs.mkdirSync(workingDirectory);
  }, UNBOUNDED_BUILD_WAIT_MS);

  afterAll(async () => {
    await removeTempRoot(root);
  });

  it('(⑦) runs where no node_modules is reachable and no NODE_PATH is set', () => {
    expect(fs.readdirSync(workingDirectory)).toEqual([]);
    expect(reachableNodeModules(path.dirname(binary))).toEqual([]);
    expect(reachableNodeModules(workingDirectory)).toEqual([]);
    expect(productTestEnv({ PATH: '/usr/bin:/bin', HOME: root })['NODE_PATH']).toBeUndefined();
  });

  it('(⑦) initialises the parser and the grammar from its embedded bytes and parses synchronously afterwards', () => {
    const result = spawnSync(binary, [], { cwd: workingDirectory, encoding: 'utf8', timeout: REAL_PROCESS_WAIT_MS, env: productTestEnv({ PATH: '/usr/bin:/bin', HOME: root }) });
    const pinned = JSON.parse(fs.readFileSync(PINNED_NODE_TYPES, 'utf8')) as string[];
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
    expect(JSON.parse(result.stdout)).toEqual({ ok: true, hasError: [false, true], names: ['Get-ChildItem', 'Select-Object'], nodeTypeCount: pinned.length });
    expect(pinned.length).toBeGreaterThan(0);
    expect(fs.readdirSync(workingDirectory)).toEqual([]);
  });
});
