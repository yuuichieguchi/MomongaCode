import path from 'node:path';
import { canDoJob } from '@momonga/protocol';
import type { ModelJob, ModelOutputKind } from '@momonga/protocol';

export const LOCAL_GUARD_PROVIDER = 'momonga-guard';

export const LOCAL_GUARD_MAX_LENGTH = 1024;

export const LOCAL_GUARD_SUPPORTED_TARGETS = [
  { platform: 'darwin', arch: 'arm64', napiDir: 'darwin/arm64' },
  { platform: 'linux', arch: 'x64', napiDir: 'linux/x64' },
  { platform: 'linux', arch: 'arm64', napiDir: 'linux/arm64' },
  { platform: 'win32', arch: 'x64', napiDir: 'win32/x64' },
  { platform: 'win32', arch: 'arm64', napiDir: 'win32/arm64' },
] as const;

export type LocalGuardPlatformTarget = (typeof LOCAL_GUARD_SUPPORTED_TARGETS)[number];

export const localGuardPlatformOf = (platform: NodeJS.Platform, arch: string): LocalGuardPlatformTarget | undefined =>
  LOCAL_GUARD_SUPPORTED_TARGETS.find((target) => target.platform === platform && target.arch === arch);

export type PinnedNpmPackage = {
  readonly name: string;
  readonly version: string;
  readonly tarballUrl: string;
  readonly integrity: string;
};

export const LOCAL_GUARD_RUNTIME = {
  version: '1.31.1',
  node: {
    name: 'onnxruntime-node',
    version: '1.31.1',
    tarballUrl: 'https://registry.npmjs.org/onnxruntime-node/-/onnxruntime-node-1.31.1.tgz',
    integrity: 'sha512-ijnSghbDHVWaQ2nDPmVccPlCHI8kH1Mx1aJ4a/qzRP16bBcVs4E3EqZQKZCkhWnbqN1tuQWxagimFtDpbPYYQw==',
  },
  common: {
    name: 'onnxruntime-common',
    version: '1.31.1',
    tarballUrl: 'https://registry.npmjs.org/onnxruntime-common/-/onnxruntime-common-1.31.1.tgz',
    integrity: 'sha512-F+nnYNiQtmNJ95V6R/isBJqiVpdANCrsMEg1OaF+Bkbl3GAtzWLR7Ng17Ld0QtYtYJyotOHPJzOQn1Y6PLZjpg==',
  },
} as const satisfies { readonly version: string; readonly node: PinnedNpmPackage; readonly common: PinnedNpmPackage };

export type LocalGuardFileSpec = {
  readonly path: 'onnx/model_int8.onnx' | 'tokenizer.json' | 'calibration.json' | 'config.json';
  readonly size: number;
  readonly sha256: string;
};

export type LocalGuardOutputKind = Extract<ModelOutputKind, 'permission' | 'memory'>;

export type LocalGuardCatalogEntry = {
  readonly id: 'momonga-guard-small' | 'momonga-guard-base' | 'momonga-memory-guard-small' | 'momonga-memory-guard-base';
  readonly outputKind: LocalGuardOutputKind;
  readonly repo: string;
  readonly revision: string;
  readonly maxLength: number;
  readonly totalBytes: number;
  readonly onnxSha256: string;
  readonly files: readonly LocalGuardFileSpec[];
};

const sumBytes = (files: readonly LocalGuardFileSpec[]): number => files.reduce((total, file) => total + file.size, 0);

const SMALL_ONNX: LocalGuardFileSpec = {
  path: 'onnx/model_int8.onnx',
  size: 142_291_259,
  sha256: 'e348b16c606733fe0d5bbc2a9f8f98e3bb68bd8bd0afce8002b7f8a7c0d0061b',
};

const SMALL_FILES: readonly LocalGuardFileSpec[] = [
  SMALL_ONNX,
  { path: 'tokenizer.json', size: 34_363_287, sha256: 'aebee76d0312011b0d73b08a255d4d11d25c83e9639324870c7b916ea102e13e' },
  { path: 'calibration.json', size: 488, sha256: '4e7282e3221ee1dad842c5fcf6f650af241a416f44566b313e16b0e9f5d1cea6' },
  { path: 'config.json', size: 2026, sha256: 'e1247eba444dfb6fcf26ff033a04f79e227b2fde7ff46c19c9ed6381369a12fb' },
];

const BASE_ONNX: LocalGuardFileSpec = {
  path: 'onnx/model_int8.onnx',
  size: 310_864_315,
  sha256: 'e3dbc414c37e97c821c14e749d77191f001bf815780e0a30b3113a02394db15a',
};

const BASE_FILES: readonly LocalGuardFileSpec[] = [
  BASE_ONNX,
  { path: 'tokenizer.json', size: 34_363_287, sha256: 'aebee76d0312011b0d73b08a255d4d11d25c83e9639324870c7b916ea102e13e' },
  { path: 'calibration.json', size: 390, sha256: '653fd53d4f0e045acec03690dd9a901a99e650049cd5f132028b612560b8d4da' },
  { path: 'config.json', size: 2027, sha256: 'cebe3fe4733e120a520d09a5219125a79fd15de0c390ac5b566a2e28bacf8cdfe0f' },
];

