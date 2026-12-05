import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  COMPUTER_USE_APP_ARCHIVE_ASSET,
  COMPUTER_USE_APP_ARCHIVE_NAME,
  COMPUTER_USE_APP_MANIFEST_ASSET,
  COMPUTER_USE_BINARY_ASSET,
  COMPUTER_USE_BINARY_NAME,
  COMPUTER_USE_MANIFEST_ASSET,
  LINUX_COMPUTER_USE_BINARY_ASSET,
  LINUX_COMPUTER_USE_BINARY_NAME,
  LINUX_SOCKET_GUARD_COMPILER_MISSING_EXIT,
  WINDOWS_COMPUTER_USE_BINARY_ASSET,
  WINDOWS_COMPUTER_USE_BINARY_NAME,
  WINDOWS_KEEPER_COMPILER_MISSING_EXIT,
  releaseTargetOf,
  sha256Hex,
} from '@momonga/foundation';
import type { BundledExecutableManifest, ReleaseTargetName } from '@momonga/foundation';
import {
  COMPUTER_USE_APP_BINARY_NAME,
  COMPUTER_USE_APP_ICON_FILE_NAME,
  buildComputerUseInfoPlist,
} from '@momonga/tools';
import { repoRoot } from './bundle.ts';
import { zigCacheDir } from './windows-keeper.ts';

export const COMPUTER_USE_SOURCE_DIR = `${repoRoot}native/macos-computer-use`;
export const COMPUTER_USE_SOURCE_FILES = [
  `${COMPUTER_USE_SOURCE_DIR}/Accessibility.swift`,
  `${COMPUTER_USE_SOURCE_DIR}/AppIcon.swift`,
  `${COMPUTER_USE_SOURCE_DIR}/Capture.swift`,
  `${COMPUTER_USE_SOURCE_DIR}/ViewerWindow.swift`,
  `${COMPUTER_USE_SOURCE_DIR}/main.swift`,
] as const;

export const WINDOWS_COMPUTER_USE_SOURCE_DIR = `${repoRoot}native/windows-computer-use`;
export const WINDOWS_COMPUTER_USE_SOURCE_FILES = [
  `${WINDOWS_COMPUTER_USE_SOURCE_DIR}/main.cpp`,
] as const;

export const LINUX_COMPUTER_USE_SOURCE_DIR = `${repoRoot}native/linux-computer-use`;
export const LINUX_COMPUTER_USE_SOURCE_FILES = [
  `${LINUX_COMPUTER_USE_SOURCE_DIR}/main.cpp`,
] as const;

export type ComputerUseTargetSpec =
  | { readonly kind: 'swift'; readonly swiftTarget: string; readonly asset: string; readonly name: string }
  | { readonly kind: 'zig-cpp'; readonly zigTarget: string; readonly asset: string; readonly name: string }
  | { readonly kind: 'zig-linux-cpp'; readonly zigTarget: string; readonly asset: string; readonly name: string };

export const COMPUTER_USE_TARGETS: Readonly<Partial<Record<ReleaseTargetName, ComputerUseTargetSpec>>> = {
  'darwin-arm64': {
    kind: 'swift',
    swiftTarget: 'arm64-apple-macosx14.0',
    asset: COMPUTER_USE_BINARY_ASSET,
    name: COMPUTER_USE_BINARY_NAME,
  },
  'win-x64': {
    kind: 'zig-cpp',
    zigTarget: 'x86_64-windows-gnu',
    asset: WINDOWS_COMPUTER_USE_BINARY_ASSET,
    name: WINDOWS_COMPUTER_USE_BINARY_NAME,
  },
  'linux-x64': {
    kind: 'zig-linux-cpp',
    zigTarget: 'x86_64-linux-musl',
    asset: LINUX_COMPUTER_USE_BINARY_ASSET,
    name: LINUX_COMPUTER_USE_BINARY_NAME,
  },
  'linux-arm64': {
    kind: 'zig-linux-cpp',
    zigTarget: 'aarch64-linux-musl',
    asset: LINUX_COMPUTER_USE_BINARY_ASSET,
    name: LINUX_COMPUTER_USE_BINARY_NAME,
  },
};

