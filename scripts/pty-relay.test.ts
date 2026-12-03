import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PTY_RELAY_BINARY_ASSET, PTY_RELAY_BINARY_NAME, PTY_RELAY_MANIFEST_ASSET, parsePtyRelayManifest, releaseTargetOf, sha256Hex } from '@momonga/foundation';
import type { ReleaseTargetName } from '@momonga/foundation';
import { UNBOUNDED_BUILD_WAIT_MS } from './support/build-wait.ts';
import { createTempRoot, removeTempRoot } from './support/temp.ts';
import { PTY_RELAY_SOURCE, PTY_RELAY_TARGETS, buildPtyRelayAssets, ptyRelayCompileCommandOf, ptyRelayTargetOf } from './pty-relay.ts';
import { SEA_ASSET_BUILDERS } from './sea.ts';

const HOST_TARGET = releaseTargetOf(process.platform, process.arch) as ReleaseTargetName;

describe('the terminal relay asset of the single executable', () => {
  let root = '';
  let built: Record<string, string> = {};

  beforeAll(async () => {
    root = fs.realpathSync(createTempRoot());
    built = await buildPtyRelayAssets(path.join(root, 'work-host'), HOST_TARGET, { kind: 'host' });
  }, UNBOUNDED_BUILD_WAIT_MS);

  afterAll(async () => {
    await removeTempRoot(root);
  });

  it('is built from the one C source for macOS on arm64 and both Linux targets, and for no Windows target', () => {
    expect(fs.existsSync(PTY_RELAY_SOURCE)).toBe(true);
    expect(PTY_RELAY_SOURCE.endsWith('native/pty-relay/relay.c')).toBe(true);
    expect(PTY_RELAY_TARGETS).toEqual({
      'darwin-arm64': { zigTarget: 'aarch64-macos' },
      'linux-x64': { zigTarget: 'x86_64-linux-musl' },
      'linux-arm64': { zigTarget: 'aarch64-linux-musl' },
    });
  });

  it('compiles statically for Linux, without -static for macOS, and with the host cc for development', () => {
    expect(ptyRelayCompileCommandOf('in.c', 'out', { kind: 'zig', zigTarget: 'x86_64-linux-musl' })).toEqual({
      file: 'zig',
      args: ['cc', '-target', 'x86_64-linux-musl', '-static', '-Os', '-s', '-Wall', '-Wextra', '-Werror', '-o', 'out', 'in.c'],
    });
    expect(ptyRelayCompileCommandOf('in.c', 'out', { kind: 'zig', zigTarget: 'aarch64-linux-musl' })).toEqual({
      file: 'zig',
      args: ['cc', '-target', 'aarch64-linux-musl', '-static', '-Os', '-s', '-Wall', '-Wextra', '-Werror', '-o', 'out', 'in.c'],
    });
    expect(ptyRelayCompileCommandOf('in.c', 'out', { kind: 'zig', zigTarget: 'aarch64-macos' })).toEqual({
      file: 'zig',
      args: ['cc', '-target', 'aarch64-macos', '-Os', '-s', '-Wall', '-Wextra', '-Werror', '-o', 'out', 'in.c'],
    });
    expect(ptyRelayCompileCommandOf('in.c', 'out', { kind: 'host' })).toEqual({ file: 'cc', args: ['-Os', '-s', '-Wall', '-Wextra', '-Werror', '-o', 'out', 'in.c'] });
  });

  it('for this host names exactly the manifest and the binary, and the manifest carries the binary hash, size and name', () => {
    expect(Object.keys(built).sort()).toEqual([PTY_RELAY_BINARY_ASSET, PTY_RELAY_MANIFEST_ASSET].sort());
    const binary = fs.readFileSync(built[PTY_RELAY_BINARY_ASSET] as string);
    expect(binary.length).toBeGreaterThan(0);
    expect(parsePtyRelayManifest(fs.readFileSync(built[PTY_RELAY_MANIFEST_ASSET] as string, 'utf8'))).toEqual({
      target: HOST_TARGET,
      binary: { asset: 'pty-relay', sha256: sha256Hex(binary), size: binary.length, name: 'momonga-pty-relay' },
    });
    expect(PTY_RELAY_BINARY_NAME).toBe('momonga-pty-relay');
    expect(fs.statSync(built[PTY_RELAY_BINARY_ASSET] as string).mode & 0o100).toBe(0o100);
  });

  it('builds no relay asset for Windows', async () => {
    expect(await buildPtyRelayAssets(path.join(root, 'work-windows'), 'win-x64')).toEqual({});
  });

  it('is one of the asset builders of the single executable', () => {
    expect(SEA_ASSET_BUILDERS).toContain(buildPtyRelayAssets);
  });
});

describe('the host target of the terminal relay build', () => {
  it('names the release target of a host it builds for, and refuses a host with no release target', () => {
    expect(ptyRelayTargetOf('linux', 'x64')).toBe('linux-x64');
    expect(() => ptyRelayTargetOf('freebsd', 'x64')).toThrow('the terminal relay is built for darwin-arm64, linux-x64, linux-arm64, not for freebsd-x64');
    expect(() => ptyRelayTargetOf('win32', 'x64')).toThrow('not for win-x64');
  });
});
