import fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError } from '@momonga/config';
import { momongaPaths } from '@momonga/foundation';
import { nodeShellHost } from '@momonga/tools';
import { TEST_CHILD_UNPROTECTED, createTempDir, removeTempDir, testKernelLock } from '@momonga/testkit';
import { createSandboxOf, placeholderJournalDirectoryOf } from '../../src/process/sandbox-of.ts';

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map(removeTempDir));
});

const sandboxOfWithAnExecutableLauncher = () => {
  const home = createTempDir();
  temps.push(home);
  const paths = momongaPaths(home, process.platform, {});
  fs.mkdirSync(paths.tmp.spawn, { recursive: true });
  const warnings: string[] = [];
  const sandboxOf = createSandboxOf({
    platform: process.platform,
    paths,
    env: { PATH: '/usr/bin:/bin' },
    shellHost: nodeShellHost(),
    kernelLock: testKernelLock(),
    journalDirectory: placeholderJournalDirectoryOf(paths),
    noneProtection: TEST_CHILD_UNPROTECTED,
    warn: (text) => warnings.push(text),
    sandboxExecPath: process.execPath,
  });
  return { sandboxOf, warnings, paths };
};

describe('sandbox mxc on a host without an MXC backend', () => {
  it('refuses with a ConfigError instead of building another sandbox or none', async () => {
    const { sandboxOf, warnings } = sandboxOfWithAnExecutableLauncher();
    await expect(sandboxOf('mxc', new AbortController().signal)).rejects.toBeInstanceOf(ConfigError);
    expect(warnings).toEqual([]);
  });

  it('names the missing Windows sandbox program and the settings file to change', async () => {
    const { sandboxOf, paths } = sandboxOfWithAnExecutableLauncher();
    await expect(sandboxOf('mxc', new AbortController().signal)).rejects.toThrow(
      `"sandbox": "mxc" cannot be used on this machine: this build has no Windows sandbox program. Set "sandbox": "none" in ${paths.settingsFile} to approve each command yourself.`,
    );
  });
});
