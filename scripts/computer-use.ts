import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  COMPUTER_USE_BINARY_ASSET,
  COMPUTER_USE_BINARY_NAME,
  COMPUTER_USE_MANIFEST_ASSET,
  LINUX_SOCKET_GUARD_COMPILER_MISSING_EXIT,
  releaseTargetOf,
  sha256Hex,
} from '@momonga/foundation';
import type { BundledExecutableManifest, ReleaseTargetName } from '@momonga/foundation';
import { repoRoot } from './bundle.ts';

export const COMPUTER_USE_SOURCE_DIR = `${repoRoot}native/macos-computer-use`;
export const COMPUTER_USE_SOURCE_FILES = [
  `${COMPUTER_USE_SOURCE_DIR}/Accessibility.swift`,
  `${COMPUTER_USE_SOURCE_DIR}/AppIcon.swift`,
  `${COMPUTER_USE_SOURCE_DIR}/Capture.swift`,
  `${COMPUTER_USE_SOURCE_DIR}/ViewerWindow.swift`,
  `${COMPUTER_USE_SOURCE_DIR}/main.swift`,
] as const;

export const COMPUTER_USE_TARGETS: Readonly<Partial<Record<ReleaseTargetName, { readonly swiftTarget: string }>>> = {
  'darwin-arm64': { swiftTarget: 'arm64-apple-macosx14.0' },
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
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.mkdirSync(moduleCacheDir, { recursive: true });
  const { file, args } = computerUseCompileCommandOf(COMPUTER_USE_SOURCE_FILES, output, target, moduleCacheDir);
  execFileSync(file, args, {
    env: { ...process.env, CLANG_MODULE_CACHE_PATH: moduleCacheDir },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
};

export const buildComputerUseAssets = async (
  workDir: string,
  target: ReleaseTargetName,
): Promise<Record<string, string>> => {
  if (COMPUTER_USE_TARGETS[target] === undefined) return {};
  if (process.platform !== 'darwin') return {};
  const directory = path.join(workDir, 'computer-use');
  const moduleCacheDir = path.join(workDir, 'computer-use-swift-cache');
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  const binaryFile = path.join(directory, COMPUTER_USE_BINARY_ASSET);
  compileComputerUse(binaryFile, target, moduleCacheDir);
  const binary = fs.readFileSync(binaryFile);
  const manifest: BundledExecutableManifest = {
    target,
    binary: {
      asset: COMPUTER_USE_BINARY_ASSET,
      sha256: sha256Hex(binary),
      size: binary.length,
      name: COMPUTER_USE_BINARY_NAME,
    },
  };
  const manifestFile = path.join(directory, COMPUTER_USE_MANIFEST_ASSET);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  return { [COMPUTER_USE_MANIFEST_ASSET]: manifestFile, [COMPUTER_USE_BINARY_ASSET]: binaryFile };
};

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      'work-dir': { type: 'string', default: `${repoRoot}dist/computer-use` },
      target: { type: 'string' },
    },
  });
  const target = values.target === undefined ? computerUseTargetOf(process.platform, process.arch) : computerUseTargetNamed(values.target);
  let assets: Record<string, string>;
  try {
    assets = await buildComputerUseAssets(values['work-dir'], target);
  } catch (error) {
    if (!compilerMissing(error)) throw error;
    process.stderr.write('swiftc was not found on PATH, so the computer-use helper cannot be compiled\n');
    process.exit(LINUX_SOCKET_GUARD_COMPILER_MISSING_EXIT);
  }
  const binary = assets[COMPUTER_USE_BINARY_ASSET];
  if (binary !== undefined) process.stdout.write(`${binary}\n`);
}
