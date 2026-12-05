import { checkedBundledExecutable, ensureBundledExecutable, parseBundledExecutableManifest } from './bundled-executable.ts';
import type { BundledExecutableKind, BundledExecutableManifest, BundledExecutablePorts } from './bundled-executable.ts';

export const COMPUTER_USE_MANIFEST_ASSET = 'computer-use-manifest.json';
export const COMPUTER_USE_BINARY_ASSET = 'macos-computer-use';
export const COMPUTER_USE_BINARY_NAME = 'momonga-computer-use';

export class ComputerUseDistributionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ComputerUseDistributionError';
  }
}

const COMPUTER_USE_EXECUTABLE: BundledExecutableKind = {
  what: 'computer-use helper',
  manifestAsset: COMPUTER_USE_MANIFEST_ASSET,
  folder: 'computer-use',
  failure: (message) => new ComputerUseDistributionError(message),
};

export const parseComputerUseManifest = (text: string): BundledExecutableManifest =>
  parseBundledExecutableManifest(COMPUTER_USE_EXECUTABLE, text);

export const ensureBundledComputerUse = (ports: BundledExecutablePorts): Promise<string> =>
  ensureBundledExecutable(COMPUTER_USE_EXECUTABLE, ports);

export const checkedComputerUse = (file: string, sha256: string, read: (file: string) => Uint8Array): (() => string) =>
  checkedBundledExecutable(COMPUTER_USE_EXECUTABLE, file, sha256, read);
