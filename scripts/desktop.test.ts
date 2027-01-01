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

  it('builds Linux desktop compile command with pkg-config flags', () => {
    const linux = desktopCompileCommandOf('linux-x64', '/tmp/MomongaDesktop', {
      pkgFlags: ['-I/usr/include/gtk-3.0', '-lgtk-3', '-lwebkit2gtk-4.1'],
    });
    expect(linux.file).toBe('g++');
    expect(linux.args).toContain('-lgtk-3');
    expect(linux.args).toContain('-lwebkit2gtk-4.1');
    expect(linux.args).toContain('-ldl');
    expect(linux.args).toContain('-lpthread');
  });

  it('builds Windows desktop compile commands for both Zig cross-compile and MinGW', () => {
    const zigWin = desktopCompileCommandOf('win-x64', '/tmp/MomongaDesktop.exe', { useZigWindows: true });
    expect(zigWin.file).toBe('zig');
    expect(zigWin.args).toContain('x86_64-windows-gnu');
    expect(zigWin.args).toContain('-Wl,--subsystem,windows');
    expect(zigWin.args).toContain('-lbcrypt');
    expect(zigWin.args).toContain('-lcomctl32');

    const mingwWin = desktopCompileCommandOf('win-x64', '/tmp/MomongaDesktop.exe', { useZigWindows: false });
    expect(mingwWin.file).toBe('x86_64-w64-mingw32-g++');
    expect(mingwWin.args).toContain('-mwindows');
    expect(mingwWin.args).toContain('-lbcrypt');
  });
});
