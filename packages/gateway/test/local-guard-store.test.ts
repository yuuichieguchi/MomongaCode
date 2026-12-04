import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempDir, removeTempDir } from '@momonga/testkit';
import type { LocalGuardCatalogEntry } from '@momonga/config';
import { ensureGuardModel, inspectGuardModel, removeGuardModel } from '../src/adapters/local-guard/store.ts';
import type { GuardFetch, GuardProgress } from '../src/adapters/local-guard/store.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await removeTempDir(dir);
});

const makeDir = (): string => {
  const dir = createTempDir();
  tempDirs.push(dir);
  return dir;
};

const sha256Hex = (buf: Buffer): string => createHash('sha256').update(buf).digest('hex');
const sha512Sri = (buf: Buffer): string => `sha512-${createHash('sha512').update(buf).digest('base64')}`;

const buildTarGz = (entries: ReadonlyArray<{ readonly name: string; readonly content: string }>): Buffer => {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.content, 'utf8');
    const header = Buffer.alloc(512, 0);
    header.write(entry.name, 0, Math.min(entry.name.length, 100), 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write('00000000000\0', 136, 12, 'ascii');
    header.write('        ', 148, 8, 'ascii');
    header[156] = '0'.charCodeAt(0);
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i] as number;
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
    blocks.push(header);
    const pad = (512 - (data.length % 512)) % 512;
    blocks.push(data);
    if (pad > 0) blocks.push(Buffer.alloc(pad, 0));
  }
  blocks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
};

const buildFixtureBundle = () => {
  const commonTgz = buildTarGz([
    { name: 'package/package.json', content: '{"name":"onnxruntime-common","version":"1.31.1"}' },
    { name: 'package/dist/cjs/index.js', content: 'module.exports = {};' },
  ]);
  const nodeTgz = buildTarGz([
    { name: 'package/package.json', content: '{"name":"onnxruntime-node","version":"1.31.1"}' },
    { name: 'package/dist/index.js', content: 'module.exports = {};' },
    { name: 'package/bin/napi-v6/darwin/arm64/onnxruntime_binding.node', content: 'darwin-binding' },
    { name: 'package/bin/napi-v6/linux/x64/onnxruntime_binding.node', content: 'linux-binding' },
  ]);
  const runtimePackages = {
    common: { name: 'onnxruntime-common', version: '1.31.1', tarballUrl: 'https://registry.test/common.tgz', integrity: sha512Sri(commonTgz) },
    node: { name: 'onnxruntime-node', version: '1.31.1', tarballUrl: 'https://registry.test/node.tgz', integrity: sha512Sri(nodeTgz) },
  } as const;

  const modelPayloads: Record<string, Buffer> = {
    'onnx/model_int8.onnx': Buffer.from('fake-onnx-bytes'),
    'tokenizer.json': Buffer.from('{"model":{"type":"BPE","vocab":{},"merges":[]}}'),
    'calibration.json': Buffer.from('{"onnx_file":"onnx/model_int8.onnx","temperature":1.5,"tau_allow":0.92}'),
    'config.json': Buffer.from('{"architectures":["ModernBertForSequenceClassification"]}'),
  };
  const files = (Object.keys(modelPayloads) as Array<keyof typeof modelPayloads>).map((filePath) => ({
    path: filePath as LocalGuardCatalogEntry['files'][number]['path'],
    size: modelPayloads[filePath]!.length,
    sha256: sha256Hex(modelPayloads[filePath]!),
  }));
  const entry: LocalGuardCatalogEntry = {
    id: 'momonga-guard-small',
    outputKind: 'permission',
    repo: 'yuu1ch13/momonga-guard-small',
    revision: '00e06bbc174c1ad37a7c80f7557046088609ad56',
    maxLength: 1024,
    totalBytes: files.reduce((s, f) => s + f.size, 0),
    onnxSha256: files[0]!.sha256,
    files,
  };
  const memoryEntry: LocalGuardCatalogEntry = {
    id: 'momonga-memory-guard-small',
    outputKind: 'memory',
    repo: 'yuu1ch13/momonga-memory-guard-small',
    revision: '69ae934f365b3b4210d413577b557d2dca111938',
    maxLength: 1024,
    totalBytes: files.reduce((s, f) => s + f.size, 0),
    onnxSha256: files[0]!.sha256,
    files,
  };
  const urlMap = new Map<string, Buffer>([
    [runtimePackages.common.tarballUrl, commonTgz],
    [runtimePackages.node.tarballUrl, nodeTgz],
    ...files.map((f) => [`https://huggingface.co/${entry.repo}/resolve/${entry.revision}/${f.path}`, modelPayloads[f.path]!] as const),
    ...files.map((f) => [`https://huggingface.co/${memoryEntry.repo}/resolve/${memoryEntry.revision}/${f.path}`, modelPayloads[f.path]!] as const),
  ]);
  const fetchFn: GuardFetch = async (url, init) => {
    init?.signal?.throwIfAborted();
    const bytes = urlMap.get(url);
    if (bytes === undefined) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-length': String(bytes.length) } });
  };
  return { entry, memoryEntry, runtimePackages, fetchFn };
};

