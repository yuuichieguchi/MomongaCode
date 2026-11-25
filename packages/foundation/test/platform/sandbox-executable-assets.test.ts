import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as foundation from '@momonga/foundation';
import { nodeFileSystem, sha256Hex } from '@momonga/foundation';
import { testKernelLock } from '@momonga/testkit';
import { MXC_EXECUTOR_BINARY_ASSET, MXC_EXECUTOR_MANIFEST_ASSET, MxcExecutorDistributionError, checkedMxcExecutor, ensureBundledMxcExecutor, parseMxcExecutorManifest } from '../../src/platform/mxc-executor-asset.ts';
import { makeTemporaryDirectory } from '../support/temporary-directory.ts';

type Kind = {
  label: string;
  manifestAsset: string;
  binaryAsset: string;
  folder: string;
  name: string;
  failure: new (message: string) => Error;
  parse: (text: string) => { target: string; binary: { asset: string; sha256: string; size: number; name: string } };
  ensure: typeof ensureBundledMxcExecutor;
  checked: typeof checkedMxcExecutor;
};

const KINDS: readonly Kind[] = [
  {
    label: 'the MXC executor',
    manifestAsset: MXC_EXECUTOR_MANIFEST_ASSET,
    binaryAsset: MXC_EXECUTOR_BINARY_ASSET,
    folder: 'mxc-executor',
    name: 'wxc-exec.exe',
    failure: MxcExecutorDistributionError,
    parse: parseMxcExecutorManifest,
    ensure: ensureBundledMxcExecutor,
    checked: checkedMxcExecutor,
  },
];

const BINARY = new TextEncoder().encode('MZ the bundled bytes');
const SHA256 = sha256Hex(BINARY);

const manifestOf = (kind: Kind): string => JSON.stringify({ target: 'win-x64', binary: { asset: kind.binaryAsset, sha256: SHA256, size: BINARY.length, name: kind.name } });

const assetsOf = (kind: Kind, binary: Uint8Array = BINARY) => (name: string): Uint8Array => {
  if (name === kind.manifestAsset) return new TextEncoder().encode(manifestOf(kind));
  if (name === kind.binaryAsset) return binary;
  throw new Error(`no asset ${name}`);
};

const extract = (kind: Kind, executablesRoot: string, binary: Uint8Array = BINARY): Promise<string> =>
  kind.ensure({ asset: assetsOf(kind, binary), executablesRoot, random: { hex: () => 'abcdef0123456789' }, files: nodeFileSystem, lock: testKernelLock() });

describe('the asset names of the MXC executor', () => {
  it('names each manifest and binary asset once', () => {
    expect(MXC_EXECUTOR_MANIFEST_ASSET).toBe('mxc-executor-manifest.json');
    expect(MXC_EXECUTOR_BINARY_ASSET).toBe('mxc-executor.exe');
  });
});

describe.each(KINDS)('$label is extracted from the single executable like the keeper', (kind) => {
  it('reads a valid manifest', () => {
    expect(kind.parse(manifestOf(kind))).toEqual({ target: 'win-x64', binary: { asset: kind.binaryAsset, sha256: SHA256, size: BINARY.length, name: kind.name } });
  });

  it.each(['[]', '{}', '{ not json', `{"target":"win-x64","binary":{"asset":"a","sha256":"zz","size":1,"name":"x.exe"}}`, `{"target":"win-x64","binary":{"asset":"a","sha256":"${'a'.repeat(64)}","size":1,"name":"..\\\\x.exe"}}`])(
    'refuses the manifest %s with its own distribution error',
    (text) => {
      expect(() => kind.parse(text)).toThrow(kind.failure);
    },
  );

  it('extracts into <executables>/<folder>-<first 16 hex of the hash>/<name>, with the embedded bytes and nothing staged left', async () => {
    const root = makeTemporaryDirectory();
    const extracted = await extract(kind, root);
    expect(extracted).toBe(path.join(root, `${kind.folder}-${SHA256.slice(0, 16)}`, kind.name));
    expect(sha256Hex(fs.readFileSync(extracted))).toBe(SHA256);
    expect(fs.readdirSync(path.dirname(extracted))).toEqual([kind.name]);
  });

  it('replaces an extracted file whose bytes changed', async () => {
    const root = makeTemporaryDirectory();
    const extracted = await extract(kind, root);
    fs.writeFileSync(extracted, 'MZ changed');
    expect(await extract(kind, root)).toBe(extracted);
    expect(sha256Hex(fs.readFileSync(extracted))).toBe(SHA256);
  });

  it('refuses a changed embedded binary and extracts nothing', async () => {
    const root = makeTemporaryDirectory();
    const changed = Uint8Array.from(BINARY);
    changed[changed.length - 1] = (changed[changed.length - 1] as number) ^ 1;
    await expect(extract(kind, root, changed)).rejects.toThrow(kind.failure);
    const directories = fs.readdirSync(root);
    expect(directories.flatMap((name) => fs.readdirSync(path.join(root, name)))).toEqual([]);
  });

  it('checks the hash on every call and refuses to return a changed file', () => {
    let bytes = BINARY;
    const executable = kind.checked('C:\\cache\\x.exe', SHA256, () => bytes);
    expect(executable()).toBe('C:\\cache\\x.exe');
    expect(executable()).toBe('C:\\cache\\x.exe');
    bytes = new TextEncoder().encode('MZ other bytes');
    expect(() => executable()).toThrow(kind.failure);
    expect(() => executable()).toThrow(/does not match/);
  });
});

describe('the package exports the MXC executor and nothing of BusyBox', () => {
  it('exports exactly the MXC names the build, the CLI host and the PowerShell tool reach through the package', () => {
    const exported = Object.keys(foundation).filter((name) => /mxc/i.test(name)).sort();
    expect(exported).toEqual(['MXC_EXECUTOR_BINARY_ASSET', 'MXC_EXECUTOR_MANIFEST_ASSET', 'MxcExecutorDistributionError', 'ensureBundledMxcExecutor', 'hostCheckedMxcExecutor', 'parseMxcExecutorManifest'].sort());
  });

  it('exports no name of BusyBox', () => {
    expect(Object.keys(foundation).filter((name) => /busybox/i.test(name))).toEqual([]);
  });
});
