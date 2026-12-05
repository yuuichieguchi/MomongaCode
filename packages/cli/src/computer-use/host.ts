import { getAssetKeys, getRawAsset, isSea } from 'node:sea';
import { COMPUTER_USE_APP_MANIFEST_ASSET, COMPUTER_USE_MANIFEST_ASSET } from '@momonga/foundation';
import type { KernelLockMechanism } from '@momonga/foundation';
import { hostExtractedComputerUse, hostExtractedComputerUseAppArchive, hostPlatform, hostPrebuiltOrSourceComputerUse } from '../node-ports.ts';

export type ComputerUseSource = (paths: { executables: string }, locks: { mechanism: KernelLockMechanism }) => () => Promise<string>;

export type ComputerUseHost = {
  platform: NodeJS.Platform;
  embedded: { present(name: string): boolean; raw(name: string): Uint8Array } | undefined;
  prebuilt(executablesRoot: string, lock: KernelLockMechanism): () => Promise<() => string>;
  extracted(asset: (name: string) => Uint8Array, executablesRoot: string, lock: KernelLockMechanism): Promise<string>;
  extractedAppArchive?: (asset: (name: string) => Uint8Array, executablesRoot: string, lock: KernelLockMechanism) => Promise<string>;
};

const seaAssets = (): ComputerUseHost['embedded'] =>
  isSea() ? { present: (name) => getAssetKeys().includes(name), raw: (name) => new Uint8Array(getRawAsset(name)) } : undefined;

export const computerUseSourceOf = ({ platform, embedded, prebuilt, extracted, extractedAppArchive }: ComputerUseHost): ComputerUseSource | undefined => {
  if (platform !== 'darwin' && platform !== 'win32' && platform !== 'linux') return undefined;
  if (embedded === undefined) {
    return (paths, locks) => {
      const built = prebuilt(paths.executables, locks.mechanism);
      return async () => (await built())();
    };
  }
  if (embedded.present(COMPUTER_USE_APP_MANIFEST_ASSET) && extractedAppArchive !== undefined) {
    return (paths, locks) => () => extractedAppArchive(embedded.raw, paths.executables, locks.mechanism);
  }
  if (!embedded.present(COMPUTER_USE_MANIFEST_ASSET)) return undefined;
  return (paths, locks) => () => extracted(embedded.raw, paths.executables, locks.mechanism);
};

export const hostComputerUseSource = (): ComputerUseSource | undefined =>
  computerUseSourceOf({
    platform: hostPlatform(),
    embedded: seaAssets(),
    prebuilt: hostPrebuiltOrSourceComputerUse,
    extracted: hostExtractedComputerUse,
    extractedAppArchive: hostExtractedComputerUseAppArchive,
  });
