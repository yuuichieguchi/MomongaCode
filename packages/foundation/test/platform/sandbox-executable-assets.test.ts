import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as foundation from '@momonga/foundation';
import { nodeFileSystem, sha256Hex } from '@momonga/foundation';
import { testKernelLock } from '@momonga/testkit';
import { BUSYBOX_APPLETS } from '../../src/platform/busybox-applets.ts';
import * as appletsModule from '../../src/platform/busybox-applets.ts';
import { BUSYBOX_BINARY_ASSET, BUSYBOX_MANIFEST_ASSET, BusyboxDistributionError, checkedBusybox, ensureBundledBusybox, parseBusyboxManifest } from '../../src/platform/busybox-asset.ts';
import { MXC_EXECUTOR_BINARY_ASSET, MXC_EXECUTOR_MANIFEST_ASSET, MxcExecutorDistributionError, checkedMxcExecutor, ensureBundledMxcExecutor, parseMxcExecutorManifest } from '../../src/platform/mxc-executor-asset.ts';
import { makeTemporaryDirectory } from '../support/temporary-directory.ts';

const PINNED_APPLETS =
  '[ [[ ar arch ascii ash awk base32 base64 basename bash bc bunzip2 busybox bzcat bzip2 cal cat cdrop chattr chmod cksum clear cmp comm cp cpio crc32 crond crontab cut date dc dd df diff dirname dos2unix dpkg dpkg-deb drop du echo ed egrep env expand expr factor false fgrep find flock fold free fsync ftpget ftpput getopt grep groups gunzip gzip hd head hexdump httpd iconv id inotifyd install ipcalc jn join kill killall lash less link ln logname ls lsattr lzcat lzma lzop lzopcat make man md5sum mkdir mktemp mv nc nl nproc od paste patch pdpmake pdrop pgrep pidof ping ping6 pipe_progress pkill printenv printf ps pwd readlink realpath reset rev rm rmdir rpm rpm2cpio sed seq sh sha1sum sha256sum sha384sum sha3sum sha512sum shred shuf sleep sort split ssl_client stat strings stty su sum sync tac tail tar tee test time timeout touch tr true truncate ts tsort ttysize uname uncompress unexpand uniq unix2dos unlink unlzma unlzop unxz unzip uptime usleep uudecode uuencode uuidgen vi watch wc wget which whoami whois xargs xxd xz xzcat yes zcat'.split(' ');

type Kind = {
  label: string;
  manifestAsset: string;
  binaryAsset: string;
  folder: string;
  name: string;
  failure: new (message: string) => Error;
  parse: (text: string) => { target: string; binary: { asset: string; sha256: string; size: number; name: string } };
  ensure: typeof ensureBundledBusybox;
  checked: typeof checkedBusybox;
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
  {
    label: 'BusyBox',
    manifestAsset: BUSYBOX_MANIFEST_ASSET,
    binaryAsset: BUSYBOX_BINARY_ASSET,
    folder: 'busybox',
    name: 'busybox.exe',
    failure: BusyboxDistributionError,
    parse: parseBusyboxManifest,
    ensure: ensureBundledBusybox,
    checked: checkedBusybox,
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

describe('the asset names of the two sandbox executables are distinct from each other and from the keeper', () => {
  it('names each manifest and binary asset once', () => {
    expect(MXC_EXECUTOR_MANIFEST_ASSET).toBe('mxc-executor-manifest.json');
    expect(MXC_EXECUTOR_BINARY_ASSET).toBe('mxc-executor.exe');
    expect(BUSYBOX_MANIFEST_ASSET).toBe('busybox-manifest.json');
    expect(BUSYBOX_BINARY_ASSET).toBe('busybox.exe');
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

describe('the committed BusyBox applet list', () => {
  it('is exactly the 181 names read from the pinned binary, in its order', () => {
    expect(BUSYBOX_APPLETS).toHaveLength(181);
    expect([...BUSYBOX_APPLETS]).toEqual(PINNED_APPLETS);
  });

  it('is the only thing its module exports', () => {
    expect(Object.keys(appletsModule)).toEqual(['BUSYBOX_APPLETS']);
  });
});

describe('the package exports the two sandbox executables', () => {
  it('exports exactly the names the build and the CLI host reach through the package', () => {
    const reached = [
      'BUSYBOX_APPLETS', 'BUSYBOX_BINARY_ASSET', 'BUSYBOX_MANIFEST_ASSET', 'MXC_EXECUTOR_BINARY_ASSET', 'MXC_EXECUTOR_MANIFEST_ASSET',
      'ensureBundledBusybox', 'ensureBundledMxcExecutor', 'hostCheckedBusybox', 'hostCheckedMxcExecutor', 'parseBusyboxManifest', 'parseMxcExecutorManifest',
    ];
    const exported = Object.keys(foundation).filter((name) => /mxc|busybox/i.test(name)).sort();
    expect(exported).toEqual(reached.sort());
  });
});
