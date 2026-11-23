import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUSYBOX_APPLETS, BUSYBOX_BINARY_ASSET, BUSYBOX_MANIFEST_ASSET, RELEASE_ASSETS, parseBusyboxManifest, sha256Hex } from '@momonga/foundation';
import type { ReleaseTargetName } from '@momonga/foundation';
import { BUSYBOX_BINARY_NAME, BUSYBOX_BUILD, BUSYBOX_SOURCE, BUSYBOX_TARGETS, buildBusyboxAssets, busyboxAppletNamesOf, ensureBusyboxSource } from './busybox-release.ts';
import type { BusyboxTarget } from './busybox-release.ts';
import { createTempRoot, removeTempRoot } from './support/temp.ts';

const APPLETS = ['[', '[[', 'ar', 'ash', 'sh'];

const binaryWith = (names: readonly string[]): Buffer =>
  Buffer.concat([Buffer.from('MZ\u0090\u0000header bytes\u0000usage text\u0000'), Buffer.from(`${names.join('\u0000')}\u0000\u0000`), Buffer.from('\u0001\u0002trailing code')]);

describe('the BusyBox pins', () => {
  it('pins the w64u build FRP-6354-g5f09fb446 as busybox.exe', () => {
    expect(BUSYBOX_BUILD).toBe('FRP-6354-g5f09fb446');
    expect(BUSYBOX_BINARY_NAME).toBe('busybox.exe');
  });

  it('has a row only for every release target that runs Windows', () => {
    expect(Object.keys(BUSYBOX_TARGETS)).toEqual((Object.keys(RELEASE_ASSETS) as ReleaseTargetName[]).filter((name) => RELEASE_ASSETS[name].endsWith('.exe')));
    expect(Object.keys(BUSYBOX_TARGETS)).toEqual(['win-x64']);
  });

  it('pins the executable by its size and sha256, checked against the published SHA256SUM', () => {
    expect(BUSYBOX_TARGETS['win-x64']).toEqual({
      fileName: 'busybox-w64u-FRP-6354-g5f09fb446.exe',
      url: 'https://frippery.org/files/busybox/busybox-w64u-FRP-6354-g5f09fb446.exe',
      checksumsUrl: 'https://frippery.org/files/busybox/SHA256SUM',
      size: 683_520,
      sha256: '36b266923fc5765b42f5f981319f39568498fba60b53ccf26e8fc1e575e2a9a9',
    });
  });

  it('pins the source archive of that build by our own digest', () => {
    expect(BUSYBOX_SOURCE).toEqual({
      archiveName: 'busybox-w32-FRP-6354-g5f09fb446.tgz',
      url: 'https://frippery.org/files/busybox/busybox-w32-FRP-6354-g5f09fb446.tgz',
      size: 3_715_260,
      sha256: '950d2c73e979e54c65c7723668406d1d6e740fc474f41516a82ddae805fbf24b',
      licenceMember: 'busybox-w32/LICENSE',
    });
  });
});

describe('the applet names embedded in a BusyBox binary', () => {
  it('reads the NUL-separated sorted table that starts with [ and [[', () => {
    expect(busyboxAppletNamesOf(binaryWith(APPLETS))).toEqual(APPLETS);
  });

  it('reads the table of the committed list back exactly', () => {
    expect(busyboxAppletNamesOf(binaryWith(BUSYBOX_APPLETS))).toEqual([...BUSYBOX_APPLETS]);
  });
});

