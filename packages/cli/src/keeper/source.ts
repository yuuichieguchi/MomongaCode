import path from 'node:path';
import {
  COMPUTER_USE_MANIFEST_ASSET,
  ComputerUseDistributionError,
  LINUX_SOCKET_GUARD_MANIFEST_ASSET,
  LinuxSocketGuardDistributionError,
  PTY_RELAY_MANIFEST_ASSET,
  PtyRelayDistributionError,
  WINDOWS_KEEPER_COMPILER_MISSING_EXIT,
  WINDOWS_KEEPER_MANIFEST_ASSET,
  WindowsKeeperDistributionError,
  checkedComputerUse,
  checkedLinuxSocketGuard,
  checkedPtyRelay,
  checkedWindowsKeeper,
  claimPathOf,
  ensureBundledComputerUse,
  ensureBundledLinuxSocketGuard,
  ensureBundledPtyRelay,
  ensureBundledWindowsKeeper,
  lockFormOf,
  parseComputerUseManifest,
  parseLinuxSocketGuardManifest,
  parsePtyRelayManifest,
  parseWindowsKeeperManifest,
  sha256Hex,
  sweepLeftovers,
} from '@momonga/foundation';
import type { BundledExecutableManifest, FileSystem, KernelLockMechanism, Random } from '@momonga/foundation';

const WORK_NAME_BYTES = 8;

export type SourceKeeperFiles = Pick<FileSystem, 'mkdirPrivate' | 'readFile' | 'open' | 'rename' | 'rm' | 'readdir'> & {
  exists(file: string): boolean;
  read(file: string): Uint8Array;
};

export type KeeperBuildTimedOut = { timedOut: true; boundMs: number };

export type KeeperBuildEnding = number | KeeperBuildTimedOut;

export type SourceKeeperPorts = {
  script: string;
  executablesRoot: string;
  build(script: string, workDir: string): Promise<KeeperBuildEnding>;
  files: SourceKeeperFiles;
  random: Pick<Random, 'hex'>;
  lock: KernelLockMechanism;
};

export type PrebuiltPorts = {
  builtDirectory: string;
  builder: string;
  target: string;
  executablesRoot: string;
  files: SourceKeeperFiles;
  random: Pick<Random, 'hex'>;
  lock: KernelLockMechanism;
};

type CheckPorts = Pick<SourceKeeperPorts, 'files' | 'executablesRoot' | 'random' | 'lock'>;

type EnsureBundled = typeof ensureBundledWindowsKeeper;

type SourceBuiltHelper = {
  what: string;
  executable: string;
  source: string;
  folder: string;
  manifestAsset: string;
  compiler: string;
  neededBy: string;
  parse(text: string): BundledExecutableManifest;
  ensure: EnsureBundled;
  checked(file: string, sha256: string, read: (file: string) => Uint8Array): () => string;
  failure(message: string): Error;
};

const WINDOWS_KEEPER_FROM_SOURCE: SourceBuiltHelper = {
  what: 'keeper',
  executable: 'keeper executable',
  source: 'native/windows-keeper/keeper.c',
  folder: 'windows-keeper',
  manifestAsset: WINDOWS_KEEPER_MANIFEST_ASSET,
  compiler: 'zig',
  neededBy: 'a from-source run on Windows',
  parse: parseWindowsKeeperManifest,
  ensure: ensureBundledWindowsKeeper,
  checked: checkedWindowsKeeper,
  failure: (message) => new WindowsKeeperDistributionError(message),
};

const LINUX_SOCKET_GUARD_FROM_SOURCE: SourceBuiltHelper = {
  what: 'socket guard',
  executable: 'socket guard executable',
  source: 'native/linux-socket-guard/guard.c',
  folder: 'linux-socket-guard',
  manifestAsset: LINUX_SOCKET_GUARD_MANIFEST_ASSET,
  compiler: 'cc',
  neededBy: 'a from-source run on Linux',
  parse: parseLinuxSocketGuardManifest,
  ensure: ensureBundledLinuxSocketGuard,
  checked: checkedLinuxSocketGuard,
  failure: (message) => new LinuxSocketGuardDistributionError(message),
};

