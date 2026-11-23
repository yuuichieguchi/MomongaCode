import { checkedBundledExecutable, ensureBundledExecutable, parseBundledExecutableManifest } from './bundled-executable.ts';
import type { BundledExecutableKind, BundledExecutableManifest, BundledExecutablePorts } from './bundled-executable.ts';

export const BUSYBOX_MANIFEST_ASSET = 'busybox-manifest.json';
export const BUSYBOX_BINARY_ASSET = 'busybox.exe';

export type BusyboxManifest = BundledExecutableManifest;

export type BusyboxDistributionPorts = BundledExecutablePorts;

export class BusyboxDistributionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BusyboxDistributionError';
  }
}

const BUSYBOX: BundledExecutableKind = {
  what: 'BusyBox',
  manifestAsset: BUSYBOX_MANIFEST_ASSET,
  folder: 'busybox',
  failure: (message) => new BusyboxDistributionError(message),
};

export const parseBusyboxManifest = (text: string): BusyboxManifest => parseBundledExecutableManifest(BUSYBOX, text);

export const ensureBundledBusybox = (ports: BusyboxDistributionPorts): Promise<string> => ensureBundledExecutable(BUSYBOX, ports);

export const checkedBusybox = (file: string, sha256: string, read: (file: string) => Uint8Array): (() => string) => checkedBundledExecutable(BUSYBOX, file, sha256, read);
