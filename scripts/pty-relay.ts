import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { LINUX_SOCKET_GUARD_COMPILER_MISSING_EXIT, PTY_RELAY_BINARY_ASSET, PTY_RELAY_BINARY_NAME, PTY_RELAY_MANIFEST_ASSET, releaseTargetOf, sha256Hex } from '@momonga/foundation';
import type { BundledExecutableManifest, ReleaseTargetName } from '@momonga/foundation';
import { repoRoot } from './bundle.ts';
import { linuxCompilerMissing } from './linux-socket-guard.ts';
import type { LinuxCompiler } from './linux-socket-guard.ts';
import { zigCacheDir } from './windows-keeper.ts';
import type { CompileCommand } from './windows-keeper.ts';

export const PTY_RELAY_SOURCE = `${repoRoot}native/pty-relay/relay.c`;

export const PTY_RELAY_TARGETS: Readonly<Partial<Record<ReleaseTargetName, { readonly zigTarget: string }>>> = {
  'darwin-arm64': { zigTarget: 'aarch64-macos' },
  'linux-x64': { zigTarget: 'x86_64-linux-musl' },
  'linux-arm64': { zigTarget: 'aarch64-linux-musl' },
};

const ptyRelayTargetRefusal = (named: string): Error => new Error(`the terminal relay is built for ${Object.keys(PTY_RELAY_TARGETS).join(', ')}, not for ${named}`);

const ptyRelayTargetNamed = (named: string): ReleaseTargetName => {
  if (!Object.hasOwn(PTY_RELAY_TARGETS, named)) throw ptyRelayTargetRefusal(named);
  return named as ReleaseTargetName;
};

export const ptyRelayTargetOf = (platform: NodeJS.Platform, arch: string): ReleaseTargetName => {
  const target = releaseTargetOf(platform, arch);
  if (target === undefined) throw ptyRelayTargetRefusal(`${platform}-${arch}`);
  return ptyRelayTargetNamed(target);
};

const COMPILE_FLAGS = ['-Os', '-s', '-Wall', '-Wextra', '-Werror'] as const;

const isLinuxZigTarget = (zigTarget: string): boolean => zigTarget.includes('-linux-');

export const ptyRelayCompileCommandOf = (source: string, output: string, compiler: LinuxCompiler): CompileCommand =>
  compiler.kind === 'zig'
    ? { file: 'zig', args: ['cc', '-target', compiler.zigTarget, ...(isLinuxZigTarget(compiler.zigTarget) ? ['-static'] : []), ...COMPILE_FLAGS, '-o', output, source] }
    : { file: 'cc', args: [...COMPILE_FLAGS, '-o', output, source] };

export const compilePtyRelay = (source: string, output: string, compiler: LinuxCompiler): void => {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.mkdirSync(zigCacheDir, { recursive: true });
  const { file, args } = ptyRelayCompileCommandOf(source, output, compiler);
  execFileSync(file, args, { env: { ...process.env, ZIG_GLOBAL_CACHE_DIR: zigCacheDir, ZIG_LOCAL_CACHE_DIR: zigCacheDir }, stdio: ['ignore', 'inherit', 'inherit'] });
};

export const ptyRelayCrossCompilerOf = (target: ReleaseTargetName): LinuxCompiler | undefined => {
  const row = PTY_RELAY_TARGETS[target];
  return row === undefined ? undefined : { kind: 'zig', zigTarget: row.zigTarget };
};

export const buildPtyRelayAssets = async (workDir: string, target: ReleaseTargetName, compiler: LinuxCompiler | undefined = ptyRelayCrossCompilerOf(target)): Promise<Record<string, string>> => {
  if (compiler === undefined || PTY_RELAY_TARGETS[target] === undefined) return {};
  const directory = path.join(workDir, 'pty-relay');
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  const binaryFile = path.join(directory, PTY_RELAY_BINARY_ASSET);
  compilePtyRelay(PTY_RELAY_SOURCE, binaryFile, compiler);
  const binary = fs.readFileSync(binaryFile);
  const manifest: BundledExecutableManifest = { target, binary: { asset: PTY_RELAY_BINARY_ASSET, sha256: sha256Hex(binary), size: binary.length, name: PTY_RELAY_BINARY_NAME } };
  const manifestFile = path.join(directory, PTY_RELAY_MANIFEST_ASSET);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  return { [PTY_RELAY_MANIFEST_ASSET]: manifestFile, [PTY_RELAY_BINARY_ASSET]: binaryFile };
};

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      'work-dir': { type: 'string', default: `${repoRoot}dist/pty-relay` },
      target: { type: 'string' },
      compiler: { type: 'string', default: 'zig' },
    },
  });
  const target = values.target === undefined ? ptyRelayTargetOf(process.platform, process.arch) : ptyRelayTargetNamed(values.target);
  if (values.compiler !== 'zig' && values.compiler !== 'host') throw new Error(`unknown --compiler ${values.compiler}; expected zig or host`);
  const compiler: LinuxCompiler | undefined = values.compiler === 'host' ? { kind: 'host' } : ptyRelayCrossCompilerOf(target);
  let assets: Record<string, string>;
  try {
    assets = await buildPtyRelayAssets(values['work-dir'], target, compiler);
  } catch (error) {
    if (!linuxCompilerMissing(error)) throw error;
    process.stderr.write(`${values.compiler === 'host' ? 'cc' : 'zig'} was not found on PATH, so the terminal relay cannot be compiled\n`);
    process.exit(LINUX_SOCKET_GUARD_COMPILER_MISSING_EXIT);
  }
  process.stdout.write(`${assets[PTY_RELAY_BINARY_ASSET]}\n`);
}
