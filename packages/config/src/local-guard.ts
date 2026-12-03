import path from 'node:path';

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

export type LocalGuardCatalogEntry = {
  readonly id: 'momonga-guard-small' | 'momonga-guard-base';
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

export const LOCAL_GUARD_CATALOG: readonly LocalGuardCatalogEntry[] = [
  {
    id: 'momonga-guard-small',
    repo: 'yuu1ch13/momonga-guard-small',
    revision: '00e06bbc174c1ad37a7c80f7557046088609ad56',
    maxLength: LOCAL_GUARD_MAX_LENGTH,
    totalBytes: sumBytes(SMALL_FILES),
    onnxSha256: SMALL_ONNX.sha256,
    files: SMALL_FILES,
  },
  {
    id: 'momonga-guard-base',
    repo: 'yuu1ch13/momonga-guard-base',
    revision: 'fdc56cf85e420b07220788d33aa4987463adbdc9',
    maxLength: LOCAL_GUARD_MAX_LENGTH,
    totalBytes: sumBytes(BASE_FILES),
    onnxSha256: BASE_ONNX.sha256,
    files: BASE_FILES,
  },
];

export const localGuardCatalogEntryOf = (modelId: string): LocalGuardCatalogEntry | undefined =>
  LOCAL_GUARD_CATALOG.find((entry) => entry.id === modelId);

export const localGuardRuntimeDirOf = (guardRoot: string): string =>
  path.join(guardRoot, 'runtime', `onnxruntime-node-${LOCAL_GUARD_RUNTIME.version}`);

export const localGuardModelsRootOf = (guardRoot: string): string => path.join(guardRoot, 'models');

export const localGuardModelDirOf = (guardRoot: string, modelId: string): string => {
  if (localGuardCatalogEntryOf(modelId) === undefined) throw new RangeError(`unknown local-guard catalog model ${JSON.stringify(modelId)}`);
  return path.join(localGuardModelsRootOf(guardRoot), modelId);
};

export const localGuardFileUrlOf = (entry: LocalGuardCatalogEntry, filePath: LocalGuardFileSpec['path']): string =>
  `https://huggingface.co/${entry.repo}/resolve/${entry.revision}/${filePath}`;
