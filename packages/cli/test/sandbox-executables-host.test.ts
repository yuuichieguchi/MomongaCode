import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MXC_EXECUTOR_BINARY_ASSET, MXC_EXECUTOR_MANIFEST_ASSET, momongaLayout, sha256Hex } from '@momonga/foundation';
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

const manifestOf = (asset: string, binary: Uint8Array, name: string): Uint8Array =>
  encode(JSON.stringify({ target: 'win-x64', binary: { asset, sha256: sha256Hex(binary), size: binary.length, name } }));

const EMBEDDED: Record<string, Uint8Array> = {
  [MXC_EXECUTOR_MANIFEST_ASSET]: manifestOf(MXC_EXECUTOR_BINARY_ASSET, MXC, 'wxc-exec.exe'),
  [MXC_EXECUTOR_BINARY_ASSET]: MXC,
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

describe('the sandbox executable is prepared from the assets the single executable embeds', () => {
  it('extracts the MXC executor under the executables area and yields its checked path, and nothing else', async () => {
    const home = homeOf();
    const prepared = await prepareEmbeddedSandboxExecutables(portsOf(home), assetsOf(EMBEDDED));
    expect(prepared.available).toBe(true);
    if (!prepared.available) return;
    expect(Object.keys(prepared).sort()).toEqual(['available', 'mxcExecutor']);
    const area = momongaLayout(home, process.platform, {}).executables;
    const executor = prepared.mxcExecutor();
    expect(executor).toBe(path.join(area, `mxc-executor-${sha256Hex(MXC).slice(0, 16)}`, 'wxc-exec.exe'));
    expect(sha256Hex(fs.readFileSync(executor))).toBe(sha256Hex(MXC));
    expect(fs.readdirSync(area)).toEqual([`mxc-executor-${sha256Hex(MXC).slice(0, 16)}`]);
  });

  it('re-checks the path on every call and refuses a changed file', async () => {
    const prepared = await prepareEmbeddedSandboxExecutables(portsOf(homeOf()), assetsOf(EMBEDDED));
    expect(prepared.available).toBe(true);
    if (!prepared.available) return;
    fs.writeFileSync(prepared.mxcExecutor(), 'MZ changed executor');
    expect(() => prepared.mxcExecutor()).toThrow(/does not match/);
  });

  it.each([
    ['the process is not a single executable', undefined],
    ['the single executable carries no MXC executor manifest', assetsOf({ [MXC_EXECUTOR_BINARY_ASSET]: MXC })],
  ] as const)('yields not available and creates nothing under the home when %s', async (_case, assets) => {
    const home = homeOf();
    expect(await prepareEmbeddedSandboxExecutables(portsOf(home), assets)).toEqual({ available: false });
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it.each([
    ['the process is not a single executable', undefined],
    ['the single executable carries no asset', assetsOf({})],
  ] as const)('reads no asset and touches no file system when %s', async (_case, assets) => {
    const blocker = path.join(homeOf(), 'not-a-directory');
    fs.writeFileSync(blocker, '');
    const read: string[] = [];
    const watched = assets === undefined ? undefined : { present: assets.present, raw: (name: string): Uint8Array => (read.push(name), assets.raw(name)) };
    await expect(prepareEmbeddedSandboxExecutables(portsOf(path.join(blocker, 'home')), watched)).resolves.toEqual({ available: false });
    expect(read).toEqual([]);
    expect(fs.statSync(blocker).isFile()).toBe(true);
  });
});