const FRAMEWORKS = [
  'AppKit',
  'ApplicationServices',
  'CoreText',
  'ImageIO',
  'ScreenCaptureKit',
  'CoreGraphics',
  'CoreMedia',
  'CoreImage',
  'Foundation',
] as const;

const WINDOWS_LIBS = [
  '-luser32',
  '-lgdi32',
  '-lgdiplus',
  '-lole32',
  '-loleaut32',
  '-lshell32',
  '-lpsapi',
  '-ldwmapi',
  '-lshlwapi',
] as const;

const computerUseTargetRefusal = (named: string): Error =>
  new Error(`the computer-use helper is built for ${Object.keys(COMPUTER_USE_TARGETS).join(', ')}, not for ${named}`);

const computerUseTargetNamed = (named: string): ReleaseTargetName => {
  if (!Object.hasOwn(COMPUTER_USE_TARGETS, named)) throw computerUseTargetRefusal(named);
  return named as ReleaseTargetName;
};

export const computerUseTargetOf = (platform: NodeJS.Platform, arch: string): ReleaseTargetName => {
  const target = releaseTargetOf(platform, arch);
  if (target === undefined) throw computerUseTargetRefusal(`${platform}-${arch}`);
  return computerUseTargetNamed(target);
};

export const computerUseCompileCommandOf = (
  sources: readonly string[],
  output: string,
  target: ReleaseTargetName,
  moduleCacheDir: string,
): { file: string; args: string[] } => {
  const row = COMPUTER_USE_TARGETS[target];
  if (row === undefined) throw computerUseTargetRefusal(target);
  if (row.kind === 'zig-cpp') {
    return {
      file: 'zig',
      args: [
        'c++',
        '-target',
        row.zigTarget,
        '-municode',
        '-std=c++17',
        '-Os',
        '-s',
        '-Wall',
        '-Wextra',
        '-o',
        output,
        ...sources,
        ...WINDOWS_LIBS,
      ],
    };
  }
  if (row.kind === 'zig-linux-cpp') {
    return {
      file: 'zig',
      args: [
        'c++',
        '-target',
        row.zigTarget,
        '-static',
        '-std=c++17',
        '-Os',
        '-s',
        '-Wall',
        '-Wextra',
        '-pthread',
        '-o',
        output,
        ...sources,
      ],
    };
  }
  return {
    file: 'swiftc',
    args: [
      '-O',
      '-target',
      row.swiftTarget,
      '-module-cache-path',
      moduleCacheDir,
      ...FRAMEWORKS.flatMap((framework) => ['-framework', framework]),
      ...sources,
      '-o',
      output,
    ],
  };
};

const compilerMissing = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT';

