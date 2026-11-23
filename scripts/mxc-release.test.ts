import { execFileSync } from '@momonga/testkit/child-process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MXC_EXECUTOR_BINARY_ASSET, MXC_EXECUTOR_MANIFEST_ASSET, RELEASE_ASSETS, parseMxcExecutorManifest, sha256Hex } from '@momonga/foundation';
import type { ReleaseTargetName } from '@momonga/foundation';
import { MXC_BINARY_NAME, MXC_TARGETS, MXC_VERSION, buildMxcAssets } from './mxc-release.ts';
import type { MxcTarget } from './mxc-release.ts';
import { createTempRoot, removeTempRoot } from './support/temp.ts';

const MEMBER = 'package/bin/x64/wxc-exec.exe';

describe('the MXC executor pins', () => {
  it('pins @microsoft/mxc-sdk 1.1.0 and its member wxc-exec.exe', () => {
    expect(MXC_VERSION).toBe('1.1.0');
    expect(MXC_BINARY_NAME).toBe('wxc-exec.exe');
  });

  it('has a row only for every release target that runs Windows', () => {
    expect(Object.keys(MXC_TARGETS)).toEqual((Object.keys(RELEASE_ASSETS) as ReleaseTargetName[]).filter((name) => RELEASE_ASSETS[name].endsWith('.exe')));
    expect(Object.keys(MXC_TARGETS)).toEqual(['win-x64']);
  });

  it('pins the npm tarball by its registry integrity and the member by its size and sha256', () => {
    expect(MXC_TARGETS['win-x64']).toEqual({
      tarballName: 'mxc-sdk-1.1.0.tgz',
      tarballUrl: 'https://registry.npmjs.org/@microsoft/mxc-sdk/-/mxc-sdk-1.1.0.tgz',
      integrity: 'sha512-tSOPZ14ddCiXHc4hVNQp5Yi22HSQEfXh58Z4O/tLzERi+23rfRmMrJoxVK5jZYhlll68u4eF/UlQSaXWyUMj4w==',
      memberPath: MEMBER,
      size: 12_700_520,
      sha256: '6d466c6b0109bab4bcace6738e11f886d801ea977346db49707488fcbd3afc8a',
    });
  });
});

