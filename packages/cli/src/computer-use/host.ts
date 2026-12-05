import { getAssetKeys, getRawAsset, isSea } from 'node:sea';
import { COMPUTER_USE_MANIFEST_ASSET } from '@momonga/foundation';
import type { KernelLockMechanism } from '@momonga/foundation';
import { hostExtractedComputerUse, hostPlatform, hostPrebuiltOrSourceComputerUse } from '../node-ports.ts';

export type ComputerUseSource = (paths: { executables: string }, locks: { mechanism: KernelLockMechanism }) => () => Promise<string>;

export type ComputerUseHost = {
  platform: NodeJS.Platform;
  embedded: { present(name: string): boolean; raw(name: string): Uint8Array } | undefined;
  prebuilt(executablesRoot: string, lock: KernelLockMechanism): () => Promise<() => string>;
  extracted(asset: (name: string) => Uint8Array, executablesRoot: string, lock: KernelLockMechanism): Promise<string>;
};

const seaAssets = (): ComputerUseHost['embedded'] =>
  isSea() ? { present: (name) => getAssetKeys().includes(name), raw: (name) => new Uint8Array(getRawAsset(name)) } : undefined;

export const computerUseSourceOf = ({ platform, embedded, prebuilt, extracted }: ComputerUseHost): ComputerUseSource | undefined => {
  if (platform !== 'darwin') return undefined;
  if (embedded === undefined) {
    return (paths, locks) => {
      const built = prebuilt(paths.executables, locks.mechanism);
      return async () => (await built())();
    };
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
  });