const PTY_RELAY_FROM_SOURCE: SourceBuiltHelper = {
  what: 'terminal relay',
  executable: 'terminal relay executable',
  source: 'native/pty-relay/relay.c',
  folder: 'pty-relay',
  manifestAsset: PTY_RELAY_MANIFEST_ASSET,
  compiler: 'cc',
  neededBy: 'a from-source run',
  parse: parsePtyRelayManifest,
  ensure: ensureBundledPtyRelay,
  checked: checkedPtyRelay,
  failure: (message) => new PtyRelayDistributionError(message),
};

const COMPUTER_USE_FROM_SOURCE: SourceBuiltHelper = {
  what: 'computer-use helper',
  executable: 'computer-use helper executable',
  source: 'native/macos-computer-use/main.swift',
  folder: 'computer-use',
  manifestAsset: COMPUTER_USE_MANIFEST_ASSET,
  compiler: 'swiftc',
  neededBy: 'a from-source run on macOS',
  parse: parseComputerUseManifest,
  ensure: ensureBundledComputerUse,
  checked: checkedComputerUse,
  failure: (message) => new ComputerUseDistributionError(message),
};

const WINDOWS_COMPUTER_USE_FROM_SOURCE: SourceBuiltHelper = {
  what: 'computer-use helper',
  executable: 'computer-use helper executable',
  source: 'native/windows-computer-use/main.cpp',
  folder: 'computer-use',
  manifestAsset: COMPUTER_USE_MANIFEST_ASSET,
  compiler: 'zig',
  neededBy: 'a from-source run on Windows',
  parse: parseComputerUseManifest,
  ensure: ensureBundledComputerUse,
  checked: checkedComputerUse,
  failure: (message) => new ComputerUseDistributionError(message),
};

const LINUX_COMPUTER_USE_FROM_SOURCE: SourceBuiltHelper = {
  what: 'computer-use helper',
  executable: 'computer-use helper executable',
  source: 'native/linux-computer-use/main.cpp',
  folder: 'computer-use',
  manifestAsset: COMPUTER_USE_MANIFEST_ASSET,
  compiler: 'zig',
  neededBy: 'a from-source run on Linux',
  parse: parseComputerUseManifest,
  ensure: ensureBundledComputerUse,
  checked: checkedComputerUse,
  failure: (message) => new ComputerUseDistributionError(message),
};

const checkedFrom = async (helper: SourceBuiltHelper, ports: CheckPorts, built: string, expected?: { target: string; builder: string }): Promise<() => string> => {
  const { files, executablesRoot, random, lock } = ports;
  const manifestPath = path.join(built, helper.manifestAsset);
  const manifest = helper.parse(new TextDecoder().decode(files.read(manifestPath)));
  if (expected !== undefined && manifest.target !== expected.target) {
    throw helper.failure(`the ${helper.executable} is built for ${manifest.target}, not ${expected.target}: ${manifestPath}; rebuild it with node ${expected.builder}`);
  }
  const { asset, sha256, size } = manifest.binary;
  const binary = files.read(path.join(built, asset));
  if (binary.length !== size || sha256Hex(binary) !== sha256) throw helper.failure(`the ${helper.what} built from ${helper.source} does not match the checksum in its manifest`);
  const final = await helper.ensure({ asset: (entry) => files.read(path.join(built, entry)), executablesRoot, random, files, lock });
  return helper.checked(final, sha256, files.read);
};

