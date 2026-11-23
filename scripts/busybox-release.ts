import fs from 'node:fs';
import path from 'node:path';
import { BUSYBOX_APPLETS, BUSYBOX_BINARY_ASSET, BUSYBOX_MANIFEST_ASSET, parseChecksumListing, sha256Hex } from '@momonga/foundation';
import type { BusyboxManifest, ReleaseTargetName } from '@momonga/foundation';
import { repoRoot } from './bundle.ts';
import { isPeExecutable, extractTarMember, placeVerified } from './mxc-release.ts';
import type { Download } from './mxc-release.ts';
import { download as fetchBytes } from './node-runtime.ts';

export const BUSYBOX_BUILD = 'FRP-6354-g5f09fb446';
export const BUSYBOX_BINARY_NAME = 'busybox.exe';

const BASE_URL = 'https://frippery.org/files/busybox';

export type BusyboxTarget = {
  readonly fileName: string;
  readonly url: string;
  readonly checksumsUrl: string;
  readonly size: number;
  readonly sha256: string;
};

export type BusyboxSource = {
  readonly archiveName: string;
  readonly url: string;
  readonly size: number;
  readonly sha256: string;
  readonly licenceMember: string;
};

export const BUSYBOX_TARGETS: Readonly<Partial<Record<ReleaseTargetName, BusyboxTarget>>> = {
  'win-x64': {
    fileName: `busybox-w64u-${BUSYBOX_BUILD}.exe`,
    url: `${BASE_URL}/busybox-w64u-${BUSYBOX_BUILD}.exe`,
    checksumsUrl: `${BASE_URL}/SHA256SUM`,
    size: 683_520,
    sha256: '36b266923fc5765b42f5f981319f39568498fba60b53ccf26e8fc1e575e2a9a9',
  },
};

export const BUSYBOX_SOURCE: BusyboxSource = {
  archiveName: `busybox-w32-${BUSYBOX_BUILD}.tgz`,
  url: `${BASE_URL}/busybox-w32-${BUSYBOX_BUILD}.tgz`,
  size: 3_715_260,
  sha256: '950d2c73e979e54c65c7723668406d1d6e740fc474f41516a82ddae805fbf24b',
  licenceMember: 'busybox-w32/LICENSE',
};

export const busyboxCacheDir = `${repoRoot}.cache/busybox`;

export type BusyboxBuildOptions = {
  readonly cacheDir?: string;
  readonly download?: Download;
  readonly targets?: Readonly<Partial<Record<ReleaseTargetName, BusyboxTarget>>>;
  readonly applets?: readonly string[];
};

const APPLET_TABLE_START = Buffer.from('\u0000[\u0000[[\u0000');
const APPLET_TABLE_END = Buffer.from('\u0000\u0000');

const occurrencesOf = (bytes: Buffer, needle: Buffer): number[] => {
  const found: number[] = [];
  for (let at = bytes.indexOf(needle); at !== -1; at = bytes.indexOf(needle, at + 1)) found.push(at);
  return found;
};

export const busyboxAppletNamesOf = (binary: Buffer, fileName = 'the BusyBox binary'): string[] => {
  const starts = occurrencesOf(binary, APPLET_TABLE_START);
  if (starts.length !== 1) throw new Error(`${fileName} must hold exactly one applet table starting with [ and [[, found ${starts.length}`);
  const start = (starts[0] as number) + 1;
  const end = binary.indexOf(APPLET_TABLE_END, start);
  if (end === -1) throw new Error(`${fileName} has an applet table that is not closed`);
  return binary.subarray(start, end).toString('latin1').split('\u0000');
};

export const firstAppletDifference = (embedded: readonly string[], committed: readonly string[]): string | undefined => {
  for (let index = 0; index < Math.max(embedded.length, committed.length); index += 1) {
    const found = embedded[index];
    const expected = committed[index];
    if (found === expected) continue;
    if (found === undefined) return `lacks the applet ${expected} at position ${index + 1} of the committed list`;
    if (expected === undefined) return `has the applet ${found} at position ${index + 1}, beyond the end of the committed list`;
    return `has the applet ${found} at position ${index + 1}, where the committed list has ${expected}`;
  }
  return undefined;
};

