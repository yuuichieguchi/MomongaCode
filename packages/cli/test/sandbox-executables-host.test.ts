import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUSYBOX_BINARY_ASSET, BUSYBOX_MANIFEST_ASSET, MXC_EXECUTOR_BINARY_ASSET, MXC_EXECUTOR_MANIFEST_ASSET, momongaLayout, sha256Hex } from '@momonga/foundation';
import { createTempDir } from '@momonga/testkit';
import { prepareEmbeddedSandboxExecutables } from '../src/sandbox-executables/host.ts';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const homeOf = (): string => {
  const dir = createTempDir();
  dirs.push(dir);
  return dir;
};

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

const MXC = encode('MZ the executor bytes');
const BUSYBOX = encode('MZ the busybox bytes');

const manifestOf = (asset: string, binary: Uint8Array, name: string): Uint8Array =>
  encode(JSON.stringify({ target: 'win-x64', binary: { asset, sha256: sha256Hex(binary), size: binary.length, name } }));

const EMBEDDED: Record<string, Uint8Array> = {
  [MXC_EXECUTOR_MANIFEST_ASSET]: manifestOf(MXC_EXECUTOR_BINARY_ASSET, MXC, 'wxc-exec.exe'),
  [MXC_EXECUTOR_BINARY_ASSET]: MXC,
  [BUSYBOX_MANIFEST_ASSET]: manifestOf(BUSYBOX_BINARY_ASSET, BUSYBOX, 'busybox.exe'),
  [BUSYBOX_BINARY_ASSET]: BUSYBOX,
};

const assetsOf = (embedded: Record<string, Uint8Array>) => ({
  present: (name: string) => Object.hasOwn(embedded, name),
  raw: (name: string): Uint8Array => {
    const bytes = embedded[name];
    if (bytes === undefined) throw new Error(`no asset ${name}`);
    return bytes;
  },
});

const portsOf = (home: string) => ({ home, platform: process.platform, env: {}, interrupt: new AbortController().signal });

describe('the sandbox executables are prepared from the assets the single executable embeds', () => {
  it('extracts the MXC executor and BusyBox under the executables area and yields their checked paths', async () => {
    const home = homeOf();
    const prepared = await prepareEmbeddedSandboxExecutables(portsOf(home), assetsOf(EMBEDDED));
    if (!prepared.available) throw new Error('the embedded sandbox executables were not prepared');
    const area = momongaLayout(home, process.platform, {}).executables;
    const executor = prepared.mxcExecutor();
    const busybox = prepared.busybox();
    expect(executor).toBe(path.join(area, `mxc-executor-${sha256Hex(MXC).slice(0, 16)}`, 'wxc-exec.exe'));
    expect(busybox).toBe(path.join(area, `busybox-${sha256Hex(BUSYBOX).slice(0, 16)}`, 'busybox.exe'));
    expect(sha256Hex(fs.readFileSync(executor))).toBe(sha256Hex(MXC));
    expect(sha256Hex(fs.readFileSync(busybox))).toBe(sha256Hex(BUSYBOX));
  });

  it('re-checks each path on every call and refuses a changed file', async () => {
    const prepared = await prepareEmbeddedSandboxExecutables(portsOf(homeOf()), assetsOf(EMBEDDED));
    if (!prepared.available) throw new Error('the embedded sandbox executables were not prepared');
    fs.writeFileSync(prepared.mxcExecutor(), 'MZ changed executor');
    expect(() => prepared.mxcExecutor()).toThrow(/does not match/);
    fs.writeFileSync(prepared.busybox(), 'MZ changed busybox');
    expect(() => prepared.busybox()).toThrow(/does not match/);
  });

  it.each([
    ['the process is not a single executable', undefined],
    ['the single executable carries neither asset', assetsOf({})],
  ] as const)('yields not available, without throwing and without touching the filesystem, when %s', async (_case, assets) => {
    const blocker = path.join(homeOf(), 'not-a-directory');
    fs.writeFileSync(blocker, '');
    const prepared = await prepareEmbeddedSandboxExecutables(portsOf(path.join(blocker, 'home')), assets);
    expect(prepared).toEqual({ available: false });
    expect(fs.statSync(blocker).isFile()).toBe(true);
  });

  const only = (names: readonly string[]): Record<string, Uint8Array> => Object.fromEntries(names.map((name) => [name, EMBEDDED[name] as Uint8Array]));

  it.each([
    ['the process is not a single executable', undefined],
    ['the single executable carries neither asset', assetsOf({})],
    ['the single executable carries only the MXC executor', assetsOf(only([MXC_EXECUTOR_MANIFEST_ASSET, MXC_EXECUTOR_BINARY_ASSET]))],
    ['the single executable carries only BusyBox', assetsOf(only([BUSYBOX_MANIFEST_ASSET, BUSYBOX_BINARY_ASSET]))],
  ] as const)('yields not available and creates nothing under the home when %s', async (_case, assets) => {
    const home = homeOf();
    const prepared = await prepareEmbeddedSandboxExecutables(portsOf(home), assets);
    expect(prepared).toEqual({ available: false });
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it.each([
    ['only the MXC executor', [MXC_EXECUTOR_MANIFEST_ASSET, MXC_EXECUTOR_BINARY_ASSET]],
    ['only BusyBox', [BUSYBOX_MANIFEST_ASSET, BUSYBOX_BINARY_ASSET]],
  ] as const)('reads no asset and touches no file system when the single executable carries %s', async (_case, names) => {
    const blocker = path.join(homeOf(), 'not-a-directory');
    fs.writeFileSync(blocker, '');
    const strict = assetsOf(only(names));
    const read: string[] = [];
    const watched = { present: strict.present, raw: (name: string): Uint8Array => (read.push(name), strict.raw(name)) };
    await expect(prepareEmbeddedSandboxExecutables(portsOf(path.join(blocker, 'home')), watched)).resolves.toEqual({ available: false });
    expect(read).toEqual([]);
    expect(fs.statSync(blocker).isFile()).toBe(true);
  });
});
