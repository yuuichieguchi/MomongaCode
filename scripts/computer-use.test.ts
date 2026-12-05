import fs from 'node:fs';
import path from 'node:path';
import {
  COMPUTER_USE_APP_ARCHIVE_ASSET,
  COMPUTER_USE_APP_ARCHIVE_NAME,
  COMPUTER_USE_APP_MANIFEST_ASSET,
  sha256Hex,
} from '@momonga/foundation';
import { withTempDir } from '@momonga/testkit';
import { execFileSync } from '@momonga/testkit/child-process';
import { describe, expect, it } from 'vitest';
import { parseComputerUseManifest } from '../packages/foundation/src/platform/computer-use-asset.ts';
import {
  COMPUTER_USE_SOURCE_DIR,
  COMPUTER_USE_SOURCE_FILES,
  buildComputerUseAssets,
  computerUseCompileCommandOf,
  computerUseTargetOf,
} from './computer-use.ts';

describe('scripts/computer-use', () => {
  it('maps darwin, win32, and linux targets and refuses unsupported platforms cleanly', () => {
    expect(computerUseTargetOf('darwin', 'arm64')).toBe('darwin-arm64');
    expect(computerUseTargetOf('win32', 'x64')).toBe('win-x64');
    expect(computerUseTargetOf('linux', 'x64')).toBe('linux-x64');
    expect(computerUseTargetOf('linux', 'arm64')).toBe('linux-arm64');
    expect(() => computerUseTargetOf('freebsd', 'x64')).toThrow(/not for freebsd-x64/);
  });

  it('constructs a swiftc command with required public Apple frameworks and module cache path', () => {
    expect(COMPUTER_USE_SOURCE_FILES.some((file) => file.endsWith('/AppIcon.swift'))).toBe(true);
    const cmd = computerUseCompileCommandOf(['a.swift', 'b.swift'], '/tmp/out/macos-computer-use', 'darwin-arm64', '/tmp/modcache');
    expect(cmd.file).toBe('swiftc');
    expect(cmd.args).toContain('ScreenCaptureKit');
    expect(cmd.args).toContain('ApplicationServices');
    expect(cmd.args).toContain('AppKit');
    expect(cmd.args).toContain('CoreText');
    expect(cmd.args).toContain('ImageIO');
    expect(cmd.args).toContain('/tmp/modcache');
    expect(cmd.args).toContain('/tmp/out/macos-computer-use');
  });

  it('constructs a zig c++ cross-compile command for win-x64 with Windows UI Automation and GDI+ libraries', () => {
    const cmd = computerUseCompileCommandOf(['main.cpp'], '/tmp/out/windows-computer-use.exe', 'win-x64', '/tmp/modcache');
    expect(cmd.file).toBe('zig');
    expect(cmd.args).toContain('c++');
    expect(cmd.args).toContain('x86_64-windows-gnu');
    expect(cmd.args).toContain('-municode');
    expect(cmd.args).toContain('-lgdiplus');
    expect(cmd.args).toContain('-lole32');
    expect(cmd.args).toContain('-ldwmapi');
    expect(cmd.args).toContain('/tmp/out/windows-computer-use.exe');
  });

  it('constructs a static zig c++ cross-compile command for linux-x64 and linux-arm64', () => {
    const x64 = computerUseCompileCommandOf(['main.cpp'], '/tmp/out/linux-computer-use', 'linux-x64', '/tmp/modcache');
    expect(x64.file).toBe('zig');
    expect(x64.args).toContain('c++');
    expect(x64.args).toContain('x86_64-linux-musl');
    expect(x64.args).toContain('-static');
    expect(x64.args).toContain('-pthread');
    expect(x64.args).toContain('/tmp/out/linux-computer-use');

    const arm64 = computerUseCompileCommandOf(['main.cpp'], '/tmp/out/linux-computer-use', 'linux-arm64', '/tmp/modcache');
    expect(arm64.file).toBe('zig');
    expect(arm64.args).toContain('aarch64-linux-musl');
    expect(arm64.args).toContain('-static');
  });

  it('returns empty assets when target is unsupported', async () => {
    await expect(buildComputerUseAssets('/tmp/unused', 'freebsd-x64' as never)).resolves.toEqual({});
    await expect(buildComputerUseAssets('/tmp/unused', 'freebsd-x64' as never, { appArchive: '/tmp/unused.zip' })).resolves.toEqual({});
  });

  it('builds app-archive SEA assets and checksum manifest on darwin when given a pre-signed zip', async (ctx) => {
    if (process.platform !== 'darwin') return;
    const tmpDir = withTempDir(ctx);
    const workDir = path.join(tmpDir, 'work');
    const archivePath = path.join(tmpDir, 'signed.zip');
    const archiveBytes = Buffer.from('PK\x03\x04fake-signed-app-archive');
    fs.writeFileSync(archivePath, archiveBytes);

    const assets = await buildComputerUseAssets(workDir, 'darwin-arm64', { appArchive: archivePath });
    expect(Object.keys(assets).sort()).toEqual([COMPUTER_USE_APP_ARCHIVE_ASSET, COMPUTER_USE_APP_MANIFEST_ASSET].sort());
    expect(assets[COMPUTER_USE_APP_ARCHIVE_ASSET]).toBe(archivePath);

    const manifestText = fs.readFileSync(assets[COMPUTER_USE_APP_MANIFEST_ASSET] as string, 'utf8');
    const manifest = parseComputerUseManifest(manifestText);
    expect(manifest).toEqual({
      target: 'darwin-arm64',
      binary: {
        asset: COMPUTER_USE_APP_ARCHIVE_ASSET,
        sha256: sha256Hex(archiveBytes),
        size: archiveBytes.length,
        name: COMPUTER_USE_APP_ARCHIVE_NAME,
      },
    });
  });

  it('emits only high-resolution .icns PNG chunks to avoid macOS IconServices corruption of small chunks', (ctx) => {
    const swiftSource = fs.readFileSync(path.join(COMPUTER_USE_SOURCE_DIR, 'AppIcon.swift'), 'utf8');
    for (const forbidden of ['"icp4"', '"icp5"', '"icp6"', '"ic11"', '"ic04"', '"ic05"']) {
      expect(swiftSource).not.toContain(forbidden);
    }
    const expectedSpecs: Readonly<Record<string, number>> = {
      ic07: 128,
      ic08: 256,
      ic09: 512,
      ic10: 1024,
      ic13: 256,
      ic14: 512,
    };
    for (const tag of Object.keys(expectedSpecs)) {
      expect(swiftSource).toContain(`"${tag}"`);
    }

    const builtHelper = path.resolve(COMPUTER_USE_SOURCE_DIR, '..', '..', 'dist', 'computer-use', 'computer-use', 'macos-computer-use');
    if (process.platform === 'darwin' && fs.existsSync(builtHelper)) {
      const tmpDir = withTempDir(ctx);
      const icnsPath = path.join(tmpDir, 'AppIcon.icns');
      execFileSync(builtHelper, ['--write-icon', icnsPath]);
      const bytes = fs.readFileSync(icnsPath);
      expect(bytes.subarray(0, 4).toString('ascii')).toBe('icns');
      expect(bytes.readUInt32BE(4)).toBe(bytes.length);

      const actual: Array<[string, number, number]> = [];
      let offset = 8;
      while (offset < bytes.length) {
        const tag = bytes.subarray(offset, offset + 4).toString('ascii');
        const chunkLen = bytes.readUInt32BE(offset + 4);
        const payload = bytes.subarray(offset + 8, offset + chunkLen);
        // PNG signature + IHDR width/height at offsets 16..24
        expect(payload.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        const width = payload.readUInt32BE(16);
        const height = payload.readUInt32BE(20);
        actual.push([tag, width, height]);
        offset += chunkLen;
      }
      expect(actual).toEqual(Object.entries(expectedSpecs).map(([tag, size]) => [tag, size, size]));
    }
  });
});
