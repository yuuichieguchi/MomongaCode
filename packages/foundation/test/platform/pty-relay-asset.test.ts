import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PTY_RELAY_BINARY_ASSET, PTY_RELAY_BINARY_NAME, PTY_RELAY_MANIFEST_ASSET, PtyRelayDistributionError, checkedPtyRelay, ensureBundledPtyRelay, nodeFileSystem, parsePtyRelayManifest, sha256Hex } from '@momonga/foundation';
import { testKernelLock } from '@momonga/testkit';
import { makeTemporaryDirectory } from '../support/temporary-directory.ts';

const BINARY = new TextEncoder().encode('the bundled relay bytes');
const SHA256 = sha256Hex(BINARY);
const MANIFEST = JSON.stringify({ target: 'darwin-arm64', binary: { asset: 'pty-relay', sha256: SHA256, size: BINARY.length, name: 'momonga-pty-relay' } });

const assetsWith = (binary: Uint8Array) => (name: string): Uint8Array => {
  if (name === 'pty-relay-manifest.json') return new TextEncoder().encode(MANIFEST);
  if (name === 'pty-relay') return binary;
  throw new Error(`no asset ${name}`);
};

const extract = (executablesRoot: string, binary: Uint8Array = BINARY): Promise<string> =>
  ensureBundledPtyRelay({ asset: assetsWith(binary), executablesRoot, random: { hex: () => 'abcdef0123456789' }, files: nodeFileSystem, lock: testKernelLock() });

describe('the asset names of the terminal relay', () => {
  it('names the manifest, the binary asset and the extracted file', () => {
    expect(PTY_RELAY_MANIFEST_ASSET).toBe('pty-relay-manifest.json');
    expect(PTY_RELAY_BINARY_ASSET).toBe('pty-relay');
    expect(PTY_RELAY_BINARY_NAME).toBe('momonga-pty-relay');
  });
});

describe('the terminal relay is extracted from the single executable like the socket guard', () => {
  it('reads a valid manifest', () => {
    expect(parsePtyRelayManifest(MANIFEST)).toEqual({ target: 'darwin-arm64', binary: { asset: 'pty-relay', sha256: SHA256, size: BINARY.length, name: 'momonga-pty-relay' } });
  });

  it.each(['[]', '{}', '{ not json', `{"target":"darwin-arm64","binary":{"asset":"a","sha256":"zz","size":1,"name":"x"}}`, `{"target":"darwin-arm64","binary":{"asset":"a","sha256":"${'a'.repeat(64)}","size":1,"name":"../x"}}`])(
    'refuses the manifest %s with its own distribution error',
    (text) => {
      expect(PtyRelayDistributionError).toBeTypeOf('function');
      expect(() => parsePtyRelayManifest(text)).toThrow(PtyRelayDistributionError);
    },
  );

  it('extracts into <executables>/pty-relay-<first 16 hex of the hash>/momonga-pty-relay, runnable only by its owner, with nothing staged left', async () => {
    const root = makeTemporaryDirectory();
    const extracted = await extract(root);
    expect(extracted).toBe(path.join(root, `pty-relay-${SHA256.slice(0, 16)}`, 'momonga-pty-relay'));
    expect(sha256Hex(fs.readFileSync(extracted))).toBe(SHA256);
    expect(fs.statSync(extracted).mode & 0o777).toBe(0o700);
    expect(fs.readdirSync(path.dirname(extracted))).toEqual(['momonga-pty-relay']);
  });

  it('replaces an extracted file whose bytes changed', async () => {
    const root = makeTemporaryDirectory();
    const extracted = await extract(root);
    fs.writeFileSync(extracted, 'changed');
    expect(await extract(root)).toBe(extracted);
    expect(sha256Hex(fs.readFileSync(extracted))).toBe(SHA256);
  });

  it('refuses a changed embedded binary and extracts nothing', async () => {
    const root = makeTemporaryDirectory();
    const changed = Uint8Array.from(BINARY);
    changed[changed.length - 1] = (changed[changed.length - 1] as number) ^ 1;
    await expect(extract(root, changed)).rejects.toThrow(PtyRelayDistributionError);
    expect(fs.readdirSync(root).flatMap((name) => fs.readdirSync(path.join(root, name)))).toEqual([]);
  });

  it('checks the hash on every call and refuses to return a changed file', () => {
    let bytes = BINARY;
    const relay = checkedPtyRelay('/cache/momonga-pty-relay', SHA256, () => bytes);
    expect(relay()).toBe('/cache/momonga-pty-relay');
    bytes = new TextEncoder().encode('other bytes');
    expect(() => relay()).toThrow(PtyRelayDistributionError);
    expect(() => relay()).toThrow(/does not match/);
  });
});
