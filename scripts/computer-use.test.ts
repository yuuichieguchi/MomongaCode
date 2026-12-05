import { describe, expect, it } from 'vitest';
import {
  COMPUTER_USE_SOURCE_FILES,
  buildComputerUseAssets,
  computerUseCompileCommandOf,
  computerUseTargetOf,
} from './computer-use.ts';

describe('scripts/computer-use', () => {
  it('maps darwin targets and refuses non-darwin platforms cleanly', () => {
    expect(computerUseTargetOf('darwin', 'arm64')).toBe('darwin-arm64');
    expect(() => computerUseTargetOf('linux', 'x64')).toThrow(/not for linux-x64/);
  });

  it('constructs a swiftc command with required public Apple frameworks and module cache path', () => {
    expect(COMPUTER_USE_SOURCE_FILES.some((file) => file.endsWith('/AppIcon.swift'))).toBe(true);
    const cmd = computerUseCompileCommandOf(['a.swift', 'b.swift'], '/tmp/out/macos-computer-use', 'darwin-arm64', '/tmp/modcache');
    expect(cmd.file).toBe('swiftc');
    expect(cmd.args).toContain('ScreenCaptureKit');
    expect(cmd.args).toContain('ApplicationServices');
    expect(cmd.args).toContain('AppKit');
    expect(cmd.args).toContain('CoreText');
    expect(cmd.args).toContain('ImageIO');
    expect(cmd.args).toContain('/tmp/modcache');
    expect(cmd.args).toContain('/tmp/out/macos-computer-use');
  });

  it('returns empty assets when target is non-macOS', async () => {
    await expect(buildComputerUseAssets('/tmp/unused', 'linux-x64')).resolves.toEqual({});
  });
});
