import { describe, expect, it } from 'vitest';
import { desktopCompileCommandOf } from './desktop.ts';

describe('desktop build script', () => {
  it('builds macOS clang++ WebKit/UserNotifications command', () => {
    const cmd = desktopCompileCommandOf('darwin-arm64', '/tmp/MomongaDesktop');
    expect(cmd.file).toBe('clang++');
    expect(cmd.args).toContain('WebKit');
    expect(cmd.args).toContain('UserNotifications');
    expect(cmd.args).toContain('Cocoa');
  });

  it('builds Linux and Windows desktop compile commands', () => {
    const linux = desktopCompileCommandOf('linux-x64', '/tmp/MomongaDesktop');
    expect(linux.file).toBe('g++');
    const win = desktopCompileCommandOf('win-x64', '/tmp/MomongaDesktop.exe');
    expect(win.args).toContain('-mwindows');
    expect(win.args).toContain('-lbcrypt');
  });
});