describe('local-guard store', () => {
  it('reports unsupported on unmapped platforms and missing when not installed', async () => {
    const guardRoot = makeDir();
    expect((await inspectGuardModel(guardRoot, 'momonga-guard-small', { platform: 'darwin', arch: 'x64' })).status).toBe('unsupported');
    expect((await inspectGuardModel(guardRoot, 'momonga-guard-small', { platform: 'darwin', arch: 'arm64' })).status).toBe('missing');
  });

  it('downloads, verifies hashes & SRI, extracts only host platform native files, detects corruption, and cleans up on removal', async () => {
    const guardRoot = makeDir();
    const { entry, runtimePackages, fetchFn } = buildFixtureBundle();
    const progress: GuardProgress[] = [];

    const installed = await ensureGuardModel({
      guardRoot,
      modelId: 'momonga-guard-small',
      platform: 'darwin',
      arch: 'arm64',
      entry,
      runtimePackages,
      fetchFn,
      onProgress: (p) => progress.push(p),
    });
    expect(progress.some((p) => p.phase === 'runtime')).toBe(true);
    expect(progress.at(-1)?.downloadedBytes).toBe(entry.totalBytes);

    // Extracted darwin/arm64 binding but skipped linux/x64 binding.
    expect(fs.existsSync(path.join(installed.runtimeDir, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', 'darwin', 'arm64', 'onnxruntime_binding.node'))).toBe(true);
    expect(fs.existsSync(path.join(installed.runtimeDir, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', 'linux', 'x64', 'onnxruntime_binding.node'))).toBe(false);

    expect((await inspectGuardModel(guardRoot, 'momonga-guard-small', { platform: 'darwin', arch: 'arm64', verifyHashes: true, entry })).status).toBe('installed');

    // Corrupt a file and detect both size mismatch and hash mismatch.
    fs.writeFileSync(path.join(installed.modelDir, 'config.json'), Buffer.from('{"tampered":true}'));
    const corrupt = await inspectGuardModel(guardRoot, 'momonga-guard-small', { platform: 'darwin', arch: 'arm64', entry });
    expect(corrupt.status).toBe('corrupt');

    await removeGuardModel(guardRoot, 'momonga-guard-small');
    expect(fs.existsSync(installed.modelDir)).toBe(false);
    expect(fs.existsSync(installed.runtimeDir)).toBe(false);
    expect(fs.existsSync(path.dirname(installed.runtimeDir))).toBe(false);
  });

  it('cleans up incomplete model directories on checksum failure and abort, validates removeGuardModel ids, and serializes concurrent installs', async () => {
    const guardRoot = makeDir();
    const { entry, runtimePackages, fetchFn } = buildFixtureBundle();

    const tamperedFetch: GuardFetch = async (url, init) => {
      if (url.endsWith('/calibration.json')) return new Response(new Uint8Array(Buffer.from('bad')), { status: 200 });
      return fetchFn(url, init);
    };
    await expect(
      ensureGuardModel({ guardRoot, modelId: 'momonga-guard-small', platform: 'darwin', arch: 'arm64', entry, runtimePackages, fetchFn: tamperedFetch }),
    ).rejects.toThrow(/size mismatch|sha256 mismatch/);
    expect((await inspectGuardModel(guardRoot, 'momonga-guard-small', { platform: 'darwin', arch: 'arm64', entry })).status).toBe('missing');
    expect(fs.existsSync(path.join(guardRoot, 'models', 'momonga-guard-small'))).toBe(false);

    const ac = new AbortController();
    ac.abort(new Error('cancelled by user'));
    await expect(
      ensureGuardModel({ guardRoot, modelId: 'momonga-guard-small', platform: 'darwin', arch: 'arm64', entry, runtimePackages, fetchFn, signal: ac.signal }),
    ).rejects.toThrow('cancelled by user');
    expect(fs.existsSync(path.join(guardRoot, 'models', 'momonga-guard-small'))).toBe(false);

    await expect(removeGuardModel(guardRoot, '../runtime')).rejects.toThrow(RangeError);

    const [first, second] = await Promise.all([
      ensureGuardModel({ guardRoot, modelId: 'momonga-guard-small', platform: 'darwin', arch: 'arm64', entry, runtimePackages, fetchFn }),
      ensureGuardModel({ guardRoot, modelId: 'momonga-guard-small', platform: 'darwin', arch: 'arm64', entry, runtimePackages, fetchFn }),
    ]);
    expect(first.modelDir).toBe(second.modelDir);
    expect((await inspectGuardModel(guardRoot, 'momonga-guard-small', { platform: 'darwin', arch: 'arm64', verifyHashes: true, entry })).status).toBe('installed');
  });

  it('shares one runtime directory between permission and memory guard models and preserves it while another model remains', async () => {
    const guardRoot = makeDir();
    const { entry, memoryEntry, runtimePackages, fetchFn } = buildFixtureBundle();

    const permInstalled = await ensureGuardModel({
      guardRoot,
      modelId: 'momonga-guard-small',
      platform: 'darwin',
      arch: 'arm64',
      entry,
      runtimePackages,
      fetchFn,
    });
    const memProgress: GuardProgress[] = [];
    const memInstalled = await ensureGuardModel({
      guardRoot,
      modelId: 'momonga-memory-guard-small',
      platform: 'darwin',
      arch: 'arm64',
      entry: memoryEntry,
      runtimePackages,
      fetchFn,
      onProgress: (p) => memProgress.push(p),
    });

    expect(memInstalled.runtimeDir).toBe(permInstalled.runtimeDir);
    expect(memProgress.some((p) => p.phase === 'runtime')).toBe(false);

    await removeGuardModel(guardRoot, 'momonga-guard-small');
    expect(fs.existsSync(permInstalled.modelDir)).toBe(false);
    expect(fs.existsSync(memInstalled.modelDir)).toBe(true);
    expect(fs.existsSync(memInstalled.runtimeDir)).toBe(true);

    await removeGuardModel(guardRoot, 'momonga-memory-guard-small');
    expect(fs.existsSync(memInstalled.modelDir)).toBe(false);
    expect(fs.existsSync(path.dirname(memInstalled.runtimeDir))).toBe(false);
  });
});
