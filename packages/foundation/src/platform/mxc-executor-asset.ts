import { checkedBundledExecutable, ensureBundledExecutable, parseBundledExecutableManifest } from './bundled-executable.ts';
import type { BundledExecutableKind, BundledExecutableManifest, BundledExecutablePorts } from './bundled-executable.ts';

export const MXC_EXECUTOR_MANIFEST_ASSET = 'mxc-executor-manifest.json';
export const MXC_EXECUTOR_BINARY_ASSET = 'mxc-executor.exe';

export type MxcExecutorManifest = BundledExecutableManifest;

export type MxcExecutorDistributionPorts = BundledExecutablePorts;

export class MxcExecutorDistributionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MxcExecutorDistributionError';
  }
}

const MXC_EXECUTOR: BundledExecutableKind = {
  what: 'MXC executor',
  manifestAsset: MXC_EXECUTOR_MANIFEST_ASSET,
  folder: 'mxc-executor',
  failure: (message) => new MxcExecutorDistributionError(message),
};

export const parseMxcExecutorManifest = (text: string): MxcExecutorManifest => parseBundledExecutableManifest(MXC_EXECUTOR, text);

export const ensureBundledMxcExecutor = (ports: MxcExecutorDistributionPorts): Promise<string> => ensureBundledExecutable(MXC_EXECUTOR, ports);

export const checkedMxcExecutor = (file: string, sha256: string, read: (file: string) => Uint8Array): (() => string) => checkedBundledExecutable(MXC_EXECUTOR, file, sha256, read);