const MEMORY_SMALL_ONNX: LocalGuardFileSpec = {
  path: 'onnx/model_int8.onnx',
  size: 143_176_855,
  sha256: '6e099de840e6e3409a70711532fc6aa31d5345ee480fc3a5f3f1179c183d12ba',
};

const MEMORY_SMALL_FILES: readonly LocalGuardFileSpec[] = [
  MEMORY_SMALL_ONNX,
  { path: 'tokenizer.json', size: 34_363_287, sha256: 'aebee76d0312011b0d73b08a255d4d11d25c83e9639324870c7b916ea102e13e' },
  { path: 'calibration.json', size: 400, sha256: '507e101a8f73ab1d8f5bdb9fceed8b937dfad8c67717e535e32e3ded7d0a48f1' },
  { path: 'config.json', size: 2026, sha256: 'e1247eba444dfb6fcf26ff033a04f79e227b2fde7ff46c19c9ed6381369a12fb' },
];

const MEMORY_BASE_ONNX: LocalGuardFileSpec = {
  path: 'onnx/model_int8.onnx',
  size: 311_730_586,
  sha256: '7c4ca65dafdb4ca80428f19d2605bff38d1f510a81c61f68597b8ab4771fd82d',
};

const MEMORY_BASE_FILES: readonly LocalGuardFileSpec[] = [
  MEMORY_BASE_ONNX,
  { path: 'tokenizer.json', size: 34_363_287, sha256: 'aebee76d0312011b0d73b08a255d4d11d25c83e9639324870c7b916ea102e13e' },
  { path: 'calibration.json', size: 398, sha256: '74de6490e84f8e1d33ac1a62fed178fbbc5422449d70d45b9299229b38f16d28' },
  { path: 'config.json', size: 2027, sha256: 'cebe3fe4733e120a520d09a5219125a79fd15de0c390ac5b566a2e28bacf8cdfe0f' },
];

export const LOCAL_GUARD_CATALOG: readonly LocalGuardCatalogEntry[] = [
  {
    id: 'momonga-guard-small',
    outputKind: 'permission',
    repo: 'yuu1ch13/momonga-guard-small',
    revision: '00e06bbc174c1ad37a7c80f7557046088609ad56',
    maxLength: LOCAL_GUARD_MAX_LENGTH,
    totalBytes: sumBytes(SMALL_FILES),
    onnxSha256: SMALL_ONNX.sha256,
    files: SMALL_FILES,
  },
  {
    id: 'momonga-guard-base',
    outputKind: 'permission',
    repo: 'yuu1ch13/momonga-guard-base',
    revision: 'fdc56cf85e420b07220788d33aa4987463adbdc9',
    maxLength: LOCAL_GUARD_MAX_LENGTH,
    totalBytes: sumBytes(BASE_FILES),
    onnxSha256: BASE_ONNX.sha256,
    files: BASE_FILES,
  },
  {
    id: 'momonga-memory-guard-small',
    outputKind: 'memory',
    repo: 'yuu1ch13/momonga-memory-guard-small',
    revision: '69ae934f365b3b4210d413577b557d2dca111938',
    maxLength: LOCAL_GUARD_MAX_LENGTH,
    totalBytes: sumBytes(MEMORY_SMALL_FILES),
    onnxSha256: MEMORY_SMALL_ONNX.sha256,
    files: MEMORY_SMALL_FILES,
  },
  {
    id: 'momonga-memory-guard-base',
    outputKind: 'memory',
    repo: 'yuu1ch13/momonga-memory-guard-base',
    revision: '4a16024f1d662305ffdc424af22defa000245f01',
    maxLength: LOCAL_GUARD_MAX_LENGTH,
    totalBytes: sumBytes(MEMORY_BASE_FILES),
    onnxSha256: MEMORY_BASE_ONNX.sha256,
    files: MEMORY_BASE_FILES,
  },
];

export const localGuardCatalogEntryOf = (modelId: string): LocalGuardCatalogEntry | undefined =>
  LOCAL_GUARD_CATALOG.find((entry) => entry.id === modelId);

export const localGuardOutputKindOf = (modelId: string): LocalGuardOutputKind | undefined =>
  localGuardCatalogEntryOf(modelId)?.outputKind;

export const localGuardCatalogForJob = (job: ModelJob): readonly LocalGuardCatalogEntry[] =>
  LOCAL_GUARD_CATALOG.filter((entry) => canDoJob(entry, job));

export const localGuardRuntimeDirOf = (guardRoot: string): string =>
  path.join(guardRoot, 'runtime', `onnxruntime-node-${LOCAL_GUARD_RUNTIME.version}`);

export const localGuardModelsRootOf = (guardRoot: string): string => path.join(guardRoot, 'models');

export const localGuardModelDirOf = (guardRoot: string, modelId: string): string => {
  if (localGuardCatalogEntryOf(modelId) === undefined) throw new RangeError(`unknown local-guard catalog model ${JSON.stringify(modelId)}`);
  return path.join(localGuardModelsRootOf(guardRoot), modelId);
};

export const localGuardFileUrlOf = (entry: LocalGuardCatalogEntry, filePath: LocalGuardFileSpec['path']): string =>
  `https://huggingface.co/${entry.repo}/resolve/${entry.revision}/${filePath}`;
