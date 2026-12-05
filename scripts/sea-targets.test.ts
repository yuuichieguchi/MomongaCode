import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LINUX_SOCKET_GUARD_BINARY_ASSET, WINDOWS_KEEPER_BINARY_ASSET, sha256Hex } from '@momonga/foundation';
import {
  POWERSHELL_GRAMMAR_MANIFEST_ASSET,
  POWERSHELL_GRAMMAR_WASM_ASSET,
  POWERSHELL_RUNTIME_WASM_ASSET,
  parsePowerShellGrammarManifest,
} from '../packages/tools/src/powershell/grammar.ts';
import { buildPowerShellGrammarAssets } from './powershell-grammar-assets.ts';
import { SEA_NODE_VERSION, SEA_TARGETS, extractCommand, isSeaTargetName } from './node-runtime.ts';
import { SEA_ASSET_BUILDERS, buildSea, hostSeaTarget } from './sea.ts';
import { buildLinuxSocketGuardAssets } from './linux-socket-guard.ts';
import { buildPtyRelayAssets } from './pty-relay.ts';
import { buildMxcAssets } from './mxc-release.ts';
import { buildRipgrepAssets } from './ripgrep-release.ts';
import { buildComputerUseAssets } from './computer-use.ts';
import { buildWindowsKeeperAssets } from './windows-keeper.ts';
import { repoRoot } from './bundle.ts';
import { UNBOUNDED_BUILD_WAIT_MS } from './support/build-wait.ts';
import { createTempRoot, removeTempRoot } from './support/temp.ts';

const WEB_TREE_SITTER_0_27_2_WASM_SHA256 = '488beeff7adb7fd7e21e97cc29a43dc6d031977755eda892d6d96c7f456cfdec';
const TREE_SITTER_POWERSHELL_0_26_6_WASM_SHA256 = '9b95cfc95825e2c0a8f764bfeb030318c8a258165f41c413585e29ee3b6c1e19';

describe('SEA targets', () => {
  it('pins one sha256 per target for the pinned node version', () => {
    expect(SEA_NODE_VERSION).toBe('26.12.1');
    for (const target of Object.values(SEA_TARGETS)) expect(target.archiveSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(Object.values(SEA_TARGETS).map((target) => target.archiveSha256)).size).toBe(4);
  });

  it('names the release assets installers expect', () => {
    expect(Object.values(SEA_TARGETS).map((target) => target.assetName)).toEqual(['momonga-darwin-arm64', 'momonga-linux-x64', 'momonga-linux-arm64', 'momonga-win-x64.exe']);
  });

  it('extracts with the system archiver by absolute path on each build host', () => {
    const linuxTarball = SEA_TARGETS['linux-x64'];
    const windowsZip = SEA_TARGETS['win-x64'];
    expect(extractCommand(linuxTarball, '/c/a.tar.gz', '/c', 'darwin', {})).toEqual({ file: '/usr/bin/tar', args: ['-xzf', '/c/a.tar.gz', '-C', '/c'] });
    expect(extractCommand(linuxTarball, '/c/a.tar.gz', '/c', 'linux', {})).toEqual({ file: '/usr/bin/tar', args: ['-xzf', '/c/a.tar.gz', '-C', '/c'] });
    expect(extractCommand(windowsZip, '/c/a.zip', '/c', 'darwin', {})).toEqual({ file: '/usr/bin/tar', args: ['-xf', '/c/a.zip', '-C', '/c'] });
    expect(extractCommand(windowsZip, '/c/a.zip', '/c', 'linux', {})).toEqual({ file: '/usr/bin/unzip', args: ['-q', '-o', '/c/a.zip', '-d', '/c'] });
  });

  it('never picks up a tar from PATH on Windows: it uses the one in System32', () => {
    const env = { SystemRoot: 'C:\\Windows' };
    expect(extractCommand(SEA_TARGETS['win-x64'], 'a.zip', 'c', 'win32', env)).toEqual({ file: 'C:\\Windows\\System32\\tar.exe', args: ['-xf', 'a.zip', '-C', 'c'] });
    expect(extractCommand(SEA_TARGETS['linux-x64'], 'a.tar.gz', 'c', 'win32', env).file).toBe('C:\\Windows\\System32\\tar.exe');
    expect(() => extractCommand(SEA_TARGETS['win-x64'], 'a.zip', 'c', 'win32', {})).toThrow('SystemRoot');
  });

  it('maps the build host to a pinned runtime and rejects unpinned hosts', () => {
    expect(hostSeaTarget('darwin', 'arm64')).toBe('darwin-arm64');
    expect(hostSeaTarget('linux', 'x64')).toBe('linux-x64');
    expect(hostSeaTarget('win32', 'x64')).toBe('win-x64');
    expect(() => hostSeaTarget('linux', 'riscv64')).toThrow('no pinned node runtime');
    expect(isSeaTargetName('win-x64')).toBe(true);
    expect(isSeaTargetName('freebsd-x64')).toBe(false);
  });
});

