import { createHash } from 'node:crypto';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  OPEN_FLAGS,
  nodeFileSystem,
} from '@momonga/foundation';
import type { FileSystem } from '@momonga/foundation';
import { parseExternalJson } from '../shared/json.ts';
import {
  LOCAL_GUARD_RUNTIME,
  localGuardCatalogEntryOf,
  localGuardFileUrlOf,
  localGuardModelDirOf,
  localGuardModelsRootOf,
  localGuardPlatformOf,
  localGuardRuntimeDirOf,
} from '@momonga/config';
import type { LocalGuardCatalogEntry, LocalGuardFileSpec, LocalGuardPlatformTarget, PinnedNpmPackage } from '@momonga/config';

const READY_MANIFEST_FILE = '.ready.json';

export type GuardFetch = (input: string, init?: RequestInit) => Promise<Response>;

export type GuardProgress = {
  readonly phase: 'runtime' | 'model';
  readonly item: string;
  readonly downloadedBytes: number;
  readonly totalBytes: number | undefined;
};

export type GuardInspectResult =
  | { readonly status: 'unsupported'; readonly reason: string }
  | { readonly status: 'missing'; readonly modelDir: string; readonly runtimeDir: string }
  | { readonly status: 'corrupt'; readonly reason: string; readonly modelDir: string; readonly runtimeDir: string }
  | { readonly status: 'installed'; readonly modelDir: string; readonly runtimeDir: string; readonly entry: LocalGuardCatalogEntry };

export type InspectGuardOptions = {
  readonly platform: NodeJS.Platform;
  readonly arch?: string;
  readonly verifyHashes?: boolean;
  readonly entry?: LocalGuardCatalogEntry;
  readonly files?: FileSystem;
};

export type EnsureGuardOptions = {
  readonly guardRoot: string;
  readonly modelId: string;
  readonly fetchFn: GuardFetch;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: GuardProgress) => void;
  readonly platform: NodeJS.Platform;
  readonly arch?: string;
  readonly runtimePackages?: { readonly node: PinnedNpmPackage; readonly common: PinnedNpmPackage };
  readonly entry?: LocalGuardCatalogEntry;
  readonly files?: FileSystem;
};

const pathExists = async (files: FileSystem, filePath: string): Promise<boolean> => {
  try {
    await files.access(filePath);
    return true;
  } catch {
    return false;
  }
};

