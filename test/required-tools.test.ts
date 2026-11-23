import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RIPGREP_TARGETS, ripgrepCacheDir } from '../scripts/ripgrep-release.ts';
import { SEA_TARGETS, archiveNameOf, nodeArchiveCacheDir } from '../scripts/node-runtime.ts';
import { TEST_SETUP_COMMAND } from '../scripts/fetch-tla.ts';
import { BUSYBOX_SOURCE, BUSYBOX_TARGETS, busyboxCacheDir } from '../scripts/busybox-release.ts';
import { MXC_TARGETS, mxcCacheDir } from '../scripts/mxc-release.ts';
import { BUN_VERSION, REQUIRED_TOOLS, checkRequiredTools, missingToolsOf, requires } from './support/required-tools.ts';
import type { ToolHost } from './support/required-tools.ts';

type DigestAlgorithm = 'sha256' | 'sha512';

const hexOfIntegrity = (integrity: string): string => Buffer.from(integrity.replace(/^sha512-/, ''), 'base64').toString('hex');

const MXC_TARBALLS = Object.values(MXC_TARGETS).map((row) => ({ name: row.tarballName, file: path.join(mxcCacheDir, row.tarballName), algorithm: 'sha512' as const, hex: hexOfIntegrity(row.integrity) }));

const PINNED_FILES: ReadonlyArray<{ name: string; file: string; algorithm: DigestAlgorithm; hex: string }> = [
  ...Object.values(SEA_TARGETS).map((target) => ({ name: archiveNameOf(target), file: path.join(nodeArchiveCacheDir, archiveNameOf(target)), algorithm: 'sha256' as const, hex: target.archiveSha256 })),
  ...Object.values(RIPGREP_TARGETS).map((row) => ({ name: row.archiveName, file: path.join(ripgrepCacheDir, row.archiveName), algorithm: 'sha256' as const, hex: row.archiveSha256 })),
  ...Object.values(BUSYBOX_TARGETS).map((row) => ({ name: row.fileName, file: path.join(busyboxCacheDir, row.fileName), algorithm: 'sha256' as const, hex: row.sha256 })),
  { name: BUSYBOX_SOURCE.archiveName, file: path.join(busyboxCacheDir, BUSYBOX_SOURCE.archiveName), algorithm: 'sha256', hex: BUSYBOX_SOURCE.sha256 },
  ...MXC_TARBALLS,
];

const SANDBOX_FILES = PINNED_FILES.filter((pinned) => pinned.file.startsWith(busyboxCacheDir) || pinned.file.startsWith(mxcCacheDir));

const everythingPresent = (platform: NodeJS.Platform, arch = 'arm64'): ToolHost => ({
  platform,
  arch,
  exists: () => true,
  versionOf: () => `${BUN_VERSION}\n`,
  digestOf: (file, algorithm) => PINNED_FILES.find((pinned) => pinned.file === file && pinned.algorithm === algorithm)?.hex,
  onPath: () => true,
});

const namesOf = (project: Parameters<typeof missingToolsOf>[0], host: ToolHost): string[] => missingToolsOf(project, host).map((tool) => tool.name);

