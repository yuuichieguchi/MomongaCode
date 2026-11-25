import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MXC_EXECUTOR_BINARY_ASSET, MXC_EXECUTOR_MANIFEST_ASSET, momongaPaths, sha256Hex } from '@momonga/foundation';
import { createTempDir, removeTempDir, testLocks } from '@momonga/testkit';
import { embeddedMxcExecutorSource } from '../src/sandbox-executables/host.ts';

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map(removeTempDir));
});

const tempHome = (): string => {
  const dir = fs.realpathSync(createTempDir({ asHome: true }));
  temps.push(dir);
  return dir;
};

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

const MXC = encode('MZ the executor bytes');

const EXECUTOR_FOLDER = `mxc-executor-${sha256Hex(MXC).slice(0, 16)}`;

const manifestOf = (binary: Uint8Array): Uint8Array =>
  encode(JSON.stringify({ target: 'win-x64', binary: { asset: MXC_EXECUTOR_BINARY_ASSET, sha256: sha256Hex(binary), size: binary.length, name: 'wxc-exec.exe' } }));

const EMBEDDED: Record<string, Uint8Array> = {
  [MXC_EXECUTOR_MANIFEST_ASSET]: manifestOf(MXC),
  [MXC_EXECUTOR_BINARY_ASSET]: MXC,
};

const assetsOf = (embedded: Record<string, Uint8Array>, read: string[] = []) => ({
  present: (name: string) => Object.hasOwn(embedded, name),
  raw: (name: string): Uint8Array => {
    read.push(name);
    const bytes = embedded[name];
    if (bytes === undefined) throw new Error(`no asset ${name}`);
    return bytes;
  },
});

const runtimePaths = () => {
  const home = tempHome();
  const paths = momongaPaths(home, process.platform, {});
  return { home, paths };
};

describe('the MXC executor source the runtime entry is given (W3, T9)', () => {
  it('is absent when the process is not a single executable', () => {
    expect(embeddedMxcExecutorSource(undefined)).toBeUndefined();
  });

  it('is absent when the single executable carries no MXC executor manifest, and reads no asset', () => {
    const read: string[] = [];
    expect(embeddedMxcExecutorSource(assetsOf({ [MXC_EXECUTOR_BINARY_ASSET]: MXC }, read))).toBeUndefined();
    expect(read).toEqual([]);
  });

  it('touches nothing until the runtime calls it with its own paths and locks', () => {
    const { home } = runtimePaths();
    const read: string[] = [];
    const source = embeddedMxcExecutorSource(assetsOf(EMBEDDED, read));
    expect(typeof source).toBe('function');
    expect(read).toEqual([]);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('called with the runtime paths and locks, extracts the executor under paths.executables and yields its checked path, and nothing else', async () => {
    const { paths } = runtimePaths();
    fs.mkdirSync(paths.executables, { recursive: true, mode: 0o700 });
    const source = embeddedMxcExecutorSource(assetsOf(EMBEDDED));
    const executable = await source!(paths, testLocks());
    const file = executable();
    expect(file).toBe(path.join(paths.executables, EXECUTOR_FOLDER, 'wxc-exec.exe'));
    expect(sha256Hex(fs.readFileSync(file))).toBe(sha256Hex(MXC));
    expect(fs.readdirSync(paths.executables)).toEqual([EXECUTOR_FOLDER]);
  });

  it('re-checks the file on every call and refuses a changed one with the committed text', async () => {
    const { paths } = runtimePaths();
    fs.mkdirSync(paths.executables, { recursive: true, mode: 0o700 });
    const executable = await embeddedMxcExecutorSource(assetsOf(EMBEDDED))!(paths, testLocks());
    const file = executable();
    fs.writeFileSync(file, 'MZ changed executor');
    let refusal: unknown;
    try {
      executable();
    } catch (error) {
      refusal = error;
    }
    expect((refusal as Error | undefined)?.message).toBe(`${file} does not match the embedded MXC executor, so it was not started`);
    expect((refusal as Error | undefined)?.name).toBe('MxcExecutorDistributionError');
  });

  it('daemonEntries hands the source to the runtime entry as mxcExecutor, as it hands ruleSolver and socketGuard', () => {
    const entries = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'daemon', 'entries.ts'), 'utf8');
    expect(entries).toContain('const mxcExecutor = embeddedMxcExecutorSource();');
    expect(entries).toContain('...(mxcExecutor === undefined ? {} : { mxcExecutor }),');
  });
});
