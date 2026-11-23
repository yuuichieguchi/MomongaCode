import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MXC_EXECUTOR_BINARY_ASSET, MXC_EXECUTOR_MANIFEST_ASSET, sha256Hex } from '@momonga/foundation';
import type { MxcExecutorManifest, ReleaseTargetName } from '@momonga/foundation';
import { repoRoot } from './bundle.ts';
import { download as fetchBytes, extractCommand } from './node-runtime.ts';

export const MXC_VERSION = '1.1.0';
export const MXC_BINARY_NAME = 'wxc-exec.exe';
export const MXC_LICENCE_MEMBER = 'package/LICENSE.md';

export type MxcTarget = {
  readonly tarballName: string;
  readonly tarballUrl: string;
  readonly integrity: string;
  readonly memberPath: string;
  readonly size: number;
  readonly sha256: string;
};

export const MXC_TARGETS: Readonly<Partial<Record<ReleaseTargetName, MxcTarget>>> = {
  'win-x64': {
    tarballName: `mxc-sdk-${MXC_VERSION}.tgz`,
    tarballUrl: `https://registry.npmjs.org/@microsoft/mxc-sdk/-/mxc-sdk-${MXC_VERSION}.tgz`,
    integrity: 'sha512-tSOPZ14ddCiXHc4hVNQp5Yi22HSQEfXh58Z4O/tLzERi+23rfRmMrJoxVK5jZYhlll68u4eF/UlQSaXWyUMj4w==',
    memberPath: `package/bin/x64/${MXC_BINARY_NAME}`,
    size: 12_700_520,
    sha256: '6d466c6b0109bab4bcace6738e11f886d801ea977346db49707488fcbd3afc8a',
  },
};

export const mxcCacheDir = `${repoRoot}.cache/mxc`;

export type Download = (url: string) => Promise<Buffer>;

export type MxcBuildOptions = {
  readonly cacheDir?: string;
  readonly download?: Download;
  readonly targets?: Readonly<Partial<Record<ReleaseTargetName, MxcTarget>>>;
};

const PE_MAGIC: readonly number[] = [0x4d, 0x5a];

export const isPeExecutable = (bytes: Uint8Array): boolean => bytes.length >= PE_MAGIC.length && PE_MAGIC.every((byte, index) => bytes[index] === byte);

const integrityOf = (bytes: Uint8Array): string => `sha512-${createHash('sha512').update(bytes).digest('base64')}`;

const rowOf = (targets: Readonly<Partial<Record<ReleaseTargetName, MxcTarget>>>, target: ReleaseTargetName): MxcTarget => {
  const row = targets[target];
  if (row === undefined) throw new Error(`the MXC executor has no row for ${target}`);
  return row;
};

export const placeVerified = (file: string, bytes: Uint8Array): void => {
  const partial = `${file}.partial`;
  fs.writeFileSync(partial, bytes);
  fs.renameSync(partial, file);
};

export const ensureMxcTarball = async (cacheDir: string, target: ReleaseTargetName, download: Download = fetchBytes, targets: Readonly<Partial<Record<ReleaseTargetName, MxcTarget>>> = MXC_TARGETS): Promise<string> => {
  const row = rowOf(targets, target);
  fs.mkdirSync(cacheDir, { recursive: true });
  const tarball = path.join(cacheDir, row.tarballName);
  if (fs.existsSync(tarball) && integrityOf(fs.readFileSync(tarball)) === row.integrity) return tarball;
  const bytes = await download(row.tarballUrl);
  const integrity = integrityOf(bytes);
  if (integrity !== row.integrity) throw new Error(`${row.tarballName} from ${row.tarballUrl} has the integrity ${integrity}, pinned integrity is ${row.integrity}`);
  placeVerified(tarball, bytes);
  return tarball;
};

export const extractTarMember = (archive: string, member: string, directory: string): string => {
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  const { file, args } = extractCommand({ archiveExtension: 'tar.gz' }, archive, directory, process.platform, process.env);
  execFileSync(file, [...args, member]);
  const extracted = path.join(directory, ...member.split('/'));
  if (!fs.existsSync(extracted) || !fs.lstatSync(extracted).isFile()) throw new Error(`${path.basename(archive)} has no regular file ${member}`);
  return extracted;
};

export const mxcLicenceDirectory = (cacheDir: string = mxcCacheDir, target: ReleaseTargetName = 'win-x64'): string => {
  const row = rowOf(MXC_TARGETS, target);
  const tarball = path.join(cacheDir, row.tarballName);
  if (!fs.existsSync(tarball) || integrityOf(fs.readFileSync(tarball)) !== row.integrity) throw new Error(`${tarball} is missing or is not the pinned ${row.tarballName}; run npm run test:setup`);
  return path.dirname(extractTarMember(tarball, MXC_LICENCE_MEMBER, path.join(cacheDir, `mxc-sdk-${MXC_VERSION}`)));
};

export const buildMxcAssets = async (workDir: string, target: ReleaseTargetName, options: MxcBuildOptions = {}): Promise<Record<string, string>> => {
  const targets = options.targets ?? MXC_TARGETS;
  const row = targets[target];
  if (row === undefined) return {};
  const tarball = await ensureMxcTarball(options.cacheDir ?? mxcCacheDir, target, options.download ?? fetchBytes, targets);
  const directory = path.join(workDir, 'mxc-executor');
  const extracted = path.join(directory, 'extracted');
  const binary = fs.readFileSync(extractTarMember(tarball, row.memberPath, extracted));
  fs.rmSync(extracted, { recursive: true, force: true });
  if (binary.length !== row.size) throw new Error(`${row.memberPath} in ${row.tarballName} has ${binary.length} bytes, pinned size is ${row.size}`);
  const sha256 = sha256Hex(binary);
  if (sha256 !== row.sha256) throw new Error(`${row.memberPath} in ${row.tarballName} has the sha256 ${sha256}, pinned sha256 is ${row.sha256}`);
  if (!isPeExecutable(binary)) throw new Error(`${row.memberPath} in ${row.tarballName} is not a PE executable`);
  const binaryFile = path.join(directory, MXC_EXECUTOR_BINARY_ASSET);
  fs.writeFileSync(binaryFile, binary);
  const manifest: MxcExecutorManifest = { target, binary: { asset: MXC_EXECUTOR_BINARY_ASSET, sha256, size: binary.length, name: MXC_BINARY_NAME } };
  const manifestFile = path.join(directory, MXC_EXECUTOR_MANIFEST_ASSET);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  return { [MXC_EXECUTOR_MANIFEST_ASSET]: manifestFile, [MXC_EXECUTOR_BINARY_ASSET]: binaryFile };
};
