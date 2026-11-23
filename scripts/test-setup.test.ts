import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { REQUIRED_TOOLS } from '../test/support/required-tools.ts';
import { repoRoot } from './bundle.ts';
import { TEST_SETUP_COMMAND } from './fetch-tla.ts';
import { BUSYBOX_SOURCE, BUSYBOX_TARGETS, busyboxCacheDir, ensureBusyboxExecutable, ensureBusyboxSource } from './busybox-release.ts';
import { MXC_TARGETS, ensureMxcTarball, mxcCacheDir } from './mxc-release.ts';
import { testSetupSteps } from './test-setup.ts';

vi.mock('./mxc-release.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('./mxc-release.ts')>()), ensureMxcTarball: vi.fn(async () => 'mxc tarball') }));
vi.mock('./busybox-release.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./busybox-release.ts')>()),
  ensureBusyboxExecutable: vi.fn(async () => 'busybox executable'),
  ensureBusyboxSource: vi.fn(async () => 'busybox source'),
}));

describe('npm run test:setup', () => {
  it('is the test:setup script of the package', () => {
    const scripts: unknown = JSON.parse(fs.readFileSync(`${repoRoot}package.json`, 'utf8')).scripts;
    expect(scripts).toMatchObject({ 'test:setup': 'node scripts/test-setup.ts' });
    expect(TEST_SETUP_COMMAND).toBe('npm run test:setup');
  });

  it('provides every prerequisite whose refusal names it, so the refusal is never a dead end', () => {
    const provided = new Set(testSetupSteps(repoRoot).flatMap((step) => step.provides));
    const named = REQUIRED_TOOLS.filter((tool) => tool.setup === TEST_SETUP_COMMAND).map((tool) => tool.name);
    expect(named.filter((name) => !provided.has(name))).toEqual([]);
  });

  it('provides the MXC tarball, the BusyBox executable and the BusyBox source archive in their caches, through their ensure functions', async () => {
    const steps = testSetupSteps(repoRoot);
    const stepOf = (name: string) => {
      const found = steps.filter((step) => step.provides.includes(name));
      expect(found).toHaveLength(1);
      return found[0] as (typeof steps)[number];
    };
    const tarball = MXC_TARGETS['win-x64']?.tarballName as string;
    const executable = BUSYBOX_TARGETS['win-x64']?.fileName as string;
    expect(tarball).toBe('mxc-sdk-1.1.0.tgz');
    expect(executable).toBe('busybox-w64u-FRP-6354-g5f09fb446.exe');
    await stepOf(tarball).run();
    expect(vi.mocked(ensureMxcTarball)).toHaveBeenCalledWith(mxcCacheDir, 'win-x64');
    await stepOf(executable).run();
    expect(vi.mocked(ensureBusyboxExecutable)).toHaveBeenCalledWith(busyboxCacheDir, 'win-x64');
    await stepOf(BUSYBOX_SOURCE.archiveName).run();
    expect(vi.mocked(ensureBusyboxSource)).toHaveBeenCalledWith(busyboxCacheDir);
  });
});
