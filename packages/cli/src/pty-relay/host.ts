import { getAssetKeys, getRawAsset, isSea } from 'node:sea';
import { PTY_RELAY_MANIFEST_ASSET } from '@momonga/foundation';
import type { KernelLockMechanism } from '@momonga/foundation';
import { hostExtractedPtyRelay, hostPlatform, hostPrebuiltPtyRelay } from '../node-ports.ts';

export type PtyRelaySource = (paths: { executables: string }, locks: { mechanism: KernelLockMechanism }) => () => Promise<string>;

export type PtyRelayHost = {
  platform: NodeJS.Platform;
  embedded: { present(name: string): boolean; raw(name: string): Uint8Array } | undefined;
  prebuilt(executablesRoot: string, lock: KernelLockMechanism): () => Promise<() => string>;
  extracted(asset: (name: string) => Uint8Array, executablesRoot: string, lock: KernelLockMechanism): Promise<string>;
};

const seaAssets = (): PtyRelayHost['embedded'] => (isSea() ? { present: (name) => getAssetKeys().includes(name), raw: (name) => new Uint8Array(getRawAsset(name)) } : undefined);

export const ptyRelaySourceOf = ({ platform, embedded, prebuilt, extracted }: PtyRelayHost): PtyRelaySource | undefined => {
  if (platform === 'win32') return undefined;
  if (embedded === undefined) {
    return (paths, locks) => {
      const built = prebuilt(paths.executables, locks.mechanism);
      return async () => (await built())();
    };
  }
  if (!embedded.present(PTY_RELAY_MANIFEST_ASSET)) return undefined;
  return (paths, locks) => () => extracted(embedded.raw, paths.executables, locks.mechanism);
};

export const hostPtyRelaySource = (): PtyRelaySource | undefined =>
  ptyRelaySourceOf({ platform: hostPlatform(), embedded: seaAssets(), prebuilt: hostPrebuiltPtyRelay, extracted: hostExtractedPtyRelay });