const sha256OfFile = async (files: FileSystem, file: string): Promise<string> => {
  const hash = createHash('sha256');
  const handle = await files.openRead(file, OPEN_FLAGS.readOnly);
  const page = new Uint8Array(65_536);
  try {
    for (;;) {
      const bytesRead = await handle.read(page);
      if (bytesRead === 0) break;
      hash.update(page.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
};

const checkSriIntegrity = (bytes: Uint8Array, expected: string, label: string): void => {
  const dash = expected.indexOf('-');
  if (dash < 1) throw new Error(`malformed integrity string for ${label}`);
  const alg = expected.slice(0, dash);
  const actual = `${alg}-${createHash(alg).update(bytes).digest('base64')}`;
  if (actual !== expected) throw new Error(`${label} integrity mismatch: expected ${expected}, got ${actual}`);
};

const readOctal = (buf: Uint8Array, start: number, len: number): number => {
  let text = '';
  for (let i = start; i < start + len; i += 1) {
    const ch = buf[i] as number;
    if (ch === 0 || ch === 32) {
      if (text.length > 0) break;
      continue;
    }
    text += String.fromCharCode(ch);
  }
  return text.length === 0 ? 0 : Number.parseInt(text, 8);
};

const readCString = (buf: Uint8Array, start: number, len: number): string => {
  let end = start;
  while (end < start + len && buf[end] !== 0) end += 1;
  return Buffer.from(buf.subarray(start, end)).toString('utf8');
};

type TarEntry = { readonly name: string; readonly type: string; readonly data: Uint8Array };

const parseTar = (raw: Uint8Array): TarEntry[] => {
  const entries: TarEntry[] = [];
  let offset = 0;
  let longName: string | undefined;
  while (offset + 512 <= raw.length) {
    const header = raw.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const rawName = readCString(header, 0, 100);
    const prefix = readCString(header, 345, 155);
    const type = String.fromCharCode(header[156] as number);
    const size = readOctal(header, 124, 12);
    offset += 512;
    if (offset + size > raw.length) throw new Error('truncated tar archive entry');
    const data = raw.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    if (type === 'L') {
      longName = Buffer.from(data).toString('utf8').replace(/\0+$/, '');
      continue;
    }
    const name = longName ?? (prefix.length > 0 ? `${prefix}/${rawName}` : rawName);
    longName = undefined;
    entries.push({ name, type: type === '\0' ? '0' : type, data });
  }
  return entries;
};

const isSafeRelativePath = (rel: string): boolean =>
  rel.length > 0 &&
  !path.posix.isAbsolute(rel) &&
  !rel.includes('\0') &&
  rel.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');

const extractPackageTgz = async (
  files: FileSystem,
  tgzBytes: Uint8Array,
  targetDir: string,
  include: (relPath: string) => boolean,
  signal?: AbortSignal,
): Promise<void> => {
  const tarBytes = gunzipSync(tgzBytes);
  const entries = parseTar(tarBytes);
  for (const entry of entries) {
    signal?.throwIfAborted();
    if (entry.type !== '0') continue;
    const normalized = entry.name.replace(/^\.\//, '');
    const rel = normalized.startsWith('package/') ? normalized.slice('package/'.length) : normalized;
    if (!isSafeRelativePath(rel) || !include(rel)) continue;
    const dest = path.join(targetDir, ...rel.split('/'));
    await files.mkdir(path.dirname(dest));
    await files.writeFile(dest, entry.data);
  }
};

const runtimeReadyOf = async (files: FileSystem, runtimeDir: string, target: LocalGuardPlatformTarget): Promise<boolean> => {
  const readyFile = path.join(runtimeDir, READY_MANIFEST_FILE);
  if (!(await pathExists(files, readyFile))) return false;
  try {
    const manifest = parseExternalJson(await files.readTextFile(readyFile)) as { version?: string; napiDir?: string };
    if (manifest.version !== LOCAL_GUARD_RUNTIME.version || manifest.napiDir !== target.napiDir) return false;
  } catch {
    return false;
  }
  const nodeEntry = path.join(runtimeDir, 'node_modules', 'onnxruntime-node', 'dist', 'index.js');
  const binding = path.join(runtimeDir, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', ...target.napiDir.split('/'), 'onnxruntime_binding.node');
  const commonEntry = path.join(runtimeDir, 'node_modules', 'onnxruntime-common', 'dist', 'cjs', 'index.js');
  return (await pathExists(files, nodeEntry)) && (await pathExists(files, binding)) && (await pathExists(files, commonEntry));
};

const inspectModelFiles = async (files: FileSystem, modelDir: string, entry: LocalGuardCatalogEntry, verifyHashes: boolean): Promise<string | undefined> => {
  const readyFile = path.join(modelDir, READY_MANIFEST_FILE);
  if (!(await pathExists(files, readyFile))) return `missing ${READY_MANIFEST_FILE}`;
  try {
    const manifest = parseExternalJson(await files.readTextFile(readyFile)) as { id?: string; revision?: string };
    if (manifest.id !== entry.id || manifest.revision !== entry.revision) {
      return `revision mismatch (expected ${entry.revision})`;
    }
  } catch {
    return `unreadable ${READY_MANIFEST_FILE}`;
  }
  for (const spec of entry.files) {
    const filePath = path.join(modelDir, ...spec.path.split('/'));
    if (!(await pathExists(files, filePath))) return `missing ${spec.path}`;
    const stat = await files.stat(filePath);
    if (!stat.isFile() || stat.size !== spec.size) return `size mismatch on ${spec.path} (${stat.size} != ${spec.size})`;
    if (verifyHashes) {
      const actual = await sha256OfFile(files, filePath);
      if (actual !== spec.sha256) return `sha256 mismatch on ${spec.path}`;
    }
  }
  return undefined;
};

export const inspectGuardModel = async (
  guardRoot: string,
  modelId: string,
  options: InspectGuardOptions,
): Promise<GuardInspectResult> => {
  const files = options.files ?? nodeFileSystem;
  const entry = options.entry ?? localGuardCatalogEntryOf(modelId);
  if (entry === undefined) throw new RangeError(`unknown local-guard catalog model ${JSON.stringify(modelId)}`);
  const { platform } = options;
  const arch = options.arch ?? process.arch;
  const target = localGuardPlatformOf(platform, arch);
  if (target === undefined) {
    return { status: 'unsupported', reason: `local-guard is not supported on ${platform}-${arch}` };
  }
  const runtimeDir = localGuardRuntimeDirOf(guardRoot);
  const modelDir = options.entry !== undefined ? path.join(localGuardModelsRootOf(guardRoot), modelId) : localGuardModelDirOf(guardRoot, modelId);
  if (!(await pathExists(files, modelDir))) {
    return { status: 'missing', modelDir, runtimeDir };
  }
  const problem = await inspectModelFiles(files, modelDir, entry, options.verifyHashes === true);
  if (problem !== undefined) {
    return { status: 'corrupt', reason: problem, modelDir, runtimeDir };
  }
  if (!(await runtimeReadyOf(files, runtimeDir, target))) {
    return { status: 'missing', modelDir, runtimeDir };
  }
  return { status: 'installed', modelDir, runtimeDir, entry };
};

const fetchBufferWithProgress = async (
  fetchFn: GuardFetch,
  url: string,
  phase: GuardProgress['phase'],
  item: string,
  signal: AbortSignal | undefined,
  onProgress: ((progress: GuardProgress) => void) | undefined,
): Promise<Buffer> => {
  const response = await fetchFn(url, signal === undefined ? undefined : { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status} downloading ${item} from ${url}`);
  const headerLength = Number(response.headers.get('content-length') ?? '0');
  const totalBytes = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : undefined;
  if (response.body === null) {
    const buf = Buffer.from(await response.arrayBuffer());
    onProgress?.({ phase, item, downloadedBytes: buf.length, totalBytes: totalBytes ?? buf.length });
    return buf;
  }
  const chunks: Buffer[] = [];
  let downloadedBytes = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      chunks.push(buf);
      downloadedBytes += buf.length;
      onProgress?.({ phase, item, downloadedBytes, totalBytes });
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  return Buffer.concat(chunks);
};

const fetchFileVerified = async (
  files: FileSystem,
  fetchFn: GuardFetch,
  url: string,
  destPath: string,
  spec: LocalGuardFileSpec,
  signal: AbortSignal | undefined,
  onProgress: ((downloadedBytes: number) => void) | undefined,
): Promise<void> => {
  const response = await fetchFn(url, signal === undefined ? undefined : { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status} downloading ${spec.path} from ${url}`);
  const hash = createHash('sha256');
  const chunks: Buffer[] = [];
  let downloadedBytes = 0;
  if (response.body === null) {
    const buf = Buffer.from(await response.arrayBuffer());
    hash.update(buf);
    chunks.push(buf);
    downloadedBytes = buf.length;
    onProgress?.(downloadedBytes);
  } else {
    const reader = response.body.getReader();
    try {
      for (;;) {
        signal?.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        hash.update(buf);
        chunks.push(buf);
        downloadedBytes += buf.length;
        onProgress?.(downloadedBytes);
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    }
  }
  if (downloadedBytes !== spec.size) {
    throw new Error(`${spec.path} size mismatch: expected ${spec.size}, got ${downloadedBytes}`);
  }
  const actualSha = hash.digest('hex');
  if (actualSha !== spec.sha256) {
    throw new Error(`${spec.path} sha256 mismatch: expected ${spec.sha256}, got ${actualSha}`);
  }
  await files.mkdir(path.dirname(destPath));
  await files.writeFile(destPath, Buffer.concat(chunks));
};

const activePathLocks = new Map<string, Promise<void>>();

const withPathLock = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
  const prev = activePathLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  activePathLocks.set(key, mine);
  await prev;
  try {
    return await work();
  } finally {
    if (activePathLocks.get(key) === mine) activePathLocks.delete(key);
    release();
  }
};

const ensureRuntime = async (
  files: FileSystem,
  guardRoot: string,
  target: LocalGuardPlatformTarget,
  fetchFn: GuardFetch,
  signal: AbortSignal | undefined,
  onProgress: ((progress: GuardProgress) => void) | undefined,
  runtimePackages: { readonly node: PinnedNpmPackage; readonly common: PinnedNpmPackage },
): Promise<string> => {
  const runtimeDir = localGuardRuntimeDirOf(guardRoot);
  return withPathLock(path.resolve(runtimeDir), async () => {
    signal?.throwIfAborted();
    if (await runtimeReadyOf(files, runtimeDir, target)) return runtimeDir;

    const commonTgz = await fetchBufferWithProgress(fetchFn, runtimePackages.common.tarballUrl, 'runtime', runtimePackages.common.name, signal, onProgress);
    checkSriIntegrity(commonTgz, runtimePackages.common.integrity, runtimePackages.common.name);

    const nodeTgz = await fetchBufferWithProgress(fetchFn, runtimePackages.node.tarballUrl, 'runtime', runtimePackages.node.name, signal, onProgress);
    checkSriIntegrity(nodeTgz, runtimePackages.node.integrity, runtimePackages.node.name);

    await files.rm(runtimeDir, { recursive: true }).catch(() => undefined);
    await files.mkdir(runtimeDir);
    try {
      const nodeModulesDir = path.join(runtimeDir, 'node_modules');
      const ortCommonDir = path.join(nodeModulesDir, 'onnxruntime-common');
      const ortNodeDir = path.join(nodeModulesDir, 'onnxruntime-node');

      await extractPackageTgz(files, commonTgz, ortCommonDir, (rel) => rel === 'package.json' || rel.startsWith('dist/'), signal);
      const napiPrefix = `bin/napi-v6/${target.napiDir}/`;
      await extractPackageTgz(files, nodeTgz, ortNodeDir, (rel) => rel === 'package.json' || rel.startsWith('dist/') || rel.startsWith(napiPrefix), signal);

      await files.writeFile(
        path.join(runtimeDir, READY_MANIFEST_FILE),
        JSON.stringify({ version: LOCAL_GUARD_RUNTIME.version, napiDir: target.napiDir, nodeIntegrity: runtimePackages.node.integrity, commonIntegrity: runtimePackages.common.integrity }, null, 2),
      );
      if (!(await runtimeReadyOf(files, runtimeDir, target))) {
        throw new Error(`extracted runtime did not contain required files for ${target.platform}-${target.arch}`);
      }
      return runtimeDir;
    } catch (error) {
      await files.rm(runtimeDir, { recursive: true }).catch(() => undefined);
      throw error;
    }
  });
};

export const ensureGuardModel = async (options: EnsureGuardOptions): Promise<{ readonly modelDir: string; readonly runtimeDir: string; readonly entry: LocalGuardCatalogEntry }> => {
  const { guardRoot, modelId, fetchFn, signal, onProgress, platform } = options;
  const files = options.files ?? nodeFileSystem;
  const entry = options.entry ?? localGuardCatalogEntryOf(modelId);
  if (entry === undefined) throw new RangeError(`unknown local-guard catalog model ${JSON.stringify(modelId)}`);
  const arch = options.arch ?? process.arch;
  const target = localGuardPlatformOf(platform, arch);
  if (target === undefined) throw new Error(`local-guard is not supported on ${platform}-${arch}`);

  const runtimePackages = options.runtimePackages ?? { node: LOCAL_GUARD_RUNTIME.node, common: LOCAL_GUARD_RUNTIME.common };

  const runtimeDir = await ensureRuntime(files, guardRoot, target, fetchFn, signal, onProgress, runtimePackages);
  const modelDir = options.entry !== undefined ? path.join(localGuardModelsRootOf(guardRoot), modelId) : localGuardModelDirOf(guardRoot, modelId);
  return withPathLock(path.resolve(modelDir), async () => {
    signal?.throwIfAborted();
    if ((await pathExists(files, modelDir)) && (await inspectModelFiles(files, modelDir, entry, false)) === undefined) {
      return { modelDir, runtimeDir, entry };
    }

    await files.rm(modelDir, { recursive: true }).catch(() => undefined);
    await files.mkdir(modelDir);
    try {
      let completedBase = 0;
      for (const spec of entry.files) {
        signal?.throwIfAborted();
        const dest = path.join(modelDir, ...spec.path.split('/'));
        await fetchFileVerified(files, fetchFn, localGuardFileUrlOf(entry, spec.path), dest, spec, signal, (fileDownloaded) => {
          onProgress?.({ phase: 'model', item: spec.path, downloadedBytes: completedBase + fileDownloaded, totalBytes: entry.totalBytes });
        });
        completedBase += spec.size;
      }
      await files.writeFile(path.join(modelDir, READY_MANIFEST_FILE), JSON.stringify({ id: entry.id, revision: entry.revision }, null, 2));
      return { modelDir, runtimeDir, entry };
    } catch (error) {
      await files.rm(modelDir, { recursive: true }).catch(() => undefined);
      throw error;
    }
  });
};

export const removeGuardModel = async (guardRoot: string, modelId: string, files: FileSystem = nodeFileSystem): Promise<void> => {
  const modelDir = localGuardModelDirOf(guardRoot, modelId);
  await withPathLock(path.resolve(modelDir), () => files.rm(modelDir, { recursive: true }));
  const runtimeDir = localGuardRuntimeDirOf(guardRoot);
  await withPathLock(path.resolve(runtimeDir), async () => {
    const modelsRoot = localGuardModelsRootOf(guardRoot);
    let remaining: string[] = [];
    if (await pathExists(files, modelsRoot)) {
      const dirents = await files.readdirEntries(modelsRoot);
      remaining = dirents.filter((dirent) => dirent.isDirectory()).map((dirent) => dirent.name);
    }
    if (remaining.length === 0) {
      await files.rm(path.dirname(runtimeDir), { recursive: true });
    }
  });
};
