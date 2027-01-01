import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { repoRoot } from './bundle.ts';

export type DesktopTarget = 'darwin-arm64' | 'linux-x64' | 'win-x64';

const hasBinary = (name: string): boolean => {
  try {
    execFileSync(name, ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

const readLinuxPkgConfigFlags = (): string[] => {
  for (const webkitPkg of ['webkit2gtk-4.1', 'webkit2gtk-4.0']) {
    try {
      const out = execFileSync('pkg-config', ['--cflags', '--libs', 'gtk+-3.0', webkitPkg], {
        encoding: 'utf8',
      }).trim();
      if (out !== '') return out.split(/\s+/).filter(Boolean);
    } catch {
      // Try next webkit2gtk ABI version.
    }
  }
  return [];
};

export const desktopCompileCommandOf = (
  target: DesktopTarget,
  outPath: string,
  options?: { readonly pkgFlags?: readonly string[]; readonly useZigWindows?: boolean },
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
    const pkgFlags = options?.pkgFlags ?? readLinuxPkgConfigFlags();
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
        ...pkgFlags,
        '-ldl',
        '-lpthread',
      ],
    };
  }
  const useZig = options?.useZigWindows ?? hasBinary('zig');
  if (useZig) {
    return {
      file: 'zig',
      args: [
        'c++',
        '-target',
        'x86_64-windows-gnu',
        '-std=c++20',
        '-O2',
        '-Wl,--subsystem,windows',
        '-municode',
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
        '-ladvapi32',
        '-luser32',
        '-lcomctl32',
      ],
    };
  }
  return {
    file: 'x86_64-w64-mingw32-g++',
    args: [
      '-std=c++20',
      '-O2',
      '-mwindows',
      '-municode',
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
      '-ladvapi32',
      '-luser32',
      '-lcomctl32',
    ],
  };
};

const generateDesktopIcons = (outDir: string): string => {
  const iconDir = path.join(outDir, 'icons');
  fs.mkdirSync(iconDir, { recursive: true });
  execFileSync('python3', [path.join(repoRoot, 'desktop/assets/generate_icons.py'), iconDir], { stdio: 'inherit' });
  return iconDir;
};

export const buildMacOsDesktopApp = (options?: {
  readonly outDir?: string;
  readonly version?: string;
  readonly momongaBin?: string;
  readonly skipCodesign?: boolean;
}): string => {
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

  const iconDir = generateDesktopIcons(outDir);
  const icnsSrc = path.join(iconDir, 'momonga.icns');
  if (fs.existsSync(icnsSrc)) {
    fs.copyFileSync(icnsSrc, path.join(resourcesDir, 'momonga.icns'));
  }

  const plistTemplate = fs.readFileSync(path.join(repoRoot, 'desktop/packaging/macos/Info.plist.in'), 'utf8');
  fs.writeFileSync(path.join(appDir, 'Contents', 'Info.plist'), plistTemplate.replaceAll('@VERSION@', version));

  const candidateBin = options?.momongaBin ?? path.join(repoRoot, 'dist', 'sea', 'momonga');
  if (fs.existsSync(candidateBin)) {
    const destBin = path.join(macOsDir, 'momonga');
    fs.copyFileSync(candidateBin, destBin);
    fs.chmodSync(destBin, 0o755);
  }

  if (options?.skipCodesign !== true) {
    const entitlements = path.join(repoRoot, 'desktop/packaging/macos/MomongaCode.entitlements');
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--entitlements', entitlements, binPath], {
      stdio: 'inherit',
    });
    const bundledCli = path.join(macOsDir, 'momonga');
    if (fs.existsSync(bundledCli)) {
      execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', bundledCli], { stdio: 'inherit' });
    }
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--entitlements', entitlements, appDir], {
      stdio: 'inherit',
    });
  }
  return appDir;
};

export const buildLinuxDesktopApp = (options?: { readonly outDir?: string; readonly momongaBin?: string }): string => {
  const outDir = options?.outDir ?? path.join(repoRoot, 'dist', 'desktop');
  fs.mkdirSync(outDir, { recursive: true });
  const binPath = path.join(outDir, 'MomongaDesktop');
  const cmd = desktopCompileCommandOf('linux-x64', binPath);
  execFileSync(cmd.file, [...cmd.args], { stdio: 'inherit' });
  generateDesktopIcons(outDir);
  if (options?.momongaBin && fs.existsSync(options.momongaBin)) {
    const dest = path.join(outDir, 'momonga');
    fs.copyFileSync(options.momongaBin, dest);
    fs.chmodSync(dest, 0o755);
  }
  return binPath;
};

export const buildWindowsDesktopExe = (options?: { readonly outDir?: string; readonly momongaBin?: string }): string => {
  const outDir = options?.outDir ?? path.join(repoRoot, 'dist', 'desktop');
  fs.mkdirSync(outDir, { recursive: true });
  const exePath = path.join(outDir, 'MomongaDesktop.exe');
  const cmd = desktopCompileCommandOf('win-x64', exePath);
  execFileSync(cmd.file, [...cmd.args], { stdio: 'inherit' });
  generateDesktopIcons(outDir);
  if (options?.momongaBin && fs.existsSync(options.momongaBin)) {
    const dest = path.join(outDir, 'momonga.exe');
    fs.copyFileSync(options.momongaBin, dest);
  }
  return exePath;
};

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      target: { type: 'string', default: 'darwin-arm64' },
      'momonga-bin': { type: 'string' },
      'out-dir': { type: 'string' },
      'skip-codesign': { type: 'boolean', default: false },
      smoke: { type: 'boolean', default: false },
    },
  });
  if (values.target === 'linux-x64') {
    const built = buildLinuxDesktopApp({
      ...(values['out-dir'] === undefined ? {} : { outDir: values['out-dir'] }),
      ...(values['momonga-bin'] === undefined ? {} : { momongaBin: values['momonga-bin'] }),
    });
    console.log(`Built ${built}`);
    if (values.smoke) execFileSync(built, ['--smoke-test'], { stdio: 'inherit' });
  } else if (values.target === 'win-x64') {
    const built = buildWindowsDesktopExe({
      ...(values['out-dir'] === undefined ? {} : { outDir: values['out-dir'] }),
      ...(values['momonga-bin'] === undefined ? {} : { momongaBin: values['momonga-bin'] }),
    });
    console.log(`Built ${built}`);
  } else {
    const appDir = buildMacOsDesktopApp({
      ...(values['out-dir'] === undefined ? {} : { outDir: values['out-dir'] }),
      ...(values['momonga-bin'] === undefined ? {} : { momongaBin: values['momonga-bin'] }),
      ...(values['skip-codesign'] ? { skipCodesign: true } : {}),
    });
    console.log(`Built ${appDir}`);
    if (values.smoke) {
      const binPath = path.join(appDir, 'Contents', 'MacOS', 'MomongaDesktop');
      execFileSync(binPath, ['--smoke-test'], { stdio: 'inherit' });
    }
  }
}
