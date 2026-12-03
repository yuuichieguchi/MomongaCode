import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PTY_RELAY_BINARY_ASSET, PTY_RELAY_MANIFEST_ASSET, PtyRelayDistributionError, sha256Hex } from '@momonga/foundation';
import { createTempDir, testKernelLock, testLocks } from '@momonga/testkit';
import { hostExtractedPtyRelay, nodeSourceKeeperFiles } from '../src/node-ports.ts';
import { prebuiltPtyRelay } from '../src/keeper/source.ts';
import type { PrebuiltPorts } from '../src/keeper/source.ts';
import { ptyRelaySourceOf } from '../src/pty-relay/host.ts';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const rootOf = (): string => {
  const dir = createTempDir();
  dirs.push(dir);
  return dir;
};

const BINARY = new TextEncoder().encode('terminal relay bytes');
const SHA = sha256Hex(BINARY);
const MANIFEST = JSON.stringify({ target: 'darwin-arm64', binary: { asset: PTY_RELAY_BINARY_ASSET, sha256: SHA, size: BINARY.length, name: 'momonga-pty-relay' } });

const writesRelay = (builtDirectory: string): void => {
  const directory = path.join(builtDirectory, 'pty-relay');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, PTY_RELAY_BINARY_ASSET), BINARY);
  fs.writeFileSync(path.join(directory, PTY_RELAY_MANIFEST_ASSET), MANIFEST);
};

const BUILDER = '/repo/scripts/pty-relay.ts';

const portsOf = (root: string, target = 'darwin-arm64'): PrebuiltPorts => ({
  builtDirectory: path.join(root, 'dist', 'pty-relay'),
  builder: BUILDER,
  target,
  executablesRoot: path.join(root, 'executables'),
  files: nodeSourceKeeperFiles,
  random: { hex: () => 'abcdef0123456789' },
  lock: testKernelLock(),
});

describe('the terminal relay of a from-source run is the one the packaging step built', () => {
  it('is kept under the executables area by its checksum as a file its owner can run, and checked before every start', async () => {
    const root = rootOf();
    writesRelay(path.join(root, 'dist', 'pty-relay'));
    const check = await prebuiltPtyRelay(portsOf(root))();
    const file = check();

    expect(file).toBe(path.join(root, 'executables', `pty-relay-${SHA.slice(0, 16)}`, 'momonga-pty-relay'));
    expect(fs.statSync(file).mode & 0o100).toBe(0o100);
    expect(check()).toBe(file);
    fs.writeFileSync(file, 'other bytes');
    expect(() => check()).toThrow(PtyRelayDistributionError);
  });

  it('refuses a start with no built relay, with one sentence that names the build, and compiles nothing', async () => {
    const root = rootOf();
    const manifest = path.join(root, 'dist', 'pty-relay', 'pty-relay', PTY_RELAY_MANIFEST_ASSET);
    await expect(prebuiltPtyRelay(portsOf(root))()).rejects.toThrow(`the terminal relay executable is not built: ${manifest} is missing; the packaging step builds it with node ${BUILDER}`);
  });

  it('refuses a relay built for another OS or architecture and extracts nothing', async () => {
    const root = rootOf();
    writesRelay(path.join(root, 'dist', 'pty-relay'));
    const manifest = path.join(root, 'dist', 'pty-relay', 'pty-relay', PTY_RELAY_MANIFEST_ASSET);
    await expect(prebuiltPtyRelay(portsOf(root, 'linux-x64'))()).rejects.toThrow(
      `the terminal relay executable is built for darwin-arm64, not linux-x64: ${manifest}; rebuild it with node ${BUILDER}`,
    );
    expect(fs.existsSync(path.join(root, 'executables'))).toBe(false);
  });
});

describe('where the terminal host gets its relay', () => {
  const embedded = (assets: Record<string, Uint8Array>) => ({ present: (name: string) => name in assets, raw: (name: string) => assets[name] as Uint8Array });
  const neverBuilt = (): (() => Promise<() => string>) => {
    throw new Error('no build is expected');
  };
  const extracted = hostExtractedPtyRelay;

  it('is nowhere on Windows, and nowhere in a single executable that carries none', () => {
    expect(ptyRelaySourceOf({ platform: 'win32', embedded: undefined, prebuilt: neverBuilt, extracted })).toBeUndefined();
    expect(ptyRelaySourceOf({ platform: 'win32', embedded: embedded({ [PTY_RELAY_MANIFEST_ASSET]: BINARY }), prebuilt: neverBuilt, extracted })).toBeUndefined();
    expect(ptyRelaySourceOf({ platform: 'darwin', embedded: embedded({}), prebuilt: neverBuilt, extracted })).toBeUndefined();
    expect(ptyRelaySourceOf({ platform: 'linux', embedded: embedded({}), prebuilt: neverBuilt, extracted })).toBeUndefined();
  });

  it('is extracted from the single executable under the executables area', async () => {
    const root = rootOf();
    const source = ptyRelaySourceOf({
      platform: 'darwin',
      embedded: embedded({ [PTY_RELAY_MANIFEST_ASSET]: new TextEncoder().encode(MANIFEST), [PTY_RELAY_BINARY_ASSET]: BINARY }),
      prebuilt: neverBuilt,
      extracted,
    });
    const file = await source?.({ executables: path.join(root, 'executables') }, testLocks())();

    expect(file).toBe(path.join(root, 'executables', `pty-relay-${SHA.slice(0, 16)}`, 'momonga-pty-relay'));
    expect(fs.statSync(file as string).mode & 0o777).toBe(0o700);
  });

  it('is built from source outside a single executable, and only when a command needs it', async () => {
    const asked: string[] = [];
    const source = ptyRelaySourceOf({
      platform: 'linux',
      embedded: undefined,
      prebuilt: (executablesRoot) => async () => {
        asked.push(executablesRoot);
        return () => '/built/relay';
      },
      extracted,
    });
    const relay = source?.({ executables: '/cache/executables' }, testLocks());

    expect(asked).toEqual([]);
    expect(await relay?.()).toBe('/built/relay');
    expect(asked).toEqual(['/cache/executables']);
  });
});