export const ensureBusyboxExecutable = async (cacheDir: string, target: ReleaseTargetName, download: Download = fetchBytes, targets: Readonly<Partial<Record<ReleaseTargetName, BusyboxTarget>>> = BUSYBOX_TARGETS): Promise<string> => {
  const row = targets[target];
  if (row === undefined) throw new Error(`BusyBox has no row for ${target}`);
  fs.mkdirSync(cacheDir, { recursive: true });
  const file = path.join(cacheDir, row.fileName);
  if (fs.existsSync(file) && sha256Hex(fs.readFileSync(file)) === row.sha256) return file;
  const published = parseChecksumListing((await download(row.checksumsUrl)).toString('utf8'), 'SHA256SUM').get(row.fileName);
  if (published === undefined) throw new Error(`${row.fileName} is not listed in ${row.checksumsUrl}`);
  if (published !== row.sha256) throw new Error(`${row.checksumsUrl} lists ${published} for ${row.fileName}, pinned sha256 is ${row.sha256}`);
  const bytes = await download(row.url);
  const sha256 = sha256Hex(bytes);
  if (sha256 !== row.sha256) throw new Error(`${row.fileName} from ${row.url} has the sha256 ${sha256}, pinned sha256 is ${row.sha256}`);
  if (bytes.length !== row.size) throw new Error(`${row.fileName} from ${row.url} has ${bytes.length} bytes, pinned size is ${row.size}`);
  placeVerified(file, bytes);
  return file;
};

export const ensureBusyboxSource = async (cacheDir: string, download: Download = fetchBytes, source: BusyboxSource = BUSYBOX_SOURCE): Promise<string> => {
  fs.mkdirSync(cacheDir, { recursive: true });
  const archive = path.join(cacheDir, source.archiveName);
  if (fs.existsSync(archive) && sha256Hex(fs.readFileSync(archive)) === source.sha256) return archive;
  const bytes = await download(source.url);
  const sha256 = sha256Hex(bytes);
  if (sha256 !== source.sha256) throw new Error(`${source.archiveName} from ${source.url} has the sha256 ${sha256}, pinned sha256 is ${source.sha256}`);
  if (bytes.length !== source.size) throw new Error(`${source.archiveName} from ${source.url} has ${bytes.length} bytes, pinned size is ${source.size}`);
  placeVerified(archive, bytes);
  return archive;
};

export const busyboxLicenceDirectory = (cacheDir: string = busyboxCacheDir): string => {
  const archive = path.join(cacheDir, BUSYBOX_SOURCE.archiveName);
  if (!fs.existsSync(archive) || sha256Hex(fs.readFileSync(archive)) !== BUSYBOX_SOURCE.sha256) throw new Error(`${archive} is missing or is not the pinned ${BUSYBOX_SOURCE.archiveName}; run npm run test:setup`);
  return path.dirname(extractTarMember(archive, BUSYBOX_SOURCE.licenceMember, path.join(cacheDir, `busybox-w32-${BUSYBOX_BUILD}`)));
};

export const buildBusyboxAssets = async (workDir: string, target: ReleaseTargetName, options: BusyboxBuildOptions = {}): Promise<Record<string, string>> => {
  const targets = options.targets ?? BUSYBOX_TARGETS;
  const row = targets[target];
  if (row === undefined) return {};
  const binary = fs.readFileSync(await ensureBusyboxExecutable(options.cacheDir ?? busyboxCacheDir, target, options.download ?? fetchBytes, targets));
  if (!isPeExecutable(binary)) throw new Error(`${row.fileName} is not a PE executable`);
  const difference = firstAppletDifference(busyboxAppletNamesOf(binary, row.fileName), options.applets ?? BUSYBOX_APPLETS);
  if (difference !== undefined) throw new Error(`${row.fileName} ${difference}`);
  const directory = path.join(workDir, 'busybox');
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  const binaryFile = path.join(directory, BUSYBOX_BINARY_ASSET);
  fs.writeFileSync(binaryFile, binary);
  const manifest: BusyboxManifest = { target, binary: { asset: BUSYBOX_BINARY_ASSET, sha256: row.sha256, size: binary.length, name: BUSYBOX_BINARY_NAME } };
  const manifestFile = path.join(directory, BUSYBOX_MANIFEST_ASSET);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  return { [BUSYBOX_MANIFEST_ASSET]: manifestFile, [BUSYBOX_BINARY_ASSET]: binaryFile };
};