const buildChecked = async (helper: SourceBuiltHelper, ports: SourceKeeperPorts, workDir: string): Promise<() => string> => {
  const status = await ports.build(ports.script, workDir);
  if (typeof status !== 'number') throw helper.failure(`the build of the ${helper.executable} from ${helper.source} did not end within ${status.boundMs} ms`);
  if (status === WINDOWS_KEEPER_COMPILER_MISSING_EXIT) {
    throw helper.failure(`${helper.compiler} was not found on PATH, so the ${helper.executable} that ${helper.neededBy} needs could not be built from ${helper.source}`);
  }
  if (status !== 0) throw helper.failure(`the ${helper.executable} could not be built from ${helper.source}: the build ended with exit code ${status}`);
  return checkedFrom(helper, ports, path.join(workDir, helper.folder));
};

const builtHelper = async (helper: SourceBuiltHelper, ports: SourceKeeperPorts): Promise<() => string> => {
  const { script, executablesRoot, files, random, lock } = ports;
  if (!files.exists(script)) throw helper.failure(`the ${helper.executable} could not be built for this from-source run: ${script} is missing`);
  await files.mkdirPrivate(executablesRoot);
  await sweepLeftovers({ directories: [{ directory: executablesRoot, isLeftover: (entry) => entry.startsWith(`${helper.folder}-source-`) }], lock });
  const workDir = path.join(executablesRoot, `${helper.folder}-source-${random.hex(WORK_NAME_BYTES)}`);
  const claim = await lock.claim(claimPathOf(lock, workDir, lockFormOf(lock, 'directory')));
  if (claim.kind !== 'claimed') throw helper.failure(`the work directory of the ${helper.executable} build is claimed by another process`);
  try {
    return await buildChecked(helper, ports, workDir);
  } finally {
    await files.rm(workDir, { recursive: true });
    claim.lock.dispose();
  }
};

const prebuiltHelper = async (helper: SourceBuiltHelper, ports: PrebuiltPorts): Promise<() => string> => {
  const built = path.join(ports.builtDirectory, helper.folder);
  const manifest = path.join(built, helper.manifestAsset);
  if (!ports.files.exists(manifest)) {
    throw helper.failure(`the ${helper.executable} is not built: ${manifest} is missing; the packaging step builds it with node ${ports.builder}`);
  }
  return checkedFrom(helper, ports, built, { target: ports.target, builder: ports.builder });
};

const memoized = (prepare: () => Promise<() => string>): (() => Promise<() => string>) => {
  let checked: (() => string) | undefined;
  return async () => {
    checked ??= await prepare();
    return checked;
  };
};

export const sourceBuiltWindowsKeeper = (ports: SourceKeeperPorts): (() => Promise<() => string>) =>
  memoized(() => builtHelper(WINDOWS_KEEPER_FROM_SOURCE, ports));

export const prebuiltLinuxSocketGuard = (ports: PrebuiltPorts): (() => Promise<() => string>) => memoized(() => prebuiltHelper(LINUX_SOCKET_GUARD_FROM_SOURCE, ports));

export const prebuiltPtyRelay = (ports: PrebuiltPorts): (() => Promise<() => string>) => memoized(() => prebuiltHelper(PTY_RELAY_FROM_SOURCE, ports));

export const prebuiltOrSourceComputerUse = (
  prebuilt: PrebuiltPorts,
  source: SourceKeeperPorts,
): (() => Promise<() => string>) => {
  const helper = prebuilt.target.startsWith('win-') ? WINDOWS_COMPUTER_USE_FROM_SOURCE : prebuilt.target.startsWith('linux-') ? LINUX_COMPUTER_USE_FROM_SOURCE : COMPUTER_USE_FROM_SOURCE;
  return memoized(() => {
    const built = path.join(prebuilt.builtDirectory, helper.folder);
    const manifest = path.join(built, helper.manifestAsset);
    if (prebuilt.files.exists(manifest)) {
      return checkedFrom(helper, prebuilt, built, { target: prebuilt.target, builder: prebuilt.builder });
    }
    return builtHelper(helper, source);
  });
};