describe('buildBusyboxAssets, on a synthetic binary served by a fake download', () => {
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

  const rowFor = (binary: Buffer, overrides: Partial<BusyboxTarget> = {}): BusyboxTarget => ({
    fileName: 'busybox-test.exe',
    url: 'https://busybox.invalid/busybox-test.exe',
    checksumsUrl: 'https://busybox.invalid/SHA256SUM',
    size: binary.length,
    sha256: sha256Hex(binary),
    ...overrides,
  });

  const listing = (entries: Record<string, string>): Buffer =>
    Buffer.from(
      Object.entries({ 'busybox-other.exe': 'b'.repeat(64), ...entries })
        .map(([name, digest]) => `${digest}  ${name}\n`)
        .join(''),
    );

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

  const served = (row: BusyboxTarget, binary: Buffer, published: Buffer = listing({ [row.fileName]: sha256Hex(binary) })): Record<string, Buffer> => ({ [row.url]: binary, [row.checksumsUrl]: published });

  it('downloads the executable once into the cache and writes the manifest and the binary', async () => {
    const binary = binaryWith(APPLETS);
    const row = rowFor(binary);
    const { calls, download } = fakeDownload(served(row, binary));
    const cacheDir = fresh('cache');
    const options = { cacheDir, download, targets: { 'win-x64': row }, applets: APPLETS };
    const assets = await buildBusyboxAssets(fresh('work'), 'win-x64', options);
    expect(Object.keys(assets).sort()).toEqual([BUSYBOX_BINARY_ASSET, BUSYBOX_MANIFEST_ASSET].sort());
    const manifest = parseBusyboxManifest(fs.readFileSync(assets[BUSYBOX_MANIFEST_ASSET] as string, 'utf8'));
    expect(manifest).toEqual({ target: 'win-x64', binary: { asset: BUSYBOX_BINARY_ASSET, sha256: sha256Hex(binary), size: binary.length, name: 'busybox.exe' } });
    expect(Buffer.compare(fs.readFileSync(assets[BUSYBOX_BINARY_ASSET] as string), binary)).toBe(0);
    expect(fs.readdirSync(cacheDir)).toEqual(['busybox-test.exe']);
    await buildBusyboxAssets(fresh('work'), 'win-x64', options);
    expect(calls.filter((url) => url === row.url)).toHaveLength(1);
  });

  it('builds no asset and downloads nothing for a target that does not run Windows', async () => {
    const { calls, download } = fakeDownload({});
    const cacheDir = fresh('cache');
    for (const target of ['linux-x64', 'linux-arm64', 'darwin-arm64'] as const) expect(await buildBusyboxAssets(fresh('work'), target, { cacheDir, download })).toEqual({});
    expect(calls).toEqual([]);
  });

  const refusals: ReadonlyArray<[string, () => { row: BusyboxTarget; responses: Record<string, Buffer> }, RegExp]> = [
    [
      'an executable whose sha256 is not the pinned one',
      () => {
        const binary = binaryWith(APPLETS);
        const row = rowFor(binary, { sha256: sha256Hex(Buffer.from('another')) });
        return { row, responses: served(row, binary, listing({ [row.fileName]: row.sha256 })) };
      },
      /busybox-test\.exe/,
    ],
    [
      'a published SHA256SUM that lists another digest for the file',
      () => {
        const binary = binaryWith(APPLETS);
        const row = rowFor(binary);
        return { row, responses: served(row, binary, listing({ [row.fileName]: 'c'.repeat(64) })) };
      },
      /busybox-test\.exe/,
    ],
    [
      'a published SHA256SUM that does not list the file',
      () => {
        const binary = binaryWith(APPLETS);
        const row = rowFor(binary);
        return { row, responses: served(row, binary, listing({})) };
      },
      /busybox-test\.exe/,
    ],
    [
      'an executable that is not a PE executable',
      () => {
        const binary = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), binaryWith(APPLETS).subarray(2)]);
        const row = rowFor(binary);
        return { row, responses: served(row, binary) };
      },
      /busybox-test\.exe/,
    ],
  ];

  it.each(refusals)('fails the build on %s, naming the file, and keeps nothing of it in the cache', async (_case, make, naming) => {
    const { row, responses } = make();
    const { download } = fakeDownload(responses);
    const cacheDir = fresh('cache');
    const work = fresh('work');
    await expect(buildBusyboxAssets(work, 'win-x64', { cacheDir, download, targets: { 'win-x64': row }, applets: APPLETS })).rejects.toThrow(naming);
    expect(fs.readdirSync(cacheDir).filter((name) => name.includes('partial') || (name === row.fileName && row.sha256 !== sha256Hex(fs.readFileSync(path.join(cacheDir, name)))))).toEqual([]);
    expect(fs.existsSync(path.join(work, 'busybox', BUSYBOX_MANIFEST_ASSET))).toBe(false);
  });

  it.each([
    ['an applet the list does not have', ['[', '[[', 'ar', 'ash', 'awk', 'sh'], /awk/],
    ['a missing applet', ['[', '[[', 'ar', 'sh'], /ash/],
    ['another applet in place of one', ['[', '[[', 'ar', 'awk', 'sh'], /ash.*awk|awk.*ash/],
  ] as const)('fails the build when the embedded applets differ from the committed list by %s, naming the first difference', async (_case, embedded, naming) => {
    const binary = binaryWith(embedded);
    const row = rowFor(binary);
    const { download } = fakeDownload(served(row, binary));
    const work = fresh('work');
    await expect(buildBusyboxAssets(work, 'win-x64', { cacheDir: fresh('cache'), download, targets: { 'win-x64': row }, applets: APPLETS })).rejects.toThrow(naming);
    expect(fs.existsSync(path.join(work, 'busybox', BUSYBOX_MANIFEST_ASSET))).toBe(false);
  });

  it('fails the build on a binary that carries no applet table', async () => {
    const binary = Buffer.from('MZ no applet table here');
    const row = rowFor(binary);
    const { download } = fakeDownload(served(row, binary));
    await expect(buildBusyboxAssets(fresh('work'), 'win-x64', { cacheDir: fresh('cache'), download, targets: { 'win-x64': row }, applets: APPLETS })).rejects.toThrow(/busybox-test\.exe/);
  });
});

describe('ensureBusyboxSource, on a synthetic archive served by a fake download', () => {
  let root = '';

  beforeAll(() => {
    root = fs.realpathSync(createTempRoot());
  });

  afterAll(async () => {
    await removeTempRoot(root);
  });

  const ARCHIVE = Buffer.from('the synthetic source archive');
  const sourceOf = (sha256: string) => ({ ...BUSYBOX_SOURCE, archiveName: 'busybox-source-test.tgz', url: 'https://busybox.invalid/busybox-source-test.tgz', size: ARCHIVE.length, sha256 });

  it('downloads the source archive once into the cache when its sha256 is the pinned one', async () => {
    const cacheDir = path.join(root, 'good');
    const calls: string[] = [];
    const download = async (url: string): Promise<Buffer> => {
      calls.push(url);
      return ARCHIVE;
    };
    const source = sourceOf(sha256Hex(ARCHIVE));
    const archive = await ensureBusyboxSource(cacheDir, download, source);
    expect(archive).toBe(path.join(cacheDir, 'busybox-source-test.tgz'));
    expect(Buffer.compare(fs.readFileSync(archive), ARCHIVE)).toBe(0);
    expect(await ensureBusyboxSource(cacheDir, download, source)).toBe(archive);
    expect(calls).toEqual([source.url]);
  });

  it('refuses a source archive with a wrong digest, naming it, and leaves nothing in the cache', async () => {
    const cacheDir = path.join(root, 'wrong');
    await expect(ensureBusyboxSource(cacheDir, async () => ARCHIVE, sourceOf('d'.repeat(64)))).rejects.toThrow(/busybox-source-test\.tgz/);
    expect(fs.readdirSync(cacheDir)).toEqual([]);
  });
});