describe('the assets of the single executable', () => {
  it('are built by one list of builders, the MXC executor and the PowerShell grammar among them, each building nothing for a target it has no row for', () => {
    expect(SEA_ASSET_BUILDERS).toEqual([buildRipgrepAssets, buildWindowsKeeperAssets, buildLinuxSocketGuardAssets, buildPtyRelayAssets, buildComputerUseAssets, buildMxcAssets, buildPowerShellGrammarAssets]);
  });

  it('(⑦) builds the PowerShell grammar for a Windows target as a manifest and the two wasm files of the pinned web-tree-sitter and tree-sitter-powershell versions, whose checksums it records', async () => {
    const root = createTempRoot();
    try {
      const assets = await buildPowerShellGrammarAssets(path.join(root, 'win-x64'), 'win-x64');
      expect(Object.keys(assets).sort()).toEqual([POWERSHELL_GRAMMAR_MANIFEST_ASSET, POWERSHELL_GRAMMAR_WASM_ASSET, POWERSHELL_RUNTIME_WASM_ASSET].sort());
      const manifest = parsePowerShellGrammarManifest(fs.readFileSync(assets[POWERSHELL_GRAMMAR_MANIFEST_ASSET] as string, 'utf8'));
      expect(manifest.runtime.asset).toBe(POWERSHELL_RUNTIME_WASM_ASSET);
      expect(manifest.grammar.asset).toBe(POWERSHELL_GRAMMAR_WASM_ASSET);
      const runtime = fs.readFileSync(assets[POWERSHELL_RUNTIME_WASM_ASSET] as string);
      const grammar = fs.readFileSync(assets[POWERSHELL_GRAMMAR_WASM_ASSET] as string);
      expect(manifest.runtime.sha256).toBe(sha256Hex(runtime));
      expect(manifest.grammar.sha256).toBe(sha256Hex(grammar));
      expect(sha256Hex(runtime)).toBe(WEB_TREE_SITTER_0_27_2_WASM_SHA256);
      expect(sha256Hex(grammar)).toBe(TREE_SITTER_POWERSHELL_0_26_6_WASM_SHA256);
    } finally {
      await removeTempRoot(root);
    }
  });

  it('builds no PowerShell grammar for a target that does not run Windows', async () => {
    const root = createTempRoot();
    try {
      for (const target of ['linux-x64', 'linux-arm64', 'darwin-arm64'] as const) {
        expect(await buildPowerShellGrammarAssets(path.join(root, target), target)).toEqual({});
      }
    } finally {
      await removeTempRoot(root);
    }
  });

  it('builds no MXC executor for a target that does not run Windows, without a download', async () => {
    const root = createTempRoot();
    try {
      for (const target of ['linux-x64', 'linux-arm64', 'darwin-arm64'] as const) {
        expect(await buildMxcAssets(path.join(root, target), target)).toEqual({});
      }
    } finally {
      await removeTempRoot(root);
    }
  });

  it('builds the assets of every builder into the one SEA config', () => {
    const source = fs.readFileSync(path.join(repoRoot, 'scripts', 'sea.ts'), 'utf8');
    expect(source).toMatch(/SEA_ASSET_BUILDERS\b[\s\S]*\(workDir, target\)/);
  });
});

describe.runIf(process.platform === 'darwin' && process.arch === 'arm64')('cross-built executables (not executed: the host cannot run them)', () => {
  let root = '';

  beforeAll(() => {
    root = createTempRoot();
  });

  afterAll(async () => {
    await removeTempRoot(root);
  });

  it.each([
    ['linux-x64', Buffer.from([0x7f, 0x45, 0x4c, 0x46]), 0, 1],
    ['win-x64', Buffer.from('MZ'), 1, 0],
  ] as const)('%s produces an executable with the right container format, the keeper manifest only where the target runs Windows and the socket guard manifest only where it runs Linux', async (target, magic, keeperManifests, socketGuardManifests) => {
    const output = path.join(root, `momonga-${target}`);
    await buildSea({ entry: `${repoRoot}test/fixtures/sea/entry.ts`, output, workDir: path.join(root, `work-${target}`), target });
    const head = Buffer.alloc(magic.length);
    const fd = fs.openSync(output, 'r');
    try {
      fs.readSync(fd, head, 0, magic.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    expect(head).toEqual(magic);
    const bytes = fs.readFileSync(output).toString('latin1');
    expect(bytes.split(`"binary":{"asset":"${WINDOWS_KEEPER_BINARY_ASSET}"`).length - 1).toBe(keeperManifests);
    expect(bytes.split(`"binary":{"asset":"${LINUX_SOCKET_GUARD_BINARY_ASSET}"`).length - 1).toBe(socketGuardManifests);
  }, UNBOUNDED_BUILD_WAIT_MS);
});
