import { describe, expect, it } from 'vitest';
import { parseLinuxSocketGuardManifest, parsePtyRelayManifest } from '@momonga/foundation';
import { builtForHost } from '../e2e/global-setup.ts';

const manifestFor = (target: string): string =>
  JSON.stringify({ target, binary: { asset: 'pty-relay', sha256: 'a'.repeat(64), size: 51160, name: 'momonga-pty-relay' } });

describe('the e2e global setup keeps a built helper only when it was built for this host', () => {
  it('builds when no manifest exists', () => {
    expect(builtForHost(undefined, parsePtyRelayManifest, 'linux-x64')).toBe(false);
  });

  it('builds when the manifest names another target', () => {
    expect(builtForHost(manifestFor('darwin-arm64'), parsePtyRelayManifest, 'linux-arm64')).toBe(false);
    expect(builtForHost(manifestFor('linux-x64'), parseLinuxSocketGuardManifest, 'linux-arm64')).toBe(false);
  });

  it('keeps a manifest of the host target', () => {
    expect(builtForHost(manifestFor('darwin-arm64'), parsePtyRelayManifest, 'darwin-arm64')).toBe(true);
    expect(builtForHost(manifestFor('linux-arm64'), parseLinuxSocketGuardManifest, 'linux-arm64')).toBe(true);
  });

  it('stops on a manifest it cannot read', () => {
    expect(() => builtForHost('{', parsePtyRelayManifest, 'darwin-arm64')).toThrow(/pty-relay-manifest.json/);
    expect(() => builtForHost(JSON.stringify({ target: 'darwin-arm64' }), parsePtyRelayManifest, 'darwin-arm64')).toThrow('the terminal relay manifest has no binary entry');
  });
});
