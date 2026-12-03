import { checkedBundledExecutable, ensureBundledExecutable, parseBundledExecutableManifest } from './bundled-executable.ts';
import type { BundledExecutableKind, BundledExecutableManifest, BundledExecutablePorts } from './bundled-executable.ts';

export const PTY_RELAY_MANIFEST_ASSET = 'pty-relay-manifest.json';
export const PTY_RELAY_BINARY_ASSET = 'pty-relay';
export const PTY_RELAY_BINARY_NAME = 'momonga-pty-relay';

export class PtyRelayDistributionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PtyRelayDistributionError';
  }
}

const PTY_RELAY: BundledExecutableKind = {
  what: 'terminal relay',
  manifestAsset: PTY_RELAY_MANIFEST_ASSET,
  folder: 'pty-relay',
  failure: (message) => new PtyRelayDistributionError(message),
};

export const parsePtyRelayManifest = (text: string): BundledExecutableManifest => parseBundledExecutableManifest(PTY_RELAY, text);

export const ensureBundledPtyRelay = (ports: BundledExecutablePorts): Promise<string> => ensureBundledExecutable(PTY_RELAY, ports);

export const checkedPtyRelay = (file: string, sha256: string, read: (file: string) => Uint8Array): (() => string) => checkedBundledExecutable(PTY_RELAY, file, sha256, read);
