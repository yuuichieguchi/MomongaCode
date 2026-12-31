import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { repoRoot } from './bundle.ts';

export type DesktopTarget = 'darwin-arm64' | 'linux-x64' | 'win-x64';

export const desktopCompileCommandOf = (
  target: DesktopTarget,
  outPath: string,
): { readonly file: string; readonly args: readonly string[] } => {
  const srcDir = path.join(repoRoot, 'desktop', 'src');
  const common = path.join(srcDir, 'server_launcher.cpp');
  if (target === 'darwin-arm64') {
    return {
      file: 'clang++',
      args: [
        '-std=c++20',
        '-O2',
        '-fobjc-arc',
        '-arch',
        'arm64',
        '-mmacosx-version-min=14.0',
        `-I${srcDir}`,
        '-o',
        outPath,
        path.join(srcDir, 'desktop_macos.mm'),
        common,
        '-framework',
        'Cocoa',
        '-framework',
        'WebKit',
        '-framework',
        'UserNotifications',
      ],
    };
  }
  if (target === 'linux-x64') {
    return {
      file: 'g++',
      args: [
        '-std=c++20',
        '-O2',
        `-I${srcDir}`,
        '-o',
        outPath,
        path.join(srcDir, 'desktop_linux.cpp'),
        common,
      ],
    };
  }
  return {
    file: 'x86_64-w64-mingw32-g++',
    args: [
      '-std=c++20',
      '-O2',
      '-mwindows',
      `-I${srcDir}`,
      '-o',
      outPath,
      path.join(srcDir, 'desktop_windows.cpp'),
      common,
      '-lws2_32',
      '-lbcrypt',
      '-lshell32',
      '-lole32',
      '-luuid',
    ],
  };
};

export const buildMacOsDesktopApp = (options?: { readonly outDir?: string; readonly version?: string }): string => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'packages/cli/package.json'), 'utf8')) as { version: string };
  const version = options?.version ?? pkg.version;
  const outDir = options?.outDir ?? path.join(repoRoot, 'dist', 'desktop');
  const appDir = path.join(outDir, 'MomongaCode.app');
  const macOsDir = path.join(appDir, 'Contents', 'MacOS');
  const resourcesDir = path.join(appDir, 'Contents', 'Resources');
  fs.rmSync(appDir, { recursive: true, force: true });
  fs.mkdirSync(macOsDir, { recursive: true });
  fs.mkdirSync(resourcesDir, { recursive: true });

  const binPath = path.join(macOsDir, 'MomongaDesktop');
  const cmd = desktopCompileCommandOf('darwin-arm64', binPath);
  execFileSync(cmd.file, [...cmd.args], { stdio: 'inherit' });

  const plistTemplate = fs.readFileSync(path.join(repoRoot, 'desktop/packaging/macos/Info.plist.in'), 'utf8');
  fs.writeFileSync(path.join(appDir, 'Contents', 'Info.plist'), plistTemplate.replaceAll('@VERSION@', version));

  const bundledMain = path.join(repoRoot, 'packages/cli/dist/main.js');
  if (fs.existsSync(bundledMain)) {
    const wrapperPath = path.join(macOsDir, 'momonga');
    fs.writeFileSync(wrapperPath, `#!/bin/sh\nexec node "${bundledMain}" "$@"\n`, { mode: 0o755 });
  }
  return appDir;
};

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      smoke: { type: 'boolean', default: false },
      'out-dir': { type: 'string' },
    },
  });
  const appDir = buildMacOsDesktopApp(values['out-dir'] === undefined ? {} : { outDir: values['out-dir'] });
  console.log(`Built ${appDir}`);
  if (values.smoke) {
    const binPath = path.join(appDir, 'Contents', 'MacOS', 'MomongaDesktop');
    execFileSync(binPath, ['--smoke-test'], { stdio: 'inherit' });
  }
}