describe('buildMxcAssets, on a synthetic tarball served by a fake download', () => {
  let root = '';
  let counter = 0;

  beforeAll(() => {
    root = fs.realpathSync(createTempRoot());
  });

  afterAll(async () => {
    await removeTempRoot(root);
  });

  const fresh = (name: string): string => {
    counter += 1;
    const directory = path.join(root, `${name}-${counter}`);
    fs.mkdirSync(directory, { recursive: true });
    return directory;
  };

  const tarballWith = (members: Record<string, Uint8Array>): Buffer => {
    const source = fresh('tarball-source');
    for (const [member, bytes] of Object.entries(members)) {
      fs.mkdirSync(path.join(source, path.dirname(member)), { recursive: true });
      fs.writeFileSync(path.join(source, member), bytes);
    }
    const output = path.join(fresh('tarball'), 'mxc-sdk-test.tgz');
    execFileSync('/usr/bin/tar', ['-czf', output, '-C', source, 'package']);
    return fs.readFileSync(output);
  };

  const integrityOf = (bytes: Uint8Array): string => `sha512-${createHash('sha512').update(bytes).digest('base64')}`;

  const EXECUTOR = Buffer.concat([Buffer.from('MZ'), Buffer.from('the synthetic executor')]);

  const rowFor = (tarball: Buffer, overrides: Partial<MxcTarget> = {}): MxcTarget => ({
    tarballName: 'mxc-sdk-test.tgz',
    tarballUrl: 'https://registry.invalid/mxc-sdk-test.tgz',
    integrity: integrityOf(tarball),
    memberPath: MEMBER,
    size: EXECUTOR.length,
    sha256: sha256Hex(EXECUTOR),
    ...overrides,
  });

  const fakeDownload = (served: Record<string, Buffer>) => {
    const calls: string[] = [];
    const download = async (url: string): Promise<Buffer> => {
      calls.push(url);
      const bytes = served[url];
      if (bytes === undefined) throw new Error(`no fake response for ${url}`);
      return bytes;
    };
    return { calls, download };
  };

  it('downloads the tarball once into the cache and writes the manifest and the binary of the member', async () => {
    const tarball = tarballWith({ [MEMBER]: EXECUTOR, 'package/LICENSE.md': new TextEncoder().encode('MIT') });
    const row = rowFor(tarball);
    const { calls, download } = fakeDownload({ [row.tarballUrl]: tarball });
    const cacheDir = fresh('cache');
    const assets = await buildMxcAssets(fresh('work'), 'win-x64', { cacheDir, download, targets: { 'win-x64': row } });
    expect(Object.keys(assets).sort()).toEqual([MXC_EXECUTOR_BINARY_ASSET, MXC_EXECUTOR_MANIFEST_ASSET].sort());
    const manifest = parseMxcExecutorManifest(fs.readFileSync(assets[MXC_EXECUTOR_MANIFEST_ASSET] as string, 'utf8'));
    expect(manifest).toEqual({ target: 'win-x64', binary: { asset: MXC_EXECUTOR_BINARY_ASSET, sha256: sha256Hex(EXECUTOR), size: EXECUTOR.length, name: 'wxc-exec.exe' } });
    expect(Buffer.compare(fs.readFileSync(assets[MXC_EXECUTOR_BINARY_ASSET] as string), EXECUTOR)).toBe(0);
    expect(fs.readdirSync(cacheDir)).toEqual(['mxc-sdk-test.tgz']);
    await buildMxcAssets(fresh('work'), 'win-x64', { cacheDir, download, targets: { 'win-x64': row } });
    expect(calls).toEqual([row.tarballUrl]);
  });

  it('builds no asset and downloads nothing for a target that does not run Windows', async () => {
    const { calls, download } = fakeDownload({});
    const cacheDir = fresh('cache');
    for (const target of ['linux-x64', 'linux-arm64', 'darwin-arm64'] as const) expect(await buildMxcAssets(fresh('work'), target, { cacheDir, download })).toEqual({});
    expect(calls).toEqual([]);
  });

  const refusals: ReadonlyArray<[string, () => { tarball: Buffer; row: MxcTarget }, RegExp]> = [
    [
      'a tarball whose sha512 is not the pinned integrity',
      () => {
        const tarball = tarballWith({ [MEMBER]: EXECUTOR });
        return { tarball, row: rowFor(tarball, { integrity: integrityOf(Buffer.from('another tarball')) }) };
      },
      /mxc-sdk-test\.tgz/,
    ],
    [
      'a tarball without the member',
      () => {
        const tarball = tarballWith({ 'package/bin/arm64/wxc-exec.exe': EXECUTOR });
        return { tarball, row: rowFor(tarball) };
      },
      /package\/bin\/x64\/wxc-exec\.exe/,
    ],
    [
      'a member whose sha256 is not the pinned one',
      () => {
        const tarball = tarballWith({ [MEMBER]: EXECUTOR });
        return { tarball, row: rowFor(tarball, { sha256: sha256Hex(Buffer.from('MZ another executor')) }) };
      },
      /package\/bin\/x64\/wxc-exec\.exe/,
    ],
    [
      'a member whose size is not the pinned one',
      () => {
        const tarball = tarballWith({ [MEMBER]: EXECUTOR });
        return { tarball, row: rowFor(tarball, { size: EXECUTOR.length + 1 }) };
      },
      /package\/bin\/x64\/wxc-exec\.exe/,
    ],
    [
      'a member that is not a PE executable',
      () => {
        const notPe = Buffer.from('#!/bin/sh not a PE');
        const tarball = tarballWith({ [MEMBER]: notPe });
        return { tarball, row: rowFor(tarball, { size: notPe.length, sha256: sha256Hex(notPe) }) };
      },
      /package\/bin\/x64\/wxc-exec\.exe/,
    ],
  ];

  it.each(refusals)('fails the build on %s, naming the file, and leaves no partial file in the cache', async (_case, make, naming) => {
    const { tarball, row } = make();
    const { download } = fakeDownload({ [row.tarballUrl]: tarball });
    const cacheDir = fresh('cache');
    const work = fresh('work');
    await expect(buildMxcAssets(work, 'win-x64', { cacheDir, download, targets: { 'win-x64': row } })).rejects.toThrow(naming);
    expect(fs.readdirSync(cacheDir).filter((name) => name.includes('partial'))).toEqual([]);
    expect(fs.existsSync(path.join(work, 'mxc-executor', MXC_EXECUTOR_MANIFEST_ASSET))).toBe(false);
  });

  it('does not keep a tarball whose digest is wrong in the cache', async () => {
    const tarball = tarballWith({ [MEMBER]: EXECUTOR });
    const row = rowFor(tarball, { integrity: integrityOf(Buffer.from('another tarball')) });
    const { download } = fakeDownload({ [row.tarballUrl]: tarball });
    const cacheDir = fresh('cache');
    await expect(buildMxcAssets(fresh('work'), 'win-x64', { cacheDir, download, targets: { 'win-x64': row } })).rejects.toThrow(/mxc-sdk-test\.tgz/);
    expect(fs.readdirSync(cacheDir)).toEqual([]);
  });
});