describe('the required tools of a run', () => {
  it('fails, naming the setup command, when bun is missing for the Open Responses suite', () => {
    expect(() => requires('bun', { ...everythingPresent('darwin'), exists: () => false })).toThrow(/bun.*npm run test:setup/s);
    expect(() => requires('bun', everythingPresent('darwin'))).not.toThrow();
  });

  it('counts a bun that is present but does not run its pinned version as missing, as npm ci --ignore-scripts leaves it', () => {
    expect(namesOf('e2e', { ...everythingPresent('darwin'), versionOf: () => undefined })).toEqual(['bun']);
    expect(namesOf('e2e', { ...everythingPresent('linux'), versionOf: () => '1.0.0\n' })).toEqual(['bun']);
  });

  it('refuses an e2e run at its start when bun is missing, before any test runs', () => {
    expect(() => checkRequiredTools('e2e', { ...everythingPresent('darwin'), versionOf: () => undefined })).toThrow(`run: ${TEST_SETUP_COMMAND}`);
    expect(() => checkRequiredTools('e2e', everythingPresent('darwin'))).not.toThrow();
  });

  it('refuses a packaging run at its start for every pinned archive, the TLA+ jar and zig it would otherwise fetch or miss in the middle', () => {
    const nothingCached: ToolHost = { ...everythingPresent('darwin'), exists: (file) => !file.includes(`${path.sep}.cache${path.sep}`), digestOf: () => undefined, onPath: () => false };
    const missing = namesOf('packaging', nothingCached);
    expect(missing).toEqual(expect.arrayContaining(['zig', 'tla2tools.jar']));
    for (const target of Object.values(SEA_TARGETS)) expect(missing).toContain(archiveNameOf(target));
    for (const row of Object.values(RIPGREP_TARGETS)) expect(missing).toContain(row.archiveName);
    for (const pinned of SANDBOX_FILES) expect(missing).toContain(pinned.name);
    expect(namesOf('packaging', everythingPresent('darwin'))).toEqual([]);
  });

  it('counts an archive with another checksum than its pin as missing', () => {
    const linuxNode = SEA_TARGETS['linux-arm64'];
    const host: ToolHost = { ...everythingPresent('darwin'), digestOf: (file, algorithm) => (file.endsWith(archiveNameOf(linuxNode)) ? '0'.repeat(64) : everythingPresent('darwin').digestOf(file, algorithm)) };
    expect(namesOf('packaging', host)).toEqual([archiveNameOf(linuxNode)]);
  });

  it('requires the BusyBox executable, the BusyBox source archive and the MXC tarball for the packaging project', () => {
    expect(SANDBOX_FILES.map((pinned) => pinned.name).sort()).toEqual(['busybox-w32-FRP-6354-g5f09fb446.tgz', 'busybox-w64u-FRP-6354-g5f09fb446.exe', 'mxc-sdk-1.1.0.tgz']);
    for (const pinned of SANDBOX_FILES) expect(namesOf('packaging', { ...everythingPresent('darwin'), exists: (file) => file !== pinned.file, digestOf: (file, algorithm) => (file === pinned.file ? undefined : everythingPresent('darwin').digestOf(file, algorithm)) })).toEqual([pinned.name]);
  });

  it.each(SANDBOX_FILES)('counts $name with another digest than its pin as missing', (pinned) => {
    const host: ToolHost = { ...everythingPresent('darwin'), digestOf: (file, algorithm) => (file === pinned.file ? '0'.repeat(pinned.hex.length) : everythingPresent('darwin').digestOf(file, algorithm)) };
    expect(namesOf('packaging', host)).toEqual([pinned.name]);
  });

  it('verifies the MXC tarball with sha512, its pinned npm integrity, and never with sha256', () => {
    const [tarball] = MXC_TARBALLS;
    if (tarball === undefined) throw new Error('no MXC tarball is pinned');
    expect(tarball.hex).toMatch(/^[0-9a-f]{128}$/);
    const onlySha256: ToolHost = { ...everythingPresent('darwin'), digestOf: (file, algorithm) => (file === tarball.file ? (algorithm === 'sha256' ? tarball.hex : undefined) : everythingPresent('darwin').digestOf(file, algorithm)) };
    expect(namesOf('packaging', onlySha256)).toEqual([tarball.name]);
  });

  it('asks for zig and the node archives only where the single executables are built, on an arm64 Mac', () => {
    const noNodeOrZig: ToolHost = { ...everythingPresent('linux', 'x64'), onPath: (program) => program !== 'zig', digestOf: (file, algorithm) => (file.startsWith(nodeArchiveCacheDir) ? undefined : everythingPresent('linux').digestOf(file, algorithm)) };
    expect(namesOf('packaging', noNodeOrZig)).toEqual([]);
  });

  it('checks each project for the tools of its platform only', () => {
    const absent: ToolHost = { ...everythingPresent('linux'), exists: () => false };
    expect(namesOf('unit', absent)).toContain('bwrap');
    expect(namesOf('unit', { ...everythingPresent('darwin'), exists: () => false })).not.toContain('bwrap');
  });

  it('refuses an e2e run that lacks a system program its tests start', () => {
    expect(namesOf('e2e', { ...everythingPresent('linux'), exists: (file) => file !== '/usr/bin/python3', onPath: (program) => program !== 'git' })).toEqual(['python3', 'git']);
  });

  it('gives every tool a setup command and at least one platform', () => {
    expect(REQUIRED_TOOLS.filter((tool) => tool.setup.trim() === '' || tool.platforms.length === 0)).toEqual([]);
  });

  it('names one preparation command for everything a run can fetch, and a system install for the rest', () => {
    const fetched = REQUIRED_TOOLS.filter((tool) => tool.setup === TEST_SETUP_COMMAND).map((tool) => tool.name);
    expect(fetched).toEqual(expect.arrayContaining(['bun', 'tla2tools.jar', ...Object.values(RIPGREP_TARGETS).map((row) => row.archiveName), ...SANDBOX_FILES.map((pinned) => pinned.name)]));
  });
});