export const compileComputerUse = (output: string, target: ReleaseTargetName, moduleCacheDir: string): void => {
  const row = COMPUTER_USE_TARGETS[target];
  if (row === undefined) throw computerUseTargetRefusal(target);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.mkdirSync(moduleCacheDir, { recursive: true });
  const sources =
    row.kind === 'zig-cpp'
      ? WINDOWS_COMPUTER_USE_SOURCE_FILES
      : row.kind === 'zig-linux-cpp'
        ? LINUX_COMPUTER_USE_SOURCE_FILES
        : COMPUTER_USE_SOURCE_FILES;
  const { file, args } = computerUseCompileCommandOf(sources, output, target, moduleCacheDir);
  if (row.kind === 'zig-cpp' || row.kind === 'zig-linux-cpp') {
    fs.mkdirSync(zigCacheDir, { recursive: true });
    execFileSync(file, args, {
      env: { ...process.env, ZIG_GLOBAL_CACHE_DIR: zigCacheDir, ZIG_LOCAL_CACHE_DIR: zigCacheDir },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    return;
  }
  execFileSync(file, args, {
    env: { ...process.env, CLANG_MODULE_CACHE_PATH: moduleCacheDir },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
};

export const stageComputerUseApp = (
  workDir: string,
  appPath: string,
  target: ReleaseTargetName,
): string => {
  const row = COMPUTER_USE_TARGETS[target];
  if (row === undefined || row.kind !== 'swift') {
    throw new Error(`--stage-app is only supported for macOS targets, not for ${target}`);
  }
  const directory = path.join(workDir, 'computer-use');
  const moduleCacheDir = path.join(workDir, 'computer-use-swift-cache');
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  const binaryFile = path.join(directory, COMPUTER_USE_BINARY_ASSET);
  compileComputerUse(binaryFile, target, moduleCacheDir);

  fs.rmSync(appPath, { recursive: true, force: true });
  const macOsDir = path.join(appPath, 'Contents', 'MacOS');
  const resourcesDir = path.join(appPath, 'Contents', 'Resources');
  fs.mkdirSync(macOsDir, { recursive: true, mode: 0o755 });
  fs.mkdirSync(resourcesDir, { recursive: true, mode: 0o755 });

  fs.writeFileSync(path.join(appPath, 'Contents', 'Info.plist'), buildComputerUseInfoPlist(), { mode: 0o644 });
  const destExec = path.join(macOsDir, COMPUTER_USE_APP_BINARY_NAME);
  fs.copyFileSync(binaryFile, destExec);
  fs.chmodSync(destExec, 0o755);
  execFileSync(binaryFile, ['--write-icon', path.join(resourcesDir, COMPUTER_USE_APP_ICON_FILE_NAME)], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  return appPath;
};

export const buildComputerUseAssets = async (
  workDir: string,
  target: ReleaseTargetName,
  options?: { readonly appArchive?: string },
): Promise<Record<string, string>> => {
  const row = COMPUTER_USE_TARGETS[target];
  if (row === undefined) return {};
  if (row.kind === 'swift' && process.platform !== 'darwin') return {};
  const directory = path.join(workDir, 'computer-use');
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });

  if (row.kind === 'swift' && options?.appArchive !== undefined) {
    const archiveBytes = fs.readFileSync(options.appArchive);
    if (archiveBytes.length === 0) {
      throw new Error(`the computer-use app archive is empty: ${options.appArchive}`);
    }
    const manifest: BundledExecutableManifest = {
      target,
      binary: {
        asset: COMPUTER_USE_APP_ARCHIVE_ASSET,
        sha256: sha256Hex(archiveBytes),
        size: archiveBytes.length,
        name: COMPUTER_USE_APP_ARCHIVE_NAME,
      },
    };
    const manifestFile = path.join(directory, COMPUTER_USE_APP_MANIFEST_ASSET);
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    return { [COMPUTER_USE_APP_MANIFEST_ASSET]: manifestFile, [COMPUTER_USE_APP_ARCHIVE_ASSET]: options.appArchive };
  }

  const moduleCacheDir = path.join(workDir, 'computer-use-swift-cache');
  const binaryFile = path.join(directory, row.asset);
  compileComputerUse(binaryFile, target, moduleCacheDir);
  const binary = fs.readFileSync(binaryFile);
  const manifest: BundledExecutableManifest = {
    target,
    binary: {
      asset: row.asset,
      sha256: sha256Hex(binary),
      size: binary.length,
      name: row.name,
    },
  };
  const manifestFile = path.join(directory, COMPUTER_USE_MANIFEST_ASSET);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  return { [COMPUTER_USE_MANIFEST_ASSET]: manifestFile, [row.asset]: binaryFile };
};

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      'work-dir': { type: 'string', default: `${repoRoot}dist/computer-use` },
      target: { type: 'string' },
      'stage-app': { type: 'string' },
    },
  });
  const target = values.target === undefined ? computerUseTargetOf(process.platform, process.arch) : computerUseTargetNamed(values.target);
  const row = COMPUTER_USE_TARGETS[target]!;
  try {
    if (values['stage-app'] !== undefined) {
      const staged = stageComputerUseApp(values['work-dir'], values['stage-app'], target);
      process.stdout.write(`${staged}\n`);
    } else {
      const assets = await buildComputerUseAssets(values['work-dir'], target);
      const binary = assets[row.asset];
      if (binary !== undefined) process.stdout.write(`${binary}\n`);
    }
  } catch (error) {
    if (!compilerMissing(error)) throw error;
    const isZig = row.kind === 'zig-cpp' || row.kind === 'zig-linux-cpp';
    const compiler = isZig ? 'zig' : 'swiftc';
    process.stderr.write(`${compiler} was not found on PATH, so the computer-use helper cannot be compiled\n`);
    process.exit(isZig ? WINDOWS_KEEPER_COMPILER_MISSING_EXIT : LINUX_SOCKET_GUARD_COMPILER_MISSING_EXIT);
  }
}
